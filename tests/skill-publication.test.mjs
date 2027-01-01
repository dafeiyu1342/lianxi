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
    documents:()=>new Map(next?[[slug,next]]:[])})
  return {files,store}
}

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
