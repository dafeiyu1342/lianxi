#!/usr/bin/env node
// Optional fresh-process verification of a synthetic soak-recall.mjs output.
// node soak-restart.mjs ./engine ./sample ./new-restart-dir
import assert from 'node:assert/strict'
import { cpSync,mkdirSync,readFileSync } from 'node:fs'
import { resolve,join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'

const [engine,sample,out]=process.argv.slice(2)
assert.ok(engine && sample && out && process.argv.length===5,'Usage: node soak-restart.mjs ENGINE SOAK_SAMPLE NEW_OUTPUT')
const expected=JSON.parse(readFileSync(resolve(sample,'metrics.json'),'utf8'))
assert.equal(expected.format,1)
assert.equal(expected.embedding,'off')
assert.equal(expected.controls,16)
assert.equal(expected.total,expected.count+2*expected.controls)
const parent=resolve(out)
mkdirSync(parent,{mode:0o700})
const dataRoot=join(parent,'data')
cpSync(resolve(sample,'data'),dataRoot,{recursive:true})
Date.now=()=>Date.parse('2026-12-17T00:01:00+08:00')
globalThis.fetch=async()=>{throw Error('Offline test')}
const {createBrain}=await import(pathToFileURL(resolve(engine,'src/core/brain.js')))
const start=performance.now()
const brain=createBrain({dataRoot})
try {
  const restore=brain.watchdog.restore()
  const restartMs=Number((performance.now()-start).toFixed(3))
  assert.ok(restore.ok)
  const state=brain.tunnel.summary({hot:0})
  for(const k of ['nodes','tunnels','contacts','silent','shells'])assert.equal(state[k],expected.before[k],k)
  assert.equal(brain.memory.count(),expected.before.dbNodes)
  assert.equal(brain.tunnel.scars.length,expected.before.scars)
  assert.equal(Object.keys(brain.tunnel.detours).length,expected.before.detourPairs)
  assert.ok(brain.audit.verify().ok)
  const sessions=['web:sample-a','web:sample-b','group:sample-c','web:empty']
  const labels=['青池','白榆','赤岩']
  let own=0,empty=0
  for(let i=0;i<expected.controls;i++){
    const code='LX'+((i+1)*104729).toString(36).padStart(6,'0').toUpperCase()
    for(const [lane,windowId] of sessions.entries()){
      const hits=await brain.cognition.recall({windowId,message:'还记得 '+code+' 吗？'})
      if(lane===3){
        assert.equal(hits.length,0)
        empty++
      } else {
        assert.ok(hits.some(h=>h.content.includes(code)))
        assert.ok(hits.every(h=>h.content.startsWith(labels[lane])))
        own++
      }
    }
  }
  console.log(JSON.stringify({nodes:state.nodes,dbNodes:brain.memory.count(),audit:true,
    restartMs,skipped:restore.skipped,sameKeyScoped:own,empty,misrouted:0}))
} finally {
  brain.studio.close()
  brain.store.close()
}
