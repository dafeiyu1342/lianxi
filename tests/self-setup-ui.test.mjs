import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as React from '../panel/test/mini-react.mjs'

const source=readFileSync(new URL('../panel/client.js',import.meta.url),'utf8')
const fields=['身份','形象','性格','偏好','习惯'].map(field=>({field,value:'原有的'+field}))
const profile=(pending=true,version='local-v1')=>({ok:true,scope:'local',kind:'self',version,setup:{pending,fields}})
const nodes=n=>n && typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
const noop=()=>{}
function page(t,{preview=false,language='zh'}={}) {
  React.resetInstances()
  const calls=[],errors=[]
  let factory,Shell,Main,push,dict,handler,tree,events=0
  const win=Object.assign(new EventTarget(),{location:{origin:'https://panel.invalid'},__LIANXI_PREVIEW__:preview,
    __ModuleLoader__:{load:d=>{factory=d.factory}}})
  const doc=Object.assign(new EventTarget(),{baseURI:'https://panel.invalid/ui/',head:{appendChild:noop},createElement:()=>({dataset:{}}),querySelector:()=>null})
  win.addEventListener('lianxi:self-profile-saved',()=>events++)
  class Events{
    addEventListener(name,fn){if(name==='message')push=fn}
    close(){}
  }
  async function fetch(url,init) {
    const call={url,method:init.method,signal:init.signal,...(init.body?{body:JSON.parse(init.body)}:{})}
    calls.push(call)
    if (call.url!=='/ui/api/lianxi/profiles'+(call.method==='GET'?'?scope=local&kind=self':'') ||
        init.credentials!=='same-origin' || init.mode!=='same-origin' || init.redirect!=='error' || init.cache!=='no-store' ||
        !(init.signal instanceof AbortSignal)) errors.push('unexpected request')
    if(handler)return handler(call)
    return Response.json(profile(call.method==='GET'))
  }
  new Function('window','document','fetch','EventSource','setTimeout','clearTimeout',source)(win,doc,fetch,Events,noop,noop)
  const tr=(key,args={})=>(dict[language][key]??key).replace(/\{(\w+)\}/gu,(_,k)=>String(args[k]))
  factory(()=>React).apply({effect:f=>f(),locale:{register:(_,d)=>{dict=d},bind:()=>tr},sidebarRightTabs:{register:noop},
    slots:{inject:(_,f)=>f(),register({key},component){
      if (key?.endsWith('#status')) Shell=component
      if (key?.endsWith('#nav-status')) Main=component
    }}})
  const render=()=>{tree=React.renderToTree(Shell,{t:tr})}
  const flush=async()=>{render();await new Promise(r=>setImmediate(r));render()}
  const status=(studio,setup)=>{push({data:JSON.stringify({type:'status',status:{
    studio,selfProfileSetup:setup,clock:{hour:8},config:{engineEnabled:true},emotion:{dims:{}}}})});render()}
  const pick=(key,value)=>nodes(tree).find(i=>i.props['data-lianxi-'+key]===value)?.props
  const button=name=>pick('self-action',name)
  const press=async name=>{const btn=button(name);assert.ok(btn && !btn.disabled,name);btn.onClick();await flush()}
  const edit=()=>win.dispatchEvent(new CustomEvent('lianxi:edit-self-profile'))
  const escape=()=>doc.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape'}))
  const input=field=>pick('self-field',field)
  render()
  t.after(()=>{React.unmountAll();assert.deepEqual(errors,[])})
  return {calls,dict,status,flush,input,press,button,edit,escape,respond:f=>{handler=f},saved:()=>events,
    html:()=>React.renderToMarkup(Shell,{t:tr}),main:()=>React.renderToTree(Main,{}),render}
}

test('仅主人首次打开时读取，主区与侧栏共用一次。使用默认档案不回传旧值',async t=>{
  const f=page(t)
  f.status(false,true);f.edit();await f.flush()
  assert.equal(f.calls.length,0)
  f.status(true,undefined);f.status(true,false);await f.flush()
  assert.equal(f.calls.length,0)
  f.status(true,true);f.main();f.status(true,true);await f.flush()
  assert.equal(f.calls.length,1)
  assert.ok(f.html().includes('原有的身份'))
  assert.equal(f.input('身份'),undefined)
  for (const {field,value} of fields.slice(1)) {
    assert.equal(f.input(field).value,value)
    assert.equal(f.input(field).maxLength,480)
  }
  const accept=f.button('default')
  accept.onClick();accept.onClick();await f.flush()
  assert.equal(f.calls.length,2)
  assert.deepEqual(f.calls[1].body,{scope:'local',kind:'self',action:'setup',version:'local-v1',fields:[]})
  assert.equal(f.saved(),1)
  f.status(true,true);await f.flush()
  assert.equal(f.calls.length,2)
  assert.doesNotMatch(f.html(),/原有的身份/)
})

for(const action of ['skip','close','escape'])test('首次建档 '+action+' 仅提交已看标记，不写入未保存的草稿',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  f.input('形象').onChange({target:{value:'未保存'}});f.render()
  if(action==='escape'){f.escape();await f.flush()}else await f.press(action)
  assert.equal(f.calls.length,2)
  assert.deepEqual(f.calls[1].body.fields,[])
  assert.doesNotMatch(f.html(),/未保存/)
})

test('已建档者从入口手动打开，取消不写入，保存只提交四项，旧回调失效',async t=>{
  const f=page(t,{language:'en'})
  f.respond(()=>Response.json(profile(false)))
  f.status(true,false);f.edit();await f.flush()
  const old=f.button('cancel')
  assert.ok(f.button('save').disabled)
  await f.press('cancel')
  assert.equal(f.calls.length,1)
  f.edit();await f.flush()
  old.onClick();await f.flush()
  for (const text of ['a'.repeat(241),'多行\n输入','𠮷'.repeat(241)]) {
    f.input('习惯').onChange({target:{value:text}});f.render()
    assert.ok(f.button('save').disabled)
  }
  // 留空允许保存（清空该项让角色自己写）
  f.input('习惯').onChange({target:{value:'   '}});f.render()
  assert.equal(f.button('save').disabled,false)
  f.input('习惯').onChange({target:{value:'𠮷'.repeat(240)}});f.render()
  assert.equal(f.button('save').disabled,false)
  f.input('习惯').onChange({target:{value:'慢慢看雨'}});f.render()
  assert.ok(!f.button('save').disabled)
  await f.press('save')
  assert.equal(f.calls.length,3)
  assert.deepEqual(f.calls[2].body.fields,[...fields.slice(1,4),{field:'习惯',value:'慢慢看雨'}])
  assert.equal(f.saved(),1)
  for(const key of Object.keys(f.dict.zh).filter(k=>k.startsWith('selfSetup.')))assert.ok(f.dict.en[key],key)
})

test('旧配置冲突时保留草稿，只有主动重读才替换。关闭权限后撤下内容',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  f.respond(call=>call.method==='POST'?Response.json({ok:false,reason:'stale',detail:'PRIVATE_TRACE'},{status:409}):Response.json(profile(true,'v2')))
  f.input('偏好').onChange({target:{value:'窗台薄荷'}});f.render()
  await f.press('save')
  assert.equal(f.input('偏好').value,'窗台薄荷')
  assert.doesNotMatch(f.html(),/PRIVATE_TRACE/)
  await f.press('reload')
  assert.equal(f.input('偏好').value,'原有的偏好')
  const old=f.button('default')
  f.status(false,true);await f.flush()
  old.onClick();f.edit();await f.flush()
  assert.equal(f.calls.length,3)
  assert.doesNotMatch(f.html(),/原有的身份/)
})

test('建档读取失败不会循环弹出或写入空档案，手动打开仍可重试',async t=>{
  const f=page(t)
  f.respond(()=>Response.json({ok:false,reason:'storage-error',message:'RAW_ERROR'},{status:500}))
  f.status(true,true);await f.flush()
  assert.ok(f.button('reload'))
  assert.doesNotMatch(f.html(),/RAW_ERROR/)
  await f.press('close')
  f.status(true,true);f.status(true,true);await f.flush()
  assert.equal(f.calls.length,1)
  f.respond(null)
  f.edit();await f.flush()
  assert.ok(f.input('性格'))
  await f.press('cancel')
  assert.equal(f.calls.length,2)
})

test('提交时撤销权限，不能回填私人值、派发保存通知或在重获权限后重发',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  const gate=Promise.withResolvers()
  f.respond(()=>gate.promise)
  f.input('性格').onChange({target:{value:'更新示例'}});f.render()
  f.button('save').onClick()
  f.status(false,true)
  assert.equal(f.calls[1].signal.aborted,true)
  gate.resolve(Response.json(profile(false)))
  f.status(true,false);await f.flush()
  assert.equal(f.saved(),0)
  assert.equal(f.calls.length,2)
  assert.doesNotMatch(f.html(),/原有的身份|更新示例/)
})

test('预览页面、收回权限和迟到的消息都不能开启建档',async t=>{
  const preview=page(t,{preview:true})
  preview.status(true,true);preview.edit();await preview.flush()
  assert.equal(preview.calls.length,0)
  React.unmountAll()
  const f=page(t)
  const gate=Promise.withResolvers()
  f.respond(()=>gate.promise)
  f.status(true,true);await f.flush()
  assert.equal(f.calls.length,1)
  f.status(false,false)
  assert.equal(f.calls[0].signal.aborted,true)
  gate.resolve(Response.json(profile()));await f.flush()
  assert.doesNotMatch(f.html(),/原有的身份/)
})
