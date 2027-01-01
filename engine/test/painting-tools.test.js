// 合成请求与假 DNS；原生建连路径用 node:https 的测试替身检查，不发网络请求。
import test from 'node:test'
import assert from 'node:assert/strict'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { EventEmitter, getEventListeners } from 'node:events'
import { crc32 } from 'node:zlib'
import { paint } from '../src/core/tools.js'
import { IMAGE_BYTES } from '../src/core/painting-image.js'
import { downloadPainting } from '../src/core/painting-network.js'
import { setImmediate as flush } from 'node:timers/promises'
import { publicLookup } from '../src/core/_fake-web.js'

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const samples={
  png,
  gif:'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
  webp:'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA',
  jpg:Buffer.concat([Buffer.from('ffd8ffdb004300','hex'),Buffer.alloc(64,1),
    Buffer.from('ffc0000b080001000101011100ffc400260001','hex'),Buffer.alloc(16),
    Buffer.from('1001','hex'),Buffer.alloc(16),Buffer.from('ffda0008010100003f003fffd9','hex')]).toString('base64'),
}
const bytes=Buffer.from(png,'base64')
const service={baseUrl:'https://model.example.test/v1/images/generations/',apiKey:'fake-image-credential',model:'test-image'}
const dash={...service,protocol:'dashscope',baseUrl:''}
const cdn='https://cdn.example.test/source'
const json=Response.json.bind(Response)
const pngResponse=()=>new Response(bytes,{headers:{'content-type':'image/png'}})
const openUrl=(url=cdn)=>json({data:[{url}]})
const never=()=>new Promise(()=>{})
const task=(task_status='PENDING',extra={})=>json({output:{task_id:'example_1',task_status,...extra}})

async function draw(fetchFn,opts={},cfg=service) {
  const errors=[]
  const result=await paint(cfg,'合成场景',{fetchFn,lookup:publicLookup,
    onError:(message,code,noFallback,issue)=>errors.push({message,code,noFallback,issue}),...opts})
  return {result,errors}
}
function denied({result,errors},code) {
  assert.equal(result,null)
  assert.equal(errors.length,1)
  if (code) assert.equal(errors[0].code,code)
  assert.doesNotMatch(JSON.stringify(errors),/credential|example\.test|synthetic-private|<html>|Bearer|[?&]signature=/i)
}

test('同步出图可等近五分钟，仍只提交一次。到时停止，迟到结果不再入册',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for (const late of [false,true]) {
    const gate=Promise.withResolvers()
    let signal,posts=0
    const pending=draw(async(_,init)=>{signal=init.signal;posts++;return gate.promise})
    await flush()
    t.mock.timers.tick(299999)
    await flush()
    assert.equal(signal.aborted,false)
    if (late) t.mock.timers.tick(1)
    gate.resolve(json({data:[{b64_json:png}]}))
    const response=await pending
    if (late) denied(response,'timeout')
    else assert.equal(response.result.b64,png)
    assert.equal(posts,1)
  }
})

test('万相的长排队、慢查询和原图下载共用五分钟，不重置总时限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for (const late of [false,true]) {
    const requests=[],gates=Array.from({length:3},()=>Promise.withResolvers())
    const pause=Promise.withResolvers()
    const pending=draw(async(url,init)=>{
      requests.push({url,method:init.method,signal:init.signal})
      if (requests.length===1) return gates[0].promise
      if (requests.length===2) return task('RUNNING')
      return gates[requests.length-2].promise
    },{sleep:()=>pause.promise},dash)
    await flush()
    t.mock.timers.tick(70000)
    assert.equal(requests[0].signal.aborted,false)
    gates[0].resolve(task())
    await flush()
    t.mock.timers.tick(119000)
    pause.resolve()
    await flush()
    t.mock.timers.tick(50000)
    assert.equal(requests[2].signal.aborted,false)
    gates[1].resolve(task('SUCCEEDED',{results:[{url:cdn}]}))
    await flush()
    t.mock.timers.tick(60999)
    assert.equal(requests[3].signal.aborted,false)
    if(late) t.mock.timers.tick(1)
    gates[2].resolve(pngResponse())
    const response=await pending
    if(late) denied(response,'timeout')
    else assert.equal(response.result.b64,png)
    assert.deepEqual(requests.map(r=>r.method),['POST','GET','GET','GET'])
    assert.equal(requests[1].url,requests[2].url)
  }
})

test('延长绘图时限不妨碍中途取消和调用者给定的短时限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const controller=new AbortController()
  const pending=draw(never,{signal:controller.signal})
  t.mock.timers.tick(180000)
  controller.abort()
  denied(await pending,'cancelled')
  const short=draw(never,{timeoutMs:22})
  t.mock.timers.tick(22)
  denied(await short,'timeout')
})

test('拒绝状态已返回但正文卡住时不补画，其他并发请求仍可独立处理',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  for (const status of [400,403,422]) {
    const stalled=()=>new Response(new ReadableStream({start(c){
      c.enqueue(new TextEncoder().encode('synthetic-private'))
    }}),{status})
    const http=draw(stalled)
    const submit=draw(stalled,{},dash)
    const poll=draw(async(_,init)=>init.method==='POST'?task():stalled(),{},dash)
    const noResponse=draw(never)
    await flush()
    t.mock.timers.tick(60000)
    await flush()
    t.mock.timers.tick(240000)
    for (const reply of await Promise.all([http,submit,poll])) {
      denied(reply,'timeout')
      assert.equal(reply.errors[0].noFallback,true)
      assert.equal(reply.errors[0].issue,status===403?'access':'invalid_request')
    }
    assert.equal((await noResponse).errors[0].noFallback,false)
    const verified=await draw(()=>json({error:{code:'insufficient_quota'}},{status}))
    assert.equal(verified.errors[0].issue,'quota')
    assert.equal(verified.errors[0].noFallback,false)
  }
})

test('网关、参数和额度的双层错误分类只信明确的错误字段，不泄漏原文',async()=>{
  for (const [status,error,kind,issue,blocked] of [
    [200,{type:'invalid_request_error',param:'size'},'failed','size',true],
    [400,{type:'invalid_request_error',param:'size'},'failed','size',true],
    [200,{type:'invalid_request_error',param:'prompt'},'failed','invalid_request',true],
    [200,{type:'invalid_request_error',code:'insufficient_quota',param:'size'},'failed','quota',false],
    [500,{code:'gateway_timeout'},'unknown','timeout',false],
    [500,{code:504},'unknown','timeout',false],
    [500,{code:401},'failed','auth',true],
    [500,{code:504,message:'permission denied'},'failed','access',true],
    [500,{code:'model_not_found'},'failed','model',false],
    [500,{message:'job 504'},'failed','upstream',false],
  ]) {
    const response=await draw(()=>json({error,request_id:'synthetic-private'},{status}))
    denied(response,kind)
    assert.equal(response.errors[0].issue,issue)
    assert.equal(response.errors[0].noFallback,blocked)
  }
})

test('万相只采用匹配任务的终态，保留拒绝和额度分类',async()=>{
  for (const [task_id,task_status,code,kind,issue,blocked] of [
    ['unrelated','CANCELED','TaskCanceled','unknown',undefined,false],
    ['example_1','CANCELLED','TaskCanceled','cancelled',undefined,false],
    ['example_1','FAILED','DataInspectionFailed','failed','policy',true],
    ['example_1','FAILED','InsufficientQuota','failed','quota',false],
  ]) {
    const calls=[]
    const response=await draw((url,init)=>{
      calls.push(init.method)
      return init.method==='POST' ? task() : json({code:'TaskError',output:{task_id,task_status,code}})
    },{},dash)
    denied(response,kind)
    assert.equal(response.errors[0].issue,issue)
    assert.equal(response.errors[0].noFallback,blocked)
    assert.deepEqual(calls,['POST','GET'])
  }
})

test('兼容接口把网关错误嵌套在正常响应中时保留未知状态，明确拒绝优先',async()=>{
  for (const code of [408,'502',504,'520',522,'524']) {
    const response=await draw(()=>json({error:{code}}))
    denied(response,'unknown')
    assert.equal(response.errors[0].issue,[408,504,524].includes(+code)?'timeout':'upstream')
    const rejected=await draw(()=>json({error:{code,message:'permission denied'}}))
    denied(rejected,'failed')
    assert.equal(rejected.errors[0].noFallback,true)
  }
})

test('兼容 data / images、带类型的 base64 和四种图片，尺寸规整，原地址不重复追加',async()=>{
  for (const [ext,b64] of Object.entries(samples)) {
    let request
    const {result,errors}=await draw(async(url,init)=>{
      request={url,init}
      return json({data:[{b64_json:b64}]})
    },{size:'1024*1536'})
    assert.deepEqual(result,{b64,ext})
    assert.deepEqual(errors,[])
    assert.equal(request.url,'https://model.example.test/v1/images/generations')
    assert.equal(request.init.redirect,'manual')
    assert.equal(request.init.credentials,'omit')
    assert.equal(JSON.parse(request.init.body).size,'1024x1536')
  }
  const {result}=await draw(async()=>json({images:[{base64:'data:image/png;base64,'+png}]}))
  assert.deepEqual(result,{b64:png,ext:'png'})
})

test('网关的显式成功码不会误杀真图片，拒绝与无效结果仍然优先',async()=>{
  for (const code of ['0','200',200,'OK']) {
    const {result}=await draw(async()=>json({code,data:[{code,b64_json:png}]}))
    assert.deepEqual(result,{b64:png,ext:'png'})
    denied(await draw(async()=>json({code,data:[{code,b64_json:png,error:'rejected'}]})))
    denied(await draw(async()=>json({code,data:[{code,b64_json:'bad'}]})))
  }
  denied(await draw(async()=>json({code:'ERR',data:[{code:200,b64_json:png}]})))
})

test('万相任务查询遇短时网关错误仅再查一次原任务，绝不再发 POST',async()=>{
  for (const status of [429,502,504]) {
    const calls=[]
    const {result}=await draw(async(url,init)=>{
      calls.push([url,init.method])
      if (calls.length===1) return task()
      if (calls.length===2) return new Response(null,{status})
      if (calls.length===3) return task('SUCCEEDED',{results:[{url:cdn,code:'0'}]})
      return pngResponse()
    },{sleep:async()=>{}},dash)
    assert.deepEqual(calls.map(c=>c[1]),['POST','GET','GET','GET'])
    assert.equal(calls[1][0],calls[2][0])
    assert.equal(result?.b64,png)
  }
  for (const [status,body,expected] of [
    [502,{},3],[500,{error:{code:'504'}},3],[500,{error:{code:'gateway_timeout',message:'permission denied'}},2],
    [429,{code:'insufficient_quota'},2],[502,{code:'DataInspectionFailed'},2],[401,{},2],
  ]) {
    let calls=0
    const failure=await draw(async(_,init)=>{
      if (++calls===1) return task()
      assert.equal(init.method,'GET')
      return json(body,{status})
    },{sleep:async()=>{}},dash)
    denied(failure,'unknown')
    assert.equal(calls,expected)
  }
})

test('错误尺寸、空提示、错误协议地址和取消在提交前结束',async()=>{
  let calls=0
  const fetchFn=async()=>{calls++}
  for (const size of ['0x1','2x2','9999x9999','1e2x256','1024x1024x1',{},[]]) denied(await draw(fetchFn,{size}),'failed')
  assert.equal(await paint(service,' ',{fetchFn}),null)
  for (const baseUrl of ['file:///request','https://user:pw@example.invalid','not-a-url']) denied(await draw(fetchFn,{}, {...service,baseUrl}))
  denied(await draw(fetchFn,{signal:AbortSignal.abort(new Error('synthetic-private'))}),'cancelled')
  assert.equal(calls,0)
})

test('非图片、类型伪装、字节截断、损坏与超大像素都拒绝，不降级入册',async()=>{
  const giant=Buffer.from(bytes)
  giant.writeUInt32BE(65535,16)
  giant.writeUInt32BE(crc32(giant.subarray(12,29)),29)
  const corrupt=Buffer.from(bytes)
  corrupt[45]^=1
  const wrongData=Buffer.from(corrupt)
  wrongData.writeUInt32BE(crc32(wrongData.subarray(37,52)),52)
  for (const b64_json of ['','QUJD','!!!!',png+'#',png+'=',{},bytes.subarray(0,16).toString('base64'),
    giant.toString('base64'),corrupt.toString('base64'),wrongData.toString('base64'),'data:image/jpeg;base64,'+png,
    ...Object.values(samples).map(value=>Buffer.from(value,'base64').subarray(0,-2).toString('base64'))]) {
    denied(await draw(async()=>json({data:[{b64_json,url:cdn}]})),'image-unavailable')
  }
  for (const response of [
    ()=>new Response('<html>',{headers:{'content-type':'image/png'}}),
    ()=>new Response(bytes,{headers:{'content-type':'image/jpeg'}}),
    ()=>new Response(bytes,{headers:{'content-type':'text/html'}}),
  ]) denied(await draw(async(_,init)=>init.method==='POST'?openUrl():response(),{download:true}),'image-unavailable')
})

test('外部错误内容与凭据不进入诊断，模型提交不跟随重定向',async()=>{
  const privateText='synthetic-private Bearer '+service.apiKey+' '+cdn
  for (const [fake,state] of [
    [()=>{ throw Error(privateText) },'unknown'],
    [()=>json({error:{message:privateText},data:[{b64_json:png}]}),'failed'],
    [()=>new Response(privateText,{status:401}),'failed'],
    [()=>new Response(privateText,{status:307,headers:{location:cdn}}),'failed'],
  ]) {
    let count=0
    denied(await draw(async()=>{count++;return fake()}),state)
    assert.equal(count,1)
  }
  for (const output of [
    {task_id:'../../another-task'},
    {task_id:'other',task_status:'SUCCEEDED',results:[{url:cdn}]},
    {task_id:'example_1',task_status:'FAILED',code:privateText,message:privateText},
    {task_id:'example_1',task_status:privateText},
  ]) {
    let calls=0
    const expected=output.task_status==='FAILED' ? 'failed' : 'unknown'
    denied(await draw(async()=>++calls===1 ? task() : json({output}),{},dash),expected)
    assert.equal(calls,2)
  }
  for (const [state,expected] of [['FAILED','failed'],['CANCELED','cancelled'],['UNKNOWN','unknown']]) {
    let calls=0
    denied(await draw(async()=>{calls++;return task(state)}, {},dash),expected)
    assert.equal(calls,1)
  }
  denied(await draw(async()=>json({code:401,data:[{b64_json:png}]})),'image-unavailable')
})

test('不可信地址和混合 DNS 结果不会触发第二次请求，重定向必须逐跳复查',async()=>{
  const blocked=['http://127.0.0.1/','http://[::1]/','http://[::ffff:7f00:1]/','https://localhost/',
    'https://printer.local/','file:///local','https://user:pw@example.invalid/art',
    cdn+'?key='+service.apiKey, cdn+'?key=fake%2Dimage%2Dcredential','javascript:alert(1)']
  for (const url of blocked) {
    let calls=0
    denied(await draw(async()=>{calls++;return openUrl(url)},{download:true}))
    assert.equal(calls,1)
    denied(await draw(async()=>++calls===2 ? openUrl() : new Response(null,{status:302,headers:{location:url}}),{download:true}))
    assert.equal(calls,3)
  }
  const answers=await publicLookup()
  for (const list of [[],[{address:'unknown'}],[...answers,{address:'127.0.0.1'}]]) {
    let calls=0
    denied(await draw(async()=>{calls++;return openUrl()},{download:true,lookup:async()=>list}))
    assert.equal(calls,1)
  }
})

test('结果下载只带图片请求头，不传服务凭据；公网多跳和失败时的链接降级',async()=>{
  const calls=[], names=[]
  const opts={download:true,lookup:async name=>{names.push(name);return publicLookup()}}
  const {result,errors}=await draw(async(url,init)=>{
    calls.push({url,init})
    if (calls.length===1) return openUrl()
    if (calls.length===2) return new Response(null,{status:302,headers:{location:'https://other.example.test/file.png'}})
    return pngResponse()
  },opts)
  assert.deepEqual(result,{b64:png,ext:'png'})
  assert.deepEqual(errors,[])
  assert.deepEqual(names,['cdn.example.test','other.example.test'])
  assert.equal(calls[0].init.headers.authorization,'Bearer '+service.apiKey)
  for (const {init} of calls.slice(1)) {
    assert.equal(init.method,'GET')
    assert.equal(init.redirect,'manual')
    assert.equal(init.credentials,'omit')
    assert.doesNotMatch(JSON.stringify(init),/credential"|fake-image|authorization|cookie|Bearer/i)
  }
  const fallback=await draw(async(_,init)=>init.method==='POST'?openUrl():new Response(null,{status:503}),opts)
  assert.deepEqual(fallback.result,{url:cdn,ephemeral:true})
  assert.equal(fallback.errors[0].code,'image-unavailable')
})

test('原生 HTTPS 下载只使用第一次已验证的 DNS 结果，保留 TLS 域名且不复用连接',async t=>{
  let count=0, options, dest
  const lookup=async()=>++count===1 ? publicLookup() : [{address:'127.0.0.1',family:4}]
  const get=t.mock.method(https,'get',(url,init,accept)=>{
    dest=url
    options=init
    const stream=Readable.from([bytes])
    stream.statusCode=200
    stream.headers={'content-type':'image/png'}
    accept(stream)
    return new EventEmitter()
  })
  syncBuiltinESMExports()
  t.after(()=>{get.mock.restore();syncBuiltinESMExports()})
  const result=await downloadPainting(new URL(cdn),service.apiKey,{lookup},new AbortController().signal)
  assert.equal(result.b64,png)
  assert.equal(options.agent,false)
  assert.equal(dest.hostname,'cdn.example.test')
  const expected=await publicLookup()
  options.lookup(dest.hostname,{all:true},(err,entries)=>{assert.equal(err,null);assert.deepEqual(entries,expected)})
  options.lookup(dest.hostname,{},(err,address,family)=>{assert.equal(err,null);assert.deepEqual({address,family},expected[0])})
  assert.equal(count,1)
  assert.equal(get.mock.callCount(),1)
  assert.ok(!('authorization' in options.headers))
})

test('模型 JSON 与图片在传输过程中实际限流，超限马上取消读取',async()=>{
  for (const stage of ['declared','json','image']) {
    let cancelled=false, calls=0
    const body=new ReadableStream({
      start(controller) {
        if (stage!=='declared') {
          controller.enqueue(new Uint8Array(IMAGE_BYTES))
          controller.enqueue(new Uint8Array(stage==='image'?1:4*1024*1024))
        }
      },
      cancel(){cancelled=true},
    })
    const response=new Response(body,{headers:stage==='declared'?{'content-length':String(32*1024*1024)}:{}})
    denied(await draw(async()=>++calls===1 && stage==='image'?openUrl():response,{download:true,timeoutMs:1500}))
    assert.equal(cancelled,true)
    assert.equal(calls,stage==='image'?2:1)
  }
})

test('整体超时覆盖头部、JSON 读取、轮询等待、DNS 和下载体，不留下可继续的请求', async()=>{
  for (const stage of ['submit','json','wait','dns','download']) {
    let cancelled=false, calls=0, signal
    const hanging=()=>new Response(new ReadableStream({ cancel(){cancelled=true} }))
    const result=await draw(async(_,init)=>{
      signal=init.signal
      calls++
      if (stage==='submit') return never()
      if (stage==='json') return hanging()
      if (stage==='wait') return task()
      return calls===1 ? openUrl() : hanging()
    },{timeoutMs:65,download:true,sleep:never,lookup:stage==='dns'?never:publicLookup},stage==='wait'?dash:service)
    denied(result,'timeout')
    assert.equal(calls,stage==='wait'||stage==='download'?2:1)
    if (stage==='json'||stage==='download') assert.equal(cancelled,true)
    if (stage==='submit'||stage==='download') assert.ok(signal.aborted)
  }
})

test('取消等待中、轮询中和读取中都停止，迟到的成功不能再触发下载或写画册',async()=>{
  for (const stage of ['submit','poll','json','dns','download']) {
    const controller=new AbortController()
    const started=Promise.withResolvers(), late=Promise.withResolvers()
    let calls=0, cancelled=false
    const slow=()=>{started.resolve();return late.promise}
    const holding=()=>new Response(new ReadableStream({pull:()=>{started.resolve()},cancel(){cancelled=true}}))
    const painting=draw(async()=>{
      calls++
      if (stage==='submit') return slow()
      if (stage==='poll') return task()
      if (stage==='json') return holding()
      return calls===1?openUrl():holding()
    },{signal:controller.signal,download:true,timeoutMs:1500,sleep:slow,lookup:stage==='dns'?slow:publicLookup},
    stage==='poll'?dash:service)
    await started.promise
    controller.abort(Error('synthetic-private'))
    denied(await painting,'cancelled')
    late.resolve(stage==='dns'?await publicLookup():openUrl())
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(calls,stage==='poll'||stage==='download'?2:1)
    if (stage==='json'||stage==='download') assert.equal(cancelled,true)
    assert.equal(getEventListeners(controller.signal,'abort').length,0)
  }
})

test('扁平错误与图片项内的已知拒绝按服务结果分类，网关未明仍须核对',async()=>{
  for (const [record,issue,blocked] of [
    [{code:403,message:'insufficient_quota'},'quota',false],
    [{code:401},'auth',true],
    [{code:'DataInspectionFailed'},'policy',true],
    [{type:'invalid_request_error',param:'size'},'size',true],
    [{code:'gateway_timeout'},'timeout',false],
    [{type:'upstream_timeout'},'timeout',false],
    [{error:{type:'gateway_timeout'}},'timeout',false],
  ]) for (const data of [record,{data:[record]}]) {
    const response=await draw(()=>json(data))
    denied(response,issue==='timeout'?'unknown':'failed')
    assert.equal(response.errors[0].issue,issue)
    assert.equal(response.errors[0].noFallback,blocked)
  }
})

test('原图和明确拒绝同时出现时不采纳、不取图、不补画',async()=>{
  const result={b64_json:png}
  for (const refusal of [{finish_reason:'content_filter'},{code:403},{error:{code:'permission_denied'}}]) {
    for (const payload of [{...refusal,data:[result]},{output:refusal,data:[result]},{data:[{...result,...refusal}]}]) {
      const response=await draw(()=>json(payload))
      denied(response,'image-unavailable')
      assert.equal(response.errors[0].noFallback,true)
    }
    const done={task_id:'example_1',task_status:'SUCCEEDED',results:[{url:cdn}]}
    for (const payload of [{...refusal,output:done},{output:{...done,...refusal}},
      {output:{...done,results:[{url:cdn,...refusal}]}}]) {
      const calls=[]
      const response=await draw((_,init)=>{
        calls.push(init.method)
        return calls.length===1 ? task() : calls.length===2 ? json(payload) : pngResponse()
      },{},dash)
      denied(response)
      assert.equal(response.errors[0].noFallback,true)
      assert.deepEqual(calls,['POST','GET'])
    }
  }
})

test('说明提到政策不丢弃正常原图，明确拒绝文案和结构化错误仍阻断',async()=>{
  const data=[{b64_json:png}]
  for (const message of ['Check content policy.', 'Content policy check passed.']) {
    const ok=await draw(()=>json({code:200,message,data}))
    assert.deepEqual(ok.result,{b64:png,ext:'png'})
    const deniedWithNote=await draw(()=>json({message,finish_reason:'content_filter',data}))
    denied(deniedWithNote,'image-unavailable')
    assert.equal(deniedWithNote.errors[0].noFallback,true)
    const failed=await draw(()=>json({message},{status:400}))
    assert.equal(failed.errors[0].noFallback,true)
  }
  for (const message of ['Permission denied','Content policy violation','Request rejected due to content policy.','Refused by content policy.']) {
    const conflict=await draw(()=>json({message,data}))
    denied(conflict,'image-unavailable')
    assert.equal(conflict.errors[0].noFallback,true)
  }
})
