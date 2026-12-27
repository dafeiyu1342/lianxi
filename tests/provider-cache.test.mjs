import test from 'node:test'
import assert from 'node:assert/strict'
import * as providers from '../engine/src/core/providers.js'
import {createChatProvider} from '../engine/src/core/chat.js'
import {createLLM} from '../engine/src/core/llm.js'
import {createModel} from '../engine/src/core/model.js'

const config={modelEnabled:true,chatModel:'fixture',chatApiEndpoint:'https://example.invalid/v1'}
const mock=(usage,reason='stop',text='合成答复')=>Response.json({
  choices:[{message:{content:text},finish_reason:reason}],usage,
})
const provider=fetchFn=>createChatProvider({config,fetchFn,apiKey:'fixture'})
const args={purpose:'judge',includeMeta:true}
const sample={inputTokens:3,outputTokens:2,cacheReadTokens:5,cacheWriteTokens:2,totalTokens:12}
const streamOf=usage=>({async *stream(){
  yield {type:'text-delta',text:'合成答复'}
  if (usage) yield {type:'usage',usage}
  yield {type:'finish',reason:{kind:'stop'}}
}})

test('DSH 三段输入只算一次，读缓存须显式报告，写入缺省时必须能核对精确总数',()=>{
  const usage=providers.hostInputUsage
  assert.deepEqual(usage(sample),{input:10,cached:5})
  assert.deepEqual(usage({...sample,totalTokens:undefined}),{input:10,cached:5})
  assert.deepEqual(usage({...sample,cacheWriteTokens:undefined}),{input:10,cached:5})
  assert.deepEqual(usage({inputTokens:0,outputTokens:1,cacheReadTokens:8,totalTokens:9}),{input:8,cached:8})
  assert.deepEqual(usage({inputTokens:7,outputTokens:2,cacheReadTokens:0,cacheWriteTokens:0}),{input:7,cached:0})
  assert.deepEqual(usage({inputTokens:7,outputTokens:2,cacheReadTokens:0,totalTokens:9}),{input:7,cached:0})
  for(const value of [
    null,undefined,{}, {inputTokens:0,outputTokens:0,cacheReadTokens:0,totalTokens:0},
    {inputTokens:3,outputTokens:2,totalTokens:12},{inputTokens:3,outputTokens:2,cacheReadTokens:5},
    {inputTokens:3,outputTokens:2,cacheWriteTokens:2,totalTokens:7},
    {...sample,cacheReadTokens:undefined}, {...sample,inputTokens:undefined}, {...sample,outputTokens:undefined},
    {...sample,totalTokens:11}, {...sample,totalTokens:13}, {...sample,cacheWriteTokens:undefined,totalTokens:9},
    {...sample,cacheReadTokens:null}, {...sample,cacheWriteTokens:null}, {...sample,totalTokens:null},
    {...sample,cacheReadTokens:'5'}, {...sample,inputTokens:-1}, {...sample,outputTokens:0.5},
    {...sample,reasoningTokens:3}, {...sample,inputTokens:Number.MAX_SAFE_INTEGER,totalTokens:undefined},
  ]) assert.equal(usage(value),null)
})

test('宿主业务调用保留原返回，精确总输入可含缺省写缓存，缺少命中明细只报未知',async()=>{
  const reports=[]
  let usage={...sample,cacheWriteTokens:undefined}
  const hostLlm={stream:()=>streamOf(usage).stream()}
  const llm=createLLM({onInputUsage:v=>reports.push(v),provider:createChatProvider({
    config:{...config,chatChannel:'host',chatHostProvider:'fixture'},hostLlm,
  })})
  assert.deepEqual(await llm.call('输入',args),{ok:true,text:'合成答复',gate:'daily',purpose:'judge',truncated:false,finishReason:'stop'})
  usage={inputTokens:8,cacheReadTokens:3,outputTokens:2}
  assert.equal((await llm.call('缺写入与合计',args)).ok,true)
  usage={inputTokens:8,outputTokens:2,totalTokens:10}
  assert.equal((await llm.call('未报告',args)).ok,true)
  usage={inputTokens:3,outputTokens:2,cacheWriteTokens:2,totalTokens:6}
  assert.equal((await llm.call('缺读取且总数小于下限',args)).errorCode,'bad_response')
  usage={...sample,totalTokens:9}
  assert.equal((await llm.call('矛盾',args)).errorCode,'bad_response')
  usage={...sample,cacheWriteTokens:undefined,totalTokens:9}
  assert.equal((await llm.call('缺写入且总数小于下限',args)).errorCode,'bad_response')
  assert.deepEqual(reports,[{input:10,cached:5},null,null])
})

test('HTTP 缓存明细只用于有显式总输入的成功调用，不泄漏原始对象或凭据',async()=>{
  const reports=[]
  const entries=[
    [{prompt_tokens:10,prompt_cache_hit_tokens:7,prompt_cache_miss_tokens:3,private:'PRIVATE'},{input:10,cached:7}],
    [{prompt_tokens:8,prompt_tokens_details:{cached_tokens:0}},{input:8,cached:0}],
    [{prompt_tokens:5,prompt_tokens_details:{cached_tokens:5}},{input:5,cached:5}],
    [{prompt_tokens:0,prompt_cache_hit_tokens:0},null],
    [undefined,null],[{prompt_tokens:10},null],[{prompt_tokens:10,prompt_cache_miss_tokens:10},null],
    [{prompt_cache_hit_tokens:6,prompt_cache_miss_tokens:4},null],
    [{prompt_cache_hit_tokens:6,input_tokens:10},null],
    [{prompt_cache_hit_tokens:6,completion_tokens:2,total_tokens:12},null],
  ]
  let index=0
  const llm=createLLM({provider:provider(async()=>mock(entries[index++][0])),onInputUsage:v=>reports.push(v)})
  for(const entry of entries) assert.equal((await llm.call('合成输入',args)).text,'合成答复')
  assert.deepEqual(reports,entries.map(([,value])=>value))
  assert.equal(index,entries.length)
})

test('同一网络计量只记最终成功一次，非空截断可计，失败、取消、探针及预算拦截不计',async()=>{
  const reports=[]
  let calls=0
  const usage={prompt_tokens:10,prompt_cache_hit_tokens:4}
  const responses=[mock(usage),mock(usage),mock(usage,'length'),mock(usage,'length',''),
    mock(usage,'content_filter'),mock({...usage,prompt_cache_miss_tokens:9})]
  const llm=createLLM({dailyLimit:5,onInputUsage:v=>reports.push(v)})
  const model=createModel({llm,getConfig:()=>config,getApiKey:()=>'fixture',fetchFn:async()=>responses[calls++]})
  assert.equal(await model.connect(),true)
  assert.deepEqual(await llm.call('旧调用'),{ok:true,text:'合成答复',purpose:'chat',gate:'daily'})
  assert.deepEqual(reports,[])
  assert.equal((await llm.call('已取消',{...args,signal:AbortSignal.abort()})).errorCode,'aborted')
  assert.equal((await llm.call('非空截断',args)).truncated,true)
  for(const input of ['空截断','被拒绝','用量矛盾']) assert.equal((await llm.call(input,args)).ok,false)
  assert.equal((await llm.call('预算耗尽',args)).errorCode,'budget')
  assert.deepEqual(reports,[{input:10,cached:4}])
  assert.equal(calls,6)
  assert.equal(llm.usage().used,5)
  assert.equal(llm.usage().buckets.feel.used,4)
  const offline=createLLM({onInputUsage:v=>reports.push(v)})
  await offline.call('占位',args)
  assert.equal(reports.length,1)
})

test('并发调用的数字互相隔离，迟到结果不计，观测故障不改变返回',async()=>{
  const waiting=new Map(),reports=[]
  const llm=createLLM({onInputUsage(v){ reports.push(v); throw Error('isolated observer') },
    provider:provider(async(_,init)=>{
      const key=JSON.parse(init.body).messages.at(-1).content
      return new Promise(resolve=>waiting.set(key,resolve))
    })})
  const first=llm.call('甲',args),second=llm.call('乙',args)
  waiting.get('乙')(mock({prompt_tokens:20,prompt_cache_hit_tokens:7}))
  assert.equal((await second).ok,true)
  waiting.get('甲')(mock({prompt_tokens:15,prompt_cache_hit_tokens:1}))
  assert.equal((await first).ok,true)
  const ctrl=new AbortController()
  const late=llm.call('撤销',{...args,signal:ctrl.signal})
  ctrl.abort()
  assert.equal((await late).errorCode,'aborted')
  waiting.get('撤销')(mock({prompt_tokens:10,prompt_cache_hit_tokens:5}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(reports,[{input:20,cached:7},{input:15,cached:1}])
})
