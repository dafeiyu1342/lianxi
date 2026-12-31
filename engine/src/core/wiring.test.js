// src/core/wiring.test.js
// 接线回归：把「写好了但没真起作用」的空壳逐条锁住——
// 睡眠整理真用模型、短复述单独留存、预料自己真生成真核对、睡前真反思自己、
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
    // 模型只能接收有明确会话来源的节点。源记录和精神网沿用同一记忆 ID。
    brain.memory.add({ id: 'm_0', content: '这是一段足够长的记忆内容，用来复述', session: 'sample-session' })
    brain.memory.add({ id: 'm_1', content: '另一段难受的事', session: 'sample-session' })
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

test('接线：短复述另存为有来源的衍生记录，模型返回长文本时不产生衍生记录', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-retell-'))
  const store = openStore(root)
  try {
    const memory = createMemory(store)
    const orig = '这是一段比较长的原始记忆内容，包含若干细节'
    const m = memory.add({ layer: 'contextual', content: orig, session: 'sample-session', tags: [] })
    const sleep = createSleep({ memory, audit: { record() {} }, config: {} })
    const short = await sleep.retell({ llm: async () => ({ text: '短重讲' }) })
    assert.equal(short.byModel, 1)
    assert.equal(memory.get(m.id).content, orig)
    const [derived] = memory.list({ layer:'knowledge' })
    assert.equal(derived.content, '短重讲')
    assert.equal(derived.session, 'sample-session')
    assert.ok(derived.tags.includes('record:retelling') && derived.tags.includes('derived-from:' + m.id))
    const m2 = memory.add({ layer: 'contextual', content: '短原文', session: 'sample-session', tags: [] })
    const long = await sleep.retell({ llm: async () => ({ text: '这是一段比原文长得多的重讲内容，塞进了新东西' }) })
    assert.equal(long.byModel, 0)
    assert.equal(memory.get(m2.id).content, '短原文', '变长了不写回（模型不能借复述塞东西）')
    assert.equal(memory.count({layer:'knowledge'}), 1)
  } finally { store.close(); rmSync(root, { recursive: true, force: true }) }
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

test('接线：不同的画画结果逐件进入事件档案，不写成身份事实', async () => {
  const { root, brain } = freshBrain()
  try {
    // 造一条能动感落空的证据（本以为做得到，结果没成）
    brain.self.noteAgency('paint', 1, { label: '画画' })   // 先建立预期偏乐观
    brain.self.noteAgency('paint', 0, { label: '画画' })   // 这次没成 → 意外 → agencyLog
    const r = await brain.sleepCycle({ reason: 'manual' })
    assert.ok(r.selfReflected, '有证据应触发睡前自我反思')
    const events=brain.profiles.view('local','event',{principal:{kind:'owner'}})
    assert.equal(events.items.length,2)
    assert.ok(events.items.every(row=>row.subject==='画画'))
    assert.equal(new Set(events.items.map(row=>row.outcome)).size,2)
    assert.deepEqual(brain.memory.list({layer:'self',limit:10}),[])
    assert.ok(brain.audit.verify().ok)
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

test('接线：无聊的「被抓住」真喂进去——没人找时自己涨，刚聊完退下去', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const origRandom = Math.random
  Math.random = () => 0.999999   // 内循环不醒来做事，只看无聊本身的涨退
  let brain
  try {
    brain = createBrain({ dataRoot: root, now: () => T })
    T += 3600e3
    await brain.tickAll({ at: T })   // 1 小时没人找
    const idle = brain.loop.status().boredom
    assert.ok(idle.engagement < 0.35, `没人找、没事做、多巴胺平时：不算被抓住（实际 ${idle.engagement}）`)
    assert.ok(idle.bored > 0.2, `没人找时无聊自己涨（实际 ${idle.bored}）`)
    await brain.receive({ windowId: 'A', payload: '在干嘛呀' })
    T += 60e3
    await brain.tickAll({ at: T })
    const after = brain.loop.status().boredom
    assert.ok(after.engagement >= 0.35, `刚有人找：被抓住了（实际 ${after.engagement}）`)
    assert.ok(after.bored < idle.bored, '被抓住后无聊退下去（原来 setEngagement 没人调，只涨不退）')
  } finally { Math.random = origRandom; rmSync(root, { recursive: true, force: true }) }
})

test('接线：内循环走神可观察——muse 事件广播，走神后歇着（不是每秒掷骰子）', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const origRandom = Math.random
  Math.random = () => 0   // urge 一定命中
  let brain
  try {
    brain = createBrain({ dataRoot: root, now: () => T })
    brain.tunnel.plant('和小岚去海边的那次', { id: 'sea', at: T })
    brain.emotion.stir('喜', 0.8)   // 心绪乱度由真实状态算出来（>0.5 → 走神）
    const events = []
    brain.bus.on('muse', (e) => events.push(e))
    T += 60e3
    await brain.tickAll({ at: T })
    assert.ok(events.length > 0, '走神真广播了（内循环的活动可观察，不是只有数字在跳）')
    assert.ok(events[0].seed.length > 0, '有种子念头')
    assert.equal(brain.loop.status().resting, true, '走神后歇着')
  } finally { Math.random = origRandom; rmSync(root, { recursive: true, force: true }) }
})

test('接线：无聊驱动的走神真触发——普通记忆不含「找点/新鲜」字面、restless=0、静置1小时', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const origRandom = Math.random
  Math.random = () => 0   // urge 一定命中
  let brain
  try {
    brain = createBrain({ dataRoot: root, now: () => T })
    // 普通记忆，字面不含「找点/新鲜」；不带情绪（非负面，可被找新鲜走神挑中）
    brain.tunnel.plant('和小岚去海边的那次', { id: 'sea', at: T })
    const events = []
    brain.bus.on('muse', (e) => events.push(e))
    T += 3600e3   // 静置 1 小时：无聊过阈值，restless 仍 0（没动情绪）
    await brain.tickAll({ at: T })
    assert.equal(brain.loop.status().restless, 0, '前置：心绪不乱，走的是无聊出口不是 restless')
    const nov = events.filter((e) => e.novelty)
    assert.ok(nov.length > 0, '无聊驱动真走神了（不是被字面探针短路回 rest 空转）')
    assert.ok(nov[0].seed.length > 0, '有种子念头')
    assert.equal(brain.loop.status().resting, true, '走神后歇着')
  } finally { Math.random = origRandom; rmSync(root, { recursive: true, force: true }) }
})

test('接线：醒来却没什么可做（idle）——安静待一会儿，不空转', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const origRandom = Math.random
  Math.random = () => 0.35   // urge（0.4）掷得中；没有欲望可牵、心绪不算乱 → idle
  let brain
  try {
    brain = createBrain({ dataRoot: root, now: () => T })
    brain.emotion.stir('喜', 0.4)   // restless=0.4：过阈值但不到走神的程度
    T += 60e3
    await brain.tickAll({ at: T })
    const s = brain.loop.status()
    assert.equal(s.resting, true, 'idle 也歇一会儿（原来不歇，每秒再掷一次）')
    assert.ok(s.nextWake <= T + 5 * 60e3 + 1000, '安静待的时间不长（5 分钟量级）')
  } finally { Math.random = origRandom; rmSync(root, { recursive: true, force: true }) }
})

test('接线：空壳复用真清旧引用——浮现引擎和反刍都接在 onReuse 上', async () => {
  let T = Date.now()
  const root = mkdtempSync(join(tmpdir(), 'lianxi-wiring-'))
  const brain = createBrain({ dataRoot: root, now: () => T })
  try {
    const a = brain.tunnel.plant('旧的事', { id: 'a', at: T })
    brain.recaller.addTip('a', '旧内容的线索')
    brain.recaller.noteExcited('a')
    brain.emotion.stir('悲', 0.3)
    assert.equal(brain.emotion.fixate('a', { ht: 0 }), true, '前置：正反刍着旧内容')
    // 褪成空壳，再种新内容复用这个神经元
    a.keep = 0.04; a.gistKeep = 0.04
    brain.tunnel.fade(1, { at: T + 400 * 86400e3 })
    assert.equal(a.shell, true)
    const reused = brain.tunnel.plant('全新的事', { id: 'mem-new', at: T + 500 * 86400e3 })
    assert.equal(reused.id, 'a', '复用同一个神经元')
    assert.ok(!brain.recaller.tips().some((x) => x.id === 'a'), '话到嘴边清了')
    assert.equal(brain.emotion.snapshot().rumination, null, '反刍放下了（别拿旧怨想新内容）')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
