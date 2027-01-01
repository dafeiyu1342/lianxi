import test from 'node:test'
import assert from 'node:assert/strict'
import {createTunnel} from '../engine/src/memory/tunnel.js'

function graph(n) {
  const t=createTunnel({now:()=>0})
  const nodes=Array.from({length:n+1},(_,i)=>({id:'n'+i,text:'样本'+i,at:0,keep:1}))
  const tunnels=nodes.slice(1).map(({id})=>({a:'n0',b:id,length:2,width:1,best:2,peak:6,
    settled:true,dormant:true,uses:5,lastUsed:0}))
  assert.ok(t.loadState({nodes,tunnels}))
  return t
}

test('沉睡满 90 天留疤，复用只消耗一次，快照不含观测计数',()=>{
  const t=graph(1)
  t.fade(1,{at:90*86400e3-1})
  assert.equal(t.graphMetrics().scarCreated,0)
  t.fade(1,{at:90*86400e3})
  assert.equal(t.graphMetrics().scarCreated,1)
  assert.equal(t.graphMetrics().scars,1)
  assert.ok(t._grow('n1','n0',5,1,'learn')?.uses>0)
  assert.equal(t._grow('n1','n0',5,1,'learn'),null)
  assert.equal(t.graphMetrics().scars,0)
  assert.equal(t.graphMetrics().scarReused,1)
  assert.ok(!JSON.stringify(t.state()).includes('scarReused'))
})

test('疤容量淘汰、端点移除和旧路恢复分开计数',()=>{
  const t=graph(301)
  t.fade(1,{at:90*86400e3})
  const g=t.graphMetrics()
  assert.equal(g.scarCreated,301)
  assert.equal(g.scarEvicted,1)
  assert.equal(g.scars,300)
  assert.equal(t.scars[0].b,'n2')
  t.detachMemories(new Set(['n2']))
  assert.equal(t.graphMetrics().scarRemoved,1)
  assert.equal(t.graphMetrics().scars,299)
  assert.equal(t.graphMetrics().scarReused,0)
})

test('三次绕路只表示触发，另计新建、旧路恢复、已有路径和端点清理',()=>{
  const t=createTunnel({now:()=>0})
  t.loadState({nodes:['a','b','c','d'].map(id=>({id,text:id})),tunnels:[]})
  const trigger=()=>{
    assert.equal(t.noteDetour('a','b'),null)
    assert.equal(t.noteDetour('b','a'),null)
    return t.noteDetour('a','b')
  }
  assert.ok(trigger())
  assert.equal(trigger(),null)
  t.edge('a','b').dormant=true
  assert.ok(trigger())
  t.noteDetour('a','c')
  t.noteDetour('a','d')
  t.noteDetour('a','d')
  const before=t.graphMetrics()
  assert.equal(before.ones,1)
  assert.equal(before.twos,1)
  t.detachMemories(new Set(['c','d']))
  t.noteDetour('a','c')
  t.noteDetour('a','a')
  assert.deepEqual(t.graphMetrics(),{restored:1,scarCreated:0,scarReused:0,scarEvicted:0,scarRemoved:0,
    first:5,second:4,threshold:3,removedOnes:1,removedTwos:1,shortcutAdded:1,
    shortcutRevived:1,shortcutBlocked:1,scars:0,ones:0,twos:0})
})

test('重启只恢复余量，累计触发次数从本进程开始',()=>{
  const t=graph(1)
  t.fade(1,{at:90*86400e3})
  t.noteDetour('n1','n0')
  t.noteDetour('n1','n0')
  const fresh=createTunnel({now:()=>0})
  assert.ok(fresh.loadState(t.state()))
  assert.equal(fresh.graphMetrics().second,0)
  assert.equal(fresh.graphMetrics().twos,1)
  assert.equal(fresh.graphMetrics().scarCreated,0)
  assert.equal(fresh.graphMetrics().scars,1)
  assert.ok(fresh.noteDetour('n0','n1'))
  const g=fresh.graphMetrics()
  assert.equal(g.threshold,1)
  assert.equal(g.scarReused,1)
  assert.equal(g.shortcutRevived,1)
  assert.equal(g.twos,0)
  assert.equal(g.scars,0)
})
