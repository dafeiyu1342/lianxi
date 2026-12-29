import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createBrain } from '../engine/src/core/brain.js'
import * as route from '../engine/src/core/nerve-route.js'
import { createNerve } from '../panel/src/nerve.js'

function fixture(t) {
  const dataRoot = mkdtempSync(join(tmpdir(),'essay-inbox-'))
  let at = Date.UTC(2026,4,1,12)
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({timezone:'UTC', modelEnabled:false, modelJudgeEnabled:false,
    feelEnabled:false, sleepEnabled:false, backupEnabled:false, speakEnabled:false, embedMode:'off',
    creativeNotesEnabled:true, museEnabled:true, autoEssayEnabled:true}))
  const brain = createBrain({ dataRoot, now:()=>at, chatFetch:()=>assert.fail('offline') })
  const hooks = {}, calls = [], agents = []
  brain.model.connected = () => true
  brain.llm.useProvider((_,options)=>{
    calls.push(options.purpose)
    return JSON.stringify({title:'花',text:'我想象一朵花，轻轻落在清亮的溪水里。'})
  })
  brain.loop.tick = () => ({state:'awake',reason:'urge',action:{type:'muse'}})
  const ctx = {on(k,fn){hooks[k]=fn;return ()=>delete hooks[k]}, agents:{list:()=>agents}}
  const nerve = createNerve({ctx,brain,route})
  nerve.start()
  t.after(()=>{nerve.stop();brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  const session={id:'web:a'}, agent={session}
  const send=(type,data,s=session)=>nerve.handleEvent(s,{type,data})
  const insert=(...inserted)=>send('agent/inbox/spliced',{inserted})
  const admit=(messages,next=()=>({kind:'enter',messages}),other=agent)=>hooks['agent/pre-step']({agent:other,messages,turn:1},next)
  const write=()=>brain.writeEssay(randomUUID())
  async function busy(){
    const usage=brain.llm.usage()
    assert.equal((await write()).reason,'busy')
    assert.equal(brain.llm.usage().buckets.muse.used,usage.buckets.muse.used)
    assert.equal(brain.llm.usage().gates.daily.used,usage.gates.daily.used)
    assert.equal(brain.notebook.count(),0)
    assert.deepEqual(calls,[])
  }
  return {brain,hooks,agents,agent,calls,nerve,send,insert,admit,write,busy,ctx,
    async idle(){at+=25*60e3;await brain.tickAll();await setImmediate()}}
}
const msg=(id='human',kind='user',content='合成来信')=>({id,role:'user',source:{kind},content})

test('纯 QQ 重放不因宿主提示启动模型，工具结果、新件与无重放的宿主输入保持原样',async t=>{
  const {admit}=fixture(t)
  const agent={session:{id:'onebot-private-123'}}
  const qq=msg('qq','plugin:dsh-onebot','[08:35] <user_message qq="123" nickname="A" mid="5">\n来信\n</user_message>')
  const before=async(...messages)=>(await admit(messages,undefined,agent)).messages
  const context=['runtime-context','time-context','agent-instructions','skill-catalog','system-prompt','compact-checkpoint']
    .map((kind,i)=>msg('c'+i,kind))
  assert.deepEqual(await before(qq),[qq])
  assert.deepEqual(await before(...context,qq),[])
  const tool={id:'tool',role:'tool',source:{kind:'tool',callId:'x'},content:'结果'}
  assert.deepEqual(await before(qq,...context,tool),[...context,tool])
  assert.deepEqual(await before(qq,...context,msg('fresh')),[...context,msg('fresh')])
  assert.deepEqual(await before(...context),context)
})

test('真人待取件挡住手动和自动随笔，明确丢弃即解除，不产生额外写入',async t=>{
  const {insert,busy,agent,hooks,brain,idle,write,calls}=fixture(t)
  const message=msg()
  const changes=()=>brain.store.prepare('SELECT total_changes() AS n').get().n
  const before=changes()
  await insert(message)
  assert.equal(changes(),before)
  await busy()
  await idle()
  await busy()
  assert.equal(brain.store.prepare("SELECT count(*) AS n FROM studio_requests WHERE kind='note'").get().n,0)
  hooks['agent/inbox/discarded']({agent,message})
  assert.ok((await write()).ok)
  assert.deepEqual(calls,['muse'])
})

for(const mode of ['reject','throw','confirm','stop','dispose','drop-claim']){
  test('随笔等候在宿主终态解除 · '+mode,async t=>{
    const {insert,busy,agent,hooks,nerve,send,admit,write}=fixture(t)
    const message=msg()
    await insert(message)
    await busy()
    await send('turn/start',{turn:1})
    hooks['agent/inbox/claimed']({agent,message,turn:1})
    await busy()
    if(mode==='reject') await admit([message],()=>({kind:'reject'}))
    if(mode==='throw') await assert.rejects(admit([message],()=>{throw Error('fixture failure')}))
    if(mode==='stop') nerve.stop()
    if(mode==='dispose') hooks['agent/disposed']({agent})
    if(mode==='confirm'){
      assert.deepEqual((await admit([message])).messages,[message])
      await send('user/message',message)
      await busy()
    }
    if(mode==='confirm'||mode==='drop-claim') await send('turn/end',{turn:1,reason:{kind:'failed'}})
    assert.ok((await write()).ok)
  })
}

test('不同窗口共用编号不互相释放，空白、自动化和旧许可不会卡住随笔',async t=>{
  const {insert,busy,send,agent,hooks,write}=fixture(t)
  const message=msg()
  await insert(message,msg('sched','scheduled'),msg('blank','user',' '),msg('echo','companion-self'))
  const b={id:'web:b'}
  await send('agent/inbox/spliced',{inserted:[message]},b)
  hooks['agent/inbox/discarded']({agent,message})
  await busy()
  hooks['agent/inbox/discarded']({agent:{session:b},message})
  assert.ok((await write()).ok)
})

test('已在宿主公开队列的原件优先，撤销后不依赖旧授权票据',async t=>{
  const {agent,agents,busy,write}=fixture(t)
  agent.inbox={nextTurn:[msg()],nextStep:[msg('echo','companion-self')]}
  agents.push(agent)
  await busy()
  agent.inbox.nextTurn.length=0
  assert.ok((await write()).ok)
})

test('宿主重挂后取件，等待超过一分钟的预检仍挡住写作，拒绝后立即释放',async t=>{
  let time=0
  t.mock.method(performance,'now',()=>time)
  const {agent,agents,busy,hooks,send,admit,write}=fixture(t)
  const message=msg()
  agent.inbox={nextTurn:[message],nextStep:[]}
  agents.push(agent)
  await send('turn/start',{turn:1})
  agent.status='running'
  agent.inbox.nextTurn.shift()
  hooks['agent/inbox/claimed']({agent,message,turn:1})
  const hold=Promise.withResolvers()
  const decision=admit([message],()=>hold.promise)
  time+=120e3
  try { await busy() } finally { hold.resolve({kind:'reject'}); await decision }
  assert.ok((await write()).ok)
})

test('旧宿主漏掉终态时不永久封笔，仍在真实队列的另一条真人消息继续优先',async t=>{
  let time=0
  t.mock.method(performance,'now',()=>time)
  const {insert,agent,agents,busy,write}=fixture(t)
  await insert(msg('stale'))
  time+=120e3
  agent.inbox={nextTurn:[],nextStep:[msg('fresh')]}
  agents.push(agent)
  await busy()
  agent.inbox.nextStep.length=0
  assert.ok((await write()).ok)
})

test('相同编号的已处理重投和自动事件不重新封笔，停用期间准入的消息不悬挂',async t=>{
  const {brain,agent,agents,send,insert,admit,write}=fixture(t)
  const message=msg()
  await insert(message)
  await send('turn/start',{turn:1})
  await admit([message])
  await send('turn/end',{turn:1,reason:{kind:'completed'}})
  const disabled=msg('other')
  await insert(disabled)
  brain.config.engineEnabled=false
  await admit([disabled])
  brain.config.engineEnabled=true
  await insert({...message},msg('echo','companion-self'))
  agent.inbox={nextTurn:[message],nextStep:[msg('auto','scheduled')]}
  agents.push(agent)
  assert.ok((await write()).ok)
})

test('Agent 销毁无需等待 turn/end，取消当前工具权限并释放随笔',async t=>{
  const {send,agent,hooks,brain,admit,busy,write}=fixture(t)
  await send('turn/start',{turn:1})
  await admit([msg()])
  const {signal}=brain.claimSearch(agent.session.id)
  assert.ok(signal && !signal.aborted)
  await busy()
  hooks['agent/disposed']({agent})
  assert.equal(signal.aborted,true)
  assert.equal(brain.claimSearch(agent.session.id).reason,'unavailable')
  hooks['agent/disposed']({agent})
  assert.ok((await write()).ok)
})

test('同名新 Agent 已注册但未收件，仍按实际回合归属清理旧实例',async t=>{
  const {ctx,agent,send,admit,brain,hooks,write}=fixture(t)
  await send('turn/start',{turn:1})
  await admit([msg('old')])
  const {signal}=brain.claimSearch(agent.session.id)
  const replacement={session:{id:agent.session.id}}
  ctx.agents.get=()=>replacement
  hooks['agent/disposed']({agent})
  assert.equal(signal.aborted,true)
  assert.ok((await write()).ok)
})

test('同名新 Agent 不受旧实例迟到的销毁通知影响，正常结束只生效一次',async t=>{
  const {send,agent,hooks,brain,admit,busy,write}=fixture(t)
  const renewed={session:agent.session}
  const closed=[]
  const end=brain.endTurn
  brain.endTurn=(...args)=>{closed.push(args[0]);return end(...args)}
  await send('turn/start',{turn:1})
  await admit([msg('new')],undefined,renewed)
  const {signal}=brain.claimSearch(agent.session.id)
  hooks['agent/disposed']({agent})
  await busy()
  assert.equal(signal.aborted,false)
  await send('turn/end',{turn:1,reason:{kind:'completed'}})
  hooks['agent/disposed']({agent:renewed})
  hooks['agent/disposed']({agent:renewed})
  assert.deepEqual(closed,[agent.session.id])
  assert.ok(signal.aborted)
  assert.ok((await write()).ok)
})

test('销毁时预检尚未放行，迟到准入不能重开旧轮',async t=>{
  const {send,agent,hooks,brain,admit,write}=fixture(t)
  const m=msg()
  const hold=Promise.withResolvers()
  await send('turn/start',{turn:1})
  const pre=admit([m],()=>hold.promise)
  hooks['agent/disposed']({agent})
  hold.resolve({kind:'enter',messages:[m]})
  await pre
  assert.equal(brain.view().revision,0)
  assert.ok((await write()).ok)
})

test('旧宿主以 Session 认回合，注册表已切换到同名新会话也要释放旧回合',async t=>{
  const {ctx,send,agent,hooks,brain,write}=fixture(t)
  await send('user/message',msg('legacy-old'))
  const {signal}=brain.claimSearch(agent.session.id)
  ctx.agents.get=()=>({session:{id:agent.session.id}})
  hooks['agent/disposed']({agent})
  assert.equal(signal.aborted,true)
  assert.ok((await write()).ok)
})

test('无预检的原宿主以原 Session 识别销毁，不撤回同名其他会话',async t=>{
  const {send,agent,hooks,brain,write}=fixture(t)
  await send('user/message',msg('legacy'))
  const {signal}=brain.claimSearch(agent.session.id)
  hooks['agent/disposed']({agent:{session:{id:agent.session.id}}})
  assert.equal(signal.aborted,false)
  hooks['agent/disposed']({agent})
  assert.equal(signal.aborted,true)
  assert.ok((await write()).ok)
})

test('销毁时正在收件，旧异步结果不再准入，也不清理同名新回合',async t=>{
  const {send,agent,hooks,brain,admit}=fixture(t)
  const original=brain.receive
  const pending=Promise.withResolvers()
  let oldSignal
  brain.receive=opts=>{
    if (opts.eventId!=='old') return original(opts)
    oldSignal=opts.turnSignal
    return pending.promise
  }
  await send('turn/start',{turn:1})
  const old=admit([msg('old')])
  await setImmediate()
  hooks['agent/disposed']({agent})
  assert.ok(oldSignal.aborted)
  const renewed={session:{id:agent.session.id}}
  await send('turn/start',{turn:1},renewed.session)
  await admit([msg('new')],undefined,renewed)
  const claim=brain.claimSearch(renewed.session.id)
  pending.resolve({ok:true})
  assert.equal((await old).kind,'reject')
  assert.equal(claim.signal.aborted,false)
  hooks['agent/disposed']({agent:renewed})
})

const finalReply=(id,seq)=>({type:'assistant/message',seq,data:{turn:1,usage:{id},
  message:{id,source:{kind:'model'},content:[{type:'text',text:id}]}}})
const completed={turn:1,reason:{kind:'completed'}}

for (const end of ['disposed','completed']) test('同名同编号旧 Session 的迟到正文与结束不占新序号、不结算新轮 · '+end,async t=>{
  const {send,hooks,agent,brain,admit,nerve}=fixture(t)
  const id=agent.session.id, current={session:{id}}
  await send('turn/start',{turn:1})
  await admit([msg('old')])
  if(end==='disposed') hooks['agent/disposed']({agent})
  else await send('turn/end',completed,agent.session)
  await send('turn/start',{turn:1},current.session)
  await admit([msg('fresh')],undefined,current)
  const {signal}=brain.claimSearch(id)
  const usage=[], replies=[]
  brain.noteDialogueUsage=(_,v)=>usage.push(v.id)
  brain.noteReply=text=>replies.push(text)
  await nerve.handleEvent(current.session,finalReply('new-1',4))
  await nerve.handleEvent(agent.session,finalReply('late',99))
  await send('turn/end',completed,agent.session)
  assert.equal(signal.aborted,false)
  assert.deepEqual(replies,[])
  await nerve.handleEvent(current.session,finalReply('new-2',5))
  await send('turn/end',completed,current.session)
  assert.equal(signal.aborted,true)
  assert.deepEqual(usage,['new-1','new-2'])
  assert.deepEqual(replies,['new-2'])
})

for (const [name,subject] of [['字符串',id=>id],['逐次新建对象',id=>({id})]]) {
  test('保留旧宿主按'+name+'通知的回合',async t=>{
    const {agent,send,admit,nerve,brain}=fixture(t)
    const id=agent.session.id, replies=[]
    brain.noteReply=text=>replies.push(text)
    await send('turn/start',{turn:1},subject(id))
    await admit([msg()])
    const {signal}=brain.claimSearch(id)
    await nerve.handleEvent(subject(id),finalReply('fresh',2))
    await send('turn/end',completed,subject(id))
    assert.equal(signal.aborted,true)
    assert.deepEqual(replies,['fresh'])
  })
}

for(const restart of [false,true]){
  test('旧预检在停止后放行，不能入脑或取得新会话工具权限，重挂='+restart,async t=>{
    const {send,admit,insert,nerve,brain,agent,busy,hooks}=fixture(t)
    const hold=Promise.withResolvers(), incoming=msg()
    const oldPre=hooks['agent/pre-step']
    await send('turn/start',{turn:1})
    const prior=admit([incoming],()=>hold.promise)
    nerve.stop()
    if(restart){
      nerve.start()
      await insert(incoming)
    }
    hold.resolve({kind:'enter',messages:[incoming]})
    assert.equal((await prior).kind,'reject')
    assert.equal(brain.view().revision,0)
    assert.equal(brain.claimSearch(agent.session.id).reason,'unavailable')
    if(!restart)return
    assert.equal((await oldPre({agent,messages:[incoming]},()=>assert.fail('stale hook'))).kind,'reject')
    await busy()
    await send('turn/start',{turn:1})
    assert.deepEqual((await admit([incoming])).messages,[incoming])
    assert.equal(brain.view().revision,1)
    assert.ok(brain.claimSearch(agent.session.id).ok)
  })
}
