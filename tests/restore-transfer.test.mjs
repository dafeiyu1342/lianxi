import test from 'node:test'
import assert from 'node:assert/strict'
import {cpSync,existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,statSync,symlinkSync,truncateSync,writeFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {createBrain} from '../panel/engine/src/core/brain.js'
import {encodeTransfer,MAX_TRANSFER_BYTES} from '../panel/src/portable-format.js'

const panel=resolve(import.meta.dirname,'../panel')
const entry=join('src','restore-transfer.mjs')
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const at=1700000000000
const profile={type:'profile',kind:'user',field:'爱好',value:'小径散步',project:null,pinned:true}
const note={type:'note',at,book:'随想',title:'小径花开',text:'落花的颜色。\n半湖月光。',favorite:true,pinned:true}
const painting={type:'painting',png,favorite:true,at:at-1}
const records=[profile,note,painting,{...profile,kind:'self',field:'语气',value:'温和',pinned:false},
  {...profile,kind:'project',field:'里程碑',value:'绘制草稿',project:'桂花渡'},
  {...painting,at:at+1,favorite:false},{...note,favorite:false,pinned:false,at:at-10}]
const session={principal:{kind:'owner'}}
const hidden=/桂花渡|小径|落花|散步|半湖|iVBOR|DO_NOT_PRINT|credentials|\.db\b/u

function setup(t,data=records) {
  const dir=mkdtempSync(join(tmpdir(),'portable-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const input=join(dir,'DO_NOT_PRINT.json'),output=join(dir,'result'),existing=join(dir,'used')
  mkdirSync(existing)
  writeFileSync(join(existing,'sentinel'),'intact')
  writeFileSync(input,encodeTransfer(data))
  function invoke(args,{base=panel,hook}={}) {
    const r=spawnSync(process.execPath,[...(hook?['--import',hook]:[]),join(base,entry),...args],
      {cwd:dir,timeout:30000,encoding:'utf8',env:{NODE_NO_WARNINGS:'1',HOME:dir,LIANXI_DATA_ROOT:existing,
        LIANXI_AUDIT_SECRET:'a'.repeat(64),LIANXI_ENCRYPTION_KEY:'b'.repeat(64)}})
    assert.ifError(r.error)
    assert.equal(r.signal,null)
    assert.doesNotMatch(r.stdout+r.stderr,hidden)
    assert.ok(!(r.stdout+r.stderr).includes(dir))
    assert.deepEqual(readdirSync(existing),['sentinel'])
    assert.equal(readFileSync(join(existing,'sentinel'),'utf8'),'intact')
    return r
  }
  const restore=(to=output,src=input,options)=>invoke(['restore',src,to,'--confirm'],options)
  return {dir,input,output,existing,invoke,restore}
}

test('离线检查只给数量，缺确认、额外参数和损坏文件均不写入',t=>{
  const {dir,input,output,invoke}=setup(t)
  const before=readdirSync(dir)
  const inspected=invoke(['inspect',input])
  assert.equal(inspected.status,0,inspected.stderr)
  assert.deepEqual(JSON.parse(inspected.stdout),{profiles:3,notes:2,paintings:2})
  for(const args of [[],['restore',input,output],['inspect',input,'--confirm'],['restore',input,output,'--confirm','--confirm']]){
    assert.notEqual(invoke(args).status,0)
  }
  writeFileSync(input,'{"sensitive":"DO_NOT_PRINT"}')
  assert.notEqual(invoke(['inspect',input]).status,0)
  assert.notEqual(invoke(['restore',input,output,'--confirm']).status,0)
  truncateSync(input,MAX_TRANSFER_BYTES+1)
  assert.notEqual(invoke(['inspect',input]).status,0)
  assert.deepEqual(readdirSync(dir),before)
})

test('全新目录重开后保留每个值，重建本机密钥与签名，不带私聊、引用许可或作者身份',t=>{
  const {dir,input,output,restore}=setup(t)
  const original=readFileSync(input)
  const result=restore()
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(result.stdout),{profiles:3,notes:2,paintings:2})
  const b=createBrain({dataRoot:output,chatFetch:()=>assert.fail('offline')})
  let signing,art
  try {
    assert.equal(b.config.engineEnabled,false)
    assert.equal(b.config.embedMode,'off')
    for(const key of ['speakEnabled','modelEnabled','imageEnabled','auxJudgeEnabled','auxSleepEnabled','selfEvolutionEnabled','stateInjectEnabled']) {
      assert.equal(b.config[key],false,key)
    }
    assert.deepEqual(b.config.privateSessionGroups,[])
    assert.equal(b.experience.snapshot().revision,0)
    assert.equal(b.memory.count(),0)
    for(const r of records.filter(x=>x.type==='profile')){
      const {items}=b.profiles.view('local',r.kind,session)
      assert.equal(items.length,1)
      const [item]=items
      assert.deepEqual([item.field,item.project,item.value,item.pinned],[r.field,r.project,r.value,r.pinned])
      assert.deepEqual([item.origin,item.state,item.hasSource,item.cite,item.canCite],['owner','active',false,false,false])
    }
    const notes=records.filter(x=>x.type==='note'),pics=records.filter(x=>x.type==='painting')
    assert.equal(b.notebook.count(),2)
    for(let i=0;i<2;i++){
      const item=b.notebook.read('n'+(i+1))
      const {book,title,text,at,pinned,favorite}=item
      assert.deepEqual({type:'note',book,title,text,at,pinned,favorite},notes[i])
      assert.deepEqual([item.source,item.kind],['legacy','note'])
      const image=b.paintings.get('p'+(i+1))
      assert.equal(image.imported,true)
      assert.equal(image.persisted,true)
      assert.ok(!image.artist && !image.requestId && !image.url)
      assert.deepEqual([image.at,image.favorite],[pics[i].at,pics[i].favorite])
      assert.equal(b.paintings.read(image.id).bytes.toString('base64'),png)
    }
    assert.deepEqual(b.paintings.counts(),{total:2,created:0,legacy:0,imported:2})
    assert.ok(b.audit.verify().ok)
    signing=b.store.prepare("SELECT value FROM meta WHERE key='audit_secret'").get().value
    art=b.store.prepare('SELECT secret FROM art_signing_key').get().secret
    assert.notEqual(signing,'a'.repeat(64))
    assert.equal(b.store.prepare("SELECT count(*) n FROM meta WHERE key LIKE 'secret:%'").get().n,0)
  } finally { b.studio.close();b.store.close() }
  const key=readFileSync(join(output,'.credentials.key'),'utf8').trim()
  assert.notEqual(key,'b'.repeat(64))
  if(process.getuid)assert.equal(statSync(output).mode&0o077,0)
  const second=join(dir,'again')
  assert.equal(restore(second).status,0)
  assert.notEqual(readFileSync(join(second,'.credentials.key'),'utf8').trim(),key)
  const again=createBrain({dataRoot:second})
  try{
    assert.notEqual(again.store.prepare("SELECT value FROM meta WHERE key='audit_secret'").get().value,signing)
    assert.notDeepEqual(again.store.prepare('SELECT secret FROM art_signing_key').get().secret,art)
  }finally{again.studio.close();again.store.close()}
  assert.deepEqual(readFileSync(input),original)
  const saved=readFileSync(join(output,'state.db'))
  assert.notEqual(restore().status,0)
  assert.deepEqual(readFileSync(join(output,'state.db')),saved)
})

test('目标存在时连空目录也不替换，不跟随符号链接或多重硬链接',t=>{
  const {dir,input,output,existing,restore}=setup(t)
  const empty=join(dir,'empty')
  mkdirSync(empty)
  const initial=statSync(empty)
  for(const to of [empty,existing,input,join(dir,'missing','child'),dir+'/child/../result']){
    assert.notEqual(restore(to).status,0)
  }
  assert.notEqual(restore(output,empty).status,0)
  assert.equal(statSync(empty).ino,initial.ino)
  assert.deepEqual(readdirSync(empty),[])
  if(process.platform!=='win32'){
    const destLink=join(dir,'destination-link'),srcLink=join(dir,'source-link'),alias=join(dir,'dir-link')
    symlinkSync(output,destLink)
    symlinkSync(input,srcLink)
    symlinkSync(dir,alias)
    assert.notEqual(restore(destLink).status,0)
    assert.notEqual(restore(output,srcLink).status,0)
    assert.notEqual(restore(join(alias,'result')).status,0)
    assert.notEqual(restore(output,join(alias,'DO_NOT_PRINT.json')).status,0)
    linkSync(input,join(dir,'hard'))
    assert.notEqual(restore().status,0)
  }
  assert.equal(existsSync(output),false)
})

test('同一字段的冲突不覆盖，已暂存的笔记与图片一起回滚',t=>{
  const {dir,output,restore}=setup(t,[note,painting,profile,{...profile,value:'看风景'}])
  const before=readdirSync(dir)
  const result=restore()
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/conflict/)
  assert.deepEqual(readdirSync(dir),before)
  assert.equal(existsSync(output),false)
})

test('重开复核会发现落盘后变化，失败只清理自己的暂存目录',t=>{
  const {dir,output,restore}=setup(t,[note])
  const hook=join(dir,'fault.mjs')
  writeFileSync(hook,[
    "import {DatabaseSync} from 'node:sqlite'",
    "const close=DatabaseSync.prototype.close",
    "DatabaseSync.prototype.close=function(){",
    "  if (this.prepare(\"SELECT 1 FROM sqlite_schema WHERE name='notebook_entries'\").get())",
    "    this.exec(\"UPDATE notebook_entries SET text='changed'\")",
    "  return close.call(this)",
    "}",
  ].join('\n'))
  const before=readdirSync(dir)
  const result=restore(output,undefined,{hook})
  assert.notEqual(result.status,0)
  assert.match(result.stderr,/verify/)
  assert.deepEqual(readdirSync(dir),before)
})

for (const race of ['occupied','failed']) test('同盘发布遇到冲突或改名失败，只清理自己创建的目录 '+race,t=>{
  const {dir,output,restore}=setup(t,[note])
  const hook=join(dir,'publish.mjs')
  writeFileSync(hook,`
    import fs from 'node:fs'
    import {syncBuiltinESMExports} from 'node:module'
    const target=process.argv[4],rename=fs.renameSync,mkdir=fs.mkdirSync
    fs.mkdirSync=(dir,options)=>{
      if (dir===target && '${race}'==='occupied') {
        mkdir(target,{mode:0o700})
        fs.writeFileSync('winner',String(fs.statSync(target).ino))
      }
      return mkdir(dir,options)
    }
    fs.renameSync=(from,to)=>{
      if (to===target && '${race}'==='failed') throw Error('DO_NOT_PRINT')
      return rename(from,to)
    }
    syncBuiltinESMExports()
  `)
  const result=restore(output,undefined,{hook})
  if(race==='occupied' && process.platform==='win32')return
  assert.notEqual(result.status,0)
  assert.ok(!readdirSync(dir).some(name=>name.startsWith('.lianxi-transfer-')))
  if(race==='occupied'){
    assert.equal(String(statSync(output).ino),readFileSync(join(dir,'winner'),'utf8'))
    assert.deepEqual(readdirSync(output),[])
  }else assert.equal(existsSync(output),false)
})

function installedCopy(dir) {
  const base=join(dir,'package')
  const manifest=JSON.parse(readFileSync(join(panel,'package.json'),'utf8'))
  assert.ok(manifest.files.includes('src') && manifest.files.includes('engine'))
  for(const name of ['package.json','src','engine/package.json','engine/src']){
    cpSync(join(panel,name),join(base,name),{recursive:true})
  }
  return base
}

test('通过插件目录链接执行必须真正检查和落盘，资料来源和目标仍拒绝链接',t=>{
  const {dir,input,output,invoke,restore}=setup(t,[note])
  const base=join(dir,'plugin-link')
  symlinkSync(installedCopy(dir),base,process.platform==='win32'?'junction':'dir')
  const viewed=invoke(['inspect',input],{base})
  assert.equal(viewed.status,0)
  assert.deepEqual(JSON.parse(viewed.stdout),{profiles:0,notes:1,paintings:0})
  assert.notEqual(restore(join(base,'linked-data'),input,{base}).status,0)
  const restored=restore(output,input,{base})
  assert.equal(restored.status,0)
  assert.equal(restored.stdout,viewed.stdout)
  assert.ok(existsSync(join(output,'state.db')))
})

test('插件随包相对路径可以单独运行，不依赖仓库顶层引擎或脚本',t=>{
  const {dir,input,output,invoke,restore}=setup(t,[painting])
  const base=installedCopy(dir)
  assert.equal(invoke(['inspect',input],{base}).status,0)
  assert.equal(restore(output,input,{base}).status,0)
  assert.ok(existsSync(join(output,'state.db')))
})
