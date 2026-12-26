import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createBrain} from './brain.js'

test('短周期重启不会重置备份倒计时，损坏的审计不能自动覆盖健康槽位',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-ops-clock-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    backupEnabled:true,backupSlots:1,backupIntervalHours:12,timezone:'UTC',
    sleepEnabled:false,museEnabled:false,modelEnabled:false,embedMode:'off',
  }))
  let at=Date.UTC(2026,1,1)
  const open=()=>createBrain({dataRoot,now:()=>at})
  let brain=open()
  const close=()=>{brain.studio.close();brain.store.close()}
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true});rmSync(dataRoot+'.backup',{recursive:true,force:true})})
  brain.audit.record('write',{payload:{test:true}})
  const advance=async hours=>{at+=hours*3600e3;await brain.tickAll()}
  await advance(8)
  assert.equal(brain.rollingBackup.list()[0].ok,false)
  close()
  brain=open()
  await advance(4)
  const saved=brain.rollingBackup.list()[0]
  assert.equal(saved.valid,true)
  assert.equal(saved.at,at)
  close()
  brain=open()
  await advance(11)
  assert.equal(brain.rollingBackup.list()[0].at,saved.at)
  brain.store.exec("UPDATE audit_log SET payload='{}' WHERE id=1")
  await advance(1)
  assert.equal(brain.view().opsHealth.audit.firstBadId,1)
  assert.equal(brain.rollingBackup.list()[0].at,saved.at)
})

test('启动与维护时检查审计，普通刷新不遍历日志，手动检查不返回正文或目录',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-ops-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({timezone:'UTC',deepTidyHour:4,backupEnabled:false,
    sleepEnabled:false,museEnabled:false,modelEnabled:false,embedMode:'off'}))
  let at=Date.UTC(2026,0,10,3,59)
  const open=()=>createBrain({dataRoot,now:()=>at})
  let b=open()
  const close=()=>{b.studio.close();b.store.close()}
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true});rmSync(dataRoot+'.backup',{recursive:true,force:true})})
  for (let i=0;i<3;i++) b.audit.record('write',{payload:{text:'PRIVATE_CHECK_'+i}})
  const {audit,backup}=b.ops()
  assert.deepEqual(audit,{ok:true,checked:3,firstBadId:null,checkedAt:at})
  assert.equal(backup.enabled,false)
  assert.equal(backup.slots.length,3)
  assert.equal(existsSync(dataRoot+'.backup'),false)
  b.store.exec("UPDATE audit_log SET payload='{}' WHERE id=2")
  assert.deepEqual(b.view({countsOnly:true}).opsHealth.audit,audit)
  at+=60000
  await b.tickAll()
  const fault=b.view({countsOnly:true}).opsHealth.audit
  assert.deepEqual(fault,{ok:false,checked:2,firstBadId:2,checkedAt:at})
  at+=60000
  await b.tickAll()
  assert.equal(b.view().opsHealth.audit.checkedAt,fault.checkedAt)
  close()
  b=open()
  assert.deepEqual(b.view().opsHealth.audit,{...fault,checkedAt:at})
  b.rollingBackup.backup()
  const report=b.ops()
  assert.equal(report.audit.firstBadId,2)
  assert.equal(report.backup.slots[0].valid,true)
  assert.ok(!JSON.stringify(report).includes(dataRoot))
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE_CHECK_|payload|record_hash|prev_hash/)
})
