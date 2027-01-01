#!/usr/bin/env node
// Aggregate-only reader for a completed, synthetic soak-virtual.mjs run.
// node soak-observe.mjs ./engine ./soak-output > soak-summary.json
import assert from 'node:assert/strict'
import { readFileSync,readdirSync,statSync,existsSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const [engine,run] = process.argv.slice(2)
assert.ok(engine && run && process.argv.length===4,'Usage: node soak-observe.mjs ENGINE SOAK_OUTPUT')
const dataRoot=resolve(run,'data')
const {createWatchdog}=await import(pathToFileURL(resolve(engine,'src/core/watchdog.js')))
const reader=createWatchdog({dataRoot})
const file=readdirSync(join(dataRoot,'snapshots')).filter(f=>f.endsWith('.json')).sort().at(-1)
const {at,tunnel}=reader.read(file)
const detours=Object.values(tunnel.detours)
const graph={sampleTime:new Date(at).toISOString(),scars:tunnel.scars.length,detourPairs:detours.length,
  detourHits:detours.reduce((n,v)=>n+v,0),detourOnes:detours.filter(v=>v===1).length,detourTwos:detours.filter(v=>v===2).length}
const report=resolve(run,'soak-report.json')
if (!existsSync(report)) console.log(JSON.stringify({complete:false,graph}))
else {
  const {days,summary}=JSON.parse(readFileSync(report,'utf8'))
  assert.equal(days.length,summary.days)
  const daily=days.map(d=>({day:d.day,nodes:d.nodes,tunnels:d.tunnels,contacts:d.contacts,tickMs:d.tickMs,
    rssMiB:d.rssMB,dbAndWalMiB:d.dbMB,dataMiB:d.dataMB,snapshotsMiB:d.snapshotsMB}))
  // 旧报告只有末态。重启或再次载入会改变基数，不能把进程内累计值当作完整历史。
  const transitions=days.at(-1)?.graph
  if (transitions) {
    assert.equal(transitions.scars,graph.scars)
    assert.equal(transitions.ones,graph.detourOnes)
    assert.equal(transitions.twos,graph.detourTwos)
  }
  const peak=daily.reduce((m,d)=>Math.max(m,d.rssMiB),0)
  const {seed,inputHash,received,realSeconds,errors,emotion,sleeps,restore}=summary
  const db=join(dataRoot,'state.db')
  console.log(JSON.stringify({complete:true,seed,inputHash,received,realSeconds,errors:errors.count,emotion,sleeps,restore,
    graph,transitions,dbBytes:statSync(db).size,walBytes:existsSync(db+'-wal')?statSync(db+'-wal').size:0,
    peakDayEndRssMiB:peak,days:summary.days,first:daily[0],last:daily.at(-1)},null,2))
}
