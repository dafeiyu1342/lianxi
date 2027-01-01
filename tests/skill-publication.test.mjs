import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {createHmac} from 'node:crypto'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createPublication} from '../engine/src/core/skill-publication.js'
import {setMeta} from '../engine/src/core/store.js'

const slug='lianxi-upgrade'
const first='---\nname: '+slug+'\ndescription: Method v1\n---\nA\n'
const second=first.replace('v1','v2').replace('\nA\n','\nB\n')
function fixture(dataRoot,next) {
  const root=join(dataRoot,'skills')
  const store=new DatabaseSync(join(dataRoot,'test.sqlite'))
  store.exec('CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
  const files=createPublication({dataRoot,root,store,
    sign:parts=>createHmac('sha256','only-in-fixture').update(JSON.stringify(parts)).digest('hex'),
    saveMeta:(key,value)=>setMeta(store,key,value),
    documents:()=>next instanceof Map ? next : new Map(next?[[slug,next]]:[])})
  return {files,store}
}

test('暂停的技能被同名文件占用时，仍能撤回其他技能和清理失效来源',t=>{
  const dir=mkdtempSync(join(tmpdir(),'lx-resume-'))
  const desired=new Map()
  const {files,store}=fixture(dir,desired)
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true})})
  const path=id=>join(dir,'skills',id,'SKILL.md')
  const manual='lianxi-manual', observed='lianxi-observed'
  for (const id of [slug,manual,observed]) {
    desired.set(id,first.replace(slug,id))
    files.sync(id).commit()
  }
  desired.delete(slug)
  files.sync().commit()
  const other=join(dir,'skills',slug+'.md')
  writeFileSync(other,'手工维护')
  assert.equal(files.status().conflicts,0)
  desired.set(slug,first)
  desired.delete(observed)
  files.sync().commit()
  assert.equal(existsSync(path(observed)),false)
  assert.deepEqual(files.status(),{target:'user-dsh',count:1,conflicts:1})
  desired.delete(manual)
  store.exec("CREATE TRIGGER break_manifest BEFORE UPDATE ON meta BEGIN SELECT RAISE(ABORT,'storage fixture'); END")
  assert.throws(()=>files.sync(manual),/skill-storage/)
  assert.equal(readFileSync(path(manual),'utf8'),first.replace(slug,manual))
  assert.equal(readFileSync(other,'utf8'),'手工维护')
  assert.equal(existsSync(join(dir,'.skill-publication.pending')),false)
  store.exec('DROP TRIGGER break_manifest')
  files.sync(manual).commit()
  assert.equal(existsSync(path(manual)),false)
  assert.throws(()=>files.sync(slug),/skill-conflict/)
  assert.equal(readFileSync(other,'utf8'),'手工维护')
  assert.equal(existsSync(path(slug)),false)
  rmSync(other)
  files.sync().commit()
  assert.equal(readFileSync(path(slug),'utf8'),first)
  assert.deepEqual(files.status(),{target:'user-dsh',count:1,conflicts:0})
})

// 子进程直接退出，不执行 finally。检查跨越 SQLite 最终提交的两个不同断点。
function interrupt(dir,next,commit) {
  const url=new URL('../engine/src/core/skill-publication.js',import.meta.url)
  const storeUrl=new URL('../engine/src/core/store.js',import.meta.url)
  const child=spawnSync(process.execPath,['--input-type=module','-e',[
    "import {DatabaseSync} from 'node:sqlite'",
    "import {join} from 'node:path'",
    "import {createHmac} from 'node:crypto'",
    'import {createPublication} from '+JSON.stringify(url.href),
    'import {setMeta} from '+JSON.stringify(storeUrl.href),
    'const slug='+JSON.stringify(slug),fixture.toString(),
    'const {files,store}=fixture('+JSON.stringify(dir)+','+JSON.stringify(next)+')',
    "store.exec('BEGIN IMMEDIATE')",
    'files.sync(slug)',
    commit?"store.exec('COMMIT')":'',
    'process.exit(46)',
  ].join('\n')],{encoding:'utf8'})
  assert.equal(child.status,46,child.stderr)
}

for (const [name,old,next] of [['新装',null,first],['升级',first,second],['撤回',second,null]]) {
  for (const commit of [false,true]) test(name+'在数据库'+(commit?'提交后':'提交前')+'退出，重启按正式结果核对技能文件',t=>{
    const dir=mkdtempSync(join(tmpdir(),'lx-publish-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    const file=join(dir,'skills',slug,'SKILL.md')
    if (old) {
      const {files,store}=fixture(dir,old)
      files.sync(slug).commit()
      store.close()
    }
    interrupt(dir,next,commit)
    const actual=commit?next:old
    const {files,store}=fixture(dir,actual)
    t.after(()=>store.close())
    files.recover()
    assert.equal(existsSync(file)?readFileSync(file,'utf8'):null,actual)
    assert.equal(files.status().conflicts,0)
    assert.equal(files.status().count,actual?1:0)
    assert.equal(files.recover(),undefined)
  })
}

test('中断期间用户改动的技能不自动删除或还原',t=>{
  const dir=mkdtempSync(join(tmpdir(),'lx-edit-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  interrupt(dir,first,false)
  const file=join(dir,'skills',slug,'SKILL.md')
  writeFileSync(file,'我自己改了这份方法')
  const {files,store}=fixture(dir,null)
  t.after(()=>store.close())
  assert.throws(()=>files.recover(),/skill-conflict/)
  assert.equal(readFileSync(file,'utf8'),'我自己改了这份方法')
  assert.equal(files.status().conflicts,1)
})
