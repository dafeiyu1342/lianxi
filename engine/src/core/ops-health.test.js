import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createBrain} from './brain.js'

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
