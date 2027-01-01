import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../engine/src/core/brain.js'
import * as configModule from '../engine/src/core/config.js'
import { EngineHost } from '../panel/src/engine.js'
import { apply } from '../panel/src/index.js'
import { createSection } from '../panel/src/cognition.js'
import { invokeJson,TEST_OWNER } from '../panel/test/mock-http.mjs'

function scratch(t,patch={}) {
  const root=mkdtempSync(join(tmpdir(),'lianxi-authorship-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  writeFileSync(join(root,'config.json'),JSON.stringify({
    modelEnabled:false,modelJudgeEnabled:false,feelEnabled:false,embedMode:'off',localDrawingEnabled:false,
    timezone:'UTC',sleepEnabled:false,backupEnabled:false,speakEnabled:false,...patch,
  }))
  return root
}

test('随笔及自主采纳分别授权，主人可调整独立日额，非法值没有写入',async t=>{
  const dataRoot=scratch(t),routes=new Map(),effects=[]
  await apply({
    webServer:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}},
    tools:{register(){return ()=>{}}},on(){return ()=>{}},agents:{list:()=>[]},
    systemPrompt:{section(){return ()=>{}}},
    effect(fn){const off=fn();if(off)effects.push(off)},
  },{dataRoot})
  t.after(async()=>{for(const off of effects.reverse())await off()})
  const path='/api/lianxi/config'
  const config=(patch,peer=TEST_OWNER)=>invokeJson(routes.get(path),new Request('http://127.0.0.1'+path,
    patch?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({patch})}:{}),peer)
  const initial=(await config()).body.config
  assert.equal(initial.autoEssayEnabled,false)
  assert.equal(initial.skillAutoAdoptEnabled,false)
  assert.equal(initial.skillDailyLimit,30)
  for(const patch of [{skillAutoAdoptEnabled:true},{skillDailyLimit:50},{autoEssayEnabled:true}]) {
    assert.equal((await config(patch,{principal:{kind:'member'}})).status,403)
  }
  for(const value of [null,'10',true,-1,3.5,301])assert.equal((await config({skillDailyLimit:value})).status,400)
  for(const key of ['autoEssayEnabled','skillAutoAdoptEnabled'])assert.equal((await config({[key]:1})).status,400)
  assert.equal((await config({skillDailyLimit:0})).body.config.skillDailyLimit,0)
  const saved=await config({skillDailyLimit:300,skillAutoAdoptEnabled:true,autoEssayEnabled:true})
  assert.equal(saved.status,200)
  const after=(await config()).body.config
  assert.deepEqual([after.skillDailyLimit,after.skillAutoAdoptEnabled,after.autoEssayEnabled],[300,true,true])
  assert.equal(after.dailyLimit,initial.dailyLimit)
  assert.equal(after.selfEvolutionEnabled,false)
})

test('走神心跳用一次现有模型额度写署名随笔，关掉授权时保持安静',async t=>{
  let time=Date.UTC(2026,5,1,12)
  const calls=[]
  const dataRoot=scratch(t,{modelEnabled:true,chatApiEndpoint:'https://local.invalid/v1',chatModel:'fixture',museEnabled:true})
  const brain=createBrain({dataRoot,now:()=>time,chatFetch:async(_,init)=>{
    const q=JSON.parse(init.body)
    calls.push(q.messages)
    const content=calls.length===1?'在':JSON.stringify({title:'夜风',text:'我想把雨声收进小小的琉璃瓶，给明天的清晨听。'})
    return Response.json({choices:[{message:{content},finish_reason:'stop'}]})
  }})
  t.after(()=>{brain.studio.close();brain.store.close()})
  brain.saveSecret('main',randomUUID())
  assert.ok(await brain.model.connect())
  brain.notebook.write('旧页不出站')
  brain.loop.tick=()=>({state:'awake',reason:'urge',action:{type:'muse'}})
  time+=25*60000
  await brain.tickAll()
  assert.equal(calls.length,1)
  assert.equal(brain.notebook.count(),1)
  brain.config.autoEssayEnabled=true
  time+=60000
  await brain.tickAll()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(calls.length,2)
  assert.doesNotMatch(JSON.stringify(calls[1]),/旧页不出站/)
  assert.equal(brain.notebook.read('n2').source,'lianxi')
  assert.equal(brain.notebook.read('n2').title,'夜风')
  time+=60000
  await brain.tickAll()
  assert.equal(calls.length,2)
  assert.equal(brain.llm.usage().buckets.muse.used,1)
  assert.equal(brain.skillEvolution.overview(TEST_OWNER).state.enabled,false)
})

test('技能只在原窗续办，全局方法按当前私聊的问题触发，切换模式使旧轮失效，撤回不耗额度',async t=>{
  const dataRoot=scratch(t,{selfEvolutionEnabled:true,skillAutoAdoptEnabled:true,skillDailyLimit:2})
  const brain=createBrain({dataRoot})
  t.after(()=>{brain.studio.close();brain.store.close()})
  const a='test-one',b='test-two'
  const api=brain.skillEvolution
  const send=(sid,payload)=>brain.receive({windowId:sid,payload,eventId:randomUUID()})
  const state=()=>api.overview(TEST_OWNER).state
  for(let i=0;i<3;i++) {
    const r=await send(a,'第'+i+'次，哪个方向？')
    brain.noteReply('左侧有路标。\n结论：向左。',{windowId:a,eventId:randomUUID(),excludeId:r.memoryId})
    brain.endTurn(a)
    await send(a,'你的回答太绕了，先说结论。')
    brain.endTurn(a)
  }
  assert.equal(state().items[0].state,'drafted')
  assert.equal(state().quota.used,2)
  brain.config.skillDailyLimit=4
  await send(b,'原窗以外')
  assert.equal(state().items[0].state,'drafted')
  await send(a,'再回答一次吧')
  const approved=state().items[0]
  assert.equal(approved.adoptedBy,'engine')
  assert.equal(approved.active,true)
  assert.equal(state().quota.used,4)
  const section=createSection({config:brain.config,cognition:{renderBrief:()=>''},skillHint:brain.skillHint})
  for (const sid of [a,b]) section.note(sid,'私有示例')
  assert.match(section.render(a),/有明确结论时先说结论/)
  assert.doesNotMatch(section.render(a),/SKILL|私有示例|你的回答太绕了/)
  assert.equal(section.render(b),'')
  brain.config.workModeEnabled=true
  brain.resetSkillReview()
  assert.equal(section.render(a),'')
  await send(b,'再回答一次吧')
  assert.match(section.render(b),/有明确结论时先说结论/)
  assert.doesNotMatch(section.render(b),/私有示例|你的回答太绕了|左侧有路标/)
  brain.config.workModeEnabled=false
  brain.resetSkillReview()
  assert.equal(section.render(b),'')
  brain.endTurn(a)
  assert.equal(section.render(a),'')
  await send(a,'再问一次')
  assert.match(section.render(a),/保留依据/)
  brain.config.skillDailyLimit=0
  const result=api.act({action:'rollback',id:approved.id,revision:approved.revision,confirmed:true},TEST_OWNER)
  assert.equal(result.ok,true)
  assert.equal(state().quota.used,4)
  assert.equal(section.render(a),'')
})

test('消息还在判读时打断随笔，不能抢写或重发模型请求',async t=>{
  let now=Date.UTC(2026,5,2,12)
  const pending=Promise.withResolvers(),judge=Promise.withResolvers()
  const dataRoot=scratch(t,{modelEnabled:true,chatApiEndpoint:'https://local.invalid/v1',
    chatModel:'fixture',museEnabled:true,autoEssayEnabled:true})
  let calls=0
  const brain=createBrain({dataRoot,now:()=>now,async chatFetch(){
    const content=++calls===1?'在':await pending.promise
    return Response.json({choices:[{message:{content},finish_reason:'stop'}]})
  }})
  t.after(()=>{brain.studio.close();brain.store.close()})
  brain.saveSecret('main',randomUUID())
  assert.ok(await brain.model.connect())
  brain.loop.tick=()=>({state:'awake',reason:'urge',action:{type:'muse'}})
  now+=25*60000
  await brain.tickAll()
  assert.equal(calls,2)
  const input=brain.receive({windowId:'private',eventId:'incoming',payload:'我想和你说句话。',judged:judge.promise})
  try {
    await new Promise(resolve=>setImmediate(resolve))
    assert.ok(brain.experience.snapshot().processing)
    pending.resolve(JSON.stringify({title:'小舟',text:'我想折一只纸船，让它安静地漂到月亮旁。'}))
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(brain.notebook.count(),0)
    assert.equal(brain.store.prepare("SELECT state FROM studio_requests WHERE kind='note'").get().state,'cancelled')
    assert.equal((await brain.writeEssay(randomUUID())).reason,'busy')
    assert.equal(brain.llm.usage().buckets.muse.used,1)
    assert.equal(calls,2)
  } finally {
    judge.resolve(null)
    assert.ok((await input).ok)
  }
})

test('新输入入队即阻止落笔和再次调用，已处理的同编号重投不打断',async t=>{
  const brain=createBrain({dataRoot:scratch(t)})
  const page=Promise.withResolvers(),judge=Promise.withResolvers(),calls=[]
  t.after(()=>{brain.studio.close();brain.store.close()})
  brain.model.connected=()=>true
  brain.llm.useProvider((_,opts)=>{calls.push(opts.signal);return page.promise})
  const send=(eventId,judged)=>brain.receive({windowId:'private',eventId,payload:'在吗',judged})
  const sent=send('first',judge.promise)
  const noRoom=brain.writeEssay(randomUUID())
  judge.resolve(null)
  await sent
  brain.endTurn('private')
  if(calls.length)page.resolve('unexpected')
  assert.equal((await noRoom).reason,'busy')
  assert.equal(calls.length,0)
  const writing=brain.writeEssay(randomUUID())
  assert.equal(calls.length,1)
  assert.ok((await send('first')).duplicate)
  assert.equal(calls[0].aborted,false)
  page.resolve(JSON.stringify({title:'花',text:'我想象一朵花，落在清亮的溪水里。'}))
  const fresh=send('second',Promise.resolve(null))
  assert.equal(calls[0].aborted,true)
  assert.equal((await writing).reason,'cancelled')
  assert.ok((await fresh).ok)
  assert.equal(brain.notebook.count(),0)
  assert.equal(brain.llm.usage().buckets.muse.used,1)
})

function essayHost(t) {
  const dataRoot=scratch(t,{autoEssayEnabled:true,museEnabled:true,creativeNotesEnabled:true})
  let time=Date.UTC(2026,5,2,12)
  const brain=createBrain({dataRoot,now:()=>time})
  const host=new EngineHost({dataRoot})
  Object.assign(host,{brain,configModule})
  t.after(()=>{brain.studio.close();brain.store.close()})
  const jobs=[]
  brain.model.connected=()=>true
  brain.llm.useProvider((_,{signal})=>{
    const job=Promise.withResolvers()
    jobs.push({signal,finish:()=>job.resolve(JSON.stringify({title:'细雨',text:'我想把雨声缝在云朵的衣角，听一听夏天的回响。'}))})
    return job.promise
  })
  brain.loop.tick=()=>({state:'awake',reason:'urge',action:{type:'muse'}})
  return {brain,jobs,save:patch=>host.saveConfig(patch,{actor:'owner'}),
    async idle(){time+=25*60000;await brain.tickAll()}}
}

for (const setting of ['museEnabled','autoEssayEnabled']) {
  test('关闭 '+setting+' 只打断自主随笔，已确认的手动写作继续且不重复扣额',async t=>{
    const {brain,jobs,save,idle}=essayHost(t)
    const id=randomUUID()
    const manual=brain.writeEssay(id)
    save({[setting]:false})
    jobs[0].finish()
    const page=await manual
    assert.equal(page.ok,true)
    assert.deepEqual(await brain.writeEssay(id),page)
    assert.equal(jobs.length,1)
    assert.equal(brain.llm.usage().buckets.muse.used,1)
    save({[setting]:true})
    await idle()
    assert.equal(jobs.length,2)
    save({[setting]:false})
    save({[setting]:true})
    assert.equal(jobs[1].signal.aborted,true)
    jobs[1].finish()
    await new Promise(resolve=>setImmediate(resolve))
    await idle()
    assert.equal(jobs.length,2)
    assert.equal(brain.notebook.count(),1)
    assert.equal(brain.store.prepare("SELECT state FROM studio_requests WHERE request_id GLOB 'essay:auto:*'").get().state,'cancelled')
  })
}

test('工作模式、关闭本子、切模型与自动开关同时更改，原手动随笔不可续写',async t=>{
  for (const [field,value] of [['creativeNotesEnabled',false],['workModeEnabled',true],['chatModel','other']]) {
    const {brain,jobs,save}=essayHost(t)
    const id=randomUUID(), original=brain.config[field]
    const manual=brain.writeEssay(id)
    save({[field]:value,autoEssayEnabled:false})
    save({[field]:original,autoEssayEnabled:true})
    assert.equal(jobs[0].signal.aborted,true)
    jobs[0].finish()
    assert.equal((await manual).reason,'cancelled')
    assert.equal((await brain.writeEssay(id)).reason,'duplicate')
    assert.equal(brain.notebook.count(),0)
    assert.equal(jobs.length,1)
  }
})
