// 全部记录为合成数据。v1 样例由旧版 createAudit 在内存 SQLite 中写入和压缩。
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAudit } from './audit.js'

const fixture = 'audit-fixture'
const hashes = [
  '0'.repeat(64),
  '222ec74d4277b849bedb018810349a14026c49abf8e1b7b0540295e8b94db8fc',
  '0ed840d0717875699fcb88c82f3b8c98195d1a8ed7d50c396e3637818d58d622',
  'd6cfb99b75f02c22508482a7866517d8f309b266376422f6057854650a6a5262',
  'a3a503b89aa5e4bda7a2451e4a59dc86b90db5c7ae7501f513a301fc81b50d31',
  'f336e40b98caab1eef4d3941be5aa4dbd96fce3ba369ab54fbad1ff00516ac1b',
]

function legacy(db, compacted) {
  db.exec(`CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, op TEXT NOT NULL, node_id TEXT,
    prev_hash TEXT, record_hash TEXT, payload TEXT NOT NULL)`)
  const insert = db.prepare('INSERT INTO audit_log VALUES (?,?,?,?,?,?,?)')
  for (let i = compacted ? 3 : 1; i <= 4; i++) {
    insert.run(i, 1000, 'write', 'n' + i, hashes[i - 1], hashes[i], JSON.stringify({ i }))
  }
  if (compacted) insert.run(5, 2000, 'audit_compact', null, hashes[4], hashes[5],
    JSON.stringify({ count: 2, throughId: 2, throughHash: hashes[2], at: 2000 }))
}

function rig(t, count = 4) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const audit = createAudit(db, fixture, { now: () => 1000 })
  for (let i = 1; i <= count; i++) audit.record('write', { nodeId: 'n' + i, payload: { i } })
  return { db, audit }
}

function rows(db) {
  return db.prepare('SELECT * FROM audit_log ORDER BY id').all()
}

for (const compacted of [false, true]) {
  test('旧库' + (compacted ? '含检查点' : '未压缩') + '，升级不改旧行，混合追加后能压缩并重开', t => {
    const dir = mkdtempSync(join(tmpdir(), 'audit-compat-'))
    const file = join(dir, 'fixture.sqlite')
    let db = new DatabaseSync(file)
    t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
    legacy(db, compacted)
    const original = rows(db)
    const audit = createAudit(db, fixture, { now: () => 3000 })
    assert.deepEqual(rows(db), original.map(row => Object.assign(Object.create(null), row, { version: 1 })))
    const before = audit.verify()
    assert.equal(before.ok, true)
    assert.equal(before.compacted?.throughId ?? null, compacted ? 2 : null)
    const receipt = audit.record('write', { nodeId: null, payload: { text: '合成片段' } })
    assert.equal(receipt.prevHash, original.at(-1).record_hash)
    assert.equal(receipt.recordHash, audit.lastHash())
    assert.equal(rows(db).at(-1).version, 2)
    assert.equal(audit.verify().ok, true)
    assert.equal(audit.compact({ beforeTs: 2500, keepMin: 1 }).pruned, original.length)
    assert.equal(audit.verify().compacted.throughId, original.at(-1).id)
    db.close()
    db = new DatabaseSync(file)
    const reopened = createAudit(db, fixture, { now: () => 4000 })
    assert.equal(reopened.verify().ok, true)
    assert.equal(reopened.verify().compacted.throughHash, original.at(-1).record_hash)
    reopened.record('after-reopen')
    assert.equal(reopened.verify().ok, true)
  })
}

test('新记录返回原回执格式，支持空节点、Unicode、相同时间和相同载荷', t => {
  const { db, audit } = rig(t, 0)
  assert.deepEqual(audit.verify(), { ok: true, count: 0, compacted: null })
  const payload = { message: '测试🌱\\n"分隔"', n: 2 }
  const a = audit.record('approve', { payload })
  const b = audit.record('approve', { payload })
  assert.deepEqual(Object.keys(a).sort(), ['prevHash', 'recordHash'])
  assert.equal(a.prevHash, hashes[0])
  assert.equal(b.prevHash, a.recordHash)
  assert.notEqual(a.recordHash, b.recordHash)
  assert.equal(audit.lastHash(), b.recordHash)
  assert.ok(rows(db).every(row => row.ts === 1000 && row.node_id === null && row.version === 2))
  assert.deepEqual(audit.verify(), { ok: true, count: 2, compacted: null })
  assert.throws(() => audit.record('audit_compact', { payload: {} }))
  assert.equal(audit.count(), 2)
})

for (const [column, value] of [
  ['op', 'reject'], ['ts', 1001], ['node_id', null], ['node_id', 'another'],
  ['prev_hash', hashes[0]], ['record_hash', null], ['payload', '{"i":99}'],
  ['version', 1], ['version', 99],
]) {
  test('单独更改第 2 行 ' + column + ' 为 ' + value + ' 时定位到该行，压缩不得抹去异常', t => {
    const { db, audit } = rig(t)
    db.prepare('UPDATE audit_log SET ' + column + '=? WHERE id=2').run(value)
    const changed = rows(db)
    const result = audit.verify()
    assert.equal(result.ok, false)
    assert.equal(result.brokenAt, 2)
    assert.throws(() => audit.compact({ beforeTs: 2000, keepMin: 1 }))
    assert.deepEqual(rows(db), changed)
  })
}

for (const [label, sql] of [
  ['调整行号', 'UPDATE audit_log SET id=9 WHERE id=4'],
  ['交换顺序', 'UPDATE audit_log SET id=9 WHERE id=1; UPDATE audit_log SET id=1 WHERE id=2; UPDATE audit_log SET id=2 WHERE id=9'],
  ['丢失中间行', 'DELETE FROM audit_log WHERE id=2'],
  ['丢失末行', 'DELETE FROM audit_log WHERE id=4'],
  ['丢失所有日志行', 'DELETE FROM audit_log'],
]) {
  test(label + ' 后，重开审计对象仍识别异常', t => {
    const { db } = rig(t)
    db.exec(sql)
    const reopened = createAudit(db, fixture)
    assert.equal(reopened.verify().ok, false)
  })
}

test('时钟回拨时只删除首段过期记录；跨多次压缩保留有效的新检查点', t => {
  const { db } = rig(t, 0)
  let at
  const audit = createAudit(db, fixture, { now: () => at })
  for (at of [1, 2, 50, 3, 4]) audit.record('event')
  at = 100
  const before = rows(db)
  assert.deepEqual(audit.previewCompact({ beforeTs: 50, keepMin: 1 }), { pruned: 2, throughId: 2 })
  assert.deepEqual(rows(db), before)
  assert.deepEqual(audit.compact({ beforeTs: 50, keepMin: 1 }), { pruned: 2, throughId: 2 })
  assert.deepEqual(rows(db).map(r => r.ts), [50, 3, 4, 100])
  assert.equal(audit.verify().ok, true)
  const last = audit.lastHash()
  at = 200
  assert.deepEqual(audit.compact({ beforeTs: 150, keepMin: 0 }), { pruned: 4, throughId: 6 })
  assert.equal(audit.count(), 1)
  assert.deepEqual(audit.verify().compacted, { count: 4, throughId: 6, throughHash: last, at: 200 })
  audit.record('retention_run')
  assert.equal(audit.verify().ok, true)
})

test('在外层事务里追加与压缩可以随整笔变更一起撤销', t => {
  const { db, audit } = rig(t)
  const before = rows(db)
  db.exec('SAVEPOINT outer_change')
  audit.record('config_change')
  assert.equal(audit.compact({ beforeTs: 2000, keepMin: 2 }).pruned, 3)
  assert.equal(audit.verify().ok, true)
  db.exec('ROLLBACK TO outer_change; RELEASE outer_change')
  assert.deepEqual(rows(db), before)
  assert.equal(audit.verify().ok, true)
  assert.equal(audit.record('retry').prevHash, before.at(-1).record_hash)
})

for (const [label, trigger] of [
  ['检查点未插入', "BEFORE INSERT ON audit_log WHEN NEW.op='audit_compact' BEGIN SELECT RAISE(IGNORE); END"],
  ['链尾未更新', 'BEFORE UPDATE ON audit_log_tip BEGIN SELECT RAISE(IGNORE); END'],
  ['部分删除被跳过', 'BEFORE DELETE ON audit_log WHEN OLD.id=2 BEGIN SELECT RAISE(IGNORE); END'],
  ['删除异常', "BEFORE DELETE ON audit_log WHEN OLD.id=2 BEGIN SELECT RAISE(ABORT, 'fixture'); END"],
  ['SQLite 已回退事务', "BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ROLLBACK, 'fixture'); END"],
  ['剩余记录写后不一致', "AFTER DELETE ON audit_log WHEN OLD.id=1 BEGIN UPDATE audit_log SET op='other' WHERE id=4; END"],
]) {
  test('压缩失败保留原链与链尾，修复后可以重试：' + label, t => {
    const { db, audit } = rig(t)
    const before = rows(db)
    db.exec('CREATE TEMP TRIGGER audit_failure ' + trigger)
    assert.throws(() => audit.compact({ beforeTs: 2000, keepMin: 1 }))
    assert.deepEqual(rows(db), before)
    assert.equal(audit.verify().ok, true)
    db.exec('DROP TRIGGER audit_failure')
    assert.equal(audit.compact({ beforeTs: 2000, keepMin: 1 }).pruned, 3)
    assert.equal(audit.verify().compacted.throughId, 3)
  })
}

test('普通追加被静默忽略或写后不一致不返回成功回执', t => {
  const { db, audit } = rig(t)
  const before = rows(db)
  for (const sql of [
    'BEFORE INSERT ON audit_log BEGIN SELECT RAISE(IGNORE); END',
    "AFTER INSERT ON audit_log BEGIN UPDATE audit_log SET node_id='other' WHERE id=NEW.id; END",
  ]) {
    db.exec('CREATE TEMP TRIGGER skip_record ' + sql)
    assert.throws(() => audit.record('config_change'))
    assert.deepEqual(rows(db), before)
    assert.equal(audit.verify().ok, true)
    db.exec('DROP TRIGGER skip_record')
  }
})
