// 所有检查仅用内存中的主人状态、合成清单与延迟回包。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import * as React from './mini-react.mjs'

const source=readFileSync(new URL('../client.js',import.meta.url),'utf8')
const nodes=n=>n && typeof n==='object'?[n,...n.children.flatMap(nodes)]:[]
const text=n=>n && typeof n==='object'?n.children.map(text).join(' '):String(n)
const noop=()=>{}
const at=Date.UTC(2026,10,3,10,20)
const stamp=ms=>new Date(ms).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'medium',hourCycle:'h23'})
const healthy=()=>({ok:true,audit:{ok:true,checkedAt:at},snapshot:{lastSavedAt:at,failures:0,problem:null},
  backup:{enabled:true,rpoHours:12,problem:null,retryAt:null,slots:[
    {slot:0,present:true,valid:true,at:at-3600e3},
    {slot:1,present:false,valid:false,at:null},
    {slot:2,present:true,valid:true,at:at-8*3600e3},
  ]}})
test.afterEach(()=>React.unmountAll())

async function fixture(owner=true,staleOwnerReply=false){
  React.resetInstances()
  let factory,Settings,dictionary,tree,emit,language='zh',revision=10
  const requests=[],timers=[],config={engineEnabled:true,backupEnabled:true,backupIntervalHours:12,backupSlots:3}
  const doc={head:{appendChild:noop},querySelector:()=>null,createElement:()=>({dataset:{}}),addEventListener:noop,removeEventListener:noop}
  class Events{addEventListener(k,f){if(k==='message')emit=f}close(){}}
  const fetch=async (path,init)=>{
    if(path.endsWith('/config'))return Response.json({ok:true,config,configRevision:revision,secret:owner||staleOwnerReply?{configured:false}:null})
    if(path.endsWith('/models'))return Response.json({ok:true,providers:[]})
    const gate=Promise.withResolvers()
    requests.push({path,init,...gate})
    return gate.promise
  }
  const win={__ModuleLoader__:{load:b=>{factory=b.factory}}}
  new Function('window','document','EventSource','fetch','setTimeout','clearTimeout',source)(
    win,doc,Events,fetch,(fn,ms)=>{if(ms===15000)timers.push(fn)},noop)
  const t=(key,args={})=>dictionary[language][key].replace(/\{(\w+)\}/g,(_,k)=>String(args[k]))
  factory(()=>React).apply({effect:fn=>fn(),locale:{register:(_,s)=>{dictionary=s},bind:()=>t},
    sidebarRightTabs:{register:noop},slots:{inject:(_,fn)=>fn(),register:(slot,fn)=>{
      if(slot.key?.endsWith('#settings'))Settings=fn
    }}})
  const render=()=>{tree=React.renderToTree(Settings,{t})}
  const find=(key,value)=>nodes(tree).find(n=>n.props['data-lianxi-'+key]===value)
  const settle=async()=>{render();await new Promise(resolve=>setImmediate(resolve));render()}
  const click=async node=>{assert.ok(node);assert.ok(!node.props.disabled);node.props.onClick();await settle()}
  function frame(change,allowed=owner){
    owner=allowed
    if(change){revision++;Object.assign(config,change)}
    emit({data:JSON.stringify({type:'status',status:{studio:owner,config,configRevision:revision}})})
    render()
  }
  const open=()=>click(find('setting-link','backup'))
  const check=()=>find('storage','check')
  async function respond(data=healthy()){
    requests.at(-1).resolve(data instanceof Response?data:Response.json(data))
    await settle()
  }
  await settle()
  return {requests,timers,find,check,click,frame,open,settle,respond,
    report:()=>text(find('storage','result')),english:()=>{language='en';render()}}
}

test('仅所有者点击才调用一次 /ops，状态帧、切页和连续点击不触发额外检查',async()=>{
  const guest=await fixture(false)
  assert.equal(guest.find('setting-link','backup'),undefined)
  assert.equal(guest.check(),undefined)
  assert.equal(guest.requests.length,0)
  const f=await fixture()
  await f.open()
  f.frame();f.frame()
  assert.equal(f.requests.length,0)
  const click=f.check().props.onClick
  click();click()
  await f.settle()
  assert.equal(f.check().props.disabled,true)
  assert.equal(f.requests.length,1)
  assert.equal(f.requests[0].path,'/api/lianxi/ops')
  assert.equal(f.requests[0].init.method,'GET')
  await f.respond()
  f.frame()
  assert.match(f.report(),/本次启动/)
  assert.ok(f.report().includes(stamp(at)))
  assert.ok(f.report().includes(stamp(at-3600e3)))
  assert.match(f.report(),/2 \/ 3/)
  assert.match(f.report(),/不保证|不能保证/)
  f.english()
  assert.match(f.report(),/snapshot/i)
  assert.match(f.report(),/restore|recovery/i)
  await f.click(f.find('settings-back',true))
  assert.equal(f.find('storage','result'),undefined)
  await f.open()
  assert.equal(f.find('storage','result'),undefined)
  assert.equal(f.requests.length,1)
})

test('空槽、初检失败、已关定时与旧版本缺报不混用，坏槽时间不能代表最近有效备份',async()=>{
  const f=await fixture()
  await f.open()
  const empty=healthy()
  empty.snapshot.lastSavedAt=null
  empty.backup.slots.forEach(slot=>Object.assign(slot,{valid:false,present:false,at:null}))
  await f.click(f.check());await f.respond(empty)
  assert.match(f.report(),/还没有|尚未/)
  assert.match(f.report(),/未找到全量备份/)
  f.frame({backupEnabled:false});await f.settle()
  assert.equal(f.find('storage','result'),undefined)
  const broken=healthy()
  broken.backup.enabled=false
  broken.backup.slots[0].valid=false
  await f.click(f.check());await f.respond(broken)
  assert.ok(!f.report().includes(stamp(at-3600e3)))
  assert.ok(f.report().includes(stamp(at-8*3600e3)))
  assert.match(f.report(),/未通过初检/)
  assert.match(f.report(),/定时.*已关闭/)
  const old=healthy()
  old.backup.enabled=false
  delete old.snapshot
  delete old.backup.problem
  delete old.backup.retryAt
  for(const slot of old.backup.slots)delete slot.present
  await f.click(f.check());await f.respond(old)
  assert.match(f.report(),/未提供/)
  assert.match(f.report(),/2 \/ 3/)
  assert.doesNotMatch(f.report(),/失败 0|正常运行/)
})

test('无法读取的槽单列，不能据此断言文件损坏或没有备份',async()=>{
  const f=await fixture()
  await f.open()
  const data=healthy()
  data.backup.slots.forEach(s=>Object.assign(s,{valid:false,unreadable:true,present:false}))
  await f.click(f.check());await f.respond(data)
  assert.match(f.report(),/暂时无法检查 3 份/)
  assert.doesNotMatch(f.report(),/未通过初检|未找到全量备份/)
  f.english()
  assert.match(f.report(),/Unable to check 3/)
  data.backup.slots[0]=healthy().backup.slots[0]
  data.backup.slots[0].unreadable=true
  await f.click(f.check());await f.respond(data)
  assert.equal(f.find('storage','result'),undefined)
})

test('写满、权限、审计、标记、快照清理异常只展示可信分类与时间，禁回显日志和路径',async()=>{
  const f=await fixture()
  await f.open()
  for(const [reason,pattern] of [['space',/空间不足/],['access',/权限/],['audit',/审计/],
    ['write',/写入失败/],['marker',/记录.*时间/],['PRIVATE_RAW',/未提供|无法确认|未知/]]){
    const data=healthy()
    data.snapshot={lastSavedAt:at-1000,failures:2,problem:{at,reason:'cleanup',message:'PRIVATE_RAW'}}
    data.backup.problem={at,reason,path:'PRIVATE_RAW'}
    data.backup.retryAt=at+300000
    await f.click(f.check());await f.respond(data)
    assert.match(f.report(),pattern)
    assert.match(f.report(),/清理/)
    assert.match(f.report(),/失败.*2/)
    assert.ok(f.report().includes(stamp(at+300000)))
    assert.doesNotMatch(f.report(),/PRIVATE_RAW|undefined|NaN|Invalid Date/)
  }
})

test('全量备份清理失败仍显示最近合格时间，不提示重复写入或重试',async()=>{
  const f=await fixture()
  const data=healthy()
  data.backup.problem={at,reason:'cleanup'}
  data.backup.retryAt=null
  await f.open()
  await f.click(f.check())
  await f.respond(data)
  assert.match(f.report(),/已写入，旧文件清理失败/)
  assert.match(f.report(),/最近合格/)
  assert.doesNotMatch(f.report(),/写入失败|最早重试/)
})

test('配置变化、离开、撤权与卸载丢弃迟到结果，重新检查和超时不会自动重试',async()=>{
  for(const kind of ['changed','back','revoked','unmount','timeout','forbidden']){
    const f=await fixture()
    await f.open()
    await f.click(f.check())
    const pending=f.requests[0]
    if(kind==='changed')f.frame({backupIntervalHours:24})
    if(kind==='back')await f.click(f.find('settings-back',true))
    if(kind==='revoked')f.frame(null,false)
    if(kind==='unmount')React.unmountAll()
    if(kind==='timeout')f.timers.at(-1)()
    if(kind==='forbidden')await f.respond(new Response(null,{status:403}))
    else {
      assert.ok(pending.init.signal.aborted,kind)
      pending.resolve(Response.json(healthy()))
      await new Promise(resolve=>setImmediate(resolve))
    }
    if(kind!=='unmount'){
      await f.settle()
      assert.equal(f.find('storage','result'),undefined)
      if(kind==='forbidden'||kind==='revoked')assert.equal(f.find('setting-link','backup'),undefined)
      if(kind==='timeout')assert.equal(f.check().props.disabled,false)
      assert.equal(f.requests.length,1)
    }
  }
})

test('已收到降权状态时，旧身份的配置响应不能重新展示私有设置',async()=>{
  const f=await fixture(true,true)
  f.frame()
  await f.open()
  await f.click(f.check())
  f.frame(null,false)
  await f.settle()
  assert.equal(f.find('group','backup'),undefined)
  assert.equal(f.find('setting-link','diagnostics'),undefined)
  await f.respond()
  assert.equal(f.find('storage','result'),undefined)
  f.frame(null,true)
  await f.settle()
  assert.ok(f.find('setting-link','backup'))
  await f.open()
  assert.equal(f.find('storage','result'),undefined)
  assert.equal(f.requests.length,1)
})

test('检测清单损坏或请求失败时不保留旧结论，显式重查可恢复',async()=>{
  const f=await fixture()
  await f.open()
  const bad=healthy()
  bad.backup.slots[2].slot=0
  for(const response of [bad,Response.json({ok:false,reason:'NOT_FOR_PANEL'},{status:503})]){
    await f.click(f.check());await f.respond(healthy())
    assert.ok(f.find('storage','result'))
    await f.click(f.check());await f.respond(response)
    assert.equal(f.find('storage','result'),undefined)
    const display=text(f.find('group','backup'))
    assert.match(display,/无法确认/)
    assert.doesNotMatch(display,/NOT_FOR_PANEL|初检合格/)
  }
  assert.equal(f.requests.length,4)
})

test('新一轮检测完成后，已取消的拒绝回包不得撤销当前权限或覆盖结果',async()=>{
  const f=await fixture()
  await f.open()
  await f.click(f.check())
  const old=f.requests[0]
  await f.click(f.find('settings-back',true))
  await f.open()
  await f.click(f.check());await f.respond()
  assert.ok(old.init.signal.aborted)
  old.resolve(new Response(null,{status:403}))
  await f.settle()
  assert.match(f.report(),/2 \/ 3/)
  assert.ok(f.check())
  assert.equal(f.requests.length,2)
})
