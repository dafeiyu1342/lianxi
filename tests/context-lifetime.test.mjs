// 纯传输和轮次边界检查。假服务只计次数，无记忆库、向量候选或外部请求。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEmbedder } from '../engine/src/memory/embed.js'
import { createSection } from '../panel/src/cognition.js'

function transport() {
  let calls=0, credential='fixture-key', reject=false
  const embedder=createEmbedder({mode:'cloud',endpoint:'https://embedding.invalid/v1',model:'fixture',
    getApiKey:()=>credential,dimensions:64,fetchFn:async()=>{
      calls++
      if (reject) return Response.json({data:[]})
      return Response.json({data:[{embedding:Array(64).fill(.1)}]})
    }})
  return {embedder,calls:()=>calls,rotate(){credential='rotated-key'},setReject(value){reject=value}}
}

test('一次收件与一次回复预取共用成功编码，换输入、凭据、撤销和失败均不得借用',async()=>{
  for (const kind of ['same','separate','changed','rotate','forget','failure','cancel','no-key']) {
    const f=transport()
    const ticket=kind==='no-key'?undefined:{}
    const signal=kind==='cancel'?AbortSignal.abort():undefined
    f.setReject(kind==='failure')
    const got=await f.embedder.near('synthetic input',{signal,prepare:ticket})
    if (kind==='failure'||kind==='cancel') assert.equal(got,null)
    else assert.deepEqual(got,new Map())
    if (kind==='rotate') f.rotate()
    if (kind==='forget') f.embedder.forget(['synthetic'])
    f.setReject(false)
    const text=kind==='changed'?'new input':'synthetic input'
    const reuse=kind==='separate'?{}:ticket
    assert.deepEqual(await f.embedder.near(text,{reuse}),new Map())
    assert.equal(f.calls(),kind==='same'||kind==='cancel'?1:2,kind)
    if (kind==='separate') {
      await f.embedder.near(text,{reuse:ticket})
      assert.equal(f.calls(),2,'其他输入不能消耗本次授权')
    }
    const previous=f.calls()
    await f.embedder.near(text,{reuse:ticket})
    assert.equal(f.calls(),previous+1,'不可在第三次调用重用 '+kind)
  }
})

test('确有宿主回合的工具续步超过 30 秒仍按当时状态渲染，中断后与旧宿主保留过期保护',async t=>{
  let at=1000
  t.mock.method(Date,'now',()=>at)
  const presented=[]
  const cognition={prime:async()=>{},renderBrief:()=>'',renderMood:({windowId})=>{
    presented.push(windowId)
    return '此刻的心境'+at
  }}
  const sec=createSection({cognition})
  const active=new AbortController()
  const step=new AbortController()
  await sec.prime('a','fixture','id-a',step.signal,active.signal)
  await sec.prime('b','fixture','id-b')
  await sec.prime('c','fixture',undefined,step.signal,active.signal)
  assert.match(sec.render('a'),/1000/)
  at+=31000
  assert.equal(sec.render('a',new AbortController().signal),'')
  assert.equal(sec.render('a'),'')
  assert.match(sec.render('a',step.signal),/32000/)
  assert.equal(sec.render('b'),'')
  assert.equal(sec.render('c'),'')
  active.abort()
  assert.equal(sec.render('a',step.signal),'')
  assert.deepEqual(presented,['a','a'])
})

test('编码与复用采用本次实际发出的同一份凭据，切换后不串用',async()=>{
  const requests=[]
  let identity='first'
  const embedder=createEmbedder({
    mode:'cloud',model:'fixture',getApiKey:()=>identity,dimensions:64,endpoint:'https://embedding.invalid/v1',
    fetchFn:async (_url,options)=>{
      requests.push(new Headers(options.headers).get('authorization'))
      return Response.json({data:[{embedding:Array(64).fill(.1)}]})
    },
  })
  const ticket={}
  const pending=embedder.near('same',{prepare:ticket})
  identity='second'
  await pending
  identity='first'
  await embedder.near('same',{reuse:ticket})
  assert.equal(requests.at(-1),'Bearer first')
  assert.equal(requests.length,requests[0]==='Bearer first'?1:2)
})

test('同轮同签名冻结 Mood 防心跳衰减漂移，经历或配置变化时立即重算',async()=>{
  let revision=1
  let moodLevel='明显'
  const cfg={liveMoodEnabled:true,feelEnabled:true,workModeEnabled:false,emotionExpression:'vivid',engineEnabled:true}
  let calls=0
  const cognition={
    prime:async()=>{},
    renderBrief:()=>'',
    moodKey:()=>JSON.stringify([revision,cfg.liveMoodEnabled,cfg.feelEnabled,cfg.workModeEnabled,cfg.emotionExpression,cfg.engineEnabled]),
    renderMood:()=>{ calls++; return `此刻：怒(${moodLevel})。` },
  }
  const sec=createSection({cognition,config:cfg})
  const step=new AbortController()
  const life=new AbortController()
  await sec.prime('priv-1','测试消息','m1',step.signal,life.signal)
  const r0=sec.render('priv-1',step.signal)
  moodLevel='微弱' // 模拟心跳衰减跨阈值，但 revision 与配置未变
  const r1=sec.render('priv-1',step.signal)
  assert.equal(r1,r0,'同轮同签名应复用首次 Mood')
  assert.equal(calls,1)
  revision=2 // 有新经历立即重算
  const r2=sec.render('priv-1',step.signal)
  assert.match(r2,/微弱/)
  assert.equal(calls,2)
  moodLevel='很强'
  cfg.emotionExpression='restrained' // 配置变化立即重算
  const r3=sec.render('priv-1',step.signal)
  assert.match(r3,/很强/)
  assert.equal(calls,3)
  // 换轮或新 frame 立即重算
  moodLevel='平静'
  const otherFrame=new AbortController()
  const r4=sec.render('priv-1',otherFrame.signal)
  assert.match(r4,/平静/)
  assert.equal(calls,4)
})

test('真实 createCognition moodKey 在解绑、休眠/叫醒清余韵与 TTL 过期后自动打破 moodCache 冻结',async()=>{
  const {mkdtempSync,rmSync,writeFileSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {createBrain}=await import('../engine/src/core/brain.js')
  const dir=mkdtempSync(join(tmpdir(),'lianxi-mood-freeze-'))
  writeFileSync(join(dir,'config.json'),JSON.stringify({
    modelEnabled:false,embedMode:'off',backupEnabled:false,sleepEnabled:false,speakEnabled:false,
    liveMoodEnabled:true,feelEnabled:true,emotionExpression:'vivid',workModeEnabled:false,
    privateSessionGroups:[['priv-A','priv-B']],
  }))
  let now=Date.UTC(2026,6,1,12,0,0)
  const brain=createBrain({dataRoot:dir,now:()=>now})
  try {
    await brain.receive({windowId:'priv-A',eventId:'a1',payload:'你去陪别人吧，我吃醋了'})
    const sec=createSection({cognition:brain.cognition,config:brain.config})
    const stepB=new AbortController()
    const lifeB=new AbortController()
    await sec.prime('priv-B','帮我写段代码','b1',stepB.signal,lifeB.signal)
    assert.match(sec.render('priv-B',stepB.signal),/吃醋/)
    // 解绑立刻清除 priv-B 上的跨窗余韵
    brain.config.privateSessionGroups=[]
    assert.doesNotMatch(sec.render('priv-B',stepB.signal),/吃醋/)

    // 同一 priv-A 上入睡与叫醒清余韵立刻刷新
    const stepA=new AbortController()
    const lifeA=new AbortController()
    await sec.prime('priv-A','好吧','a2',stepA.signal,lifeA.signal)
    assert.match(sec.render('priv-A',stepA.signal),/吃醋/)
    brain.forceAsleep()
    assert.match(sec.render('priv-A',stepA.signal),/刚睡醒迷糊/)
    brain.wakeUp()
    assert.doesNotMatch(sec.render('priv-A',stepA.signal),/还在吃醋别扭/)
  } finally {
    brain.store.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('Mood 静态规则注册到 lianxi:cognition-rules 后动态端传 includeTail:false，无 section 或 dispose 后恢复 true 且不复用旧缓存',async()=>{
  const seen=[]
  let moodText='此刻：怒(明显)。冷脸带刺。'
  const cognition={
    briefRules:'Rules line.',
    moodRules:'If Mood appears: convey via tone, never recite state words, no customer-service clichés.',
    prime:async()=>{},
    renderBrief:()=>'',
    moodKey:()=>JSON.stringify([1,true,true,false,'vivid',true]),
    renderMood:(opts)=>{ seen.push(opts.includeTail); return opts.includeTail===false ? moodText : moodText+'按真脾气直说。' },
  }
  const sec=createSection({cognition,config:{liveMoodEnabled:true,engineEnabled:true}})
  const step=new AbortController()
  const life=new AbortController()
  // 未注册前必须保持默认 includeTail（不传 false）
  await sec.prime('p1','hi','m1',step.signal,life.signal)
  assert.match(sec.render('p1',step.signal),/按真脾气直说/)
  assert.equal(seen.at(-1),undefined)

  // 无 service.section 的老宿主不得省略 tail
  const legacyDispose=sec.register({systemPrompt:{context:()=>()=>{},refreshContext:()=>{}}})
  assert.match(sec.render('p1',step.signal),/按真脾气直说/)
  assert.equal(seen.at(-1),undefined)
  await legacyDispose()

  // 正常注册静态规则段后（不增段落名，合并到 lianxi:cognition-rules），动态端传 includeTail:false
  const sections=[]
  const dispose=sec.register({systemPrompt:{
    section:(s)=>{ sections.push(s); return ()=>{} },
    context:(s)=>{ sections.push(s); return ()=>{} },
    refreshContext:()=>{},
  }})
  const rulesSec=sections.find(s=>s.name==='lianxi:cognition-rules')
  assert.equal(sections.length,2,'不增加新 section 名')
  assert.equal(rulesSec.text,cognition.briefRules+'\n'+cognition.moodRules)
  await sec.prime('p1','hi','m1',step.signal,life.signal)
  const slim=sec.render('p1',step.signal)
  assert.doesNotMatch(slim,/按真脾气直说/)
  assert.equal(seen.at(-1),false)

  // 同一个已预取 entry 在未卸载情况下由另一 register() 覆盖成无 section 老宿主时，moodCache 必须因 staticTail 变化重算
  const legacy2=sec.register({systemPrompt:{context:()=>()=>{},refreshContext:()=>{}}})
  assert.match(sec.render('p1',step.signal),/按真脾气直说/)
  assert.equal(seen.at(-1),undefined)
  await legacy2()

  // dispose 后恢复默认 includeTail 且不得复用旧 moodCache
  await dispose()
  await sec.prime('p1','hi2','m2',step.signal,life.signal)
  assert.match(sec.render('p1',step.signal),/按真脾气直说/)
  assert.equal(seen.at(-1),undefined)

  // 重复 register(ctx1) -> register(ctx2) -> await d1()：d1 不得误清 ctx2 的 staticMoodRules
  const d1=sec.register({systemPrompt:{section:()=>()=>{},context:()=>()=>{},refreshContext:()=>{}}})
  const d2=sec.register({systemPrompt:{section:()=>()=>{},context:()=>()=>{},refreshContext:()=>{}}})
  await d1()
  await sec.prime('p1','hi3','m3',step.signal,life.signal)
  assert.doesNotMatch(sec.render('p1',step.signal),/按真脾气直说/,'d1 不得误清仍存活的 ctx2 staticMoodRules')
  assert.equal(seen.at(-1),false)
  await d2()

  // 宿主 service.section 返 null 时不得置 staticMoodRules=true（防止丢尾）
  const dNull=sec.register({systemPrompt:{section:()=>null,context:()=>()=>{},refreshContext:()=>{}}})
  await sec.prime('p1','hi4','m4',step.signal,life.signal)
  assert.match(sec.render('p1',step.signal),/按真脾气直说/,'section 返回 null 时不得省略尾句')
  assert.equal(seen.at(-1),undefined)
  await dNull()
})

test('单次参考在发出前复查同轮授权，撤权、换轮和卸载后不计交付', async () => {
  const {preparing,requestBrief}=await import('../integrations/dsh/lianxi-request.mjs')
  for (const mode of ['ok','withdraw','abort','replace','dispose','disposing','profile','temporary','changed','disabled']) {
    let grant='SYN', delivered=0, dynamic
    const life=new AbortController(), step=new AbortController()
    const config={engineEnabled:true,selfEvolutionEnabled:true}
    const sec=createSection({config,cognition:{
      prime:async()=>{},renderBrief:()=>grant,
      isProfileRequest:()=>mode==='profile',
      isArchiveRequest:()=>mode==='temporary',
    },profileHint:()=>grant,skillHint:(_id,offer)=>{
      offer?.(()=>delivered++)
      return 'cue'
    }})
    const fiber = {uid:0}
    const stop=sec.register({fiber,systemPrompt:{context(def){dynamic=def.text;return ()=>{}},refreshContext(){}}})
    const ctx={session:'a',signal:step.signal}
    dynamic({...ctx,lianxiRequest:preparing})
    await sec.prime('a','fixture','a1',step.signal,life.signal)
    const req=requestBrief('a',{signal:step.signal,turn:1})
    dynamic({...ctx,lianxiRequest:req.slot})
    assert.equal(delivered,0)
    if (mode==='replace') sec.note('a','fixture','a2')
    if (mode==='abort' || mode==='temporary') life.abort()
    if (mode==='dispose') await stop()
    if (mode==='disposing') fiber.uid=null
    if (mode==='profile' || mode==='withdraw') grant=''
    if (mode==='changed') grant='OTHER'
    if (mode==='disabled') config.engineEnabled=false
    const messages=req.project([])
    assert.equal(messages.length,mode==='ok'?1:0,mode)
    if (mode==='ok') assert.match(messages[0].content[0].text,/SYN/)
    req.project([])
    assert.equal(delivered,mode==='ok'?1:0,mode)
    if (mode!=='dispose') await stop()
  }
})

test('档案和查档不可沿用同窗另一个回合的准备信号',async()=>{
  const {preparing,requestBrief}=await import('../panel/src/lianxi-request.mjs')
  for(const profile of [false,true]){
    let render
    const live=new AbortController(),first=new AbortController(),later=new AbortController()
    const section=createSection({cognition:{
      prime:async()=>{},renderBrief:()=> 'ARCHIVE',isProfileRequest:()=>profile,isArchiveRequest:()=>true,
    },profileHint:()=> 'PROFILE'})
    const dispose=section.register({systemPrompt:{context(def){render=def.text;return ()=>{}},refreshContext(){}}})
    render({session:'a',signal:first.signal,lianxiRequest:preparing})
    await section.prime('a','查档','event',first.signal,live.signal)
    for (const {signal} of [first,later]) {
      render({session:'a',signal,lianxiRequest:preparing})
      const brief=requestBrief('a',{signal})
      render({session:'a',signal,lianxiRequest:brief.slot})
      assert.equal(brief.project([]).length,signal===first.signal?1:0)
    }
    await dispose()
  }
})

test('不接管未知请求实现，也不把临时参考退回持久快照',async()=>{
  let dynamic
  const agent={session:{id:'a'},buildRequest(){throw Error('未调用')}}
  const original=agent.buildRequest
  const sec=createSection({cognition:{prime:async()=>{},renderBrief:()=> 'PRIVATE'}})
  const dispose=sec.register({agents:{list:()=>[agent]},on:()=>()=>{},
    systemPrompt:{context(def){dynamic=def.text;return ()=>{}},refreshContext(){}}})
  sec.note('a','fixture','event')
  assert.equal(dynamic({session:agent.session,agent,signal:new AbortController().signal}),'')
  assert.equal(agent.buildRequest,original)
  await dispose()
  assert.equal(agent.buildRequest,original)
})
