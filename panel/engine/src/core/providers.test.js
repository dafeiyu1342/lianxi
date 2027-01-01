import test from 'node:test'
import assert from 'node:assert/strict'
import { createLLM } from './llm.js'
import { createChatProvider, chatComplete } from './chat.js'
import { createModel } from './model.js'
import { createEmbedder } from '../memory/embed.js'
import { generateText, embed } from './providers.js'

const credential = 'private-fixture-value'
const endpoint = 'https://provider.example.com/v1'
const messages = [{role:'system',content:' 原样\n保留 '},{role:'user',content:'你好'}]
const input = { model:'fixture', apiKey:credential, endpoint, messages, maxTokens:42, temperature:0, purpose:'judge' }
const response = (body,status=200) => ({ok:status===200,status,text:async()=>JSON.stringify(body)})
const reply = () => response({choices:[{message:{content:'收到'},finish_reason:'stop'}],usage:{prompt_tokens:8,completion_tokens:2}})
const wait = () => new Promise(()=>{})
const host = hostLlm => ({...input,provider:'host',hostProvider:'fixture-host',hostLlm})
const noSecrets = value => assert.ok(!JSON.stringify(value).includes(credential))

test('协议转换保留原消息、采样和用量，不串用宿主及 HTTP 凭据', async () => {
  const expected = {ok:true,text:'收到',usage:{input:8,output:2},finishReason:'stop'}
  let posted
  const result = await generateText({...input,fetchFn:async (url,init)=>{posted={url,init};return reply()}})
  assert.deepEqual(result,expected)
  assert.equal(posted.url,endpoint+'/chat/completions')
  assert.equal(posted.init.headers.authorization,'Bearer '+credential)
  assert.equal(posted.init.redirect,'error')
  assert.deepEqual(JSON.parse(posted.init.body),{model:'fixture',messages,max_tokens:42,temperature:0})
  let request, network=0
  const stream = async function* (r) {
    request=r
    yield {type:'text-delta',text:'收'}
    yield {type:'text-delta',text:'到'}
    yield {type:'usage',usage:{inputTokens:8,outputTokens:2}}
    yield {type:'finish',reason:{kind:'stop'}}
  }
  const local = await generateText({...host({stream}),fetchFn:()=>network++})
  assert.deepEqual(local,expected)
  assert.equal(request.provider,'fixture-host')
  assert.equal(request.system,messages[0].content)
  assert.deepEqual(request.messages,[{role:'user',content:[{type:'text',text:'你好'}]}])
  assert.equal(request.temperature,0)
  assert.equal(request.maxTokens,42)
  noSecrets(request)
  const unavailable=await generateText({...host(null),fetchFn:()=>network++})
  assert.equal(unavailable.ok,false)
  assert.equal(network,0)
})

test('宿主多轮消息保留必要的助手来源，缺少来源不猜测渠道，不发送私有重放数据',async()=>{
  const calls=[]
  const adapter={async *stream(request) {
    calls.push(request)
    yield {type:'text-delta',text:'收到'}
    yield {type:'finish',reason:{kind:'stop'}}
  }}
  const prior={kind:'model',provider:'original',model:'first'}
  const run=source=>generateText({...host(adapter),messages:[
    {role:'user',content:'第一句'},
    {role:'assistant',content:'上一轮答复',source},
    {role:'user',content:'第二句'},
  ]})
  for (const source of [undefined,{}, {...prior,kind:'user'},{...prior,model:' '},{...prior,provider:null}]) {
    assert.equal((await run(source)).errorCode,'invalid_request')
  }
  assert.equal(calls.length,0)
  assert.ok((await run({...prior,replayState:{secret:credential}})).ok)
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].messages[1],{role:'assistant',content:[{type:'text',text:'上一轮答复'}],source:prior})
  noSecrets(calls[0])
})

test('HTTP 错误、网关原文、拒绝和坏 JSON 均只产生短码，一次请求不重试',async()=>{
  for (const [status,code] of [[401,'auth'],[403,'auth'],[429,'rate_limit'],[404,'network'],[503,'network'],[200,'bad_response']]) {
    let calls=0
    const fetchFn=async()=>{calls++;return {status,ok:status===200,text:async()=>credential}}
    const r=await generateText({...input,fetchFn})
    assert.equal(r.errorCode,code)
    assert.equal(calls,1)
    noSecrets(r)
    const e=await embed({...input,input:['测试'],fetchFn})
    assert.equal(e.errorCode,code)
    assert.equal(calls,2)
    noSecrets(e)
  }
  for (const [code,errorCode] of [['AUTH','auth'],['TIMEOUT','timeout'],['RATE_LIMIT','rate_limit'],['ABORTED','aborted']]) {
    const r=await generateText(host({async *stream(){
      yield {type:'text-delta',text:'未完成的片段'}
      yield {type:'finish',reason:{kind:'error',failure:{code,message:credential}}}
    }}))
    assert.equal(r.errorCode,errorCode)
    noSecrets(r)
    assert.ok(!('text' in r))
  }
  const r=await chatComplete({chatModel:'m',apiKey:credential},'x',{fetchFn:async()=>{throw Error(credential)}})
  assert.equal(r.errorCode,'network')
  noSecrets(r)
})

test('超时覆盖读响应、宿主流和本地向量推理。已取消不发请求，执行中可中断',async()=>{
  let signal
  const fetchFn=async (_,init)=>{signal=init.signal;return {ok:true,status:200,text:wait}}
  const timed=await generateText({...input,fetchFn,timeoutMs:20})
  assert.equal(timed.errorCode,'timeout')
  assert.ok(signal.aborted)
  const stuck=host({async *stream(opts){signal=opts.signal;await wait()}})
  assert.equal((await generateText({...stuck,timeoutMs:20})).errorCode,'timeout')
  assert.ok(signal.aborted)
  assert.equal((await embed({provider:'local',input:['x'],encode:wait,timeoutMs:20})).errorCode,'timeout')
  const controller=new AbortController()
  const running=generateText({...input,fetchFn,signal:controller.signal})
  controller.abort(Error(credential))
  const aborted=await running
  assert.equal(aborted.errorCode,'aborted')
  assert.ok(signal.aborted)
  noSecrets(aborted)
  let calls=0
  const skipped=await generateText({...input,fetchFn:()=>calls++,signal:controller.signal})
  assert.equal(skipped.errorCode,'aborted')
  assert.equal(calls,0)
})

test('预算按用途只记一次，超限和提前取消不扣，连接探针不入账',async()=>{
  const llm=createLLM({limits:{daily:5,sleep:3},bucketShares:{speak:0.2}})
  let calls=0
  const provider=createChatProvider({config:{modelEnabled:true,chatModel:'fixture'},apiKey:credential,
    fetchFn:async()=>{calls++;return reply()}})
  llm.useProvider(provider)
  const cancelled=await llm.call('test',{signal:AbortSignal.abort(),purpose:'judge'})
  assert.equal(cancelled.errorCode,'aborted')
  for (const purpose of ['judge','spontaneous','retell','reframe','generalize']) {
    const gate=['judge','spontaneous'].includes(purpose)?'daily':'sleep'
    assert.equal((await llm.call('test',{purpose,gate})).ok,true)
  }
  for (const [purpose,gate] of [['spontaneous','daily'],['retell','sleep']]) {
    assert.equal((await llm.call('test',{purpose,gate})).errorCode,'budget')
  }
  assert.equal(calls,5)
  assert.equal(llm.usage().gates.daily.used,2)
  assert.equal(llm.usage().gates.sleep.used,3)
  llm.useProvider(async()=>{throw Error(credential)})
  const failed=await llm.call('test',{purpose:'judge'})
  assert.equal(failed.errorCode,'network')
  noSecrets(failed)
  assert.equal(llm.usage().gates.daily.used,3)
})

test('云向量拒绝重号、坏向量，取消和故障不把原文存入状态；本地保持离线',async()=>{
  for(const data of [[{index:0,embedding:[1]},{index:0,embedding:[2]}],
    [{index:0,embedding:[1]},{index:1,embedding:[null]}]]) {
    const result=await embed({...input,input:['a','b'],fetchFn:async()=>response({data})})
    assert.equal(result.errorCode,'bad_response')
  }
  const local=createEmbedder({load:async()=>async()=>({tolist:()=>[[1,0]]}),fetchFn:()=>assert.fail()})
  assert.deepEqual(await local.embed(['hello']),[[1,0]])
  const cloud=createEmbedder({mode:'cloud',model:'fixture',endpoint,getApiKey:()=>credential,fetchFn:async()=>response({message:credential},401)})
  assert.equal(await cloud.embed(['hello']),null)
  assert.equal(cloud.status().errorCode,'auth')
  noSecrets(cloud.status())
})


test('热切换后不挂回旧探针，宿主只用指定渠道，下一次业务调用单独计费',async()=>{
  const llm=createLLM()
  const seen=[]
  let cfg={modelEnabled:true,chatModel:'first',chatApiEndpoint:endpoint}
  let delayedSignal
  const hostLlm={async *stream(opts){
    seen.push(opts)
    yield {type:'text-delta',text:'宿主结果'}
    yield {type:'finish',reason:{kind:'stop'}}
  }}
  const m=createModel({llm,getConfig:()=>cfg,getApiKey:()=>credential,hostLlm,
    fetchFn:async(_,opts)=>{delayedSignal=opts.signal;return wait()}})
  const pending=m.connect()
  cfg={...cfg,chatChannel:'host',chatHostProvider:'selected',chatModel:'second'}
  m.disconnect()
  assert.equal(await pending,false)
  assert.ok(delayedSignal.aborted)
  assert.equal(await m.connect(),true)
  assert.equal(llm.usage().used,0)
  assert.equal((await llm.call('请求',{purpose:'judge',system:' 保留原文 '})).text,'宿主结果')
  assert.equal(llm.usage().buckets.feel.used,1)
  assert.equal(llm.usage().used,1)
  assert.equal(seen.length,2)
  assert.equal(seen[1].provider,'selected')
  assert.equal(seen[1].model,'second')
  assert.equal(seen[1].system,' 保留原文 ')
  noSecrets(seen)
})

test('传输中取消只记一次，云向量在本次截止时间后不覆盖先前数据',async()=>{
  const llm=createLLM()
  let attempts=0
  const controller=new AbortController()
  const calls=[]
  const fetchFn=async(_,opts)=>{attempts++;calls.push(opts.signal);return wait()}
  llm.useProvider(createChatProvider({config:{chatModel:'fixture'},apiKey:credential,fetchFn}))
  const task=llm.call('x',{purpose:'retell',signal:controller.signal})
  controller.abort()
  assert.equal((await task).errorCode,'aborted')
  assert.equal(llm.usage().gates.sleep.used,1)
  assert.equal(llm.usage().buckets.sleep.used,1)
  assert.equal(llm.usage().gates.daily.used,0)
  assert.equal(attempts,1)
  assert.equal(calls[0].aborted,true)
  const cloud=createEmbedder({mode:'cloud',endpoint,model:'fixture',getApiKey:()=>credential,fetchFn,timeoutMs:20})
  assert.equal(await cloud.index([{id:'a',content:'样本'}]),0)
  assert.equal(cloud.status().errorCode,'timeout')
  assert.equal(calls[1].aborted,true)
  assert.equal(cloud.status().vectors,0)
  assert.equal(await cloud.index([{id:'a',content:'样本'}],{signal:controller.signal}),0)
  assert.equal(attempts,2)
})

test('Round 3：空内容且 length/max_output_tokens 截断保留 truncated 与归一化 finishReason，ProviderError 透传不污染普通错误', async () => {
  const { ProviderError, runProvider } = await import('./providers.js')
  for (const rawReason of ['LENGTH', 'max_tokens', 'max-tokens', 'MAX_OUTPUT_TOKENS']) {
    const r = await generateText({ ...input, fetchFn: async () => response({ choices: [{ message: { content: '   ' }, finish_reason: rawReason }] }) })
    assert.equal(r.ok, false)
    assert.equal(r.errorCode, 'bad_response')
    assert.equal(r.truncated, true, rawReason)
    assert.equal(r.finishReason, rawReason.toLowerCase())
  }
  const okUpper = await generateText({ ...input, fetchFn: async () => response({ choices: [{ message: { content: '截断前' }, finish_reason: 'LENGTH' }] }) })
  assert.equal(okUpper.ok, true)
  assert.equal(okUpper.finishReason, 'length')
  assert.equal('truncated' in okUpper, false, '成功返回结构保持与基线一致')

  const nullEmpty = await generateText({ ...input, fetchFn: async () => response({ choices: [{ message: { content: null }, finish_reason: 'max_output_tokens' }] }) })
  assert.equal(nullEmpty.truncated, true)

  const pe = new ProviderError({ errorCode: 'bad_response', finishReason: 'length', truncated: true })
  assert.equal(pe.finishReason, 'length')
  assert.equal(pe.truncated, true)
  const propagated = await runProvider({ timeoutMs: 1000 }, async () => { throw pe })
  assert.deepEqual(propagated, { ok: false, errorCode: 'bad_response', truncated: true, finishReason: 'length' })

  const normalErr = await runProvider({ timeoutMs: 1000 }, async () => { throw new ProviderError({ errorCode: 'network', status: 500 }) })
  assert.deepEqual(normalErr, { ok: false, errorCode: 'network', status: 500 })
})

test('Round 16：choice.finish_reason 空串不遮蔽顶层 stop_reason；空文本 length 截断同样校验 usage.total_tokens', async () => {
  for (const emptyFr of ['', '   ']) {
    const r = await generateText({ ...input, fetchFn: async () => response({
      stop_reason: 'max_tokens',
      choices: [{ message: { content: '' }, finish_reason: emptyFr }],
    }) })
    assert.equal(r.ok, false)
    assert.equal(r.errorCode, 'bad_response')
    assert.equal(r.truncated, true, `finish_reason=${JSON.stringify(emptyFr)} 不得遮蔽 stop_reason`)
    assert.equal(r.finishReason, 'max_tokens')
  }
  const badTotal = await generateText({ ...input, fetchFn: async () => response({
    choices: [{ message: { content: '' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 99 },
  }) })
  assert.equal(badTotal.ok, false)
  assert.equal(badTotal.errorCode, 'bad_response')
  assert.equal(badTotal.truncated, undefined, '账单矛盾的空文本 length 响应不得标 truncated')
})
