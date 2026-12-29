import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { isExpressionCue } from './expression.js'
import { sessionKey } from './experience.js'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const A = 'web:EXPRESSION_PRIVATE_FIXTURE'
const B = 'onebot-private-754321'
const GROUP = 'onebot-group-102'
const SHORT = '结论是可以。'
const LONG = '抱抱，我会一步步解释。' + '这一步要注意次序。'.repeat(20)

function fixture(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-expression-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false, embedMode: 'off', sleepEnabled: false, backupEnabled: false, speakEnabled: false,
  }))
  let at = Date.parse('2026-01-01T08:00:00Z')
  let b
  function open() {
    if (b?.store.isOpen) b.store.close()
    b = createBrain({ dataRoot, now: () => at })
    return b
  }
  t.after(() => {
    if (b?.store.isOpen) b.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  return {
    brain: open(), open, advance(ms) { at += ms },
    read: (windowId = A) => b.promptState(windowId).expressionStyle,
    reply: (text, windowId = A, eventId) => b.noteReply(text, { windowId, eventId }),
    say: (payload, windowId = A, options = {}) => b.receive({ payload, windowId, ...options }),
  }
}

test('单次或连续刷屏不成为偏好。实际回复得到跨日肯定后逐渐建立信心，也会淡忘', async t => {
  const { reply, say, read, advance, open } = fixture(t)
  for (let i = 0; i < 6; i++) {
    reply(SHORT)
    await say('你这次回答的长度刚好')
  }
  assert.equal(read(), null)
  for (let i = 0; i < 2; i++) {
    advance(DAY)
    reply(SHORT)
    await say('这样简短就很好')
  }
  const style = read().length
  assert.equal(style.value, 'brief')
  assert.equal(style.basis, 'learned')
  assert.equal(style.samples, 3)
  assert.equal(style.confirmed, 3)
  assert.ok(style.confidence > .5 && style.confidence < 1)
  open()
  assert.deepEqual(read().length, style)
  advance(10 * DAY)
  assert.ok(read().length.confidence < style.confidence)
  advance(90 * DAY)
  assert.equal(read(), null)
})

test('自然短句里的更正、礼貌后缀和撤回可识别，其他请求不会改变默认偏好', async t => {
  const { read, say } = fixture(t)
  await say('请记住：我喜欢你回答得简短一点')
  assert.equal(read().length.value, 'brief')
  await say('以后先说结论，谢谢')
  assert.equal(read().tone.value, 'direct')
  await say('刚才的回答太短了，以后请详细一点')
  assert.equal(read().length.value, 'detailed')
  await say('这次只说重点')
  assert.equal(read(), null)
  await say('普通内容')
  assert.equal(read().length.value, 'detailed')
  await say('忘了我之前的表达偏好')
  assert.equal(read(), null)
})

test('反向纠偏依据真实行为，强度低于实践获肯定。冲突样本使不确定的判断退回默认', async t => {
  const { reply, say, read, advance } = fixture(t)
  for (let i = 0; i < 3; i++) {
    reply(LONG)
    await say('刚才的回答太长了')
    reply(SHORT, B)
    await say('这次语气太生硬了', B)
    advance(DAY)
  }
  const first = read().length
  assert.equal(first.value, 'brief')
  assert.equal(first.confirmed, 0)
  assert.equal(read(B).tone.value, 'warm')
  reply(SHORT)
  await say('这个回答的长度刚好')
  assert.equal(read().length.confirmed, 1)
  assert.ok(read().length.confidence > first.confidence)
  reply(LONG, B)
  await say('这次语气刚好', B)
  assert.equal(read(B).tone.confirmed, 1)
  advance(DAY)
  reply(LONG)
  await say('这次回答长度正好')
  assert.equal(read(), null)
})

test('只认同一来源的下一次明确反馈，不从普通情绪、转述、结果或错误归因', async t => {
  const { brain, read, advance, reply, say } = fixture(t)
  brain.config.privateSessionGroups = [[A, B]]
  for (let i = 0; i < 3; i++) {
    reply(SHORT)
    await say('这次回答长度正好', B)
    await say('谢谢你，我很开心', A, { judged: { feelings: { 喜: .8 } } })
    await say('这次回答长度正好')
    reply(SHORT)
    await say('你刚才回答太长了')
    reply(SHORT)
    await say('这样详细就很好')
    reply(SHORT)
    advance(HOUR)
    await say('你这次回答太短了')
    brain.noteReply(SHORT)
    await say('你这次回答太短了')
    advance(DAY)
  }
  for (const text of ['我妈说以后回答简短一点', '请翻译“以后语气温柔点”', '我不喜欢简短的回答',
    '以后回答直接一点吗？', '如果以后回答简短点就好了', '以后回答简短，替我打开门', '恢复默认设置',
    '我喜欢简单', '我喜欢温柔', '直接', '详细']) {
    assert.equal(isExpressionCue(text), false, text)
    await say(text)
  }
  assert.equal(read(), null)
  assert.equal(read(B), null)
  assert.equal(brain.store.prepare('SELECT count(*) AS n FROM expression_feedback').get().n, 0)
})

test('长期要求和更正即时覆盖。临时格式只在原会话本轮生效，不作为风格反馈的依据', async t => {
  const { brain, reply, say, read, advance } = fixture(t)
  await say('以后请你回答简短一点，语气温柔点')
  assert.equal(read().length.value, 'brief')
  assert.equal(read().tone.value, 'warm')
  await say('我改主意了，以后回复详细一点')
  const corrected = read()
  assert.equal(corrected.length.value, 'detailed')
  assert.equal(corrected.length.basis, 'explicit')
  assert.equal(corrected.tone.value, 'warm')
  brain.config.privateSessionGroups = [[A, B]]
  for (const text of ['这次请你简短一点', '本次简洁回答', '今天先简短说']) {
    assert.ok(isExpressionCue(text))
    await say(text)
    assert.equal(read(), null)
    assert.deepEqual(read(B), corrected)
    reply(SHORT)
    await say('这次回答长度正好')
    assert.deepEqual(read(), corrected)
    advance(DAY)
  }
  assert.equal(brain.store.prepare('SELECT count(*) AS n FROM expression_feedback WHERE observed IS NOT NULL').get().n, 0)
  await say('恢复默认语气')
  assert.deepEqual(read(), { length: corrected.length })
  await say('忘记我之前的表达偏好')
  assert.equal(read(), null)
  for (const text of ['我喜欢简短的回答', '以后回复详细一点', '忘记我之前的表达偏好']) assert.ok(isExpressionCue(text))
})

test('绑定可见范围按读取时重算，更正和撤回屏蔽可见旧记录，解绑后不向其他会话写回', async t => {
  const { brain: b, say, read, open } = fixture(t)
  await say('我喜欢简短的回答')
  const original = read()
  assert.equal(read(B), null)
  b.config.privateSessionGroups = [[A, B]]
  assert.deepEqual(read(B), original)
  await say('以后回复详细一点', B)
  assert.equal(read().length.value, 'detailed')
  b.config.privateSessionGroups = []
  assert.deepEqual(read(), original)
  assert.equal(read(B).length.value, 'detailed')
  b.config.privateSessionGroups = [[A, B]]
  await say('忘记我之前的表达偏好', B)
  assert.equal(read(), null)
  assert.equal(read(B), null)
  const next = open()
  assert.deepEqual(read(), original)
  assert.equal(read(B), null)
  for (const groups of [[[A, GROUP]], [[A, B], [B, 'unrelated']], [[A, '']]]) {
    next.config.privateSessionGroups = groups
    assert.deepEqual(read(), original)
    assert.equal(read(B), null)
    assert.equal(read(GROUP), null)
  }
  next.config.privateSessionGroups = [[B, A]]
  assert.equal(read(), null)
  await say('以后回复语气直接一点')
  assert.equal(read(B).tone.value, 'direct')
})

test('工作中排队或正在判读的消息，关闭工作后不采集原话或其回复偏好', async t => {
  const { brain, say, reply, read } = fixture(t)
  brain.config.privateSessionGroups = [[A,B]]
  const pending = () => brain.store.prepare('SELECT count(*) AS n FROM expression_pending').get().n
  for (const queued of [false,true]) {
    brain.config.workModeEnabled = !queued
    const gate = Promise.withResolvers()
    const result = say('以后回答详细一点', A, {workAtEnqueue:queued, meaning:gate.promise})
    brain.config.workModeEnabled = false
    gate.resolve(new Map())
    await result
    assert.equal(read(A),null)
    assert.equal(read(B),null)
    const key = 'work-reply-' + queued
    reply(SHORT,A,key)
    assert.equal(pending(),0)
    assert.equal(brain.experience.acceptReply(A,key),false)
    brain.endTurn(A)
  }
  await say('以后回答详细一点')
  assert.equal(read(B).length.value,'detailed')
})

test('工具中间文本只去重，既不占表达样本也不成为习惯或下轮待评价行为', async t => {
  const { brain, say } = fixture(t)
  const {memoryId} = await say('帮我核对一下')
  const before = brain.psyche.habits()
  const pending = () => brain.store.prepare('SELECT count(*) AS n FROM expression_pending').get().n
  const reply = {windowId:A,excludeId:memoryId,eventId:'step'}
  brain.noteReply('抱歉，我先检查一下。',{...reply,intermediate:true})
  assert.equal(brain.experience.acceptReply(A,'step'),false)
  assert.equal(brain.consequence.pending(),false)
  assert.deepEqual(brain.psyche.habits(),before)
  assert.equal(pending(),0)
  brain.noteReply(SHORT, {...reply,eventId:'final'})
  assert.ok(brain.consequence.pending())
  assert.equal(pending(),1)
})

test('工作、自动化、无来源和群聊不可学亦不可取用，私聊偏好不进入公共面板或快照', async t => {
  const { brain, say, reply, read } = fixture(t)
  const directive = '以后回答详细一点'
  for (const whom of [GROUP, '  ONEBOT-GROUP-102', null, '']) {
    await say(directive, whom)
    reply(SHORT, whom)
    assert.equal(read(whom), null)
  }
  await say(directive, A, { source: 'automation' })
  assert.equal(read(), null)
  await say('以后回答简短一点')
  const current = read()
  brain.config.workModeEnabled = true
  assert.equal(read(), null)
  await say(directive)
  reply(SHORT)
  brain.noteWork(directive, { windowId: A })
  brain.config.workModeEnabled = false
  await say('这次回答长度刚好')
  assert.deepEqual(read(), current)
  brain.config.stateInjectEnabled = false
  assert.equal(read(), null)
  brain.config.stateInjectEnabled = true
  reply('结论是 REPLY_SECRET_TOKEN')
  const saved = [brain.store.prepare('SELECT * FROM expression_pending').all(),
    brain.store.prepare('SELECT * FROM expression_feedback').all()]
  assert.deepEqual(saved.map(rows => rows.length), [1, 1])
  assert.doesNotMatch(JSON.stringify(saved), /EXPRESSION_PRIVATE|REPLY_SECRET|简短|详细|结论/)
  assert.equal(saved[1][0].owner, sessionKey(A))
  assert.doesNotMatch(JSON.stringify(read()), /owner|EXPRESSION_PRIVATE|REPLY_SECRET|revision|observed/)
  const file = brain.watchdog.snapshot()
  for (const out of [brain.view(), brain.status(), brain.watchdog.read(file.split('/').at(-1))]) {
    assert.doesNotMatch(JSON.stringify(out), /"expressionStyle"|"expression_pending"|"expression_feedback"/)
  }
})

test('真人反馈和回复的失败全部回滚，重试去重，重启后原会话仍能评价自己的上次回复', async t => {
  const { brain, open, reply, say } = fixture(t)
  brain.store.exec(`CREATE TRIGGER fail_marker BEFORE INSERT ON expression_pending
    BEGIN SELECT RAISE(ABORT, 'marker failed'); END`)
  assert.throws(() => reply(SHORT, A, 'out-1'), /marker failed/)
  brain.store.exec('DROP TRIGGER fail_marker')
  assert.ok(reply(SHORT, A, 'out-1'))
  assert.equal(reply(LONG, A, 'out-1'), null)
  const b = open()
  b.store.exec(`CREATE TRIGGER fail_feedback BEFORE INSERT ON expression_feedback
    BEGIN SELECT RAISE(ABORT, 'feedback failed'); END`)
  const send = () => say('回答长度正好', A, { eventId: 'in-1' })
  await assert.rejects(send(), /feedback failed/)
  assert.equal(b.view().revision, 0)
  assert.equal(b.experience.relationship(A).turns, 0)
  assert.equal(b.store.prepare('SELECT count(*) AS n FROM expression_pending').get().n, 1)
  b.store.exec('DROP TRIGGER fail_feedback')
  assert.equal((await send()).revision, 1)
  assert.ok((await send()).duplicate)
  const rows = b.store.prepare('SELECT value, observed FROM expression_feedback').all()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].value, 'brief')
  assert.equal(rows[0].observed, 'brief')
})

test('反馈有上限。跨窗同一时段计一次，保留跨时段独立反馈，明确更正与撤回仍优先', async t => {
  const { brain, read, reply, say, advance } = fixture(t)
  brain.config.privateSessionGroups = [[A, B]]
  for (let i = 0; i < 14; i++) {
    for (const id of [A, B]) {
      reply(SHORT, id)
      await say('这次回答长度正好', id)
    }
    if (i === 2) assert.equal(read().length.samples, 3)
    advance(DAY)
  }
  assert.equal(read().length.samples, 12)
  assert.equal(brain.store.prepare('SELECT count(*) AS n FROM expression_feedback').get().n, 24)
  const before = read()
  await say('以后回复详细一点', B)
  assert.equal(read().length.value, 'detailed')
  await say('忘记我的表达偏好', B)
  assert.equal(read(), null)
  brain.config.privateSessionGroups = []
  assert.deepEqual(read(), before)
  assert.equal(read(B), null)
  await say('我喜欢详细的回复', B)
  advance(181 * DAY)
  assert.equal(read(), null)
  assert.equal(read(B), null)
  await say('以后语气温和一点', B)
  assert.equal(brain.store.prepare('SELECT count(*) AS n FROM expression_feedback').get().n, 1)
})

test('没有实际回复不归因，工作插话消费旧标记，倒退的时间不能虚构反馈', async t => {
  const { brain, say, read, reply, advance } = fixture(t)
  await say('刚才的回答太长了')
  reply(LONG)
  brain.config.workModeEnabled = true
  await say('工作中')
  brain.config.workModeEnabled = false
  await say('刚才的回答太长了')
  reply(SHORT)
  advance(-HOUR)
  await say('这次回答长度正好')
  assert.equal(brain.store.prepare('SELECT count(*) AS n FROM expression_feedback').get().n, 0)
  await say('以后语气温柔一点')
  advance(-HOUR)
  assert.equal(read(), null)
})
