import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as next} from 'node:timers/promises'
import {EngineHost} from '../../panel/src/engine.js'
import {createNerve} from '../../panel/src/nerve.js'
import {createJudge} from '../src/emotion/judge.js'

async function setup(t, settings={}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'judge-permit-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    modelEnabled:true,modelJudgeEnabled:true,chatChannel:'custom',chatModel:'fixture',chatAutoConnect:false,
    chatApiEndpoint:'https://test.invalid/v1',embedMode:'off',speakEnabled:false,sleepEnabled:false,
    museEnabled:false,backupEnabled:false,...settings,
  }))
  const calls=[]
  const ok=content=>Response.json({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]})
  const host=new EngineHost({dataRoot,fetchFn:async(url,{signal,body})=>{
    assert.equal(new URL(url).hostname,'test.invalid')
    const prompt=JSON.parse(body).messages.at(-1).content
    if (prompt==='在吗？回一个字就行。') return ok('在')
    const gate=Promise.withResolvers()
    calls.push({signal,prompt,finish:(angry=true)=>gate.resolve(ok(JSON.stringify({
      feelings:angry?{怒:.9}:{喜:.1},nuances:angry?['火大']:[],about:'合成回执',
    })))})
    return gate.promise
  }})
  t.after(()=>{
    for (const c of calls) c.finish()
    host.stop()
    rmSync(dataRoot,{recursive:true,force:true})
  })
  await host.start()
  assert.equal(host.error,null)
  const b=host.brain
  b.saveSecret('main','fixture-only')
  assert.ok(await b.model.connect())
  const set=patch=>host.saveConfig(patch,{actor:'owner'})
  const send=(windowId,eventId,extra)=>b.receive({windowId,eventId,payload:'这张标签放哪儿',meaning:new Map(),...extra})
  return {b,set,send,calls,host}
}

async function nextPrompt(brain,calls,windowId,eventId) {
  const before=calls.length
  const pending=brain.receive({windowId,eventId,payload:'本轮请求 '+eventId,meaning:new Map()})
  await next()
  const call=calls[before]
  call?.finish(false)
  assert.ok((await pending).ok)
  assert.equal(calls.length,before+1)
  return call.prompt
}

test('同轮先撤回前一条原件再回复，不能用后来的回复带回撤回内容',async t=>{
  const {b,calls,send}=await setup(t)
  const options={turnSignal:new AbortController().signal,judged:{feelings:{}}}
  const first=await send('a','early',{...options,payload:'EARLY_PRIVATE_001'})
  const second=await send('a','later',{...options,payload:'LATER_PUBLIC_002'})
  assert.ok(b.memory.vault.withdraw(first.memoryId).ok)
  b.noteReply('ANSWER_WITH_EARLY_003',{windowId:'a',eventId:'delayed',excludeId:second.memoryId})
  b.endTurn('a')
  const prompt=await nextPrompt(b,calls,'a','latest')
  assert.match(prompt,/LATER_PUBLIC_002/)
  assert.doesNotMatch(prompt,/EARLY_PRIVATE_001|ANSWER_WITH_EARLY_003/)
})

for (const mode of ['normal','disabled','reopen','channel','restart','unwitnessed','withdraw']) {
  test('下一次判读只可发送仍然获准的原话与对应答复 '+mode,async t=>{
    const {b,set,send,calls,host}=await setup(t,{modelJudgeEnabled:mode!=='disabled'})
    const old=await send('a','before',{payload:'SYNTH_OLD_USER',judged:{feelings:{}},
      ...(mode==='unwitnessed'?{judgeAtEnqueue:null}:{})})
    if (mode==='disabled') set({modelJudgeEnabled:true})
    if (mode==='reopen') {set({modelJudgeEnabled:false});set({modelJudgeEnabled:true})}
    if (mode==='channel') {set({chatModel:'another'});assert.ok(await b.model.connect())}
    b.noteReply('SYNTH_OLD_ANSWER',{windowId:'a',eventId:'answer'})
    assert.equal(b.promptState('a').voice.turns,1)
    assert.ok(b.memory.get(old.memoryId).content.includes('SYNTH_OLD_USER'))
    b.endTurn('a')
    if(mode==='withdraw')b.memory.silence(old.memoryId)
    let live=b
    if(mode==='restart'){
      host.stop()
      const restored=new EngineHost({dataRoot:host.dataRoot,fetchFn:host.fetchFn})
      t.after(()=>restored.stop())
      await restored.start()
      live=restored.brain
      assert.ok(await live.model.connect())
    }
    const prompt=await nextPrompt(live,calls,'a','new')
    assert.equal(prompt.includes('SYNTH_OLD_USER'),mode==='normal')
    assert.equal(prompt.includes('SYNTH_OLD_ANSWER'),mode==='normal')
    assert.ok(prompt.includes('本轮请求 new'))
  })
}

test('授权前或撤权后的绑定不能带走旧原话，持续授权的绑定仍可参考',async t=>{
  const {b,send,calls}=await setup(t)
  const ticket=b.judgeInputPermit('a')
  b.config.privateSessionGroups=[['a','b']]
  await send('a','one',{payload:'PRIVATE_AT_ENQUEUE',judged:{feelings:{}},judgeAtEnqueue:ticket})
  b.endTurn('a')
  await send('a','two',{payload:'ALLOWED_WHILE_BOUND',judged:{feelings:{}}})
  b.endTurn('a')
  const bound=await nextPrompt(b,calls,'b','bound')
  assert.ok(bound.includes('ALLOWED_WHILE_BOUND'))
  assert.ok(!bound.includes('PRIVATE_AT_ENQUEUE'))
  b.endTurn('b')
  b.config.privateSessionGroups=[]
  assert.ok(!(await nextPrompt(b,calls,'b','apart')).includes('ALLOWED_WHILE_BOUND'))
})

test('过滤最近四句时不前补更早历史，混合许可的同轮答复也不外发',async t=>{
  const {b,send,calls}=await setup(t)
  await send('a','first',{payload:'EARLIER_FIFTH',judged:{feelings:{}}})
  b.endTurn('a')
  const turnSignal=new AbortController().signal
  for(let i=0;i<3;i++) await send('a','part-'+i,{turnSignal,payload:'PRIVATE_PART_'+i,
    judged:{feelings:{}},...(i<2?{judgeAtEnqueue:null}:{})})
  b.noteReply('MIXED_ANSWER',{windowId:'a',eventId:'mixed'})
  b.endTurn('a')
  const prompt=await nextPrompt(b,calls,'a','latest')
  assert.match(prompt,/PRIVATE_PART_2/)
  assert.doesNotMatch(prompt,/EARLIER_FIFTH|PRIVATE_PART_[01]|MIXED_ANSWER/)
})

for(const key of ['modelJudgeEnabled','feelEnabled','engineEnabled']) {
  test('已发送的判读关闭后重开仍不接纳，费用只记一次 '+key,async t=>{
    const {b,set,send,calls}=await setup(t)
    const input=send('a','first')
    await next()
    assert.equal(calls.length,1)
    set({[key]:false})
    set({[key]:true})
    calls[0].finish()
    assert.equal((await input).revision,1)
    assert.ok(calls[0].signal.aborted)
    assert.equal(b.status().model.judge,0)
    assert.equal(b.emotion.snapshot().dims.怒,0)
    assert.equal(b.llm.usage().used,1)
  })
}

for(const kind of ['disabled','reopened','redirected']) {
  test('排队的旧消息不向后授权的判读渠道发送 '+kind,async t=>{
    const {b,set,send,calls}=await setup(t,{modelJudgeEnabled:kind!=='disabled'})
    const holding=Promise.withResolvers()
    const first=send('a','one',{judged:holding.promise})
    const second=send('b','two')
    await next()
    if(kind==='reopened') set({modelJudgeEnabled:false})
    if(kind==='redirected'){
      set({chatModel:'another'})
      assert.ok(await b.model.connect())
    } else set({modelJudgeEnabled:true})
    holding.resolve({feelings:{}})
    await first
    await next()
    calls[0]?.finish()
    assert.equal((await second).revision,2)
    assert.equal(calls.length,0)
    assert.equal(b.llm.usage().used,0)
    const fresh=send('b','three')
    await next()
    assert.equal(calls.length,1)
    calls[0].finish(false)
    assert.equal((await fresh).revision,3)
  })
}

for(const kind of ['disable','switch','work','source']) {
  test('先收到判读后再等另一任务，提交前复查且不重发 '+kind,async t=>{
    const {b,set,send,calls}=await setup(t)
    const prior=await send('a','old',{payload:'合成材料 SAFE_001',judged:{feelings:{}}})
    b.endTurn('a')
    const old=b.view().model.judge
    const hold=Promise.withResolvers()
    const pending=send('a','current',{meaning:hold.promise})
    await next()
    assert.match(calls[0].prompt,/SAFE_001/)
    calls[0].finish()
    await next()
    if (kind==='source') b.memory.silence(prior.memoryId)
    if (kind==='disable') set({modelJudgeEnabled:false})
    if (kind==='switch') { set({chatModel:'new-channel'});assert.ok(await b.model.connect()) }
    if (kind==='work') set({workModeEnabled:true})
    hold.resolve(new Map())
    assert.equal((await pending).revision,2)
    assert.equal(b.view().model.judge,old)
    assert.equal(b.emotion.snapshot().dims.怒,0)
    assert.equal(calls.length,1)
    assert.equal(b.llm.usage().used,1)
  })
}

for(const parallel of [false,true]) {
  test('取消前已收到的判读不能成为下一轮缓存 '+parallel,async t=>{
    const {b,send,calls}=await setup(t,{parallelJudgeEnabled:parallel})
    const hold=Promise.withResolvers(),cancel=new AbortController()
    const front=parallel?send('a','one'):null
    const target=send('b','two',{turnSignal:cancel.signal,meaning:hold.promise})
    await next()
    const sent=parallel?2:1
    assert.equal(calls.length,sent)
    calls.at(-1).finish()
    await next()
    cancel.abort()
    hold.resolve(new Map())
    if(parallel){calls[0].finish(false);await front}
    assert.ok((await target).disabled)
    const retry=send('b','next')
    await next()
    calls[sent]?.finish(false)
    await retry
    assert.equal(calls.length,sent+1)
    assert.equal(b.llm.usage().used,sent+1)
    assert.equal(b.emotion.snapshot().dims.怒,0)
  })
}

test('清掉作用域后，尚未提交的判读不得重新写回，其他窗口不受影响',async()=>{
  for(const target of ['same','other','all']) {
    let calls=0,publish
    const judge=createJudge({ask:async()=>JSON.stringify({feelings:{喜:++calls/10}})})
    await judge('合成', {scope:'same',deferCache:fn=>{publish=fn}})
    if (target==='all') judge.clear()
    else judge.clear(target)
    publish()
    const again=await judge('合成',{scope:'same'})
    assert.equal(calls,target==='other'?1:2)
    assert.equal(again.feelings.喜,calls/10)
  }
})

test('已提交的同窗同判读输入仍能命中，不因延迟缓存而多扣',async t=>{
  const {b,send,calls}=await setup(t)
  for(let i=0;i<7;i++){
    const pending=send('same',String(i))
    await next()
    calls.at(-1)?.finish(false)
    assert.equal((await pending).revision,i+1)
    b.endTurn('same')
  }
  assert.equal(calls.length,5)
  assert.equal(b.llm.usage().used,5)
  assert.equal(b.view().model.judge,7)
})

test('旧宿主连续投递两条原件都提交，工具权限只留给后者',async t=>{
  const {b,calls,host}=await setup(t)
  const nerve=createNerve({ctx:{},brain:b,route:host.nerveRoute})
  t.after(()=>nerve.stop())
  const sid='web:fast'
  const send=id=>nerve.handleEvent(sid,{type:'user/message',data:{role:'user',id,source:{kind:'user'},content:'第'+id+'条'}})
  const first=send('one')
  await next()
  assert.equal(calls.length,1)
  const second=send('two')
  calls[0].finish(false)
  await first
  await next()
  assert.equal(b.view().revision,1)
  assert.equal(b.claimSearch(sid).ok,false)
  assert.equal(calls.length,2)
  calls[1].finish(false)
  await second
  assert.equal(b.view().revision,2)
  assert.ok(b.claimSearch(sid).ok)
  assert.deepEqual(b.store.prepare('SELECT memory_id AS id FROM experiences ORDER BY revision').all()
    .map(row=>b.memory.get(row.id).content),['[web:fast] 第one条','[web:fast] 第two条'])
})

test('旧宿主只有消息事件时也尊重已见证的入件禁令',async t=>{
  const {b,calls,host}=await setup(t)
  const nerve=createNerve({ctx:{},brain:b,route:host.nerveRoute})
  t.after(()=>nerve.stop())
  const msg={id:'history-input',role:'user',source:{kind:'user'},content:'这条入件只有历史记录'}
  const session={id:'web:old',snapshotEvents:()=>[{type:'agent/inbox/spliced',data:{inserted:[msg]}}]}
  const pending=nerve.handleEvent(session,{type:'user/message',data:msg})
  await next()
  calls[0]?.finish(false)
  await pending
  assert.equal(calls.length,0)
  assert.equal(b.view().revision,1)
})

test('真人入队先中断在途随笔，不等取件，不重试或落页',async t=>{
  const {b,calls,host}=await setup(t,{creativeNotesEnabled:true,museEnabled:true})
  const nerve=createNerve({ctx:{},brain:b,route:host.nerveRoute})
  t.after(()=>nerve.stop())
  const page=b.writeEssay('pending_essay_test_01')
  await next()
  assert.equal(calls.length,1)
  const inserted=[{id:'fresh',role:'user',source:{kind:'user'},content:'收件测试'}]
  await nerve.handleEvent('web:fresh',{type:'agent/inbox/spliced',data:{inserted}})
  assert.equal(calls[0].signal.aborted,true)
  calls[0].finish(false)
  assert.deepEqual(await page,{ok:false,reason:'cancelled'})
  assert.equal(b.notebook.count(),0)
  assert.equal(b.view().revision,0)
  assert.equal(calls.length,1)
})

for(const mode of ['normal','legacy','disabled','reopen','channel','history','evicted','reinsert','reinsert-history','reinsert-restart']) {
  test('宿主入件到预检之间的判读许可 '+mode,async t=>{
    const {b,set,calls,host}=await setup(t,{modelJudgeEnabled:mode!=='disabled' && !mode.startsWith('reinsert')})
    const hooks={}
    const ctx={on(name,fn){hooks[name]=fn;return ()=>delete hooks[name]},agents:{list:()=>[]}}
    const nerve=createNerve({ctx,brain:b,route:host.nerveRoute})
    nerve.start()
    t.after(()=>nerve.stop())
    const msg={id:'opaque-1',role:'user',source:{kind:'user'},content:[{type:'text',text:'合成入件材料'}]}
    const event={type:'agent/inbox/spliced',data:{inserted:[msg]}}
    const session={id:'web:synthetic'}
    if(mode==='history')session.snapshotEvents=()=>[event]
    const events=[event]
    if(mode==='reinsert-history'||mode==='reinsert-restart') session.snapshotEvents=()=>events
    if(!['history','legacy','reinsert-restart'].includes(mode)) await nerve.handleEvent(session,event)
    if(['evicted','reinsert','reinsert-history'].includes(mode)){
      const inserted=Array.from({length:513},(_,i)=>({...msg,id:'other-'+i}))
      const busy={type:'agent/inbox/spliced',data:{inserted}}
      events.push(busy)
      await nerve.handleEvent(session,busy)
    }
    if(mode.startsWith('reinsert')) {
      set({modelJudgeEnabled:true})
      const replay={type:'agent/inbox/spliced',data:{inserted:[{...msg}]}}
      events.push(replay)
      await nerve.handleEvent(session,replay)
    }
    if(mode==='reopen') set({modelJudgeEnabled:false})
    if(mode==='reopen'||mode==='disabled') set({modelJudgeEnabled:true})
    if(mode==='channel'){set({chatModel:'replacement'});assert.ok(await b.model.connect())}
    await nerve.handleEvent(session,{type:'turn/start',data:{turn:1}})
    const admitted=hooks['agent/pre-step']({agent:{session},turn:1,messages:[msg]},
      ()=>({kind:'enter',messages:[{...msg}]}))
    await next()
    calls[0]?.finish(false)
    assert.deepEqual((await admitted).messages,[msg])
    const expected=Number(mode==='legacy'||mode==='normal')
    assert.equal(calls.length,expected)
    assert.equal(b.llm.usage().used,expected)
    assert.equal(b.view().revision,1)
  })
}
