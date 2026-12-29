import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { experiment, snapshotExperiment, skillExperiment } from '../scripts/experiment-day-ledger.mjs'

test('真实技能计量在副本合并、事务回滚和重启前后保持一致',async()=>{
  assert.deepEqual(await skillExperiment(),{used:4,unchanged:true,rollback:true,restart:true})
  await assert.rejects(skillExperiment('existing.db'),/synthetic-only/)
})

test('历史快照可合并明细，不能推算练习总数或将一天的反馈当作两天',()=>{
  const {before,after,sourceIntact,restored}=snapshotExperiment()
  assert.equal(sourceIntact,true)
  assert.equal(restored,true)
  assert.equal(before.qualifies,true)
  assert.equal(before.chatDays.length,3)
  assert.deepEqual(after,{...before,chatDays:['2024-02-28','2024-02-29'],days:['2024-02-29'],qualifies:false})
  assert.equal(after.practiceDays,7)
  assert.throws(()=>snapshotExperiment('existing.db'),/synthetic-only/)
})

test('两种旧日期各自计数，合并后与单一日界对照库的关系、来访和信任相同', () => {
  const result = experiment()
  assert.equal(result.status, 'merged')
  assert.equal(result.published, true)
  assert.equal(result.before.a.chatDays, 3)
  assert.equal(result.after.a.chatDays, 2)
  assert.equal(result.after.a.turns, result.before.a.turns)
  assert.deepEqual(result.after.b, result.before.b)
  assert.deepEqual(result.after, result.control)
  assert.notEqual(result.after.a.trust, .5)
  // 两组时间分别是 00:00、00:40 和 01:00、01:12。新键原先忽略的 01:12 合并后构成一次有效来访。
  assert.deepEqual(result.after.gaps, [40 * 60_000, 32 * 60_000])
  assert.deepEqual(result.after.days, ['2024-02-28', '2024-02-29'])
  assert.equal(result.repeatWrites, 0)
  assert.equal(result.restored, true)
  assert.equal(result.sourceIntact, true)
  assert.equal(result.auditIntact, true)
  assert.equal(result.otherTablesIntact, true)
})

test('否决计数按天合计，超过上限仍保留原数，不改其他服务额度或同名会话的另一库', () => {
  const result = experiment()
  assert.deepEqual(result.before.currentRows,[['willpower:2024-02-29',2],['willpower:Thu Feb 29 2024',2]])
  assert.equal(result.before.quota.used,4)
  assert.deepEqual(result.after.currentRows,[['willpower:2024-02-29',4]])
  assert.deepEqual(result.after.quota, { day:'2024-02-29', used:4, limit:3, remaining:0 })
  assert.equal(result.after.previousUsed, 1)
  assert.deepEqual(result.after.otherBudgets, result.before.otherBudgets)
  assert.deepEqual(result.otherService, { turns:2, used:1, unchanged:true })
})

test('到访重算服从每日上限，轮次保持全数', () => {
  const {before, after} = experiment('daily-limit')
  assert.equal(after.a.turns, before.a.turns)
  assert.equal(after.gaps.length, 11)
})

test('只有旧键的上一日额度原值保留，不能转到新一天', () => {
  const {before, after} = experiment('legacy-only')
  assert.equal(before.previousUsed, null)
  assert.equal(after.previousUsed, 1)
  assert.equal(after.quota.used, 4)
})

test('只合并已有证据，不为尚未修复的冲突推定和好', () => {
  const {after,control} = experiment('unrepaired')
  assert.equal(after.signals.find(row=>row.conflict_at!==null).repair_at, null)
  assert.equal(after.a.trust,control.a.trust)
  assert.ok(after.a.trust < experiment().after.a.trust)
})

for (const [scenario, reason] of [
  ['neutral-group', 'unknown-session-kind'],
  ['old-only-no-receipt','incomplete-receipts'], ['old-only-no-relationship','incomplete-relationship'],
  ['old-only-gaps','inconsistent-visits'],
  ['partial', 'incomplete-receipts'], ['missing-row', 'incomplete-relationship'],
  ['lost-gaps', 'inconsistent-visits'], ['competing-conflicts', 'multiple-conflict_at'],
  ['competing-support', 'multiple-support_at'], ['bad-date', 'invalid-day'], ['bad-weekday', 'invalid-day'],
  ['orphan', 'orphan-relationship'], ['unpaired-repair', 'unpaired-repair'],
  ['fraction', 'invalid-quota'], ['overflow', 'invalid-quota'],
  ['after-contacts', 'after-contacts'], ['after-meta', 'after-meta'], ['before-publish', 'before-publish']
]) {
  test('证据不足或中断保留原库，不发布半成品 · ' + scenario, () => {
    const result = experiment(scenario)
    assert.equal(result.status, 'held')
    assert.equal(result.reason, reason)
    assert.equal(result.sourceIntact, true)
    assert.equal(result.published, false)
    assert.equal(result.auditIntact, true)
    assert.equal(result.otherTablesIntact, true)
    if (scenario !== 'before-publish') assert.equal(result.rolledBack, true)
  })
}

test('原审计链已损坏时停止，不修补历史或发布副本', () => {
  const result = experiment('bad-audit')
  assert.equal(result.reason, 'invalid-audit')
  assert.equal(result.auditIntact, false)
  assert.equal(result.published, false)
  assert.equal(result.sourceIntact, true)
})

const command = fileURLToPath(new URL('../scripts/experiment-day-ledger.mjs',import.meta.url))
test('切换到跨日的时区不会把原先登记的 2 月 29 日改为 2 月 28 日', () => {
  const result = spawnSync(process.execPath,[command], {encoding:'utf8', env:{...process.env,TZ:'Pacific/Honolulu'}})
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).after,structuredClone(experiment().control))
})

test('实验无数据库参数，不能传入文件或服务路径', () => {
  assert.throws(() => experiment('fixture.db'), /synthetic-only/)
  assert.throws(() => experiment('mixed', 'fixture.db'), /synthetic-only/)
  const result = spawnSync(process.execPath, [command, '--db', 'fixture.db'], { encoding:'utf8' })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /synthetic-only/)
})
