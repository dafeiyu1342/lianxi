import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EngineHost } from '../panel/src/engine.js'

const key = 'fixture-private-phrase'
const endpoint = 'https://gateway.example.com'
const config = {model:'fixture',endpoint,apiKey:key,hostProvider:'fixture'}

test('面板自定义 POST 失败不得换路径重投，错误体和异常内容不能回显',async()=>{
  for(const mode of ['offline','bad','notFound','denied']){
    let count=0
    const host=new EngineHost({fetchFn:async()=>{
      count++
      if(mode==='offline')throw Error(key)
      const status=mode==='bad'?200:mode==='denied'?401:404
      return {status,ok:status===200,text:async()=>status===200?key:JSON.stringify({error:{message:key}})}
    }})
    for(const fn of ['testModelCall','testEmbedCall','fetchModelsFromEndpoint']){
      count=0
      const r=await host[fn](config)
      assert.equal(r.ok,false)
      assert.ok(r.errorCode)
      assert.ok(!JSON.stringify(r).includes(key))
      if(fn!=='fetchModelsFromEndpoint'||mode!=='notFound')assert.equal(count,1)
    }
  }
})

test('宿主不可用时不泄露给直连端点，待机的宿主流可以取消',async()=>{
  let count=0
  const panel=new EngineHost({fetchFn:async()=>{count++}})
  for (const fn of ['testModelCall','fetchModelsFromEndpoint']) {
    const r=await panel[fn]({...config,channel:'host'})
    assert.equal(r.ok,false)
    assert.equal(count,0)
  }
  const ctrl=new AbortController()
  panel.hostLlm={async *stream(){await new Promise(()=>{})}}
  const task=panel.testModelCall({...config,channel:'host',signal:ctrl.signal})
  ctrl.abort()
  assert.equal((await task).errorCode,'aborted')
  assert.equal(count,0)
})


test('模型探测给宿主独立的临时会话，推理上限遵循所选配置，失败不重投',async()=>{
  const requests=[]
  const panel=new EngineHost({
    hostLlm:{async *stream(request){
      requests.push(request)
      if(!request.sessionId) yield {type:'finish',reason:{kind:'error',failure:{code:'INVALID_REQUEST'}}}
      else if(request.maxTokens<100) yield {type:'finish',reason:{kind:'max-tokens'}}
      else {
        yield {type:'text-delta',text:'确认'}
        yield {type:'finish',reason:{kind:'stop'}}
      }
    }},
    fetchFn:()=>assert.fail('宿主请求不能转发给外部接口'),
  })
  const options={channel:'host',hostProvider:'fixture',model:'fixture'}
  assert.equal((await panel.testModelCall(options)).ok,true)
  assert.equal((await panel.testModelCall({...options,maxTokens:1400})).ok,true)
  const short=await panel.testModelCall({...options,maxTokens:48})
  assert.equal(short.ok,false)
  assert.equal(short.truncated,true)
  assert.deepEqual(requests.map(r=>r.maxTokens),[800,1400,48])
  assert.equal(new Set(requests.map(r=>r.sessionId)).size,3)
  for(const r of requests) assert.match(r.sessionId,/^[a-f0-9-]{36}$/)
})

test('宿主连接故障用受控短码表示，绝不转发服务商原文或尝试备用渠道',async()=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-provider-'))
  let code,calls=0
  const panel=new EngineHost({dataRoot,hostLlm:{async *stream(){
    calls++
    yield {type:'finish',reason:{kind:'error',failure:{code,message:key}}}
  }},fetchFn:()=>assert.fail('不得自动向其他渠道重试')})
  try {
    await panel.start()
    panel.saveConfig({modelEnabled:true,chatModel:'fixture',chatChannel:'host',chatHostProvider:'fixture-host',embedMode:'off'},{actor:'owner'})
    panel.writeNamedSecret=()=>assert.fail('宿主渠道不写主密钥')
    const cases={AUTH:'auth',UNKNOWN_MODEL:'unavailable',MISSING_CREDENTIAL:'missing_credential',
      INVALID_REQUEST:'invalid_request',UNSUPPORTED_OPTION:'invalid_request',NO_ADAPTER:'unavailable',
      QUOTA:'budget',RATE_LIMIT:'rate_limit',EMPTY_RESPONSE:'empty_response',TIMEOUT:'timeout',RANDOM:'network'}
    for (const [raw,expected] of Object.entries(cases)) {
      code=raw
      const conn=await panel.connectModel()
      assert.equal(conn.ok,false)
      assert.equal(conn.errorCode,expected)
      assert.ok(!JSON.stringify(conn).includes(key))
    }
    assert.equal(calls,Object.keys(cases).length)
  } finally {panel.stop();rmSync(dataRoot,{recursive:true,force:true})}
})

test('真实面板和内嵌引擎切换宿主、自定义端点、云向量通道，原提示词不变',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-protocol-'))
  const calls=[], streams=[]
  const panel=new EngineHost({
    dataRoot,
    hostLlm:{async *stream(options){
      streams.push(options)
      yield {type:'text-delta',text:'宿主已接通'}
      yield {type:'finish',reason:{kind:'stop'}}
    }},
    fetchFn:async(url,init)=>{
      calls.push({url,headers:init.headers,body:JSON.parse(init.body)})
      return Response.json(url.endsWith('/embeddings') ? {data:[{index:0,embedding:[3,4]}]} : {choices:[{message:{content:'直连已接通'}}]})
    },
  })
  t.after(()=>{panel.stop();rmSync(dataRoot,{recursive:true,force:true})})
  await panel.start()
  assert.ok(panel.brain)
  const save=patch=>panel.saveConfig(patch,{actor:'owner'})
  save({modelEnabled:true,chatModel:'fixture',chatChannel:'host',chatHostProvider:'fixture-host',embedMode:'off'})
  assert.equal((await panel.connectModel()).connected,true)
  assert.equal((await panel.brain.llm.call('请求',{system:'精确原句',purpose:'judge'})).text,'宿主已接通')
  assert.equal(streams.at(-1).system,'精确原句')
  assert.equal(streams.at(-1).provider,'fixture-host')
  assert.ok(streams.every(r=>typeof r.sessionId==='string' && r.sessionId.length===36))
  assert.notEqual(streams[0].sessionId,streams[1].sessionId)
  assert.equal(panel.readNamedSecret('main'),null)
  assert.equal(calls.length,0)
  save({chatChannel:'custom',chatApiEndpoint:endpoint+'/v1',chatHeaders:{'X-Api-Key':key}})
  assert.equal(panel.brain.model.connected(),false)
  assert.equal((await panel.connectModel()).connected,true)
  const answer=await panel.brain.llm.call('直连请求',{purpose:'judge',system:'  原样  '})
  assert.equal(answer.text,'直连已接通')
  assert.equal(calls.length,2)
  assert.equal(calls[1].headers['X-Api-Key'],key)
  assert.equal(calls[1].headers.authorization,undefined)
  assert.equal(calls[1].body.messages[0].content,'  原样  ')
  assert.equal(streams.length,2)
  panel.writeNamedSecret('embed',key)
  save({embedMode:'cloud',embedModel:'vectors',embedApiEndpoint:endpoint+'/v1'})
  assert.deepEqual(await panel.brain.embedder.embed(['向量']),[[.6,.8]])
  assert.equal(calls.at(-1).url,endpoint+'/v1/embeddings')
  assert.equal(panel.brain.llm.usage().used,2)
  save({embedMode:'off'})
  assert.equal(panel.brain.embedder,null)
})


test('日常额度已满时，普通来信不能先触发上游连接探针',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-no-credit-'))
  let calls=0
  const panel=new EngineHost({dataRoot,fetchFn:async()=>{calls++;return Response.json({choices:[{message:{content:'样本'}}]})}})
  t.after(()=>{panel.stop();rmSync(dataRoot,{recursive:true,force:true})})
  await panel.start()
  const {brain}=panel
  Object.assign(brain.config,{modelEnabled:true,chatModel:'fixture',chatApiEndpoint:endpoint,
    modelJudgeEnabled:true,embedMode:'off',llmLimits:{daily:1,sleep:2}})
  panel.writeNamedSecret('main',key)
  await brain.llm.call('普通额度已满',{purpose:'judge'})
  assert.equal(brain.llm.checkBudget('daily'),false)
  await brain.receive({windowId:'web:fixture',source:'human',payload:'你好',meaning:new Map()})
  assert.equal(calls,0)
})

test('即使上游把密钥回显到成功文本或模型名，面板也不显示原值',async()=>{
  const panel=new EngineHost({fetchFn:async()=>Response.json({
    choices:[{message:{content:'Bearer '+key}}],data:[{id:'test',name:key}],
  })})
  for (const fn of ['testModelCall','fetchModelsFromEndpoint']){
    const r=await panel[fn](config)
    assert.ok(!JSON.stringify(r).includes(key))
    assert.equal(r.errorCode,'bad_response')
  }
})
