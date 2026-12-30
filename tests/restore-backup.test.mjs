// 只启动独立临时引擎。被替换的目录、备份、凭据和审计行全部是测试夹具。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { boot } from '../engine/src/index.js'
import { getSecret } from '../engine/src/core/credentials.js'

const cli = fileURLToPath(new URL('../scripts/restore-backup.mjs',import.meta.url))
const marker = 'fixture-private-restore-value'

function digest(dir) {
  const hash = createHash('sha256')
  for (const name of readdirSync(dir,{recursive:true}).sort()) {
    const file=join(dir,name)
    hash.update(name)
    if (lstatSync(file).isFile()) hash.update(readFileSync(file))
  }
  return hash.digest('hex')
}

function run(home,args,preload,env={}) {
  const hooks=preload ? ['--import','data:text/javascript,'+encodeURIComponent(preload)] : []
  const result=spawnSync(process.execPath,['--no-warnings',...hooks,cli,...args],{
    env:{HOME:home,TMPDIR:home,LANG:'C.UTF-8',...env},encoding:'utf8',timeout:30000,
  })
  assert.ifError(result.error)
  const output=result.stdout+result.stderr
  assert.ok(!output.includes(home) && !output.includes(marker),'不能打印绝对路径或私有内容')
  return {status:result.status,...JSON.parse(output)}
}

async function fixture(t,slots=3) {
  const home=mkdtempSync(join(tmpdir(),'lianxi-offline-')),root=join(home,'data')
  mkdirSync(root,{mode:0o700})
  const config={backupSlots:slots,backupIntervalHours:24,modelEnabled:false,embedMode:'off',
    sleepEnabled:false,speakEnabled:false,museEnabled:false}
  writeFileSync(join(root,'config.json'),JSON.stringify(config))
  const engine=boot({dataRoot:root})
  t.after(()=>{ engine.stop(); rmSync(home,{recursive:true,force:true}) })
  const {brain}=engine
  brain.saveSecret('main',marker)
  await brain.receive({windowId:'fixture-private',payload:marker})
  const audit=brain.audit.verify()
  assert.ok(audit.ok && audit.count>0)
  const slot=brain.rollingBackup.backup().file
  await brain.receive({windowId:'other',payload:'仅在当前目录保留的内容'})
  const call=(...args)=>run(home,['--data-root',root,...args])
  return {home,root,engine,slot,call,audit}
}

test('列表与预演无副作用，动态槽位按配置读取，确认恢复保全原目录、凭据与审计',async t=>{
  const {home,root,engine,slot,call,audit}=await fixture(t,4)
  for (let i=1;i<4;i++) assert.equal(engine.brain.rollingBackup.backup().slot,i)
  engine.stop()
  const before=digest(root), backup=digest(root+'.backup')
  const list=call('--list')
  assert.equal(list.status,0)
  assert.equal(list.rpoHours,24)
  assert.equal(list.slots.length,4)
  assert.ok(list.slots.every(s=>s.valid))
  assert.equal(call('--slot','3','--dry-run').status,0)
  const check=call('--slot','0','--dry-run')
  assert.deepEqual(check.audit,{ok:true,checked:audit.count})
  assert.equal(digest(root),before)
  const restored=call('--slot','0','--confirm')
  assert.equal(restored.status,0)
  assert.match(restored.brokenSuffix,/^\.broken\.\d{8}-\d{6}$/u)
  assert.equal(digest(root+restored.brokenSuffix),before)
  assert.equal(digest(root+'.backup'),backup)
  assert.ok(!existsSync(join(root,'.backup-meta.json')) && existsSync(join(slot,'.backup-meta.json')))
  assert.equal(readdirSync(home).some(name=>name.startsWith('.lianxi-restore-')),false)
  const after=boot({dataRoot:root})
  try {
    assert.ok(getSecret(after.brain.store,'main')===marker)
    assert.deepEqual(after.brain.audit.verify(),audit)
    assert.equal(after.brain.store.prepare('SELECT count(*) n FROM experiences').get().n,1)
  } finally {after.stop()}
})

test('默认目标 12 小时，过期槽位按实际年龄告警，未来时间不进入恢复',async t=>{
  const {root,slot,engine,call}=await fixture(t)
  engine.stop()
  const file=join(root,'config.json'), config=JSON.parse(readFileSync(file,'utf8'))
  delete config.backupIntervalHours
  writeFileSync(file,JSON.stringify(config))
  function changeTime(at) {
    const meta=JSON.stringify({slot:0,slots:3,at})
    writeFileSync(slot+'.meta.json',meta)
    writeFileSync(join(slot,'.backup-meta.json'),meta)
  }
  changeTime(Date.now()-48*3600000)
  const dry=call('--slot','0','--dry-run')
  assert.equal(dry.rpoHours,12)
  assert.ok(dry.overdue && dry.ageHours>=48)
  changeTime(Date.now()+3600000)
  assert.equal(call('--slot','0','--confirm').reason,'future-backup')
})

test('引擎写锁和独立绘图锁任一在用均以 2 拒绝',async t=>{
  const {root,engine,call}=await fixture(t)
  const blocked=()=>{
    for (const args of [['--list'],['--slot','0','--dry-run'],['--slot','0','--confirm']]) {
      assert.deepEqual(call(...args),{status:2,ok:false,reason:'locked'})
    }
  }
  blocked()
  engine.stop()
  const lock=new DatabaseSync(join(root,'.studio.sqlite'))
  try {lock.exec('BEGIN EXCLUSIVE'); blocked()} finally {lock.close()}
  assert.equal(call('--slot','0','--dry-run').status,0)
})

test('确认阶段必须再次取得双锁，不能沿用复制前的停机判断',async t=>{
  const {root,home,engine}=await fixture(t)
  engine.stop()
  new DatabaseSync(join(root,'.studio.sqlite')).close()
  const before=digest(root)
  for (const lock of ['.writer.sqlite','.studio.sqlite']) {
    const hook=[
      "import fs from 'node:fs'", "import {syncBuiltinESMExports} from 'node:module'",
      "import {DatabaseSync} from 'node:sqlite'", 'const copy=fs.cpSync',
      "fs.cpSync=(a,b,o)=>{copy(a,b,o);if(b.endsWith('verified')){",
      "const db=new DatabaseSync(process.argv[3]+'/" + lock + "',{readOnly:true})",
      "db.exec('BEGIN EXCLUSIVE'); process.on('exit',()=>db.close())}}",
      'syncBuiltinESMExports()',
    ].join('\n')
    const result=run(home,['--data-root',root,'--slot','0','--confirm'],hook)
    assert.deepEqual(result,{status:2,ok:false,reason:'locked'})
    assert.equal(digest(root),before)
  }
})

test('轮换中断只认与正式回执匹配的 previous，忽略未发布的 next',async t=>{
  const {root,slot,call,engine}=await fixture(t)
  engine.stop()
  const scratch=join(root+'.backup','.writing-x12Yz3')
  mkdirSync(scratch,{mode:0o700})
  renameSync(slot,join(scratch,'next'))
  assert.equal(call('--list').slots[0].valid,false)
  renameSync(join(scratch,'next'),join(scratch,'previous'))
  const before=digest(root+'.backup')
  assert.equal(call('--list').slots[0].valid,true)
  assert.equal(call('--slot','0','--dry-run').status,0)
  assert.equal(call('--slot','0','--confirm').status,0)
  assert.equal(digest(root+'.backup'),before)
})

test('仅明确选择数据根、模式、非重复合法槽位才受理。无备份时不创建目录',async t=>{
  const {home,root,engine,call}=await fixture(t)
  engine.stop()
  const original=digest(root)
  assert.equal(run(home,['--list']).status,1)
  for (const args of [[],['--slot','0'],['--confirm'],['--slot','-1','--confirm'],
    ['--slot','3','--confirm'],['--slot','00','--confirm'],['--slot','0','--dry-run','--confirm'],
    ['--slot','1','--slot','0','--confirm'],['--list','--slot','1'],['--list','--data-root',root]]) {
    assert.equal(call(...args).status,1,args.join(' '))
  }
  for (const path of ['.',root+'/../data',root+'.backup/slot-0']) {
    assert.equal(run(home,['--data-root',path,'--list']).status,1)
  }
  renameSync(root+'.backup',join(home,'set-aside'))
  assert.equal(call('--list').status,1)
  assert.equal(call('--slot','0','--confirm').status,1)
  assert.equal(existsSync(root+'.backup'),false)
  assert.equal(digest(root),original)
})

test('元数据、配置、凭据、SQLite 或审计损坏即拒绝，校验不改动源槽位和现有数据',async t=>{
  const {root,slot,engine,call}=await fixture(t)
  engine.stop()
  const original=digest(root)
  function refused(reason) {
    const backup=digest(slot)
    for (const flag of ['--dry-run','--confirm']) {
      const result=call('--slot','0',flag)
      assert.equal(result.status,1)
      if (reason) assert.equal(result.reason,reason)
    }
    assert.equal(digest(root),original)
    assert.equal(digest(slot),backup)
  }
  for (const [name,bad] of [['.backup-meta.json','{}'],['config.json','[]'],
    ['.credentials.key','unusable'],['state.db','SQLite format 3\0'+'x'.repeat(400)]]) {
    const file=join(slot,name), prior=readFileSync(file)
    writeFileSync(file,bad)
    refused()
    writeFileSync(file,prior)
  }
  const db=new DatabaseSync(join(slot,'state.db'))
  try {db.exec("UPDATE audit_log SET payload='{}'")} finally {db.close()}
  refused('audit-failed')
  assert.equal(call('--list').slots[0].valid,false)
})

test('读取槽位被拒绝时报告不可读，不误报缺失或在预演和确认时替换目录',async t=>{
  const {home,root,engine}=await fixture(t)
  engine.stop()
  const before=digest(root), backup=digest(root+'.backup')
  const denied=[
    "import fs from 'node:fs'",
    "import {syncBuiltinESMExports} from 'node:module'",
    "const stat=fs.lstatSync",
    "fs.lstatSync=(file,...args)=>{",
    "  if(String(file).endsWith('.backup/slot-0'))throw Object.assign(Error('private '+file),{code:'EACCES'})",
    "  return stat(file,...args)",
    "}",
    "syncBuiltinESMExports()",
  ].join('\n')
  const list=run(home,['--data-root',root,'--list'],denied)
  assert.equal(list.status,0)
  assert.deepEqual(list.slots.map(s=>s.reason),['unreadable','missing','missing'])
  for(const flag of ['--dry-run','--confirm']){
    const r=run(home,['--data-root',root,'--slot','0',flag],denied)
    assert.deepEqual(r,{status:1,ok:false,reason:'unreadable'})
    assert.equal(digest(root),before)
    assert.equal(digest(root+'.backup'),backup)
  }
})

test('隔离试启动能读库但不能保存停机快照时，预演和确认均失败',async t=>{
  const {home,root,engine}=await fixture(t)
  engine.stop()
  const before=digest(root), backup=digest(root+'.backup')
  const block=[
    "import fs from 'node:fs'",
    "import {syncBuiltinESMExports} from 'node:module'",
    "const write=fs.writeFileSync",
    "fs.writeFileSync=(file,...args)=>{",
    "  if(String(file).endsWith('.json.tmp'))throw Object.assign(Error('synthetic'),{code:'ENOSPC'})",
    "  return write(file,...args)",
    "}",
    "syncBuiltinESMExports()",
  ].join('\n')
  const inject=[
    "import child from 'node:child_process'",
    "import {syncBuiltinESMExports} from 'node:module'",
    "const start=child.spawnSync",
    "child.spawnSync=(cmd,args,options)=>start(cmd,['--import',"+JSON.stringify('data:text/javascript,'+encodeURIComponent(block))+",...args],options)",
    "syncBuiltinESMExports()",
  ].join('\n')
  for (const flag of ['--dry-run','--confirm']) {
    const r=run(home,['--data-root',root,'--slot','0',flag],inject)
    assert.deepEqual(r,{status:1,ok:false,reason:'incompatible-engine'})
    assert.equal(digest(root),before)
    assert.equal(digest(root+'.backup'),backup)
  }
})

test('试启动子进程静默退出 0 但没有成功回执时，绝不替换原目录',async t=>{
  const {home,root,engine}=await fixture(t)
  engine.stop()
  const before=digest(root)
  const skip=`
    import child from 'node:child_process'
    import {syncBuiltinESMExports} from 'node:module'
    child.spawnSync=()=>({status:0,stdout:''})
    syncBuiltinESMExports()
  `
  for (const flag of ['--dry-run','--confirm']) {
    const r=run(home,['--data-root',root,'--slot','0',flag],skip)
    assert.deepEqual(r,{status:1,ok:false,reason:'incompatible-engine'})
    assert.equal(digest(root),before)
  }
  const noPipe=skip.replace("child.spawnSync=()=>({status:0,stdout:''})",
    "const original=child.spawnSync;child.spawnSync=(...args)=>({...original(...args),stdout:null})")
  assert.equal(run(home,['--data-root',root,'--slot','0','--dry-run'],noPipe).status,0)
  assert.equal(digest(root),before)
})

test('即使持续进化默认关闭，格式 7 槽位缺少技能正文列也不能恢复',async t=>{
  const {root,slot,engine,call}=await fixture(t)
  engine.stop()
  const before=digest(root)
  const db=new DatabaseSync(join(slot,'state.db'))
  try {
    db.exec('ALTER TABLE skill_proposals RENAME COLUMN draft_markdown TO missing_markdown')
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  } finally {db.close()}
  for (const flag of ['--dry-run','--confirm']) assert.equal(call('--slot','0',flag).status,1)
  assert.equal(digest(root),before)
})

test('格式 9 的档案签名或必要列有变动时，恢复预演和写入均拒绝',async t=>{
  const {root,slot,engine,call}=await fixture(t)
  engine.stop()
  const db=new DatabaseSync(join(slot,'state.db'))
  try {
    db.prepare('INSERT INTO profile_entries(id,scope,kind,payload,seal) VALUES(?,?,?,?,?)')
      .run('invalid-entry','local','user','{}','invalid')
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  } finally {db.close()}
  const before=digest(root)
  for(const flag of ['--dry-run','--confirm']) assert.equal(call('--slot','0',flag).status,1)
  assert.equal(digest(root),before)
  const copy=new DatabaseSync(join(slot,'state.db'))
  try {copy.exec('DELETE FROM profile_entries; ALTER TABLE profile_entries RENAME COLUMN seal TO missing_seal')}
  finally {copy.close()}
  for(const flag of ['--dry-run','--confirm']) assert.equal(call('--slot','0',flag).status,1)
  assert.equal(digest(root),before)
})

test('库文件完整但事件列被改名时，列表、预演和确认都应拒绝且不触碰原件',async t=>{
  const {root,slot,engine,call}=await fixture(t)
  engine.stop()
  const db=new DatabaseSync(join(slot,'state.db'))
  try {
    db.exec('ALTER TABLE experiences RENAME COLUMN event_key TO unexpected_key')
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  } finally {db.close()}
  const rootBefore=digest(root), slotsBefore=digest(root+'.backup')
  assert.equal(call('--list').slots[0].valid,false)
  for (const mode of ['--dry-run','--confirm']) {
    assert.deepEqual(call('--slot','0',mode),{status:1,ok:false,reason:'incompatible-engine'})
  }
  assert.equal(digest(root),rootBefore)
  assert.equal(digest(root+'.backup'),slotsBefore)
})

test('环境密钥只用于核验审计，既不能覆盖本地来源也不能替两份独立的库证明同源',async t=>{
  const a=await fixture(t)
  a.engine.stop()
  const name='LIANXI_AUDIT_SECRET', external='fixture-audit-only-'.repeat(3)
  const prior=process.env[name]
  let b,c
  try {
    process.env[name]=external
    b=await fixture(t)
    b.engine.stop()
    c=await fixture(t)
    c.engine.stop()
  } finally {
    if (prior===undefined) delete process.env[name]
    else process.env[name]=prior
  }
  const attempt=(f,mode)=>run(f.home,['--data-root',f.root,'--slot','0',mode],undefined,{[name]:external})
  assert.equal(attempt(b,'--dry-run').status,0)
  for (const f of [a,c]) {
    renameSync(f.root+'.backup',join(f.home,'private-backup'))
    renameSync(b.root+'.backup',f.root+'.backup')
    const before=digest(f.root), backup=digest(f.root+'.backup')
    for (const mode of ['--dry-run','--confirm']) {
      assert.deepEqual(attempt(f,mode),{status:1,ok:false,reason:'different-root'})
    }
    assert.equal(digest(f.root),before)
    assert.equal(digest(f.root+'.backup'),backup)
    renameSync(f.root+'.backup',b.root+'.backup')
  }
  assert.equal(attempt(b,'--confirm').status,0)
})

test('不能把另一个数据根的有效备份覆盖到此处，也不替换空壳数据库',async t=>{
  const a=await fixture(t), b=await fixture(t)
  a.engine.stop()
  b.engine.stop()
  const before=digest(a.root)
  renameSync(a.root+'.backup',join(a.home,'kept'))
  renameSync(b.root+'.backup',a.root+'.backup')
  for (const flag of ['--dry-run','--confirm']) {
    assert.deepEqual(a.call('--slot','0',flag),{status:1,ok:false,reason:'different-root'})
  }
  assert.equal(digest(a.root),before)
  writeFileSync(join(a.root,'state.db'),'')
  assert.equal(a.call('--slot','0','--confirm').reason,'not-data-root')
})

test('拒绝通过路径、目录或硬链接引入其他数据', {skip:process.platform==='win32'},async t=>{
  const {root,slot,engine,home,call}=await fixture(t)
  engine.stop()
  const alias=join(home,'alias')
  symlinkSync(root,alias)
  assert.equal(run(home,['--data-root',alias,'--slot','0','--confirm']).status,1)
  for (const dir of [root,slot]) {
    const link=join(dir,'external')
    symlinkSync(home,link)
    assert.equal(call('--slot','0','--confirm').status,1)
    unlinkSync(link)
    linkSync(join(slot,'config.json'),link)
    assert.equal(call('--slot','0','--confirm').status,1)
    unlinkSync(link)
  }
  renameSync(slot,slot+'.hidden')
  symlinkSync(slot+'.hidden',slot)
  assert.equal(call('--slot','0','--confirm').status,1)
})

test('非空 WAL 只报告风险，不清理、不丢弃、不进切换阶段',async t=>{
  const {root,slot,engine,call}=await fixture(t)
  engine.stop()
  for (const dir of [root,slot]) {
    const db=new DatabaseSync(join(dir,'state.db'))
    try {
      db.exec("PRAGMA journal_mode=WAL; INSERT INTO meta VALUES ('fixture-pending','pending')")
      const wal=join(dir,'state.db-wal'), before=readFileSync(wal)
      assert.ok(before.length>0)
      for (const flag of ['--dry-run','--confirm']) {
        assert.deepEqual(call('--slot','0',flag),{status:1,ok:false,reason:'wal-risk'})
      }
      assert.ok(readFileSync(wal).equals(before))
    } finally {db.close()}
  }
})

test('复制时元数据变化、第二次改名失败和切换后验库失败均保全原目录',async t=>{
  const {root,home,engine}=await fixture(t)
  engine.stop()
  const before=digest(root)
  for (const change of [
    "fs.cpSync=(a,b,o)=>{copy(a,b,o);fs.writeFileSync(b+'/.backup-meta.json','{}')}",
    "fs.renameSync=(a,b)=>{if (++n===2) throw Error('fixture-switch-failure'); return move(a,b)}",
    "fs.renameSync=(a,b)=>{move(a,b);if (++n===2) fs.writeFileSync(b+'/state.db','broken')}",
  ]) {
    const hook=[
      "import fs from 'node:fs'", "import {syncBuiltinESMExports} from 'node:module'",
      'const move=fs.renameSync, copy=fs.cpSync', 'let n=0', change, 'syncBuiltinESMExports()',
    ].join('\n')
    const result=run(home,['--data-root',root,'--slot','0','--confirm'],hook)
    assert.equal(result.status,1)
    assert.equal(digest(root),before)
    assert.deepEqual(readdirSync(home).sort(),['data','data.backup'])
  }
})
