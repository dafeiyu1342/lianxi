import test from 'node:test'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createSkillInstaller } from '../engine/src/core/skill-install.js'

const slug='lianxi-example-01'
const text=n=>'---\nname: '+slug+'\ndescription: 临时测试\n---\n\n第 '+n+' 版\n'
const first=text(1), second=text(2)
const conflict={message:'skill-conflict'}

function fixture(t) {
  const base=mkdtempSync(join(tmpdir(),'lx-install-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  const root=join(base,'synthetic','skills'), dir=join(root,slug)
  const file=join(dir,'SKILL.md'), marker=join(dir,'.lianxi-owner')
  const {apply,inspect}=createSkillInstaller(root)
  return {base,root,dir,file,marker,apply,inspect}
}

test('读取不建目录。独占安装、跨实例核验、更新、撤回均可因数据库失败撤销',t=>{
  const {root,dir,file,apply,inspect}=fixture(t)
  assert.equal(inspect(slug,first),'missing')
  assert.throws(()=>apply(slug,first,null),conflict)
  assert.equal(existsSync(root),false)
  const undoCreate=apply(slug,null,first)
  assert.equal(createSkillInstaller(root).inspect(slug,first),'ready')
  assert.equal(inspect(slug,second),'changed')
  assert.equal(readFileSync(file,'utf8'),first)
  assert.deepEqual(readdirSync(dir).sort(),['.lianxi-owner','SKILL.md'])
  if (process.platform!=='win32') {
    assert.equal(statSync(dir).mode & 0o777,0o700)
    assert.equal(statSync(file).mode & 0o777,0o600)
  }
  assert.throws(()=>apply(slug,null,first),conflict)
  undoCreate()
  assert.deepEqual(readdirSync(root),[])
  apply(slug,null,first)
  const undoUpdate=createSkillInstaller(root).apply(slug,first,second)
  assert.equal(inspect(slug,second),'ready')
  assert.throws(()=>apply(slug,first,null),conflict)
  undoUpdate()
  assert.equal(inspect(slug,first),'ready')
  const undoRemoval=apply(slug,first,null)
  assert.deepEqual(readdirSync(root),[])
  undoRemoval()
  assert.equal(inspect(slug,first),'ready')
  apply(slug,first,null)
  assert.deepEqual(readdirSync(root),[])
})

test('非法路径和未核准文档在创建任何目录前被拒绝',t=>{
  const {root,apply,inspect}=fixture(t)
  for (const path of ['',undefined,'relative','.',join(root,'child')+'/..']) {
    assert.throws(()=>createSkillInstaller(path),conflict)
  }
  for (const id of ['other','lianxi-','lianxi--bad','lianxi-a..','lianxi-/path','lianxi-..\\path','lianxi-大写',
    'lianxi-foo\n','lianxi-'+'a'.repeat(58),{},null]) {
    assert.equal(inspect(id,first),'changed')
    assert.throws(()=>apply(id,null,first),conflict)
  }
  for (const value of [null,undefined,1,{},'','\0','\ud800','字'.repeat(22000)]) {
    assert.throws(()=>apply(slug,null,value),conflict)
  }
  assert.equal(existsSync(root),false)
})

for (const kind of ['empty','flat','foreign','copied','extra','file','owner','same-bytes']) {
  test('保留外部内容和文件身份 '+kind,t=>{
    const {root,dir,file,marker,apply,inspect}=fixture(t)
    if (kind==='empty' || kind==='foreign') {
      mkdirSync(dir,{recursive:true,mode:0o700})
      if (kind==='foreign') writeFileSync(file,first,{mode:0o600})
    } else if (kind==='flat') {
      mkdirSync(root,{recursive:true,mode:0o700})
      writeFileSync(dir+'.md',first)
    } else {
      apply(slug,null,first)
      if (kind==='copied') {
        const saved=dir+'-saved'
        renameSync(dir,saved)
        mkdirSync(dir,{mode:0o700})
        for (const entry of readdirSync(saved)) copyFileSync(join(saved,entry),join(dir,entry))
      }
      if (kind==='extra') writeFileSync(join(dir,'notes'),'人工备注')
      if (kind==='file') writeFileSync(file,'人工版本')
      if (kind==='owner') writeFileSync(marker,'人工版本')
      if (kind==='same-bytes') { renameSync(file,dir+'.saved'); writeFileSync(file,first,{mode:0o600}) }
    }
    const before=()=>readdirSync(root,{recursive:true,withFileTypes:true}).map(e=>[
      e.name,...(e.isFile()?[readFileSync(join(e.parentPath,e.name),'utf8')]:[])])
    const original=before()
    assert.equal(inspect(slug,first),'changed')
    for (const [from,to] of [[null,first],[first,second],[first,null]]) assert.throws(()=>apply(slug,from,to),conflict)
    assert.deepEqual(before(),original)
  })
}

for (const kind of ['ancestor','root','dir','file','marker','hard-file','hard-marker','writable-root']) {
  test('拒绝接管链接或不安全目录 '+kind,{skip:process.platform==='win32'},t=>{
    const {base,root,dir,file,marker,apply,inspect}=fixture(t)
    const outside=join(base,'outside')
    if (kind==='ancestor' || kind==='root') {
      mkdirSync(outside)
      if (kind==='root') mkdirSync(join(base,'synthetic'))
      symlinkSync(outside,kind==='root'?root:join(base,'synthetic'),'dir')
    } else {
      apply(slug,null,first)
      if (kind==='writable-root') chmodSync(root,0o777)
      else if (kind.startsWith('hard-')) linkSync(kind==='hard-file'?file:marker,outside)
      else {
        const path={dir,file,marker}[kind]
        renameSync(path,outside)
        symlinkSync(outside,path,kind==='dir'?'dir':'file')
      }
    }
    assert.equal(inspect(slug,first),'changed')
    assert.throws(()=>apply(slug,null,first),conflict)
    assert.throws(()=>apply(slug,first,second),conflict)
    assert.throws(()=>apply(slug,first,null),conflict)
    if (kind==='ancestor' || kind==='root') assert.deepEqual(readdirSync(outside),[])
    else assert.equal(readFileSync(file,'utf8'),first)
  })
}

test('回滚前复查，用户编辑、同名新目录和过期回滚均不能覆盖',t=>{
  const {file,dir,apply,inspect}=fixture(t)
  const undo=apply(slug,null,first)
  apply(slug,first,second)
  assert.throws(undo,conflict)
  assert.equal(inspect(slug,second),'ready')
  const restore=apply(slug,second,null)
  mkdirSync(dir)
  assert.throws(restore,conflict)
  assert.deepEqual(readdirSync(dir),[])
  rmSync(dir,{recursive:true})
  const unpublish=apply(slug,null,first)
  writeFileSync(file,'外部编辑')
  assert.throws(unpublish,conflict)
  assert.equal(readFileSync(file,'utf8'),'外部编辑')
})

test('并发安装至多一个成功，不覆盖另一份技能或残留临时文件',async t=>{
  const {root,inspect}=fixture(t)
  const module=new URL('../engine/src/core/skill-install.js',import.meta.url).href
  const run=value=>new Promise((resolve,reject)=>{
    const code="import {createSkillInstaller} from "+JSON.stringify(module)+"; "+
      "try { createSkillInstaller(process.argv[1]).apply(process.argv[2],null,process.argv[3]) } "+
      "catch(e) { if(e.message!=='skill-conflict') throw e; process.exitCode=2 }"
    const child=spawn(process.execPath,['--input-type=module','-e',code,root,slug,value],{stdio:'inherit'})
    child.once('error',reject)
    child.once('exit',resolve)
  })
  const results=await Promise.all([run(first),run(second)])
  assert.deepEqual(results.toSorted(),[0,2])
  assert.equal(inspect(slug,results[0]===0?first:second),'ready')
  assert.deepEqual(readdirSync(root),[slug])
})

// 只替换当前测试子进程的 fs 绑定，一次调用后立即恢复。
function failOnce(t,name,when,operation) {
  const original=fs[name]
  let injected=false
  const stub=t.mock.method(fs,name,(...args)=>{
    if (!injected && when(...args)) {
      injected=true
      throw Object.assign(Error('synthetic disk failure'),{code:'EIO'})
    }
    return original(...args)
  })
  syncBuiltinESMExports()
  try {
    assert.throws(operation,{message:'skill-storage'})
    assert.equal(injected,true)
  } finally {
    stub.mock.restore()
    syncBuiltinESMExports()
  }
}

for (const step of [1,2,3,4,5,6,7,8]) {
  test('更新时同步落盘失败可回退，原件可再次更新 '+step,{skip:process.platform==='win32'},t=>{
    const {root,apply,inspect}=fixture(t)
    apply(slug,null,first)
    let count=0
    failOnce(t,'fsyncSync',()=>++count===step,()=>apply(slug,first,second))
    assert.equal(inspect(slug,first),'ready')
    assert.deepEqual(readdirSync(root),[slug])
    apply(slug,first,second)
    assert.equal(inspect(slug,second),'ready')
  })
}

for (const [name,suffix] of [['linkSync','new'],['unlinkSync','new'],['unlinkSync','SKILL.md'],
  ['unlinkSync','.lianxi-owner'],['rmdirSync','old'],['rmdirSync','.pending']]) {
  test('发布或清理中断保留旧版 '+name+' '+suffix,t=>{
    const {apply,inspect,root}=fixture(t)
    apply(slug,null,first)
    failOnce(t,name,path=>path.endsWith(suffix),()=>apply(slug,first,second))
    assert.equal(inspect(slug,first),'ready')
    assert.deepEqual(readdirSync(root),[slug])
  })
}

test('中断遗留的互斥目录不接管，不能删除其中的旧版本',t=>{
  const {root,apply,inspect}=fixture(t)
  const pending=join(root,'.'+slug+'.pending')
  mkdirSync(pending,{recursive:true,mode:0o700})
  writeFileSync(join(pending,'old'),first)
  assert.equal(inspect(slug,first),'changed')
  assert.throws(()=>apply(slug,null,second),conflict)
  assert.equal(readFileSync(join(pending,'old'),'utf8'),first)
})

test('旧版本被移入暂存目录的同时有人编辑，原位保留外部修改',t=>{
  const {dir,file,apply,inspect,root}=fixture(t)
  apply(slug,null,first)
  const rename=fs.renameSync
  const stub=t.mock.method(fs,'renameSync',(from,to)=>{
    rename(from,to)
    if (from===dir) writeFileSync(join(to,'SKILL.md'),'外部并发修改')
  })
  syncBuiltinESMExports()
  try { assert.throws(()=>apply(slug,first,second),conflict) }
  finally { stub.mock.restore(); syncBuiltinESMExports() }
  assert.equal(readFileSync(file,'utf8'),'外部并发修改')
  assert.equal(inspect(slug,first),'changed')
  assert.deepEqual(readdirSync(root),[slug])
})

test('进程在更新中途退出，重启可发现未决状态，保留已同步的旧文件且不强行接管',async t=>{
  const {root,file,apply}=fixture(t)
  apply(slug,null,first)
  const module=new URL('../engine/src/core/skill-install.js',import.meta.url).href
  const code="import fs from 'node:fs'; import {syncBuiltinESMExports} from 'node:module'; "+
    "import {createSkillInstaller} from "+JSON.stringify(module)+"; "+
    "fs.linkSync=()=>process.exit(37); syncBuiltinESMExports(); "+
    "createSkillInstaller(process.argv[1]).apply(...process.argv.slice(2))"
  const exit=await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',code,root,slug,first,second],{stdio:'inherit'})
    child.once('error',reject)
    child.once('exit',resolve)
  })
  assert.equal(exit,37)
  const installer=createSkillInstaller(root)
  assert.equal(installer.inspect(slug,first),'changed')
  assert.throws(()=>installer.apply(slug,null,second),conflict)
  assert.equal(existsSync(file),false)
  assert.equal(readFileSync(join(root,'.'+slug+'.pending','old','SKILL.md'),'utf8'),first)
})

test('撤回后用户替换了整个技能根目录，旧撤销回调不得向新目录写入',t=>{
  const {root,apply}=fixture(t)
  apply(slug,null,first)
  const restore=apply(slug,first,null)
  renameSync(root,root+'-previous')
  mkdirSync(root,{mode:0o700})
  assert.throws(restore,conflict)
  assert.deepEqual(readdirSync(root),[])
})
