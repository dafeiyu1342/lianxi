// 只用合成清单和内存文件。验证真实设置入口、撤权与下载边界。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as React from './mini-react.mjs'

const src=readFileSync(new URL('../client.js',import.meta.url),'utf8')
test.afterEach(()=>React.unmountAll())
const noop=()=>{}
const nodes=n=>n && typeof n==='object' ? [n,...n.children.flatMap(nodes)] : []
const text=n=>n && typeof n==='object' ? n.children.map(text).join(' ') : String(n)
const records=['profile','note','painting'].map((type,i)=>({
  type,key:String(i+1).repeat(64),label:['本机 · 偏好','晚风与河灯','2026-03-10 的画'][i],size:1024*(i+1),
}))
const list=()=>Response.json({ok:true,items:records,excluded:4})
const file=(format='keepsake')=>{
  const html=format==='keepsake'
  const name=html?'lianxi-keepsake.html':'lianxi-transfer.json'
  return new Response(html?'<p>晚风</p>':'{"version":1}',{headers:{
    'content-type':(html?'text/html':'application/json')+'; charset=utf-8',
    'content-disposition':'attachment; filename="'+name+'"'}})
}
async function fixture({owner=true,read=list,save=file}={}) {
  React.resetInstances()
  let factory,Settings,strings,push,tree,language='zh'
  const calls=[],downloads=[],blobs=new Map()
  const win={__ModuleLoader__:{load:b=>{factory=b.factory}},location:{origin:'https://example.test'}}
  class LinkURL extends URL {
    static createObjectURL(blob){const id='blob:'+downloads.length;blobs.set(id,blob);return id}
    static revokeObjectURL(id){blobs.delete(id)}
  }
  const doc={baseURI:'https://example.test/ui/',head:{appendChild:noop},body:{appendChild:noop},
    querySelector:()=>null,addEventListener:noop,removeEventListener:noop,
    createElement:tag=>tag==='a'?{download:'',remove:noop,click(){downloads.push([this.download,blobs.get(this.href)])}}:{dataset:{}}}
  class Events {
    addEventListener(name,fn){if(name==='message')push=fn}
    close(){}
  }
  const config={engineEnabled:true}
  async function fetch(path,init){
    if(path.endsWith('/config'))return Response.json({ok:true,config,configRevision:1,secret:owner?{configured:false}:null})
    if(path.endsWith('/models'))return Response.json({ok:true,providers:[]})
    const body=JSON.parse(init.body)
    calls.push({path,init,body})
    return body.action==='list'?read():save(body.format)
  }
  new Function('window','document','EventSource','fetch','URL','setTimeout','clearTimeout',src)(win,doc,Events,fetch,LinkURL,noop,noop)
  const t=(key,params={})=>strings[language][key].replace(/\{(\w+)\}/g,(_,k)=>params[k])
  factory(()=>React).apply({effect:fn=>fn(),locale:{register:(_,s)=>{strings=s},bind:()=>t},
    sidebarRightTabs:{register:noop},slots:{inject:(_,fn)=>fn(),register:(slot,fn)=>{
      if(slot.key?.endsWith('#settings'))Settings=fn
    }}})
  const render=()=>{tree=React.renderToTree(Settings,{t})}
  const get=(attribute,id)=>nodes(tree).find(n=>n.props['data-lianxi-'+attribute]===id)
  const action=id=>get('portable',id)
  async function settle(){render();await new Promise(r=>setImmediate(r));render()}
  async function click(node){assert.ok(node);assert.ok(!node.props.disabled);node.props.onClick();await settle()}
  const open=()=>click(get('setting-link','portable'))
  const review=async()=>{await click(get('portable-item',0));await click(action('preview'))}
  function revoke(){
    owner=false
    push({data:JSON.stringify({type:'status',status:{studio:false,config,configRevision:1}})})
    render()
  }
  await settle()
  return {get,action,click,render,settle,open,review,revoke,calls,downloads,blobs,
    english:()=>{language='en';render()},page:()=>text(get('group','portable'))}
}

test('仅主人点开后读取清单，默认没有选择，支持前缀代理和中英切换',async()=>{
  const guest=await fixture({owner:false})
  assert.equal(guest.get('setting-link','portable'),undefined)
  assert.equal(guest.calls.length,0)
  const f=await fixture()
  assert.equal(f.calls.length,0)
  await f.open()
  assert.deepEqual(f.calls.map(c=>c.body),[{action:'list'}])
  assert.equal(f.get('portable-item',0).props['aria-pressed'],false)
  assert.ok(f.action('preview').props.disabled)
  assert.match(f.page(),/4.*排除|排除.*4/)
  assert.match(f.page(),/32 MiB/)
  assert.doesNotMatch(f.page(),/[0-9a-f]{64}/)
  f.english()
  await f.click(f.action('transfer'))
  assert.match(f.page(),/node src\/restore-transfer\.mjs inspect/)
  assert.match(f.page(),/must not exist/i)
  assert.match(f.page(),/even.*empty/i)
  assert.equal(f.calls.length,1)
})

test('只预览勾选项，两种格式取消和过时的确认不触发下载，双击只取一份',async()=>{
  for(const format of ['keepsake','transfer']){
    const f=await fixture()
    await f.open()
    await f.click(f.action(format))
    await f.click(f.get('portable-item',0))
    await f.click(f.get('portable-type','painting'))
    await f.click(f.get('portable-item',0))
    await f.click(f.action('preview'))
    const summary=text(f.get('dialog','confirm'))
    assert.match(summary,/本机 · 偏好/)
    assert.match(summary,/2026-03-10 的画/)
    assert.match(summary,/明文/)
    assert.doesNotMatch(summary,/晚风与河灯/)
    const old=f.get('confirm','accept').props.onClick
    await f.click(f.get('confirm','cancel'))
    old();await f.settle()
    assert.equal(f.calls.length,1)
    await f.click(f.action('preview'))
    const accept=f.get('confirm','accept').props.onClick
    accept();accept();await f.settle()
    assert.deepEqual(f.calls.map(c=>c.body),[{action:'list'},
      {action:'export',format,keys:[records[0].key,records[2].key],confirmed:true}])
    for(const {path,init} of f.calls){
      assert.equal(path,'/ui/api/lianxi/portable')
      assert.equal(init.method,'POST')
      assert.equal(init.mode,'same-origin')
      assert.equal(init.credentials,'same-origin')
      assert.equal(init.cache,'no-store')
      assert.equal(init.redirect,'error')
      assert.equal(init.headers['content-type'],'application/json')
    }
    assert.equal(f.downloads.length,1)
    const [name,blob]=f.downloads[0]
    assert.equal(name,format==='transfer'?'lianxi-transfer.json':'lianxi-keepsake.html')
    assert.equal(await blob.text(),await file(format).text())
    React.unmountAll()
    assert.equal(f.blobs.size,0)
  }
})

test('拒绝损坏或重复的清单，区分空清单和不支持此功能的旧版本',async()=>{
  for (const [read,reason] of [
    [()=>new Response(null,{status:404}),'unavailable'],
    [()=>Response.json({ok:true,items:[],excluded:0}),'empty'],
    [()=>Response.json({ok:true,items:[records[0],records[0]],excluded:0}),'invalid'],
    [()=>Response.json({ok:true,items:[{...records[0],key:'invalid'}],excluded:0}),'invalid'],
  ]){
    const f=await fixture({read})
    await f.open()
    assert.ok(f.get('portable-notice',reason),reason)
    assert.equal(f.get('portable-item',0),undefined)
    assert.equal(f.calls.length,1)
  }
})

test('旧清单、过大文件、错误附件和断流都不下载，不复投且不回显错误原文',async()=>{
  for(const [save,reason] of [
    [()=>Response.json({ok:false,reason:'busy'},{status:409}),'busy'],
    [()=>Response.json({ok:false,reason:'stale'},{status:409}),'stale'],
    [()=>Response.json({ok:false,reason:'too-large'},{status:413}),'too-large'],
    [()=>Response.json({ok:false,reason:'SERVER_PRIVATE_RAW'},{status:500}),'failed'],
    [()=>Response.json({ok:false,reason:'SERVER_PRIVATE_RAW'}),'invalid'],
    [()=>file('transfer'),'invalid'],
    [()=>{const r=file();r.headers.set('content-length',String(32*1024**2+1));return r},'too-large'],
    [()=>{const r=file();r.blob=async()=>{throw Error('SERVER_PRIVATE_RAW')};return r},'failed'],
  ]){
    const f=await fixture({save})
    await f.open();await f.review();await f.click(f.get('confirm','accept'))
    assert.ok(f.get('portable-notice',reason),reason)
    assert.equal(f.calls.length,2)
    assert.equal(f.downloads.length,0)
    assert.doesNotMatch(f.page(),/SERVER_PRIVATE_RAW/)
    if(reason==='stale'){
      assert.doesNotMatch(f.page(),/本机 · 偏好/)
      await f.click(f.action('refresh'))
      assert.ok(f.action('preview').props.disabled)
    }
  }
})

test('超限时迁移只提示精简成一包，清单读取故障可直接清空刷新',async()=>{
  for(const reason of ['too-large','storage','invalid']){
    const f=await fixture({save:()=>Response.json({ok:false,reason},{status:reason==='too-large'?413:503})})
    await f.open()
    await f.click(f.action('transfer'))
    await f.review()
    await f.click(f.get('confirm','accept'))
    if (reason==='too-large') {
      assert.match(f.page(),/一个包/)
      assert.doesNotMatch(f.page(),/分批/)
      f.english()
      assert.match(f.page(),/one file/)
    } else {
      assert.equal(f.get('portable-item',0).props['aria-pressed'],true)
      await f.click(f.action('clearRefresh'))
      assert.equal(f.calls.at(-1).body.action,'list')
      assert.ok(f.action('preview').props.disabled)
    }
    assert.equal(f.downloads.length,0)
  }
})

test('超过 200 条仍可翻页选择，每类最多 200 项，返回后保留选择',async()=>{
  const items=Array.from({length:201},(_,i)=>({...records[0],label:'偏好 '+i,key:i.toString(16).padStart(64,'0')}))
  const f=await fixture({read:()=>Response.json({ok:true,items:[...items,records[1]],excluded:0})})
  await f.open()
  for(let i=0;i<200;i++){
    if (i && i%40===0) await f.click(f.action('next'))
    f.get('portable-item',i%40).props.onClick()
    f.render()
  }
  await f.click(f.action('next'))
  assert.ok(f.get('portable-item',0).props.disabled)
  assert.match(f.page(),/偏好 200/)
  assert.match(f.page(),/分批/)
  await f.click(f.action('transfer'))
  assert.match(f.page(),/一个包/)
  assert.doesNotMatch(f.page(),/分批/)
  await f.click(f.action('keepsake'))
  await f.click(f.action('prev'))
  assert.equal(f.get('portable-item',0).props['aria-pressed'],true)
  await f.click(f.get('portable-type','note'))
  await f.click(f.get('portable-item',0))
  await f.click(f.action('preview'))
  await f.click(f.get('confirm','accept'))
  assert.deepEqual(f.calls[1].body.keys,[...items.slice(0,200),records[1]].map(r=>r.key))
})

test('关闭清单、撤权和卸载取消请求，迟到的二进制或旧 403 都无效',async()=>{
  for(const stop of ['back','revoke','unmount','late-denial']){
    const late=Promise.withResolvers()
    const f=await fixture({save:()=>late.promise})
    await f.open();await f.review();await f.click(f.get('confirm','accept'))
    if(stop==='unmount') React.unmountAll()
    else if(stop==='revoke')f.revoke()
    else await f.click(f.get('settings-back',true))
    assert.ok(f.calls[1].init.signal.aborted)
    late.resolve(stop==='late-denial'?new Response(null,{status:403}):file())
    await new Promise(r=>setImmediate(r))
    assert.equal(f.downloads.length,0)
    if(stop==='late-denial'){
      await f.open()
      assert.ok(f.action('preview').props.disabled)
    }
  }
  const denied=await fixture({read:()=>new Response(null,{status:403})})
  await denied.open()
  assert.equal(denied.get('setting-link','portable'),undefined)
  assert.equal(denied.get('group','portable'),undefined)
})
