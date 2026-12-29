import test from 'node:test'
import assert from 'node:assert/strict'
import {getEventListeners} from 'node:events'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as turn} from 'node:timers/promises'
import {createBrain} from '../src/core/brain.js'
import {createNerve} from '../../panel/src/nerve.js'
import {registerWebSearch} from '../../panel/src/web-search.js'
import {searchWeb,tavilySearch} from '../src/core/web.js'
import {bingPage,so360Page,publicLookup,resp} from '../src/core/_fake-web.js'

const never=()=>new Promise(()=>{})
const result=[{title:'平湖天气合成示例',url:'https://test.invalid/item',snippet:'天气晴朗'}]
function watch(promise) {
  const observed={}
  promise.then(value=>{observed.value=value},error=>{observed.error=error})
  return observed
}
function slow(onCancel) {
  return new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([123]))},cancel:onCancel}))
}

for(const channel of ['tavily','free']){
  test('收到响应头后取消仍关闭正文，不启动回退，也不更改工具错误 '+channel,async t=>{
    const root=mkdtempSync(join(tmpdir(),'web-body-'))
    const b=createBrain({dataRoot:root})
    t.after(()=>{b.studio.close();b.store.close();rmSync(root,{recursive:true,force:true})})
    Object.assign(b.config,{modelEnabled:false,embedMode:'off',searchProvider:channel})
    if(channel==='tavily') b.saveSecret('search','synthetic-search-value')
    await b.search('合成天气',{fetchFn:async()=>{throw Error('offline')},lookup:publicLookup})
    const old=b.view().tools.search.lastError
    assert.ok(old)
    t.mock.timers.enable({apis:['setTimeout']})
    const controller=new AbortController()
    let calls=0,cancelled=0,signal
    const r=watch(b.search('平湖天气',{signal:controller.signal,lookup:publicLookup,timeoutMs:50,fetchFn:async(_,opts)=>{
      calls++
      signal=opts.signal
      return slow(()=>{cancelled++})
    }}))
    await turn()
    controller.abort()
    await turn()
    assert.equal(r.value?.aborted,true)
    assert.equal(signal.aborted,true)
    assert.equal(cancelled,1)
    assert.equal(getEventListeners(controller.signal,'abort').length,0)
    t.mock.timers.tick(500)
    await turn()
    assert.equal(calls,1)
    assert.deepEqual(b.view().tools.search.lastError,old)
  })
}

test('Tavily 的 JSON 未返回时仍受原期限约束，免费服务得到自己的完整期限',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const calls=[]
  const r=watch(searchWeb('平湖天气',{tavilyKey:'fixture',timeoutMs:40,lookup:publicLookup,fetchFn:async(url,{signal})=>{
    calls.push(signal)
    if(calls.length===1)return {ok:true,status:200,json:never}
    return new Promise(resolve=>{ setTimeout(()=>resolve(resp({body:bingPage(result)})),30) })
  }}))
  await turn()
  t.mock.timers.tick(40)
  await turn()
  assert.equal(calls.length,2)
  assert.equal(calls[0].aborted,true)
  assert.equal(calls[1].aborted,false)
  t.mock.timers.tick(30)
  await turn()
  assert.equal(r.value?.engine,'必应')
  assert.match(r.value.skipped[0],/请求超时/)
  assert.equal(calls.length,2)
})

test('读流超时释放 reader，慢服务只降级一次，不把半截内容当作已搜索',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let cancelled=0,calls=0
  const r=watch(searchWeb('平湖天气',{timeoutMs:50,lookup:publicLookup,fetchFn:async()=>{
    calls++
    return calls===1 ? slow(()=>{cancelled++;return never()}) : resp({body:so360Page(result)})
  }}))
  await turn()
  t.mock.timers.tick(50)
  await turn()
  assert.equal(calls,2)
  assert.equal(cancelled,1)
  assert.equal(r.value?.engine,'360')
  assert.match(r.value.skipped[0],/^必应：请求超时/)
})

test('卡住的 DNS 也计入该通道期限，迟到的地址不得重发',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let lookups=0,requests=0
  const gate=Promise.withResolvers()
  const r=watch(searchWeb('平湖天气',{timeoutMs:50,
    lookup:()=>++lookups===1?gate.promise:publicLookup(),
    fetchFn:async()=>{requests++;return resp({body:so360Page(result)})}}))
  await turn()
  t.mock.timers.tick(50)
  await turn()
  assert.equal(r.value?.engine,'360')
  gate.resolve(await publicLookup())
  await turn()
  assert.equal(requests,1)
})

test('Tavily 直接调用的响应头与慢正文共用截止点',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  let cancelled=0
  const r=watch(tavilySearch('平湖天气',{key:'fixture',timeoutMs:50,
    fetchFn:()=>new Promise(resolve=>{ setTimeout(()=>resolve(slow(()=>cancelled++)),30) })}))
  await turn()
  t.mock.timers.tick(30)
  await turn()
  t.mock.timers.tick(20)
  await turn()
  assert.match(r.error?.message,/请求超时/)
  assert.equal(cancelled,1)
})

test('宿主回合在读正文时结束，工具停止、不重试也不记录失败',async t=>{
  const root=mkdtempSync(join(tmpdir(),'search-turn-'))
  const brain=createBrain({dataRoot:root})
  Object.assign(brain.config,{modelEnabled:false,embedMode:'off',searchProvider:'free',speakEnabled:false})
  let tool,calls=0,cancelled=0
  const ctx={tools:{register(spec){tool=spec}}}
  const nerve=createNerve({ctx,brain,route:{routeIncoming:()=> 'receive'}})
  t.after(()=>{nerve.stop();brain.studio.close();brain.store.close();rmSync(root,{recursive:true,force:true})})
  registerWebSearch(ctx,brain)
  const search=brain.search.bind(brain)
  brain.search=(q,opts)=>search(q,{...opts,lookup:publicLookup,fetchFn:async()=>{
    calls++
    return slow(()=>{cancelled++})
  }})
  await nerve.handleEvent('session',{type:'user/message',data:{role:'user',source:{kind:'user'},content:'查合成天气'}})
  const observed=watch(tool.execute({query:'平湖天气'},{agent:{session:{id:'session'}}}))
  await turn()
  assert.equal(calls,1)
  await nerve.handleEvent('session',{type:'turn/end'})
  await turn()
  assert.equal(observed.value,'Unavailable')
  assert.equal(cancelled,1)
  assert.equal(calls,1)
  assert.equal(brain.view().tools.search.lastError,null)
})

test('成功的流式 JSON 和跳转响应正常处理，父信号监听及时释放',async()=>{
  const controller=new AbortController()
  const settings={signal:controller.signal,lookup:publicLookup}
  const direct=await tavilySearch('平湖天气',{...settings,key:'fixture',fetchFn:async()=>Response.json({results:result})})
  assert.equal(direct[0].title,result[0].title)
  let redirects=0,calls=0
  const free=await searchWeb('平湖天气',{...settings,fetchFn:async()=>++calls===1
    ? new Response(new ReadableStream({cancel(){redirects++}}),{status:302,headers:{location:'/example'}})
    : new Response(bingPage(result))})
  assert.equal(free.engine,'必应')
  assert.equal(calls,2)
  assert.equal(redirects,1)
  assert.equal(getEventListeners(controller.signal,'abort').length,0)
})
