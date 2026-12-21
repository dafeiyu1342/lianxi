// src/core/retention.test.js
// 日志清理：该清的清、不该清的一律不动；审计链压缩后仍可验签，悄悄截断仍发现得了。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore, appendEvent, getMeta } from './store.js'
import { createMemory } from '../memory/memory.js'
import { createAudit } from '../governance/audit.js'
import { createReview } from '../governance/review.js'
import { createCause } from '../memory/cause.js'
import { createRetention, RETENTION_DEFAULTS, AUDIT_KEEP_MIN, MAX_DAYS, RUN_EVERY_MS } from './retention.js'
import { createBrain } from './brain.js'
import { createPaintings, MAX_PAINTINGS } from '../memory/paintings.js'

const DAY = 86400e3
const NOW = 1_800_000_000_000

function rig(configExtra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-retention-'))
  const store = openStore(dir)
  const memory = createMemory(store)
  const clk = { t: NOW }
  const audit = createAudit(store, 'test-secret-test-secret-test-secret-00', { now: () => clk.t })
  const review = createReview(store, audit)
  const config = { retentionEnabled: true, writeGate: 'warn', ...configExtra }
  const cause = createCause({ db: store, audit, review, config })
  const retention = createRetention({ store, audit, config, dataRoot: dir, now: () => clk.t })
  const q = (sql, ...p) => store.prepare(sql).all(...p)
  const one = (sql, ...p) => store.prepare(sql).get(...p)
  return { dir, store, memory, audit, review, cause, config, clk, retention, q, one }
}
const cleanup = (r) => rmSync(r.dir, { recursive: true, force: true })

// 时间戳是审计字段，在写入时拨钟，不能事后改行。
function writeAt(r, at, count) {
  const saved = r.clk.t
  r.clk.t = at
  try {
    for (let i = 0; i < count; i++) r.audit.record('write', { nodeId: `n${i}`, payload: { i } })
  } finally { r.clk.t = saved }
}

test('events：超过保留天数的清掉，没超的留着', async () => {
  const r = rig()
  appendEvent(r.store, { ts: NOW - 40 * DAY, type: 'old', payload: {} })
  appendEvent(r.store, { ts: NOW - 31 * DAY, type: 'old2', payload: {} })
  appendEvent(r.store, { ts: NOW - 29 * DAY, type: 'fresh', payload: {} })
  appendEvent(r.store, { ts: NOW, type: 'now', payload: {} })
  const res = r.retention.run()
  assert.equal(res.purged.events, 2)
  assert.deepEqual(r.q('SELECT type FROM events ORDER BY id').map((x) => x.type), ['fresh', 'now'])
  cleanup(r)
})

test('因果证据：只清「已消化」且过期的；没消化的永远不动（还要拿去提边）', async () => {
  const r = rig()
  const ins = r.store.prepare('INSERT INTO cause_evidence (id, cause, effect, value, origin, ts, digested) VALUES (?, ?, ?, ?, ?, ?, ?)')
  ins.run('old-digested', 'a', 'b', -1, 'user', NOW - 60 * DAY, 1)
  ins.run('old-fresh', 'a', 'b', -1, 'user', NOW - 60 * DAY, 0)
  ins.run('new-digested', 'a', 'b', -1, 'user', NOW - 5 * DAY, 1)
  const res = r.retention.run()
  assert.equal(res.purged.evidence, 1)
  assert.deepEqual(r.q('SELECT id FROM cause_evidence ORDER BY id').map((x) => x.id), ['new-digested', 'old-fresh'])
  cleanup(r)
})

test('审核单：只清「已裁决」且过期的；还在待裁决的再旧也不动', async () => {
  const r = rig()
  const ins = r.store.prepare("INSERT INTO pending (pid, node_id, kind, content, created_at, status) VALUES (?, 'n', 'k', 'c', ?, ?)")
  ins.run('old-done', NOW - 200 * DAY, 'accepted')
  ins.run('old-rejected', NOW - 200 * DAY, 'rejected')
  ins.run('old-pending', NOW - 200 * DAY, 'pending')
  ins.run('new-done', NOW - 10 * DAY, 'accepted')
  const res = r.retention.run()
  assert.equal(res.purged.review, 2)
  assert.deepEqual(r.q('SELECT pid FROM pending ORDER BY pid').map((x) => x.pid), ['new-done', 'old-pending'])
  cleanup(r)
})

test('情景记录：只清「已沉寂 + 已被消化 + 没受保护 + 沉寂后过了期」的；知识层/自我层/锚点层一律不碰', async () => {
  const r = rig()
  const age = (id, days) => r.store.prepare('UPDATE nodes SET updated_at = ? WHERE id = ?').run(NOW - days * DAY, id)
  const add = (id, layer, tags, { silent = true, prot = false, days = 200 } = {}) => {
    r.memory.add({ id, layer, content: `内容 ${id}`, tags, protectedFlag: prot })
    if (silent) r.memory.silence(id)
    age(id, days)
  }
  add('c-consolidated', 'contextual', ['consolidated'])            // ✔ 该清
  add('c-reflected', 'contextual', ['jot', 'reflected'])           // ✔ 该清
  add('c-generalized', 'contextual', ['generalized'])              // ✔ 该清
  add('c-undigested', 'contextual', ['jot'])                       // ✘ 沉寂了但没被消化（流水账里可能还有没提炼的）
  add('c-active', 'contextual', ['consolidated'], { silent: false })   // ✘ 没沉寂
  add('c-protected', 'contextual', ['consolidated'], { prot: true })   // ✘ 受保护
  add('c-recent', 'contextual', ['consolidated'], { days: 10 })    // ✘ 没过期
  add('k-old', 'knowledge', ['consolidated'])                      // ✘ 知识层不碰（沉寂≠删除）
  add('s-old', 'self', ['consolidated'])                           // ✘ 自我层不碰
  add('a-old', 'anchor', ['consolidated'])                         // ✘ 锚点层不碰
  add('st-old', 'structural', ['consolidated'])                    // ✘ 结构层不碰
  const res = r.retention.run()
  assert.equal(res.purged.contextual, 3)
  const left = r.q('SELECT id FROM nodes ORDER BY id').map((x) => x.id)
  assert.deepEqual(left, ['a-old', 'c-active', 'c-protected', 'c-recent', 'c-undigested', 'k-old', 's-old', 'st-old'])
  cleanup(r)
})

test('审计链压缩：压完仍可验签；检查点已签名；最近 keepMin 条永远保留', async () => {
  const r = rig()
  writeAt(r, NOW - 400 * DAY, 400)
  writeAt(r, NOW - DAY, AUDIT_KEEP_MIN + 300 - 400)
  const before = r.audit.verify()
  assert.equal(before.ok, true)
  assert.equal(before.compacted, null, '没压缩过：链头是创世')
  const res = r.retention.run()
  // 共 800 条，最近 500 条永远保留 → 可压缩的只有前 300 条（id ≤ 300），哪怕前 400 条都够老
  assert.equal(res.purged.audit, 300)
  const after = r.audit.verify()
  assert.equal(after.ok, true, `压缩后仍可验签：${JSON.stringify(after)}`)
  assert.equal(after.compacted.count, 300, '检查点记着压缩了多少')
  assert.equal(after.compacted.throughId, 300)
  assert.equal(after.count, AUDIT_KEEP_MIN + 2, '最近 keepMin 条 + 1 条检查点 + 1 条 retention_run（清了东西才留，只记条数）')
  assert.ok(r.q("SELECT id FROM audit_log WHERE op = 'audit_compact'").length === 1, '检查点是链上一条正常的记录')
  assert.equal(r.q('SELECT COUNT(*) c FROM audit_log WHERE id <= 300')[0].c, 0)
  assert.equal(r.q('SELECT COUNT(*) c FROM audit_log WHERE id BETWEEN 301 AND 400')[0].c, 100, '301~400 虽然够老，但在最近 keepMin 条之内：保住了')
  cleanup(r)
})

test('审计清理预览与实删只计连续过期前缀，时钟回拨也保留较新的记录', t => {
  const r = rig()
  t.after(() => { r.store.close(); cleanup(r) })
  writeAt(r, NOW - 400 * DAY, 3)
  writeAt(r, NOW - DAY, 1)
  writeAt(r, NOW - 400 * DAY, 5)
  writeAt(r, NOW, AUDIT_KEEP_MIN)
  const before = r.audit.count()
  const preview = r.retention.run({ dryRun: true })
  assert.equal(preview.purged.audit, 3)
  assert.equal(r.audit.count(), before)
  assert.equal(r.retention.run().purged.audit, preview.purged.audit)
  assert.equal(r.one('SELECT min(id) AS first FROM audit_log').first, 4)
  assert.equal(r.audit.verify().ok, true)
  assert.equal(r.retention.plan().audit.wouldPurge, 0)
})

test('审计检查点写入失败时清理报告错误，原有记录和链尾不变', t => {
  const r = rig()
  t.after(() => { r.store.close(); cleanup(r) })
  writeAt(r, NOW - 400 * DAY, AUDIT_KEEP_MIN + 2)
  const before = r.q('SELECT * FROM audit_log ORDER BY id')
  r.store.exec("CREATE TEMP TRIGGER skip_marker BEFORE INSERT ON audit_log WHEN NEW.op='audit_compact' BEGIN SELECT RAISE(IGNORE); END")
  const result = r.retention.run()
  assert.equal(result.purged.audit, 0)
  assert.ok(result.errors.audit)
  assert.deepEqual(r.q('SELECT * FROM audit_log ORDER BY id'), before)
  assert.equal(r.audit.verify().ok, true)
})

test('审计链：最近 keepMin 条以内的，再老也不压缩', async () => {
  const r = rig()
  writeAt(r, NOW - 999 * DAY, 100)
  const res = r.retention.run()
  assert.equal(res.purged.audit, 0, `总共才 100 条，不到 keepMin=${AUDIT_KEEP_MIN}`)
  assert.equal(r.audit.count(), 100)
  assert.equal(r.audit.verify().ok, true)
  cleanup(r)
})

test('审计链：悄悄截断前缀（没有检查点）会被发现；伪造检查点或改检查点也会被发现', async () => {
  const r = rig()
  for (let i = 0; i < 50; i++) r.audit.record('write', { payload: { i } })
  assert.equal(r.audit.verify().ok, true)
  // 没经过压缩，直接删前缀
  r.store.prepare('DELETE FROM audit_log WHERE id <= 10').run()
  const v = r.audit.verify()
  assert.equal(v.ok, false)
  assert.equal(v.reason, 'truncated_without_checkpoint', '悄悄截断：没有已签名的检查点接得上链头')
  cleanup(r)

  // 正常压缩之后再改检查点内容 → 检查点的签名对不上
  const r2 = rig()
  writeAt(r2, NOW - 400 * DAY, 40)
  writeAt(r2, NOW, AUDIT_KEEP_MIN + 50 - 40)
  r2.retention.run()
  assert.equal(r2.audit.verify().ok, true)
  const marker = r2.q("SELECT id, payload FROM audit_log WHERE op = 'audit_compact'")[0]
  r2.store.prepare('UPDATE audit_log SET payload = ? WHERE id = ?').run(marker.payload.replace('"count":40', '"count":4'), marker.id)
  assert.equal(r2.audit.verify().ok, false, '改了检查点内容，签名对不上')
  cleanup(r2)

  // 压缩之后改剩下的某条记录 → 照样发现
  const r3 = rig()
  writeAt(r3, NOW - 400 * DAY, 40)
  writeAt(r3, NOW, AUDIT_KEEP_MIN + 50 - 40)
  r3.retention.run()
  const victim = r3.q('SELECT id FROM audit_log ORDER BY id LIMIT 1 OFFSET 100')[0].id
  r3.store.prepare("UPDATE audit_log SET payload = '{\"hacked\":1}' WHERE id = ?").run(victim)
  const v3 = r3.audit.verify()
  assert.equal(v3.ok, false)
  assert.equal(v3.brokenAt, victim, '压缩之后的篡改照样定位得到')
  cleanup(r3)
})

test('审计链：可以反复压缩；每次检查点都接得上', async () => {
  const r = rig()
  writeAt(r, NOW - 400 * DAY, 150)
  writeAt(r, NOW - 90 * DAY, 350)
  writeAt(r, NOW, AUDIT_KEEP_MIN + 200 - 500)
  assert.equal(r.retention.run().purged.audit, 150)
  assert.equal(r.audit.verify().ok, true)
  r.clk.t += 100 * DAY
  writeAt(r, r.clk.t, 300)
  const second = r.retention.run()
  assert.equal(second.purged.audit, 350)
  const v = r.audit.verify()
  assert.equal(v.ok, true, `第二次压缩后仍可验签：${JSON.stringify(v)}`)
  assert.ok(v.compacted.throughId > 150, '链头现在接在第二个检查点上')
  cleanup(r)
})

test('保留天数 0 = 这一类永不清理；总开关关了不清；force 可以无视总开关；非法值回退默认；上限 10 年', async () => {
  const r = rig({ retentionDays: { events: 0, evidence: 30 } })
  appendEvent(r.store, { ts: NOW - 999 * DAY, type: 'ancient', payload: {} })
  assert.equal(r.retention.run().purged.events, 0, 'events 设成 0：永不清理')
  assert.equal(r.q('SELECT COUNT(*) c FROM events')[0].c, 1)
  assert.equal(r.retention.days('events'), 0)
  assert.equal(r.retention.days('review'), RETENTION_DEFAULTS.review, '没写的用默认')
  cleanup(r)

  const off = rig({ retentionEnabled: false })
  appendEvent(off.store, { ts: NOW - 999 * DAY, type: 'ancient', payload: {} })
  assert.equal(off.retention.run().skipped, 'disabled')
  assert.equal(off.q('SELECT COUNT(*) c FROM events')[0].c, 1, '总开关关了：不清')
  assert.equal(off.retention.maybeRun(), null)
  assert.equal(off.retention.run({ force: true }).purged.events, 1, 'force：手动清理无视总开关')
  cleanup(off)

  const weird = rig({ retentionDays: { events: 'abc', evidence: -5, review: 99999, audit: null, contextual: 12.9 } })
  assert.equal(weird.retention.days('events'), RETENTION_DEFAULTS.events, '非数字回退默认')
  assert.equal(weird.retention.days('evidence'), 0, '负数夹到 0（不清）')
  assert.equal(weird.retention.days('review'), MAX_DAYS, '上限 10 年')
  assert.equal(weird.retention.days('audit'), RETENTION_DEFAULTS.audit, 'null 回退默认')
  assert.equal(weird.retention.days('contextual'), 12, '小数取整')
  cleanup(weird)
})

test('预览（dryRun）：说清楚会清多少，不动任何东西；和真清的结果一致', async () => {
  const r = rig()
  appendEvent(r.store, { ts: NOW - 40 * DAY, type: 'a', payload: {} })
  appendEvent(r.store, { ts: NOW - 50 * DAY, type: 'b', payload: {} })
  r.store.prepare("INSERT INTO pending (pid, node_id, kind, content, created_at, status) VALUES ('p', 'n', 'k', 'c', ?, 'accepted')").run(NOW - 200 * DAY)
  const preview = r.retention.run({ dryRun: true })
  assert.equal(preview.dryRun, true)
  assert.equal(preview.purged.events, 2)
  assert.equal(preview.purged.review, 1)
  assert.equal(r.q('SELECT COUNT(*) c FROM events')[0].c, 2, '预览没动数据')
  const real = r.retention.run()
  assert.deepEqual(real.purged, preview.purged, '预览和实际一致')
  cleanup(r)
})

test('幂等 + 清理留痕：清掉东西才记一条（只记条数）；什么都没清就不记，免得「清理日志」自己制造日志', async () => {
  const r = rig()
  const base = r.audit.count()
  assert.equal(r.retention.run().total, 0)
  assert.equal(r.audit.count(), base, '什么都没清：不留审计')
  appendEvent(r.store, { ts: NOW - 99 * DAY, type: 'old', payload: { secret: '不该出现在审计里的内容' } })
  assert.equal(r.retention.run().total, 1)
  assert.equal(r.audit.count(), base + 1, '清了东西：留一条')
  const rec = r.q("SELECT payload FROM audit_log WHERE op = 'retention_run'")[0].payload
  assert.ok(!rec.includes('不该出现在审计里的内容'), '只记条数，不记内容')
  assert.equal(JSON.parse(rec).purged.events, 1)
  assert.equal(r.retention.run().total, 0, '再跑一遍：没有东西可清')
  assert.equal(r.audit.count(), base + 1)
  assert.equal(r.audit.verify().ok, true)
  cleanup(r)
})

test('一天最多跑一次：到点才跑；上次运行时间存在 meta 里，重启不会重复跑', async () => {
  const r = rig()
  assert.equal(r.retention.lastRun(), 0)
  assert.ok(r.retention.maybeRun(), '从没跑过：该跑')
  assert.equal(getMeta(r.store, 'retention_last') !== null, true, '上次运行记进了 meta')
  assert.equal(r.retention.maybeRun(), null, '刚跑过：不跑')
  r.clk.t += RUN_EVERY_MS - 1000
  assert.equal(r.retention.maybeRun(), null, '还没满一天')
  r.clk.t += 2000
  assert.ok(r.retention.maybeRun(), '满一天了：再跑')
  // 重启：新实例从 meta 读到上次时间
  const again = createRetention({ store: r.store, audit: r.audit, config: r.config, dataRoot: r.dir, now: () => r.clk.t })
  assert.equal(again.maybeRun(), null, '重启后不会立刻重复跑')
  assert.equal(again.lastRun(), r.clk.t)
  cleanup(r)
})

test('缺表不崩：没建因果表/审核表时那一类跳过，别的类照常清', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-retention-'))
  const store = openStore(dir)
  const audit = createAudit(store, 'test-secret-test-secret-test-secret-00')
  const retention = createRetention({ store, audit, config: { retentionEnabled: true }, dataRoot: dir, now: () => NOW })
  appendEvent(store, { ts: NOW - 99 * DAY, type: 'old', payload: {} })
  const res = retention.run()
  assert.equal(res.purged.events, 1)
  assert.equal(res.purged.evidence, 0)
  assert.equal(res.purged.review, 0)
  assert.equal(res.errors, undefined)
  assert.equal(retention.plan().evidence.skipped, 'no-table')
  rmSync(dir, { recursive: true, force: true })
})

test('stats：现有多少、保留天数、体积、快照；60 秒缓存，面板每秒读也不会每秒 COUNT', async () => {
  const r = rig()
  appendEvent(r.store, { ts: NOW, type: 'a', payload: {} })
  mkdirSync(join(r.dir, 'snapshots'))
  writeFileSync(join(r.dir, 'snapshots', 'snapshot-1.json'), '{"a":1}')
  const s = r.retention.stats()
  assert.equal(s.enabled, true)
  assert.deepEqual(s.days, RETENTION_DEFAULTS)
  assert.equal(s.counts.events, 1)
  assert.ok(s.bytes > 0, '库体积')
  assert.deepEqual(s.snapshots, { count: 1, bytes: 7 })
  appendEvent(r.store, { ts: NOW, type: 'b', payload: {} })
  assert.equal(r.retention.stats().counts.events, 1, '缓存期内不重算')
  r.clk.t += 61e3
  assert.equal(r.retention.stats().counts.events, 2, '过了 60 秒重算')
  // 配置一改立刻重算（不能让面板显示旧的开关/天数，哪怕缓存还没过期）
  const cached = r.retention.stats()
  appendEvent(r.store, { ts: NOW, type: 'c', payload: {} })
  r.config.retentionDays = { events: 5 }
  const changed = r.retention.stats()
  assert.equal(changed.days.events, 5, '改了保留天数：立刻反映')
  assert.equal(changed.counts.events, 3, '配置变了就重算（顺带刷新计数）')
  r.config.retentionEnabled = false
  assert.equal(r.retention.stats().enabled, false, '改了总开关：立刻反映')
  assert.notEqual(cached.enabled, r.retention.stats().enabled)
  r.config.retentionEnabled = true               // 下面还要真跑一次清理，总开关得开着
  r.retention.run()
  assert.ok(r.retention.stats().last, '跑完后 last 有值')
  cleanup(r)
})

test('接进主循环：tickAll 到点自动清理，一天一次；status/view 带 retention', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-retention-brain-'))
  const brain = createBrain({ dataRoot: dir })
  appendEvent(brain.store, { ts: Date.now() - 99 * DAY, type: 'old', payload: {} })
  assert.equal(getMeta(brain.store, 'retention_last'), null, '还没跑过')
  await new Promise((r) => setTimeout(r, 5))
  await brain.tickAll()
  assert.equal(brain.store.prepare('SELECT COUNT(*) c FROM events').get().c, 0, '到点自动清理')
  const last = JSON.parse(getMeta(brain.store, 'retention_last'))
  assert.equal(last.purged.events, 1)

  appendEvent(brain.store, { ts: Date.now() - 99 * DAY, type: 'old2', payload: {} })
  await new Promise((r) => setTimeout(r, 5))
  await brain.tickAll()
  assert.equal(brain.store.prepare('SELECT COUNT(*) c FROM events').get().c, 1, '一天内不再跑')

  const v = brain.view()
  assert.equal(v.retention.enabled, true)
  assert.ok('counts' in v.retention && 'days' in v.retention && 'bytes' in v.retention && 'snapshots' in v.retention)
  assert.equal(brain.status().retention.last.purged.events, 1)

  // 总开关关了：不跑
  brain.config.retentionEnabled = false
  brain.store.exec("DELETE FROM meta WHERE key = 'retention_last'")
  const fresh = createBrain({ dataRoot: dir })
  fresh.config.retentionEnabled = false
  await new Promise((r) => setTimeout(r, 5))
  await fresh.tickAll()
  assert.equal(fresh.store.prepare('SELECT COUNT(*) c FROM events').get().c, 1, '关了就不清')
  rmSync(dir, { recursive: true, force: true })
})

test('画册有上限：最旧的先退，不会随画的张数无限涨', async () => {
  const p = createPaintings()
  for (let i = 0; i < MAX_PAINTINGS + 25; i++) p.add({ prompt: `画${i}`, url: `https://x/${i}.png` })
  const list = p.list()
  assert.equal(list.length, MAX_PAINTINGS)
  assert.equal(list[0].prompt, '画25', '最旧的 25 张退了')
  assert.equal(list[list.length - 1].prompt, `画${MAX_PAINTINGS + 24}`)
  assert.equal(p.snapshot().count, MAX_PAINTINGS)
})
