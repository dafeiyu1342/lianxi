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
    const call={url,signal:init.signal,method:init.method,body:init.body && JSON.parse(init.body),
      accept:init.headers?.accept,respond:resolve,answer:body=>resolve(Response.json(body))}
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

test('设置页只展示当前模型的受控失败分类，修改草稿或恢复连接会撤掉旧提示',async t=>{
  const f=fixture(t)
  const config={engineEnabled:true,modelEnabled:true,chatChannel:'custom',chatModel:'fixture',chatApiEndpoint:'https://sample.invalid/v1'}
  f.settings()
  f.calls[0].answer({ok:true,config,configRevision:1,secret:{configured:true}})
  await flush()
  const push=model=>f.push({config,studio:true,configRevision:1,model:{model:'fixture',connected:false,...model}})
  push({lastErrorCode:'timeout'})
  assert.match(f.settings(),/settings.model.lastError:settings.model.error.timeout/)
  push({lastErrorCode:'PRIVATE_UPSTREAM'})
  assert.doesNotMatch(f.settings(),/PRIVATE_UPSTREAM/)
  push({lastErrorCode:'rate_limit'})
  const elements=n=>n&&typeof n==='object'?[n,...n.children.flatMap(elements)]:[]
  const field=()=>elements(f.tree()).find(n=>n.props?.['aria-label']==='settings.model.name')
  field().props.onChange({target:{value:'other'}})
  assert.doesNotMatch(f.settings(),/settings.model.lastError/)
  field().props.onChange({target:{value:'fixture'}})
  assert.match(f.settings(),/settings.model.error.rate_limit/)
  push({connected:true})
  assert.doesNotMatch(f.settings(),/settings.model.lastError/)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0)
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

async function modelPanel(t,patch={},versioned=true) {
  const f=fixture(t)
  const config={engineEnabled:true,modelEnabled:true,chatChannel:'custom',chatApiEndpoint:'https://alpha.invalid/v1',
    chatModel:'alpha',chatHeaders:{'X-Demo':'OLD_HEADER'},chatDiscoveredModels:[{id:'alpha-only'}],
    imageProtocol:'openai',imageApiEndpoint:'https://image.invalid',embedApiEndpoint:'https://vec.invalid',
    searchApiEndpoint:'https://search.invalid',dailyLimit:30,...patch}
  const secret={configured:true,masked:'OLD_MASK'}
  const owner=(configRevision,fields=config)=>({ok:true,config:fields,configRevision,secret,secrets:{image:secret,embed:secret,search:secret}})
  f.settings()
  const initial=versioned?1:undefined
  f.calls[0].answer(owner(initial))
  await flush()
  f.push({studio:true,configRevision:initial,config:{modelEnabled:true,dailyLimit:30}})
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

test('绘图模型目录显式拉取，选择后只保存模型名，失败时仍能手填',async t=>{
  const f=await modelPanel(t,{imageModel:'manual'})
  f.get('setting-link','image').onClick()
  f.tree()
  assert.ok(!f.calls.some(c=>c.url.endsWith('/image-models')))
  const fetchList=f.get('image-models').onClick
  const first=fetchList()
  fetchList()
  assert.equal(f.calls.filter(c=>c.url.endsWith('/image-models')).length,1)
  const call=f.calls.at(-1)
  assert.equal(call.url,'/ui/api/lianxi/image-models')
  assert.deepEqual(call.body,{configRevision:1})
  assert.equal(f.get('image-models').disabled,true)
  call.answer({ok:true,configRevision:1,models:[{id:'ink'},{id:'color'}]})
  await first
  assert.equal(f.field('image.model').value,'manual')
  const pick=f.get('image-model-picker')
  assert.equal(pick.disabled,false)
  pick.onChange({target:{value:'ink'}})
  const save=f.calls.at(-1)
  assert.equal(save.url,'/ui/api/lianxi/config')
  assert.deepEqual(save.body,{patch:{imageModel:'ink'},configRevision:1})
  save.answer({ok:true,configRevision:2,config:{...f.config,imageModel:'ink'}})
  await flush()
  f.tree()
  assert.equal(f.field('image.model').value,'ink')
  const second=f.get('image-models').onClick()
  f.calls.at(-1).answer({ok:false,configRevision:2,errorCode:'auth',message:'PRIVATE_REPLY'})
  await second
  assert.doesNotMatch(f.settings(),/PRIVATE_REPLY|value="color"/)
  assert.equal(f.get('image-model-picker').disabled,true)
  f.field('image.model').onChange({target:{value:' own-id '}})
  f.field('image.model').onBlur()
  const manual=f.calls.at(-1)
  assert.deepEqual(manual.body,{patch:{imageModel:'own-id'},configRevision:2})
  manual.answer({ok:true,configRevision:3,config:{...f.config,imageModel:'own-id'}})
  await flush()
})

test('只有手动选择目录中的型号时才按原路径补 /v1，当前同名型号也可修复地址',async t=>{
  const f=await modelPanel(t,{imageModel:'picked',imageApiEndpoint:'https://images.invalid/a/gateway/images/generations/'})
  f.get('setting-link','image').onClick();f.tree()
  const read=f.get('image-models').onClick()
  f.calls.at(-1).answer({ok:true,configRevision:1,useV1:true,models:[{id:'picked'}]})
  await read
  assert.match(f.settings(),/settings.image.useV1/)
  assert.equal(f.calls.filter(c=>c.body?.patch).length,0)
  const choose=f.get('image-model-picker').onChange
  choose({target:{value:'picked'}})
  choose({target:{value:'picked'}})
  const call=f.calls.at(-1)
  assert.deepEqual(call.body,{patch:{imageModel:'picked',imageApiEndpoint:'https://images.invalid/a/gateway/v1'},configRevision:1})
  assert.equal(f.calls.filter(c=>c.body?.patch).length,1)
  call.answer({ok:true,configRevision:2,config:{...f.config,...call.body.patch}})
  await flush()
  assert.equal(f.get('image-model-picker').disabled,true)
})

test('手填模型不改地址；未保存的配置不冒充已生效，不回显上游报错',async t=>{
  const f=await modelPanel(t,{imageModel:'existing'})
  f.get('setting-link','image').onClick();f.tree()
  const read=f.get('image-models').onClick()
  f.calls.at(-1).answer({ok:true,configRevision:1,useV1:true,models:[{id:'entry'}]})
  await read
  f.field('image.model').onChange({target:{value:'typed'}})
  f.field('image.model').onBlur()
  const call=f.calls.at(-1)
  assert.deepEqual(call.body,{patch:{imageModel:'typed'},configRevision:1})
  call.answer({ok:false,reason:'config-save-failed',message:'RAW_PROVIDER'})
  await flush()
  assert.doesNotMatch(f.settings(),/RAW_PROVIDER/)
  assert.match(f.settings(),/settings.image.unsaved/)
  assert.equal(f.field('image.model').value,'typed')
  assert.equal(f.get('image-models').disabled,true)
  f.field('image.model').onChange({target:{value:'existing'}})
  f.tree()
  assert.equal(f.get('image-models').disabled,false)
})

test('绘图目录区分余额和网络，不将协议错误或服务端原文当作安全诊断',async t=>{
  const f=await modelPanel(t,{imageEnabled:true,imageModel:'ink'})
  f.get('setting-link','image').onClick()
  for(const code of ['budget','network','auth','rate_limit','missing_credential','bad_response','RAW']){
    const read=f.get('image-models').onClick()
    f.calls.at(-1).answer({ok:false,configRevision:1,errorCode:code,message:'RAW_PRIVATE'})
    await read
    const html=f.settings()
    assert.doesNotMatch(html,/RAW_PRIVATE|\.RAW/)
    assert.ok(html.includes(code==='RAW'?'settings.image.listError':code==='missing_credential'?'settings.image.needKey':
      'image.issue.'+(code==='budget'?'quota':code)),code)
  }
})

test('仅主人的当前状态可提供绘图工具诊断，老宿主无版号时明确提示更新',async t=>{
  const f=await modelPanel(t,{imageEnabled:true,imageModel:'ink',localDrawingEnabled:true})
  f.get('setting-link','image').onClick()
  const state=(image,patch={})=>{
    f.push({studio:true,configRevision:1,config:{...f.config,...patch},tools:{image}})
    return f.settings()
  }
  const tool={enabled:true,configured:true,registered:false,localRegistered:false,lastIssue:'quota'}
  assert.match(state(tool),/settings.image.unregistered/)
  assert.match(f.settings(),/settings.image.localMissing/)
  assert.match(f.settings(),/image.issue.quota/)
  assert.match(state({...tool,registered:true},{workModeEnabled:true}),/settings.image.work/)
  assert.match(state({...tool,registered:true},{engineEnabled:false}),/settings.image.engine/)
  assert.doesNotMatch(state({...tool,lastIssue:'RAW_PRIVATE'}),/RAW_PRIVATE/)
  React.unmountAll()
  const old=await modelPanel(t,{imageModel:'legacy'},false)
  old.get('setting-link','image').onClick()
  assert.ok(old.field('image.model').disabled)
  assert.match(old.settings(),/settings.image.legacy/)
  assert.equal(old.calls.filter(c=>c.body?.patch).length,0)
})

test('通义显示异步地址和缺省地址，未就绪也能看到协议原因；旧协议配置保留旧标签',async t=>{
  const f=await modelPanel(t,{imageEnabled:true,imageApiEndpoint:'',imageProtocol:'dashscope',imageModel:'ink'})
  f.get('setting-link','image').onClick()
  f.push({studio:true,configRevision:1,config:{imageEnabled:true},tools:{image:{configured:false,registered:false,lastIssue:'endpoint'}}})
  assert.match(f.settings(),/image.issue.endpoint/)
  assert.match(f.settings(),/settings.image.dashHelp/)
  assert.equal(f.field('image.endpoint').placeholder,'settings.image.dashPlaceholder')
  assert.equal(f.get('image-models').disabled,false)
  assert.equal(f.field('image.provider'),undefined)
  const read=f.get('image-models').onClick()
  f.calls.at(-1).answer({ok:true,configRevision:1,useV1:true,models:[{id:'illustration'}]})
  await read
  f.get('image-model-picker').onChange({target:{value:'illustration'}})
  const write=f.calls.at(-1)
  assert.deepEqual(write.body,{patch:{imageModel:'illustration'},configRevision:1})
  write.answer({ok:true,config:{...f.config,imageModel:'illustration'},configRevision:2})
  await flush()
  React.unmountAll()
  const old=await modelPanel(t,{imageProvider:'custom',imageProtocol:undefined,imageModel:'stored'},false)
  old.get('setting-link','image').onClick()
  assert.equal(old.field('image.provider').value,'custom')
  assert.equal(old.field('image.protocol'),undefined)
  assert.equal(old.field('image.model').value,'stored')
})

test('地址、协议编辑携带修订号，旧响应不得沿用旧目录或标记为保存成功',async t=>{
  const f=await modelPanel(t,{imageEnabled:true,imageModel:'existing'})
  f.get('setting-link','image').onClick()
  f.field('image.endpoint').onChange({target:{value:'https://new.invalid/v1'}})
  const draft=f.field('image.endpoint')
  draft.onKeyDown({key:'Enter'})
  draft.onBlur()
  const write=f.calls.at(-1)
  assert.deepEqual(write.body,{patch:{imageApiEndpoint:'https://new.invalid/v1'},configRevision:1})
  assert.equal(f.calls.filter(c=>c.body?.patch).length,1)
  write.answer({ok:false,reason:'config-save-failed',message:'RAW_CALLBACK'})
  await flush()
  assert.match(f.settings(),/settings.image.unsaved/)
  assert.doesNotMatch(f.settings(),/RAW_CALLBACK/)
  assert.ok(f.get('image-models').disabled)
  f.field('image.endpoint').onChange({target:{value:f.config.imageApiEndpoint}})
  f.field('image.protocol').onChange({target:{value:'dashscope'}})
  const protocol=f.calls.at(-1)
  assert.deepEqual(protocol.body,{patch:{imageProtocol:'dashscope'},configRevision:1})
  protocol.answer({ok:true,configRevision:2,config:{...f.config,imageProtocol:'dashscope'}})
  await flush()
})

test('修改绘图地址或离开画图设置时取消目录，迟到选项无权写入',async t=>{
  const f=await modelPanel(t,{imageModel:'manual'})
  f.get('setting-link','image').onClick()
  f.tree()
  const first=f.get('image-models').onClick()
  const reading=f.calls.at(-1)
  f.field('image.endpoint').onChange({target:{value:'https://new.invalid'}})
  f.tree()
  await flush()
  assert.equal(reading.signal.aborted,true)
  reading.answer({ok:true,configRevision:1,models:[{id:'OLD_MODEL'}]})
  await first
  assert.doesNotMatch(f.settings(),/OLD_MODEL/)
  assert.equal(f.get('image-models').disabled,true)
  f.field('image.endpoint').onChange({target:{value:f.config.imageApiEndpoint}})
  const next=f.get('image-models').onClick()
  f.calls.at(-1).answer({ok:true,configRevision:1,models:[{id:'allowed'}]})
  await next
  const pick=f.get('image-model-picker')
  await f.change({...f.config,imageApiEndpoint:'https://new.invalid'})
  const count=f.calls.length
  pick.onChange({target:{value:'allowed'}})
  assert.equal(f.calls.length,count)
  const last=f.get('image-models').onClick()
  const final=f.calls.at(-1)
  f.get('settings-back').onClick()
  f.tree()
  await flush()
  assert.equal(final.signal.aborted,true)
  await last
})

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

const shares={muse:.4,speak:.2,sleep:.2,feel:.2}
async function budgetPanel(t) {
  const f=await modelPanel(t,{willpowerLimit:3,llmLimits:{sleep:10},bucketShares:shares})
  const edit=(name,value)=>f.field('budget.'+name).onChange({target:{value}})
  const read=name=>f.field('budget.'+name).value
  const submit=name=>f.get('budget-action',name)
  const writes=()=>f.calls.filter(c=>c.method==='POST')
  return {...f,edit,read,submit,writes}
}

test('份额先增后减，检查总数后一次提交，仅写编辑过的项',async t=>{
  const f=await budgetPanel(t)
  f.edit('bucket.muse','0.45')
  f.field('budget.bucket.muse').onBlur?.()
  assert.equal(f.writes().length,0)
  assert.equal(f.submit('save').disabled,true)
  assert.match(f.settings(),/settings.budget.over/)
  f.edit('bucket.speak','0.15')
  assert.equal(f.submit('save').disabled,false)
  const save=f.submit('save')
  save.onClick()
  save.onClick()
  assert.equal(f.writes().length,1)
  const post=f.writes()[0]
  assert.deepEqual(post.body,{configRevision:1,patch:{bucketShares:{muse:.45,speak:.15}}})
  post.answer({ok:true,configRevision:2,config:{...f.config,bucketShares:{...shares,muse:.45,speak:.15}}})
  await flush()
  assert.equal(f.read('bucket.muse'),'0.45')
  assert.equal(f.read('bucket.speak'),'0.15')
  assert.equal(f.submit('save').disabled,true)
  for(const value of ['','-0.1','1.01','invalid']) {
    f.edit('bucket.feel',value)
    assert.equal(f.submit('save').disabled,true)
    f.submit('save').onClick()
    assert.equal(f.writes().length,1)
  }
  f.submit('reset').onClick()
  assert.equal(f.read('bucket.feel'),'0.2')
})

test('份额跨窗口同步未编辑项，过期仅重读，原草稿等待手动确认',async t=>{
  const f=await budgetPanel(t)
  f.edit('bucket.speak','0.1')
  await f.change({...f.config,bucketShares:{...shares,muse:.25}})
  assert.equal(f.read('bucket.muse'),'0.25')
  assert.equal(f.read('bucket.speak'),'0.1')
  f.submit('save').onClick()
  assert.deepEqual(f.writes()[0].body,{configRevision:2,patch:{bucketShares:{speak:.1}}})
  f.writes()[0].answer({ok:false,reason:'stale',configRevision:3})
  await flush()
  const read=f.calls.at(-1)
  assert.equal(read.method,'GET')
  const config={...f.config,bucketShares:{...shares,muse:.25,speak:.18}}
  read.answer({ok:true,config,configRevision:3,secret:f.secret})
  await flush()
  assert.equal(f.read('bucket.speak'),'0.1')
  assert.match(f.settings(),/settings.budget.conflict/)
  assert.equal(f.writes().length,1)
  f.submit('reset').onClick()
  assert.equal(f.read('bucket.speak'),'0.18')
  assert.doesNotMatch(f.settings(),/settings.budget.conflict/)
})

test('上限回车加失焦只提交一次，失败不显示已保存，重试基于最新版本',async t=>{
  const f=await budgetPanel(t)
  f.edit('dailyLimit','43')
  const field=f.field('budget.dailyLimit')
  field.onKeyDown({key:'Enter',preventDefault(){}})
  field.onBlur()
  assert.equal(f.writes().length,1)
  assert.deepEqual(f.writes()[0].body,{configRevision:1,patch:{dailyLimit:43}})
  f.writes()[0].answer({ok:false,reason:'config-save-failed',message:'PRIVATE_FAILURE'})
  await flush()
  assert.equal(f.read('dailyLimit'),'43')
  assert.match(f.settings(),/settings.budget.limitFailed/)
  assert.doesNotMatch(f.settings(),/PRIVATE_FAILURE/)
  f.edit('willpowerLimit','4')
  f.field('budget.willpowerLimit').onBlur()
  assert.deepEqual(f.writes()[1].body,{configRevision:1,patch:{willpowerLimit:4}})
  f.writes()[1].answer({ok:true,configRevision:2,config:{...f.config,willpowerLimit:4}})
  await flush()
  assert.match(f.settings(),/settings.budget.limitFailed/)
  f.submit('save-dailyLimit').onClick()
  assert.deepEqual(f.writes()[2].body,{configRevision:2,patch:{dailyLimit:43}})
  f.writes()[2].answer({ok:true,configRevision:3,config:{...f.config,dailyLimit:43,willpowerLimit:4}})
  await flush()
  assert.doesNotMatch(f.settings(),/settings.budget.limitFailed/)
  assert.equal(f.read('willpowerLimit'),'4')
})

test('上限编辑时保留输入，收到同字段外部更新不自动覆盖，保存整数且不截断指数',async t=>{
  const f=await budgetPanel(t)
  f.edit('dailyLimit','83')
  await f.change({...f.config,dailyLimit:77})
  assert.equal(f.read('dailyLimit'),'83')
  f.field('budget.dailyLimit').onBlur()
  assert.equal(f.writes().length,0)
  assert.match(f.settings(),/settings.budget.conflict/)
  f.submit('reset-dailyLimit').onClick()
  assert.equal(f.read('dailyLimit'),'77')
  f.edit('dailyLimit','8.4')
  f.field('budget.dailyLimit').onBlur()
  assert.equal(f.writes().length,0)
  f.edit('dailyLimit','2e2')
  f.field('budget.dailyLimit').onBlur()
  assert.deepEqual(f.writes()[0].body,{configRevision:2,patch:{dailyLimit:200}})
  f.writes()[0].answer({ok:true,configRevision:3,config:{...f.config,dailyLimit:200}})
  await flush()
  f.edit('sleepLimit','0')
  f.field('budget.sleepLimit').onBlur()
  assert.deepEqual(f.writes()[1].body,{configRevision:3,patch:{llmLimits:{sleep:0}}})
})

test('改回原值的预算项不再算草稿，随其他窗口的设置继续更新',async t=>{
  const f=await budgetPanel(t)
  f.edit('dailyLimit','42')
  f.edit('dailyLimit','30')
  f.edit('bucket.muse','0.35')
  f.edit('bucket.muse','0.4')
  assert.equal(f.submit('save').disabled,true)
  await f.change({...f.config,dailyLimit:51,bucketShares:{...shares,muse:.27}})
  assert.equal(f.read('dailyLimit'),'51')
  assert.equal(f.read('bucket.muse'),'0.27')
  assert.doesNotMatch(f.settings(),/settings.budget.conflict/)
  assert.equal(f.writes().length,0)
})

test('两项份额同时更新要分别显示冲突，明确覆盖才提交且沿用已确认版本',async t=>{
  const f=await budgetPanel(t)
  f.edit('bucket.muse','0.3')
  f.edit('bucket.speak','0.1')
  await f.change({...f.config,bucketShares:{...shares,muse:.35,speak:.18}})
  assert.equal(f.settings().split('settings.budget.conflict').length-1,2)
  const save=f.submit('save')
  assert.equal(f.writes().length,0)
  save.onClick()
  assert.deepEqual(f.writes()[0].body,{configRevision:2,patch:{bucketShares:{muse:.3,speak:.1}}})
  const newer={...f.config,bucketShares:{...shares,muse:.21,speak:.1}}
  await f.change(newer,4)
  f.writes()[0].answer({ok:true,configRevision:3,config:{...newer,bucketShares:{...shares,muse:.3,speak:.1}}})
  await flush()
  assert.equal(f.read('bucket.muse'),'0.3')
  assert.match(f.settings(),/settings.budget.conflict/)
  f.submit('reset').onClick()
  assert.equal(f.read('bucket.muse'),'0.21')
  assert.equal(f.writes().length,1)
})

test('撤权后旧预算保存回调无效，不写入也不恢复原页',async t=>{
  const f=await budgetPanel(t)
  f.edit('bucket.muse','0.35')
  const save=f.submit('save')
  f.push({configRevision:1,config:{engineEnabled:true}})
  await save.onClick()
  assert.equal(f.writes().length,0)
  assert.doesNotMatch(f.settings(),/data-lianxi-group="budget"/)
})

test('先收到同值状态，再丢失保存回执时不出现无效重试按钮',async t=>{
  const f=await budgetPanel(t)
  f.edit('dailyLimit','81')
  f.field('budget.dailyLimit').onBlur()
  const [post]=f.writes()
  await f.change({...f.config,dailyLimit:81})
  post.answer({ok:false,reason:'network'})
  await flush()
  assert.equal(f.read('dailyLimit'),'81')
  assert.equal(f.submit('save-dailyLimit'),undefined)
  assert.doesNotMatch(f.settings(),/settings.budget.limitFailed/)
  assert.equal(f.writes().length,1)
})

test('上限越界不写，清空失焦放弃，合法的零值和 999 正常提交',async t=>{
  const f=await budgetPanel(t)
  let revision=1
  const current={...f.config}
  for (const [key,min,max,accepted,patch] of [
    ['dailyLimit',1,999,999,{dailyLimit:999}],
    ['willpowerLimit',0,100,0,{willpowerLimit:0}],
    ['sleepLimit',0,999,0,{llmLimits:{sleep:0}}],
  ]) {
    const field=()=>f.field('budget.'+key)
    const original=f.read(key)
    for (const value of [min-1,max+1,1.25]) {
      f.edit(key,String(value))
      assert.equal(field()['aria-invalid'],true)
      field().onKeyDown({key:'Enter',preventDefault(){}})
      field().onBlur()
      assert.equal(f.writes().length,revision-1)
      assert.equal(f.read(key),String(value))
      assert.match(f.settings(),new RegExp(min+'–'+max))
    }
    f.edit(key,'')
    field().onBlur()
    assert.equal(f.read(key),original)
    assert.equal(f.writes().length,revision-1)
    f.edit(key,String(accepted))
    field().onBlur()
    const req=f.writes().at(-1)
    assert.deepEqual(req.body,{configRevision:revision,patch})
    Object.assign(current,patch)
    req.answer({ok:true,configRevision:++revision,config:current})
    await flush()
    assert.equal(f.read(key),String(accepted))
  }
})

async function modelStream(t) {
  const f=await modelPanel(t,{chatChannel:'host',chatHostProvider:'slow'})
  const req=f.calls.at(-1)
  assert.equal(req.url,'/ui/api/lianxi/models')
  assert.equal(req.accept,'text/event-stream')
  let writer
  req.respond(new Response(new ReadableStream({start(c){writer=c}}),{headers:{'content-type':'text/event-stream; charset=utf-8'}}))
  const send=async frame=>{
    const bytes=new TextEncoder().encode('data: '+JSON.stringify(frame)+'\n\n')
    for(let i=0;i<bytes.length;i+=3)writer.enqueue(bytes.slice(i,i+3))
    await flush()
  }
  await send({type:'providers',modelCatalogRevision:0,providers:[
    {provider:'slow',displayName:'慢渠道'},{provider:'fast',displayName:'快渠道'},{provider:'empty',displayName:'空渠道'},
  ]})
  const nodes=n=>n&&typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
  const options=()=>nodes(f.tree()).filter(n=>n.type==='option')
  return {...f,send,writer,req,options}
}

test('分片的中文目录可渐进选择，迟到的靠前渠道不会改变已显示选项的身份',async t=>{
  const f=await modelStream(t)
  assert.match(f.settings(),/慢渠道/)
  assert.ok(f.get('fetch-models').disabled)
  assert.equal(f.get('model-test').disabled,false)
  await f.send({type:'models',provider:'fast',models:[{id:'same',name:'快速模型'}]})
  const first=f.options().find(n=>n.children.join('').includes('快速模型')).props.value
  f.field('model.name').onChange({target:{value:'typing'}})
  await f.send({type:'models',provider:'slow',models:[{id:'same',name:'慢速模型'}]})
  await f.send({type:'models',provider:'empty',models:[]})
  await f.send({type:'end',reason:'complete'})
  assert.equal(f.field('model.name').value,'typing')
  assert.equal(f.options().find(n=>n.children.join('').includes('快速模型')).props.value,first)
  f.field('model.pick').onChange({target:{value:first}})
  assert.equal(f.get('channel-select').value,'host:fast')
  assert.equal(f.field('model.name').value,'same')
  f.get('channel-select').onChange({target:{value:'host:empty'}})
  assert.equal(f.field('model.name').disabled,false)
  assert.equal(f.get('fetch-models').disabled,false)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,0)
})

test('清单中途断流不会当成合法空清单或保留旧候选，重试只查本机',async t=>{
  const f=await modelStream(t)
  await f.send({type:'models',provider:'fast',models:[{id:'RETIRED',name:'RETIRED'}]})
  f.writer.close()
  await flush()
  assert.doesNotMatch(f.settings(),/RETIRED/)
  assert.ok(f.get('directory','directoryError'))
  assert.equal(f.get('model-test').disabled,true)
  assert.equal(f.calls.filter(c=>c.url.includes('/models')).length,1)
})

test('目录的旧读取仍在传输时撤回权限，之后的结果无权重新挂载',async t=>{
  const f=await modelStream(t)
  f.push({configRevision:1,config:{modelEnabled:true}})
  assert.ok(f.req.signal.aborted)
  await f.send({type:'models',provider:'fast',models:[{id:'RETIRED',name:'RETIRED'}]})
  assert.doesNotMatch(f.settings(),/RETIRED|data-lianxi-channel-select/)
})

for (const [late,order] of [['model-test','stale'],['fetch-models','stale'],['fetch-models','old-frame'],['fetch-models','eof']]) test('新目录早于状态通知也不能沿用原渠道的结果 '+late+' '+order,async t=>{
  const f=await modelStream(t)
  await f.send({type:'models',provider:'slow',models:[]})
  f.field('model.name').onChange({target:{value:'typing'}})
  const reply={ok:true,configRevision:1,models:[{id:'OLD_CHOICE'}],latencyMs:1,reply:'ok'}
  const first=late==='model-test'?'fetch-models':'model-test'
  const done=f.get(first).onClick()
  f.calls.at(-1).answer(reply)
  await done
  assert.match(f.settings(),first==='model-test'?/data-lianxi-model-test-result="ok"/:/OLD_CHOICE/)
  const pending=f.get(late).onClick()
  const old=f.calls.at(-1)
  if (order==='eof') { f.writer.close(); await flush() }
  else await f.send({type:'end',reason:'stale'})
  if (order==='old-frame') f.push({studio:true,configRevision:1,modelCatalogRevision:0,config:{modelEnabled:true}})
  assert.doesNotMatch(f.settings(),/OLD_CHOICE|data-lianxi-(model-test|fetch-models)-result="ok"/)
  const before=late==='model-test' || order!=='stale'
  if (before) {
    old.answer(reply)
    await pending
    assert.equal(f.get(late+'-result','ok'),undefined)
    assert.equal(f.get('model-test').disabled,true)
  }
  if (order==='eof') {
    const nodes=n=>n&&typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
    nodes(f.tree()).find(n=>n.type==='button'&&n.children.includes('overview.retryLoad')).props.onClick()
  }
  const [[id,timer]]=[...f.timers].filter(([,t])=>t.ms<1000)
  f.timers.delete(id)
  timer.fn()
  const list=f.calls.at(-1)
  assert.equal(list.url,'/ui/api/lianxi/models?providers=1')
  list.answer({ok:true,modelCatalogRevision:1,providers:[{provider:'slow',displayName:'新渠道'}]})
  await flush()
  f.push({studio:true,configRevision:1,modelCatalogRevision:1,config:{modelEnabled:true}})
  if (!before) { old.answer(reply); await pending }
  assert.match(f.settings(),/新渠道/)
  assert.doesNotMatch(f.settings(),/OLD_CHOICE|data-lianxi-(model-test|fetch-models)-result="ok"/)
  assert.equal(f.field('model.name').value,'typing')
  assert.equal(f.get('model-test').disabled,false)
  assert.equal(f.calls.filter(c=>c.method==='POST').length,2)
  assert.equal(f.timers.size,0)
})

for (const denied of ['status','config','models']) test('明确拒绝到达即收回所有者，同版本成员恢复无需重开 '+denied,async t=>{
  const f=await modelPanel(t)
  const model=f.calls.at(-1)
  assert.match(f.settings(),/OLD_HEADER/)
  f.streams[0].error()
  const poll=f.calls.at(-1)
  if (denied==='config') f.push({studio:true,configRevision:2,config:{engineEnabled:true}})
  const blocked=denied==='models'?model:denied==='status'?poll:f.calls.at(-1)
  assert.equal(blocked.url,'/ui/api/lianxi/'+denied)
  blocked.respond(new Response(null,{status:denied==='config'?401:403}))
  await flush()
  assert.doesNotMatch(f.settings(),/OLD_HEADER|OLD_MASK|data-lianxi-model-key-input/)
  assert.match(f.settings(),/settings.accessLost/)
  if (denied!=='models') assert.equal(model.signal.aborted,true)
  if (denied==='models') assert.equal(poll.signal.aborted,true)
  const old=f.streams[0], count=f.calls.length
  assert.equal(old.closed,true)
  f.push({studio:true,configRevision:2})
  old.error()
  assert.equal(f.calls.length,count)
  assert.equal(f.intervals.size,1)
  const [tick]=f.intervals.values()
  tick.fn()
  assert.equal(f.calls.at(-1).url,'/ui/api/lianxi/status')
  const member={config:{engineEnabled:true},configRevision:1}
  f.calls.at(-1).answer({ok:true,status:member})
  await flush()
  assert.equal(f.streams.length,2)
  f.push(member)
  assert.equal(f.intervals.size,0)
  assert.equal(f.calls.at(-1).url,'/ui/api/lianxi/config')
  f.calls.at(-1).answer({ok:true,...member})
  await flush()
  assert.match(f.settings(),/data-lianxi-settings="ready"/)
  assert.doesNotMatch(f.settings(),/settings.accessLost|OLD_HEADER|OLD_MASK|data-lianxi-model-key-input/)
  const after=f.calls.length
  old.message({data:JSON.stringify({type:'status',status:{studio:true,configRevision:3}})})
  assert.equal(f.calls.length,after)
})

test('网络抖动保留草稿，拒绝后迟到的配置和重开的面板不能使用旧权限',async t=>{
  const f=fixture(t,{late:true})
  f.settings()
  const owner={ok:true,config:{chatModel:'ROOT_ONLY'},secret:{configured:false},configRevision:1}
  f.calls[0].answer(owner)
  await flush()
  f.push({studio:true,configRevision:1})
  assert.match(f.settings(),/ROOT_ONLY/)
  f.streams[0].error()
  f.calls.at(-1).respond(new Response(null,{status:503}))
  await flush()
  assert.match(f.settings(),/ROOT_ONLY/)
  f.push({studio:true,configRevision:2})
  const pending=f.calls.at(-1)
  f.streams[0].error()
  f.calls.at(-1).respond(Response.json({reason:'forbidden'},{status:401}))
  await flush()
  assert.equal(pending.signal.aborted,true)
  pending.answer({...owner,configRevision:2})
  await flush()
  assert.doesNotMatch(f.settings(),/ROOT_ONLY|data-lianxi-model-key-input/)
  React.unmountAll()
  assert.doesNotMatch(f.settings(),/ROOT_ONLY|data-lianxi-model-key-input/)
  f.calls.at(-1).answer(owner)
  await flush()
  assert.match(f.settings(),/ROOT_ONLY/)
})

for(const action of ['secret-submit','model-test','model-connect','fetch-models','embed-test','config']) test('SSE 静默时写请求明确拒绝立即收回私有配置 '+action,async t=>{
  const f=await modelPanel(t)
  const sample='LOCAL_DRAFT'
  f.get('model-key-input').onChange({target:{value:sample}})
  const done=action==='config' ? f.field('features.engine').onClick()
    : f.get(action,action==='embed-test'?'true':true).onClick()
  const request=f.calls.at(-1)
  assert.equal(request.method,'POST')
  const count=f.calls.length
  request.respond(action==='model-test' ? new Response(null,{status:401})
    : Response.json({ok:false,reason:'forbidden',message:'PRIVATE_ERROR'},{status:403}))
  await done
  await flush()
  const html=f.settings()
  assert.ok(!/OLD_HEADER|OLD_MASK|LOCAL_DRAFT|PRIVATE_ERROR|data-lianxi-model-key-input/.test(html))
  assert.match(html,/settings.accessLost/)
  assert.equal(f.calls.length,count)
  assert.equal(f.streams[0].closed,true)
  assert.equal(f.intervals.size,1)
  if (action==='model-test') {
    const [tick]=f.intervals.values()
    tick.fn()
    f.calls.at(-1).answer({ok:true,status:{configRevision:1,studio:true}})
    await flush()
    assert.equal(f.calls.at(-1).url,'/ui/api/lianxi/config')
    f.calls.at(-1).answer({ok:true,config:{engineEnabled:true},configRevision:1,secret:{configured:false}})
    await flush()
    assert.equal(f.get('model-key-input').value,'')
    assert.equal(f.calls.filter(c=>c.method==='POST').length,1)
  }
})

test('模型服务拒绝密钥不会撤销宿主权限',async t=>{
  const f=await modelPanel(t)
  const done=f.get('model-test').onClick()
  f.calls.at(-1).answer({ok:false,errorCode:'auth',configRevision:1})
  await done
  assert.match(f.settings(),/settings.model.error.auth/)
  assert.match(f.settings(),/OLD_HEADER/)
  assert.notEqual(f.streams[0].closed,true)
})

for(const stale of ['role','unmount']) test('旧写请求迟到的拒绝不会撤销重新确认的权限 '+stale,async t=>{
  const f=await modelPanel(t)
  const done=f.get('model-test').onClick()
  const request=f.calls.at(-1)
  if (stale==='role') {
    f.push({config:{engineEnabled:true},configRevision:1})
    f.push({studio:true,configRevision:1,config:{engineEnabled:true}})
  } else {
    React.unmountAll()
    f.settings()
    f.push({studio:true,configRevision:1,config:{engineEnabled:true}})
  }
  f.calls.at(-1).answer({ok:true,configRevision:1,secret:{configured:true,masked:'NEW_MASK'},config:{...f.config,chatModel:'NEW_MODEL'}})
  await flush()
  assert.match(f.settings(),/NEW_MASK/)
  request.respond(new Response(null,{status:403}))
  await done
  await flush()
  assert.match(f.settings(),/NEW_MASK/)
  assert.notEqual(f.streams.at(-1).closed,true)
  assert.equal(f.intervals.size,0)
})
