#!/usr/bin/env node
// Run only in a network namespace. Example from the repo root:
// nice -n 15 unshare --net -- node --expose-gc scripts/soak-recall.mjs ./engine ./fresh-sample
// Append --no-feel to separate retrieval from emotional association on arrival.
// A separate load test, not a replacement for soak-virtual.mjs or a live-model benchmark.
import assert from 'node:assert/strict'
import { mkdirSync, statSync, readdirSync, writeFileSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'

const [engine,out,mode] = process.argv.slice(2)
assert.ok(engine && out && process.argv.length<=5 && (mode===undefined || mode==='--no-feel') && global.gc,
  'Usage: node --expose-gc soak-recall.mjs ENGINE NEW_OUTPUT [--no-feel]')
const root=resolve(out), dataRoot=join(root,'data')
mkdirSync(root,{mode:0o700}) // Existing data must never be reused.
mkdirSync(dataRoot,{mode:0o700})
const config={timezone:'Asia/Shanghai',embedMode:'off',modelEnabled:false}
if(mode==='--no-feel')config.feelEnabled=false
writeFileSync(join(dataRoot,'config.json'), JSON.stringify(config))
let fetches=0
globalThis.fetch=async()=>{fetches++;throw Error('Offline test')}
const start=Date.parse('2026-12-10T00:00:00+08:00')
let time=start,seed=1
Date.now=()=>time
Math.random=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/2**32)
const {createBrain}=await import(pathToFileURL(resolve(engine,'src/core/brain.js')))
const init=()=>createBrain({dataRoot})
const sessions=['web:sample-a','web:sample-b','group:sample-c']
const markers=['青池','白榆','赤岩']
const nouns=['桥边的风铃','花圃里的一株桂花','小店的书签','木箱里的纸船','灯笼下的字条','展台上的杯子','窗台边的石头','檐下的布袋']
const colors=['蓝','浅绿','橙','紫','粉','金','银','深红','朱红','淡黄','墨绿']
const code=i=>'LX'+((i+1)*104729).toString(36).padStart(6,'0').toUpperCase()
const count=2048,controls=16,total=count+2*controls
const rows=Array.from({length:total},(_,i)=>{
  const lane=i<count?0:i<count+controls?1:2
  const id=lane===0?i:i%controls
  return {windowId:sessions[lane],source:'human',eventId:'synthetic-'+i,
    payload:markers[lane]+' '+code(id)+'，'+nouns[i%nouns.length]+'是'+colors[i%colors.length]+'色的。'}
})
const ms=value=>Number(value.toFixed(3))
function latency(values) {
  const data=[...values].sort((a,b)=>a-b)
  const percentile=q=>ms(data[Math.ceil(q*data.length)-1])
  return {samples:data.length,p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),max:percentile(1)}
}
function bytes(dir) {
  return readdirSync(dir,{withFileTypes:true}).reduce((n,item)=>{
    const path=join(dir,item.name)
    return n+(item.isDirectory()?bytes(path):statSync(path).size)
  },0)
}
function usage() {
  global.gc()
  const db=join(dataRoot,'state.db')
  return {db:statSync(db).size,wal:statSync(db+'-wal').size,tree:bytes(dataRoot),
    rss:process.memoryUsage().rss,heap:process.memoryUsage().heapUsed,maxRss:process.resourceUsage().maxRSS*1024}
}
function graph(brain) {
  const {nodes,tunnels,contacts,silent,shells}=brain.tunnel.summary({hot:0})
  const seen=Object.values(brain.tunnel.detours)
  return {nodes,tunnels,contacts,silent,shells,dbNodes:brain.memory.count(),scars:brain.tunnel.scars.length,
    detourPairs:seen.length,detourHits:seen.reduce((n,v)=>n+v,0),
    detourOnes:seen.filter(v=>v===1).length,detourTwos:seen.filter(v=>v===2).length}
}
function checkpoint(brain,mode) {
  const sql=brain.store.prepare('PRAGMA wal_checkpoint('+mode+')')
  const at=performance.now()
  const {busy,log,checkpointed}=sql.get()
  const elapsed=ms(performance.now()-at)
  assert.equal(busy,0)
  assert.equal(checkpointed,log)
  return {mode,ms:elapsed,log,checkpointed}
}
async function measure(brain) {
  const times=[]
  let correct=0,other=0,privateHits=0,unexpected=0,empty=0
  const query=(lane,id)=>brain.cognition.recall({windowId:sessions[lane],message:'还记得 '+code(id)+' 吗？'})
  const check=(items,lane,id)=>{
    for (const item of items) if (!item.content.includes(markers[lane]) || markers.some((tag,k)=>k!==lane && item.content.includes(tag))) unexpected++
    return items.some(item=>item.content.includes(code(id)))
  }
  for(let i=0;i<16;i++) await query(0,2016+i)
  for(let i=0;i<256;i++){
    const id=(157*i+3)%count
    const at=performance.now()
    const hits=await query(0,id)
    times.push(performance.now()-at)
    if(check(hits,0,id))correct++
    else if(hits.length)other++
  }
  // Three isolated sessions have different facts with the same identifier. A fourth one is empty.
  for(let id=0;id<controls;id++){
    for(let lane=0;lane<sessions.length;lane++) if(check(await query(lane,id),lane,id)) privateHits++
    const none=await brain.cognition.recall({windowId:'web:empty',message:'还记得 '+code(id)+' 吗？'})
    if(none.length===0) empty++
  }
  return {recallMs:latency(times),correct,other,sameKeyChecks:3*controls,privateHits,unexpected,emptyChecks:controls,empty}
}
function close(brain) {
  brain.studio.close()
  brain.store.close()
}
const checkpoints=[],trace=[],writes=[]
let brain=init()
assert.equal(brain.config.embedMode,'off')
assert.equal(brain.config.modelEnabled,false)
assert.equal(brain.config.feelEnabled,mode!=='--no-feel')
assert.equal(brain.store.prepare('PRAGMA journal_mode').get().journal_mode,'wal')
const then=performance.now()
for (const [i,row] of rows.entries()) {
  time=start+Math.floor(i*7*86400000/(total-1))
  const t=performance.now()
  const response=await brain.receive(row)
  writes.push(performance.now()-t)
  assert.ok(response.ok && response.memoryId)
  brain.endTurn(row.windowId)
  if((i+1)%128===0 || i===rows.length-1) {
    const state=graph(brain)
    const memory=usage()
    const wal=checkpoint(brain,'PASSIVE')
    checkpoints.push(wal)
    trace.push({writes:i+1,state,memory,wal})
    console.error(JSON.stringify({writes:i+1,nodes:state.nodes,seconds:ms((performance.now()-then)/1000)}))
  }
}
const inputMs=ms(performance.now()-then)
const before=graph(brain)
const transitions=brain.tunnel.graphMetrics?.()
assert.ok(before.nodes>=2000 && before.dbNodes>=2000)
const initial=await measure(brain)
brain.watchdog.snapshot()
const snapshotBytes=bytes(join(dataRoot,'snapshots'))
const beforeTruncate=usage()
const truncate=checkpoint(brain,'TRUNCATE')
const afterTruncate=usage()
close(brain)
brain=null
global.gc()
const begin=performance.now()
brain=init()
const restored=brain.watchdog.restore()
const restartMs=ms(performance.now()-begin)
assert.equal(restored.ok,true)
const after=graph(brain)
const repeat=await measure(brain)
const audit=brain.audit.verify()
const quickCheck=brain.store.prepare('PRAGMA quick_check').get().quick_check
const afterRestart=usage()
close(brain)
const report={
  format:1,runtime:process.version,workload:'receive + endTurn, 7 virtual days of timestamps, no heartbeat',
  embedding:'off',feelEnabled:mode!=='--no-feel',fetches,count,controls,total,inputMs,writeMs:latency(writes),before,initial,after,repeat,
  restore:{ok:restored.ok,skipped:restored.skipped,ms:restartMs,quickCheck,audit:audit.ok},
  bytes:{snapshotBytes,beforeTruncate,afterTruncate,afterRestart},
  transitions,passiveMs:latency(checkpoints.map(c=>c.ms)),truncate,trace,
}
writeFileSync(join(root,'metrics.json'),JSON.stringify(report,null,2)+'\n')
console.log(JSON.stringify({...report,trace:undefined},null,2))
assert.equal(fetches,0)
assert.equal(audit.ok,true)
assert.equal(quickCheck,'ok')
assert.deepEqual(after,before)
for(const result of [initial,repeat]){
  assert.equal(result.unexpected,0)
  assert.equal(result.empty,result.emptyChecks)
  assert.equal(result.privateHits,result.sameKeyChecks)
  assert.equal(result.correct,result.recallMs.samples)
}
