// 仅用合成响应检验协议与写作链，不启用任何模型或网络。
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createChatProvider } from '../engine/src/core/chat.js'
import { createLLM } from '../engine/src/core/llm.js'
import { generateText, ProviderError } from '../engine/src/core/providers.js'
import { createEssayWriter } from '../engine/src/loop/essay.js'

const config = { engineEnabled:true, creativeNotesEnabled:true, modelEnabled:true, chatModel:'fixture',
  chatApiEndpoint:'https://example.invalid/v1', modelTimeoutMs:3000, modelMaxTokens:1729 }
const text = JSON.stringify({title:'窗外',text:'我想象一阵风把云朵揉成轻轻的波纹。'})
const result = (fields, extra) => Response.json({choices:[{message:{content:text},...fields}],...extra})
const http = fetchFn => createChatProvider({config,fetchFn,apiKey:'fixture'})
const host = stream => createChatProvider({config:{...config,chatChannel:'host',chatHostProvider:'fixture'},hostLlm:{stream}})
const bad = {ok:false,errorCode:'bad_response'}

test('可选元数据只接受有效文本和终态，不能把明确失败对象降成成功正文',async()=>{
  for (const fields of [
    {ok:false}, {errorCode:'auth'}, {finishReason:'failed'}, {finishReason:'content_filter'},
    {finishReason:{kind:'max-tokens'}}, {truncated:true}, {truncated:true,finishReason:'stop'},
  ]) {
    const llm=createLLM({provider:async()=>({text,...fields})})
    for (const includeMeta of [true,false]) {
      const r=await llm.call('合成输入',{includeMeta})
      assert.equal(r.ok,false)
      assert.equal(r.text,undefined)
      assert.notEqual(r.truncated,true)
    }
  }
  assert.equal(await http(async()=>result({finish_reason:'stop'}))('合成输入'),text)
  assert.equal((await createLLM({provider:async()=>text}).call('合成输入',{includeMeta:true})).text,text)
})

test('DSH 缓存用量与 max-tokens 同时生效，保留输出上限，异常终态不交付部分正文',async()=>{
  for (const [kind,code] of [['tool-calls','bad_response'],['error','auth'],['aborted','aborted'],['max-tokens',null],['stop',null]]) {
    let calls=0
    const provider=host(async function* (opts) {
      calls++
      assert.equal(opts.maxTokens,config.modelMaxTokens)
      yield {type:'text-delta',text}
      yield {type:'usage',usage:{inputTokens:2,cacheReadTokens:9,cacheWriteTokens:5,outputTokens:4,totalTokens:20}}
      yield {type:'finish',reason:kind==='error'?{kind,failure:{code:'AUTH'}}:{kind}}
    })
    const r=await createLLM({provider}).call('合成输入',{includeMeta:true,maxTokens:64})
    assert.equal(calls,1)
    if (code) {
      assert.equal(r.errorCode,code)
      assert.equal(r.text,undefined)
      assert.notEqual(r.truncated,true)
    } else {
      assert.equal(r.text,text)
      assert.equal(r.truncated,kind==='max-tokens')
    }
  }
})

test('DSH 简流保留增量，按索引取首次闭合的完整块，拒绝明确失败或不完整的终态',async()=>{
  const call=async chunks=>generateText({provider:'host',hostProvider:'fixture',model:'fixture',
    messages:[{role:'user',content:'样例'}],hostLlm:{async *stream(){yield* chunks}}})
  const delta={type:'text-delta',text:'前'}
  const close={type:'block-end',block:{type:'text',text:'前半'}}
  assert.equal((await call([delta])).text,'前')
  assert.equal((await call([delta,close])).text,'前半')
  const interleaved=await call([
    {type:'block-start',index:0,blockType:'text'},
    {type:'text-delta',index:1,text:'后半'},
    {...delta,index:0},{...close,index:0},{...delta,index:0},
    {type:'finish',reason:{kind:'stop'}},
  ])
  assert.equal(interleaved.text,'前半后半')
  for (const kind of ['incomplete','refusal','content_filter']) {
    assert.deepEqual(await call([delta,{type:'finish',reason:{kind}}]),bad)
  }
  assert.deepEqual(await call([delta,{type:'finish',reason:'incomplete'}]),bad)
  assert.deepEqual(await call([delta,{type:'finish',reason:{}}]),bad)
  assert.equal((await call([delta,{type:'finish',reason:'length'}])).finishReason,'length')
  assert.deepEqual(await call([delta,{type:'usage',usage:{inputTokens:-1,outputTokens:2,totalTokens:3}}]),bad)
})

test('兼容接口的用量明细不得冲突，空缺计数可不提供',async()=>{
  const call=usage=>generateText({endpoint:config.chatApiEndpoint,model:'fixture',messages:[{role:'user',content:'合成输入'}],
    fetchFn:async()=>result({finish_reason:'stop'},{usage})})
  for (const usage of [
    {prompt_tokens:2,completion_tokens:-1,total_tokens:10}, {prompt_tokens:20,total_tokens:10},
    {prompt_tokens:8,completion_tokens:2,total_tokens:10,prompt_cache_hit_tokens:16,prompt_cache_miss_tokens:8},
    {prompt_tokens:8,prompt_cache_hit_tokens:6,prompt_cache_miss_tokens:1},
    {prompt_tokens:8,prompt_tokens_details:{cached_tokens:1},prompt_cache_hit_tokens:7},
    {total_tokens:2,prompt_cache_hit_tokens:6},
    {prompt_cache_hit_tokens:7,prompt_cache_miss_tokens:5,total_tokens:10},
    {prompt_cache_hit_tokens:7,completion_tokens:6,total_tokens:10},
    {prompt_tokens:8,completion_tokens_details:{reasoning_tokens:5},total_tokens:10},
    {prompt_tokens:6,completion_tokens:2,total_tokens:8,completion_tokens_details:{reasoning_tokens:8}},
  ]) assert.deepEqual(await call(usage),bad)
  assert.deepEqual((await call({prompt_tokens:8,total_tokens:10})).usage,{input:8,output:null})
  assert.deepEqual((await call({prompt_cache_hit_tokens:7,total_tokens:10})).usage,{input:null,output:null})
})

test('错误标记出现在兼容响应各层或混合文本块时也不交付片段',async()=>{
  for (const body of [
    {ok:false,choices:[{message:{content:text}}]},
    {choices:[{message:{content:text,status:'incomplete'}}]},
    {choices:[{message:{content:text},refusal:'refused'}]},
    {content:[{type:'text',text},{type:'refusal',refusal:'refused'}],stop_reason:'end_turn'},
    {choices:[{message:{content:[{type:'refusal',refusal:'refused'}]},finish_reason:'length'}]},
  ]) {
    const r=await generateText({endpoint:config.chatApiEndpoint,model:'fixture',
      messages:[{role:'user',content:'合成输入'}],fetchFn:async()=>Response.json(body)})
    assert.deepEqual(r,bad)
  }
})

test('HTTP 状态与网关包装的机器码归到同一短码，不依赖错误正文或触发重试',async()=>{
  const message='SYNTHETIC: rate_limit timeout insufficient_quota 401'
  for (const [httpStatus,error,code] of [
    [401,{},'auth'],[402,{},'budget'],[403,{},'auth'],[408,{},'timeout'],[429,{},'rate_limit'],[504,{},'timeout'],
    [200,{code:'rate_limit'},'rate_limit'],[200,{type:'insufficient_quota'},'budget'],
    [200,{code:'insufficient_quota'},'budget'],[200,{code:'invalid_api_key'},'auth'],
    [200,{code:'timeout'},'timeout'],[200,{code:429},'rate_limit'],[200,{status:402},'budget'],
    [200,{},'bad_response'],[200,{code:'some_other_code'},'bad_response'],
  ]) {
    let calls=0
    const llm=createLLM({provider:http(async()=>{
      calls++
      return Response.json({error:{...error,message},choices:[{message:{content:text},finish_reason:'length'}]},
        {status:httpStatus})
    })})
    const r=await llm.call('合成输入',{includeMeta:true})
    assert.equal(r.errorCode,code)
    assert.equal(r.truncated,undefined)
    assert.ok(!JSON.stringify(r).includes(message))
    assert.equal(calls,1)
    assert.equal(llm.usage().used,1)
  }
  for (const [failure,expected] of [[{code:'HTTP_402'},'budget'],[{code:'INVALID_CREDENTIAL'},'auth'],
    [{code:'GATEWAY',status:429},'rate_limit'],[{code:'CONTENT_REFUSED'},'bad_response']]) {
    const provider=host(async function*(){
      yield {type:'text-delta',text}
      yield {type:'finish',reason:{kind:'error',failure:{...failure,message}}}
    })
    const r=await createLLM({provider}).call('合成输入',{includeMeta:true})
    assert.equal(r.errorCode,expected)
    assert.equal(r.text,undefined)
    assert.ok(!JSON.stringify(r).includes(message))
  }
})

test('随笔只对可信截断按剩余额度重试，拒绝、矛盾、取消不重试且不写入',async t=>{
  const attempts=[
    [http(async()=>result({finish_reason:'stop'},{stop_reason:'max_tokens'})),1],
    [http(async()=>result({finish_reason:'length'},{stop_reason:'refusal'})),1],
    [http(async()=>result({finish_reason:'content_filter'})),1],
    [http(async()=>result({finish_reason:'stop',message:{content:text,refusal:'拒绝'}})),1],
    [http(async()=>result({finish_reason:'stop'},{status:'incomplete'})),1],
    [async()=>{throw new ProviderError({errorCode:'auth',finishReason:'length',truncated:true})},1],
    [async()=>({ok:false,text}),1],
    [http(async()=>result({finish_reason:'max_tokens'})),2],
    [http(async()=>result({finish_reason:'length'})),1,1],
    [http(async()=>result({finish_reason:'stop'})),0,3,true],
  ]
  for (const [provider,expected,limit=3,aborted=false] of attempts) {
    const store=new DatabaseSync(':memory:')
    t.after(()=>store.close())
    store.exec('CREATE TABLE notebook_entries(seq INTEGER, source TEXT, kind TEXT)')
    let calls=0,writes=0
    const llm=createLLM({dailyLimit:limit,bucketShares:{muse:1},provider:async (...args)=>{calls++;return provider(...args)}})
    const writer=createEssayWriter({store,config,model:{connected:()=>true},llm,artistKey:Symbol(),
      frame:()=>({hour:12,mood:0,ready:true}),notify(){},notebook:{remaining:()=>500,write(){writes++;return {id:'n1'}}}})
    const r=await writer.write('essay-synthetic-01',aborted ? AbortSignal.abort() : undefined)
    assert.equal(r.ok,false)
    assert.equal(writes,0)
    assert.equal(calls,expected)
    assert.equal(llm.usage().used,expected)
    assert.equal(llm.usage().buckets.muse.used,expected)
    writer.close()
  }
})
