import assert from 'node:assert/strict'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {spawnSync} from 'node:child_process'
import test from 'node:test'
import {join} from 'node:path'
import {mkdtempSync,rmSync,writeFileSync,renameSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {createBrain} from '../src/core/brain.js'
import {boot} from '../src/index.js'

const minute=60_000
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'lx-health-'))
  let time=Date.UTC(2026,10,1,5)
  writeFileSync(join(root,'config.json'),JSON.stringify({timezone:'UTC',backupEnabled:true,backupIntervalHours:1,
    modelEnabled:false,embedMode:'off',localDrawingEnabled:false,speakEnabled:false,museEnabled:false,sleepEnabled:false}))
  const open=()=>createBrain({dataRoot:root,now:()=>time})
  let brain=open()
  function close() {
    if (brain.store.isOpen!==false) {brain.studio.close();brain.store.close()}
  }
  t.after(()=>{
    close()
    rmSync(root,{recursive:true,force:true})
    rmSync(root+'.backup',{recursive:true,force:true})
  })
  return {get brain(){return brain},root,now:()=>time,async advance(ms){time+=ms;await brain.tickAll()},
    close,restart(){close();brain=open()}}
}

test('停机已保存但旧文件暂时删不掉，返回成功并保留清理告警与最新状态',async t=>{
  const root=mkdtempSync(join(tmpdir(),'lx-saved-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',speakEnabled:false,
    backupEnabled:false,sleepEnabled:false,localDrawingEnabled:false,museEnabled:false}))
  let app=boot({dataRoot:root})
  t.after(()=>{app.stop();rmSync(root,{recursive:true,force:true})})
  const b=app.brain
  // 第一份整份仍是基底，第十二次发布时才会移除最旧增量。
  for(let n=0;n<11;n++)b.watchdog.snapshot()
  await b.receive({windowId:'local',eventId:'last',payload:'合成最后一条',meaning:new Map()})
  const del=fs.unlinkSync
  const stub=t.mock.method(fs,'unlinkSync',path=>{
    if(String(path).endsWith('.json'))throw Object.assign(Error('blocked'),{code:'EACCES'})
    return del(path)
  })
  syncBuiltinESMExports()
  try {
    const saved=app.stop()
    assert.ok(stub.mock.callCount()>0)
    assert.equal(saved,true)
  } finally {stub.mock.restore();syncBuiltinESMExports()}
  assert.equal(b.watchdog.health().problem.reason,'cleanup')
  assert.equal(b.watchdog.health().failures,0)
  app=boot({dataRoot:root})
  assert.equal(app.restored.file,b.watchdog.stats().file)
  assert.equal(app.restored.skipped,0)
  assert.equal(app.brain.experience.snapshot().revision,1)
  assert.equal(app.brain.audit.verify().ok,true)
})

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

test('三槽已满时补记前重启，不能立刻多覆盖一个健康恢复点',async t=>{
  const f=fixture(t)
  for (let i=0;i<3;i++) await f.advance(60*minute)
  f.brain.store.exec("CREATE TEMP TRIGGER no_mark BEFORE UPDATE ON meta WHEN new.key='rolling_backup_at' BEGIN SELECT RAISE(IGNORE); END")
  await f.advance(60*minute)
  const prior=f.brain.ops().backup
  const publishedAt=f.now()
  assert.equal(prior.problem.reason,'marker')
  f.restart()
  await f.advance(1000)
  assert.deepEqual(f.brain.ops().backup.slots,prior.slots)
  assert.equal(f.brain.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_at'").get().value,String(publishedAt))
  assert.equal(f.brain.ops().backup.problem,null)
  f.restart()
  await f.advance(59*minute)
  assert.deepEqual(f.brain.ops().backup.slots,prior.slots)
  await f.advance(minute)
  assert.equal(f.brain.ops().backup.slots.filter(s=>s.at===f.now()).length,1)
})

for (const recovering of [false,true]) test('临时读不到健康槽时不得覆盖任何恢复点 '+(recovering?'重启补记':'选槽'),async t=>{
  const f=fixture(t)
  for (let i=0;i<3;i++) await f.advance(60*minute)
  if (recovering) {
    f.brain.store.exec("CREATE TEMP TRIGGER no_mark BEFORE UPDATE ON meta WHEN new.key='rolling_backup_at' BEGIN SELECT RAISE(IGNORE); END")
    await f.advance(60*minute)
    f.restart()
  }
  const b=f.brain,prior=b.ops().backup.slots
  const i=recovering ? 0 : 2, file=f.root+'.backup/slot-'+i+'.meta.json'
  const ids=()=>prior.map(s=>fs.statSync(f.root+'.backup/slot-'+s.slot).ino)
  const before=ids()
  const read=fs.readFileSync
  const stub=t.mock.method(fs,'readFileSync',(path,...args)=>{
    if (path===file) throw Object.assign(Error('unavailable '+file),{code:'EACCES'})
    return read(path,...args)
  })
  syncBuiltinESMExports()
  try {
    await f.advance(recovering?1000:60*minute)
    const report=b.ops().backup
    assert.deepEqual(ids(),before)
    assert.equal(report.problem.reason,'access')
    assert.equal(report.retryAt,f.now()+5*minute)
    assert.equal(report.slots[i].unreadable,true)
    assert.equal(report.slots.filter(s=>s.valid).length,2)
    assert.ok(!JSON.stringify(report).includes(file))
  } finally {stub.mock.restore();syncBuiltinESMExports()}
  await f.advance(5*minute-1)
  assert.deepEqual(b.ops().backup.slots,prior)
  await f.advance(1)
  const result=b.ops().backup
  assert.equal(result.problem,null)
  assert.deepEqual(result.slots.slice(1),prior.slice(1))
  assert.equal(result.slots[0].at,recovering ? prior[0].at : f.now())
  assert.equal(b.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_prepared'").get(),undefined)
})

for (const fault of ['root','listing','receipt']) test('轮换中断后巡检不可读的旧槽仍可查看快照和其他检查 '+fault,async t=>{
  const f=fixture(t)
  for (let i=0;i<3;i++) await f.advance(60*minute)
  const dir=f.root+'.backup',prior=f.brain.ops().backup.slots
  const previous=join(mkdtempSync(join(dir,'.writing-')),'previous')
  renameSync(join(dir,'slot-2'),previous)
  assert.deepEqual(f.brain.ops().backup.slots,prior)
  const method=fault==='listing'?'readdirSync':'lstatSync', original=fs[method]
  const target=fault==='receipt'?join(dir,'slot-2.meta.json'):dir
  const stub=t.mock.method(fs,method,(path,...args)=>{
    if(path===target)throw Object.assign(Error('private '+path),{code:'EIO'})
    return original(path,...args)
  })
  syncBuiltinESMExports()
  try {
    await f.advance(60*minute)
    const r=f.brain.ops()
    assert.equal(r.backup.problem.reason,'write')
    assert.equal(r.backup.slots.filter(s=>s.unreadable).length,fault==='root'?3:1)
    if(fault!=='root')assert.deepEqual(r.backup.slots.slice(0,2),prior.slice(0,2))
    assert.equal(r.audit.ok,true)
    assert.equal(r.snapshot.failures,0)
    assert.ok(!JSON.stringify(r).includes(target))
  } finally {stub.mock.restore();syncBuiltinESMExports()}
  assert.deepEqual(f.brain.ops().backup.slots,prior)
})

test('数据库头短读时暂缓轮换，元数据确实损坏时可重新使用坏槽',async t=>{
  const f=fixture(t)
  for (let i=0;i<3;i++) await f.advance(60*minute)
  const prior=f.brain.ops().backup.slots
  const read=fs.readSync
  let missed=false
  const stub=t.mock.method(fs,'readSync',(fd,buf,...rest)=>{
    if (!missed && buf.length===16) {missed=true;return 0}
    return read(fd,buf,...rest)
  })
  syncBuiltinESMExports()
  try {await f.advance(60*minute)} finally {stub.mock.restore();syncBuiltinESMExports()}
  assert.deepEqual(f.brain.ops().backup.slots,prior)
  assert.equal(f.brain.ops().backup.problem.reason,'write')
  writeFileSync(f.root+'.backup/slot-2.meta.json','{')
  assert.equal(f.brain.ops().backup.slots[2].valid,false)
  assert.equal(f.brain.ops().backup.slots[2].unreadable,undefined)
  await f.advance(5*minute)
  const report=f.brain.ops().backup
  assert.equal(report.problem,null)
  assert.deepEqual(report.slots.slice(0,2),prior.slice(0,2))
  assert.equal(report.slots[2].at,f.now())
})

test('发布后清理暂存失败不改变提交时间，也不会五分钟后重复轮换',async t=>{
  const f=fixture(t)
  for (let i=0;i<3;i++) await f.advance(60*minute)
  const remove=fs.rmSync
  const stub=t.mock.method(fs,'rmSync',(path,opts)=>{
    if (String(path).startsWith(f.root+'.backup/.writing-')) {
      throw Object.assign(Error('temporary cleanup failure'),{code:'EACCES'})
    }
    return remove(path,opts)
  })
  syncBuiltinESMExports()
  try { await f.advance(60*minute) } finally {stub.mock.restore();syncBuiltinESMExports()}
  const r=f.brain.ops().backup
  assert.equal(r.problem.reason,'cleanup')
  assert.equal(r.retryAt,null)
  assert.equal(r.slots.filter(s=>s.valid && s.at===f.now()).length,1)
  assert.equal(f.brain.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_at'").get().value,String(f.now()))
  await f.advance(5*minute)
  assert.deepEqual(f.brain.ops().backup.slots,r.slots)
  f.restart()
  await f.advance(1000)
  assert.deepEqual(f.brain.ops().backup.slots,r.slots)
})

for (const edge of ['before','after']) test('外部回执改名前后直接退出，重开只轮换一次 '+edge,async t=>{
  const f=fixture(t)
  for (let i=0;i<3;i++) await f.advance(60*minute)
  const previous=f.brain.ops().backup.slots
  const at=f.now()+60*minute
  f.close()
  const child=spawnSync(process.execPath,['--input-type=module','-e',[
    "import fs from 'node:fs'",
    "import {syncBuiltinESMExports} from 'node:module'",
    "const [entry,root,instant,edge]=process.argv.slice(1)",
    "const move=fs.renameSync",
    "fs.renameSync=(a,b)=>{",
    "  const marker=b===root+'.backup/slot-0.meta.json'",
    "  if(marker && edge==='before')process.exit(73)",
    "  move(a,b)",
    "  if(marker)process.exit(74)",
    "}",
    "syncBuiltinESMExports()",
    "const {createBrain}=await import(entry)",
    "let time=Number(instant)-1000",
    "const b=createBrain({dataRoot:root,now:()=>time})",
    "time+=1000",
    "await b.tickAll()",
  ].join('\n'),new URL('../src/core/brain.js',import.meta.url).href,f.root,String(at),edge],{timeout:15000,encoding:'utf8'})
  assert.ifError(child.error)
  assert.equal(child.status,edge==='before'?73:74,child.stderr)
  f.restart()
  await f.advance(60*minute+1000)
  const report=f.brain.ops().backup
  assert.deepEqual(report.slots.slice(1),previous.slice(1))
  assert.equal(report.slots[0].at,edge==='before'?at+1000:at)
  assert.equal(report.slots[0].valid,true)
  assert.equal(report.problem,null)
  assert.equal(f.brain.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_prepared'").get(),undefined)
})

test('补记失败后若清除准备记录报错，不得再覆盖其他槽',async t=>{
  const f=fixture(t)
  f.brain.store.exec("CREATE TEMP TRIGGER fail_cleanup BEFORE DELETE ON meta WHEN old.key='rolling_backup_prepared' BEGIN SELECT RAISE(ABORT,'synthetic'); END")
  await f.advance(60*minute)
  const slots=f.brain.ops().backup.slots
  assert.equal(slots.filter(s=>s.valid).length,1)
  assert.equal(f.brain.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_at'").get().value,String(f.now()-60*minute))
  f.brain.store.exec('DROP TRIGGER fail_cleanup')
  f.restart()
  await f.advance(5*minute)
  assert.deepEqual(f.brain.ops().backup.slots,slots)
  assert.equal(f.brain.store.prepare("SELECT value FROM meta WHERE key='rolling_backup_prepared'").get(),undefined)
})
