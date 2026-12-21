// 来自不同窗口的真人经历共享感受，授权与重试分别按宿主会话和事件 ID 处理。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain, boot } from '../index.js'
import { visibleSessions } from './experience.js'
import { resp } from './_fake-web.js'

const MIN = 60_000
function fixture(t, opts = {}) {
  let time = Date.parse('2026-12-10T14:00:00+08:00')
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-routing-'))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai', embedMode: 'off', sleepEnabled: false }))
  const now = () => time
  const brain = createBrain({ dataRoot: dir, now, ...opts })
  t.after(() => {
    if (brain.store.isOpen !== false) try { brain.store.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  const advance = (ms) => { time += ms }
  return { brain, dir, now, advance }
}

test('自动化和未知来源只计数，不叫醒、不记内容、不改变关系和感受', async (t) => {
  const { brain } = fixture(t)
  brain.forceAsleep()
  brain.noteReply('抱歉，我弄错了')
  const before = [brain.emotion.snapshot(), brain.psyche.state(), brain.voice.state(), brain.memory.count()]
  const events = []
  brain.bus.on('automation:input', (v) => events.push(v))
  brain.bus.on('window:message', () => events.push('wrong'))
  for (const source of ['automation', 'Human', 'self', 'automaton', '', null, 7]) {
    const r = await brain.receive({ source, windowId: 'cron', payload: '仅自动化可见，我爱你，好难过' })
    assert.equal(r.routed, 'automation')
  }
  assert.equal(brain.clock.snapshot().asleep, true)
  assert.equal(brain.consequence.pending(), true)
  assert.deepEqual([brain.emotion.snapshot(), brain.psyche.state(), brain.voice.state(), brain.memory.count()], before)
  assert.equal(events.length, 7)
  assert.ok(events.every((e) => e.windowId === 'cron' && !('payload' in e)))
  const current = brain.view()
  assert.equal(current.revision, 0)
  assert.equal(current.experience.invalidSource, 6)
  assert.equal(current.experience.automation, 7)
  assert.equal(brain.step, undefined)
  assert.equal(brain.stage, undefined)
})

test('两百条自动化不进入真人的串行链，真人按接收顺序立即落账', async (t) => {
  const { brain } = fixture(t)
  const jobs = []
  const human = []
  for (let i = 0; i < 200; i++) {
    jobs.push(brain.receive({ source: 'automation', payload: '唤醒通知' }))
    if (i % 20 === 0) human.push(brain.receive({ windowId: 'a', payload: '你好' }))
  }
  await Promise.all(jobs)
  const rows = await Promise.all(human)
  assert.deepEqual(rows.map((r) => r.revision), Array.from({ length: 10 }, (_, i) => i + 1))
  assert.equal(brain.tunnel.nodes.length, 10)
  assert.equal(brain.view().experience.automation, 200)
  assert.equal(brain.experience.relationship('a').turns, 10)
})

test('同窗口重复 ID 只提交一次，相同正文、跨窗口同号不能吞', async (t) => {
  const { brain } = fixture(t)
  const message = { eventId: 'x', windowId: 'web', payload: '我爱你呀' }
  const notices = []
  brain.bus.on('experience:committed', (e) => notices.push(e))
  const [a, duplicate, b, c] = await Promise.all([message, message,
    { ...message, windowId: 'qq' }, { ...message, eventId: 'y' }].map((m) => brain.receive(m)))
  assert.deepEqual([a.revision, duplicate.revision, b.revision, c.revision], [1, 1, 2, 3])
  assert.equal(duplicate.memoryId, a.memoryId)
  assert.ok(duplicate.duplicate)
  assert.equal(notices.length, 3)
  assert.ok(notices.every((e) => brain.memory.get(e.memoryId)))
  assert.equal(brain.experience.relationship('web').turns, 2)
  assert.equal(brain.experience.relationship('qq').turns, 1)
  assert.equal(brain.view().experience.processing, false)
  assert.ok(brain.audit.verify().ok)
})

test('已提交而未快照的记忆可恢复，不重放感受，重试仍可去重', async (t) => {
  const { brain: first, dir, now } = fixture(t)
  await first.receive({ eventId: '1', windowId: 'a', payload: '你好' })
  first.watchdog.snapshot()
  const message = { eventId: '2', windowId: 'a', payload: '我好难过', judged: { feelings: { 悲: 0.23 } } }
  const { memoryId } = await first.receive(message)
  const expected = first.emotion.snapshot().dims
  first.store.close()
  const running = boot({ dataRoot: dir, now })
  try {
    const { brain, restored } = running
    assert.equal(restored.recovered, 1)
    assert.equal(brain.view().revision, 2)
    assert.equal(brain.tunnel.node(memoryId).emotion.name, '悲')
    assert.ok((await brain.receive(message)).duplicate)
    assert.deepEqual(brain.emotion.snapshot().dims, expected)
    assert.equal(brain.tunnel.nodes.filter((n) => n.id === memoryId).length, 1)
    assert.throws(() => boot({ dataRoot: dir, now }), /独占/)
  } finally { running.stop() }
  const again = boot({ dataRoot: dir, now })
  try {
    assert.equal(again.brain.view().revision, 2)
    assert.equal(again.restored.recovered, 0)
  } finally { again.stop() }
})

test('首份快照之前断开，SQLite 检查点仍可单独恢复', async (t) => {
  const { brain, dir, now } = fixture(t)
  const receipt = await brain.receive({ windowId: 'a', eventId: 'before-first-snapshot', payload: '我爱你' })
  brain.store.close()
  const next = boot({ dataRoot: dir, now })
  try {
    assert.equal(next.restored.recovered, 1)
    assert.ok(next.brain.tunnel.node(receipt.memoryId))
    assert.equal(next.brain.view().revision, receipt.revision)
  } finally { next.stop() }
})

test('回执写入故障时原话、审计、情绪与关系一同回滚，串行链可继续', async (t) => {
  const { brain } = fixture(t)
  const before = [brain.emotion.snapshot(), brain.psyche.state(), brain.audit.count(), brain.memory.count()]
  brain.store.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT, 'synthetic abort'); END")
  const opts = { payload: '我喜欢吃鱼，谢谢你', windowId: 'a', eventId: 123 }
  await assert.rejects(brain.receive(opts), /synthetic abort/)
  assert.deepEqual([brain.emotion.snapshot(), brain.psyche.state(), brain.audit.count(), brain.memory.count()], before)
  assert.equal(brain.view().revision, 0)
  assert.equal(brain.view().experience.processing, false)
  assert.equal(brain.tunnel.nodes.length, 0)
  brain.store.exec('DROP TRIGGER fail_receipt')
  assert.equal((await brain.receive(opts)).revision, 1)
  assert.ok(brain.audit.verify().ok)
})

test('内心冲突自然衰减，只反思一次，不能冒充对话或带出主动消息', async (t) => {
  const { brain, advance } = fixture(t)
  const reports = []
  brain.bus.on('conflict:attended', (c) => reports.push(c))
  brain.self.conflict('画画和预想不一样', 0.8)
  await brain.tickAll()
  const high = brain.loop.status().restless
  advance(MIN)
  await brain.tickAll()
  assert.equal(reports.length, 1)
  assert.ok(brain.loop.status().restless < high)
  for (let i = 0; i < 4; i++) { advance(MIN); await brain.tickAll() }
  assert.equal(reports.length, 1)
  assert.equal(brain.memory.count(), 0)
  assert.equal(brain.pendingSpeak(), 0)
  assert.equal(brain.view().revision, 0)
  assert.equal(brain.self.settleConflict('不存在'), 0)
  const c = brain.self.conflict('余波', 0.8)
  assert.equal(brain.self.settleConflict(c.label, 'abc'), 0.4)
  assert.equal(brain.self.settleConflict(c.label, 0.1), 0)
})

test('睡着时冲突只衰减，醒后继续，快照恢复不重新触发相同反思', async (t) => {
  const { brain, dir, advance, now } = fixture(t)
  brain.self.conflict('画画和预想不一样', 0.7)
  brain.forceAsleep()
  const reports = []
  brain.bus.on('conflict:attended', (c) => reports.push(c))
  advance(MIN)
  await brain.tickAll()
  assert.equal(reports.length, 0)
  await brain.receive({ windowId: 'web', payload: '醒了吗' })
  assert.equal(brain.clock.snapshot().asleep, false)
  advance(MIN)
  await brain.tickAll()
  assert.equal(reports.length, 1)
  brain.watchdog.snapshot()
  const other = createBrain({ dataRoot: dir, now })
  try {
    assert.ok(other.watchdog.restore().ok)
    other.bus.on('conflict:attended', (c) => reports.push(c))
    advance(MIN)
    await other.tickAll()
    assert.equal(reports.length, 1)
    assert.equal(other.view().revision, 1)
  } finally { other.store.close() }
})

test('道歉后切到已绑定私聊仍有余韵，原句不重播，解绑和时间到都能收回', async (t) => {
  const { brain, advance, dir, now } = fixture(t)
  brain.config.privateSessionGroups = [['web', 'qq']]
  await brain.receive({ windowId: 'web', payload: '伤心的事', judged: { feelings: { 悲: 0.7 } } })
  await brain.receive({ windowId: 'web', payload: '对不起，刚才我话重了，代号红叶', judged: { feelings: { 感激: 0.3 } } })
  advance(12 * MIN)
  const r = await brain.receive({ windowId: 'qq', payload: '在吗', judged: { feelings: {} } })
  const render = (b, windowId = 'qq') => b.cognition.render({ message: '在吗', windowId })
  const seen = render(brain)
  assert.match(brain.experience.view('qq').previous.reason, /歉意/)
  assert.doesNotMatch(seen, /歉意|刚才我话重了/)
  assert.match(seen, /委屈|释然/)
  assert.doesNotMatch(seen, /代号红叶/)
  assert.doesNotMatch(render(brain, 'onebot-group-55'), /歉意|代号红叶/)
  assert.equal(brain.store.prepare('SELECT tone FROM experiences WHERE revision=?').get(r.revision).tone, null)
  brain.watchdog.snapshot()
  const other = createBrain({ dataRoot: dir, now })
  try {
    assert.ok(other.watchdog.restore().ok)
    assert.doesNotMatch(render(other), /歉意|代号红叶|委屈|释然/)
    other.config.privateSessionGroups = [['web', 'qq']]
    assert.match(render(other), /委屈|释然/)
    other.config.privateSessionGroups = []
    assert.doesNotMatch(render(other), /歉意|委屈|释然/)
  } finally { other.store.close() }
  advance(19 * MIN)
  assert.doesNotMatch(render(brain), /歉意|代号红叶|委屈|释然/)
})

test('同一人的私聊可以显式关联，其他会话只共享底色，解绑立刻停用缓存', async (t) => {
  const { brain } = fixture(t)
  await brain.receive({ windowId: 'web', payload: '我喜欢吃松露味冰淇淋，约好周六去海边' })
  const read = (windowId) => brain.cognition.build({ message: '松露味冰淇淋', windowId })
  assert.match(await read('web'), /约好周六/)
  assert.doesNotMatch(await read('qq'), /周六|海边|刚才的感受/)
  brain.config.privateSessionGroups = [['web', 'qq']]
  assert.match(await read('qq'), /约好周六/)
  assert.equal(brain.experience.relationship('qq').turns, 1)
  assert.equal(brain.experience.relationship('public').turns, 0)
  assert.doesNotMatch(await read('public'), /周六|海边|刚才的感受/)
  assert.doesNotMatch(await read(null), /周六|海边|松露/)
  assert.ok(!('privateSessionGroups' in brain.view().config))
  brain.config.privateSessionGroups = [['web', 'qq'], ['qq', 'untrusted']]
  assert.deepEqual(visibleSessions(brain.config, 'web'), ['web'])
  assert.doesNotMatch(brain.cognition.render({ message: '松露味冰淇淋', windowId: 'qq' }), /周六|海边/)
  assert.equal(brain.experience.relationship('qq').turns, 0)
})

test('同关键词的不同私聊不能在睡眠时合成一份画像，同窗整理后仍能召回', async (t) => {
  const { brain } = fixture(t)
  await brain.receive({ windowId: 'a', payload: '我喜欢吃鱼，约好周六去东湖' })
  await brain.receive({ windowId: 'b', payload: '我喜欢吃鱼，约好周六去西湖' })
  const result = await brain.sleepCycle()
  assert.equal(result.reflected.reflected, 0)
  assert.equal(result.generalized.generalized, 0)
  assert.equal(result.consolidated.groups.length, 2)
  const rows = await brain.learn.recall('喜欢吃鱼', { sessions: ['a'] })
  assert.ok(rows.some((r) => r.content.includes('东湖')))
  assert.ok(rows.every((r) => !/西湖|\[a\]/.test(r.content)))
  assert.ok(rows.some((r) => r.recordType === 'summary'))
})

test('工作结果按工具调用去重，失败不记为成功，不增加关系或泄漏原始错误', async (t) => {
  const { brain } = fixture(t)
  brain.config.workModeEnabled = true
  await brain.receive({ windowId: 'a', payload: '修一下测试', eventId: 1 })
  const info = { windowId: 'a', eventId: 1, ok: true }
  const work = brain.noteWork('修改文件：test.js', info)
  assert.ok(work?.id)
  assert.equal(brain.noteWork('修改文件：test.js', info), null)
  assert.equal(brain.memory.get(work.id).session, 'a')
  assert.ok(brain.memory.get(work.id).tags.includes('record:work'))
  const after = brain.memory.count()
  brain.noteWork('RAW_INTERNAL_ERROR', { windowId: 'a', eventId: 2, ok: false })
  assert.equal(brain.memory.count(), after)
  assert.equal(brain.experience.relationship('a').turns, 1)
  assert.equal(brain.view().revision, 3)
  assert.match(brain.view().experience.reason, /挫折|受阻|紧绷/)
  assert.doesNotMatch(JSON.stringify(brain.view()), /RAW_INTERNAL_ERROR/)
  assert.equal(brain.canSpeak('a'), false)
  assert.equal(brain.clock.snapshot().asleep, false)
})

test('工具成败独立于情绪开关，仅在原窗口短时可见，后续结果覆盖上一次', async (t) => {
  const { brain, advance } = fixture(t)
  Object.assign(brain.config, { privateSessionGroups: [['a', 'b']], workModeEnabled: true, feelEnabled: false })
  const render = (windowId) => brain.cognition.render({ message: '结果呢', windowId })
  brain.noteWork(null, { windowId: 'a', eventId: 1, ok: false })
  await brain.receive({ windowId: 'a', payload: '结果呢' })
  assert.match(render('a'), /工具操作失败/)
  assert.doesNotMatch(render('b'), /工具操作失败/)
  brain.noteWork('重试', { windowId: 'a', eventId: 2, ok: true })
  assert.match(render('a'), /工具操作成功/)
  assert.doesNotMatch(render('a'), /工具操作失败/)
  advance(31 * MIN)
  assert.doesNotMatch(render('a'), /工具操作成功/)
})

test('明确拒绝主动联系优先于冷却和意志力，重启仍生效，只有明确同意才恢复', async (t) => {
  const { brain, dir, now } = fixture(t)
  brain.config.privateSessionGroups = [['a', 'b']]
  assert.ok(brain.canSpeak('a'))
  brain.enqueueSpeak('原本想说的话', { windowId: 'a' })
  await brain.receive({ windowId: 'a', payload: '以后别主动找我了' })
  assert.equal(brain.canSpeak('a'), false)
  assert.equal(brain.canSpeak('b'), false)
  assert.match(brain.cognition.render({ windowId: 'b' }), /不会主动联系/)
  assert.doesNotMatch(brain.cognition.render({ windowId: 'other' }), /不会主动联系/)
  assert.equal(brain.canSpeak('other'), true)
  assert.equal(brain.speakIntent().ok, false)
  const other = createBrain({ dataRoot: dir, now })
  try {
    assert.equal(other.canSpeak('a'), false)
    await other.receive({ windowId: 'a', payload: '“可以主动找我”是什么意思' })
    assert.equal(other.canSpeak('a'), false)
    await other.receive({ windowId: 'a', payload: '可以主动找我了' })
    assert.ok(other.canSpeak('a'))
  } finally { other.store.close() }
})

test('模型超过预算后只用一次本地判断，迟到的结果不修改已提交状态', async (t) => {
  let resolveLate
  let calls = 0
  const response = (text) => resp({ status: 200, body: JSON.stringify({
    choices: [{ index: 0, message: { role: 'assistant', content: text } }],
  }) })
  const { brain } = fixture(t, { chatFetch: () => {
    if (++calls === 1) return Promise.resolve(response('在的'))
    return new Promise((resolve) => { resolveLate = () => resolve(response('{"feelings":{"喜":0.25}}')) })
  } })
  Object.assign(brain.config, { modelEnabled: true, chatModel: 'm', chatApiEndpoint: 'https://unit.invalid/v1', judgeWaitMs: 50 })
  brain.saveSecret('main', 'fixture-placeholder-only')
  assert.ok(await brain.model.connect())
  const result = await brain.receive({ windowId: 'a', eventId: 'delayed', payload: '我好难过' })
  assert.equal(result.revision, 1)
  assert.equal(calls, 2)
  const dims = brain.emotion.snapshot().dims
  assert.ok(dims.悲 > 0)
  resolveLate()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(brain.emotion.snapshot().dims, dims)
  assert.equal(brain.view().model.judge, 0)
  assert.equal(brain.view().model.rules, 1)
  assert.ok((await brain.receive({ windowId: 'a', eventId: 'delayed', payload: '我好难过' })).duplicate)
  assert.equal(calls, 2)
})
