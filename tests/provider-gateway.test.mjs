import test from 'node:test'
import assert from 'node:assert/strict'
import { EngineHost } from '../panel/src/engine.js'
import { createLLM } from '../engine/src/core/llm.js'
import { createModel } from '../engine/src/core/model.js'
import { generateText } from '../engine/src/core/providers.js'

const endpoint = 'https://gateway.example.com/v1'
const config = () => ({ modelEnabled:true, chatModel:'start', chatApiEndpoint:endpoint })
const response = (content, extra) => Response.json({ choices:[{ message:{ content } }], ...extra })
const args = { endpoint, model:'fixture', messages:[{ role:'user', content:'合成输入' }] }

test('连接与后续业务均以实际发送的鉴权头防回显，不依赖调用前的默认密钥', async () => {
  const marker = 'HEADER_FIXTURE_VALUE'
  for (const [name, value] of [['X-Api-Key',marker], ['AUTHORIZATION','Bearer '+marker], ['X-Custom-Token',marker]]) {
    const cfg = { ...config(), chatHeaders:{[name]:value} }
    let echo = false, received
    const gateway = { brain:{config:cfg}, fetchFn:async (_, init) => {
      received = init.headers[name]
      return response(echo ? '正文 '+received.replace('Bearer ','') : '就绪')
    } }
    const llm = createLLM()
    const model = createModel({llm, getConfig:()=>cfg, getApiKey:()=>'fixture-default',
      fetchFn:EngineHost.prototype.chatFetch.bind(gateway)})
    assert.equal(await model.connect(),true)
    assert.equal(received,value)
    echo = true
    const result = await llm.call('业务')
    assert.equal(result.errorCode,'bad_response')
    assert.equal(await model.connect(),false)
    assert.equal(JSON.stringify([result, model.status()]).includes(marker),false)
  }
})

test('明确错误、部分失败和矛盾的用量不能当成成功，兼容缺省用量及旧文本响应', async () => {
  const choice = { message:{content:'不完整'} }
  for (const extra of [
    { error:{message:'错误详情'} },
    { status:'failed' },
    { choices:[{...choice,status:'error'}] },
    { usage:{prompt_tokens:3,input_tokens:30,completion_tokens:2,output_tokens:20,total_tokens:5} },
    { usage:{prompt_tokens:3,completion_tokens:2,output_tokens:20} },
    { finish_reason:'error' },
    { choices:[{...choice, finish_reason:'stop'}], stop_reason:'error' },
    { choices:[{...choice, finish_reason:'error'}] },
    { choices:[{...choice, finish_reason:'error'}], error:{code:'failed'} },
    { usage:{prompt_tokens:10,completion_tokens:2,total_tokens:900} },
    { usage:{input_tokens:10,output_tokens:2,total_tokens:11} },
  ]) {
    const res=await generateText({...args,fetchFn:async()=>response('不完整',extra)})
    assert.deepEqual(res,{ok:false,errorCode:'bad_response'})
  }
  const legacy=await generateText({...args,fetchFn:async()=>Response.json({choices:[{text:'旧版'}]})})
  assert.equal(legacy.text,'旧版')
  assert.deepEqual(legacy.usage,{input:null,output:null})
  const valid=await generateText({...args,fetchFn:async()=>response('成功',{
    error:null,usage:{prompt_tokens:10,completion_tokens:2,total_tokens:12},
  })})
  assert.deepEqual(valid.usage,{input:10,output:2})
})

test('热切换开始即停用旧端点，取消后旧通道和迟到结果均不得挂回', async () => {
  const cfg=config(), llm=createLLM(), calls=[]
  const pending=Promise.withResolvers()
  const model=createModel({llm,getConfig:()=>cfg,getApiKey:()=>'fixture-default',fetchFn:async(url)=>{
    calls.push(url)
    return url.startsWith(endpoint) ? response('旧回复') : pending.promise
  }})
  assert.equal(await model.connect(),true)
  cfg.chatApiEndpoint='https://new.example.com/v1'
  const stop=new AbortController()
  const switching=model.connect({signal:stop.signal})
  await llm.call('连接中')
  stop.abort()
  pending.resolve(response('迟到'))
  assert.equal(await switching,false)
  await llm.call('取消后')
  assert.equal(model.connected(),false)
  assert.deepEqual(calls,[endpoint+'/chat/completions',cfg.chatApiEndpoint+'/chat/completions'])
})

test('同一配置的并发惰性连接共用一个探针，断开时所有等待者都结束', async () => {
  let calls=0
  const model=createModel({llm:createLLM(),getConfig:config,getApiKey:()=>'fixture-default',fetchFn:async()=>{
    calls++
    return response('就绪')
  }})
  assert.deepEqual(await Promise.all([model.ensureConnected(),model.ensureConnected()]),[true,true])
  assert.equal(calls,1)
  model.disconnect()
  const waiting=[model.ensureConnected(),model.ensureConnected()]
  model.disconnect()
  assert.deepEqual(await Promise.all(waiting),[false,false])
  assert.equal(calls,2)
})


test('宿主兼容仅给出完整文本块的流，重复增量不双计，错误终态和矛盾统计不得放行', async () => {
  let mode='block'
  const hostLlm={async *stream(){
    if (mode==='delta') yield {type:'text-delta',text:'已完成'}
    yield {type:'block-end',block:{type:'text',text:'已完成'}}
    if (mode==='conflict') yield {type:'usage',usage:{inputTokens:3,outputTokens:2,totalTokens:9}}
    yield {type:'finish',reason:mode==='failed' ? {kind:'error',failure:{code:'AUTH'}} : {kind:'stop'}}
  }}
  const run=()=>generateText({...args,provider:'host',hostProvider:'fixture',hostLlm})
  assert.equal((await run()).text,'已完成')
  mode='delta'
  assert.equal((await run()).text,'已完成')
  mode='conflict'
  assert.equal((await run()).errorCode,'bad_response')
  mode='failed'
  assert.equal((await run()).errorCode,'auth')
})

const hostStream = usage => ({async *stream() {
  yield {type:'text-delta',text:'合成回复'}
  yield {type:'usage',usage}
  yield {type:'finish',reason:{kind:'stop'}}
}})
const hostReply = usage => generateText({...args,provider:'host',hostProvider:'fixture',hostLlm:hostStream(usage)})

test('DSH 互斥输入计数合并读缓存和写缓存，输出和可选总数不重复计算',async()=>{
  for (const usage of [
    {inputTokens:3,cacheReadTokens:7,outputTokens:2,totalTokens:12},
    {inputTokens:6,cacheWriteTokens:4,outputTokens:2,totalTokens:12},
    {inputTokens:0,cacheReadTokens:10,cacheWriteTokens:0,outputTokens:2},
    {inputTokens:2,cacheReadTokens:5,cacheWriteTokens:3,outputTokens:2,totalTokens:12,reasoningTokens:1},
  ]) {
    assert.deepEqual(await hostReply(usage),{ok:true,text:'合成回复',usage:{input:10,output:2},finishReason:'stop'})
  }
})

test('DSH 拒绝坏缓存计数、输入溢出、漏算缓存或重复加推理的总数',async()=>{
  for (const fields of [
    {cacheReadTokens:-1}, {cacheWriteTokens:1.5}, {cacheReadTokens:'7'}, {cacheWriteTokens:null},
    {cacheReadTokens:Number.MAX_SAFE_INTEGER}, {cacheReadTokens:7,totalTokens:5},
    {cacheReadTokens:7,totalTokens:0}, {cacheWriteTokens:7,reasoningTokens:1,totalTokens:13},
  ]) {
    const result=await hostReply({inputTokens:3,outputTokens:2,...fields})
    assert.deepEqual(result,{ok:false,errorCode:'bad_response'})
  }
})

test('DSH 带缓存的连接探针和后续调用保留字符串 provider 与预算契约',async()=>{
  const llm=createLLM()
  const hostLlm=hostStream({inputTokens:0,cacheReadTokens:8,cacheWriteTokens:2,outputTokens:2,totalTokens:12})
  const model=createModel({llm,hostLlm,getConfig:()=>({...config(),chatChannel:'host',chatHostProvider:'fixture'})})
  assert.equal(await model.connect(),true)
  assert.equal(llm.usage().used,0)
  assert.deepEqual(await llm.call('合成输入',{purpose:'judge'}),{ok:true,text:'合成回复',purpose:'judge',gate:'daily'})
  assert.equal(llm.usage().used,1)
})

test('OpenAI 兼容接口的输入总计已含缓存，不能把明细再加一次',async()=>{
  const run=total=>generateText({...args,fetchFn:async()=>response('合成回复',{usage:{
    prompt_tokens:10,completion_tokens:2,total_tokens:total,
    prompt_cache_hit_tokens:7,prompt_cache_miss_tokens:3,prompt_tokens_details:{cached_tokens:7},
  }})})
  assert.deepEqual((await run(12)).usage,{input:10,output:2})
  assert.deepEqual(await run(19),{ok:false,errorCode:'bad_response'})
})

test('默认 HTTP 头不误拦，短认证值回显拒绝，不把回显检查交给下游请求', async () => {
  const cfg={...config(),chatHeaders:{'x-api-key':'abc','X-Revision':'1'}}
  let answer='接口 1 支持 application/json'
  const gateway={brain:{config:cfg},fetchFn:async(...params)=>{
    assert.equal(params.length,2)
    return response(answer)
  }}
  const invoke=()=>generateText({...args,fetchFn:EngineHost.prototype.chatFetch.bind(gateway)})
  assert.equal((await invoke()).text,answer)
  answer='误回显 abc'
  assert.equal((await invoke()).errorCode,'bad_response')
  for(const name of ['X-Pass','X-Opaque']) {
    cfg.chatHeaders={[name]:'qZ123'}
    answer='正文里夹有 qZ123 也要拦截'
    assert.equal((await invoke()).errorCode,'bad_response')
  }
})

test('配置在探针等待期间变化时，迟到的响应不能激活旧通道',async()=>{
  const cfg=config(), start=Promise.withResolvers(), llm=createLLM()
  let calls=0
  const model=createModel({llm,getConfig:()=>cfg,getApiKey:()=>'fixture-default',
    fetchFn:async()=>{calls++;return start.promise}})
  const probing=model.ensureConnected()
  cfg.chatModel='changed'
  start.resolve(response('ok'))
  assert.equal(await probing,false)
  assert.equal(model.connected(),false)
  await llm.call('不得发至旧通道')
  assert.equal(calls,1)
})
