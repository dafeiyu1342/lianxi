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
const types=['user','project','self']
const scopes=[{id:'one',label:'A12345',alias:'合成甲',lastAt:at},{id:'two',label:'B23456',lastAt:at},
  {id:'local',label:'local',lastAt:null}]

function fixture(t,{owner=true,locale='zh',preview=false}={}) {
  React.resetInstances()
  const calls=[],errors=[]
  let factory,Status,tree,dict,push,handler
  const win={__ModuleLoader__:{load:bundle=>{factory=bundle.factory}},__LIANXI_PREVIEW__:preview,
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
    const input=['scope','project'].includes(key) ? pick(key,true) : pick('input',key)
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
