// 只记录合成请求的去向及次数，不评测召回，也不调外部模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as next} from 'node:timers/promises'
import {EngineHost} from '../../panel/src/engine.js'
import {createNerve} from '../../panel/src/nerve.js'
import {createSection} from '../../panel/src/cognition.js'

async function setup(t,mode='cloud'){
  const dataRoot=mkdtempSync(join(tmpdir(),'embed-permit-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:false,modelJudgeEnabled:false,
    embedApiEndpoint:'https://fixture.invalid/v1',embedModel:'fixture',embedMode:mode,
    chatAutoConnect:false,museEnabled:false,speakEnabled:false,sleepEnabled:false,backupEnabled:false}))
  const calls=[],hooks={}
  let intercept
  const host=new EngineHost({dataRoot,fetchFn:async(url,{body,signal})=>{
    assert.equal(new URL(url).hostname,'fixture.invalid')
    const {input}=JSON.parse(body)
    const call={signal,input}
    calls.push(call)
    if (intercept) await intercept(call)
    return Response.json({data:input.map((_,index)=>({index,embedding:[.6,.8]}))})
  }})
  await host.start()
  assert.equal(host.error,null)
  const b=host.brain
  const key=()=>host.writeNamedSecret('embed','stand-in-key-B')
  host.writeNamedSecret('embed','stand-in-key-A')
  b.tunnel.plant('合成占位',{id:'fixture'})
  const section=createSection({cognition:b.cognition,config:b.config})
  const ctx={on(name,fn){hooks[name]=fn;return ()=>delete hooks[name]},agents:{list:()=>[]}}
  const nerve=createNerve({ctx,brain:b,section,route:host.nerveRoute})
  nerve.start()
  t.after(()=>{nerve.stop();host.stop();rmSync(dataRoot,{recursive:true,force:true})})
  const set=patch=>host.saveConfig(patch,{actor:'owner'})
  const session={id:'synthetic-panel'}
  const msg={role:'user',id:'receipt',source:{kind:'user'},content:[{type:'text',text:'SYNTHETIC_TURN_42'}]}
  const insert=()=>nerve.handleEvent(session,{type:'agent/inbox/spliced',data:{inserted:[msg]}})
  async function admit(){
    await nerve.handleEvent(session,{type:'turn/start',data:{turn:1}})
    const result=await hooks['agent/pre-step']({agent:{session},turn:1,messages:[msg]},
      ()=>({kind:'enter',messages:[{...msg}]}))
    assert.deepEqual(result.messages,[msg])
    assert.equal(b.view().revision,1)
    await next()
  }
  return {b,calls,insert,admit,key,set,hold:fn=>{intercept=fn}}
}

for(const mode of ['normal','off','late','cycle','model','endpoint','secret','judge']){
  test('云向量对收件、预取和新增索引共用相同许可 '+mode,async t=>{
    const {calls,insert,admit,key,set}=await setup(t,['off','late'].includes(mode)?'off':'cloud')
    await insert()
    if(mode==='cycle')set({embedMode:'off'})
    if(['late','cycle'].includes(mode))set({embedMode:'cloud'})
    if(mode==='model')set({embedModel:'replacement'})
    if(mode==='endpoint')set({embedApiEndpoint:'https://fixture.invalid/v2'})
    if(mode==='secret')key()
    if(mode==='judge')set({modelJudgeEnabled:true})
    await admit()
    const expected=['normal','judge'].includes(mode)?2:0
    assert.equal(calls.length,expected)
    assert.equal(calls.filter(c=>c.input.some(s=>s.includes('[synthetic-panel]'))).length,expected/2)
  })
}

test('原来关闭的向量不因脑内排队或等待判读时开启而外发',async t=>{
  const {b,calls,set}=await setup(t,'off')
  const pending=Promise.withResolvers()
  const a=b.receive({windowId:'a',eventId:'a',payload:'OLD_A',judged:pending.promise})
  const c=b.receive({windowId:'b',eventId:'b',payload:'OLD_B'})
  await next()
  set({embedMode:'cloud'})
  pending.resolve({feelings:{}})
  const [first,second]=await Promise.all([a,c])
  assert.ok(first.ok && second.ok)
  await b.cognition.prime('OLD_B',{windowId:'b',excludeId:second.memoryId})
  await next()
  assert.equal(calls.length,0)
  assert.ok((await b.receive({windowId:'c',eventId:'c',payload:'NEW_C'})).ok)
  await next()
  assert.equal(calls.length,2)
})

for(const phase of ['input','prime','index']){
  test('云端密钥切换立即取消在途请求且不向新密钥补发 '+phase,async t=>{
    const {b,calls,key,hold}=await setup(t)
    const seen=Promise.withResolvers(),release=Promise.withResolvers()
    hold(c=>{seen.resolve(c);return release.promise})
    const text='CHECK_TURN_42'
    const pending=b.receive({windowId:'fixture',eventId:'e',payload:text,...(phase!=='input'?{meaning:new Map()}: {})})
    if(phase==='prime'){
      const r=await pending
      const first=await seen.promise
      release.resolve()
      await next()
      assert.ok(first.input.some(v=>v.includes('[fixture]')))
      const second=Promise.withResolvers(),finish=Promise.withResolvers()
      hold(c=>{second.resolve(c);return finish.promise})
      const job=b.cognition.prime(text,{windowId:'fixture',excludeId:r.memoryId})
      const current=await second.promise
      key()
      const stopped=current.signal.aborted
      finish.resolve()
      await job
      assert.equal(stopped,true)
      assert.equal(calls.length,2)
    }else{
      const current=await seen.promise
      key()
      const stopped=current.signal.aborted
      release.resolve()
      await pending
      await next()
      assert.equal(stopped,true)
      assert.equal(calls.length,1)
    }
  })
}

test('已排队的旧增量索引不能借用新密钥，独立建库仍按当前授权执行',async t=>{
  const {b,calls,key,hold}=await setup(t)
  const started=Promise.withResolvers(),release=Promise.withResolvers()
  hold(c=>{started.resolve(c);return release.promise})
  await b.receive({windowId:'a',eventId:'old-a',payload:'QUEUE_A',meaning:new Map()})
  const first=await started.promise
  const pending=await b.receive({windowId:'b',eventId:'old-b',payload:'QUEUE_B',meaning:new Map()})
  assert.equal(calls.length,1)
  key()
  const stopped=first.signal.aborted
  release.resolve()
  await next(); await next()
  assert.equal(stopped,true)
  assert.equal(calls.length,1)
  const {id,content}=b.memory.get(pending.memoryId)
  assert.equal(await b.learn.buildIndex([{id,content}]),1)
  assert.equal(calls.length,2)
  assert.ok(calls[1].input[0].includes('QUEUE_B'))
})

test('更改无关配置不使当轮授权失效，取消收件不补索引',async t=>{
  const {b,calls,set,hold}=await setup(t)
  const permit=b.embedInputPermit()
  set({modelJudgeEnabled:true,embedFloor:.7})
  assert.equal(b.embedInputPermit(),permit)
  const entered=Promise.withResolvers(),finish=Promise.withResolvers()
  hold(c=>{entered.resolve(c);return finish.promise})
  const turn=new AbortController()
  const pending=b.receive({windowId:'turn',eventId:'cancel',payload:'NOT_SAVED',turnSignal:turn.signal})
  const current=await entered.promise
  turn.abort()
  const stopped=current.signal.aborted
  finish.resolve()
  assert.equal((await pending).disabled,true)
  assert.equal(stopped,true)
  await next()
  assert.equal(calls.length,1)
  assert.equal(b.view().revision,0)
})
