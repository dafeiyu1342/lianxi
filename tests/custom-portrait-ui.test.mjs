import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as React from '../panel/test/mini-react.mjs'

const client=readFileSync(new URL('../panel/client.js',import.meta.url),'utf8')
const image={kind:'image',name:'鲢汐原图',id:'cp_aaaaaaaaaaaaaaaa',hasPoster:true}
const video={kind:'video',name:'Lianxi 原片',id:'cp_bbbbbbbbbbbbbbbb',hasPoster:true}
const collection={revision:3,items:[image,video],slotMap:{},activeId:video.id,avatarId:image.id}
const nodes=n=>n && typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
function page(t,prior='auto'){
  React.resetInstances()
  const calls=[],writes=[],noop=()=>{}
  let factory,Shell,push,tree,dict,respond
  const win=Object.assign(new EventTarget(),{location:{origin:'https://host.invalid'},
    localStorage:{getItem:key=>key==='lianxi.portrait.v1'?prior:null,setItem:(k,v)=>writes.push(v)},
    __ModuleLoader__:{load:d=>{factory=d.factory}}})
  const doc=Object.assign(new EventTarget(),{baseURI:'https://host.invalid/ui/',head:{appendChild:noop},
    createElement:()=>({dataset:{}}),querySelector:()=>null})
  class Events{addEventListener(name,fn){if(name==='message')push=fn}close(){}}
  async function fetch(url,init) {
    const call={url,...init,body:init.body && JSON.parse(init.body)}
    calls.push(call)
    return respond(call)
  }
  new Function('window','document','fetch','EventSource','setTimeout','clearTimeout','setInterval','clearInterval',client)(
    win,doc,fetch,Events,noop,noop,noop,noop)
  const tr=(k,args={})=>(dict.zh[k]??k).replace(/\{(\w+)\}/gu,(_,key)=>String(args[key]))
  factory(()=>React).apply({effect:f=>f(),locale:{register:(_,d)=>{dict=d},bind:()=>tr},sidebarRightTabs:{register:noop},
    slots:{inject:(_,f)=>f(),register:({key},component)=>{if(key?.endsWith('#status'))Shell=component}}})
  const render=()=>{tree=React.renderToTree(Shell,{t:tr})}
  const status=(customPortraits,extra={})=>{
    push({data:JSON.stringify({type:'status',status:{studio:true,customPortraits,config:{engineEnabled:true,companionName:'晴川'},
      clock:{hour:8},emotion:{dims:{}},...extra}})})
    render()
  }
  const get=(prop,value=true)=>nodes(tree).find(n=>n.props[prop]===value)?.props
  const pick=(key,value)=>get('data-lianxi-'+key,value)
  const flush=async()=>{render();await new Promise(resolve=>setImmediate(resolve));render()}
  const click=btn=>{assert.ok(btn && !btn.disabled);btn.onClick();render()}
  const face=()=>pick('face')['data-art']
  render()
  t.after(()=>React.unmountAll())
  return {status,flush,get,pick,click,calls,writes,face,respond:handler=>{respond=handler},
    open:()=>click(pick('gallery')),html:()=>React.renderToMarkup(Shell,{t:tr})}
}

test('遗留的本机自定义 ID 不能盖过当前固定、六种状态或权限变更',t=>{
  const f=page(t,image.id)
  f.status(collection)
  assert.equal(f.face(),video.id)
  for(const [slot,extra] of Object.entries({awake:{},happy:{emotion:{dims:{喜:.8}}},
    listening:{experience:{processing:true}},working:{config:{workModeEnabled:true}},
    drowsy:{clock:{tired:true}},asleep:{clock:{asleep:true}}})){
    f.status({...collection,activeId:null,slotMap:{[slot]:video.id}},extra)
    assert.equal(f.face(),video.id,slot)
  }
  f.open()
  assert.match(f.html(),/Lianxi 原片/)
  f.status(collection,{studio:false})
  assert.doesNotMatch(f.html(),/cp_[ab]|原片|鲢汐原图|custom-portraits|data-lianxi-custom-import/)
  assert.deepEqual(f.writes,[])
})

test('解除固定失败时不改本机选择，双击不重发。成功后应用响应并关闭',async t=>{
  const f=page(t)
  f.status(collection);f.open()
  f.click(f.get('data-art','08'))
  const button=f.pick('use-portrait','08')
  f.respond(()=>Response.json({ok:false,reason:'storage-error',detail:'PRIVATE_TRACE'},{status:500}))
  button.onClick();button.onClick();await f.flush()
  assert.equal(f.calls.length,1)
  assert.deepEqual(f.calls[0].body,{action:'select',id:null,revision:3})
  assert.deepEqual(f.writes,[])
  assert.ok(f.get('role','alert'))
  assert.doesNotMatch(f.html(),/PRIVATE_TRACE/)
  f.respond(()=>Response.json({...collection,ok:true,revision:4,activeId:null}))
  f.click(f.pick('use-portrait','08'));await f.flush()
  assert.deepEqual(f.writes,['08'])
  assert.equal(f.face(),'08')
  assert.ok(!f.get('className','lx-gallery'))
})

test('绑定切到自动并允许解绑，模型状态不影响权限。冲突仅刷新，不重试写入',async t=>{
  const f=page(t,'08')
  f.status({...collection,activeId:null});f.open()
  f.click(f.get('data-art',video.id))
  const next={...collection,activeId:null,ok:true,revision:4,slotMap:{awake:video.id}}
  f.respond(()=>Response.json(next))
  f.click(f.pick('bind-slot','awake'));await f.flush()
  assert.equal(f.face(),video.id)
  assert.equal(f.pick('bind-slot','awake')['aria-pressed'],true)
  assert.deepEqual(f.writes,['auto'])
  f.respond(call=>call.method==='GET'?Response.json({...next,revision:5,slotMap:{}}):Response.json({ok:false,reason:'stale'},{status:409}))
  f.click(f.pick('bind-slot','awake'));await f.flush()
  assert.deepEqual(f.calls[1].body,{action:'bind',slot:'awake',id:null,revision:4})
  assert.deepEqual(f.calls.map(c=>c.method),['POST','POST','GET'])
  assert.equal(f.pick('bind-slot','awake')['aria-pressed'],false)
  assert.ok(f.get('role','alert'))
})

test('撤权中断挂起的操作，迟到的成功和旧回调均失效',async t=>{
  const f=page(t)
  const gate=Promise.withResolvers()
  f.status(collection);f.open()
  f.respond(()=>gate.promise)
  const old=f.pick('custom-avatar')
  f.click(f.pick('use-portrait','auto'))
  f.status(null,{studio:false})
  assert.equal(f.calls[0].signal.aborted,true)
  f.status(collection)
  gate.resolve(Response.json({...collection,ok:true,revision:4,activeId:null}))
  old.onClick();await f.flush()
  assert.deepEqual(f.writes,[])
  assert.equal(f.calls.length,1)
  assert.equal(f.face(),video.id)
})

test('服务端拒绝访问后撤下相册、头像和自定义视频',async t=>{
  const f=page(t)
  f.status(collection);f.open()
  f.respond(()=>Response.json({ok:false,reason:'forbidden'},{status:403}))
  f.click(f.pick('custom-avatar'));await f.flush()
  assert.doesNotMatch(f.html(),/cp_[ab]|原片|鲢汐原图|custom-portraits|data-lianxi-custom-import/)
})

test('晚到的选择回执或旧状态帧不能覆盖别处已有的新选择',async t=>{
  const f=page(t)
  const gate=Promise.withResolvers()
  f.status(collection);f.open()
  f.respond(()=>gate.promise)
  f.click(f.pick('use-portrait','auto'))
  f.status({...collection,revision:5,activeId:image.id})
  gate.resolve(Response.json({...collection,ok:true,revision:4,activeId:null}))
  await f.flush()
  f.status(collection)
  assert.equal(f.face(),image.id)
  assert.deepEqual(f.writes,[])
  assert.ok(f.get('role','alert'))
  assert.ok(f.get('className','lx-gallery'))
})

test('自定义媒体仅写给同源接口，解除头像和解绑明确发送空 ID',async t=>{
  const f=page(t)
  f.status({...collection,avatarId:video.id,slotMap:{awake:video.id}})
  f.open()
  f.respond(call=>Response.json({...collection,ok:true,revision:call.body.revision+1,avatarId:null,
    slotMap:call.body.action==='avatar'?{awake:video.id}:{awake:null}}))
  f.click(f.pick('custom-avatar'));await f.flush()
  f.click(f.pick('bind-slot','awake'));await f.flush()
  assert.deepEqual(f.calls.map(c=>c.body),[
    {action:'avatar',id:null,revision:3},{action:'bind',slot:'awake',id:null,revision:4},
  ])
  for(const call of f.calls) {
    assert.equal(call.url,'/ui/api/lianxi/custom-portraits')
    assert.equal(call.credentials,'same-origin')
    assert.equal(call.mode,'same-origin')
    assert.equal(call.cache,'no-store')
    assert.equal(call.redirect,'error')
    assert.ok(call.signal instanceof AbortSignal)
  }
})
