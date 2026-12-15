// test/live-client.mjs
// 验证浏览器半边真的走 SSE：EventSource 收到帧就更新面板，
// SSE 不可用时自动退回轮询。
//
// 跑法：node test/live-client.mjs

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as MiniReact from './mini-react.mjs'

const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0

/**
 * 断言。
 * @param {string} name - 用例名。
 * @param {boolean} condition - 是否通过。
 * @param {string} [detail] - 失败时打印的细节。
 */
function check(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ok   ${name}`)
  } else {
    failed++
    console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

// ---------- 装好假浏览器 ----------
// 保留灯屏的真实渲染循环，测试按需推进帧。记录实际点亮的灯，不比对整张截图。
let frame, now = 0, faceProps
const reducedMotion = { matches: false }
const lights = new Map()
const ctx2d = {
  filter: 'none', drawImage() {}, strokeRect() {}, clearRect() { lights.clear() },
  fillRect(x, y, width, height) {
    if (width === height && width === 8) lights.set(`${x},${y}`, this.fillStyle)
  },
  createRadialGradient: () => ({ addColorStop() {} }),
}
const canvas = {
  getContext: () => ctx2d, setAttribute() {},
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 600, height: 176 }),
}
let factory = null
const doc = {
  head: { appendChild: () => {} },
  createElement: (tag) => tag === 'canvas' ? { getContext: () => ctx2d } : { tag, dataset: {}, textContent: '' },
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
}
const w = { __ModuleLoader__: { load: (d) => { factory = d.factory } } }
new Function('window', 'document', 'performance', 'requestAnimationFrame', 'IntersectionObserver', 'matchMedia', 'getComputedStyle',
  readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))(
  w, doc, { now: () => now }, (fn) => { frame = fn },
  class { constructor(cb) { this.cb = cb } observe() { this.cb([{ isIntersecting: true }]) } disconnect() {} },
  () => reducedMotion, () => ({ getPropertyValue: () => '' }),
)

const exports = factory((name) => {
  if (name !== 'react') throw new Error(`意外 require：${name}`)
  return {
    createElement(type, props, ...children) {
      if (props?.className === 'lx-face-canvas') {
        faceProps = props
        props.ref.current = canvas
      }
      return MiniReact.createElement(type, props, ...children)
    },
    useState: MiniReact.useState,
    useEffect: MiniReact.useEffect,
    useCallback: MiniReact.useCallback,
    useRef: MiniReact.useRef,
  }
})

let dicts = {}
const slots = []
const ctx = {
  locale: {
    bind: () => (key, args) => {
      let text = dicts.zh?.[key] ?? key
      if (args !== undefined) {
        for (const [name, value] of Object.entries(args)) text = text.replace(`{${name}}`, String(value))
      }
      return text
    },
    register: (ns, d) => { dicts = d },
  },
  effect: (fn) => fn(),
  sidebarRightTabs: { register: () => () => {} },
  slots: {
    inject: (name, register) => register(),
    register: (options, component) => { slots.push({ options, component }); return () => {} },
  },
}
exports.apply(ctx)
const t = ctx.locale.bind('lianxiPanel')
const StatusBody = slots.find((s) => s.options.key.endsWith('#status')).component
const SettingsBody = slots.find((s) => s.options.key.endsWith('#settings')).component

/** 一帧真形状的状态。 */
function makeStatus(overrides = {}) {
  return {
    config: { engineEnabled: true, dailyLimit: 30, museEnabled: true },
    emotion: { dims: { 喜: 0, 怒: 0, 忧: 0, 思: 0, 悲: 0, 恐: 0, 惊: 0, 羞愧: 0, 内疚: 0, 自豪: 0, 感激: 0, 孤单: 0, 无聊: 0 }, freshWindowOpen: false },
    clock: { hour: 14, circadian: 0.9, tired: 0.2, fatigue: 0.1, awakeHours: 3, gapHours: 5.2 },
    loop: { resting: false, nextWake: 0, urge: 0.35, restless: 0.35, promised: 0 },
    stage: { current: null, pending: 0 },
    memory: 123, reviewPending: 5, auditCount: 456,
    llm: { used: 3, day: '2026-12-05', limit: 30, remaining: 27 },
    ...overrides,
  }
}

/** 假的 EventSource：能手动派发 message / error。 */
class FakeEventSource {
  static instances = []
  constructor(url) {
    this.url = url
    this.handlers = new Map()
    this.closed = false
    FakeEventSource.instances.push(this)
  }
  addEventListener(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set())
    this.handlers.get(type).add(fn)
  }
  /** 派发一个事件。 */
  fire(type, payload) {
    for (const fn of this.handlers.get(type) ?? []) fn(payload)
  }
  close() { this.closed = true }
}

// ---------- [1] SSE 正常 ----------
console.log('\n[1] EventSource 可用：推帧就更新')
FakeEventSource.instances = []
globalThis.EventSource = FakeEventSource

let polls = 0
globalThis.fetch = async () => {
  polls++
  return { json: async () => ({ ok: true, status: makeStatus() }) }
}

MiniReact.resetInstances()
let html = MiniReact.renderToMarkup(StatusBody, { t })
check('挂载后开了 EventSource', FakeEventSource.instances.length === 1)
check('连的是 /api/lianxi/events',
  FakeEventSource.instances[0]?.url === '/api/lianxi/events', FakeEventSource.instances[0]?.url)
check('挂载时还没数据 → loading', html.includes('data-lianxi-status="loading"'))
check('挂载没有起轮询', polls === 0, `轮询了 ${polls} 次`)

const source = FakeEventSource.instances[0]

// 推一帧
source.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ memory: 777 }) }) })
html = MiniReact.renderToMarkup(StatusBody, { t })
check('收到帧 → 面板渲染完成', html.includes('data-lianxi-status="ready"'), html.slice(0, 200))
check('帧里的记忆数显示出来了', html.includes('777'), html.match(/lx-card-value">(\d+)/)?.[1])
check('收到帧后没起轮询', polls === 0, `轮询了 ${polls} 次`)

// 再推一帧：值变了，面板跟着变
source.fire('message', {
  data: JSON.stringify({
    type: 'status',
    status: makeStatus({
      memory: 888,
      emotion: { dims: { 喜: 0.5, 怒: 0, 忧: 0, 思: 0, 悲: 0, 恐: 0, 惊: 0, 羞愧: 0, 内疚: 0, 自豪: 0, 感激: 0, 孤单: 0, 无聊: 0 } },
    }),
  }),
})
html = MiniReact.renderToMarkup(StatusBody, { t })
check('新帧 → 记忆数更新', html.includes('888'))
check('新帧 → 情绪条出现喜', html.includes('>喜<'))

// 验证状态页的真实 SSE → 心理状态 → 灯阵，以及点击在同一实例上被后续帧接管。
{
  const advance = (ms) => { now += ms; frame(now) }
  const push = (overrides) => {
    source.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus(overrides) }) })
    MiniReact.renderToTree(StatusBody, { t })
    advance(200)
  }
  const click = (clientX, clientY) => {
    faceProps.onClick({ currentTarget: canvas, clientX, clientY })
    advance(100)
  }
  const word = (text) => canvas.title.startsWith(`它的脸：${text}（`)
  const hasLight = (color) => [...lights.values()].includes(color)
  push({ stage: { current: { source: 'human' } } })
  check('真人上台时倾听，脸两侧有蓝色轮廓灯', word('在听你说') && hasLight('#729eff'))
  push({ stage: { current: { source: 'self' } } })
  check('自己的念头上台时有思考气泡', word('在想事') && hasLight('#ffc857'))
  push({ clock: { sleepiness: 0.9 } })
  check('困意上升时出现困倦表情', word('困了'))
  push({ loop: { resting: true } })
  check('休息和睡着是两个状态', word('休息中') && !faceProps['aria-disabled'])
  push({ loop: { urge: 0.85 } })
  check('冲动高时进入跃跃欲试', word('跃跃欲试'))
  click(15, 40)
  check('宽屏黑边不误触', word('跃跃欲试'))
  click(300, 30)
  check('点头顶亮粉色心形', word('摸头') && hasLight('#ff5c8a'))
  click(264, 120)
  check('戳左脸颊切换到单眼反应', word('戳脸') && hasLight('#ffc857'))
  click(300, 130)
  check('点正中嘴部切换到喂饭团', word('喂饭团'))
  push({ emotion: { dims: { 怒: 0.9 } } })
  check('新情绪帧不打断互动', word('喂饭团'))
  advance(1900)
  check('动作结束回到最新情绪并亮起怒气灯', word('怒') && hasLight('#ff5c8a'))
  faceProps.onKeyDown({ key: '1', preventDefault() {} })
  check('键盘复用同一套摸头互动', word('摸头'))
  push({ clock: { asleep: true }, stage: { pending: 2 } })
  click(300, 130)
  check('入睡立即中断互动，点击不唤醒', word('睡着了') && faceProps['aria-disabled'])
  push({ stage: { pending: 1 } })
  check('醒来按最新状态倾听，不重播旧动作', word('在听你说'))
  // 固定呼吸、眨眼和待机动作后，只比较不同情绪点亮的灯，避免动画导致假阳性。
  reducedMotion.matches = true
  push({ emotion: { dims: {} } })
  // 从实际画出的白色眼神光判断平视；不依赖组件内部坐标或整张截图。
  const glints = [...lights].filter(([, color]) => color === '#ffffff')
    .map(([pos]) => pos.split(',').map(Number)).filter(([, y]) => y < canvas.height * 0.7)
  const leftEye = glints.filter(([x]) => x < canvas.width / 2)
  const rightEye = glints.filter(([x]) => x > canvas.width / 2)
  const rows = (eye) => eye.map(([, y]) => y).sort().join(',')
  const centerX = (eye) => eye.reduce((sum, [x]) => sum + x, 0) / eye.length
  check('正脸平视时双眼等高、左右居中', leftEye.length > 0 && rows(leftEye) === rows(rightEye)
    && Math.abs((centerX(leftEye) + centerX(rightEye)) / 2 - canvas.width / 2) < canvas.width * 0.025)
  const faces = new Set()
  const lightPattern = () => JSON.stringify([...lights].sort())
  for (const dim of Object.keys(makeStatus().emotion.dims)) {
    push({ emotion: { dims: { [dim]: 0.9 } } })
    faces.add(lightPattern())
  }
  check('13 个主情绪都有不同的灯阵表现', faces.size === 13, `${faces.size} 种`)
  const still = lightPattern()
  advance(800)
  check('减少动态效果时同一表情静止', still === lightPattern())
  const wideBox = canvas.getBoundingClientRect
  canvas.getBoundingClientRect = () => ({ left: 40, top: 50, width: 200, height: 144 })
  click(172, 158)
  check('窄侧栏原侧脸嘴部位置现在是右脸颊', word('戳脸'))
  click(140, 156)
  check('窄侧栏点正中的嘴能喂饭', word('喂饭团'))
  advance(2200)
  check('减少动态效果时互动仍按时结束', still === lightPattern())
  canvas.getBoundingClientRect = wideBox
  reducedMotion.matches = false
  check('互动不写回或请求引擎', polls === 0)
}

// 坏帧：不该崩
source.fire('message', { data: '{not json' })
html = MiniReact.renderToMarkup(StatusBody, { t })
check('坏帧不崩', html.includes('data-lianxi-status="ready"'))
source.fire('message', { data: JSON.stringify({ type: 'other' }) })
html = MiniReact.renderToMarkup(StatusBody, { t })
check('非 status 帧被忽略', html.includes('data-lianxi-status="ready"'))

// ---------- [2] SSE 断了：退回轮询 ----------
console.log('\n[2] SSE 出错：自动退回轮询')
const pollsBefore = polls
source.fire('error', {})
await new Promise((resolve) => setTimeout(resolve, 30))
check('出错后起了轮询', polls > pollsBefore, `之前 ${pollsBefore}，现在 ${polls}`)

// 轮询拿到数据后，面板照常有内容
html = MiniReact.renderToMarkup(StatusBody, { t })
check('轮询兜底让面板有数据', html.includes('data-lianxi-status="ready"'), html.slice(0, 200))

// ---------- [3] 卸载清理 ----------
console.log('\n[3] 卸载')
MiniReact.unmountAll()
check('卸载后 EventSource 被关', source.closed === true)

// ---------- [4] 没有 EventSource：直接轮询 ----------
console.log('\n[4] 没有 EventSource：直接轮询')
delete globalThis.EventSource
FakeEventSource.instances = []
polls = 0
MiniReact.resetInstances()
html = MiniReact.renderToMarkup(StatusBody, { t })
await new Promise((resolve) => setTimeout(resolve, 30))
check('没有 EventSource 也起轮询', polls > 0, `轮询了 ${polls} 次`)
html = MiniReact.renderToMarkup(StatusBody, { t })
check('轮询让面板渲染完成', html.includes('data-lianxi-status="ready"'), html.slice(0, 200))
MiniReact.unmountAll()

// ---------- [5] 设置面板跟着配置走 ----------
console.log('\n[5] 设置面板跟着配置变')
globalThis.EventSource = FakeEventSource
FakeEventSource.instances = []
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/config')) {
    return { json: async () => ({ ok: true, config: makeStatus().config, secret: { configured: false, masked: null } }) }
  }
  return { json: async () => ({ ok: true, status: makeStatus() }) }
}
MiniReact.resetInstances()
let settingsHtml = MiniReact.renderToMarkup(SettingsBody, { t })
await new Promise((resolve) => setTimeout(resolve, 20))
settingsHtml = MiniReact.renderToMarkup(SettingsBody, { t })
check('设置面板渲染完成', settingsHtml.includes('data-lianxi-settings="ready"'), settingsHtml.slice(0, 200))
check('每日上限初始 30', settingsHtml.includes('value="30"'))

const settingsSource = FakeEventSource.instances[0]
check('设置面板也开了 EventSource', settingsSource !== undefined)

// 别人改了配置（比如直接编辑 config.json）
settingsSource.fire('message', {
  data: JSON.stringify({
    type: 'status',
    status: makeStatus({ config: { engineEnabled: true, dailyLimit: 55, museEnabled: false } }),
  }),
})
// NumberRow 的 draft 是自己的 state，靠 useEffect([value]) 跟 props 同步，
// 所以要再渲染一次才看得到新值（真实 React 里这是一次自动的重渲染）。
settingsHtml = MiniReact.renderToMarkup(SettingsBody, { t })
settingsHtml = MiniReact.renderToMarkup(SettingsBody, { t })
check('配置变了 → 每日上限跟着变', settingsHtml.includes('value="55"'), '没有跟着变')
// 精确断言：找到「内循环」那个开关，看它的 aria-checked。
const museRow = settingsHtml.match(/aria-label="内循环（自主醒来）"[^>]*aria-checked="(true|false)"|aria-checked="(true|false)"[^>]*aria-label="内循环（自主醒来）"/)
const museChecked = museRow === null ? null : (museRow[1] ?? museRow[2])
check('配置变了 → 内循环开关跟着关', museChecked === 'false', `aria-checked = ${museChecked}`)

MiniReact.unmountAll()

// ---------- 收尾 ----------
console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
