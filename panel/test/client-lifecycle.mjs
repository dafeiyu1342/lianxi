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
    const call={url,signal:init.signal,method:init.method,body:init.body && JSON.parse(init.body),answer:body=>resolve(Response.json(body))}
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

async function modelPanel(t,patch={}) {
  const f=fixture(t)
  const config={engineEnabled:true,modelEnabled:true,chatChannel:'custom',chatApiEndpoint:'https://alpha.invalid/v1',
    chatModel:'alpha',chatHeaders:{'X-Demo':'OLD_HEADER'},chatDiscoveredModels:[{id:'alpha-only'}],
    imageProtocol:'openai',imageApiEndpoint:'https://image.invalid',embedApiEndpoint:'https://vec.invalid',
    searchApiEndpoint:'https://search.invalid',dailyLimit:30,...patch}
  const secret={configured:true,masked:'OLD_MASK'}
  const owner=(configRevision,fields=config)=>({ok:true,config:fields,configRevision,secret,secrets:{image:secret,embed:secret,search:secret}})
  f.settings()
  f.calls[0].answer(owner(1))
  await flush()
  f.push({studio:true,configRevision:1,config:{modelEnabled:true,dailyLimit:30}})
  f.settings()
  const nodes=n=>n&&typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
  const get=(id,value=true,root=f.tree())=>nodes(root).find(n=>n.props?.['data-lianxi-'+id]===value)?.props
  const field=label=>nodes(f.tree()).find(n=>n.props?.['aria-label']==='settings.'+label)?.props
  const change=async(next,rev=2)=>{
    f.push({studio:true,configRevision:rev,config:{dailyLimit:next.dailyLimit,modelEnabled:true}})
    const read=f.calls.at(-1)
    assert.equal(read.url,'/ui/api/lianxi/config')
    read.answer(owner(rev,next))
    await flush()
    f.tree()
  }
  return {...f,config,secret,get,field,change}
}

test('模型连接晚于新的预算，不能恢复旧设置和绿灯',async t=>{
  const f=await modelPanel(t)
  const result=f.get('model-connect').onClick()
  const req=f.calls.at(-1)
  assert.equal(req.url,'/ui/api/lianxi/model-connect')
  await f.change({...f.config,dailyLimit:43},3)
  assert.equal(f.field('budget.dailyLimit').value,'43')
  req.answer({ok:true,connected:true,configRevision:2,model:{connected:true},secret:f.secret,config:f.config})
  await result
  f.tree()
  assert.equal(f.field('budget.dailyLimit').value,'43')
  assert.equal(f.get('model-test-result','ok'),undefined)
  assert.equal(req.body.configRevision,1)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1)
})

for(const action of ['model-test','fetch-models','embed-test']) test('切换目标后不采纳先前的成功回执 '+action,async t=>{
  const f=await modelPanel(t)
  const result=f.get(action,action==='embed-test'?'true':true).onClick()
  const req=f.calls.at(-1)
  await f.change({...f.config,chatModel:'beta',embedModel:'new-vector'})
  req.answer({ok:true,models:[{id:'SYNTHETIC_OLD'}],configRevision:1,reply:'SYNTHETIC_OLD',latencyMs:1,dim:8})
  await result
  f.tree()
  assert.doesNotMatch(f.settings(),/SYNTHETIC_OLD|data-lianxi-(model-test|embed-test|fetch-models)-result="ok"/)
  assert.equal(f.field('model.name').value,'beta')
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1)
})

test('主地址换源即清除草稿、批量头和旧清单，不给新地址带旧鉴权头',async t=>{
  const f=await modelPanel(t)
  f.get('model-key-input').onChange({target:{value:'draft'}})
  f.get('header-batch-toggle').onClick()
  f.get('header-batch-input').onChange({target:{value:'X-New: private'}})
  f.field('model.endpoint').onChange({target:{value:'https://beta.invalid/v1'}})
  assert.equal(f.get('model-key-input').value,'')
  assert.equal(f.get('header-val',0),undefined)
  assert.equal(f.get('header-batch-input'),undefined)
  f.get('header-batch-toggle').onClick()
  assert.equal(f.get('header-batch-input').value,'')
  assert.doesNotMatch(f.settings(),/OLD_HEADER|alpha-only/)
  f.get('model-key-input').onChange({target:{value:'new'}})
  assert.equal(f.get('secret-submit').disabled,true)
  const result=f.get('model-test').onClick()
  const request=f.calls.at(-1)
  assert.deepEqual(request.body.headers,{})
  assert.equal(request.body.endpoint,'https://beta.invalid/v1')
  request.answer({ok:false,errorCode:'missing_credential',configRevision:1})
  await result
  f.field('model.endpoint').onBlur()
  assert.deepEqual(f.calls.at(-1).body.patch,{chatApiEndpoint:'https://beta.invalid/v1',chatHeaders:{},chatDiscoveredModels:[]})
})

for(const name of ['image','embed','search']) test('密钥提交绑定实际目标及版本，换源时禁用旧稿 '+name,async t=>{
  const f=await modelPanel(t)
  const secret=id=>{
    const nodes=n=>n&&typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
    const node=nodes(f.tree()).find(n=>n.props?.['data-lianxi-group']==='secret-'+name)
    return f.get('secret-'+id,true,node)
  }
  secret('input').onChange({target:{value:'demo-only'}})
  const result=secret('submit').onClick()
  const request=f.calls.at(-1)
  assert.deepEqual(request.body,{name,value:'demo-only',configRevision:1,endpoint:f.config[name+'ApiEndpoint'],
    ...name==='image'&&{imageProtocol:'openai'}})
  request.answer({ok:true,secret:{configured:true},configRevision:1})
  await result
  secret('input').onChange({target:{value:'old-target'}})
  const field=name==='embed'?'embed.cloudEndpoint':name+'.endpoint'
  f.field(field).onChange({target:{value:'https://new.invalid'}})
  f.tree()
  assert.equal(secret('input').value,'')
  assert.equal(secret('submit').disabled,true)
  f.field(field).onBlur()
  assert.equal(secret('submit').disabled,true)
  assert.equal(f.calls.at(-1).url,'/ui/api/lianxi/config')
  assert.equal(f.calls.filter(c=>c.url.endsWith('/secret')).length,1)
})

test('仅收到新版本状态帧时，旧地址草稿不得使用新版本号提前提交',async t=>{
  const f=await modelPanel(t)
  f.get('model-key-input').onChange({target:{value:'old-origin-only'}})
  const oldSubmit=f.get('secret-submit')
  assert.equal(oldSubmit.disabled,false)
  f.push({studio:true,configRevision:2,config:{dailyLimit:31}})
  const read=f.calls.at(-1)
  assert.equal(read.url,'/ui/api/lianxi/config')
  assert.equal(f.get('secret-submit').disabled,true)
  assert.equal(f.get('model-connect').disabled,true)
  assert.equal(f.get('model-test').disabled,true)
  read.answer({ok:true,configRevision:2,config:{...f.config,chatApiEndpoint:'https://beta.invalid/v1',chatHeaders:{}},
    secret:{configured:false,masked:null,mismatch:true}})
  await flush()
  f.tree()
  assert.equal(f.get('model-key-input').value,'')
  assert.match(f.settings(),/settings.secret.mismatch/)
  assert.doesNotMatch(f.settings(),/OLD_MASK|OLD_HEADER/)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0)
})

test('连接保存成功但探针未通过时撤下旧绿灯并核实配置',async t=>{
  const f=await modelPanel(t)
  f.push({studio:true,configRevision:1,config:{modelEnabled:true},model:{model:'alpha',connected:true}})
  assert.ok(f.get('model-conn','online'))
  const done=f.get('model-connect').onClick()
  f.calls.at(-1).answer({ok:false,saved:true,connected:false,configRevision:2,errorCode:'auth'})
  await done
  assert.ok(f.get('model-conn','offline'))
  assert.match(f.settings(),/settings.model.savedFail/)
  assert.equal(f.calls.at(-1).url,'/ui/api/lianxi/config')
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1)
})

test('主密钥保存携带既有配置版本，冲突后清空旧稿不写回凭据',async t=>{
  const f=await modelPanel(t)
  f.get('model-key-input').onChange({target:{value:'example'}})
  const done=f.get('secret-submit').onClick()
  const req=f.calls.at(-1)
  assert.deepEqual(req.body,{name:'main',value:'example',endpoint:f.config.chatApiEndpoint,configRevision:1})
  req.answer({ok:false,reason:'stale',message:'PRIVATE'})
  await done
  assert.equal(f.get('model-key-input').value,'')
  assert.match(f.settings(),/settings.secret.stale/)
  assert.doesNotMatch(f.settings(),/PRIVATE/)
  assert.equal(f.calls.at(-1).url,'/ui/api/lianxi/config')
})

for (const name of ['model-connect','model-test','fetch-models','embed-test']) test('在途重复请求只显示受控提示，不自动重试 '+name,async t=>{
  const f=await modelPanel(t)
  const result=f.get(name,name==='embed-test'?'true':true).onClick()
  const req=f.calls.at(-1)
  assert.equal(req.body.configRevision,1)
  req.answer({ok:false,reason:'busy',message:'PRIVATE_ERROR'})
  await result
  assert.match(f.settings(),/settings.model.busy/)
  assert.doesNotMatch(f.settings(),/PRIVATE_ERROR|settings.model.error.unknown/)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1)
})

test('渠道变更合并刷新，移除后保留草稿但不能误连，迟到清单与撤权不会回填',async t=>{
  const f=await modelPanel(t,{chatChannel:'host',chatHostProvider:'a'})
  const push=n=>f.push({studio:true,configRevision:1,modelCatalogRevision:n,config:{modelEnabled:true}})
  const advance=()=>{
    const timers=[...f.timers].filter(([,t])=>t.ms<1000)
    assert.equal(timers.length,1)
    const [id,timer]=timers[0]
    f.timers.delete(id)
    timer.fn()
    const call=f.calls.at(-1)
    assert.equal(call.url,'/ui/api/lianxi/models?providers=1')
    return call
  }
  push(0)
  f.calls.at(-1).answer({ok:true,modelCatalogRevision:0,providers:[{provider:'a',displayName:'A',models:[{id:'OLD',name:'OLD'}]}]})
  await flush()
  assert.match(f.settings(),/OLD/)
  f.field('model.name').onChange({target:{value:'in-progress'}})
  const pending=f.get('fetch-models').onClick()
  const previous=f.calls.at(-1)
  push(1);push(2);push(3)
  previous.answer({ok:true,models:[{id:'LATE'}],configRevision:1})
  await pending
  assert.doesNotMatch(f.settings(),/LATE|A · OLD/)
  const list=advance()
  list.answer({ok:true,modelCatalogRevision:3,providers:[]})
  await flush()
  assert.ok(f.get('directory','directoryRemoved'))
  assert.equal(f.field('model.name').value,'in-progress')
  for(const key of ['model-test','fetch-models','model-connect'])assert.equal(f.get(key).disabled,true)
  push(4)
  const back=advance()
  back.answer({ok:true,modelCatalogRevision:4,providers:[{provider:'a',displayName:'A'}]})
  await flush()
  assert.equal(f.get('fetch-models').disabled,false)
  assert.equal(f.field('model.name').value,'in-progress')
  push(5)
  const late=advance()
  f.push({configRevision:1,config:{modelEnabled:true}})
  assert.equal(late.signal.aborted,true)
  late.answer({ok:true,providers:[{provider:'PRIVATE',displayName:'PRIVATE'}]})
  await flush()
  assert.doesNotMatch(f.settings(),/PRIVATE|data-lianxi-channel-select/)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,1)
})

test('宿主模型变更后离开页面会取消延迟刷新',async t=>{
  const f=await modelPanel(t)
  const pending=f.calls.at(-1)
  for(const n of [0,1])f.push({studio:true,configRevision:1,modelCatalogRevision:n})
  assert.equal(pending.signal.aborted,true)
  React.unmountAll()
  await flush()
  assert.equal(f.timers.size,0)
  assert.equal(f.calls.length,2)
})
