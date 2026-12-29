import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBrain } from '../engine/src/core/brain.js'
import * as route from '../engine/src/core/nerve-route.js'
import { createNerve } from '../panel/src/nerve.js'

function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'host-scope-'))
  const a = 'web:work', b = 'web:second', qq = 'onebot-private-123'
  writeFileSync(join(root,'config.json'),JSON.stringify({
    privateSessionGroups:[[a,b,qq]], modelEnabled:false, embedMode:'off', backupEnabled:false,
    sleepEnabled:false, speakEnabled:false, workModeEnabled:false,
  }))
  const listeners = new Map()
  let brain, nerve
  function start() {
    brain = createBrain({dataRoot:root})
    nerve = createNerve({ ctx:{on(name, fn) { listeners.set(name,fn); return () => listeners.delete(name) }}, brain, route })
    nerve.start()
  }
  function stop() { nerve.stop(); brain.studio.close(); brain.store.close() }
  start()
  t.after(() => { stop(); rmSync(root,{recursive:true,force:true}) })
  const emit = (id, type, data) => listeners.get('session/event')({id},{type,data})
  const insert = (id,...inserted) => emit(id,'agent/inbox/spliced',{inserted})
  const admit = (id,messages,next,signal) => listeners.get('agent/pre-step')(
    {agent:{ session:{id} },turn:1,messages,signal}, next ?? (() => ({ kind:'enter',messages })))
  const rows = () => brain.store.prepare("SELECT key,value FROM meta WHERE key LIKE 'inbox-work:%'").all()
  const facts = () => brain.store.prepare('SELECT source FROM experiences ORDER BY revision').all().map(x=>x.source)
  const read = async (id,message) => JSON.stringify(await brain.cognition.recall({windowId:id,message}))
  return {a,b,qq,insert,admit,emit,rows,facts,read,listeners,get brain(){return brain},restart(){stop();start()} }
}
function message(id,text,kind='user') {
  return {id, role:'user',source:{kind},content:[{type:'text',text}]}
}
for (const restart of [false,true]) test('排队时的工作范围保留至准入和回写，宿主重启=' + restart, async t => {
  const f=setup(t)
  const original=message('held-a','西河合同编号是银杉晚霞。')
  const other=message('held-a','我喜欢的花是风铃草。')
  const second=message('held-b','北海预算编号是青梅冰。','user-rpc')
  f.brain.config.workModeEnabled=true
  await f.insert(f.a,original,second)
  assert.deepEqual(f.facts(),[])
  assert.equal(f.rows().length,2)
  assert.doesNotMatch(JSON.stringify(f.rows()),/held-|西河|银杉|web:work/u)
  f.brain.config.workModeEnabled=false
  if (restart) f.restart()
  await f.admit(f.b,[other])
  assert.equal(f.rows().length,2)
  await f.admit(f.a,[original,second])
  assert.deepEqual(f.facts(),['human','work','work'])
  await f.emit(f.a,'assistant/message',{message:{id:'assistant',source:{kind:'model'},content:'西河合同编号是银杉晚霞。'}})
  await f.emit(f.a,'turn/end',{turn:1})
  assert.equal(f.rows().length,0)
  assert.match(await f.read(f.a,'西河合同编号是什么？'),/银杉晚霞/)
  assert.match(await f.read(f.a,'我喜欢的花是什么？'),/风铃草/)
  assert.doesNotMatch(await f.read(f.b,'西河合同和北海预算编号是什么？'),/银杉晚霞|青梅冰/)
})

for (const restart of [false,true]) test('停用时入队的工作件不在重新开启后跨窗，重启='+restart,async t=>{
  const f=setup(t)
  f.brain.config.workModeEnabled=true
  f.brain.config.engineEnabled=false
  const item=message('held-disabled','西河合同编号是银杉晚霞。')
  await f.insert(f.a,item)
  assert.deepEqual(f.facts(),[])
  assert.doesNotMatch(JSON.stringify(f.rows()),/held-disabled|西河|银杉|web:work/u)
  if(restart) f.restart()
  f.brain.config.engineEnabled=true
  f.brain.config.workModeEnabled=false
  await f.admit(f.a,[item])
  assert.equal(f.rows().length,0)
  assert.match(await f.read(f.a,'西河合同编号'),/银杉晚霞/u)
  assert.doesNotMatch(await f.read(f.b,'西河合同编号'),/银杉晚霞/u)
})

test('QQ 排队、撤回、拒收和中断保留原工作范围，取消不产生记忆', async t=>{
  const f=setup(t)
  const make=mid=>message('host-'+mid,'[09:30] <user_message qq="123" nickname="A" mid="'+mid+'">\n北山合同编号是南风。\n</user_message>','plugin:dsh-onebot')
  const [first,discarded,rejected]=['11','12','13'].map(make)
  f.brain.config.workModeEnabled=true
  await f.insert(f.qq,first,discarded,rejected,message('auto','自动','schedule'))
  assert.equal(f.rows().length,3)
  f.brain.config.workModeEnabled=false
  f.listeners.get('agent/inbox/discarded')({agent:{session:{id:f.qq}},message:discarded})
  await f.admit(f.qq,[rejected],()=>({kind:'reject'}))
  await f.admit(f.qq,[first],undefined,AbortSignal.abort())
  await f.insert(f.qq,first)
  assert.deepEqual(f.facts(),[])
  assert.equal(f.rows().length,1)
  await f.admit(f.qq,[first])
  assert.deepEqual(f.facts(),['work'])
  assert.equal(f.rows().length,0)
  assert.match(await f.read(f.qq,'北山合同编号'),/南风/)
  assert.doesNotMatch(await f.read(f.b,'北山合同编号'),/南风/)
})

test('准入钩子异步等待期间切出工作模式，不放宽进入钩子时的权限', async t=>{
  const f=setup(t)
  const messages=[message('x','西川合同编号是青橙。')]
  f.brain.config.workModeEnabled=true
  await f.admit(f.a,messages,async()=>{
    f.brain.config.workModeEnabled=false
    return {kind:'enter',messages}
  })
  assert.deepEqual(f.facts(),['work'])
  assert.doesNotMatch(await f.read(f.b,'西川合同编号'),/青橙/)
})

for (const restart of [false,true]) test('QQ 换宿主编号重投不放宽原窗工作范围 '+restart,async t=>{
  const f=setup(t)
  const initial=message('old-host','[09:30] <user_message qq="123" nickname="A" mid="1133">\n安宁项目编号是溪水。\n</user_message>','plugin:dsh-onebot')
  f.brain.config.workModeEnabled=true
  await f.insert(f.qq,initial)
  const retry={...initial,id:'new-host'}
  if (restart) f.restart()
  f.brain.config.workModeEnabled=false
  await f.insert(f.qq,retry)
  await f.admit(f.qq,[retry])
  assert.deepEqual(f.facts(),['work'])
  assert.equal(f.rows().length,0)
  assert.doesNotMatch(await f.read(f.b,'安宁项目编号'),/溪水/)
})
