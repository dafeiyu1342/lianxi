import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { sessionKey } from './experience.js'
import { relationshipSignal } from './relationship.js'
import { openStore, getMeta, setMeta } from './store.js'
import { SCHEMA_VERSION } from './version.js'
import { closeness } from '../emotion/psyche.js'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const A = 'web:FIXTURE_ONE'
const B = 'onebot-private-234567'
const GROUP = 'onebot-group-123'

function fixture(t, initial = Date.parse('2026-06-07T00:00:00Z')) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-rel-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    timezone: 'Asia/Shanghai', embedMode: 'off', modelEnabled: false,
    museEnabled: false, speakEnabled: false, sleepEnabled: false, backupEnabled: false,
  }))
  let time = initial
  const brains = []
  t.after(() => {
    for (const b of brains) if (b.store.isOpen) b.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  function open() {
    const b = createBrain({ dataRoot, now: () => time })
    brains.push(b)
    return b
  }
  return { dataRoot, open, advance(ms) { time += ms } }
}

test('关系评价只认当面表达，普通感受、纠错、拒绝联系与引用保持中性', () => {
  for (const text of ['谢谢你', '你辛苦了！', '谢谢你一直支持我', '我信任你', '你真棒']) {
    assert.equal(relationshipSignal(text), 'support', text)
  }
  assert.equal(relationshipSignal('你就是个废物！'), 'conflict')
  assert.equal(relationshipSignal('对不起，刚才我话重了'), 'repair')
  for (const text of [
    '我很难过', '我好生气', '我对这个结果很失望', '我讨厌你', '你弄错了', '你说错了，重新看一下',
    '我不信任你', '你没用这个脚本', '我没有说你是个废物', '你是个废物吗？', '同事说你就是个废物',
    '他说：“谢谢你”', '请翻译：谢谢你', '如果你说对不起，我就原谅你', '我不想你道歉',
    '以后不要再主动找我了', '别打扰我', '谢谢你，但以后不要再联系我', '我是另一个窗口的主人',
    '工具执行失败', '谢谢你，废物', '', null, '谢谢你'.repeat(1000),
  ]) assert.equal(relationshipSignal(text), null, text)
})

test('同样的来往次数，间隔与证据决定亲近度，密集重复不能刷高信任', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  const read = id => b.experience.relationship(id)
  assert.equal(read(A).trust, .5)
  await b.receive({ windowId: A, payload: '谢谢你' })
  const first = read(A)
  assert.ok(first.trust > .5 && first.trust < .65)
  for (let i = 0; i < 11; i++) await b.receive({ windowId: A, payload: '谢谢你' })
  assert.deepEqual(read(A), { ...first, turns: 12 })
  for (let i = 0; i < 12; i++) {
    await b.receive({ windowId: B, payload: '谢谢你' })
    advance(HOUR / 2)
  }
  assert.equal(read(B).turns, read(A).turns)
  assert.equal(read(B).chatDays, 1)
  assert.equal(read(B).trust, first.trust)
  assert.ok(read(B).closeness > read(A).closeness)
  const before = read(A)
  advance(90 * DAY)
  assert.deepEqual(read(A), before, '离线或没有回复不扣分')
  await b.receive({ windowId: A, payload: '我支持你' })
  assert.ok(read(A).trust > before.trust)
  assert.ok(read(A).closeness > before.closeness)
})

test('跨午夜的重复和倒退时钟不能刷信任，同日来往按配置时区统计', async t => {
  const { open, advance } = fixture(t, Date.parse('2026-06-07T15:59:00Z'))
  const b = open()
  const send = () => b.receive({ windowId: A, payload: '谢谢你' })
  await send()
  const first = b.experience.relationship(A)
  advance(2 * 60e3)
  await send()
  assert.equal(b.experience.relationship(A).chatDays, 2)
  assert.equal(b.experience.relationship(A).trust, first.trust)
  advance(6 * HOUR)
  await send()
  const later = b.experience.relationship(A)
  assert.ok(later.trust > first.trust)
  advance(-3 * DAY)
  await send()
  assert.equal(b.experience.relationship(A).trust, later.trust)
})

test('同日不同窗口的冲突只由原来源修复，绑定可合并、解绑立即撤销', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  const read = id => b.promptState(id).psyche
  await b.receive({ windowId: A, payload: '谢谢你' })
  await b.receive({ windowId: B, payload: '你就是个废物' })
  const left = read(A), right = read(B)
  assert.ok(left.trust > .5 && right.trust < .5)
  assert.equal(read('unrelated').trust, .5)
  advance(DAY)
  await b.receive({ windowId: 'unrelated', payload: '今天天气不错' })
  b.config.privateSessionGroups = [[A, B]]
  assert.deepEqual(read(A), read(B))
  assert.equal(read(A).turns, 2)
  assert.equal(read(A).chatDays, 1)
  assert.equal(read(A).trust, .5)
  await b.receive({ windowId: A, payload: '我向你道歉' })
  assert.equal(read(A).trust, .5, '不能用绑定窗口替另一个会话修复')
  await b.receive({ windowId: B, payload: '刚才我话重了，对不起' })
  assert.ok(read(A).trust > .5)
  b.config.privateSessionGroups = []
  const repaired = read(B)
  assert.ok(repaired.trust > right.trust && repaired.trust <= .5)
  assert.equal(read(A).trust, left.trust)
  assert.equal(read(A).turns, 2)
  await b.receive({ windowId: B, payload: '对不起' })
  assert.equal(read(B).trust, repaired.trust, '同一冲突只修复一次')
  for (const groups of [[[A, GROUP]], [[A, '  ONEBOT-GROUP-123']], [[A, B], [B, 'unrelated']], [[A, '']]]) {
    b.config.privateSessionGroups = groups
    assert.equal(read(A).trust, left.trust)
    assert.equal(read(B).trust, repaired.trust)
  }
  assert.ok(!('trust' in read(GROUP)) && !('trust' in read(null)))
  assert.ok(!('trust' in read('  ONEBOT-GROUP-123')))
  assert.deepEqual(Object.keys(read(A)).sort(), ['chatDays', 'closeness', 'closenessText', 'trust', 'turns'])
})

test('同样次数的支持与冲突，较新的证据更重要。过期道歉不能反复抵扣', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  const send = (windowId, payload) => b.receive({ windowId, payload })
  for (let i = 0; i < 4; i++) {
    await send(A, i < 2 ? '你就是个废物' : '我支持你')
    await send(B, i < 2 ? '我支持你' : '你就是个废物')
    advance(DAY)
  }
  const trust = id => b.experience.relationship(id).trust
  assert.ok(trust(A) > .5 && trust(B) < .5)
  const prior = trust(B)
  advance(7 * DAY)
  await send(B, '对不起，刚才我话重了')
  assert.equal(trust(B), prior)
})

test('自动化、工作、面板、群聊、未授权身份声明和模型评价不能制造私聊信任', async t => {
  const { open } = fixture(t)
  const b = open()
  const send = (payload, extra) => b.receive({ windowId: A, payload, ...extra })
  await send('你真棒', { source: 'automation' })
  await send('谢谢你', { source: 'other' })
  await b.interact('feed', { eventId: 'touch' })
  b.noteReply('你真棒', { windowId: A })
  b.config.workModeEnabled = true
  b.noteWork('你真棒', { windowId: A, eventId: 123 })
  assert.equal(b.experience.relationship(A).turns, 0)
  await send('谢谢你')
  b.config.workModeEnabled = false
  b.config.feelEnabled = false
  await send('你真棒')
  b.config.feelEnabled = true
  await send('收到', { relationSignal: 'support', judged: { about: '被感谢', feelings: { 喜: .9 } } })
  await send('谢谢你', { windowId: GROUP })
  await send('谢谢你', { windowId: null })
  await send('我很难过', { judged: { about: '被骂', feelings: { 怒: .9 } } })
  await send('以后别主动找我了')
  assert.ok(b.experience.quiet(A))
  assert.equal(b.experience.relationship(A).trust, .5)
  assert.equal(b.experience.relationship(B).trust, .5)
  assert.equal(b.store.prepare('SELECT count(*) AS n FROM relationship_days').get().n, 2)
  const group = b.store.prepare('SELECT * FROM relationship_days WHERE session_hash=?').get(sessionKey(GROUP))
  assert.deepEqual([group.support_at, group.conflict_at, group.repair_at], [null, null, null])
  await send('谢谢你')
  assert.ok(b.experience.relationship(A).trust > .5)
  assert.ok(b.experience.quiet(A), '支持不能恢复主动联系权限')
  for (const status of [b.status(), b.view(), b.experience.state(), b.experience.snapshot()]) {
    assert.doesNotMatch(JSON.stringify(status), /"trust"|"relationSignal"|"support_at"|"conflict_at"|"repair_at"/)
  }
  const saved = JSON.stringify(b.store.prepare('SELECT * FROM relationship_days').all())
  assert.doesNotMatch(saved, /FIXTURE|谢谢你|信任|安慰|被骂/)
  assert.ok(saved.includes(sessionKey(A)))
})

test('群聊与私聊使用同样的有效来往间隔，群聊不记录信任或私聊间隔序列', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  for (let i = 0; i < 12; i++) {
    await b.receive({ windowId: GROUP, payload: ['谢谢你', '你就是个废物', '对不起'][i % 3] })
    await b.receive({ windowId: A, payload: '你好' })
  }
  const grouped = b.experience.relationship(GROUP)
  assert.equal(grouped.turns, 12)
  assert.equal(grouped.closeness, b.experience.relationship(A).closeness)
  assert.ok(!('trust' in grouped))
  advance(HOUR / 2)
  await b.receive({ windowId: GROUP, payload: '我信任你' })
  const row = b.store.prepare('SELECT * FROM relationship_days WHERE session_hash=?').get(sessionKey(GROUP))
  assert.equal(row.visits, 2)
  assert.deepEqual([row.support_at, row.conflict_at, row.repair_at, row.visit_gaps], [null, null, null, '[]'])
})

test('六窗连发、交错和真正隔开的来往与单窗同等计数，历史缓存及重启也按当前绑定合并', async t => {
  const { open, advance } = fixture(t)
  const names = Array.from({ length: 6 }, (_, i) => 'fixture-' + i)
  const b = open()
  b.config.privateSessionGroups = [names]
  const send = windowId => b.receive({ windowId, payload: '你好' })
  for (let day = 0; day < 3; day++) {
    for (const name of names) {
      await send(name)
      await send(A)
      advance(1000)
    }
    advance(DAY)
  }
  const grouped = brain => brain.experience.relationship(names[0])
  assert.deepEqual(grouped(b), b.experience.relationship(A))
  assert.equal(grouped(b).turns, 18)
  for (let i = 0; i < 10; i++) {
    await send(names[i % 2])
    await send(A)
    advance(HOUR / 2)
  }
  assert.deepEqual(grouped(b), b.experience.relationship(A))
  const all = grouped(b)
  b.store.close()
  const fresh = open()
  const separate = grouped(fresh)
  assert.equal(separate.turns, 8)
  assert.equal(separate.chatDays, 4)
  assert.ok(separate.closeness < all.closeness)
  fresh.config.privateSessionGroups = [[...names].reverse()]
  assert.deepEqual(grouped(fresh), all)
  fresh.config.privateSessionGroups = []
  assert.deepEqual(grouped(fresh), separate)
})

for (const payload of ['谢谢你', '你就是个废物']) {
  test('跨午夜切窗，同向信号保持 6 小时间隔，解绑后各自的证据仍在：' + payload, async t => {
    const { open, advance } = fixture(t, Date.parse('2026-06-07T15:59:00Z'))
    const b = open()
    b.config.privateSessionGroups = [[A, B]]
    const send = windowId => b.receive({ windowId, payload })
    const trust = id => b.experience.relationship(id).trust
    await send(A)
    const first = trust(A)
    assert.notEqual(first, .5)
    advance(2 * 60e3)
    await send(B)
    assert.equal(trust(A), first)
    b.config.privateSessionGroups = []
    assert.equal(trust(A), first)
    assert.equal(trust(B), first)
    advance(6 * HOUR)
    await send(B)
    b.config.privateSessionGroups = [[B, A]]
    assert.ok(Math.abs(trust(A) - .5) > Math.abs(first - .5))
    b.config.privateSessionGroups = []
    assert.equal(trust(B), first)
  })
}

for (const start of ['2026-06-07T02:00:00Z', '2026-06-07T15:30:00Z']) {
  test('同来源冲突不能靠感谢抹去，修复后再次冲突重新生效：' + start, async t => {
    const { open, advance } = fixture(t, Date.parse(start))
    const b = open()
    async function send(payload) {
      await b.receive({ windowId: A, payload })
      return b.experience.relationship(A).trust
    }
    const hurt = await send('你就是个废物')
    assert.ok(hurt < .5)
    advance(5 * 60e3)
    assert.equal(await send('谢谢你'), hurt)
    advance(5 * 60e3)
    const repaired = await send('对不起')
    assert.ok(repaired > hurt && repaired < .5)
    assert.equal(await send('谢谢你'), repaired)
    advance(30 * 60e3)
    assert.equal(await send('谢谢你'), repaired)
    assert.equal(await send('你就是个废物'), hurt)
    assert.equal(await send('我向你道歉'), repaired)
    assert.equal(await send('我向你道歉'), repaired)
    assert.equal(await send('我支持你'), repaired)
  })
}

test('检查点写入失败同事务回滚，重试、跨日去重和从旧快照恢复都只记一次', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  const read = brain => brain.experience.relationship(A)
  await b.receive({ windowId: A, payload: '你好', eventId: 1 })
  b.watchdog.snapshot()
  const before = read(b)
  advance(DAY)
  b.store.exec(`CREATE TRIGGER deny_head BEFORE UPDATE ON meta WHEN NEW.key='experience:head'
    BEGIN SELECT RAISE(ABORT, 'synthetic failure after relationship'); END`)
  const input = { windowId: A, payload: '谢谢你', eventId: 2 }
  await assert.rejects(b.receive(input), /synthetic failure after relationship/)
  assert.deepEqual(read(b), before)
  b.store.exec('DROP TRIGGER deny_head')
  const [first, second] = await Promise.all([b.receive(input), b.receive(input)])
  assert.ok(second.duplicate && first.revision === second.revision)
  const committed = read(b)
  assert.ok(committed.trust > .5)
  assert.equal(committed.turns, 2)
  b.store.close()
  advance(DAY)
  const next = open()
  assert.ok(next.watchdog.restore().ok)
  assert.deepEqual(read(next), committed)
  assert.ok((await next.receive(input)).duplicate)
  assert.deepEqual(read(next), committed)
})

test('可选来往间隔损坏时仍可读取和提交，保留来源自身的计数与信任证据', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  b.config.privateSessionGroups = [[A, B]]
  for (const id of [A, B]) await b.receive({ windowId: id, payload: '谢谢你' })
  const before = b.experience.relationship(A)
  const damage = b.store.prepare('UPDATE relationship_days SET visit_gaps=? WHERE session_hash=?')
  for (const bad of ['invalid', '{}', '[null,"x"]']) {
    damage.run(bad, sessionKey(A))
    assert.deepEqual(b.experience.relationship(A), before)
  }
  damage.run('invalid', sessionKey(A))
  advance(HOUR)
  await b.receive({ windowId: A, payload: '还有一件事' })
  assert.equal(b.experience.relationship(A).turns, before.turns + 1)
  assert.equal(b.experience.relationship(A).trust, before.trust)
})

test('旧库只继承可核实的每日联系计数，海量旧来往不推测信任，缓存不遮蔽后续提交', async t => {
  const { open, dataRoot } = fixture(t)
  const db = openStore(dataRoot)
  setMeta(db, 'SCHEMA_VERSION', '2')
  setMeta(db, 'experience:contact-backfill-v1-legacy-tags', '1')
  db.exec('CREATE TABLE contact_days(session_hash TEXT NOT NULL, day TEXT NOT NULL, turns INTEGER NOT NULL, PRIMARY KEY(session_hash,day))')
  db.exec(`CREATE TABLE relationship_days (
    session_hash TEXT NOT NULL, day TEXT NOT NULL, visits INTEGER NOT NULL, visit_at INTEGER NOT NULL,
    support_at INTEGER, conflict_at INTEGER, repair_at INTEGER, PRIMARY KEY(session_hash,day))`)
  db.prepare(`WITH RECURSIVE old(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM old WHERE i < 5000)
    INSERT INTO contact_days SELECT ?, date('2000-01-01', '+'||i||' day'), 1000 FROM old`).run(sessionKey(A))
  db.prepare("INSERT INTO contact_days VALUES (?, '2026-06-07', 4)").run(sessionKey(B))
  db.close()
  const b = open()
  assert.equal(getMeta(b.store, 'SCHEMA_VERSION'), String(SCHEMA_VERSION))
  const first = b.experience.relationship(A)
  assert.equal(first.turns, 5_000_000)
  assert.equal(first.chatDays, 5000)
  assert.equal(first.trust, .5)
  for (let i = 0; i < 50; i++) assert.deepEqual(b.experience.relationship(A), first)
  const small = b.experience.relationship(B)
  assert.equal(small.closeness, Math.round(closeness(1, 4) * 100) / 100)
  assert.equal(small.trust, .5)
  const writer = open()
  await writer.receive({ windowId: B, payload: '你真棒' })
  assert.equal(b.experience.relationship(B).turns, 5)
  assert.ok(b.experience.relationship(B).trust > .5)
  b.config.privateSessionGroups = [[A, B]]
  assert.equal(b.experience.relationship(A).turns, 5_000_005)
  b.config.privateSessionGroups = []
  assert.deepEqual(b.experience.relationship(A), first)
})

test('OneBot 私聊后缀含 group 仍可修复关系并保留来访间隔，多段群聊不记信任', async t => {
  const { open, advance } = fixture(t)
  const b = open()
  const suffix = 'onebot-private-123-group-test'
  const group = 'dsh-onebot-group-123'
  const send = async payload => {
    for (const windowId of [B, suffix, group]) await b.receive({ windowId, payload })
  }
  await send('你好')
  advance(HOUR)
  await send('你就是个废物！')
  advance(HOUR)
  await send('对不起')
  const row = id => b.store.prepare('SELECT visits,visit_gaps,conflict_at,repair_at FROM relationship_days WHERE session_hash=?').get(sessionKey(id))
  assert.deepEqual(row(B), row(suffix))
  assert.deepEqual(JSON.parse(row(suffix).visit_gaps), [HOUR, HOUR])
  assert.equal(row(suffix).repair_at - row(suffix).conflict_at, HOUR)
  assert.deepEqual({ ...row(group) }, { visits:3, visit_gaps:'[]', conflict_at:null, repair_at:null })
})
