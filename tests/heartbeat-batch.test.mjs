import test from 'node:test'
import assert from 'node:assert/strict'
import {createTunnel} from '../engine/src/memory/tunnel.js'

const day=86400000
const at=Date.UTC(2026,4,15)
const node=id=>({id,text:'合成节点'+id,at,keep:1,gistKeep:1,region:'hippocampus',stability:1,lastActive:at})
const edge=(a,b,fields={})=>({a,b,length:4,width:2,born:at,lastUsed:at,uses:0,settled:true,labileLength:0,...fields})
const close=(a,b)=>edge(a,b,{length:1.1,width:8})
function network(nodes,tunnels,contacts=[]) {
  const t=createTunnel({now:()=>at})
  assert.ok(t.loadState({nodes,tunnels,contacts}))
  return t
}

test('同批贴合按隧道原始顺序追加。重复端点只新增一次，其他边与外部数组引用保留',()=>{
  const nodes=['a','b','c','d','e'].map(node)
  const keep1=edge('a','b'),keep2=close('b','e'),keep3=close('d','e')
  keep2.tentative=true
  keep3.dormant=true
  const links=[keep1,close('c','b'),keep2,close('b','c'),close('a','b'),close('d','c'),keep3,close('x','e')]
  const t=network(nodes,links,[['b','a']])
  const nodeRef=t.nodes,linkRef=t.tunnels,contactRef=t.contacts
  assert.deepEqual(t.group('a'),['a','b'])
  assert.equal(t.bond(),4)
  assert.equal(t.nodes,nodeRef)
  assert.equal(t.tunnels,linkRef)
  assert.equal(t.contacts,contactRef)
  assert.deepEqual(linkRef,[keep1,keep2,keep3])
  assert.equal(linkRef[0],keep1)
  assert.equal(linkRef[1],keep2)
  assert.equal(linkRef[2],keep3)
  assert.deepEqual(contactRef,[['b','a'],['c','b'],['d','c']])
  assert.deepEqual(t.group('d'),['a','b','c','d'])
  assert.equal(t.touching('a','d'),false)
  assert.equal(t.bond(),0)
})

test('同批成壳只撤销相关贴合，原数组、可见节点、旧贴合快照和未到期生长保持原样',()=>{
  const nodes=['a','b','c','d','e'].map(node)
  nodes[1].gistKeep=.05
  nodes[2].gistKeep=.05
  const growing=close('a','e')
  growing.grow={start:at-1000,end:at+1000}
  const contacts=[['a','b'],['b','c'],['a','d'],['c','d'],['d','e']]
  const t=network(nodes,[growing],contacts)
  const oldContacts=t.contacts,nodeRef=t.nodes,linkRef=t.tunnels
  assert.equal(t.sameGroup('b','e'),true)
  const active=t.fade(1,{at})
  assert.equal(t.nodes,nodeRef)
  assert.equal(t.tunnels,linkRef)
  assert.deepEqual(active.map(n=>n.id),['a','d','e'])
  assert.equal(active[1],nodes[3])
  assert.deepEqual(t.contacts,[['a','d'],['d','e']])
  assert.deepEqual(oldContacts,contacts)
  assert.deepEqual(t.group('b'),['b'])
  assert.deepEqual(t.group('e'),['a','d','e'])
  assert.ok(nodes[1].shell && nodes[2].shell)
  assert.equal(nodes[1].emptiedAt,at)
  assert.equal(linkRef[0],growing)
  assert.ok(growing.grow)
})

test('按原顺序清退到期边，保留未到期试探及最近 300 条疤的全部字段',()=>{
  const expire={lastUsed:at-90*day,dormant:true}
  const t1=edge('a','b',{tentative:true,tagged:at-7*day+1})
  const t2=edge('b','a',{tentative:true,tagged:at-7*day})
  const old=Array.from({length:305},(_,i)=>edge('a','b',{...expire,best:3,peak:4,uses:i}))
  const t=network([node('a'),node('b')],[...old.slice(0,20),t1,t2,...old.slice(20)])
  const links=t.tunnels, scars=t.scars
  t.fade(1,{at})
  assert.equal(t.tunnels,links)
  assert.equal(t.scars,scars)
  assert.equal(links.length,1)
  assert.equal(links[0],t1)
  assert.deepEqual(scars,old.slice(-300).map(row=>({a:'a',b:'b',length:3,width:4,uses:row.uses,at})))
})

test('同一边对象重复出现且仅后一次达到删除条件时，仍按旧顺序移除首个匹配',()=>{
  const repeated=edge('a','b',{width:1,lastUsed:at-91*day})
  const keep=edge('a','c')
  const t=network(['a','b','c'].map(node),[repeated,keep,repeated])
  const links=t.tunnels
  t.fade(1,{at})
  assert.equal(t.tunnels,links)
  assert.equal(links.length,2)
  assert.equal(links[0],keep)
  assert.equal(links[1],repeated)
  assert.equal(t.scars.length,1)
})

test('同批贴合只需线性读取旧索引，不能每条边都重建完整连通分量',()=>{
  const nodes=Array.from({length:50},(_,i)=>node('n'+i))
  const t=network(nodes,nodes.slice(1).map((n,i)=>close(nodes[i].id,n.id)))
  let reads=0
  const rows=t.contacts
  Object.defineProperty(rows,Symbol.iterator,{value:function*(){
    for(const pair of Array.prototype.values.call(this)) {reads++;yield pair}
  }})
  assert.equal(t.bond(),49)
  assert.ok(reads<=nodes.length,'反复扫描贴合表 '+reads)
  assert.equal(t.group('n0').length,50)
})
