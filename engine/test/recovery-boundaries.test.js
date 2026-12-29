// 只使用临时库、合成话语和手动释放的结果，不接外部服务。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot } from '../src/index.js'

function setup(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'recovery-check-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    timezone:'UTC', deepTidyHour:4, modelEnabled:false, embedMode:'off', localDrawingEnabled:false,
    backupEnabled:false, sleepEnabled:true, speakEnabled:false, museEnabled:false, retentionEnabled:false,
  }))
  let at = Date.UTC(2026,3,16,4,7)
  const now = () => at
  const open = () => boot({dataRoot,now,chatFetch:()=>assert.fail('禁用网络')})
  let instance = open()
  t.after(() => { instance.stop(); rmSync(dataRoot,{recursive:true,force:true}) })
  return {
    brain:instance.brain, advance:ms=>{ at+=ms },
    restart(checkpoint=false) {
      const prior=join(dataRoot,'prior')
      if(checkpoint) cpSync(join(dataRoot,'snapshots'),join(prior,'snapshots'),{recursive:true})
      assert.equal(instance.stop(),true)
      instance=open()
      assert.equal(instance.restored.ok,true)
      if(checkpoint)assert.ok(instance.brain.watchdog.restore(prior).ok)
      return instance.brain
    },
  }
}

test('原话撤回后即使到期清理已删行，旧快照也不能留图；独立节点和另一窗原件仍保留',async t=>{
  const {brain:b,advance}=setup(t)
  const send=async id=>{
    const r=await b.receive({windowId:id,eventId:'same',payload:'晨光下的纸船停在湖面。',judged:{feelings:{}},meaning:new Map()})
    await b.endTurn(id)
    return r.memoryId
  }
  const one=await send('private-a'), two=await send('private-b')
  await b.sleepCycle()
  b.tunnel.plant('没有原件的独立节点',{id:'standalone',origin:'self'})
  const inGraph=id=>b.tunnel.nodes.some(n=>(n.memId||n.id)===id)
  assert.ok(inGraph(one) && inGraph(two))
  b.watchdog.snapshot()
  assert.ok(b.memory.vault.withdraw(one).ok)
  assert.ok(!inGraph(one))
  advance(2*86400e3)
  b.config.retentionDays.contextual=1
  assert.ok(b.retention.run({force:true}).purged.contextual)
  assert.equal(b.memory.get(one),null)
  assert.ok(b.watchdog.restore().ok)
  assert.equal(inGraph(one),false)
  assert.ok(inGraph(two) && inGraph('standalone'))
})

test('归纳后下一阶段撤回原件，旧回执不得把失效产物种回，另一窗仍可落图',async t=>{
  const {brain:b}=setup(t)
  for(const session of ['left','right']) for(const [i,text] of ['湖畔有一株紫罗兰正在开花','湖畔有一条石板路通向春天'].entries()) {
    const id=session+i
    const tags=['origin:user','record:speech']
    b.memory.add({id,session,content:'['+session+'] '+text,tags})
    b.memory.add({id:id+'-jot',session,content:text,tags:[...tags,'jot','source-id:'+id]})
  }
  let changed
  const end=await b.sleepCycle({llm:async ({purpose})=>{
    if(purpose==='generalize') return {text:'湖畔春色'}
    if(!changed) changed=b.memory.vault.withdraw('left0')
    return {}
  }})
  assert.ok(changed?.ok)
  const id=session=>b.store.prepare("SELECT id FROM nodes WHERE session=? AND tags LIKE '%record:generalization%'").get(session).id
  const withdrawn=id('left'), live=id('right')
  assert.ok(b.memory.isDetached(withdrawn))
  assert.ok(!end.grown.includes(withdrawn) && !b.tunnel.node(withdrawn))
  assert.ok(end.grown.includes(live) && b.tunnel.node(live))
  assert.ok(b.audit.verify().ok)
})

for(const stop of [false,true])test((stop?'关停':'定时快照')+'不持久化闹钟整理的临时睡态，中断不计完成',async t=>{
  const f=setup(t),b=f.brain
  f.advance(60000)
  b.clock.tick()
  const task=b.maybeDeepTidy()
  assert.ok(task)
  if(!stop)b.watchdog.snapshot()
  const again=f.restart(!stop)
  assert.ok((await task).interrupted)
  assert.equal(again.clock.snapshot().asleep,false)
  assert.equal(again.clock.state().awakeMs,60000)
  assert.ok((await again.maybeDeepTidy())?.offline)
})

test('闹钟完成当日重启只结算一次，次日仍能整理',async t=>{
  const f=setup(t),b=f.brain
  b.feel({喜:.7})
  assert.ok((await b.maybeDeepTidy())?.offline)
  const joy=b.emotion.snapshot().dims.喜
  const restored=f.restart()
  assert.equal(restored.maybeDeepTidy(),null)
  assert.equal(restored.emotion.snapshot().dims.喜,joy)
  f.advance(86400e3)
  assert.ok((await restored.maybeDeepTidy())?.offline)
})

test('真正的手动休息和保护期在重启后仍有效',async t=>{
  const f=setup(t)
  assert.equal(await f.brain.goToSleep(),true)
  const asleep=f.restart()
  assert.equal(asleep.clock.snapshot().asleep,true)
  assert.ok(asleep.sleep.state().manualRestUntil>0)
})
