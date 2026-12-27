import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBrain} from '../engine/src/core/brain.js'

const a='greeting-private-a',b='greeting-private-b'
const hour=3600000
const greeting='看见一片云，就想起你了。'
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'lx-desire-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({
    modelEnabled:false,modelJudgeEnabled:false,embedMode:'off',backupEnabled:false,
    feelEnabled:false,museEnabled:false,localDrawingEnabled:false,sleepEnabled:false,
    speakEnabled:true,timezone:'UTC',speakStart:'00:00',speakEnd:'23:59',quietStart:'00:00',quietEnd:'00:00',
    privateSessionGroups:[[a,b]],
  }))
  let at=Date.UTC(2026,0,1,9),n=0,network=0,reply,action
  const calls=[]
  const brain=createBrain({dataRoot:root,now:()=>at,chatFetch(){network++;throw Error('offline')}})
  brain.model.connected=()=>true
  brain.loop.tick=()=>({reason:'urge',action:{type:action,label:'不要带入提示的输入'}})
  brain.llm.call=async(prompt,opts)=>{
    assert.equal(opts.purpose,'spontaneous')
    calls.push(prompt)
    return typeof reply==='string'?{ok:true,text:reply}:reply
  }
  t.after(()=>{brain.studio.close();brain.store.close();rmSync(root,{recursive:true,force:true});assert.equal(network,0)})
  async function send(windowId=a,payload='这句合成原话不应加入主动问候') {
    await brain.receive({windowId,payload,eventId:'m'+(++n)})
    await brain.endTurn(windowId)
  }
  async function urge(text=greeting,after=4*hour+1000,kind='desire') {
    const before=calls.length
    reply=text
    action=kind
    at+=after
    await brain.tickAll()
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok(calls.length-before<=1,'一次冲动不能额外生成')
    return brain.speakIntent().intent
  }
  function report(intent,state='sent') {
    assert.ok(intent && brain.acceptSpeak(intent))
    if (state!=='queued') assert.ok(brain.reportSpeak(intent.id,intent.windowId,state))
  }
  return {brain,send,urge,report,calls}
}

test('原窗已发问候跨过冷却也不重发，轻微排版差异同样拦截，不向模型回放历史文本',async t=>{
  const f=fixture(t)
  await f.send()
  const initial=await f.urge(greeting,1000)
  f.report(initial)
  assert.equal(await f.urge(greeting,60000),undefined)
  assert.equal(f.calls.length,1)
  assert.equal(await f.urge(),undefined)
  assert.equal(f.brain.speakStatus(null,a).state,'cancelled')
  assert.equal(f.brain.speakStatus(initial.id,a).state,'sent')
  assert.equal(await f.urge(' 看见一片云， 就想起你了！'),undefined)
  assert.equal(f.calls.length,3)
  assert.notEqual(f.calls[0],f.calls[1])
  for(const prompt of f.calls) {
    assert.match(prompt,/主动跟用户说一句话/)
    assert.doesNotMatch(prompt,/看见一片云|合成原话|不要带入提示|greeting-private/)
  }
  const fresh=await f.urge('午后也要照顾好自己。')
  assert.ok(fresh)
  f.report(fresh,'delivered')
  assert.equal(await f.urge(),undefined)
  assert.equal((await f.urge(greeting,25*hour)).text,greeting)
})

test('摘要只对原私聊生效，明确约定从不被问候挡住',async t=>{
  const f=fixture(t)
  await f.send()
  f.report(await f.urge(greeting,1000),'delivered')
  await f.send(b)
  const other=await f.urge()
  assert.equal(other.windowId,b)
  f.report(other)
  await f.send(a,'请提醒我喝温水')
  const promised=await f.urge(greeting,4*hour+1000,'promised')
  assert.equal(promised.windowId,a)
  assert.equal(promised.reason,'promised')
  assert.match(f.calls.at(-1),/提醒我喝温水/)
  f.report(promised)
  await f.send(a)
  assert.equal(await f.urge(),undefined)
})

for(const phase of ['queued','unknown','failed','cancelled'])test('没有发送回执的问候不占用去重记录 · '+phase,async t=>{
  const f=fixture(t)
  await f.send()
  const first=await f.urge(greeting,1000)
  if (phase==='cancelled') await f.send()
  else f.report(first,phase)
  const again=await f.urge()
  assert.equal(again.text,greeting)
  assert.equal(again.windowId,a)
  assert.equal(f.calls.length,2)
})

test('同窗迟到的发送回执可以阻止重复，误投的回执和生成失败不占用',async t=>{
  const f=fixture(t)
  await f.send()
  assert.equal(await f.urge({ok:false},1000),undefined)
  assert.equal(await f.urge({ok:true,text:greeting,truncated:true}),undefined)
  const first=await f.urge()
  f.report(first,'unknown')
  assert.equal(f.brain.reportSpeak(first.id,b,'sent'),false)
  const second=await f.urge()
  f.report(second,'failed')
  assert.ok(f.brain.reportSpeak(first.id,a,'sent'))
  assert.equal(await f.urge(),undefined)
})

test('约定不写入普通问候摘要，关闭与婉拒时不为去重再调用',async t=>{
  const f=fixture(t)
  await f.send(a,'请提醒我喝温水')
  f.report(await f.urge(greeting,1000,'promised'),'delivered')
  const desired=await f.urge()
  assert.equal(desired.text,greeting)
  f.report(desired)
  f.brain.config.workModeEnabled=true
  assert.equal(await f.urge(),undefined)
  f.brain.config.workModeEnabled=false
  f.brain.config.speakEnabled=false
  assert.equal(await f.urge(),undefined)
  f.brain.config.speakEnabled=true
  await f.send(a,'请不要再联系我')
  assert.equal(await f.urge(),undefined)
  assert.equal(f.calls.length,2)
})
