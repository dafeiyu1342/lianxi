import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as React from '../panel/test/mini-react.mjs'

const source=readFileSync(new URL('../panel/client.js',import.meta.url),'utf8')
const fields=['身份','形象','性格','偏好','习惯'].map(field=>({field,value:'原有的'+field}))
const profile=(pending=true,version='local-v1')=>({ok:true,scope:'local',kind:'self',version,setup:{pending,fields,defaults:fields.slice(1)}})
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
    if(call.method==='GET' && url.endsWith('/config'))return Response.json({ok:true,config:{engineEnabled:true},secret:{configured:false}})
    if(call.method==='GET' && url.endsWith('/models'))return Response.json({ok:true,providers:[]})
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
  const status=(studio,setup,extra)=>{push({data:JSON.stringify({type:'status',status:{
    studio,selfProfileSetup:setup,clock:{hour:8},config:{engineEnabled:true},emotion:{dims:{}},...extra}})});render()}
  const pick=(key,value)=>nodes(tree).find(i=>i.props['data-lianxi-'+key]===value)?.props
  const button=name=>pick('self-action',name)
  const press=async name=>{const btn=button(name);assert.ok(btn && !btn.disabled,name);btn.onClick();await flush()}
  const edit=()=>win.dispatchEvent(new CustomEvent('lianxi:edit-self-profile'))
  const escape=()=>doc.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Escape'}))
  const input=field=>pick('self-field',field)
  render()
  t.after(()=>{React.unmountAll();assert.deepEqual(errors,[])})
  return {calls,dict,status,flush,input,press,button,edit,escape,pick,respond:f=>{handler=f},saved:()=>events,
    html:()=>React.renderToMarkup(Shell,{t:tr}),main:()=>React.renderToTree(Main,{}),render}
}

test('仅主人首次打开时读取，主区与侧栏共用一次。确认默认档案只写入系统提供的四项底稿',async t=>{
  const f=page(t)
  f.status(false,true);f.edit();await f.flush()
  assert.equal(f.calls.length,0)
  f.status(true,undefined);f.status(true,false);await f.flush()
  assert.equal(f.calls.length,0)
  f.status(true,true);f.main();f.status(true,true);await f.flush()
  assert.equal(f.calls.length,1)
  assert.doesNotMatch(f.html(),/原有的身份|<textarea/)
  assert.ok(f.button('skip') && f.button('customize') && f.button('leaveBlank'))
  const accept=f.button('default')
  accept.onClick();accept.onClick();await f.flush()
  assert.equal(f.calls.length,2)
  assert.deepEqual(f.calls[1].body,{scope:'local',kind:'self',action:'setup',version:'local-v1',fields:fields.slice(1)})
  assert.equal(f.saved(),1)
  f.status(true,true);await f.flush()
  assert.equal(f.calls.length,2)
  assert.doesNotMatch(f.html(),/原有的身份/)
})

for(const action of ['skip','close','escape'])test('首次建档 '+action+' 仅提交已看标记，不写入未保存的草稿',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  if(action!=='skip')await f.press('customize')
  if(action!=='skip')f.input('形象').onChange({target:{value:'未保存'}});f.render()
  if(action==='escape'){f.escape();await f.flush()}else await f.press(action)
  assert.equal(f.calls.length,2)
  assert.deepEqual(f.calls[1].body.fields,[])
  assert.doesNotMatch(f.html(),/未保存/)
})

test('已建档者从入口手动打开，取消不写入，只提交有变化的项，旧回调失效',async t=>{
  const f=page(t,{language:'en'})
  f.respond(()=>Response.json(profile(false)))
  f.status(true,false);f.edit();await f.flush()
  assert.ok(f.html().includes('原有的身份'))
  assert.equal(f.input('身份'),undefined)
  for(const {field,value} of fields.slice(1)) {
    assert.equal(f.input(field).value,value)
    assert.equal(f.input(field).maxLength,480)
  }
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
  assert.deepEqual(f.calls[2].body.fields,[{field:'习惯',value:'慢慢看雨'}])
  assert.equal(f.saved(),1)
  for(const key of Object.keys(f.dict.zh).filter(k=>k.startsWith('selfSetup.')))assert.ok(f.dict.en[key],key)
})

test('旧配置冲突时保留草稿，只有主动重读才替换。关闭权限后撤下内容',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  f.respond(call=>call.method==='POST'?Response.json({ok:false,reason:'stale',detail:'PRIVATE_TRACE'},{status:409}):Response.json(profile(true,'v2')))
  await f.press('customize')
  f.input('偏好').onChange({target:{value:'窗台薄荷'}});f.render()
  await f.press('save')
  assert.equal(f.input('偏好').value,'窗台薄荷')
  assert.doesNotMatch(f.html(),/PRIVATE_TRACE/)
  await f.press('reload')
  assert.equal(f.input('偏好').value,'原有的偏好')
  const old=f.button('clearAll')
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
  await f.press('customize')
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

test('首次可直接选择留空成长，后续从自我档案恢复内置底稿',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  const empty=fields.slice(1).map(({field})=>({field,value:''}))
  await f.press('leaveBlank')
  assert.deepEqual(f.calls[1].body.fields,empty)
  const saved=profile(false,'v2')
  saved.setup.fields=[fields[0],...empty]
  f.respond(()=>Response.json(saved))
  f.edit();await f.flush()
  await f.press('restoreAll')
  assert.equal(f.input('性格').value,'原有的性格')
  assert.equal(f.calls.length,3)
  await f.press('save')
  assert.deepEqual(f.calls[3].body.fields,fields.slice(1))
})

test('遇到旧档案先预览改动，跳过保留原文。名称只用于界面中的角色称呼',async t=>{
  const f=page(t)
  const old=profile(true)
  old.setup.fields=fields.map(item=>item.field==='偏好'?{field:'偏好',value:'鲢汐和 Lianxi 的原话'}:item)
  f.respond(call=>Response.json(call.method==='GET'?old:profile(false)))
  f.status(true,true,{config:{engineEnabled:true,companionName:'小溪'}})
  await f.flush()
  assert.match(f.html(),/小溪面板/)
  await f.press('default')
  assert.equal(f.calls.length,1)
  assert.equal(f.input('偏好').value,'原有的偏好')
  await f.press('close')
  assert.deepEqual(f.calls[1].body.fields,[])
  f.edit();await f.flush()
  assert.equal(f.input('偏好').value,'鲢汐和 Lianxi 的原话')
  await f.press('clearAll')
  assert.equal(f.input('偏好').value,'')
  f.pick('self-restore','偏好').onClick();f.render()
  assert.equal(f.input('偏好').value,'鲢汐和 Lianxi 的原话')
})

test('改名与档案使用同一版本。写入失败不改显示名称，重试保留草稿',async t=>{
  const f=page(t)
  f.status(true,false);f.edit();await f.flush()
  const change=value=>{f.pick('self-name',true).onChange({target:{value}});f.render()}
  change('x'.repeat(25))
  assert.ok(f.button('save').disabled)
  change('夜雨')
  f.respond(()=>Response.json({ok:false,reason:'invalid-input'},{status:400}))
  await f.press('save')
  assert.deepEqual(f.calls[1].body,{scope:'local',kind:'self',version:'local-v1',action:'setup',fields:[],companionName:'夜雨'})
  assert.equal(f.pick('self-name',true).value,'夜雨')
  assert.match(f.html(),/鲢汐面板/)
  assert.equal(f.saved(),0)
})

for(const language of ['zh','en'])test('首次告知内自愿打开新手指导、退出、改名，均不自动保存 '+language,async t=>{
  const f=page(t,{language})
  f.status(true,true,{config:{engineEnabled:true,companionName:'清川'}})
  await f.flush()
  const open=async()=>{f.pick('guide','setup').onClick();await f.flush()}
  await open()
  for(const target of ['profile','model','budget','image','studio','skills'])assert.ok(f.pick('guide-to',target))
  assert.match(f.html(),language==='zh'?/认识 清川/:/Meet 清川/)
  assert.match(f.html(),language==='zh'?/全局/:/global/i)
  assert.match(f.html(),/SKILL\.md/)
  assert.match(f.html(),/Agent/i)
  assert.match(f.html(),language==='zh'?/原话和例子/:/examples/i)
  assert.match(f.html(),language==='zh'?/收费/:/charge/i)
  assert.equal(f.input('偏好'),undefined)
  f.escape();await f.flush()
  assert.equal(f.pick('guide-to','model'),undefined)
  assert.ok(f.button('skip'))
  await open()
  f.pick('guide-to','profile').onClick();await f.flush()
  assert.ok(f.input('偏好'))
  assert.equal(f.pick('guide','setup'),undefined)
  f.input('形象').onChange({target:{value:'未保存的改动'}});f.render()
  await f.press('cancel')
  assert.ok(f.pick('guide-to','profile'))
  assert.equal(f.calls.length,1)
  assert.equal(f.saved(),0)
  await f.press('back')
  assert.ok(f.button('skip'))
  assert.doesNotMatch(f.html(),/未保存的改动/)
})

test('新手指导跳转预算无写入，设置可再次打开，收回权限后撤下',async t=>{
  const f=page(t)
  f.status(true,true);await f.flush()
  f.pick('guide','setup').onClick();await f.flush()
  f.pick('guide-to','budget').onClick();await f.flush()
  assert.equal(f.pick('group','budget').hidden,false)
  assert.equal(f.pick('dialog','self-setup'),undefined)
  f.pick('settings-back',true).onClick();await f.flush()
  assert.ok(f.pick('guide-to','budget'))
  f.pick('guide-back',true).onClick();await f.flush()
  assert.equal(f.pick('guide-to','budget'),undefined)
  assert.equal(f.pick('subtab','gov')['aria-expanded'],false)
  f.pick('guide','settings').onClick();await f.flush()
  f.pick('guide-to','model').onClick();await f.flush()
  assert.ok(f.pick('editor','model'))
  f.pick('settings-back',true).onClick();await f.flush()
  assert.ok(f.pick('guide-to','image'))
  f.pick('guide-to','image').onClick();await f.flush()
  assert.ok(f.pick('editor','image'))
  assert.ok(f.calls.every(call=>call.method==='GET'))
  f.status(false,false,{configRevision:2});await f.flush()
  assert.equal(f.pick('guide','settings'),undefined)
  assert.ok(f.pick('settings-restricted',true))
})
