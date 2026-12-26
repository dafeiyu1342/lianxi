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
let frame, now = 0, faceProps, activeActor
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
let portraitPreference = 'pixel'
let motionPreference = null
const preferenceWrites = []
const w = {
  __ModuleLoader__: { load: (d) => { factory = d.factory } },
  localStorage: {
    getItem(key) {
      if (key === 'lianxi.portrait.v1') return portraitPreference
      if (key === 'lianxi.motion') return motionPreference
      return null
    },
    setItem(key, value) {
      if (key === 'lianxi.portrait.v1') portraitPreference = value
      if (key === 'lianxi.motion') motionPreference = value
      preferenceWrites.push([key, value])
    },
  },
}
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
      if (type?.name === 'ActorSurface' && props.active) activeActor = props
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
    experience: { revision: 0, at: null, source: null, reason: '', expression: '', processing: false },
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
let liveSource = source

// 推一帧
source.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ memory: 777 }) }) })
html = MiniReact.renderToMarkup(StatusBody, { t })
check('收到帧 → 面板渲染完成', html.includes('data-lianxi-status="ready"'), html.slice(0, 200))
check('帧里的记忆数显示出来了', html.includes('777'), html.match(/lx-card-value">(\d+)/)?.[1])
check('收到帧后没起轮询', polls === 0, `轮询了 ${polls} 次`)

source.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  experience: { revision: 8, at: 1764892800000, source: 'human', reason: '心里有些难受和低落', expression: '语气偏轻偏慢，不硬撑着装没事', processing: false },
}) }) })
html = MiniReact.renderToMarkup(StatusBody, { t })
check('显示受控感受原因模板', html.includes('心里有些难受和低落'))
check('显示受控表达倾向和 revision', html.includes('语气偏轻偏慢，不硬撑着装没事') && html.includes('data-lianxi-experience-revision="true">8'))
check('显示感受发生时间', html.includes(new Date(1764892800000).toLocaleString('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})))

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
  const click = async (clientX, clientY) => {
    faceProps.onClick({ currentTarget: canvas, clientX, clientY })
    await new Promise((resolve) => setTimeout(resolve, 0))
    advance(100)
  }
  const word = (text) => canvas.title.startsWith(`它的脸：${text}（`)
  const hasLight = (color) => [...lights.values()].includes(color)
  push({ experience: { revision: 1, source: 'human', processing: true } })
  check('处理中时倾听，脸两侧有蓝色轮廓灯', word('在听你说') && hasLight('#729eff'))
  push({ experience: { revision: 2, source: 'self', processing: false } })
  check('自主状态仍按身体节律表现', word('平静'))
  push({ clock: { sleepiness: 0.9 } })
  check('困意上升时出现困倦表情', word('困了'))
  push({ loop: { resting: true } })
  check('休息和睡着是两个状态', word('休息中') && !faceProps['aria-disabled'])
  push({ loop: { urge: 0.85 } })
  check('冲动高时进入跃跃欲试', word('跃跃欲试'))
  await click(15, 40)
  check('宽屏黑边不误触', word('跃跃欲试'))
  const okFetch = globalThis.fetch
  globalThis.fetch = async () => ({ json: async () => ({ ok:false, reason:'cooldown' }) })
  await click(300, 30)
  check('点阵模式被拒绝的摸头不播放成功表情', word('跃跃欲试'))
  globalThis.fetch = okFetch
  await click(300, 30)
  check('点头顶亮粉色心形', word('摸头') && hasLight('#ff5c8a'))
  await click(264, 120)
  check('戳左脸颊切换到单眼反应', word('戳脸') && hasLight('#ffc857'))
  await click(300, 130)
  check('点正中嘴部切换到喂饭团', word('喂饭团'))
  push({ emotion: { dims: { 怒: 0.9 } } })
  check('新情绪帧不打断互动', word('喂饭团'))
  advance(1900)
  check('动作结束回到最新情绪并亮起怒气灯', word('怒') && hasLight('#ff5c8a'))
  faceProps.onKeyDown({ key: '1', preventDefault() {} })
  await new Promise((resolve) => setTimeout(resolve, 0))
  check('键盘复用同一套摸头互动', word('摸头'))
  push({ clock: { asleep: true }, experience: { revision: 3, processing: true } })
  await click(300, 130)
  check('入睡立即中断互动，点击不唤醒', word('睡着了') && faceProps['aria-disabled'])
  push({ clock: { asleep: false }, experience: { revision: 4, processing: true } })
  check('醒来按最新处理状态倾听，不重播旧动作', word('在听你说'))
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
  const measured = valence => ({
    emotion: { dims: { 喜: .65, 悲: .64 }, mood: .4 },
    psyche: { coreAffect: { valence, arousal: .4, energy: 1 } },
  })
  push(measured(-.48))
  check('点阵同样表达相近的悲喜', word('悲喜交集'))
  const low = lightPattern()
  push(measured(.48))
  check('点阵表情随核心感受变化', low !== lightPattern())
  const still = lightPattern()
  advance(800)
  check('减少动态效果时同一表情静止', still === lightPattern())
  const wideBox = canvas.getBoundingClientRect
  canvas.getBoundingClientRect = () => ({ left: 40, top: 50, width: 200, height: 144 })
  await click(172, 158)
  check('窄侧栏原侧脸嘴部位置现在是右脸颊', word('戳脸'))
  await click(140, 156)
  check('窄侧栏点正中的嘴能喂饭', word('喂饭团'))
  advance(2200)
  check('减少动态效果时互动仍按时结束', still === lightPattern())
  canvas.getBoundingClientRect = wideBox
  reducedMotion.matches = false
}

// ---------- [1b] 默认立绘 / 图库 / 固定选择 / 交互 ----------
console.log('\n[1b] 立绘默认、图库与安全交互')
portraitPreference = null
preferenceWrites.length = 0
const interactionCalls = []
let nextInteractResult = { ok: true }
globalThis.fetch = async (url, options = {}) => {
  const path = String(url)
  if (path.endsWith('/interact')) {
    let body = {}
    try { body = JSON.parse(options.body || '{}') } catch {}
    interactionCalls.push({ body, headers: options.headers || {} })
    return { json: async () => nextInteractResult }
  }
  if (path.endsWith('/sleep')) return { json: async () => ({ ok: true }) }
  return { json: async () => ({ ok: true, status: makeStatus() }) }
}
const findNode = (node, predicate) => {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of node.children || []) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}
// 历史偏好指向已撤下的 04 时按自动模式显示，只有用户明确选择才允许改写本地存储。
{
  MiniReact.unmountAll()
  FakeEventSource.instances = []
  MiniReact.resetInstances()
  portraitPreference = '04'
  MiniReact.renderToMarkup(StatusBody, { t })
  const source = FakeEventSource.instances[0]
  const push = patch => {
    source.fire('message', { data: JSON.stringify({ type:'status', status:makeStatus(patch) }) })
    return MiniReact.renderToTree(StatusBody, { t })
  }
  const shown = tree => findNode(tree, n => n.props?.className === 'lx-portrait')?.props['data-art']
  const joy = push({ emotion:{ dims:{ 喜:.5 } } })
  const listening = push({ experience:{ processing:true } })
  check('旧偏好 04 按自动模式开心显示 02，倾听切到 03', shown(joy) === '02' && shown(listening) === '03')
  findNode(listening, n => n.props?.['data-lianxi-gallery'])?.props.onClick()
  const tree = MiniReact.renderToTree(StatusBody, { t })
  const auto = findNode(tree, n => n.props?.className === 'lx-light-act')
  check('旧偏好 04 以自动选中，不回写偏好、不再请求原图', auto?.props['aria-pressed'] === true &&
    portraitPreference === '04' && preferenceWrites.length === 0 &&
    [joy, listening, tree].every(view => !findNode(view, n => n.props?.src?.includes('/portrait?id=04'))))
  portraitPreference = null
}
MiniReact.unmountAll()
FakeEventSource.instances = []
MiniReact.resetInstances()
let portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
const portraitSource = FakeEventSource.instances[0]
liveSource = portraitSource
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ emotion: { dims: { 喜: 0.5 }, moodText: '平和' } }) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('默认使用立绘而不是像素 canvas', portraitHtml.includes('class=\"lx-portrait-img\"') && portraitHtml.includes('data-art=\"02\"') && !portraitHtml.includes('class=\"lx-face-canvas\"'))
check('默认插画模式未写入用户选择', preferenceWrites.length === 0)
let portraitTree = MiniReact.renderToTree(StatusBody, { t })
// 用真实订阅、真实组件和传给绘制层的参数，区分用户选择、短时动作和情绪切景。
const pushFeeling = (dims, coreAffect, overrides = {}) => {
  activeActor = null
  const status = makeStatus({ emotion: { dims, mood: .1 }, psyche: { coreAffect }, ...overrides })
  portraitSource.fire('message', { data: JSON.stringify({ type: 'status', status }) })
  const tree = MiniReact.renderToTree(StatusBody, { t })
  const caption = findNode(tree, n => n.props?.className === 'lx-face-caption')
  const theme = findNode(tree, n => n.props?.['data-lianxi-mood'])
  return { id: activeActor?.id, feeling: activeActor?.feeling, name: caption?.children[0],
    title: caption?.props.title, theme: theme?.props['data-lianxi-mood'] }
}
const tense = { valence: -.3, arousal: .59, energy: 1, text: '紧张、烦躁' }
const complex = { 喜: .7, 羞愧: .68, 无聊: .63, 悲: .28, 忧: .3, 怒: .26, 内疚: .24 }
const conflict = pushFeeling(complex, tense)
check('最高维为喜，但真实合力为负，取核心感受驱动立绘和表情',
  conflict.id === '01' && conflict.feeling === -.3 && conflict.theme === 'hot' && conflict.name === '心情复杂')
const quiet = pushFeeling(complex, { ...tense, arousal: .30, text: '低落、没劲' })
check('同一负向感受，唤醒度降低时转入低落场景', quiet.id === '08' && quiet.feeling === -.3)
const neutral = { valence: 0, arousal: .38, energy: 1, text: '平静' }
const close = [{ 喜: .2001, 悲: .20 }, { 悲: .2001, 喜: .20 }, { 悲: .20, 喜: .20 }, { 喜: .20, 悲: .20 }]
  .map(dims => pushFeeling(dims, neutral))
check('喜悲势均力敌时显示混合感受，零效价不被心境或字段顺序覆盖',
  close.every(item => item.feeling === 0 && item.name === '悲喜交集' && item.title === item.name))
check('同分、近似同分、颠倒键序均不闪图', new Set(close.map(item => item.id)).size === 1)
const warm = { valence: .25, arousal: .36, energy: 1, text: '放松、满足' }
const tied = [{ 感激: .5, 喜: .5 }, { 喜: .5, 感激: .5 }, { 感激: .51, 喜: .5 }]
  .map(dims => pushFeeling(dims, warm))
const grateful = pushFeeling({ 感激: .6, 喜: .5 }, warm)
check('同向感受接近时保持喜悦，感激明确领先后切换为温暖主题',
  tied.every(item => item.id === '02' && item.theme === 'joy') && grateful.id === '02' && grateful.theme === 'warm')
// 首先有明确正向感受，随后收到真实的混合帧。上一帧的方向不应抢走新帧的混合表达。
const dual = { 喜: .216, 悲: .102 }
const interwoven = { valence: .08, arousal: .44, energy: 1, text: '心绪交织' }
const both = pushFeeling(dual, interwoven)
check('核心感受已转为混合，即使较弱一侧不足一半也显示悲喜交集',
  both.name === '悲喜交集' && both.id === '07' && both.feeling === .08)
pushFeeling({ 喜: .225, 悲: .15 }, { ...interwoven, valence: .05 })
const faded = pushFeeling({ 喜: .1157, 悲: .0954 }, { ...neutral, valence: .02 })
check('混合余韵回落到平静时，清除混合文案并回到时段图', faded.name === '平静' && faded.id === '03')
check('仅文案或旧帧缺少核心数值时，继续按维度选图',
  pushFeeling(dual, { text: '平和' }).id === '02' && pushFeeling(dual, undefined).id === '02')
pushFeeling({ 喜: .000519, 悲: .001611 }, neutral)
const settled = MiniReact.renderToMarkup(StatusBody, { t })
check('长期无新刺激后，低于显示精度的余量不留下 0.00 情绪条',
  settled.includes(t('status.emotion.none')) && !settled.includes('class="lx-bar-row"'))
pushFeeling({ 喜: .005, 悲: .00499 }, neutral)
const residual = MiniReact.renderToMarkup(StatusBody, { t })
check('两位小数能显示的微弱感受仍保留', residual.includes('class="lx-bar-label">喜<')
  && !residual.includes('class="lx-bar-label">悲<') && residual.includes('class="lx-bar-value">0.01<'))
const old = { text: '平和' }
const boundary = [.121, .119, .121, .119, .07].map(喜 => pushFeeling({ 喜 }, old))
check('旧帧只有文字时沿用原画驱动，阈值附近不反复换景',
  boundary.map(item => item.id).join() === '02,02,02,02,03' && boundary[0].feeling > 0)
check('核心感受不覆盖工作、倾听、睡眠优先级',
  pushFeeling(complex, tense, { config: { workModeEnabled: true } }).id === '07'
  && pushFeeling(complex, tense, { experience: { processing: true } }).id === '03'
  && pushFeeling(complex, tense, { clock: { asleep: true } }).id === '09'
  && pushFeeling(complex, tense).id === '01')
check('感受推送不写用户偏好或触发触摸', !preferenceWrites.length && !interactionCalls.length)
pushFeeling({ 喜: .5 }, undefined)
const galleryButton = findNode(portraitTree, (node) => node.props?.['data-lianxi-gallery'] === true)
check('图库按钮存在且可打开', typeof galleryButton?.props?.onClick === 'function')
galleryButton?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
check('点击图库后画廊打开', findNode(portraitTree, (node) => node.props?.className === 'lx-gallery') !== null)
{
  const ids = ['01', '02', '03', '05', '06', '07', '08', '09', '10', '11']
  const gallery = () => findNode(portraitTree, n => n.props?.className === 'lx-gallery')
  const thumbs = () => findNode(gallery(), n => n.props?.className === 'lx-thumbs')?.children || []
  const thumb = id => thumbs().find(n => n.props?.['data-art'] === id)
  check('相册十张缩略图按原编号排序，图片地址与按钮一一对应', thumbs().length === ids.length &&
    thumbs().every((n, i) => n.props['data-art'] === ids[i] && n.children[0]?.props.src.endsWith('/portrait?id=' + ids[i] + '&poster=first')))
  check('相册无 04，新增两张原画有独立名称', !thumb('04') &&
    thumb('10')?.props.title === '花庭鲸影' && thumb('11')?.props.title === '晨光初醒')
  const select = id => {
    thumb(id)?.props.onClick()
    portraitTree = MiniReact.renderToTree(StatusBody, { t })
  }
  const move = (key, id) => {
    let prevented = false
    gallery()?.props.onKeyDown({ key, preventDefault() { prevented = true } })
    portraitTree = MiniReact.renderToTree(StatusBody, { t })
    const header = findNode(gallery(), n => n.props?.className === 'lx-gallery-head')
    const counter = findNode(header, n => n.props?.['aria-live'] === 'polite')?.children.join('').replace(/\s/g, '')
    const ordinal = ids.indexOf(id) + 1
    const title = findNode(gallery(), n => n.props?.className === 'lx-scene-title')?.children[0]?.children.join('')
    const preview = findNode(gallery(), n => n.props?.className === 'lx-scene-full')
    check(key + ' 切到 ' + id + ' 并显示实际位置 ' + ordinal + '/10', prevented &&
      thumb(id)?.props['aria-pressed'] === true && thumbs().filter(n => n.props['aria-pressed']).length === 1 &&
      preview?.props['data-scene'] === id && title === id + ' · ' + t('portrait.scene.' + id) &&
      counter === ordinal + '/10', counter)
  }
  select('03')
  move('ArrowRight', '05')
  move('ArrowLeft', '03')
  select('09')
  move('ArrowRight', '10')
  move('ArrowRight', '11')
  move('ArrowRight', '01')
  move('ArrowLeft', '11')
  move('Home', '01')
  move('End', '11')
  check('切换预览不会保存偏好或提交互动', preferenceWrites.length === 0 && interactionCalls.length === 0)
}
const art08 = findNode(portraitTree, (node) => node.type === 'button' && node.props?.['data-art'] === '08')
art08?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const applyArt = findNode(portraitTree, (node) => node.type === 'button' && node.props?.className === 'lx-primary' && typeof node.props?.onClick === 'function')
check('图库允许固定选择一张立绘', typeof art08?.props?.onClick === 'function' && typeof applyArt?.props?.onClick === 'function')
applyArt?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
check('固定选择写入本地偏好并关闭图库', portraitPreference === '08' && findNode(portraitTree, (node) => node.props?.className === 'lx-gallery') === null)
const fixed = pushFeeling(complex, tense)
check('手动固定只锁场景，表情仍跟随核心感受', fixed.id === '08' && fixed.feeling === -.3)
const fixedMixed = pushFeeling(dual, interwoven)
check('混合帧更新文案和表情，不覆盖固定选择',
  fixedMixed.id === '08' && fixedMixed.feeling === .08 && fixedMixed.name === '悲喜交集')
const reopenGallery = findNode(portraitTree, (node) => node.props?.['data-lianxi-gallery'] === true)
reopenGallery?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const useAuto = findNode(portraitTree, (node) => node.type === 'button' && node.props?.className === 'lx-light-act')
useAuto?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
check('图库可恢复自动选图', portraitPreference === 'auto' && findNode(portraitTree, (node) => node.props?.className === 'lx-gallery') === null)

// 状态推送应更新 activity；固定立绘只锁图片，不锁状态描述。
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  experience: { processing: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态推送：处理中显示倾听与倾听立绘', portraitHtml.includes('data-lianxi-activity="listening"') && portraitHtml.includes('data-art="03"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: true, workModeEnabled: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态推送：工作模式显示工作与工作立绘', portraitHtml.includes('data-lianxi-activity="working"') && portraitHtml.includes('data-art="07"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ loop: { resting: true } }) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态推送：休息显示休息立绘', portraitHtml.includes('data-lianxi-activity="rest"') && portraitHtml.includes('data-art="08"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ clock: { tired: true } }) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态推送：困倦显示困倦立绘', portraitHtml.includes('data-lianxi-activity="drowsy"') && portraitHtml.includes('data-art="08"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: true, workModeEnabled: true }, loop: { resting: true }, clock: { tired: true },
  experience: { processing: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态优先级：倾听高于休息、困倦和工作', portraitHtml.includes('data-lianxi-activity="listening"') && portraitHtml.includes('data-art="03"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: true, workModeEnabled: true }, loop: { resting: true }, clock: { tired: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态优先级：休息高于困倦和工作', portraitHtml.includes('data-lianxi-activity="rest"') && portraitHtml.includes('data-art="08"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: true, workModeEnabled: true }, clock: { tired: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态优先级：困倦高于工作', portraitHtml.includes('data-lianxi-activity="drowsy"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: false, workModeEnabled: true }, clock: { asleep: true }, experience: { processing: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态优先级：暂停高于睡眠、倾听和工作', portraitHtml.includes('data-lianxi-activity="paused"'))
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: true, workModeEnabled: true }, clock: { asleep: true }, experience: { processing: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('状态优先级：睡眠高于倾听和工作', portraitHtml.includes('data-lianxi-activity="asleep"') && portraitHtml.includes('data-art="09"'))

// 固定图跟随 activity 状态变化，图本身保持选择；本地动效偏好可往返切换。
const openFixedGallery = findNode(portraitTree, (node) => node.props?.['data-lianxi-gallery'] === true)
openFixedGallery?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const selectFixedArt = findNode(portraitTree, (node) => node.type === 'button' && node.props?.['data-art'] === '08')
selectFixedArt?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const applyFixedArt = findNode(portraitTree, (node) => node.type === 'button' && node.props?.className === 'lx-primary')
applyFixedArt?.props?.onClick()
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
  config: { engineEnabled: true, workModeEnabled: true }, experience: { processing: true },
}) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('固定选择保留 data-art，同时 activity 仍随状态推送变化', portraitHtml.includes('data-lianxi-activity="listening"') && portraitHtml.includes('data-art="08"'))
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const openMotionGallery = findNode(portraitTree, (node) => node.props?.['data-lianxi-gallery'] === true)
openMotionGallery?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const motionToggle = findNode(portraitTree, (node) => node.props?.className === 'lx-motion')
check('图库动效开关初始为开且可切换', motionToggle?.props?.['aria-pressed'] === true && typeof motionToggle?.props?.onClick === 'function')
motionToggle?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const motionOff = findNode(portraitTree, (node) => node.props?.className === 'lx-motion')
check('关闭动效同步到本地偏好与立绘状态', motionPreference === 'still' && motionOff?.props?.['aria-pressed'] === false && findNode(portraitTree, (node) => node.props?.['data-motion'] === 'still') !== null)
motionOff?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
check('重新开启动效同步到本地偏好', motionPreference === 'live' && findNode(portraitTree, (node) => node.props?.className === 'lx-motion')?.props?.['aria-pressed'] === true)

const auditionArt = findNode(portraitTree, (node) => node.type === 'button' && node.props?.['data-art'] === '05')
auditionArt?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
check('图库可切换试播立绘且不固定选择', portraitPreference === '08' && findNode(portraitTree, (node) => node.type === 'button' && node.props?.['data-art'] === '05')?.props?.['aria-pressed'] === true)
const callsBeforeAudition = interactionCalls.length
for (const kind of ['pat', 'poke', 'feed']) {
  const audition = findNode(portraitTree, (node) => node.props?.['data-preview-action'] === kind)
  audition?.props?.onClick()
  portraitTree = MiniReact.renderToTree(StatusBody, { t })
  const activeArt = findNode(portraitTree, (node) => node.props?.className === 'lx-scene-full')
  const action = findNode(portraitTree, (node) => node.props?.['data-preview-action'] === kind)
  check(`图库试播 ${kind} 不提交真实互动且保留试播图`, interactionCalls.length === callsBeforeAudition && activeArt?.props?.['aria-label']?.startsWith(t('portrait.scene.05')) && action?.props?.['data-playing'] === true)
}
const closeAudition = findNode(portraitTree, (node) => node.props?.['aria-label'] === t('portrait.close') && typeof node.props?.onClick === 'function')
closeAudition?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus() }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('关闭图库后固定图片仍在主面板', portraitHtml.includes('data-art="08"'))
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const returnToAutoGallery = findNode(portraitTree, (node) => node.props?.['data-lianxi-gallery'] === true)
returnToAutoGallery?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const returnToAuto = findNode(portraitTree, (node) => node.props?.className === 'lx-light-act')
returnToAuto?.props?.onClick()
portraitTree = MiniReact.renderToTree(StatusBody, { t })
check('回归自动选图后由状态控制睡眠图片', portraitPreference === 'auto')

// 用户点到三个独立操作按钮时，宿主只收到 kind + eventId。
for (const kind of ['pat', 'poke', 'feed']) {
  const button = findNode(portraitTree, (node) => node.type === 'button' && node.props?.['data-lianxi-interact'] === kind)
  check(`${kind} 互动按钮可用`, typeof button?.props?.onClick === 'function' && button.props.disabled !== true)
  button?.props?.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({
    emotion: { dims: { 悲: 0.8 } }, experience: { processing: false },
  }) }) })
  portraitTree = MiniReact.renderToTree(StatusBody, { t })
  check(`${kind} 收到成功回执后状态变化仍沿用点击时的立绘`, findNode(portraitTree, (node) => node.props?.['data-art'] === '03') !== null)
}
check('三种互动只发送 kind 与 eventId', interactionCalls.length === 3 && new Set(interactionCalls.map(({ body }) => body.eventId)).size === 3 && interactionCalls.every(({ body }) => Object.keys(body).sort().join(',') === 'eventId,kind' && body.kind && typeof body.eventId === 'string' && body.eventId.length > 0))
check('互动请求未携带额外 headers', interactionCalls.every(({ headers }) => Object.keys(headers).every((key) => !/authorization|cookie|token/i.test(key))))
nextInteractResult = { ok: false, reason: 'cooldown' }
const cooldownButton = findNode(portraitTree, (node) => node.type === 'button' && node.props?.['data-lianxi-interact'] === 'pat')
cooldownButton?.props?.onClick()
await new Promise((resolve) => setTimeout(resolve, 0))
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('互动冷却错误显示安全提示', portraitHtml.includes(t('portrait.slow')))
nextInteractResult = { ok: true }

portraitSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ clock: { asleep: true } }) }) })
portraitHtml = MiniReact.renderToMarkup(StatusBody, { t })
check('自动睡眠时选择睡眠立绘并禁用互动', portraitHtml.includes('data-art=\"09\"') && /data-lianxi-interact=\"pat\"[^>]*disabled/.test(portraitHtml))
portraitTree = MiniReact.renderToTree(StatusBody, { t })
const asleepPat = findNode(portraitTree, (node) => node.props?.['data-lianxi-interact'] === 'pat')
const callsBeforeSleepTap = interactionCalls.length
asleepPat?.props?.onClick?.()
await new Promise((resolve) => setTimeout(resolve, 0))
check('睡着时点互动不发送请求', interactionCalls.length === callsBeforeSleepTap)
globalThis.fetch = async () => {
  polls++
  return { json: async () => ({ ok: true, status: makeStatus() }) }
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
liveSource.fire('error', {})
await new Promise((resolve) => setTimeout(resolve, 30))
check('出错后起了轮询', polls > pollsBefore, `之前 ${pollsBefore}，现在 ${polls}`)

// 轮询拿到数据后，面板照常有内容
html = MiniReact.renderToMarkup(StatusBody, { t })
check('轮询兜底让面板有数据', html.includes('data-lianxi-status="ready"'), html.slice(0, 200))

// 已有缓存后断线，再挂载另一个面板。两边都应保留快照，同时禁用真实互动。
const onlineFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('offline') }
const recovery = { data: JSON.stringify({ type:'status', status:makeStatus({ memory:789 }) }) }
liveSource.fire('message', recovery)
liveSource.fire('error', {})
await new Promise(resolve => setTimeout(resolve, 0))
function SecondStatus() { return MiniReact.createElement(StatusBody, { t }) }
MiniReact.renderToMarkup(SecondStatus, {})
const disconnected = [StatusBody, SecondStatus].map(body => MiniReact.renderToMarkup(body, { t }))
check('断线后新旧面板均保留快照且禁用互动', disconnected.every(markup =>
  markup.includes('789') && markup.includes('data-lianxi-activity="offline"') && /data-lianxi-interact="pat"[^>]*disabled/.test(markup)))
globalThis.fetch = onlineFetch
liveSource.fire('message', recovery)
check('收到恢复帧后新旧面板同步恢复', [StatusBody, SecondStatus].every(body => {
  const markup = MiniReact.renderToMarkup(body, { t })
  return markup.includes('data-lianxi-activity="awake"') && !/data-lianxi-interact="pat"[^>]*disabled/.test(markup)
}))

// ---------- [3] 卸载清理 ----------
console.log('\n[3] 卸载')
MiniReact.unmountAll()
check('卸载后 EventSource 被关', liveSource.closed === true)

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

// ---------- [6] DSH 子路径与 SSE 恢复竞态 ----------
console.log('\n[6] DSH 子路径与断线恢复')
function loadStatusAt(baseURI, origin) {
  doc.baseURI = baseURI
  w.location = { origin }
  let loadedFactory = null
  const priorLoader = w.__ModuleLoader__
  w.__ModuleLoader__ = { load: (definition) => { loadedFactory = definition.factory } }
  new Function('window', 'document', 'performance', 'requestAnimationFrame', 'IntersectionObserver', 'matchMedia', 'getComputedStyle',
    readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))(
    w, doc, { now: () => now }, (fn) => { frame = fn },
    class { constructor(cb) { this.cb = cb } observe() { this.cb([{ isIntersecting: true }]) } disconnect() {} },
    () => reducedMotion, () => ({ getPropertyValue: () => '' }),
  )
  w.__ModuleLoader__ = priorLoader
  const loaded = loadedFactory((name) => {
    if (name !== 'react') throw new Error(`意外 require：${name}`)
    return {
      createElement: MiniReact.createElement,
      useState: MiniReact.useState,
      useEffect: MiniReact.useEffect,
      useCallback: MiniReact.useCallback,
      useRef: MiniReact.useRef,
    }
  })
  loaded.apply(ctx)
  return slots.slice().reverse().find((slot) => slot.options.key?.endsWith('#status'))?.component
}

for (const scenario of [
  { name: '同源 /ui/ base', base: 'https://example.test/ui/', origin: 'https://example.test', api: '/ui/api/lianxi' },
  { name: '跨源 base 回退到页面 origin', base: 'https://third.example/ui/', origin: 'https://example.test', api: 'https://example.test/api/lianxi' },
  { name: 'file:// 回退根 API', base: 'file:///tmp/panel/index.html', origin: 'null', api: '/api/lianxi' },
]) {
  MiniReact.unmountAll()
  MiniReact.resetInstances()
  FakeEventSource.instances = []
  const requests = []
  globalThis.EventSource = FakeEventSource
  globalThis.fetch = async (url) => {
    requests.push(String(url))
    return { json: async () => ({ ok: true, status: makeStatus() }) }
  }
  const BaseStatusBody = loadStatusAt(scenario.base, scenario.origin)
  MiniReact.renderToMarkup(BaseStatusBody, { t })
  const baseSource = FakeEventSource.instances[0]
  check(`${scenario.name}: EventSource URL`, baseSource?.url === scenario.api + '/events', baseSource?.url)
  baseSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus() }) })
  const baseHtml = MiniReact.renderToMarkup(BaseStatusBody, { t })
  check(`${scenario.name}: portrait URL`, baseHtml.includes(`src="${scenario.api}/portrait?id=`))
  baseSource?.fire('error', {})
  await new Promise((resolve) => setTimeout(resolve, 0))
  check(`${scenario.name}: status 请求留在预期 API`, requests.includes(scenario.api + '/status'), requests.join(', '))
  check(`${scenario.name}: 没有向第三方发请求`, requests.every((url) => !url.startsWith('https://third.example/')))
}

MiniReact.unmountAll()
MiniReact.resetInstances()
FakeEventSource.instances = []
globalThis.EventSource = FakeEventSource
let finishStaleStatus
const raceRequests = []
globalThis.fetch = async (url) => {
  raceRequests.push(String(url))
  return await new Promise((resolve) => { finishStaleStatus = resolve })
}
const RaceStatusBody = loadStatusAt('https://example.test/ui/', 'https://example.test')
MiniReact.renderToMarkup(RaceStatusBody, { t })
const raceSource = FakeEventSource.instances[0]
raceSource?.fire('error', {})
check('断线时启动一次延迟 /status 请求', raceRequests.length === 1 && raceRequests[0] === '/ui/api/lianxi/status', raceRequests.join(', '))
raceSource?.fire('message', { data: JSON.stringify({ type: 'status', status: makeStatus({ memory: 8888 }) }) })
let raceHtml = MiniReact.renderToMarkup(RaceStatusBody, { t })
check('SSE 恢复先显示新状态', raceHtml.includes('8888'))
finishStaleStatus?.({ json: async () => ({ ok: true, status: makeStatus({ memory: 1111 }) }) })
await new Promise((resolve) => setTimeout(resolve, 0))
raceHtml = MiniReact.renderToMarkup(RaceStatusBody, { t })
check('旧轮询返回不能覆盖恢复 SSE 的新状态', raceHtml.includes('8888') && !raceHtml.includes('1111'))
MiniReact.unmountAll()

// ---------- 收尾 ----------
console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
