import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as next} from 'node:timers/promises'
import {boot} from '../src/index.js'
import * as configModule from '../src/core/config.js'
import {EngineHost} from '../../panel/src/engine.js'

const selection={auxHostProvider:'aux-a',auxModel:'small',auxMaxTokens:321}
const enabled={...selection,auxJudgeEnabled:true}
const answer=JSON.stringify({feelings:{喜:.8},nuances:[],about:'合成示例'})

function fixture(t,patch={},respond=()=>({text:answer})) {
  const dataRoot=mkdtempSync(join(tmpdir(),'aux-synthetic-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    modelEnabled:true,modelJudgeEnabled:true,chatChannel:'custom',chatModel:'main',
    chatApiEndpoint:'https://fixture.invalid/v1',chatHeaders:{'x-fixture':'marker-main'},modelMaxTokens:999,
    chatAutoConnect:false,timezone:'UTC',embedMode:'off',speakEnabled:false,sleepEnabled:true,
    backupEnabled:false,retentionEnabled:false,museEnabled:false,...patch,
  }))
  const primary=[],secondary=[],providers=['aux-a','aux-b']
  let time=Date.UTC(2026,2,4,15)
  const hostLlm={
    listProviders:()=>providers.map(id=>({id})),
    async *stream(request){
      secondary.push(request)
      const {text,usage,reason='stop'}=await respond(request)
      if (text) yield {type:'text-delta',index:0,text}
      if (usage) yield {type:'usage',usage}
      yield {type:'finish',reason:{kind:reason}}
    },
  }
  let service
  function start() {
    service=boot({dataRoot,hostLlm,now:()=>time,chatFetch:async(url,options)=>{
      assert.equal(new URL(url).hostname,'fixture.invalid')
      primary.push(JSON.parse(options.body))
      return Response.json({choices:[{message:{content:answer},finish_reason:'stop'}]})
    }})
    const b=service.brain
    const host=new EngineHost({dataRoot,hostLlm})
    Object.assign(host,{brain:b,configModule})
    return {b,host,set:patch=>host.saveConfig(patch,{actor:'owner'}),
      send:(eventId,extra)=>b.receive({windowId:'web:fixture',eventId,payload:'合成话题'+eventId,meaning:new Map(),...extra})}
  }
  t.after(()=>{service.stop();rmSync(dataRoot,{recursive:true,force:true})})
  return {...start(),primary,secondary,providers,advance:()=>{time+=86400e3},restart:()=>{service.stop();return start()}}
}

test('开关关闭、缺少辅助渠道和原许可丢失按不同原因统计',async t=>{
  const {b,send,set,providers,secondary}=fixture(t,enabled)
  await send('no-ticket',{judgeAtEnqueue:null})
  providers.shift()
  b.auxCatalogChanged()
  await send('no-provider')
  set({modelJudgeEnabled:false})
  await send('off')
  assert.deepEqual(b.readDiagnostics().days[0].judge,{cancelled:1,unavailable:1,disabled:1})
  assert.equal(secondary.length,0)
})

test('辅助判读单独授权，不连接默认模型，不传自定义服务凭据和请求头',async t=>{
  const {b,host,primary,secondary,send}=fixture(t,enabled,()=>({text:answer,usage:{inputTokens:10,cacheReadTokens:4,cacheWriteTokens:0,outputTokens:1}}))
  b.saveSecret('main','placeholder-main-only')
  assert.ok((await send('1')).ok)
  assert.equal(secondary.length,1)
  const [request]=secondary
  assert.deepEqual([request.provider,request.model,request.maxTokens],['aux-a','small',321])
  assert.doesNotMatch(JSON.stringify(request),/marker-main|placeholder-main-only|fixture\.invalid|web:fixture/)
  assert.equal(primary.length,0)
  const usage=host.status().auxUsage
  assert.equal(usage.judge.used,1)
  assert.equal(usage.sleep.used,0)
  assert.deepEqual(usage.routes[0],{purpose:'judge',channel:'host',provider:'aux-a',model:'small',auxiliary:true,
    calls:1,reported:1,unreported:0,input:14,cached:4,timeout:0,truncated:0})
  assert.equal(b.llm.usage().buckets.feel.used,1)
  assert.equal(b.llm.usage().gates.daily.used,1)
})

test('两个授权默认关闭，显式改道不影响默认连接、随笔、技能、主动拟稿和未授权的整理',async t=>{
  const {b,primary,secondary,set,host}=fixture(t)
  assert.equal(b.config.auxJudgeEnabled,false)
  assert.equal(b.config.auxSleepEnabled,false)
  b.saveSecret('main','placeholder-main-only')
  assert.ok(await b.model.connect())
  set(enabled)
  assert.ok(b.model.connected())
  for(const purpose of ['judge','muse','spontaneous','retell']) {
    assert.ok((await b.llm.call('合成请求',{purpose,includeMeta:true})).ok)
  }
  assert.equal(secondary.length,1)
  assert.deepEqual(primary.map(r=>r.model),['main','main','main','main'])
  assert.deepEqual(host.status().auxUsage.routes.map(row=>[row.purpose,row.auxiliary]),[
    ['judge',true],['muse',false],['speak',false],['sleep',false],
  ])
})

test('剩一次时并发只发一次，换源或重启不返还额度，新一天独立重置',async t=>{
  const {b,host,set,secondary,restart,advance}=fixture(t,{...enabled,auxJudgeLimit:1})
  const call=brain=>brain.llm.call('合成材料',{purpose:'judge',includeMeta:true})
  const [a,c]=await Promise.all([call(b),call(b)])
  assert.ok(a.ok)
  assert.equal(c.errorCode,'budget')
  assert.equal(secondary.length,1)
  set({auxHostProvider:'aux-b',auxJudgeEnabled:true})
  assert.equal(host.status().auxUsage.routes.length,0)
  assert.equal((await call(b)).errorCode,'budget')
  const fresh=restart()
  assert.equal(fresh.host.status().auxUsage.judge.used,1)
  assert.equal((await call(fresh.b)).errorCode,'budget')
  advance()
  assert.ok((await call(fresh.b)).ok)
  assert.deepEqual(secondary.map(x=>x.provider),['aux-a','aux-b'])
})

test('日常与睡眠总额各自只剩一次，不因辅助模型而多发',async t=>{
  const {b,secondary,host}=fixture(t,{...enabled,auxSleepEnabled:true,dailyLimit:1,llmLimits:{sleep:1}})
  for (const purpose of ['judge','retell']) {
    const call=()=>b.llm.call('合成材料',{purpose,includeMeta:true})
    assert.ok((await call()).ok)
    assert.equal((await call()).errorCode,'budget')
  }
  assert.equal(secondary.length,2)
  const {judge,sleep}=host.status().auxUsage
  assert.deepEqual([judge.used,sleep.used],[1,1])
})

for (const mode of ['switch','disable','remove']) test('判读在途与队列撤权后不转投、不接纳迟到结果 '+mode,async t=>{
  const started=Promise.withResolvers(),wait=Promise.withResolvers()
  const {send,set,primary,secondary,b,host,providers}=fixture(t,enabled,async()=>{
    started.resolve()
    await wait.promise
    return {text:answer}
  })
  const first=send('one'),second=send('two')
  await next()
  assert.equal(secondary.length,1)
  await started.promise
  if(mode==='switch')set({auxHostProvider:'aux-b',auxJudgeEnabled:true})
  if(mode==='disable'){set({auxJudgeEnabled:false});set({auxJudgeEnabled:true})}
  if(mode==='remove'){providers.shift();b.auxCatalogChanged()}
  assert.ok(secondary[0].signal.aborted)
  wait.resolve()
  const [a,c]=await Promise.all([first,second])
  assert.equal(c.revision,a.revision+1)
  assert.equal(secondary.length,1)
  assert.equal(primary.length,0)
  assert.equal(host.status().auxUsage.judge.used,1)
  assert.doesNotMatch(JSON.stringify(host.status().auxUsage.routes),/aux-a/)
  assert.ok(b.emotion.snapshot().dims.喜<.5)
})

test('辅助服务截断、鉴权错误、缺报用量不盲重试，不回落另一个模型',async t=>{
  let n=0
  const {b,send,primary,secondary,host}=fixture(t,enabled,()=>{
    if(++n===1)return {text:answer,reason:'length'}
    throw Object.assign(Error('sensitive'),{code:'MISSING_CREDENTIAL'})
  })
  b.saveSecret('main','placeholder-main-only')
  assert.ok(await b.model.connect())
  assert.ok((await send('one')).ok)
  assert.ok((await send('two')).ok)
  assert.equal(primary.length,1)
  assert.equal(secondary.length,2)
  const [row]=host.status().auxUsage.routes
  assert.equal(row.truncated,1)
  assert.equal(row.unreported,2)
  assert.equal(row.reported,0)
  assert.ok(b.model.connected())
})

test('辅助判读独立超时只扣一次，后台统计与总量相符',async t=>{
  const {b,secondary,host}=fixture(t,enabled,()=>new Promise(()=>{}))
  const r=await b.llm.call('合成请求',{purpose:'judge',includeMeta:true,timeoutMs:15})
  assert.equal(r.errorCode,'timeout')
  assert.equal(secondary.length,1)
  assert.equal(host.status().auxUsage.routes[0].timeout,1)
  assert.equal(host.status().auxUsage.judge.used,1)
})

test('辅助子额度写入失败则整笔回滚，不外发',async t=>{
  const {b,secondary}=fixture(t,enabled)
  b.store.exec("CREATE TRIGGER block_aux BEFORE INSERT ON meta WHEN NEW.key LIKE 'llm:aux:%' BEGIN SELECT RAISE(ABORT,'blocked'); END")
  assert.equal((await b.llm.call('合成请求',{purpose:'judge'})).errorCode,'budget')
  assert.equal(secondary.length,0)
  assert.equal(b.llm.usage().gates.daily.used,0)
  assert.equal(b.llm.usage().buckets.feel.used,0)
})

function nightData(b) {
  for (const session of ['first','second']) for(const [i,text] of ['小桥边的紫罗兰正在盛开','小桥边的石板上沾满了雨水'].entries()) {
    const id=session+i, tags=['record:speech','origin:user']
    b.memory.add({id,session,content:'['+session+'] '+text,tags})
    b.memory.add({id:id+'-jot',session,content:text,tags:[...tags,'jot','source-id:'+id]})
  }
}

for(const mode of ['auth','timeout','cut','switch','remove','disabled','budget']) {
  test('辅助整理遇到失败或换源保留未完成材料，无探针、无拆分重试、无默认模型补投 '+mode,async t=>{
    const wait=Promise.withResolvers()
    const {b,secondary,primary,host,set,providers}=fixture(t,{...selection,auxSleepEnabled:true,auxSleepLimit:1},async()=>{
      if (mode==='auth') throw Object.assign(Error('unauthorized'),{code:'AUTH'})
      if (mode==='timeout')throw Object.assign(Error('expired'),{code:'TIMEOUT'})
      if (mode==='cut') return {text:'不可用的半句',reason:'length'}
      if (mode!=='budget') await wait.promise
      return {text:'小桥边有一片花园'}
    })
    b.saveSecret('main','placeholder-main-only')
    assert.ok(await b.model.connect())
    nightData(b)
    const pending=b.sleepCycle()
    await next()
    const switching=['switch','remove','disabled'].includes(mode)
    if (mode==='switch')set({auxHostProvider:'aux-b',auxSleepEnabled:true})
    if (mode==='remove'){providers.shift();b.auxCatalogChanged()}
    if (mode==='disabled'){set({auxSleepEnabled:false});set({auxSleepEnabled:true})}
    if (switching)assert.ok(secondary[0].signal.aborted)
    wait.resolve()
    const result=await pending
    if (switching)assert.equal(result.interrupted,true)
    assert.equal(primary.length,1)
    assert.equal(secondary.length,1)
    assert.equal(host.status().auxUsage.sleep.used,1)
    assert.equal(b.llm.usage().gates.sleep.used,1)
    if (mode!=='budget') {
      assert.ok(!b.memory.get('first0-jot').silenced)
      assert.ok(!b.memory.get('second0-jot').silenced)
    }
    if(mode==='cut')assert.equal(host.status().auxUsage.routes[0].truncated,1)
  })
}

test('不同服务前后两条判读不带旧服务授权的历史，额度仍为同一天同一本账',async t=>{
  const {send,set,secondary,host,b}=fixture(t,enabled)
  await send('first',{payload:'昨日语言提示旧材料'})
  b.endTurn('web:fixture')
  set({auxHostProvider:'aux-b',auxJudgeEnabled:true})
  await send('second',{payload:'今日话题另起一段'})
  assert.equal(secondary.length,2)
  assert.doesNotMatch(JSON.stringify(secondary[1].messages),/旧材料/)
  assert.equal(host.status().auxUsage.judge.used,2)
  assert.deepEqual(host.status().auxUsage.routes.map(x=>[x.provider,x.calls]),[['aux-b',1]])
})

test('仅更改默认渠道不打断辅助判读，切回新默认渠道也不恢复旧的历史许可',async t=>{
  const started=Promise.withResolvers(),wait=Promise.withResolvers()
  const {b,host,send,set,primary,secondary}=fixture(t,{},async()=>{
    started.resolve()
    await wait.promise
    return {text:answer}
  })
  b.saveSecret('main','synthetic-main')
  assert.ok(await b.model.connect())
  await send('old',{payload:'旧渠道的青色纸风车'})
  b.endTurn('web:fixture')
  const prior=b.judgeInputPermit('web:fixture')
  set(enabled)
  const first=send('current',{payload:'辅助判读的紫色灯笼'}),second=send('queued',{payload:'排队中的银色小船'})
  await started.promise
  set({chatModel:'replacement',modelTemperature:0.1})
  const aborted=secondary[0].signal.aborted
  wait.resolve()
  await Promise.all([first,second])
  assert.equal(aborted,false)
  assert.equal(secondary.length,2)
  assert.equal(host.status().auxUsage.judge.used,2)
  assert.doesNotMatch(JSON.stringify(secondary),/青色纸风车/)
  assert.match(JSON.stringify(secondary[1].messages),/紫色灯笼/)
  b.endTurn('web:fixture')
  set({auxJudgeEnabled:false})
  assert.ok(await b.model.connect())
  const before=primary.length
  await send('delayed',{payload:'旧入件的白色树叶',judgeAtEnqueue:prior})
  b.endTurn('web:fixture')
  assert.equal(primary.length,before)
  await send('fresh',{payload:'新渠道的粉色花瓣'})
  assert.equal(primary.length,before+1)
  assert.equal(primary.at(-1).model,'replacement')
  assert.doesNotMatch(JSON.stringify(primary.at(-1)),/青色纸风车|紫色灯笼|银色小船|白色树叶/)
  assert.match(JSON.stringify(primary.at(-1)),/粉色花瓣/)
})

for (const mode of ['alarm','manual','queued']) test('睡眠开关秒切只停辅助请求和定时任务，保留手动晚安 '+mode,async t=>{
  const started=Promise.withResolvers(),wait=Promise.withResolvers()
  const {b,host,set,primary,secondary}=fixture(t,{...selection,auxSleepEnabled:true,deepTidyHour:15},async()=>{
    started.resolve()
    await wait.promise
    return {text:'已经失效的结果'}
  })
  nightData(b)
  const task=mode==='manual'?b.goToSleep():b.maybeDeepTidy()
  await started.promise
  const bedtime=mode==='queued'?b.goToSleep():task
  set({sleepEnabled:false})
  set({sleepEnabled:true})
  const cancelled=secondary[0].signal.aborted
  wait.resolve()
  const result=await task
  if (mode!=='manual') assert.ok(result.interrupted)
  if (mode!=='alarm') assert.equal(await bedtime,true)
  assert.equal(b.clock.snapshot().asleep,mode!=='alarm')
  assert.equal(b.sleep.state().manualRestUntil>0,mode!=='alarm')
  assert.equal(cancelled,true)
  assert.equal(secondary.length,1)
  assert.equal(primary.length,0)
  assert.equal(host.status().auxUsage.sleep.used,1)
  assert.equal(b.memory.count({layer:'knowledge'}),0)
  assert.ok(b.audit.verify().ok)
})

for (const mode of ['budget','cut','partial','missing']) test('辅助复述不提前归并首百条之外的待处理原件 '+mode,async t=>{
  const {b,host,primary,secondary}=fixture(t,{...selection,auxSleepEnabled:true,auxSleepLimit:1,deepTidyHour:15},
    ()=>({reason:mode==='cut'?'length':'stop',text:mode==='missing'?'{}':
      JSON.stringify(Object.fromEntries(Array.from({length:10},(_,i)=>['m'+(i+1),'紫花'+i]))) }))
  if (mode==='budget') assert.ok((await b.llm.call('占用最后一次',{purpose:'retell',includeMeta:true})).ok)
  const add=(id,content)=>b.memory.add({id,content,session:'garden',tags:['record:speech','origin:user']})
  add('tiny','花园的紫罗兰')
  for (let i=0;i<128;i++) add('source'+i,'公园里的一丛紫色花朵正在开放编号'+i)
  const result=mode==='cut'||mode==='budget'?await b.maybeDeepTidy():await b.sleepCycle()
  const completed=mode==='partial'?10:0
  assert.equal(result.retold.byModel,completed)
  assert.equal(result.consolidated.merged,completed+1)
  assert.equal(b.memory.get('tiny').silenced,true)
  assert.equal(b.memory.get('source0').silenced,false)
  assert.equal(b.memory.get('source0').tags.includes('retold'),false)
  assert.equal(secondary.length,1)
  assert.equal(primary.length,0)
  assert.equal(host.status().auxUsage.sleep.used,1)
  assert.ok(b.audit.verify().ok)
})

for (const mode of ['withdraw','invalid','mixed']) test('辅助复述不补投变化批次，不把无效输出当作已完成 '+mode,async t=>{
  const started=Promise.withResolvers(),wait=Promise.withResolvers()
  const {b,host,primary,secondary}=fixture(t,{...selection,auxSleepEnabled:true},async()=>{
    started.resolve()
    await wait.promise
    return {text:JSON.stringify({m1:mode==='invalid'?'过长'.repeat(30):'院中风信子',m2:'...'})}
  })
  for(const id of ['north','south']){
    const content='花园的院子里有一株紫色风信子'+id
    b.memory.add({id,content,session:'garden',tags:['record:speech','origin:user']})
    if(mode==='invalid') b.tunnel.plant(content,{id,origin:'user'}).rewrite=true
  }
  const task=b.goToSleep()
  await started.promise
  if(mode==='withdraw') assert.ok(b.memory.vault.withdraw('north').ok)
  wait.resolve()
  assert.equal(await task,true)
  assert.equal(secondary.length,1)
  assert.equal(primary.length,0)
  assert.equal(host.status().auxUsage.sleep.used,1)
  const remaining=['north','south'].map(id=>b.memory.get(id)).filter(row=>!row.silenced)
  assert.equal(remaining.length,mode==='invalid'?2:1)
  for(const row of remaining){
    assert.ok(!row.tags.includes('retold'))
    if(mode==='invalid') assert.ok(b.tunnel.node(row.id).rewrite)
  }
  assert.ok(b.audit.verify().ok)
})

test('只调整上限保留当前渠道已用与缓存统计，预算耗尽的下一条不转投',async t=>{
  const {b,host,set,secondary}=fixture(t,enabled)
  assert.ok((await b.llm.call('合成材料',{purpose:'judge',includeMeta:true})).ok)
  const before=host.status().auxUsage
  assert.equal(before.routes.length,1)
  set({auxJudgeLimit:1})
  assert.deepEqual(host.status().auxUsage.routes,before.routes)
  assert.equal((await b.llm.call('另一条',{purpose:'judge'})).errorCode,'budget')
  assert.equal(secondary.length,1)
})

test('其他渠道的目录更新不会打断本轮；已选渠道注销清除本地分项并拒绝旧结果',async t=>{
  const wait=Promise.withResolvers()
  const {b,host,send,secondary}=fixture(t,enabled,async()=>{await wait.promise;return {text:answer}})
  const pending=send('first')
  await next()
  assert.equal(secondary.length,1)
  try {
    b.auxCatalogChanged('aux-b')
    assert.equal(secondary[0].signal.aborted,false)
    assert.equal(host.status().auxUsage.routes.length,1)
    b.auxCatalogChanged('aux-a')
    assert.equal(secondary[0].signal.aborted,true)
    assert.equal(host.status().auxUsage.routes.length,0)
  } finally {wait.resolve();await pending}
  assert.equal(host.status().auxUsage.judge.used,1)
})

test('闸账损坏时禁止请求，不重写为零或扣减默认额度',async t=>{
  const {b,host,secondary}=fixture(t,enabled)
  const {day}=host.status().auxUsage
  b.store.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run('llm:aux:judge:'+day,'not-a-count')
  assert.equal((await b.llm.call('测试',{purpose:'judge'})).errorCode,'budget')
  assert.equal(host.status().auxUsage.judge.used,null)
  assert.equal(b.llm.usage().gates.daily.used,0)
  assert.equal(secondary.length,0)
})

test('排入宿主收件箱后换源不补投；仅新授权消息触发辅助服务',async t=>{
  const {b,host,set,send,secondary}=fixture(t,enabled)
  const judgeAtEnqueue=b.judgeInputPermit('web:fixture')
  set({auxHostProvider:'aux-b',auxJudgeEnabled:true})
  assert.ok((await send('first',{judgeAtEnqueue,payload:'换源前的合成消息'})).ok)
  assert.equal(secondary.length,0)
  b.endTurn('web:fixture')
  assert.ok((await send('second')).ok)
  assert.equal(secondary.length,1)
  assert.doesNotMatch(JSON.stringify(secondary[0].messages),/换源前的合成消息/)
  assert.equal(host.status().auxUsage.judge.used,1)
})

test('真实判读时限与撤权分开，超时仍只扣一次且不影响当轮接收',async t=>{
  const {host,send,secondary}=fixture(t,{...enabled,judgeWaitMs:60},()=>new Promise(()=>{}))
  assert.ok((await send('bounded')).ok)
  await next()
  assert.equal(secondary.length,1)
  assert.equal(host.status().auxUsage.routes[0].timeout,1)
  assert.equal(host.status().auxUsage.judge.used,1)
})

test('独立读连接在另一个连接计费后即展示已占用次数，不触发第二次请求',async t=>{
  const {b,host,send,secondary}=fixture(t,enabled)
  const {getStoreDataRoot,openStore}=await import('../src/core/store.js')
  const {createLLM}=await import('../src/core/llm.js')
  const {createAuxModel}=await import('../src/core/aux-model.js')
  const other=openStore(getStoreDataRoot(b.store))
  t.after(()=>other.close())
  const meter=createLLM({store:other,now:()=>Date.UTC(2026,2,4,15),timezone:'UTC',
    routing:createAuxModel({config:b.config})})
  meter.hydrate()
  assert.equal(meter.auxUsage().judge.used,0)
  await send('first')
  assert.equal(meter.auxUsage().judge.used,host.status().auxUsage.judge.used)
  assert.equal(meter.usage().used,1)
  assert.equal(secondary.length,1)
})
