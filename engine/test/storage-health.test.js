import assert from 'node:assert/strict'
import test from 'node:test'
import {join} from 'node:path'
import {mkdtempSync,rmSync,writeFileSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {createBrain} from '../src/core/brain.js'

const minute=60_000
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'lx-health-'))
  let time=Date.UTC(2026,10,1,5)
  writeFileSync(join(root,'config.json'),JSON.stringify({timezone:'UTC',backupEnabled:true,backupIntervalHours:1,
    modelEnabled:false,embedMode:'off',localDrawingEnabled:false,speakEnabled:false,museEnabled:false,sleepEnabled:false}))
  const brain=createBrain({dataRoot:root,now:()=>time})
  t.after(()=>{
    brain.studio.close()
    brain.store.close()
    rmSync(root,{recursive:true,force:true})
    rmSync(root+'.backup',{recursive:true,force:true})
  })
  return {brain,root,now:()=>time,async advance(ms){time+=ms;await brain.tickAll()}}
}

test('分钟快照写入失败保留上次时间，恢复后清掉当前异常，只向主人报告无正文的分类',t=>{
  const {brain:b,root}=fixture(t)
  assert.deepEqual(b.ops().snapshot,{lastSavedAt:null,problem:null,failures:0})
  b.watchdog.snapshot()
  const {lastSavedAt}=b.ops().snapshot
  assert.ok(lastSavedAt>0)
  const snapshots=join(root,'snapshots'),prior=join(root,'older')
  renameSync(snapshots,prior)
  writeFileSync(snapshots,'NOT_FOR_HEALTH')
  assert.throws(()=>b.watchdog.snapshot())
  const report=b.ops()
  assert.equal(report.snapshot.lastSavedAt,lastSavedAt)
  assert.equal(report.snapshot.failures,1)
  assert.equal(report.snapshot.problem.reason,'write')
  assert.equal(JSON.stringify(report).includes(root),false)
  assert.doesNotMatch(JSON.stringify(report),/NOT_FOR_HEALTH|EEXIST|\\.tmp|snapshot-/u)
  report.snapshot.problem.reason='changed'
  assert.equal(b.ops().snapshot.problem.reason,'write')
  rmSync(snapshots)
  renameSync(prior,snapshots)
  b.watchdog.snapshot()
  assert.equal(b.ops().snapshot.problem,null)
  assert.equal(b.ops().snapshot.failures,1)
  assert.equal(Object.hasOwn(b.view().opsHealth,'snapshot'),false)
})

test('写盘空间不足和无权限分开报告，连续刷新不提前重试，成功自动清除',async t=>{
  const {brain:b,root,advance,now}=fixture(t)
  const real=b.rollingBackup.backup
  let calls=0
  b.rollingBackup.backup=()=>{
    calls++
    if (calls<=2) throw Object.assign(new Error('NOT_FOR_HEALTH '+root),{code:calls===1?'ENOSPC':'EACCES'})
    return real()
  }
  await advance(60*minute)
  const status=b.ops().backup
  assert.deepEqual(status.problem,{at:now(),reason:'space'})
  assert.equal(status.retryAt,now()+5*minute)
  assert.equal(status.slots.length,3)
  assert.ok(status.slots.every(slot=>slot.present===false))
  assert.equal(JSON.stringify(status).includes(root),false)
  assert.doesNotMatch(JSON.stringify(status),/NOT_FOR_HEALTH|ENOSPC/)
  status.problem.reason='changed'
  assert.equal(b.ops().backup.problem.reason,'space')
  await advance(5*minute-1)
  assert.equal(calls,1)
  await advance(1)
  assert.equal(b.ops().backup.problem.reason,'access')
  b.config.backupEnabled=false
  assert.equal(b.ops().backup.retryAt,null)
  await advance(5*minute)
  assert.equal(calls,2)
  b.config.backupEnabled=true
  await advance(1000)
  assert.equal(calls,3)
  const after=b.ops().backup
  assert.equal(after.problem,null)
  assert.equal(after.retryAt,null)
  assert.deepEqual(after.slots.filter(x=>x.present),[{slot:0,at:now(),valid:true,present:true}])
})

test('SQLite 达页数上限或只读时也能给出区分明确的备份失败原因',async t=>{
  const {brain:b,advance}=fixture(t)
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  db.exec('PRAGMA max_page_count=3; CREATE TABLE sample(bytes BLOB)')
  b.rollingBackup.backup=()=>db.exec('INSERT INTO sample VALUES(zeroblob(20480))')
  await advance(60*minute)
  assert.equal(b.ops().backup.problem.reason,'space')
  db.exec('PRAGMA query_only=ON')
  await advance(5*minute)
  assert.equal(b.ops().backup.problem.reason,'access')
})

test('审计不通过时显示跳过原因，原备份仍在，读检查报告不会触发备份',async t=>{
  const {brain:b,advance}=fixture(t)
  b.audit.record('write',{payload:{text:'test-only'}})
  await advance(60*minute)
  const good=b.ops().backup.slots
  b.store.exec("UPDATE audit_log SET payload='{}' WHERE id=1")
  await advance(60*minute)
  const after=b.ops()
  assert.equal(after.audit.ok,false)
  assert.equal(after.backup.problem.reason,'audit')
  assert.deepEqual(after.backup.slots,good)
  assert.deepEqual(b.ops().backup.slots,good)
})

test('备份已发布而记录时间失败，只补记时间，不以五分钟间隔重复轮换健康槽位',async t=>{
  const {brain:b,advance,now}=fixture(t)
  b.store.exec("CREATE TEMP TRIGGER no_mark BEFORE UPDATE ON meta WHEN new.key='rolling_backup_at' BEGIN SELECT RAISE(IGNORE); END")
  await advance(60*minute)
  const at=now()
  const published=b.ops().backup
  assert.equal(published.problem.reason,'marker')
  assert.equal(published.retryAt,at+5*minute)
  assert.equal(published.slots.filter(x=>x.valid).length,1)
  await advance(5*minute)
  assert.deepEqual(b.ops().backup.slots,published.slots)
  b.store.exec('DROP TRIGGER no_mark')
  await advance(5*minute)
  const saved=b.ops().backup
  assert.deepEqual(saved.slots,published.slots)
  assert.equal(saved.problem,null)
  assert.equal(saved.retryAt,null)
  assert.equal(b.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_at'").get().value,String(at))
})
