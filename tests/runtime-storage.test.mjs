import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readdirSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {boot} from '../engine/src/index.js'

const config={modelEnabled:false,chatAutoConnect:false,embedMode:'off',speakEnabled:false,
  localDrawingEnabled:false,museEnabled:false,sleepEnabled:false,backupEnabled:false}

test('长测同窗连续来信各有独立收件回执，延迟回复只能归到仍有效的最后一轮',t=>{
  const root=mkdtempSync(join(tmpdir(),'lx-feed-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dataRoot=join(root,'data'),inbox=join(root,'inbox')
  mkdirSync(dataRoot)
  mkdirSync(inbox)
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify(config))
  writeFileSync(join(inbox,'sample.txt'),'第一条合成消息\n第二条合成消息')
  const hook=join(root,'timers.mjs')
  writeFileSync(hook,[
    "const interval=setInterval,timeout=setTimeout,replies=[]",
    "globalThis.setTimeout=(fn,ms,...args)=>{",
    "  if(ms===3000){ replies.push(fn);return {unref(){}} }",
    "  return timeout(fn,ms,...args)",
    "}",
    "globalThis.setInterval=(fn,ms,...args)=>{",
    "  if(fn.name==='pollInbox'){",
    "    setImmediate(async()=>{await fn();for(const reply of replies)await reply();process.kill(process.pid,'SIGTERM')})",
    "    return {unref(){}}",
    "  }",
    "  return interval(fn,ms,...args)",
    "}",
  ].join('\n'))
  const run=spawnSync(process.execPath,['--import',hook,resolve(import.meta.dirname,'../engine/scripts/soak-live.mjs')],{
    cwd:root,timeout:15000,encoding:'utf8',env:{HOME:root,LIANXI_DATA_ROOT:dataRoot,SOAK_ROOT:root,
      SOAK_NO_FEED:'1',SOAK_AUTO_SEC:'0',LANG:'C.UTF-8',NODE_NO_WARNINGS:'1'},
  })
  assert.ifError(run.error)
  assert.equal(run.status,0,run.stderr)
  const db=new DatabaseSync(join(dataRoot,'state.db'),{readOnly:true})
  try {
    assert.equal(db.prepare('SELECT count(DISTINCT event_key) AS n FROM experiences').get().n,2)
    assert.equal(db.prepare('SELECT count(*) AS n FROM observed_replies').get().n,1)
  } finally {db.close()}
  const metrics=readFileSync(join(dataRoot,'soak-metrics.jsonl'),'utf8')
  assert.doesNotMatch(metrics,/合成消息|soak-inbox/)
  const last=JSON.parse(metrics.trim().split('\n').at(-1))
  assert.equal(last.received,2)
  assert.equal(last.stopSaved,true)
})

for(const entry of ['engine/src/index.js','engine/scripts/soak-live.mjs']) {
  test(entry+' 停机快照失败要让调用者知道，保留上一份并释放写锁',t=>{
    const root=mkdtempSync(join(tmpdir(),'lx-storage-'))
    t.after(()=>rmSync(root,{recursive:true,force:true}))
    const dataRoot=join(root,'data')
    mkdirSync(dataRoot)
    writeFileSync(join(dataRoot,'config.json'),JSON.stringify(config))
    const first=boot({dataRoot})
    assert.equal(first.stop(),true)
    const snapshots=join(dataRoot,'snapshots')
    const [saved]=readdirSync(snapshots)
    const original=readFileSync(join(snapshots,saved))
    const hook=join(root,'stop-hook.mjs')
    writeFileSync(hook,[
      "import fs from 'node:fs'",
      "import {syncBuiltinESMExports} from 'node:module'",
      "const write=fs.writeFileSync",
      "fs.writeFileSync=function(file,...args){",
      "  if(process.env.BLOCK_WRITE==='yes' && String(file).endsWith('.json.tmp'))",
      "    throw Object.assign(new Error('synthetic storage failure'),{code:'ENOSPC'})",
      "  return write.call(this,file,...args)",
      "}",
      "syncBuiltinESMExports()",
      "process.on('newListener',event=>{",
      "  if(event==='SIGTERM') setImmediate(()=>process.kill(process.pid,'SIGTERM'))",
      "})",
    ].join('\n'))
    const run=block=>spawnSync(process.execPath,['--import',hook,resolve(import.meta.dirname,'..',entry)],{
      cwd:root,timeout:15000,encoding:'utf8',env:{HOME:root,LIANXI_DATA_ROOT:dataRoot,SOAK_ROOT:root,
        SOAK_NO_FEED:'1',SOAK_AUTO_SEC:'0',BLOCK_WRITE:block,LANG:'C.UTF-8',NODE_NO_WARNINGS:'1'},
    })
    const failed=run('yes')
    assert.ifError(failed.error)
    assert.equal(failed.status,1,failed.stderr)
    assert.match(failed.stderr,/停机快照/)
    assert.deepEqual(readdirSync(snapshots),[saved])
    assert.deepEqual(readFileSync(join(snapshots,saved)),original)
    const good=run('no')
    assert.ifError(good.error)
    assert.equal(good.status,0,good.stderr)
    assert.equal(readdirSync(snapshots).length,2)
    if(entry.endsWith('soak-live.mjs')) {
      const rows=readFileSync(join(dataRoot,'soak-metrics.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
      assert.deepEqual(rows.filter(row=>Object.hasOwn(row,'stopSaved')).map(row=>row.stopSaved),[false,true])
    }
    const reopened=boot({dataRoot})
    try {assert.equal(reopened.restored.ok,true)} finally {assert.equal(reopened.stop(),true)}
  })
}
