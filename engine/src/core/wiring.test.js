// src/core/wiring.test.js
// 接线回归：把「写好了但没真起作用」的空壳逐条锁住——
// 睡眠整理真用模型、复述写回只能变短、预料自己真生成真核对、睡前真反思自己、
// 配置开关真生效、答应过的事真被记下、分桶真限流、意思相近入口真通。
// 这些机制以前只有入口/只有测试在调，生产路径空转。这里证明它们现在真接上了。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { createSleep } from '../loop/sleep.js'
import { createMemory } from '../memory/memory.js'
import { openStore } from './store.js'
import { createLLM } from './llm.js'
import { router, resp } from './_fake-web.js'

const KEY = 'sk-wiring-test-abcdefghij'

function chatResp(text) {
  return resp({ status: 200, body: JSON.stringify({ id: 'c', object: 'chat.completion', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: text } }] }) })
}

/** 按提示词内容回不同产出的假模型：复述/重评按提示词里的编号逐个回，泛化回一句常识，其余回普通话。 */
function smartFetch() {
  return router([[/\/chat\/completions$/, (url, init) => {
    let prompt = ''
    try { prompt = JSON.parse(init.body).messages.map((m) => m.content).join('\n') } catch { prompt = String(init.body || '') }
    // 复述/重评的提示词里每行是「- 编号: 内容」，按编号逐个回（短文本 / 新看法）
    const ids = [...prompt.matchAll(/^-\s*(\S+):/gm)].map((m) => m[1])
    if (/重讲一遍/.test(prompt)) return chatResp(JSON.stringify(Object.fromEntries(ids.map((id) => [id, '短一些的重讲']))))
    if (/换个角度/.test(prompt)) return chatResp(JSON.stringify(Object.fromEntries(ids.map((id) => [id, '我想通了，放下']))))
    if (/总结成一条/.test(prompt)) return chatResp('这是一条常识')
    return chatResp('在的')
  }]])
}

function freshBrain(config = {}, opts = {}) {
  const { apiKey = KEY, ...createOpts } = opts
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const brain = createBrain({ dataRoot: root, ...createOpts })
  Object.assign(brain.config, config)
  if (apiKey !== null) brain.saveSecret('main', apiKey)
  return { root, brain }
}

/** 配好并真接通模型。 */
async function connectedBrain(config = {}, fetchFn = smartFetch()) {
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm', chatApiEndpoint: 'https://api.example.com/v1', ...config }, { chatFetch: fetchFn })
  assert.equal(await brain.model.connect(), true, '模型应接通')
  return { root, brain, fetchFn }
}

test('接线：睡眠整理真用模型——接通后 retell/reframe 走模型，不再恒为规则版', async () => {
  const { root, brain, fetchFn } = await connectedBrain()
  try {
    // 造一个开着改写窗口的节点（复述候选）和一个平静时想起、仍难受的节点（重评候选）
    const n1 = brain.tunnel.plant('这是一段足够长的记忆内容，用来复述', { id: 'm_0', at: Date.now() })
    n1.rewrite = true
    n1.openUntil = Date.now() + 3600e3
    const n2 = brain.tunnel.plant('另一段难受的事', { id: 'm_1', at: Date.now() })
    n2.emotion = { name: '悲', value: 0.6 }
    n2.calmer = true
    const before = brain.status().model
    const r = await brain.sleepCycle({ reason: 'manual' })
    const after = brain.status().model
    assert.ok(after.retell > before.retell, '复述应走模型入口')
    assert.ok(after.reframe > before.reframe, '重评应走模型入口')
    assert.ok(r.retoldNodes.byModel > 0, '复述真有模型产出')
    assert.ok(r.reappraised.reframed > 0, '重评真写出了新看法')
    // 假模型真收到了复述/重评的提示词
    const prompts = fetchFn.calls.map((c) => { try { return JSON.parse(c.init.body).messages.map((m) => m.content).join('\n') } catch { return '' } })
    assert.ok(prompts.some((p) => /重讲一遍/.test(p)), '真发了复述请求')
    assert.ok(prompts.some((p) => /换个角度/.test(p)), '真发了重评请求')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：没接模型时睡眠整理仍走规则版，不报错、不假装', async () => {
  const { root, brain } = freshBrain({}, { apiKey: null })
  try {
    const r = await brain.sleepCycle({ reason: 'manual' })
    assert.equal(brain.status().model.connected, false)
    assert.equal(r.retoldNodes.byModel, 0, '没模型就没有模型产出')
    assert.equal(r.reappraised.reframed, 0, '没模型不硬写新看法')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：复述写回只能变短——模型回短文本才写回，回长了保留原文', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-retell-'))
  try {
    const store = openStore(root)
    const memory = createMemory(store)
    const orig = '这是一段比较长的原始记忆内容，包含若干细节'
    const m = memory.add({ layer: 'contextual', content: orig, tags: [] })
    const sleep = createSleep({ memory, audit: { record() {} }, config: {} })
    // 模型回短文本 → 写回
    await sleep.retell({ llm: async () => ({ text: '短重讲' }) })
    assert.equal(memory.get(m.id).content, '短重讲', '短的重讲写回')
    // 再来一条，模型回比原文长的 → 不写回
    const m2 = memory.add({ layer: 'contextual', content: '短原文', tags: [] })
    await sleep.retell({ llm: async () => ({ text: '这是一段比原文长得多的重讲内容，塞进了新东西' }) })
    assert.equal(memory.get(m2.id).content, '短原文', '变长了不写回（模型不能借复述塞东西）')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：预料自己真生成——有强欲望/情绪/困意时下达判断，到点真核对', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const brain = createBrain({ dataRoot: root, now: () => T })
  try {
    brain.loop.desire.want('想吃火锅', { amount: 0.9, wanting: 1 })
    T += 60e3
    await brain.tickAll({ at: T })   // 走一拍，maybeForesee 生成判断
    const open = brain.self.openForesee()
    assert.ok(open.length > 0, '有信号应生成预料')
    assert.ok(open.some((p) => p.kind === 'want'), '应有一条关于欲望的预料')
    T += 4 * 3600e3
    await brain.tickAll({ at: T })   // 到点核对（3 小时后）：欲望还在 → 猜对
    const calib = brain.self.calibration()
    assert.ok(calib.some((c) => c.kind === 'want' && c.n > 0), '到点真核对了，准头有记录')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：预料自己「做没做」按经历流核对，不再恒为 false', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const brain = createBrain({ dataRoot: root, now: () => T })
  try {
    brain.self.foresee({ kind: 'do', text: '去跑步', hours: 1, yes: true, sure: 0.8 })
    brain.tunnel.plant('我今天去跑步了', { id: 'run', at: T + 60e3 })   // 那之后种下一件够像的经历
    T += 2 * 3600e3
    await brain.tickAll({ at: T })   // 到点核对
    const doCalib = brain.self.calibration().find((c) => c.kind === 'do')
    assert.ok(doCalib && doCalib.hit > 0, '经历里有像的事 → 算做了 → 猜对')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：睡前真反思自己——有落空的证据时写进 self 层（过治理闸）', async () => {
  const { root, brain } = freshBrain()
  try {
    // 造一条能动感落空的证据（本以为做得到，结果没成）
    brain.self.noteAgency('paint', 1, { label: '画画' })   // 先建立预期偏乐观
    brain.self.noteAgency('paint', 0, { label: '画画' })   // 这次没成 → 意外 → agencyLog
    const r = await brain.sleepCycle({ reason: 'manual' })
    assert.ok(r.selfReflected, '有证据应触发睡前自我反思')
    const selfMem = brain.memory.list({ layer: 'self', limit: 10 })
    assert.ok(selfMem.some((m) => /反思/.test(m.content)), 'self 层有反思产物')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：engineEnabled 关着——大脑停摆，tickAll 不驱动、receive 不进脑', async () => {
  const { root, brain } = freshBrain({ engineEnabled: false })
  try {
    const r = await brain.receive({ windowId: 'A', payload: '你好呀' })
    assert.equal(r.disabled, true, '消息不进脑')
    const t = await brain.tickAll({ at: Date.now() + 60e3 })
    assert.equal(t, null, '心跳不驱动')
    assert.equal(brain.status().memory, 0, '没有记忆写入')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：feelEnabled 关着——消息照样记，但不动情绪', async () => {
  const { root, brain } = freshBrain({ feelEnabled: false })
  try {
    await brain.receive({ windowId: 'A', payload: '我爱你呀' })
    brain.step()
    const dims = brain.status().emotion.dims
    assert.ok(Object.values(dims).every((v) => v === 0), '情绪全 0（没感受）')
    assert.ok(brain.status().memory > 0, '记忆照样写')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：stateInjectEnabled 关着——认知段整段不出', async () => {
  const { root, brain } = freshBrain({ stateInjectEnabled: false })
  try {
    assert.equal(brain.cognition.render({ message: '你好' }), '', '关着不注入状态')
    brain.config.stateInjectEnabled = true
    assert.match(brain.cognition.render({ message: '你好' }), /鲢汐此刻/, '开着正常出')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：答应过的事真被记下——命中共约定信号 → promised 置位', async () => {
  const { root, brain } = freshBrain()
  try {
    await brain.receive({ windowId: 'A', payload: '答应我，明天提醒我喝水' })
    brain.step()
    assert.equal(brain.loop.status().promised, 1, '答应过的事被记下，内循环优先做它')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：speakEnabled 关着 / 没接模型——不主动说话（speakQueue 不空转也不乱填）', async () => {
  const { root, brain } = freshBrain({ speakEnabled: false })
  try {
    brain.loop.setRestless(1)
    brain.loop.desire.want('想聊天', { amount: 0.9, wanting: 1 })
    for (let i = 0; i < 5; i++) await brain.tickAll({ at: Date.now() + (i + 1) * 60e3 })
    assert.equal(brain.pendingSpeak(), 0, '关着不主动开口')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('接线：分桶真限流——主动说话用超份额被挡，读情绪不受桶限', async () => {
  const llm = createLLM({ limits: { daily: 10 }, bucketShares: { muse: 0.4, speak: 0.2, sleep: 0.2, feel: 0.2 } })
  llm.useProvider(async () => 'ok')
  // speak 份额 = 0.2 × 10 = 2 次
  assert.equal((await llm.call('a', { purpose: 'spontaneous', gate: 'daily' })).ok, true)
  assert.equal((await llm.call('b', { purpose: 'spontaneous', gate: 'daily' })).ok, true)
  const blocked = await llm.call('c', { purpose: 'spontaneous', gate: 'daily' })
  assert.equal(blocked.ok, false, '超份额被挡')
  assert.equal(blocked.reason, 'bucket_exceeded')
  // feel（读情绪）不限流：照样能调
  assert.equal((await llm.call('d', { purpose: 'judge', gate: 'daily' })).ok, true, 'feel 不被桶限')
  const u = llm.usage()
  assert.equal(u.buckets.speak.used, 2)
  assert.equal(u.buckets.speak.limit, 2)
  assert.equal(u.buckets.feel.capped, false, 'feel 只计数不限流')
})

test('接线：意思相近入口真通——宿主给了 meaning 就计入模型用量', async () => {
  const { root, brain } = freshBrain()
  try {
    brain.tunnel.plant('一段记忆', { id: 'x', at: Date.now() })
    const before = brain.status().model.meaning
    await brain.receive({ windowId: 'A', payload: '你好', meaning: new Map([['x', 0.8]]) })
    assert.ok(brain.status().model.meaning > before, 'meaning 入口真被用上')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
