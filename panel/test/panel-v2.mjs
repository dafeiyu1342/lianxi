// test/panel-v2.mjs
// 面板第二版：新区块（脑区/神经化学/性格/自我/心境/欲望）、时间与困意修复、
// 共用一条 SSE、变化检测覆盖新字段、推送帧不随记忆增长。
//
// 全部用真引擎的真数据；浏览器半边用假 window/document/EventSource + mini-react。
// 跑法：node test/panel-v2.mjs [引擎目录]

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as MiniReact from './mini-react.mjs'

const ENGINE_ROOT = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

// ---------- 真引擎 + 一些真的经历 ----------
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-v2-'))
const { createBrain } = await import(pathToFileURL(join(ENGINE_ROOT, 'src/core/brain.js')).href)
const { EngineHost } = await import(pathToFileURL(join(PANEL_ROOT, 'src/engine.js')).href)
const brain = createBrain({ dataRoot })

await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
check('三条经历已经生效', brain.view().revision === 3)
brain.tunnel.plant('炉子烫到手好难过', { id: 'sad1', emotion: { name: '悲', value: 0.8 } })
brain.tunnel.plant('鱼汤很好喝', { id: 'k1', semantic: true })           // 加工出来的常识 → 颞叶长出来
brain.tunnel.plant('我是个爱吃鱼的人', { id: 's1', kind: 'self', origin: 'self' })   // 对自己的认识 → 内侧前额叶
for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 }, { hold: 0.7 })
for (let i = 0; i < 3; i++) brain.noteReply('抱歉，我弄错了')
for (let i = 0; i < 3; i++) brain.noteAgency('paint', 1, { label: '画画' })
brain.noteAgency('paint', 0, { label: '画画' })
brain.recall('鱼')                 // 主动想起别的事有一半机会打断反刍，所以反刍放在它后面设
brain.emotion.fixate('sad1')
await brain.receive({ windowId: 'A', payload: '抱歉，我刚才说话重了' })
const viewGuard = Object.create(EngineHost.prototype)
viewGuard.brain = brain
const view = JSON.parse(JSON.stringify(viewGuard.status()))
check('面板快照不含合成私聊原句', !JSON.stringify(view).includes('我怕炉子烫'))
check('真实道歉场景保留受控情绪原因模板', view.experience.reason.includes('歉意') && view.experience.expression.length > 0)

// 只放行由互动产生的固定文案，近期次数、熟悉度和外部附加文字均不进入状态流。
const { interactionProfile } = await import(pathToFileURL(join(ENGINE_ROOT, 'src/emotion/interaction.js')).href)
const interactionView = profile => EngineHost.prototype.status.call({
  brain: { view: () => ({ experience: { source: 'interaction', ...profile } }) },
}).experience
for (const kind of ['pat', 'poke', 'feed']) {
  const first = interactionProfile(kind, { at: 0 })
  for (const input of [{}, { history: first.history }, { affect: { energy: .1 } },
    { history: { at: 0, familiarity: .8 } }, { history: { at: 0, recent: { feed: 5 } } }]) {
    const profile = interactionProfile(kind, { at: 4000, ...input })
    const safe = interactionView(profile)
    check(kind + ' 反馈文案可见，面板适应值不外传', safe.reason === profile.reason && safe.expression === profile.expression
      && !('familiarity' in safe) && !('history' in safe))
  }
  const injected = interactionView({ reason: first.reason + 'PRIVATE', expression: first.expression + 'PRIVATE' })
  check(kind + ' 反馈不允许附加任意文字', !injected.reason && !injected.expression)
}

// ---------- 假浏览器 + client.js ----------
let factory = null
const doc = {
  head: { appendChild: () => {} },
  createElement: (tag) => ({ tag, dataset: {}, textContent: '' }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
}
new Function('window', 'document', readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (d) => { factory = d.factory } } }, doc)
const exports = factory(() => ({
  createElement: MiniReact.createElement, useState: MiniReact.useState, useEffect: MiniReact.useEffect,
  useCallback: MiniReact.useCallback, useRef: MiniReact.useRef,
}))
let dicts = {}
const slots = []
const ctx = {
  locale: {
    bind: () => (key, args) => {
      let text = dicts.zh?.[key] ?? key
      if (args !== undefined) for (const [n, v] of Object.entries(args)) text = text.replace(`{${n}}`, String(v))
      return text
    },
    register: (ns, d) => { dicts = d },
  },
  effect: (fn) => fn(),
  sidebarRightTabs: { register: () => () => {} },
  slots: { inject: (name, register) => register(), register: (options, component) => { slots.push({ options, component }); return () => {} } },
}
exports.apply(ctx)
const StatusBody = slots.find((s) => s.options.key.endsWith('#status')).component
const SettingsBody = slots.find((s) => s.options.key.endsWith('#settings')).component
const t = ctx.locale.bind('lianxiPanel')

class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.handlers = new Map(); this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn) }
  fire(type, payload) { for (const fn of this.handlers.get(type) ?? []) fn(payload) }
  close() { this.closed = true }
}
globalThis.EventSource = FakeEventSource
let fetches = 0
const ownerConfig = Object.fromEntries(Object.entries(brain.config).filter(([key]) => key !== 'privateSessionGroups'))
globalThis.fetch = async (url) => {
  fetches++
  return { json: async () => String(url).endsWith('/config')
    ? { ok: true, config: ownerConfig, secret: { configured: false, masked: null } }
    : { ok: true, status: view } }
}

const frame = (status) => ({ data: JSON.stringify({ type: 'status', status }) })

function fresh() {
  MiniReact.resetInstances()
  FakeEventSource.instances = []
}

// ============ [1] 新区块：真引擎的真数据 ============
console.log('\n[1] 状态页渲染新区块')
fresh()
MiniReact.renderToMarkup(StatusBody, { t })
FakeEventSource.instances[0].fire('message', frame(view))
let html = MiniReact.renderToMarkup(StatusBody, { t })
check('渲染完成', html.includes('data-lianxi-status="ready"'), html.slice(0, 160))
for (const id of ['regions', 'neuro', 'psyche', 'self']) check(`有「${id}」折叠区块`, html.includes(`data-lianxi-fold="${id}"`))
check('折叠区块用原生 <details>', html.includes('<details'))
check('脑区区块默认展开', /<details[^>]*data-lianxi-fold="regions"[^>]*open/.test(html) || /<details[^>]*open[^>]*data-lianxi-fold="regions"/.test(html))

// 脑区
for (const name of ['海马', '颞叶', '腹侧视觉区', '杏仁核', '纹状体', '前额叶', '扣带回', '内侧前额叶']) {
  check(`脑区列出「${name}」`, html.includes(`>${name}<`))
}
check('还没长出来的脑区标出来', html.includes('还没长出来'))
check('杏仁核标「不存内容」', html.includes('不存内容，只打标记'))
check('发育顺序：长出来的区带序号', /data-lianxi-development[^>]*>.*1 海马/.test(html), html.match(/data-lianxi-development.{0,200}/)?.[0])
check('颞叶因常识长出来了', view.tunnel.regions.find((r) => r.key === 'temporal').developed === true)
check('内侧前额叶因自我认识长出来了', view.tunnel.regions.find((r) => r.key === 'medial').developed === true)
check('最活跃的神经元列出', html.includes('data-lianxi-hot'))
check('脑区摘要显示神经元与隧道数', /\d+ 个神经元 · \d+ 条隧道/.test(html))

// 神经化学
check('递质 4 种', ['多巴胺', '去甲肾上腺素', '乙酰胆碱', '血清素'].every((n) => html.includes(`>${n}<`)))
check('激素 2 种', ['皮质醇', '催产素'].every((n) => html.includes(`>${n}<`)))

// 性格
check('性格区说明没有预设轴', html.includes('没有预设的性格轴'))
check('在乎的事保留权重但隐藏原句', html.includes('data-lianxi-cares') && html.includes('一件在乎的事') && !html.includes('我怕炉子烫'))
check('在乎带好受/难受', html.includes('多半让她难受') || html.includes('好受难受都有过'))
check('习惯保留次数但使用通用名称', html.includes('data-lianxi-habits') && html.includes('一种常用做法') && html.includes('×3'))
check('面板不把全局状态归给当前浏览者', !html.includes('和你 ') && !html.includes('亲近度'))

// 自我
check('自我描述原文不随状态流显示', html.includes('data-lianxi-self-prompt-private') && !html.includes('我：'))
check('能动感保留成败次数但隐藏标签', html.includes('data-lianxi-agency') && html.includes('3/4') && !html.includes('画画'))
check('不对劲细节隐藏但保留数量', html.includes('data-lianxi-conflicts') && !html.includes('和预想的不一样') && (view.self.conflictsCount === 0 || html.includes('细节不通过状态流展示')))
check('知不知道区块在', html.includes('data-lianxi-know'))
check('新奇感显示', html.includes('新奇感'))

// 浮现与重评
check('浮现：当下情境/抑制连接/话到嘴边', html.includes('data-lianxi-recall') && html.includes('当下情境') && html.includes('竞争压住') && html.includes('纠正压住') && html.includes('话到嘴边'))
check('浮现数字来自引擎', new RegExp(`当下情境 ${view.recall.context}`).test(html), JSON.stringify(view.recall))
check('性格：换个角度想的本事', html.includes('换个角度想的本事'))

// 心境 / 压着 / 反刍 / 混合 / 欲望
check('心境条', html.includes('data-lianxi-bipolar') && html.includes(view.emotion.moodText))
check('压着没流露的', Object.keys(view.emotion.pent).length > 0 && html.includes('data-lianxi-pent'))
check('反刍提示带出那件事', html.includes('data-lianxi-rumination'))
check('混合感受', view.emotion.blends.length > 0 ? html.includes('data-lianxi-blends') : true)
check('想要的强度保留但名称通用', html.includes('data-lianxi-desires') && view.loop.desires.length > 0 && html.includes('一件想做的事'))
check('身体的感觉', html.includes('data-lianxi-core-affect') && html.includes(view.psyche.coreAffect.text))

// ============ [2] 时间与困意 ============
console.log('\n[2] 时间显示与困意')
function renderWith(overrides) {
  fresh()
  MiniReact.renderToMarkup(StatusBody, { t })
  FakeEventSource.instances[0].fire('message', frame({ ...view, ...overrides }))
  return MiniReact.renderToMarkup(StatusBody, { t })
}
const privateMarker = 'SYNTHETIC_PRIVATE_RELATIONSHIP'
const aggregate = { chatDays:7, visits:12, turns:42 }
const relationshipView = relationshipSummary => EngineHost.prototype.status.call({
  brain: { view: () => ({
    relationshipSummary, relationship:{ trust:.9123, owner:privateMarker }, sessionId:privateMarker, evidence:[privateMarker],
    psyche:{ trust:.9123, closenessText:privateMarker, coreAffect:{ valence:.1, text:'平静', evidence:privateMarker } },
    voice:{ turns:42, trust:.9123, evidence:[privateMarker], avg:{ laugh:.3, [privateMarker]:.7 } },
  }) },
})
const publicView = relationshipView({ ...aggregate, owner:privateMarker, contacts:[privateMarker], trust:.9123 })
check('关系输出只含三项非负整数', JSON.stringify(publicView.relationshipSummary) === JSON.stringify(aggregate)
  && !JSON.stringify(publicView).includes(privateMarker) && !JSON.stringify(publicView).includes('.9123'))
const summaryHtml = renderWith(publicView)
check('自我页明确显示汇总口径与三项指标', summaryHtml.includes('关系概览') && summaryHtml.includes('汇总所有会话')
  && Object.entries(aggregate).every(([k,v])=>summaryHtml.includes('data-lianxi-total="'+k+'">'+v+'<')))
for (const wrong of [undefined, null, {}, [], { ...aggregate, chatDays:-1 }, { ...aggregate, visits:1.5 }, { ...aggregate, turns:'42' }]) {
  check('无效或旧版汇总不显示 '+JSON.stringify(wrong), !Object.hasOwn(relationshipView(wrong),'relationshipSummary') &&
    !renderWith({ relationshipSummary:wrong }).includes('data-lianxi-relationship'))
}
check('从未交流时保留真实的零值', renderWith({ relationshipSummary:{chatDays:0,visits:0,turns:0} }).includes('data-lianxi-total="turns">0<'))
const c = view.clock
let h2 = renderWith({ clock: { ...c, hour: 14.5 } })
check('14.5 小时显示成 14:30', h2.includes('14:30'))
check('不再出现 14.5:00', !h2.includes('14.5:00'))
check('3.167 → 03:10', renderWith({ clock: { ...c, hour: 3.167 } }).includes('03:10'))
check('23.99 → 23:59', renderWith({ clock: { ...c, hour: 23.99 } }).includes('23:59'))
check('0 → 00:00', renderWith({ clock: { ...c, hour: 0 } }).includes('00:00'))

h2 = renderWith({ clock: { ...c, tired: false, pressure: 0.62, sleepiness: 0.62 } })
check('困意条显示 pressure（0.62），不是布尔 tired', h2.includes('0.62'))
check('没到困的时候没有「该睡了」', !h2.includes('data-lianxi-tired'))
h2 = renderWith({ clock: { ...c, tired: true, pressure: 1.3 } })
check('困了：出现「该睡了」', h2.includes('data-lianxi-tired'))
check('困意条封顶显示 1.00', h2.includes('1.00'))
h2 = renderWith({ clock: { ...c, asleep: true } })
check('睡着了有标记', h2.includes('data-lianxi-sleep-state="asleep"') && h2.includes('睡着了'))
h2 = renderWith({ clock: { ...c, asleep: false } })
check('醒着有标记', h2.includes('data-lianxi-sleep-state="awake"'))
h2 = renderWith({ clock: { ...c, debtHours: 3.5, slowHours: 1.2 } })
check('有欠觉才显示急债/慢债', h2.includes('data-lianxi-debt') && h2.includes('data-lianxi-slow-debt'))
h2 = renderWith({ clock: { ...c, debtHours: 0, slowHours: 0 } })
check('没欠觉不显示', !h2.includes('data-lianxi-debt') && !h2.includes('data-lianxi-slow-debt'))
h2 = renderWith({ clock: { ...c, strain: 0.4, focus: 0.7 } })
check('脑力疲劳与注意力', h2.includes('脑力疲劳') && h2.includes('注意力') && h2.includes('0.40') && h2.includes('0.70'))

// 老引擎（没有新字段）也不崩
h2 = renderWith({ self: undefined, psyche: undefined, neurochem: undefined, tunnel: undefined, notebook: undefined, paintings: undefined, tools: undefined, retention: undefined, voice: undefined, model: undefined, emotion: { dims: { 喜: 0.3 } }, loop: { urge: 0.1 }, clock: { hour: 9 } })
check('老引擎的帧（没有新字段）不崩', h2.includes('data-lianxi-status="ready"'))
check('老引擎的帧不显示说话方式 / 规则模型这两块', !h2.includes('data-lianxi-voice') && !h2.includes('data-lianxi-model-judge'))

// ============ [3] 共用一条 SSE ============
console.log('\n[3] 状态页和设置页共用一条 SSE')
fresh()
MiniReact.renderToMarkup(StatusBody, { t })
MiniReact.renderToMarkup(SettingsBody, { t })
check('两个面板同时挂载只开一条 EventSource', FakeEventSource.instances.length === 1, `实际 ${FakeEventSource.instances.length}`)
FakeEventSource.instances[0].fire('message', frame(view))
check('状态页收到帧', MiniReact.renderToMarkup(StatusBody, { t }).includes('data-lianxi-status="ready"'))
await new Promise((r) => setTimeout(r, 20))
check('设置页也跟着（共用同一帧）', MiniReact.renderToMarkup(SettingsBody, { t }).includes('data-lianxi-settings="ready"'))
check('一条连接服务两个面板，没有额外连接', FakeEventSource.instances.length === 1)
MiniReact.unmountAll()
check('全部卸载后连接关闭', FakeEventSource.instances[0].closed === true)

// 后来的订阅者立刻拿到最近一帧
fresh()
MiniReact.renderToMarkup(StatusBody, { t })
FakeEventSource.instances[0].fire('message', frame(view))
MiniReact.renderToMarkup(StatusBody, { t })
MiniReact.renderToMarkup(SettingsBody, { t })
await new Promise((r) => setTimeout(r, 20))
const settingsHtml = MiniReact.renderToMarkup(SettingsBody, { t })
check('后挂载的面板不用等下一次变化就有数据', settingsHtml.includes('data-lianxi-settings="ready"'), settingsHtml.slice(0, 120))
check('后挂载的面板没有另开连接', FakeEventSource.instances.length === 1)

// ============ [4] 变化检测覆盖新字段 ============
console.log('\n[4] 变化检测')
const { hasPerceptibleChange } = await import(pathToFileURL(join(PANEL_ROOT, 'src/watch.js')).href)
const clone = (x) => JSON.parse(JSON.stringify(x))
const base = clone(view)
check('同一帧 = 没变', hasPerceptibleChange(base, clone(base)) === false)
check('第一帧（没有上一帧）= 变了', hasPerceptibleChange(null, base) === true)
function changed(mutate) { const next = clone(base); mutate(next); return hasPerceptibleChange(base, next) }
check('心境变了 0.01 → 推', changed((s) => { s.emotion.mood += 0.01 }))
check('心境只变 0.001 → 不推', !changed((s) => { s.emotion.mood += 0.001 }))
check('心境文字变了 → 推', changed((s) => { s.emotion.moodText = '很好' }))
check('压着的情绪变了 → 推', changed((s) => { s.emotion.pent = { 悲: 0.9 } }))
check('反刍对象变了 → 推', changed((s) => { s.emotion.rumination = 'x' }))
check('神经化学变了 → 推', changed((s) => { s.neurochem.transmitters.da += 0.02 }))
check('激素变了 → 推', changed((s) => { s.neurochem.hormones.cortisol += 0.02 }))
check('欲望强度变了 → 推', changed((s) => { s.loop.desires[0].strength += 0.02 }))
check('新增一个欲望 → 推', changed((s) => { s.loop.desires.push({ id: 'w_9', text: '新的', strength: 0.3, word: '有点想', sign: 1 }) }))
check('脑区神经元数变了 → 推', changed((s) => { s.tunnel.regions[0].count += 1 }))
check('脑区活跃度变了 → 推', changed((s) => { s.tunnel.regions[0].vigor -= 0.05 }))
check('长出新脑区 → 推', changed((s) => { s.tunnel.regions.find((r) => !r.developed).developed = true }))
check('浮现：新增一条抑制 → 推', changed((s) => { s.recall.compete += 1 }))
check('浮现：话到嘴边变了 → 推', changed((s) => { s.recall.tips += 1 }))
check('重评本事变了 → 推', changed((s) => { s.psyche.reframeSkill = (s.psyche.reframeSkill || 0) + 0.05 }))
check('在乎变了 → 推', changed((s) => { s.psyche.cares[0].weight += 0.05 }))
check('习惯变了 → 推', changed((s) => { s.psyche.habits = [] }))
check('交流轮次更新 → 推', hasPerceptibleChange(publicView, { ...publicView, relationshipSummary: { ...aggregate, turns:43 } }))
check('自我：新增一条不对劲 → 推', changed((s) => { s.self.conflicts.push({ label: '不对劲：x', pull: 0.5 }) }))
check('自我：prompt 变了 → 推', changed((s) => { s.self.prompt += '\n- 新的一行' }))
check('自我：能动感预期变了 → 推', changed((s) => { s.self.agency[0].exp += 0.05 }))
check('身体：困意变了 → 推', changed((s) => { s.clock.pressure += 0.02 }))
check('身体：睡着了 → 推', changed((s) => { s.clock.asleep = true }))
check('身体：注意力变了 → 推', changed((s) => { s.clock.focus -= 0.05 }))
check('身体：脑力疲劳变了 → 推', changed((s) => { s.clock.strain += 0.05 }))
check('身体：欠觉变了 → 推', changed((s) => { s.clock.debtHours += 0.5 }))
check('时间：过了一分钟 → 推', changed((s) => { s.clock.hour += 1 / 60 + 0.0001 }))
{
  // 同一分钟内：把基准对齐到某分钟的开头，再往后挪 0.5 分钟
  const aligned = clone(base); aligned.clock.hour = Math.floor(aligned.clock.hour * 60) / 60 + 0.0001
  const within = clone(aligned); within.clock.hour += 0.5 / 60
  check('时间：同一分钟内 → 不推', hasPerceptibleChange(aligned, within) === false)
}
check('毫秒计数每秒都涨（awakeMs/livedMs/debtMs/slowMs）→ 不推', !changed((s) => {
  s.clock.awakeMs += 1000; s.clock.livedMs += 1000; s.clock.debtMs += 1000; s.clock.slowMs += 1000
}))
check('时间戳（born/last/at）→ 不推', !changed((s) => { for (const d of s.loop.desires) { d.last += 1000; d.born += 1000 } }))
check('配置任何字段变了 → 推', changed((s) => { s.config.dailyLimit += 1 }))
check('配置的小数字段 0.001 也算变', changed((s) => { s.config.bucketShares.muse += 0.001 }))

// 真引擎：连续两次取 view，什么都没发生 → 不推；发生了事 → 推
const v1 = clone(brain.view())
const v2 = clone(brain.view())
check('真引擎：什么都没发生，连取两次 → 不推', hasPerceptibleChange(v1, v2) === false)
brain.feel({ 喜: 0.25 })
check('真引擎：情绪起了 → 推', hasPerceptibleChange(v2, clone(brain.view())) === true)
const v3 = clone(brain.view())
brain.noteAgency('swim', 0, { label: '游泳' })
check('真引擎：能动感有了新事 → 推', hasPerceptibleChange(v3, clone(brain.view())) === true)

// ============ [5] 推送帧大小 ============
console.log('\n[5] 推送帧不随记忆增长')
const host = new EngineHost({ engineRoot: ENGINE_ROOT, dataRoot: mkdtempSync(join(tmpdir(), 'lianxi-v2-host-')) })
await host.start()
check('引擎宿主加载成功', host.brain !== null, String(host.error))
const sizeEmpty = JSON.stringify(host.status()).length
const privateText = '合成私聊哨兵_PRIVATE_BODY_6d91'
const privateWindow = '合成窗口哨兵_PRIVATE_WINDOW_72ac'
const privateFile = 'file:///tmp/合成用户文件路径_PRIVATE_FILE_3f10'
const privateRequest = 'synthetic-PRIVATE_PAINTING_REQUEST_1e2b'
const profileSecret = '合成profile凭据_PRIVATE_CREDENTIAL_4a88'
await host.brain.receive({ windowId: privateWindow, payload: privateText })
host.brain.tunnel.plant(privateText, { id: 'synthetic-private-memory' })
host.brain.notebook.write(privateText, { book: privateText, title: privateText })
host.brain.paintings.add({ prompt: privateText, url: privateFile })
host.brain.paintings.add({ prompt: privateText, imported: true, requestId: privateRequest,
  b64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' })
host.brain.config.privateSessionGroups = [[privateWindow]]
host.brain.config.chatHeaders = { authorization: profileSecret }
host.brain.config.chatChannels = [{ name: privateText, headers: { authorization: profileSecret } }]
host.brain.config.chatChannelName = privateText
host.brain.config.chatApiEndpoint = privateFile
host.brain.config.profileDisplayName = privateText
const privateFrame = JSON.stringify(host.status())
check('真实临时 brain 的状态快照不含正文、会话 ID、画作请求编号、路径或凭据', ![privateText, privateWindow, privateFile, privateRequest, profileSecret].some((value) => privateFrame.includes(value)))
check('安全快照保留经验 revision 和本子数量，旧链接和已导入的本地图只计入历史资料',
  host.status().experience.revision > 0 && host.status().notebook.count === 1 &&
  host.status().paintings.count === 0 && host.status().paintings.legacy === 2 &&
  host.status().paintings.drafts === 0 && host.status().paintings.recent.length === 0)
check('ownerConfig 专用读取保留 profile 配置并过滤私聊绑定映射', host.ownerConfig().chatHeaders.authorization === profileSecret && host.ownerConfig().chatApiEndpoint === privateFile && host.ownerConfig().profileDisplayName === privateText && !JSON.stringify(host.ownerConfig()).includes(privateWindow))
for (let i = 0; i < 400; i++) host.brain.tunnel.plant(`第${i}件事：今天吃了鱼和虾还有很多别的东西 ${'字'.repeat(i % 20)}`, { id: `n${i}` })
const pushed = host.status()
const sizeFull = JSON.stringify(pushed).length
const sizeStatusFull = JSON.stringify(host.brain.status()).length
check('宿主推的是轻量 view()（精神网只给摘要）', typeof pushed.tunnel.nodes === 'number', typeof pushed.tunnel.nodes)
const textsInFrame = (JSON.stringify(pushed).match(/件事：今天吃了鱼和虾/g) ?? []).length
check('推送帧不带记忆节点原文', textsInFrame === 0, `出现 ${textsInFrame} 条`)
check('400 条记忆后推送帧只比空的多一点点', sizeFull - sizeEmpty < 6000, `空 ${sizeEmpty}，400 条 ${sizeFull}`)
check('完整 status() 随记忆增长（说明 view() 确实省了）', sizeStatusFull > sizeFull * 2, `status ${sizeStatusFull}，view ${sizeFull}`)
check('最活跃的只给 8 个', pushed.tunnel.hot.length <= 8)
check('神经元计数正确', pushed.tunnel.nodes >= 400)
host.stop()

rmSync(dataRoot, { recursive: true, force: true })

// ---- 说话方式 + 规则/模型（P2 的两个新字段）----
console.log('\n[说话方式 / 规则还是模型]')
const voiceFrame = {
  ...view,
  voice: { turns: 42, avg: { length: 23, laugh: 0.6, emoji: 0.02, exclaim: 0.3, particle: 0.45, swear: 0, question: 0.1, polite: 0, tilde: 0.01, ellipsis: 0, english: 0.05 }, style: '话不长，一两句，爱说“哈哈”之类的笑，语气词多', closeness: 0.62, closenessText: '挺熟的' },
  model: { rules: 120, judge: 0, related: 0, meaning: 0, retell: 0, reframe: 0, connected: false },
}
h2 = renderWith(voiceFrame)
check('有「说话方式」块', h2.includes('data-lianxi-voice'))
check('只显示全局表达统计，不展示浏览者亲近度', h2.includes('42') && !h2.includes('挺熟的') && !h2.includes('亲近度'))
check('显示用户说话的样子', h2.includes('话不长，一两句') && h2.includes('data-lianxi-voice-style'))
check('特征只列明显的（爱笑 0.60 有，几乎不用表情 0.02 不列）', h2.includes('笑 0.60') && !h2.includes('表情 0.02'))
check('平均句长显示出来', h2.includes('23 字'))
check('有「规则还是模型」块', h2.includes('data-lianxi-model-judge'))


check('没接模型：说「只有规则」，感受判断显示走规则多少次', h2.includes('只有规则') && h2.includes('规则（120 次）'))
check('没接模型：提示重评不会写出新看法', h2.includes('重评不会写出新看法'))
// 本地嵌入：装没装、什么模式、门槛，状态页要看得到
const embedFrame = { ...view, embed: { ready: true, broken: null, vectors: 42, mode: 'local', floor: 0.55 } }
h2 = renderWith(embedFrame)
check('有「本地嵌入」块', h2.includes('data-lianxi-embed-mode') && h2.includes('本地嵌入'))
check('显示模式和向量条数', h2.includes('42 条向量') && h2.includes('bge-small-zh'))
check('显示门槛', h2.includes('data-lianxi-embed-floor') && h2.includes('0.55'))

const embedCold = renderWith({ ...view, embed: { ready: false, broken: null, vectors: 0, mode: 'local', floor: 0.55 } })
check('没加载时说明「装好了还没用上」', embedCold.includes('装好了，还没用上'))

const embedOff = renderWith({ ...view, embed: { ready: false, broken: null, vectors: 0, mode: 'off', floor: 0.55 } })
check('关掉时说清楚只用字面', embedOff.includes('只用字面'))

const embedBroken = renderWith({ ...view, embed: { ready: false, broken: '模型文件缺失', vectors: 0, mode: 'local', floor: 0.55 } })
check('加载失败时把原因显示出来', embedBroken.includes('data-lianxi-embed-broken') && embedBroken.includes('模型文件缺失'))

const modelFrame = { ...view, model: { rules: 3, judge: 47, related: 12, meaning: 12, retell: 4, reframe: 2, connected: true }, voice: undefined }
h2 = renderWith(modelFrame)
check('接上模型：说「接上模型了」', h2.includes('接上模型了'))
check('感受判断显示走模型多少次', h2.includes('模型（47 次）'))
check('联想 / 意思相近 / 复述 / 重评 都有次数', h2.includes('模型（12 次）') && h2.includes('模型（4 次）') && h2.includes('模型（2 次）'))
check('没有 voice 字段就不显示说话方式', !h2.includes('data-lianxi-voice'))

// 怪数据不崩
for (const weird of [
  { voice: {}, model: {} },
  { voice: { avg: null, turns: 0 }, model: { connected: false } },
  { voice: { avg: { length: 'x', laugh: null }, style: null }, model: { rules: 'x', judge: null } },
  { voice: { avg: { length: 5, laugh: 9 } }, model: { related: -1 } },
]) {
  const html = renderWith({ ...weird })
  check(`怪数据不崩：${JSON.stringify(weird).slice(0, 40)}`, html.includes('data-lianxi-status="ready"') && !html.includes('NaN'))
}

console.log(`\n结果：${passed} 通过，${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
