// 合成 SSE、时钟和未完成的只读请求。断网运行，不依赖 DSH 或浏览器。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as React from './mini-react.mjs'

const source=readFileSync(new URL('../client.js',import.meta.url),'utf8')
const flush=()=>new Promise(resolve=>setImmediate(resolve))
function fixture(t,{polling=false,late=false}={}) {
  React.resetInstances()
  const intervals=new Map(), timers=new Map(), calls=[], streams=[]
  const timer=map=>(fn,ms)=>{const id=Symbol();map.set(id,{fn,ms});return id}
  let factory, Status, Settings
  const noop=()=>{}
  const win={location:{origin:'https://panel.invalid'},__ModuleLoader__:{load:d=>{factory=d.factory}}}
  const doc={baseURI:'https://panel.invalid/ui/',head:{appendChild:noop},createElement:()=>({dataset:{}}),
    querySelector:()=>null,addEventListener:noop,removeEventListener:noop}
  class Events {
    constructor(url){assert.equal(url,'/ui/api/lianxi/events');streams.push(this)}
    addEventListener(name,fn){this[name]=fn}
    close(){this.closed=true}
  }
  const fetch=(url,init)=>new Promise((resolve,reject)=>{
    const call={url,signal:init.signal,method:init.method,answer:body=>resolve(Response.json(body))}
    calls.push(call)
    if(!late) init.signal?.addEventListener('abort',()=>reject(new DOMException('cancel','AbortError')),{once:true})
  })
  new Function('window','document','fetch','EventSource','setInterval','clearInterval','setTimeout','clearTimeout',source)(
    win,doc,fetch,polling?undefined:Events,timer(intervals),id=>intervals.delete(id),timer(timers),id=>timers.delete(id))
  const tr=(key,args)=>args?.reason ? key+":"+args.reason : key
  factory(()=>React).apply({effect:fn=>fn(),locale:{bind:()=>tr,register:noop},sidebarRightTabs:{register:noop},
    slots:{inject:(_,fn)=>fn(),register:({key},fn)=>{
      if(key?.endsWith('#status'))Status=fn
      if(key?.endsWith('#settings'))Settings=fn
    }}})
  t.after(()=>React.unmountAll())
  return {calls,intervals,timers,streams,status:()=>React.renderToMarkup(Status,{t:tr}),
    settings:()=>React.renderToMarkup(Settings,{t:tr}),tree:()=>React.renderToTree(Settings,{t:tr}),
    push:status=>streams.at(-1).message({data:JSON.stringify({type:'status',status})})}
}

test('SSE 恢复立即取消在途轮询，反复断开不堆叠，最后卸载清理',async t=>{
  const f=fixture(t)
  f.status()
  const [s]=f.streams
  for(let i=0;i<8;i++) {
    s.error();s.error()
    assert.equal(f.calls.length,i+1)
    assert.equal(f.intervals.size,1)
    const poll=f.calls.at(-1)
    assert.equal(poll.url,'/ui/api/lianxi/status')
    assert.equal(poll.method,'GET')
    if(i===7)React.unmountAll()
    else f.push({config:{engineEnabled:true}})
    assert.equal(poll.signal?.aborted,true)
    await flush()
    assert.equal(f.intervals.size,0)
    assert.equal(f.timers.size,0)
  }
  assert.equal(s.closed,true)
  s.error()
  assert.equal(f.calls.length,8)
})

test('轮询挂起时不并发，读超时后仍可恢复，不能锁死后续请求',async t=>{
  const f=fixture(t,{polling:true})
  f.status()
  const [{fn:tick}]=f.intervals.values()
  tick()
  assert.equal(f.calls.length,1)
  const [deadline]=f.timers.values()
  assert.ok(deadline?.ms>0 && deadline.ms<=60_000)
  deadline.fn()
  await flush()
  assert.equal(f.calls[0].signal.aborted,true)
  tick()
  assert.equal(f.calls.length,2)
  f.calls[1].answer({ok:true,status:{config:{engineEnabled:true}}})
  await flush()
  assert.match(f.status(),/data-lianxi-status="ready"/)
  React.unmountAll()
  assert.equal(f.intervals.size,0)
  assert.equal(f.timers.size,0)
})

test('新配置和同修订号撤权回收旧读取，忽略仍然到达的旧所有者响应',async t=>{
  const f=fixture(t,{late:true})
  f.settings()
  const config={engineEnabled:true}
  f.push({config,studio:true,configRevision:1})
  f.push({config,studio:true,configRevision:2})
  f.push({config,configRevision:2})
  assert.equal(f.calls.length,3)
  const [a,b,c]=f.calls
  assert.equal(a.signal?.aborted,true)
  assert.equal(b.signal?.aborted,true)
  c.answer({ok:true,config,configRevision:2})
  await flush()
  for(const old of [a,b])old.answer({ok:true,config,secret:{configured:true,masked:'STALE'},configRevision:2})
  await flush()
  const markup=f.settings()
  assert.match(markup,/data-lianxi-settings="ready"/)
  assert.doesNotMatch(markup,/STALE|data-lianxi-model-key-input/)
  assert.equal(f.calls.length,3)
  assert.equal(f.timers.size,0)
})

test('挂起的配置和宿主模型目录在卸载时取消，慢枚举允许充足时间',async t=>{
  const f=fixture(t)
  f.settings()
  assert.equal(f.calls.length,1)
  React.unmountAll()
  assert.equal(f.calls[0].signal?.aborted,true)
  await flush()
  f.settings()
  f.calls.at(-1).answer({ok:true,config:{engineEnabled:true},secret:{configured:false}})
  await flush()
  f.settings()
  const models=f.calls.at(-1)
  assert.equal(models.url,'/ui/api/lianxi/models')
  assert.equal(models.signal?.aborted,false)
  const [deadline]=f.timers.values()
  assert.ok(deadline?.ms>=120_000&&Number.isFinite(deadline.ms))
  React.unmountAll()
  await flush()
  assert.equal(models.signal.aborted,true)
  assert.equal(f.timers.size,0)
})

test('卸载时只取消读取，不取消或重新投递已提交的设置写入',async t=>{
  const f=fixture(t)
  f.settings()
  const config={engineEnabled:true}
  f.calls[0].answer({ok:true,config,configRevision:3,secret:{configured:false}})
  await flush()
  f.push({config,studio:true,configRevision:3})
  const elements=n=>n&&typeof n==='object'?[n,...n.children.flatMap(elements)]:[]
  const toggle=elements(f.tree()).find(n=>n.props?.['aria-label']==='settings.features.engine')
  toggle.props.onClick()
  const writes=()=>f.calls.filter(c=>c.method==='POST')
  assert.equal(writes().length,1)
  const [write]=writes()
  assert.equal(write.url,'/ui/api/lianxi/config')
  React.unmountAll()
  await flush()
  assert.notEqual(write.signal?.aborted,true)
  const n=f.calls.length
  write.answer({ok:true,config,configRevision:1})
  await flush()
  assert.equal(f.calls.length,n)
  assert.equal(writes().length,1)
  assert.equal(f.timers.size,0)
})

test('自主鉴权失败与探针取消显示受控提示，恢复连接后移除暂停提示',async t=>{
  const f=fixture(t)
  const config={engineEnabled:true,modelEnabled:true,chatChannel:'host',chatHostProvider:'demo',chatModel:'fixture'}
  f.settings()
  f.calls[0].answer({ok:true,config,configRevision:1,secret:{configured:false}})
  await flush()
  f.push({config,studio:true,configRevision:1,model:{connected:false,autoPaused:true}})
  assert.match(f.settings(),/settings.model.autoPaused/)
  f.push({config,studio:true,configRevision:1,model:{connected:true}})
  assert.doesNotMatch(f.settings(),/settings.model.autoPaused/)
  const elements=n=>n&&typeof n==='object'?[n,...n.children.flatMap(elements)]:[]
  for(const [dispatch,key] of [['not-started','notStarted'],['unconfirmed','unconfirmed'],['PRIVATE_DETAIL','aborted']]){
    const button=elements(f.tree()).find(n=>n.props?.['data-lianxi-model-test']===true)
    const done=button.props.onClick()
    const request=f.calls.at(-1)
    assert.equal(request.url,'/ui/api/lianxi/model-test')
    request.answer({ok:false,errorCode:'aborted',dispatch})
    await done
    await flush()
    const markup=f.settings()
    assert.ok(markup.includes('settings.model.error.'+key))
    assert.doesNotMatch(markup,/PRIVATE_DETAIL/)
  }
})

for(const late of [false,true]) test('成员首帧撤销已读或在途的同版本所有者配置，旧读取迟到 '+late,async t=>{
  const f=fixture(t,{late:true})
  f.settings()
  const [old]=f.calls
  const config={engineEnabled:true}
  const owner={ok:true,config:{...config,chatModel:'PRIVATE_MODEL'},secret:{configured:true,masked:'STALE'},configRevision:1}
  if (!late) {
    old.answer(owner)
    await flush()
    assert.match(f.settings(),/data-lianxi-model-key-input/)
  }
  const member={config,configRevision:1}
  f.push(member)
  f.push(member)
  assert.doesNotMatch(f.settings(),/STALE|PRIVATE_MODEL|data-lianxi-model-key-input/)
  const reads=f.calls.filter(c=>c.url==='/ui/api/lianxi/config')
  assert.equal(reads.length,2)
  if (late) {
    assert.equal(old.signal.aborted,true)
    old.answer(owner)
    await flush()
    assert.doesNotMatch(f.settings(),/STALE|PRIVATE_MODEL|data-lianxi-model-key-input/)
  }
  reads[1].answer({ok:true,...member})
  await flush()
  assert.doesNotMatch(f.settings(),/STALE|PRIVATE_MODEL|data-lianxi-model-key-input/)
  f.push({...member,studio:true})
  assert.doesNotMatch(f.settings(),/data-lianxi-model-key-input/)
  f.calls.at(-1).answer(owner)
  await flush()
  assert.match(f.settings(),/data-lianxi-model-key-input/)
  assert.ok(f.calls.every(c=>c.method==='GET'))
})
