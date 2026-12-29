// 合成配置和状态帧，只检查设置导航与预算区，不加载宿主或模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as React from './mini-react.mjs'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const noop = () => {}
const nodes = n => n && typeof n === 'object' ? [n, ...n.children.flatMap(nodes)] : []
const text = n => n && typeof n === 'object' ? n.children.map(text).join(' ') : String(n)
const counts = (reported, unreported, input, cached) => ({ reported, unreported, input, cached })
const sample = { dialogue: counts(4, 2, 800, 300), background: counts(1, 0, 70, 0) }

async function fixture(owner = true, handler) {
  React.resetInstances()
  let factory, Settings, strings, push, tree, language = 'zh'
  const requests = []
  const win = { __ModuleLoader__: { load: b => { factory = b.factory } } }
  const doc = { head:{ appendChild:noop }, createElement:()=>({dataset:{}}), querySelector:()=>null,
    addEventListener:noop, removeEventListener:noop }
  class Events {
    addEventListener(name, fn) { if (name === 'message') push = fn }
    close() {}
  }
  const config = { engineEnabled: true, dailyLimit: 40, writeGate: 'warn' }
  const fetch = async (url, init) => {
    requests.push([url, init.method])
    if (handler) {
      const reply=handler(url,init)
      if (reply) return reply
    }
    if (url === '/api/lianxi/config') return Response.json({ok:true,config,configRevision:1,secret:owner ? {configured:false} : null})
    return Response.json({ok:false,reason:'unavailable'})
  }
  new Function('window','document','EventSource','fetch','setTimeout','clearTimeout',source)(win,doc,Events,fetch,noop,noop)
  const t = (key, args = {}) => strings[language][key].replace(/\{(\w+)\}/g, (_, name) => String(args[name]))
  factory(()=>React).apply({effect:fn=>fn(),locale:{register:(_,data)=>{strings=data},bind:()=>t},
    sidebarRightTabs:{register:noop},slots:{inject:(_,fn)=>fn(),register:(options, fn)=>{
      if (options.key?.endsWith('#settings')) Settings=fn
    }}})
  const render = () => { tree = React.renderToTree(Settings,{t}) }
  const find = (attr, value, parent = tree) => nodes(parent).find(n=>n.props['data-lianxi-'+attr]===value)
  function frame(cacheUsage, allowed = owner, used, extra={}) {
    owner = allowed
    const status = {config,configRevision:1,studio:allowed,cacheUsage,llm:{used},...extra}
    push({data:JSON.stringify({type:'status',status})})
    render()
  }
  render()
  await new Promise(resolve=>setImmediate(resolve))
  render()
  return { frame, find, requests, render, locale:code=>{language=code;render()},
    daily:()=>nodes(find('group','budget')).find(n=>n.type==='input'&&n.props.max===999) }
}

test('模型和预算在目录首位，互切、返回和折叠都保留预算草稿', async () => {
  const f = await fixture()
  const click = (attr, id) => { f.find(attr,id).props.onClick(); f.render() }
  const entries = nodes(f.find('settings','ready')).map(n=>n.props['data-lianxi-setting-link']).filter(Boolean)
  assert.deepEqual(entries.slice(0,2), ['model','budget'])
  assert.equal(new Set(entries).size, entries.length)
  assert.match(text(f.find('setting-link','budget')), /每日上限 40/)
  f.frame(sample,true,0)
  assert.match(text(f.find('setting-link','budget')), /今日已用 0 .*40/)
  click('subtab','core')
  assert.equal(f.find('subtab','core').props['aria-expanded'], false)
  click('setting-link','budget')
  assert.equal(f.find('group','budget').props.hidden, false)
  f.daily().props.onChange({target:{value:'73'}})
  f.render()
  click('settings-jump','model')
  assert.ok(f.find('editor','model'))
  assert.equal(f.find('group','budget').props.hidden, true)
  click('settings-jump','budget')
  click('settings-back',true)
  assert.equal(f.find('settings','ready').props['data-editing'], false)
  click('setting-link','budget')
  assert.equal(f.daily().props.value,'73')
  assert.ok(f.requests.every(([,method])=>method!=='POST'))
})

test('中英文搜索按实际入口定位，输入法选字不误跳，撤权时关闭主人详情', async () => {
  const f = await fixture()
  const search = () => f.find('settings-search',true).props
  const type = value => { search().onChange({target:{value}}); f.render() }
  f.frame(sample,true,8)
  for (const [term,id] of [['缓存','budget'],['超时','model'],['份额','budget'],['写入','governance'],['渠道','model'],['budget','budget']]) {
    if (term==='budget') f.locale('en')
    type(term)
    const result = f.find('settings-result',id)
    assert.ok(result,term)
    if (id==='budget'||id==='model') assert.match(text(result),/常用|Quick access/)
    search().onKeyDown({key:'Enter',nativeEvent:{isComposing:true}})
    f.render()
    assert.equal(search().value,term)
    search().onKeyDown({key:'Enter'})
    f.render()
    assert.ok(f.find('editor',id),term)
    assert.equal(search().value,'')
    if (term!=='budget') { f.find('settings-back',true).props.onClick(); f.render() }
  }
  f.frame(undefined,false)
  await new Promise(resolve=>setImmediate(resolve))
  f.render()
  assert.equal(f.find('settings','ready').props['data-editing'],false)
  for (const id of ['model','budget']) {
    type(id)
    for (const attr of ['setting-link','settings-result','group']) assert.equal(f.find(attr,id),undefined)
  }
  assert.ok(f.find('setting-link','features'))
})

test('预算区按实际输入分开显示私聊和后台，两种语言下刷新不丢草稿', async () => {
  const f = await fixture()
  assert.equal(f.find('cache-usage',true),undefined)
  f.daily().props.onChange({target:{value:'72'}})
  f.render()
  const requests = f.requests.length
  f.frame(sample)
  const budget = f.find('group','budget')
  const stats = f.find('cache-usage',true,budget)
  assert.ok(stats)
  const dialogue = text(f.find('cache-source','dialogue',stats))
  assert.match(dialogue,/37\.5%/)
  assert.match(dialogue,/300.*800/)
  assert.match(dialogue,/已报告 4.*未报告 2/)
  assert.match(text(f.find('cache-source','background',stats)),/0%/)
  assert.ok(!nodes(stats).some(n=>['input','button','a','select'].includes(n.type)))
  f.locale('en')
  assert.match(text(f.find('cache-usage',true)),/since.*start/i)
  assert.match(text(f.find('cache-source','dialogue')),/4 reported.*2 unreported/i)
  f.frame({ ...sample, dialogue: counts(6, 3, 900, 450) })
  assert.match(text(f.find('cache-source','dialogue')), /50%/)
  assert.equal(f.daily().props.value,'72')
  f.frame(undefined)
  assert.equal(f.find('cache-usage',true),undefined)
  assert.equal(f.daily().props.value,'72')
  assert.equal(f.requests.length,requests)
})

test('未上报与空输入没有百分比，显式零、微小命中和满命中不同',async()=>{
  const f=await fixture()
  for(const [row,rate] of [
    [counts(0,0,0,0),'未知'],[counts(0,8,0,0),'未知'],[counts(3,0,0,0),'未知'],
    [counts(2,3,300,0),'0%'],[counts(1,0,80000,1),'<0.1%'],
    [counts(1,0,90000,89999),'>99.9%'],[counts(1,2,77,77),'100%'],
  ]) {
    f.frame({...sample,dialogue:row})
    const line=f.find('cache-source','dialogue')
    assert.equal(text(f.find('cache-rate',true,line)),rate)
    if (rate==='未知') assert.doesNotMatch(text(line),/%/)
    if (!row.reported) assert.doesNotMatch(text(line),/命中 0|输入为 0/)
    if (row.reported>0 && !row.input) assert.match(text(line),/已报告输入为 0/)
  }
})

test('旧版、非主人、撤权与无效数据不显示缓存读数',async()=>{
  const guest=await fixture(false)
  guest.frame(sample)
  assert.equal(guest.find('cache-usage',true),undefined)
  const f=await fixture()
  for(const bad of [null,{},counts(1,0,2,3),counts(1,-1,1,0),counts(2,0,1,0.2)]) {
    f.frame({...sample,background:bad})
    assert.equal(f.find('cache-usage',true),undefined)
  }
  f.frame(sample)
  assert.ok(f.find('cache-usage',true))
  f.frame(undefined,false)
  assert.equal(f.find('cache-usage',true),undefined)
})

test('诊断仅主人按需拉取，七天和当日不重计，清理需要确认，撤权立即消失',async()=>{
  const days=Array.from({length:7},(_,i)=>({date:'2026-12-'+(28-i),judge:{},speak:{},delivery:{},essay:{}}))
  days[0].judge={model:2,budget:1}
  days[1].judge={budget:2}
  days[1].speak={work:1,drafted:2}
  days[1].delivery={sent:1}
  const path='/api/lianxi/ops/diagnostics'
  const f=await fixture(true,(url,init)=>{
    if(url!==path) return
    if(init.method==='POST'){
      assert.deepEqual(JSON.parse(init.body),{action:'clear'})
      for(const row of days) Object.assign(row,{judge:{},speak:{},delivery:{},essay:{}})
    }
    return Response.json({ok:true,diagnostics:{days,incomplete:false}})
  })
  const requests=()=>f.requests.filter(([url])=>url===path)
  const click=async(attr,id)=>{
    f.find(attr,id).props.onClick()
    f.render()
    await new Promise(done=>setImmediate(done))
    f.render()
  }
  assert.equal(requests().length,0)
  await click('setting-link','diagnostics')
  assert.equal(requests().length,1)
  assert.match(text(f.find('metric','judge.budget')),/3 .*60%/)
  assert.ok(f.find('metric','speak.work'))
  assert.ok(f.find('metric','delivery.sent'))
  assert.equal(f.find('metric','delivery.delivered'),undefined)
  f.find('period',true).props.onChange({target:{value:days[0].date}})
  f.render()
  assert.match(text(f.find('metric','judge.budget')),/1 .*33.3%/)
  assert.equal(f.find('metric','speak.work'),undefined)
  f.locale('en')
  assert.match(text(f.find('ops-group','judge')),/Budget/)
  await click('ops','clear')
  await click('confirm','cancel')
  assert.equal(requests().length,1)
  await click('ops','clear')
  await click('confirm','accept')
  assert.equal(requests().length,2)
  assert.equal(f.find('metric','judge.model'),undefined)
  f.frame(sample,false)
  assert.equal(f.find('setting-link','diagnostics'),undefined)
  assert.equal(f.find('group','diagnostics'),undefined)
})
