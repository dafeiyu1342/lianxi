// 合成配置和状态帧，只检查预算区，不加载宿主或模型。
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

async function fixture(owner = true) {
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
  function frame(cacheUsage, allowed = owner) {
    const status = {config,configRevision:1,studio:allowed,cacheUsage}
    push({data:JSON.stringify({type:'status',status})})
    render()
  }
  render()
  await new Promise(resolve=>setImmediate(resolve))
  render()
  return { frame, find, requests, render, locale:code=>{language=code;render()},
    daily:()=>nodes(find('group','budget')).find(n=>n.type==='input'&&n.props.max===999) }
}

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
