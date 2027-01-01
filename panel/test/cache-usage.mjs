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

async function fixture(owner = true, handler, setTimer=noop) {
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
  new Function('window','document','EventSource','fetch','setTimeout','clearTimeout',source)(win,doc,Events,fetch,setTimer,noop)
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
  days[0].judge={model:1,budget:1,neutral:1}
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
  assert.match(text(f.find('metric','judge.neutral')),/未给出情绪.*1 .*20%/)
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

async function calendarFixture() {
  let today='2026-12-31',revision=100,fault,checking
  const calls=[]
  const reply=(date=today)=>Response.json({ok:true,diagnostics:{days:Array.from({length:7},(_,i)=>{
    const key=new Date(Date.parse(date+'T00:00Z')-i*86400000).toISOString().slice(0,10)
    return {date:key,judge:{},speak:{},essay:{},delivery:key==='2026-12-31'?{submitting:1}:{failed:1}}
  })}})
  const f=await fixture(true,(url,init)=>{
    if(url.endsWith('/config')) {
      const gate=checking
      checking=null
      const reply=()=>Response.json({ok:true,configRevision:revision,config:{engineEnabled:true,dailyLimit:40},secret:{configured:false}})
      return gate ? gate.promise.then(reply) : reply()
    }
    if(!url.endsWith('/ops/diagnostics'))return
    calls.push(init)
    const result=fault?.promise
    fault=null
    return result || reply()
  })
  async function settle(){
    f.render()
    await new Promise(resolve=>setImmediate(resolve))
    f.render()
  }
  async function click(attr,id) {
    const node=f.find(attr,id)
    assert.ok(node && !node.props.disabled)
    node.props.onClick()
    await settle()
  }
  const frame=(day,owner=true)=>{
    today=day
    f.frame(undefined,owner,0,{configRevision:revision,llm:{day,used:0}})
  }
  frame(today)
  await click('setting-link','diagnostics')
  return {...f,frame,settle,click,reply,calls,delay:()=>fault=Promise.withResolvers(),
    check:()=>checking=Promise.withResolvers(),
    savedElsewhere:()=>{revision++},
    lower:(day,restarted,step=1)=>{
      const next=revision-step
      if(restarted){revision=next;today=day}
      f.frame(undefined,true,0,{configRevision:next,llm:{day,used:2}})
    },
    advance:date=>{today=date},changeZone:date=>{revision++;frame(date)},
    select:date=>{f.find('period',true).props.onChange({target:{value:date}});f.render()}}
}

test('诊断跟随宿主日期，跨年仅刷新一次，旧清空确认不能删除新日记录',async()=>{
  const f=await calendarFixture()
  f.select('2026-12-31')
  await f.click('ops','clear')
  const old=f.find('confirm','accept').props.onClick
  f.frame('2027-01-01')
  f.frame('2027-01-01')
  await f.settle()
  assert.equal(f.find('dialog','confirm'),undefined)
  old()
  await f.settle()
  assert.deepEqual(f.calls.map(c=>c.method),['GET','GET'])
  assert.equal(f.find('period',true).props.value,'2027-01-01')
  assert.ok(f.find('metric','delivery.failed'))
  assert.equal(f.find('metric','delivery.submitting'),undefined)
  await f.click('ops','refresh')
  assert.equal(f.find('period',true).props.value,'2027-01-01')
  f.select('2026-12-31')
  f.frame('2027-01-02')
  await f.settle()
  assert.equal(f.find('period',true).props.value,'2026-12-31')
  assert.ok(f.find('metric','delivery.submitting'))
  f.frame('2027-01-09')
  await f.settle()
  assert.equal(f.find('period',true).props.value,'2026-12-31')
  assert.equal(f.find('metric','delivery.failed'),undefined)
  assert.match(text(f.find('group','diagnostics')),/超过|超出/)
})

test('手动刷新先跨午夜，随后的时区回退会取消清空确认，明确选取的日期保持固定',async()=>{
  const f=await calendarFixture()
  f.select('2026-12-31')
  f.advance('2027-01-01')
  await f.click('ops','refresh')
  assert.equal(f.find('period',true).props.value,'2027-01-01')
  f.select('2026-12-31')
  await f.click('ops','clear')
  const accept=f.find('confirm','accept').props.onClick
  f.changeZone('2026-12-31')
  await f.settle()
  accept()
  await f.settle()
  assert.deepEqual(f.calls.map(c=>c.method),['GET','GET','GET'])
  assert.equal(f.find('dialog','confirm'),undefined)
  assert.equal(f.find('period',true).children[1].props.value,'2026-12-31')
  f.frame('2027-01-01')
  await f.settle()
  assert.equal(f.find('period',true).children[1].props.value,'2027-01-01')
  assert.equal(f.find('period',true).props.value,'2026-12-31')
  assert.ok(f.find('metric','delivery.submitting'))
})

test('跨日响应领先旧状态帧时仅核对一次，真实切换时区仍可回到同一日期',async()=>{
  const f=await calendarFixture()
  f.advance('2027-01-01')
  await f.click('ops','refresh')
  const ahead=f.delay()
  f.frame('2026-12-31')
  ahead.resolve(f.reply('2027-01-01'))
  await f.settle()
  for(let i=0;i<5;i++){f.frame('2026-12-31');await f.settle()}
  assert.equal(f.calls.length,3)
  assert.equal(f.find('period',true).children[1].props.value,'2027-01-01')
  f.changeZone('2026-12-31')
  await f.settle()
  assert.equal(f.calls.length,4)
  assert.equal(f.find('period',true).children[1].props.value,'2026-12-31')
})

test('时区切回前一天时旧日迟到响应无效，离页和撤权后不再请求',async()=>{
  for (const reason of ['back','revoke','unmount']) {
    const f=await calendarFixture()
    const past=f.delay()
    await f.click('ops','refresh')
    f.frame('2026-12-30')
    await f.settle()
    assert.ok(f.calls[1].signal.aborted)
    past.resolve(f.reply('2026-12-31'))
    await f.settle()
    assert.equal(f.find('period',true).children[1].props.value,'2026-12-30')
    const last=f.delay()
    await f.click('ops','refresh')
    if(reason==='back') await f.click('settings-back',true)
    if(reason==='revoke') f.frame('2026-12-30',false)
    if(reason==='unmount') React.unmountAll()
    assert.ok(f.calls.at(-1).signal.aborted)
    last.resolve(new Response(null,{status:403}))
    await new Promise(resolve=>setImmediate(resolve))
    if(reason==='back'){
      f.frame('2027-01-01')
      await f.settle()
      assert.ok(f.find('setting-link','diagnostics'))
    }
    assert.equal(f.calls.length,4)
  }
})

test('清空进行中换日等待写入完成后重读一次，不重发写入或短暂显示旧结果',async()=>{
  const f=await calendarFixture()
  const old=f.delay()
  await f.click('ops','clear')
  await f.click('confirm','accept')
  f.frame('2027-01-01')
  f.frame('2027-01-02')
  await f.settle()
  assert.equal(f.find('metric','delivery.submitting'),undefined)
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST'])
  old.resolve(f.reply('2026-12-31'))
  await f.settle()
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST','GET'])
  assert.equal(f.find('period',true).children[1].props.value,'2027-01-02')
})

test('较低版本的换日帧先核实，只有重启后的单帧更新用量、重读诊断并使旧确认失效',async()=>{
  for(const restarted of [true,false]) {
    const f=await calendarFixture()
    f.select('2026-12-31')
    await f.click('ops','clear')
    const old=f.find('confirm','accept').props.onClick
    const checking=f.check()
    f.lower('2027-01-01',restarted)
    old()
    await f.settle()
    assert.equal(f.find('confirm','accept'),undefined)
    assert.ok(f.find('ops','clear').props.disabled)
    assert.equal(f.find('period',true).props.value,'2026-12-31')
    assert.deepEqual(f.calls.map(c=>c.method),['GET'])
    checking.resolve()
    await f.settle()
    assert.equal(f.find('period',true).props.value,restarted?'2027-01-01':'2026-12-31')
    assert.equal(!!f.find('confirm','accept'),!restarted)
    assert.match(text(f.find('setting-link','budget')),restarted?/已用 2/:/已用 0/)
    old();old();await f.settle()
    assert.deepEqual(f.calls.map(c=>c.method),['GET',restarted?'GET':'POST'])
    assert.equal(f.requests.filter(([url])=>url.endsWith('/config')).length,2)
  }
})

test('重启帧核对中另一次保存改变版本，重读实际日账并隐藏不匹配的已用量',async()=>{
  const f=await calendarFixture()
  await f.click('ops','clear')
  const old=f.find('confirm','accept').props.onClick
  const checking=f.check()
  f.lower('2027-01-01',true,10)
  f.savedElsewhere()
  f.advance('2027-01-02')
  checking.resolve()
  await f.settle()
  old()
  await f.settle()
  assert.deepEqual(f.calls.map(c=>c.method),['GET','GET'])
  assert.equal(f.find('period',true).children[1].props.value,'2027-01-02')
  assert.doesNotMatch(text(f.find('setting-link','budget')),/已用/)
  assert.equal(f.find('confirm','accept'),undefined)
  f.frame('2027-01-02')
  await f.settle()
  assert.match(text(f.find('setting-link','budget')),/已用 0/)
  assert.equal(f.calls.length,2)
})

test('重启核对失败时不沿用旧确认，不额外轮询，手动刷新仍能取回新日账',async()=>{
  const f=await calendarFixture()
  await f.click('ops','clear')
  const old=f.find('confirm','accept').props.onClick
  const checking=f.check()
  f.lower('2027-01-01',true)
  checking.reject(Error('offline'))
  await f.settle()
  old()
  await f.settle()
  assert.deepEqual(f.calls.map(c=>c.method),['GET'])
  assert.equal(f.find('ops','clear'),undefined)
  assert.doesNotMatch(text(f.find('setting-link','budget')),/已用/)
  await f.click('ops','refresh')
  assert.equal(f.find('period',true).children[1].props.value,'2027-01-01')
  assert.deepEqual(f.calls.map(c=>c.method),['GET','GET'])
})

test('跨日清空失败仍提示结果未确认，自动重读不抹去失败，不再写第二次',async()=>{
  const f=await calendarFixture()
  const gate=f.delay()
  await f.click('ops','clear')
  await f.click('confirm','accept')
  f.changeZone('2027-01-01')
  gate.resolve(Response.json({ok:false,reason:'diagnostics-unavailable'},{status:500}))
  await f.settle()
  assert.match(text(f.find('group','diagnostics')),/无法确认清理结果/)
  assert.ok(f.find('metric','delivery.failed'))
  assert.equal(f.find('period',true).children[1].props.value,'2027-01-01')
  assert.deepEqual(f.calls.map(c=>c.method),['GET','POST','GET'])
  await f.click('ops','refresh')
  assert.doesNotMatch(text(f.find('group','diagnostics')),/无法确认清理结果/)
})

test('版本核实期间离开、撤权或收到更新帧，旧版本回包不得改日账或恢复清空许可',async()=>{
  for(const mode of ['back','member','newer']){
    const f=await calendarFixture()
    await f.click('ops','clear')
    const old=f.find('confirm','accept').props.onClick
    const checking=f.check()
    f.lower('2027-01-01',true)
    if(mode==='back')await f.click('settings-back',true)
    if(mode==='member')f.frame('2027-01-01',false)
    if(mode==='newer')f.changeZone('2027-01-02')
    checking.resolve()
    await f.settle()
    old()
    await f.settle()
    assert.equal(f.find('confirm','accept'),undefined)
    assert.deepEqual(f.calls.map(c=>c.method),mode==='newer'?['GET','GET']:['GET'])
    if(mode==='newer')assert.equal(f.find('period',true).children[1].props.value,'2027-01-02')
    else assert.equal(f.find('group','diagnostics'),undefined)
  }
})

test('预算从真实日账显示使用量与上限，主动零份额不冒充不限，缺失或撤权不残留',async()=>{
  const {createLLM}=await import('../engine/src/core/llm.js')
  const llm=createLLM({dailyLimit:30,limits:{sleep:0},bucketShares:{speak:0,muse:.1}})
  await llm.call('synthetic',{purpose:'reframe'})
  await llm.call('synthetic',{purpose:'judge'})
  await llm.call('synthetic',{purpose:'muse'})
  const f=await fixture()
  f.frame(sample,true,0,{llm:llm.usage()})
  const line=name=>text(f.find('day-limit',name))
  assert.match(line('speak'),/0 \/ 0/)
  assert.match(line('muse'),/1 \/ 3/)
  assert.match(line('sleep'),/1 \/ 不限/)
  assert.match(line('feel'),/1/)
  f.locale('en')
  assert.match(line('sleep'),/1 \/ Unlimited/)
  const damaged=llm.usage()
  damaged.gates.sleep.used=null
  damaged.buckets.speak.used=undefined
  damaged.buckets.muse.limit=null
  f.frame(sample,true,0,{llm:damaged})
  assert.match(line('speak'),/unknown/i)
  assert.match(line('sleep'),/unknown/i)
  assert.doesNotMatch(line('muse'),/unlimited/i)
  f.frame(sample,true,1)
  assert.equal(f.find('day-limit','speak'),undefined)
  f.frame(sample,false,0,{llm:llm.usage()})
  assert.equal(f.find('day-limit','sleep'),undefined)
})

async function auxiliary(options={}) {
  let rev=1
  const config={engineEnabled:true,modelEnabled:true,modelJudgeEnabled:true,feelEnabled:true,sleepEnabled:true,
    dailyLimit:50,writeGate:'warn',chatModel:'primary',auxHostProvider:'',auxModel:'',auxMaxTokens:800,
    auxJudgeEnabled:false,auxSleepEnabled:false,auxJudgeLimit:30,auxSleepLimit:10}
  Object.assign(config,options.initial)
  const patches=[]
  const f=await fixture(true,(url,init)=>{
    if(url.endsWith('/config')) {
      if (init.method==='POST') {
        const {patch,configRevision}=JSON.parse(init.body)
        patches.push({patch,configRevision})
        if (configRevision!==rev) return Response.json({ok:false,reason:'stale',configRevision:rev})
        Object.assign(config,patch)
        rev++
      }
      return Response.json({ok:true,config,configRevision:rev,secret:{configured:false}})
    }
    if(url.endsWith('/models?providers=1') && options.unavailable) return Response.json({ok:true,providers:[]})
    if(url.endsWith('/models?providers=1')) return Response.json({ok:true,providers:[
      {provider:'local-a',displayName:'A'},{provider:'local-b',displayName:'B'}]})
    if(url.endsWith('/model-models')) return options.list ?? Response.json({ok:true,configRevision:rev,models:['listed','other']})
  })
  async function settle() {
    f.render()
    await new Promise(resolve=>setImmediate(resolve))
    f.render()
  }
  const button=(key)=>f.find('aux',key)
  const sw=key=>nodes(f.find('aux-purpose',key)).find(n=>n.props.role==='switch')
  const click=async n=>{assert.ok(n);assert.ok(!n.props.disabled);n.props.onClick();await settle()}
  const input=async(key,value)=>{button(key).props.onChange({target:{value}});await settle()}
  return {f,config,patches,button,sw,click,input,settle,update:()=>f.frame(sample,true,1,{configRevision:++rev})}
}

test('辅助模型按需读取渠道，授权明示范围，换模型不沿用同意，保存只提交分工字段',async()=>{
  const {f,config,patches,button,sw,click,input}=await auxiliary()
  assert.equal(f.requests.some(([url])=>url.endsWith('?providers=1')),false)
  await click(f.find('setting-link','aux'))
  assert.ok(sw('judge').props.disabled)
  assert.ok(sw('sleep').props.disabled)
  await input('channel','local-a')
  await click(button('fetch'))
  await input('pick','listed')
  await click(sw('judge'))
  assert.equal(sw('sleep').props['aria-checked'],false)
  await click(button('save'))
  assert.equal(patches.length,0)
  assert.match(text(f.find('dialog','confirm')),/local-a.*listed.*引文/s)
  await click(f.find('confirm','cancel'))
  await click(sw('sleep'))
  await click(button('save'))
  assert.match(text(f.find('dialog','confirm')),/历史原话/)
  await click(f.find('confirm','accept'))
  assert.equal(patches.length,1)
  assert.equal(patches[0].configRevision,1)
  assert.deepEqual(patches[0].patch,{auxHostProvider:'local-a',auxModel:'listed',auxJudgeEnabled:true,auxSleepEnabled:true})
  assert.ok(Object.keys(patches[0].patch).every(k=>k.startsWith('aux')))
  assert.equal(config.chatModel,'primary')
  assert.equal(config.auxSleepEnabled,true)
  await input('model','other')
  assert.equal(sw('judge').props['aria-checked'],false)
  assert.equal(sw('sleep').props['aria-checked'],false)
  await input('channel','local-b')
  assert.equal(button('model').props.value,'')
  assert.equal(button('pick'),undefined)
  await click(button('save'))
  assert.equal(config.auxSleepEnabled,false)
  assert.equal(config.auxJudgeEnabled,false)
  assert.equal(f.requests.some(([url])=>/model-test|model-connect/.test(url)),false)
})

test('辅助模型限额越界、旧配置或撤权挡住保存，当前服务缓存缺报显示未知',async()=>{
  const {f,button,sw,click,input,settle,patches,update}=await auxiliary()
  await click(f.find('setting-link','aux'))
  await input('channel','local-a')
  await input('model','manual')
  await click(sw('judge'))
  const number=()=>nodes(f.find('aux-purpose','judge')).find(n=>n.type==='input')
  number().props.onChange({target:{value:'0'}})
  f.render()
  assert.equal(button('save').props.disabled,true)
  number().props.onChange({target:{value:'40'}})
  await settle()
  await click(button('save'))
  update()
  await settle()
  assert.equal(f.find('dialog','confirm'),undefined)
  assert.equal(button('save').props.disabled,true)
  assert.equal(patches.length,0)
  await click(button('reset'))
  assert.equal(button('model').props.value,'')
  f.frame(sample,true,3,{configRevision:2,auxUsage:{judge:{enabled:true,used:2,limit:30},sleep:{enabled:false,used:0,limit:10},routes:[
    {purpose:'judge',model:'manual',provider:'local-a',auxiliary:true,calls:2,timeout:1,truncated:0,unreported:2,cached:0,input:0},
    {purpose:'muse',model:'primary',auxiliary:false,calls:3,timeout:0,truncated:0,unreported:1,cached:2,input:5}]}})
  await click(f.find('setting-link','budget'))
  assert.match(text(f.find('route','judge')),/未报告/)
  assert.match(text(f.find('route','muse')),/40%/)
  f.locale('en')
  assert.match(text(f.find('route','judge')),/Not reported/)
  await click(f.find('edit-aux',true))
  assert.equal(f.find('group','aux').props.hidden,false)
  f.frame(sample,false,0,{configRevision:2})
  assert.equal(f.find('group','aux'),undefined)
  assert.equal(f.find('route-usage',true),undefined)
})

test('撤权、改目标、目录更新、取消或离开后，旧辅助确认不再写入',async()=>{
  for (const reason of ['catalog','role','change','cancel','leave']) {
    const {f,patches,button,sw,click,input,settle}=await auxiliary()
    f.frame(sample,true,1,{modelCatalogRevision:1})
    await click(f.find('setting-link','aux'))
    await input('channel','local-a')
    await input('model','approved-one')
    await click(sw('judge'))
    await click(button('save'))
    const accept=f.find('confirm','accept').props.onClick
    if (reason==='catalog') f.frame(sample,true,1,{modelCatalogRevision:2})
    if (reason==='role') {f.frame(sample,false);f.frame(sample,true)}
    if (reason==='change') await input('model','different')
    if (reason==='cancel') await click(f.find('confirm','cancel'))
    if (reason==='leave') await click(f.find('settings-back',true))
    await settle()
    assert.equal(f.find('dialog','confirm'),undefined,reason)
    await accept()
    await settle()
    assert.equal(patches.length,0,reason)
    React.unmountAll()
  }
})

test('渠道离线也可单独撤销睡眠授权，不重新提交其他授权',async()=>{
  const {f,patches,button,sw,click}=await auxiliary({unavailable:true,initial:{
    auxHostProvider:'gone',auxModel:'old',auxJudgeEnabled:true,auxSleepEnabled:true}})
  await click(f.find('setting-link','aux'))
  await click(sw('sleep'))
  await click(button('save'))
  assert.deepEqual(patches,[{configRevision:1,patch:{auxSleepEnabled:false}}])
})

test('另一窗口切换渠道后不显示旧服务的型号，迟到响应也无效',async()=>{
  for (const late of [false,true]) {
    const list=Promise.withResolvers()
    const {f,button,config,click,update,settle}=await auxiliary({list:list.promise,
      initial:{auxHostProvider:'local-a',auxModel:'first'}})
    await click(f.find('setting-link','aux'))
    const pending=button('fetch').props.onClick()
    const reply=()=>list.resolve(Response.json({ok:true,configRevision:1,models:['old-private-name']}))
    if (!late) {reply();await pending;await settle();assert.match(text(button('pick')),/old-private-name/)}
    Object.assign(config,{auxHostProvider:'local-b',auxModel:'second'})
    update()
    await settle()
    if (late) {reply();await pending;await settle()}
    assert.equal(button('channel').props.value,'local-b')
    assert.equal(button('pick'),undefined)
    React.unmountAll()
  }
})

test('诊断和辅助渠道读取超时可以手动重试',async()=>{
  for (const pane of ['diagnostics','aux']) {
    const path=pane==='aux'?'/models?providers=1':'/ops/diagnostics'
    let expire
    const f=await fixture(true,(url,init)=>{
      if (url.endsWith('/config')) return Response.json({ok:true,configRevision:1,secret:{configured:false},config:{
        engineEnabled:true,auxHostProvider:'',auxModel:'',auxMaxTokens:800,auxJudgeLimit:30,auxSleepLimit:10,
        auxJudgeEnabled:false,auxSleepEnabled:false}})
      if (url.endsWith(path)) return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(Error('timeout'))))
    },(fn,ms)=>{if(ms===15000)expire=fn})
    f.find('setting-link',pane).props.onClick()
    f.render()
    expire()
    await new Promise(resolve=>setImmediate(resolve))
    f.render()
    const btn=pane==='aux'?f.find('aux','reload'):f.find('ops','refresh')
    assert.equal(btn.props.disabled,false)
    btn.props.onClick()
    f.render()
    assert.equal(f.requests.filter(([url])=>url.endsWith(path)).length,2)
    React.unmountAll()
  }
})

async function presetFixture(overrides={},owner=true) {
  let revision=17
  const config={engineEnabled:true,modelEnabled:true,dailyLimit:30,llmLimits:{sleep:10},willpowerLimit:8,
    bucketShares:{muse:.4,speak:.2,sleep:.2,feel:.2},auxSleepEnabled:false,auxJudgeEnabled:false,
    modelJudgeEnabled:true,speakEnabled:true,autoEssayEnabled:false,skillAutoAdoptEnabled:false,
    chatModel:'unchanged',...overrides}
  const writes=[]
  const f=await fixture(owner,(url,init)=>{
    if (!url.endsWith('/config')) return
    if (init.method==='POST') {
      const body=JSON.parse(init.body)
      writes.push(body)
      if (body.configRevision!==revision) return Response.json({ok:false,reason:'stale',configRevision:revision},{status:409})
      const {bucketShares,llmLimits,...rest}=body.patch
      Object.assign(config,rest)
      if (bucketShares) Object.assign(config.bucketShares,bucketShares)
      if (llmLimits) Object.assign(config.llmLimits,llmLimits)
      revision++
    }
    return Response.json({ok:true,config,configRevision:revision,...(owner && {secret:{configured:false}})})
  })
  const button=id=>f.find('preset',id)
  const values=id=>f.find('preset-limit',id).children.slice(1).map(text)
  async function settle(){
    f.render()
    await new Promise(resolve=>setImmediate(resolve))
    f.render()
  }
  async function click(node){
    assert.ok(node)
    assert.ok(!node.props.disabled)
    node.props.onClick()
    await settle()
  }
  function update(change={},notify=true){
    Object.assign(config,change)
    revision++
    if (notify) f.frame(undefined,owner,0,{configRevision:revision,config:{}})
  }
  function revoke() {
    owner=false
    f.frame(undefined,false,0,{configRevision:revision})
  }
  return {f,config,writes,button,values,settle,click,update,revoke}
}

test('预设只对所有者开放，切换和取消不写配置，重放过期确认无效',async()=>{
  const guest=await presetFixture({},false)
  assert.equal(guest.f.find('setting-link','presets'),undefined)
  const {f,writes,button,click,settle}=await presetFixture()
  const calls=f.requests.length
  await click(f.find('setting-link','presets'))
  assert.match(text(f.find('group','presets')),/单价/)
  await click(button('quiet'))
  await click(button('apply'))
  const old=f.find('confirm','accept').props.onClick
  await click(f.find('confirm','cancel'))
  old()
  await settle()
  await click(button('economy'))
  f.locale('en')
  assert.match(text(f.find('group','presets')),/DSH/)
  await click(button('apply'))
  const late=f.find('confirm','accept').props.onClick
  await click(f.find('settings-back',true))
  late()
  await settle()
  assert.equal(f.requests.length,calls)
  assert.equal(writes.length,0)
})

test('节省预设只下调限额，睡眠 0 为不限，辅助上限取交集，撤销也要再次确认',async()=>{
  const {f,writes,config,button,click,values,settle}=await presetFixture({
    llmLimits:{sleep:0},auxJudgeEnabled:true,auxJudgeLimit:18,auxSleepEnabled:true,auxSleepLimit:7})
  const initial=structuredClone(config)
  await click(f.find('setting-link','presets'))
  assert.deepEqual(values('daily'),['30','12'])
  assert.deepEqual(values('speak'),['6','2'])
  assert.deepEqual(values('muse'),['12','4'])
  assert.deepEqual(values('judge'),['18','12'])
  assert.deepEqual(values('sleep'),['不限','3'])
  assert.deepEqual(values('auxSleep'),['7','3'])
  assert.deepEqual(values('total'),['37','15'])
  await click(button('apply'))
  assert.equal(writes.length,0)
  const accept=f.find('confirm','accept').props.onClick
  accept();accept()
  await settle()
  assert.deepEqual(writes,[{patch:{dailyLimit:12,llmLimits:{sleep:3}},configRevision:17}])
  await click(f.find('setting-link','budget'))
  await click(f.find('setting-link','presets'))
  await click(button('undo'))
  assert.match(text(f.find('dialog','confirm')),/不限/)
  await click(f.find('confirm','cancel'))
  assert.equal(writes.length,1)
  await click(button('undo'))
  await click(f.find('confirm','accept'))
  assert.deepEqual(writes[1],{patch:{dailyLimit:30,llmLimits:{sleep:0}},configRevision:18})
  assert.deepEqual(config,initial)
  assert.equal(button('undo'),undefined)
})

test('少打扰只改主动份额，零份额、超小正份额和小数取整与引擎一致',async()=>{
  const {createLLM}=await import('../engine/src/core/llm.js')
  for(const [dailyLimit,speak,muse] of [[90,.7,.1],[7,.01,.45],[8,0,0],[1,.4,.1]]) {
    const bucketShares={muse,speak,feel:0,sleep:0}
    const original={...bucketShares}
    const {f,button,values,click,writes,config}=await presetFixture({dailyLimit,bucketShares,llmLimits:{sleep:0}})
    const limits=createLLM({dailyLimit,bucketShares}).usage().buckets
    await click(f.find('setting-link','presets'))
    await click(button('quiet'))
    assert.deepEqual(values('muse'),Array(2).fill(String(limits.muse.limit)))
    assert.deepEqual(values('speak'),[String(limits.speak.limit),'0'])
    assert.deepEqual(values('total'),['不限','不限'])
    if (!speak) {assert.ok(button('apply').props.disabled);continue}
    await click(button('apply'))
    assert.match(text(f.find('dialog','confirm')),/提醒/)
    await click(f.find('confirm','accept'))
    assert.deepEqual(writes,[{patch:{bucketShares:{speak:0}},configRevision:17}])
    assert.deepEqual(config.bucketShares,{...original,speak:0})
    await click(button('undo'));await click(f.find('confirm','accept'))
    assert.deepEqual(config.bucketShares,original)
  }
})

test('已有限额更低时不提额，不把无效配置伪装成可撤销的预设',async()=>{
  for(const current of [{dailyLimit:4,llmLimits:{sleep:1}},{dailyLimit:0},{auxSleepEnabled:true,auxSleepLimit:null}]) {
    const {f,button,click,writes}=await presetFixture(current)
    await click(f.find('setting-link','presets'))
    assert.equal(button('apply').props.disabled,true)
    assert.equal(writes.length,0)
  }
})

test('多窗更新、拒绝旧版本、撤权与撤销之前的配置变化均不覆盖新值',async()=>{
  for(const mode of ['push','stale','revoke','undo']){
    const {f,config,button,click,settle,update,writes,revoke}=await presetFixture()
    await click(f.find('setting-link','presets'));await click(button('apply'))
    if (mode==='undo'){await click(f.find('confirm','accept'));await click(button('undo'))}
    const delayed=f.find('confirm','accept').props.onClick
    if(mode==='revoke') revoke()
    else update({dailyLimit:77},mode!=='stale')
    await settle()
    delayed()
    await settle()
    assert.equal(f.find('dialog','confirm'),undefined)
    assert.equal(writes.length,mode==='undo'||mode==='stale'?1:0)
    if(mode==='revoke')assert.equal(f.find('setting-link','presets'),undefined)
    else {
      assert.equal(config.dailyLimit,77)
      assert.equal(button('undo'),undefined)
      assert.match(text(f.find('group','presets')),/重新核对|已变化/)
    }
  }
})
