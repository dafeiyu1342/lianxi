// 只用手动释放的本机回执，断言请求与落账顺序，不靠机器速度判定。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as next } from 'node:timers/promises'
import { createBrain } from '../src/core/brain.js'

async function fixture(t,patch={}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-receive-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:true,modelJudgeEnabled:true,
    chatChannel:'custom',chatApiEndpoint:'https://test.invalid/v1',chatModel:'fixture',
    embedMode:'off',sleepEnabled:false,speakEnabled:false,backupEnabled:false,museEnabled:false,
    privateSessionGroups:[['bound-a','bound-b']],parallelJudgeEnabled:true,...patch}))
  const calls=[],commits=[]
  const ok=text=>Response.json({choices:[{message:{role:'assistant',content:text},finish_reason:'stop'}]})
  let probe=true
  let clock=Date.UTC(2026,2,22,6)
  const brain=createBrain({dataRoot,now:()=>clock,async chatFetch(url,{body,signal}){
    if(new URL(url).hostname!=='test.invalid')throw Error('unexpected host')
    if(probe){probe=false;return ok('ok')}
    const done=Promise.withResolvers()
    const reply=(amount=.1)=>done.resolve(ok(JSON.stringify({feelings:{喜:amount},userFeels:{喜:.1},about:'合成材料'})))
    calls.push({prompt:JSON.parse(body).messages.at(-1).content,signal,reply})
    return done.promise
  }})
  t.after(()=>{
    brain.model.disconnect()
    for (const c of calls)c.reply()
    brain.studio.close()
    brain.store.close()
    rmSync(dataRoot,{recursive:true,force:true})
  })
  brain.bus.on('experience:committed',e=>commits.push(e.revision))
  brain.saveSecret('main','fixture-no-real-credential')
  assert.equal(await brain.model.connect(),true)
  const send=(windowId,eventId,opts={})=>brain.receive({windowId,eventId,payload:'合成日常 '+eventId,...opts})
  return {brain,send,calls,commits,advance:delta=>{clock+=delta}}
}

test('独立窗口可同时等判读，回执倒序也按收件顺序写入，最多两项并行',async t=>{
  const f=await fixture(t)
  const inputs=['甲','乙','丙'].map(id=>f.send('private-'+id,id))
  await next()
  assert.equal(f.calls.length,2)
  assert.match(f.calls[1].prompt,/合成日常 乙/u)
  assert.doesNotMatch(f.calls[1].prompt,/合成日常 甲/u)
  f.calls[1].reply()
  await next()
  assert.deepEqual(f.commits,[])
  assert.equal(f.calls.length,2)
  f.calls[0].reply()
  assert.equal((await inputs[0]).revision,1)
  await next()
  assert.equal(f.calls.length,3)
  f.calls[2].reply()
  assert.deepEqual((await Promise.all(inputs)).map(x=>x.revision),[1,2,3])
  assert.equal(f.brain.llm.usage().used,3)
  assert.equal(f.brain.audit.verify().ok,true)
  assert.equal(f.brain.view().experience.processing,false)
})

test('同窗、绑定窗口、排队重投要看到前条已提交的结果',async t=>{
  for(const [a,b] of [['one','one'],['bound-a','bound-b']]){
    const f=await fixture(t)
    const one=f.send(a,'前一条'),two=f.send(b,'后一条'),replay=f.send(b,'后一条')
    await next()
    assert.equal(f.calls.length,1)
    f.calls[0].reply()
    await one
    await next()
    assert.equal(f.calls.length,2)
    assert.match(f.calls[1].prompt,/合成日常 前一条/u)
    f.calls[1].reply()
    assert.equal((await two).revision,2)
    assert.equal((await replay).duplicate,true)
    assert.equal(f.calls.length,2)
  }
})

test('已落账的重投不必等待其他窗口，跨窗同号仍是新消息',async t=>{
  const f=await fixture(t)
  const accepted=await f.send('first','same',{judged:{feelings:{喜:.1}}})
  const slow=f.send('next','same')
  await next()
  let repeated
  const duplicate=f.send('first','same').then(r=>{repeated=r})
  await next()
  const early=repeated
  f.calls[0].reply()
  await Promise.all([slow,duplicate])
  assert.equal(early?.duplicate,true)
  assert.equal(early.revision,accepted.revision)
  assert.equal(f.calls.length,1)
})

test('在等另一条判读时到达的新窗口可以并行，撤销后不提交，下一条仍能前进',async t=>{
  const f=await fixture(t)
  const slow=f.send('slow','a')
  await next()
  const ctrl=new AbortController()
  const other=f.send('other','b',{turnSignal:ctrl.signal})
  await next()
  assert.equal(f.calls.length,2)
  ctrl.abort()
  assert.ok(f.calls[1].signal.aborted)
  f.calls[0].reply()
  f.calls[1].reply()
  await slow
  assert.ok((await other).disabled)
  assert.equal(f.brain.experience.relationship('other').turns,0)
  assert.equal(f.brain.llm.usage().used,2)
  assert.equal((await f.send('other','c',{judged:{feelings:{}}})).revision,2)
})

test('末次日常额度归先到的请求，不因并行额外调用',async t=>{
  const f=await fixture(t,{dailyLimit:1})
  const inputs=[f.send('one','a'),f.send('two','b')]
  await next()
  assert.equal(f.calls.length,1)
  assert.match(f.calls[0].prompt,/合成日常 a/)
  f.calls[0].reply()
  assert.deepEqual((await Promise.all(inputs)).map(x=>x.revision),[1,2])
  assert.equal(f.calls.length,1)
  assert.equal(f.brain.llm.usage().used,1)
})

for (const scenario of ['wake','expiry','archive-settings','withdraw','disconnect']) {
 test('并行判读在提交前重新检查原窗和有效期 '+scenario,async t=>{
   const f=await fixture(t)
   const {brain:b,send,calls,commits}=f
   const earlier=['wake','expiry'].includes(scenario)
   const prev=await send('session-b','prior',{payload:earlier?'你真笨，闭嘴':'绿色书签的编号是 SAFE_Q9',judged:earlier?{feelings:{怒:1},nuances:['火大']}:{feelings:{}}})
   await b.endTurn('session-b')
   if(scenario==='wake')b.forceAsleep()
   if(scenario==='expiry')f.advance(4*3600000-40)
   if(scenario==='archive-settings')f.advance(48*3600000)
   const priorUse=b.view().model.judge,initial=!!b.experience.view('session-b').lingering
   const one=send('session-a','sid'),two=send('session-b','sid')
   await next()
   const concurrent=calls.length
   assert.equal(concurrent,scenario==='wake'?1:2)
   if(concurrent===2){
      calls[1].reply(.9)
      await next()
      assert.deepEqual(commits,[1])
   }
   if(scenario==='archive-settings')b.config.archiveAfterDays=1
   if(scenario==='expiry')f.advance(50)
   if(scenario==='withdraw')b.memory.silence(prev.memoryId)
   if(scenario==='disconnect'){ b.model.disconnect();b.config.modelEnabled=false }
   calls[0].reply()
   await one;await next()
   if(concurrent===1 && calls[1])calls[1].reply(.1)
   await two
   const current=b.view()
   const count=current.model.judge-priorUse
   const shown=earlier?calls[1]?.prompt.includes('还没完全消气'):calls[1]?.prompt.includes('SAFE_Q9')

   assert.deepEqual(commits,[1,2,3])
   assert.equal(b.llm.usage().used,calls.length)
   assert.ok(!calls[0].prompt.includes('SAFE_Q9'))
   assert.equal(initial,earlier)
   if(concurrent===1)assert.ok(!shown)
   if(concurrent===2 && shown)assert.equal(count,scenario==='disconnect'?0:1)
   assert.notEqual(b.experience.view('session-b')?.lingering?.kind,'excited')
 })
}

test('没有授权并行、群聊或首条尚未判读的同号重投，均不提前发送',async t=>{
  for(const [right,opt] of [['b',{parallelJudgeEnabled:false}],['onebot-group-42',{}],['a',{}]]){
    const f=await fixture(t,opt)
    const first=f.send('a','event')
    const second=f.send(right,'event')
    await next()
    assert.equal(f.calls.length,1)
    f.calls[0].reply()
    await first
    await next()
    if(f.calls[1])f.calls[1].reply()
    const other=await second
    assert.equal(f.calls.length,right==='a'?1:2)
    assert.equal(!!other.duplicate,right==='a')
  }
})

test('不能并行的中间一条享有剩余日限，后一窗不得插队',async t=>{
  const f=await fixture(t,{dailyLimit:2})
  const inputs=[f.send('one','队首'),f.send('bound-b','第二项'),f.send('third','第三项')]
  await next()
  assert.equal(f.calls.length,1)
  f.calls[0].reply()
  await inputs[0]
  await next()
  assert.equal(f.calls.length,2)
  f.calls[1].reply()
  await Promise.all(inputs)
  assert.match(f.calls[1].prompt,/第二项/)
  assert.deepEqual(f.commits,[1,2,3])
})

test('宿主回合被取消时，立刻停掉仍在等的语义工作且不提交',async t=>{
  const f=await fixture(t,{embedMode:'local',modelJudgeEnabled:false})
  f.brain.tunnel.plant('合成材料',{id:'synthetic',origin:'user',at:Date.now()})
  const begun=Promise.withResolvers(),waiting=Promise.withResolvers()
  f.brain.embedder.near=(_,{signal})=>{begun.resolve(signal);return waiting.promise}
  const frame=new AbortController()
  const input=f.send('window','a',{turnSignal:frame.signal})
  const signal=await begun.promise
  frame.abort()
  const stopped=signal.aborted
  waiting.resolve(null)
  assert.ok((await input).disabled)
  assert.equal(stopped,true)
  assert.equal(f.calls.length,0)
  assert.deepEqual(f.commits,[])
})

test('取消发生在等待并行判读之前不发模型请求，之后开启也不追认排队前的输入',async t=>{
  for(const aborted of [true,false]){
    const f=await fixture(t,{parallelJudgeEnabled:aborted})
    const first=f.send('first','a')
    const ctrl=new AbortController()
    const queued=f.send('other','b',{signal:ctrl.signal})
    if(aborted)ctrl.abort()
    else f.brain.config.parallelJudgeEnabled=true
    await next()
    assert.equal(f.calls.length,1)
    f.calls[0].reply()
    await first
    await next()
    if(!aborted)f.calls[1].reply()
    const result=await queued
    assert.equal(!!result.disabled,aborted)
    assert.equal(f.calls.length,aborted?1:2)
  }
})
