// 只运行界面与合成请求夹具，不加载引擎、宿主或任何真实资料。
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import * as React from './mini-react.mjs'

const client=readFileSync(new URL('../client.js',import.meta.url),'utf8')
const wait=()=>new Promise(resolve=>setImmediate(resolve))
const noop=()=>{}
const nodes=n=>n && typeof n==='object' ? [n,...n.children.flatMap(nodes)] : []
const text=n=>n && typeof n==='object' ? n.children.map(text).join(' ') : String(n)
const at=Date.UTC(2026,1,1)
const row=(id,extra={})=>({id,field:'习惯',value:'散步',project:null,updatedAt:at,revision:1,
  state:'active',origin:'owner',pinned:false,canCite:true,cite:false,hasSource:false,...extra})
const packet=(scope,kind,items,extra={})=>({ok:true,version:'v1',scope,kind,items,methods:[],...extra})
const types=['user','project','self','event']
const scopes=[{id:'one',label:'A12345',alias:'合成甲',lastAt:at},{id:'two',label:'B23456',lastAt:at},
  {id:'local',label:'local',lastAt:null}]

function fixture(t,{owner=true,locale='zh',preview=false,dispatchEvent=noop}={}) {
  React.resetInstances()
  const calls=[],errors=[]
  let factory,Status,tree,dict,push,handler
  const win={dispatchEvent,__ModuleLoader__:{load:bundle=>{factory=bundle.factory}},__LIANXI_PREVIEW__:preview,
    location:{origin:'https://panel.invalid'}}
  const doc={baseURI:'https://panel.invalid/ui/',head:{appendChild:noop},createElement:()=>({dataset:{}}),querySelector:()=>null,
    addEventListener:noop,removeEventListener:noop}
  class Events {
    addEventListener(key,fn){if(key==='message')push=fn}
    close(){}
  }
  const unhandled=()=>Response.json({ok:false,reason:'unsupported'},{status:503})
  async function fetch(url,init) {
    const path=new URL(url,doc.baseURI)
    if (path.pathname==='/ui/api/lianxi/memory-vault') return unhandled()
    if (path.pathname!=='/ui/api/lianxi/profiles' || !url.startsWith('/ui/') || init.credentials!=='same-origin' ||
        init.mode!=='same-origin' || init.redirect!=='error' || init.cache!=='no-store' || !init.signal) {
      errors.push('unexpected request')
      return unhandled()
    }
    const req={url,method:init.method,signal:init.signal,params:Object.fromEntries(path.searchParams)}
    if (req.method==='POST') {
      if (path.search || init.headers['content-type']!=='application/json') errors.push('invalid POST')
      req.body=JSON.parse(init.body)
    }
    calls.push(req)
    if (handler) {
      const reply=await handler(req)
      if (reply) return reply
    }
    if (req.method!=='GET') return unhandled()
    const {scope,kind}=req.params
    if (!scope) return Response.json({ok:true,scopes})
    return Response.json(packet(scope,kind,[row('A',{value:scope+'-'+kind,project:kind==='project'?'示例':null})]))
  }
  new Function('window','document','EventSource','fetch','setTimeout','clearTimeout',client)(win,doc,Events,fetch,noop,noop)
  const tr=(key,args={})=>{
    const value=dict[locale][key]
    if(!value && key.startsWith('profiles.')) errors.push(key)
    return value===undefined?key:value.replace(/\{(\w+)\}/g,(_,k)=>String(args[k]))
  }
  factory(()=>React).apply({effect:fn=>fn(),locale:{bind:()=>tr,register:(_,data)=>{dict=data}},
    sidebarRightTabs:{register:noop},slots:{inject:(_,fn)=>fn(),register:(options,component)=>{
      if(options.key?.endsWith('#status')) Status=component
    }}})
  const render=()=>{tree=React.renderToTree(Status,{t:tr})}
  const flush=async()=>{render();await wait();render()}
  function status(allowed,reason,changes={}) {
    const status={config:{engineEnabled:true},clock:{hour:14},emotion:{dims:{}},
      experience:{revision:1},memory:2,skillRevision:1,...changes}
    if (allowed) Object.assign(status,{memoryTiers:{identity:0,rules:0,knowledge:0,recent:0,archive:0},
      affairs:{open:0,stale:0,done:0,cancelled:0}})
    push({data:JSON.stringify({type:'status',status,reason})})
    render()
  }
  const find=(attr,value,base=tree)=>nodes(base).find(n=>n.props['data-lianxi-'+attr]===value)
  const pick=(attr,value,base)=>find('profile-'+attr,value,base)
  const entry=id=>pick('item',id)
  const action=(name,id)=>pick('action',name,id===undefined?tree:entry(id))
  const press=async button=>{
    assert.ok(button,'missing button')
    assert.ok(!button.props.disabled,text(button))
    button.props.onClick()
    await flush()
  }
  const change=async (key,value)=>{
    const input=['scope','project','person'].includes(key) ? pick(key,true) : pick('input',key)
    assert.ok(input && !input.props.disabled,key)
    input.props.onChange({target:{value}})
    await flush()
  }
  const submit=async()=>{
    const form=nodes(tree).find(n=>n.props['data-lianxi-profile-form'])
    assert.ok(form && !action('save').props.disabled)
    form.props.onSubmit({preventDefault:noop})
    await flush()
  }
  render()
  status(owner)
  t.after(()=>{React.unmountAll();assert.deepEqual(errors,[])})
  return {calls,handler:f=>{handler=f},status,pick,find,entry,action,change,press,flush,submit,
    search:async()=>{pick('page-form',true).props.onSubmit({preventDefault:noop});await flush()},
    click:(name,id)=>press(action(name,id)),kind:k=>press(pick('kind',k)),tab:k=>press(pick('tab',k)),
    page:k=>press(find('subtab',k)),confirm:(key='accept')=>press(find('confirm',key)),
    html:()=>React.renderToMarkup(Status,{t:tr}),
  }
}

test('profiles: only owner opening the book reads scopes, and closing drops drafts and content',async t=>{
  const f=fixture(t,{owner:false})
  await f.page('vault')
  assert.ok(!f.action('open'))
  f.status(true)
  assert.ok(f.action('open'))
  assert.equal(f.calls.length,0)
  await f.click('open')
  assert.deepEqual(f.calls.map(c=>c.params),[{}, {scope:'one',kind:'user'}])
  for(const kind of types) assert.ok(f.pick('kind',kind))
  assert.match(f.html(),/A12345/)
  const options=nodes(f.pick('scope',true)).filter(n=>n.type==='option')
  const stamp=new Date(at).toLocaleDateString('zh-CN',{month:'short',day:'numeric'})
  assert.deepEqual(options.map(text),['私聊 A12345 · 合成甲','私聊 B23456 · '+stamp,'仅本机'])
  assert.match(f.html(),/one-user/)
  await f.click('add')
  await f.change('value','UNSAVED')
  await f.click('close')
  assert.doesNotMatch(f.html(),/A12345|one-user|UNSAVED/)
  await f.click('open')
  assert.equal(f.pick('input','value'),undefined)
  await f.page('vitals')
  assert.doesNotMatch(f.html(),/A12345|one-user|UNSAVED/)
  await f.page('vault')
  assert.ok(f.action('open'))
  assert.equal(f.calls.length,4)
})

test('profiles: preview never fetches profiles',async t=>{
  const f=fixture(t,{preview:true})
  await f.page('vault')
  assert.ok(!f.action('open'))
  assert.equal(f.calls.length,0)
})

test('此刻的档案册入口只在可用时显示，打开不加载创作，关闭后不残留私聊资料',async t=>{
  const f=fixture(t,{owner:false})
  assert.equal(f.find('profile-launch',true),undefined)
  f.status(true,'tick',{studio:true})
  assert.equal(f.calls.length,0)
  assert.ok(f.find('creation-launch',true))
  await f.press(f.find('profile-launch',true))
  assert.deepEqual(f.calls.map(c=>c.params),[{}, {scope:'one',kind:'user'}])
  assert.ok(f.pick('kind','event') && f.pick('kind','self'))
  assert.match(f.html(),/one-user/)
  await f.click('close')
  assert.ok(f.find('profile-launch',true)&&f.find('creation-launch',true))
  assert.doesNotMatch(f.html(),/one-user|A12345/)
  await f.press(f.find('profile-launch',true))
  f.status(false)
  await f.flush()
  assert.equal(f.find('profile-launch',true),undefined)
  assert.doesNotMatch(f.html(),/one-user|A12345/)
})

function eventPage(scope,rows,{page=1,q='',id,earlier=false,version='events'}={}) {
  const filtered=rows.filter(item=>item.origin!=='legacy'?!earlier:scope==='local' && (earlier || q))
    .filter(item=>Object.values(item).join(' ').toLowerCase().includes(q.toLowerCase()))
  const total=filtered.length
  const items=filtered.slice((page-1)*6,page*6).map(item=>item.id===id ? item :
    {id:item.id,at:item.at,origin:item.origin,subject:item.subject})
  return {ok:true,scope,kind:'event',version,items,earlier,pagination:{page,pages:Math.max(1,Math.ceil(total/6)),total}}
}

test('事件档案、早期原件默认只列摘要，按需展开一条，搜索跨页并在切换范围时清空',async t=>{
  const f=fixture(t)
  const rows=Array.from({length:14},(_,i)=>({id:'e'+i,at,subject:'计划做书签'+i,origin:'lianxi',
    expectation:'准备木片'+i,outcome:'这次只要第一步',next:'核实纸张'+i}))
  const legacy=Array.from({length:7},(_,i)=>({id:'old'+i,at,origin:'legacy',text:'早期的综合整理'+i}))
  f.handler(({body})=>{
    if(body?.kind!=='event')return
    assert.equal(body.action,'browse')
    return Response.json(eventPage(body.scope,[...rows,...legacy],body))
  })
  await f.page('vault');await f.click('open');await f.kind('event')
  assert.deepEqual(f.calls.at(-1).body,{scope:'one',kind:'event',action:'browse',q:'',page:1,earlier:false})
  assert.match(f.html(),/计划做书签5/)
  assert.doesNotMatch(f.html(),/计划做书签6|核实纸张|准备木片|早期的综合整理|one-user/)
  assert.ok(!f.action('earlier'))
  await f.press(f.pick('expand','e0'))
  assert.match(text(f.pick('event','e0')),/原判断.*准备木片0.*实际结果.*第一步.*下次.*核实纸张0/)
  assert.equal(f.calls.at(-1).body.version,'events')
  await f.press(f.pick('expand','e1'))
  assert.doesNotMatch(f.html(),/准备木片0/)
  assert.match(f.html(),/准备木片1/)
  await f.click('next-page')
  assert.equal(f.calls.at(-1).body.page,2)
  assert.ok(f.pick('event','e6') && !f.pick('event','e1'))
  assert.doesNotMatch(f.html(),/准备木片/)
  await f.change('search','核实纸张13')
  await f.search()
  assert.equal(f.calls.at(-1).body.page,1)
  assert.equal(f.calls.at(-1).body.q,'核实纸张13')
  assert.ok(f.pick('event','e13') && !f.pick('event','e6'))
  await f.change('scope','local')
  assert.equal(f.calls.at(-1).body.q,'')
  assert.equal(f.action('earlier').props['aria-expanded'],false)
  await f.click('earlier')
  assert.ok(!f.pick('event','e0') && f.pick('event','old5'))
  assert.doesNotMatch(f.html(),/早期的综合整理/)
  await f.click('next-page')
  await f.press(f.pick('expand','old6'))
  assert.match(f.html(),/早期的综合整理6/)
  await f.change('scope','two')
  assert.equal(f.calls.at(-1).body.earlier,false)
  assert.doesNotMatch(f.html(),/早期的综合整理/)
  for(const key of ['add','edit','cite','accept','archive','remove','manage','restore','pin'])assert.ok(!f.action(key),key)
  assert.ok(f.calls.every(c=>c.method==='GET' || (c.body.action==='browse' && !c.url.includes('?'))))
})

test('按页查看历史，只展开单条，搜索换页时中止旧请求，撤权后迟到详情不展示',async t=>{
  const f=fixture(t,{locale:'en'})
  const rows=Array.from({length:8},(_,i)=>row('h'+i,{field:'Past '+i,state:'archived',value:'Hidden '+i}))
  const packetFor=({page=1,id,q=''})=>{
    const found=rows.filter(item=>item.value.includes(q))
    const items=found.slice((page-1)*6,page*6).map(item=>item.id===id?item:{...item,value:undefined})
    return packet('one','user',items,{history:{page,pages:Math.max(1,Math.ceil(found.length/6)),total:found.length,
      project:'',counts:[{project:null,count:8}]}})
  }
  let deferred
  f.handler(req=>{
    if (req.params.scope || req.body?.action==='browse') {
      if (deferred && req.body?.id) return deferred.promise
      return Response.json(packetFor(req.body || {}))
    }
  })
  await f.page('vault');await f.click('open');await f.tab('history')
  assert.ok(f.entry('h0') && !f.entry('h6'))
  assert.doesNotMatch(f.html(),/Hidden/)
  await f.press(f.pick('expand','h0'))
  assert.match(f.html(),/Hidden 0/)
  await f.click('next-page')
  assert.ok(f.entry('h6') && !f.entry('h0'))
  deferred=Promise.withResolvers()
  await f.press(f.pick('expand','h6'))
  const stale=f.calls.at(-1).signal
  await f.change('search','Hidden 7')
  await f.search()
  assert.ok(stale.aborted)
  deferred.resolve(Response.json(packetFor({page:2,id:'h6'})))
  await f.flush()
  assert.ok(f.entry('h7') && !f.entry('h6'))
  assert.doesNotMatch(f.html(),/Hidden 6/)
  deferred=Promise.withResolvers()
  await f.press(f.pick('expand','h7'))
  const late=f.calls.at(-1).signal
  f.status(false)
  deferred.resolve(Response.json(packetFor({q:'Hidden 7',id:'h7'})))
  await f.flush()
  assert.ok(late.aborted)
  assert.doesNotMatch(f.html(),/Hidden 7|Past 7|A12345/)
})

test('只有本机时也能查看形象、习惯与成长，拒绝未绑定的用户事件',async t=>{
  const events=[]
  const f=fixture(t,{dispatchEvent:event=>events.push(event)})
  let habit='在安静时写随笔'
  f.handler(req=>{
    if(!req.params.scope && !req.body)return Response.json({ok:true,scopes:[scopes.at(-1)]})
    if(req.params.kind==='self')return Response.json(packet('local','self',[],{
      portrait:[{field:'形象',value:'紫色长发'},{field:'习惯',value:habit},{field:'成长',value:'学会了等待'}],
    }))
    if(req.body?.kind==='event')return Response.json(eventPage('local',[
      {id:'e1',at,origin:'user',subject:'WRONG_PRIVATE_CHAT',expectation:'原判断',outcome:'结果',next:'做法'}],req.body))
  })
  await f.page('vault');await f.click('open');await f.kind('self')
  assert.match(text(f.pick('portrait',true)),/紫色长发.*在安静时写随笔.*学会了等待/)
  assert.doesNotMatch(f.html(),/这段私聊使用的技能/)
  const reads=f.calls.length
  await f.click('editSelf')
  assert.equal(events.length,1)
  assert.equal(events[0].type,'lianxi:edit-self-profile')
  assert.equal(events[0].detail,null)
  assert.equal(f.calls.length,reads)
  habit='早晨看云'
  f.status(true,'profiles');await f.flush()
  assert.match(f.html(),/早晨看云/)
  assert.doesNotMatch(f.html(),/在安静时写随笔/)
  await f.kind('event')
  assert.ok(!f.action('editSelf'))
  assert.ok(f.pick('error','storage-error'))
  assert.doesNotMatch(f.html(),/WRONG_PRIVATE_CHAT|紫色长发/)
})

test('自我档案中动态描述与当窗技能分开，早期宿主仍能打开',async t=>{
  const f=fixture(t,{locale:'en'})
  f.handler(req=>{
    if(req.params.kind==='self')return Response.json(packet(req.params.scope,'self',[],{
      portrait:[{field:'形象',value:'银紫色长发'},{field:'成长',value:'能慢慢听完'}],
      methods:req.params.scope==='one'?[{category:'one-step',version:3,method:'METHOD_ONE'}]:[],
    }))
  })
  await f.page('vault');await f.click('open');await f.kind('self')
  assert.match(text(f.pick('portrait',true)),/形象.*银紫色长发.*成长.*能慢慢听完/)
  assert.match(f.html(),/METHOD_ONE/)
  await f.change('scope','two')
  assert.match(f.html(),/银紫色长发/)
  assert.doesNotMatch(f.html(),/METHOD_ONE/)
  await f.kind('user')
  assert.doesNotMatch(f.html(),/银紫色长发|能慢慢听完|METHOD_ONE/)
  f.handler(req=>req.body?.kind==='event'?Response.json({ok:false,reason:'invalid-input'},{status:400}):null)
  await f.kind('event')
  assert.match(f.html(),/upgrade/i)
  assert.ok(!f.action('add'))
  await f.kind('self')
  assert.match(f.html(),/two-self/)
})

test('拒绝错窗和结构损坏的事件档案，迟到的旧回复不能覆盖新范围',async t=>{
  const f=fixture(t)
  const data={ok:true,scope:'one',kind:'event',version:'event',items:[
    {id:'e',at,subject:'PRIVATE_EVENT',expectation:'推断',outcome:'结果',next:'做法',origin:'user'}],legacy:[]}
  const delayed=Promise.withResolvers()
  f.handler(req=>req.body?.kind==='event'&&req.body.scope==='one'?delayed.promise:
    req.body?.kind==='event'?Response.json(data):null)
  await f.page('vault');await f.click('open');await f.kind('event')
  const signal=f.calls.at(-1).signal
  await f.change('scope','two')
  assert.ok(signal.aborted)
  delayed.resolve(Response.json(data))
  await f.flush()
  assert.doesNotMatch(f.html(),/PRIVATE_EVENT|one-user/)
  assert.ok(f.pick('error','storage-error'))
  f.handler(req=>req.body?.kind==='event'?Response.json({...data,scope:'two',legacy:[{id:'invalid',text:'PRIVATE_LEGACY'}]}):null)
  await f.click('refresh')
  assert.doesNotMatch(f.html(),/PRIVATE_EVENT|PRIVATE_LEGACY/)
  assert.ok(f.pick('error','storage-error'))
  f.status(false)
  assert.equal(f.pick('kind','event'),undefined)
})

test('profiles: project filtering stays local, save targets the selected private scope, local and self cannot cite',async t=>{
  const f=fixture(t,{locale:'en'})
  f.handler(req=>{
    if(req.params.kind==='project')return Response.json(packet('two','project',[
      row('P1',{field:'进度',value:'已完成',project:'青屿'}),row('P2',{project:'茶园',field:'目标'})]))
    if(req.params.kind==='self')return Response.json(packet(req.params.scope,'self',[row('S',{origin:'reflection'})],
      {methods:[{category:'one-step',version:2,method:'EXAMPLE_METHOD'}]}))
    if(req.body?.action==='add')return Response.json(packet('two','project',[row('P3',{project:'茶园',field:'决策',value:'先验收'})]))
  })
  await f.page('vault');await f.click('open');await f.change('scope','two')
  assert.doesNotMatch(f.html(),/one-user/)
  await f.kind('project')
  assert.ok(f.entry('P1') && f.entry('P2'))
  const reads=f.calls.length
  await f.change('project','茶园')
  assert.ok(!f.entry('P1') && f.entry('P2'))
  await f.change('search','未命中')
  assert.ok(!f.entry('P2'))
  assert.equal(f.calls.length,reads)
  await f.click('add')
  assert.equal(f.pick('input','project').props.value,'茶园')
  await f.change('field','决策');await f.change('value','先验收');await f.submit()
  assert.deepEqual(f.calls.at(-1).body,{action:'add',scope:'two',kind:'project',project:'茶园',field:'决策',value:'先验收',version:'v1'})
  await f.kind('self')
  assert.match(f.html(),/Lianxi.*EXAMPLE_METHOD/s)
  await f.click('manage')
  assert.ok(!f.action('cite'))
  await f.change('scope','local')
  assert.doesNotMatch(f.html(),/EXAMPLE_METHOD/)
  await f.kind('user')
  await f.click('manage')
  assert.ok(!f.action('cite'))
  assert.match(f.html(),/Local only/)
})

test('profiles: original is opt-in; skip, confirm, pin, cite, archive, restore and remove use exact revisions',async t=>{
  const f=fixture(t)
  const idea=row('A',{state:'pending',origin:'user',hasSource:true})
  let item=idea,rev=1
  f.handler(req=>{
    if(req.params.scope)return Response.json(packet('one','user',[item]))
    if(!req.body) return
    const b=req.body
    if(b.action==='source')return Response.json({ok:true,source:{text:'SYNTHETIC_SOURCE',origin:'user',at}})
    if(b.action==='pin')item={...item,pinned:b.enabled}
    if(b.action==='cite')item={...item,cite:b.enabled}
    if(b.action==='ignore')item={...item,state:'ignored'}
    if(b.action==='accept'||b.action==='restore')item={...item,state:'active'}
    if(b.action==='archive')item={...item,state:'archived',cite:false}
    return Response.json(packet('one','user',b.action==='remove'?[]:[item],{version:'v'+(++rev)}))
  })
  await f.page('vault');await f.click('open');await f.tab('pending')
  assert.equal(f.calls.length,2)
  assert.ok(!f.action('remove')&&!f.action('cite')&&!f.action('edit'))
  await f.click('source')
  assert.match(f.html(),/SYNTHETIC_SOURCE/)
  await f.click('ignore')
  assert.doesNotMatch(f.html(),/SYNTHETIC_SOURCE/)
  await f.click('accept')
  assert.equal(f.action('manage').props['aria-expanded'],false)
  assert.ok(!f.action('edit') && !f.action('pin') && !f.action('cite'))
  await f.click('manage')
  await f.click('pin')
  assert.equal(f.action('pin').props['aria-pressed'],true)
  const n=f.calls.length
  await f.click('cite');await f.confirm('cancel')
  assert.equal(f.calls.length,n)
  await f.click('cite');await f.confirm()
  assert.deepEqual(f.calls.at(-1).body,{action:'cite',kind:'user',scope:'one',id:'A',enabled:true,version:'v4',confirmed:true})
  await f.click('cite')
  assert.equal(f.calls.at(-1).body.enabled,false)
  assert.ok(!('confirmed' in f.calls.at(-1).body))
  await f.click('archive')
  assert.ok(f.action('restore')&&!f.action('cite'))
  await f.click('restore')
  await f.click('manage')
  await f.click('remove');await f.confirm('cancel')
  assert.notEqual(f.calls.at(-1).body.action,'remove')
  await f.click('remove');await f.confirm()
  assert.deepEqual(f.calls.at(-1).body,{action:'remove',kind:'user',scope:'one',version:'v8',id:'A',confirmed:true})
  assert.ok(!f.entry('A'))
})

test('profiles: newer suggestion pauses citation and only allows revoking earlier consent',async t=>{
  const f=fixture(t)
  let cite=true
  f.handler(req=>{
    if(req.params.scope || req.body) {
      if(req.body)cite=req.body.enabled
      return Response.json(packet('one','user',[row('A',{needsReview:true,cite}),row('B',{state:'pending',value:'新的习惯'})]))
    }
  })
  await f.page('vault');await f.click('open')
  assert.match(text(f.entry('A')),/有更新待确认，暂停引用/)
  await f.click('manage')
  assert.equal(f.action('cite').props['aria-checked'],true)
  await f.click('cite')
  assert.equal(f.calls.at(-1).body.enabled,false)
  assert.ok(f.action('cite').props.disabled)
  f.action('cite').props.onClick()
  await f.flush()
  assert.ok(!f.find('dialog','confirm'))
  assert.equal(f.calls.length,3)
})

test('profiles: exact conflict replacement requires fresh consent and blocks duplicate clicks',async t=>{
  const f=fixture(t)
  const before=row('A',{value:'OLD_VALUE'})
  f.handler(req=>{
    if(req.params.scope)return Response.json(packet('one','user',[before]))
    if(req.body?.action==='add'&&!req.body.replace)return Response.json({ok:false,reason:'conflict',current:before},{status:409})
    if(req.body?.replace)return Response.json(packet('one','user',[{...before,state:'archived'},row('new',{value:'NEW_VALUE'})],{version:'v2'}))
  })
  await f.page('vault');await f.click('open');await f.click('add')
  await f.change('field','习惯');await f.change('value','NEW_VALUE')
  await f.submit()
  assert.deepEqual(f.calls.at(-1).body,{action:'add',kind:'user',scope:'one',field:'习惯',value:'NEW_VALUE',project:null,version:'v1'})
  assert.match(text(f.find('dialog','confirm')),/OLD_VALUE.*NEW_VALUE/s)
  const stale=f.find('confirm','accept')
  await f.confirm('cancel')
  stale.props.onClick()
  assert.equal(f.calls.length,3)
  await f.submit()
  const accept=f.find('confirm','accept')
  accept.props.onClick();accept.props.onClick()
  await f.flush()
  assert.equal(f.calls.length,5)
  assert.deepEqual(f.calls.at(-1).body,{action:'add',kind:'user',scope:'one',field:'习惯',value:'NEW_VALUE',project:null,
    version:'v1',confirmed:true,replace:'A'})
  assert.ok(f.entry('new'))
  await f.tab('history')
  assert.ok(f.entry('A'))
})

test('profiles: stale edit is never retried automatically, and stale conflict cannot overwrite another window',async t=>{
  const f=fixture(t)
  let n=1
  f.handler(req=>{
    if(req.params.scope)return Response.json(packet('one','user',[row('A',{value:'OLD_'+n})],{version:'v'+n}))
    if(req.body?.action==='edit') {
      if(n===1)return Response.json({ok:false,reason:'conflict',current:row('B')},{status:409})
      return Response.json({ok:false,reason:'stale'},{status:409})
    }
  })
  await f.page('vault');await f.click('open');await f.click('manage');await f.click('edit')
  await f.change('field','目标');await f.change('value','DRAFT')
  await f.submit()
  const confirm=f.find('confirm','accept')
  n=2
  f.status(true,'profiles')
  confirm.props.onClick();await f.flush()
  assert.equal(f.calls.length,3)
  assert.equal(f.pick('input','value').props.value,'DRAFT')
  assert.ok(f.action('save').props.disabled)
  await f.click('refresh')
  assert.match(f.html(),/OLD_2/)
  await f.submit()
  assert.deepEqual(f.calls.at(-1).body,{action:'edit',scope:'one',kind:'user',id:'A',field:'目标',value:'DRAFT',project:null,version:'v2'})
  assert.ok(f.action('save').props.disabled)
  assert.equal(f.calls.length,6)
  await f.page('vitals');await f.page('vault')
  assert.doesNotMatch(f.html(),/DRAFT|OLD_2/)
})

test('profiles: late responses cannot cross scope, original revocation, closed book or lost owner access',async t=>{
  const f=fixture(t)
  let release,signal
  const delayed=req=>new Promise(resolve=>{release=resolve;signal=req.signal})
  f.handler(req=>req.params.scope==='one'?delayed(req):null)
  await f.page('vault');await f.click('open')
  await f.change('scope','two')
  assert.ok(signal.aborted)
  release(Response.json(packet('one','user',[row('A',{value:'PRIVATE_OLD'})])))
  await f.flush()
  assert.doesNotMatch(f.html(),/PRIVATE_OLD/)
  assert.match(f.html(),/two-user/)
  f.handler(req=>{
    if(req.params.scope)return Response.json(packet(req.params.scope,'user',[row('B',{hasSource:true})]))
    if(req.body)return delayed(req)
  })
  await f.click('refresh');await f.click('source')
  f.status(true,'memory')
  assert.ok(signal.aborted)
  release(Response.json({ok:true,source:{origin:'user',text:'OLD_SOURCE',at}}))
  await f.flush()
  assert.doesNotMatch(f.html(),/OLD_SOURCE/)
  await f.click('source');await f.click('close')
  assert.ok(signal.aborted)
  release(Response.json({ok:true,source:{origin:'user',text:'CLOSED_SOURCE',at}}))
  await f.flush()
  assert.doesNotMatch(f.html(),/CLOSED_SOURCE/)
  await f.click('open');await f.click('manage');await f.click('pin')
  const start=f.calls.length
  f.status(false)
  await f.flush()
  assert.ok(signal.aborted)
  release(Response.json(packet('one','user',[row('A',{value:'DENIED_POST'})])))
  await f.flush()
  assert.doesNotMatch(f.html(),/A12345|DENIED_POST|data-lianxi-profiles/)
  assert.equal(f.calls.length,start)
})

test('profiles: deny or mismatched response never echoes raw errors or content',async t=>{
  const f=fixture(t)
  await f.page('vault');await f.click('open')
  f.handler(req=>{
    if(req.params.scope)return Response.json(packet('one','user',[row('M',{value:'WRONG_SCOPE'})]))
  })
  await f.change('scope','two')
  assert.doesNotMatch(f.html(),/WRONG_SCOPE|one-user/)
  f.handler(()=>Response.json({ok:false,reason:'PRIVATE_ERROR'},{status:403}))
  await f.click('refresh')
  assert.doesNotMatch(f.html(),/PRIVATE_ERROR|A12345|WRONG_SCOPE/)
  assert.ok(f.pick('error','forbidden'))
})

test('profiles: refresh on relevant status revisions only, discard open sources, leave drafts intact',async t=>{
  const f=fixture(t)
  let rev=1,skill=1,memory=2
  const emit=async()=>{f.status(true,'tick',{experience:{revision:rev},skillRevision:skill,memory});await f.flush()}
  const reads=()=>f.calls.filter(request=>request.params.scope).length
  f.handler(req=>{
    if(req.body?.action==='source')return Response.json({ok:true,source:{text:'SHOW_ONCE',origin:'user',at}})
    if(req.params.scope)return Response.json(packet(req.params.scope,req.params.kind,
      [row('R',{hasSource:true,project:req.params.kind==='project'?'青屿':null,value:'REV_'+rev})],
      {methods:req.params.kind==='self'?[{category:'verify-first',version:skill,method:'SKILL_'+skill}]:[]}))
  })
  await f.page('vault')
  rev++;await emit()
  assert.equal(f.calls.length,0)
  await f.click('open')
  await f.click('source')
  assert.match(f.html(),/SHOW_ONCE/)
  await emit();skill++;await emit()
  assert.equal(reads(),1)
  rev++;await emit()
  assert.equal(reads(),2)
  assert.doesNotMatch(f.html(),/SHOW_ONCE/)
  assert.match(f.html(),/REV_3/)
  await f.kind('project')
  rev++;await emit()
  assert.match(f.html(),/REV_4/)
  await f.kind('self')
  assert.match(f.html(),/SKILL_2/)
  const initial=reads()
  rev++;await emit()
  assert.equal(reads(),initial)
  skill++;await emit()
  assert.match(f.html(),/SKILL_3/)
  memory++;await emit()
  assert.equal(reads(),initial+2)
  await f.click('add');await f.change('value','LOCAL_DRAFT')
  skill++;memory++;await emit()
  assert.equal(reads(),initial+2)
  assert.equal(f.pick('input','value').props.value,'LOCAL_DRAFT')
  await f.click('close')
  rev++;await emit()
  assert.equal(reads(),initial+2)
})

for (const blank of [true,false]) test('从自我档案直达自定义图片和视频，关闭不提交或丢弃草稿'+(blank?'（未写外貌）':'（已写外貌）'),async t=>{
  const f=fixture(t)
  const portrait=[{field:'身份',value:'合成身份'}]
  if (!blank) portrait.push({field:'形象',value:'手写外貌'})
  const media={revision:1,items:[],activeId:null,avatarId:null,slotMap:{}}
  f.handler(req=>{
    if (req.params.kind==='self') return Response.json(packet(req.params.scope,'self',[],{
      portrait,setup:{blankFields:blank?['形象']:[]},
    }))
  })
  await f.page('vault');await f.click('open');await f.kind('self')
  assert.equal(f.action('importPortrait'),undefined)
  f.status(true,undefined,{studio:false,customPortraits:media})
  assert.equal(f.action('importPortrait'),undefined)
  f.status(true,undefined,{studio:true,customPortraits:media})
  assert.match(text(f.action('importPortrait')),/图片或视频/)
  if (!blank) assert.match(text(f.pick('portrait',true)),/手写外貌.*图片或视频/)
  await f.click('add');await f.change('value','不提交的档案草稿')
  const before=f.calls.length
  await f.click('importPortrait')
  assert.equal(f.find('gallery-tab','custom').props['aria-pressed'],true)
  assert.match(f.find('custom-file',true).props.accept,/image\/png.*video\/mp4/)
  assert.ok(f.find('custom-import',true))
  const gallery=nodes(f.find('status','ready')).find(n=>n.props.className==='lx-gallery')
  gallery.props.onCancel({preventDefault:noop});await f.flush()
  assert.equal(f.find('custom-file',true),undefined)
  assert.equal(f.pick('input','value').props.value,'不提交的档案草稿')
  assert.equal(f.calls.length,before)
  const old=f.action('importPortrait')
  await f.press(old)
  f.status(false);await f.flush()
  old.props.onClick();await f.flush()
  assert.equal(f.find('custom-file',true),undefined)
  assert.equal(f.action('importPortrait'),undefined)
  assert.doesNotMatch(f.html(),/手写外貌|不提交的档案草稿/)
})

const personId='person:'+'a'.repeat(64)
function directory() {
  return {version:'d1',people:[
    {id:'mine',label:'owner',count:1},
    {id:personId,label:'A1B2C3',alias:'禾',count:1},
    {id:'unassigned',label:'pending',count:6},
  ],sources:Array.from({length:8},(_,i)=>({
    id:String(i).padStart(64,'0'),label:'FC00A'+i,channel:i===1?'QQ':'DSH',lastAt:i===7?null:at,
    person:i===0?'mine':i===1?personId:'unassigned',fixed:i===0,count:i===1?2:1,
  }))}
}
function withDirectory(f,dir,reply) {
  f.handler(async req=>{
    const result=await reply?.(req)
    if (result) return result
    if (req.method==='GET' && !req.params.scope) return Response.json({ok:true,scopes,directory:dir})
    if (req.body?.action==='browse') {
      const {scope,kind,earlier}=req.body
      return Response.json(packet(scope,kind,earlier?[{id:'old',origin:'legacy',at}]:[],{earlier,pagination:{page:1,pages:1,total:earlier?1:0}}))
    }
    const {scope,kind}=req.params
    if (kind==='self') return Response.json(packet(scope,kind,[],{methods:[{category:'authored',title:'整理文稿',method:'读一遍再排版'}]}))
    if (kind==='project') return Response.json(packet(scope,kind,[row('work',{project:'档案练习',person:personId,originLabel:'FC00A1'})]))
    if (kind==='user') return Response.json(packet(scope,kind,[row('profile',{person:scope,value:scope==='mine'?'清晨散步':'下午散步'})]))
  })
}

for (const locale of ['zh','en']) test('以我的档案为首页，其他人次要，项目与事件全局，自我显示全局方法 · '+locale,async t=>{
  const f=fixture(t,{locale}),dir=directory()
  withDirectory(f,dir)
  await f.page('vault');await f.click('open')
  assert.deepEqual(f.calls.map(r=>r.params),[{}, {scope:'mine',kind:'user'}])
  assert.equal(f.pick('scope',true),undefined)
  assert.equal(f.action('mine').props['aria-pressed'],true)
  assert.match(text(f.action('mine')),locale==='zh'?/我的档案/:/My profile/)
  assert.equal(text(f.action('sources')),locale==='zh'?'管理来源':'Manage sources')
  assert.match(f.html(),locale==='zh'?/每人一份全局档案。引用需授权。/:/One global profile per person/)
  await f.click('sources')
  assert.match(f.html(),locale==='zh'?/私聊是档案的来源/:/Private chats are profile sources/)
  await f.click('sources')
  assert.match(text(f.pick('person',true)),/禾.*A1B2C3/)
  assert.doesNotMatch(f.html(),/FC00A1|合成甲|下午散步/)
  await f.change('person',personId)
  assert.deepEqual(f.calls.at(-1).params,{scope:personId,kind:'user'})
  assert.match(text(f.pick('selected',true)),/禾.*A1B2C3/)
  assert.doesNotMatch(f.html(),/清晨散步/)
  await f.kind('project')
  assert.deepEqual(f.calls.at(-1).params,{scope:'global',kind:'project'})
  assert.match(text(f.entry('work')),/禾.*A1B2C3/)
  await f.kind('event')
  assert.deepEqual(f.calls.at(-1).body,{action:'browse',scope:'global',kind:'event',page:1,q:'',earlier:false})
  await f.click('earlier')
  assert.ok(f.pick('event','old'))
  await f.kind('self')
  assert.deepEqual(f.calls.at(-1).params,{scope:'local',kind:'self'})
  assert.match(text(f.pick('method',true)),/读一遍再排版/)
  assert.match(f.html(),locale==='zh'?/全局技能/:/Global skills/)
  await f.kind('user')
  assert.equal(f.pick('person',true).props.value,personId)
  await f.click('mine')
  assert.match(text(f.entry('profile')),/清晨散步/)
  await f.change('person','unassigned')
  assert.equal(f.action('add'),undefined)
  assert.match(f.html(),locale==='zh'?/先在「管理来源」/:/Manage sources to assign/)
  await f.click('manage','profile')
  assert.ok(!f.action('cite') || f.action('cite').props.disabled)
})

test('管理来源按需查看，来源分页与搜索不调接口，确认后仅提交一次并重新核对目录',async t=>{
  const f=fixture(t),dir=directory(),id='person:'+'b'.repeat(64)
  withDirectory(f,dir,req=>{
    if (req.body?.action!=='assign') return
    dir.version='d2'
    dir.people.push({id,label:'AB1234',count:1})
    dir.sources[7].person=id
    return Response.json({ok:true,person:id})
  })
  await f.page('vault');await f.click('open');await f.click('sources')
  assert.doesNotMatch(f.html(),/清晨散步|FC00A7/)
  assert.match(f.html(),/FC00A0/)
  assert.ok(!f.pick('assign','FC00A0'))
  await f.click('next-source')
  assert.match(f.html(),/FC00A7/)
  await f.change('source-search','QQ')
  assert.ok(f.pick('assign','FC00A1'))
  assert.doesNotMatch(f.html(),/FC00A7/)
  await f.change('source-search','FC00A7')
  const choose=()=>f.pick('assign','FC00A7').props.onChange({target:{value:'new'}})
  choose();await f.flush()
  assert.match(text(f.find('dialog','confirm')),/FC00A7/)
  await f.confirm('cancel')
  assert.equal(f.calls.length,2)
  choose();await f.flush()
  const commit=f.find('confirm','accept').props.onClick
  commit();commit();await f.flush();await f.flush()
  assert.deepEqual(f.calls.slice(2).map(r=>r.body || r.params),[
    {action:'assign',source:dir.sources[7].id,person:'new',version:'d1',confirmed:true},{},{scope:id,kind:'user'},
  ])
  assert.equal(f.pick('person',true).props.value,id)
  assert.ok(!f.pick('assign','FC00A7'))
  assert.ok(f.calls.every(r=>!r.url.includes('FC00A7') && !r.url.includes(dir.sources[7].id)))
})

test('归属页面失效时旧确认不能重发，目录错误与错人回包都不可显示',async t=>{
  const f=fixture(t),dir=directory()
  withDirectory(f,dir)
  await f.page('vault');await f.click('open');await f.click('sources')
  f.pick('assign','FC00A1').props.onChange({target:{value:'mine'}});await f.flush()
  assert.match(text(f.find('dialog','confirm')),/QQ.*2 个窗口.*禾.*我的档案/)
  const before=f.find('confirm','accept')
  f.status(true,'profiles');await f.flush()
  before.props.onClick();await f.flush()
  assert.equal(f.calls.length,2)
  assert.ok(!f.pick('assign','FC00A1'))
  assert.ok(!f.find('dialog','confirm'))
  await f.click('refresh');await f.click('sources')
  f.status(false);await f.flush()
  assert.doesNotMatch(f.html(),/A1B2C3|FC00A1|清晨散步/)
  f.status(true);await f.flush()
  withDirectory(f,dir,req=>req.params.kind==='user' && Response.json(packet('mine','user',[row('A',{person:personId,value:'OTHER_PRIVATE'})])))
  await f.click('open')
  assert.doesNotMatch(f.html(),/OTHER_PRIVATE/)
  assert.ok(f.pick('error','storage-error'))
  dir.sources[0].label='raw-session-id'
  await f.click('refresh')
  assert.doesNotMatch(f.html(),/raw-session-id/)
  assert.ok(f.pick('error','storage-error'))
})

test('同人可用和旧原窗授权分开显示，冲突不能重授，未解决的多项冲突不覆盖',async t=>{
  const f=fixture(t),dir=directory()
  withDirectory(f,dir,req=>{
    if(req.body?.action==='accept')return Response.json({ok:false,reason:'unresolved'},{status:409})
    if(req.params.kind==='user')return Response.json(packet('mine','user',[
      row('A',{cite:true,originLabel:'FC00A0'}),row('B',{shared:true,cite:true}),
      row('C',{conflict:true}),row('D',{state:'pending',hasSource:true}),
    ]))
  })
  await f.page('vault');await f.click('open')
  assert.match(text(f.entry('A')),/原私聊/)
  assert.match(text(f.entry('B')),/同一人/)
  assert.match(text(f.entry('C')),/冲突/)
  await f.click('manage','C')
  assert.ok(!f.action('cite','C') || f.action('cite','C').props.disabled)
  await f.tab('pending');await f.click('accept','D')
  assert.ok(f.pick('error','unresolved'))
  assert.equal(f.find('dialog','confirm'),undefined)
})

test('删除他人称呼后立即重读目录，原件、旧称呼不残留',async t=>{
  const f=fixture(t),dir=directory()
  withDirectory(f,dir,req=>{
    if (req.body?.action==='remove') {
      delete dir.people[1].alias
      return Response.json(packet(personId,'user',[],{version:'v2'}))
    }
    if (req.params.scope===personId) return Response.json(packet(personId,'user',[row('A',{person:personId,field:'称呼',value:'禾'})]))
  })
  await f.page('vault');await f.click('open');await f.change('person',personId)
  await f.click('manage','A');await f.click('remove','A');await f.confirm()
  assert.equal(f.calls.at(-2).body.action,'remove')
  assert.deepEqual(f.calls.at(-1).params,{})
  assert.doesNotMatch(f.html(),/禾/)
  assert.match(text(f.pick('selected',true)),/A1B2C3/)
})

test('新档案以重读目录为准，解除后只切到待归属，撤回和重复确认不能误开其他人',async t=>{
  const f=fixture(t),dir=directory(),id='person:'+'b'.repeat(64)
  let updates=0
  withDirectory(f,dir,req=>{
    if(req.body?.action!=='assign')return
    updates++
    if (updates===1) {
      assert.equal(req.body.person,'new')
      dir.people.push({id,label:'C22459',count:1})
      dir.sources[1].person=id
    } else if (updates===2) {
      assert.equal(req.body.person,'unassigned')
      dir.sources[1].person='unassigned'
    }
    dir.version='d'+(updates+1)
    return Response.json({ok:true})
  })
  await f.page('vault');await f.click('open')
  for (const person of ['new','unassigned','mine']) {
    await f.click('sources')
    f.pick('assign','FC00A1').props.onChange({target:{value:person}})
    await f.flush();await f.confirm();await f.flush()
    if (person==='mine') {
      assert.ok(f.pick('error','stale'))
      assert.doesNotMatch(f.html(),/清晨散步|下午散步/)
    } else assert.equal(f.pick('person',true).props.value,person==='new'?id:person)
  }
  assert.equal(updates,3)
})

test('空目录也可维护我的档案，旧本机手填项保留仅本机标记，不授予跨窗引用',async t=>{
  const f=fixture(t)
  withDirectory(f,{version:'d1',people:[{id:'mine',label:'mine',count:0}],sources:[]},req=>{
    if(req.params.kind==='user')return Response.json(packet('mine','user',[row('old',{local:true,person:'mine'})]))
  })
  await f.page('vault');await f.click('open')
  assert.ok(f.action('mine') && f.action('add'))
  assert.equal(f.pick('person',true),undefined)
  assert.match(text(f.entry('old')),/仅本机/)
  await f.click('manage','old')
  assert.equal(f.action('cite','old'),undefined)
  await f.click('sources')
  assert.match(f.html(),/还没有可整理的私聊来源/)
  assert.equal(f.pick('input','source-search'),undefined)
  await f.click('sources');await f.click('add')
  assert.ok(f.action('sources').props.disabled)
})

test('暂停中的姓名重新授权后更新下拉名单，原件变更时撤回旧称呼',async t=>{
  const f=fixture(t),dir=directory()
  delete dir.people[1].alias
  const paused=()=>packet(personId,'user',[row('A',{person:personId,field:'称呼',value:'晚星',paused:true})])
  withDirectory(f,dir,req=>{
    if (req.body?.action==='cite') {
      dir.people[1].alias='晚星'
      return Response.json(packet(personId,'user',[row('A',{person:personId,field:'称呼',value:'晚星',shared:true,cite:true})]))
    }
    if (req.params.scope===personId) return Response.json(paused())
  })
  await f.page('vault');await f.click('open');await f.change('person',personId)
  assert.doesNotMatch(text(f.pick('selected',true)),/晚星/)
  await f.click('manage','A');await f.click('cite','A');await f.confirm();await f.flush()
  assert.match(text(f.pick('selected',true)),/晚星.*A1B2C3/)
  delete dir.people[1].alias
  f.status(true,'memory');await f.flush()
  assert.doesNotMatch(text(f.pick('selected',true)),/晚星/)
})

test('本人置顶后刷新目录版本，切换档案和来源分页后以最新版本确认归属',async t=>{
  const f=fixture(t),dir=directory()
  withDirectory(f,dir,req=>{
    if (req.body?.action==='pin') {
      dir.version='d2'
      return Response.json(packet('mine','user',[row('profile',{person:'mine',pinned:true})],{version:'v2'}))
    }
    if(req.body?.action==='assign'){
      dir.version='d3'
      dir.sources[7].person='mine'
      return Response.json({ok:true,person:'mine'})
    }
  })
  await f.page('vault');await f.click('open')
  await f.click('manage','profile');await f.click('pin','profile')
  await f.kind('project');await f.kind('user')
  await f.click('sources');await f.click('next-source')
  f.pick('assign','FC00A7').props.onChange({target:{value:'mine'}})
  await f.flush();await f.confirm();await f.flush()
  const actions=f.calls.filter(r=>r.body?.action==='assign')
  assert.equal(actions.length,1)
  assert.deepEqual(actions[0].body,{action:'assign',source:dir.sources[7].id,person:'mine',version:'d2',confirmed:true})
  assert.equal(f.action('mine').props['aria-pressed'],true)
})
