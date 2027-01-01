// node --test panel/test/studio-ui.mjs
// 真面板组件 + 内存 SQLite + 真创作接口。只模拟宿主鉴权、UI 事件和绘图服务，不发网络请求。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createStudio } from '../engine/src/core/studio.js'
import { renderDrawing } from '../engine/src/artist/render.js'
import { createNotebook } from '../engine/src/memory/notebook.js'
import { createPaintings } from '../engine/src/memory/paintings.js'
import * as React from './mini-react.mjs'

const client = readFileSync(new URL('../client.js', import.meta.url),'utf8')
const samplePng = (await renderDrawing({
  title:'月夜',description:'月光落在湖面。',palette:'indigo',paper:'square',background:'lake',
  layers:[{brush:'moon',x:62,y:28,size:14}],
},11)).toString('base64')
const settle = () => new Promise(resolve => setImmediate(resolve))
const noop = () => {}
const flatten = el => !el || typeof el !== 'object' ? [] : [el, ...el.children.flatMap(flatten)]
const text = el => !el || typeof el !== 'object' ? String(el ?? '') : el.children.map(text).join(' ')

function fixture(test, { locale = 'zh', prefix = '/ui/', allowed = true, preview = false, main = false, configReply, fallback = false } = {}) {
  React.resetInstances()
  const store = new DatabaseSync(':memory:')
  const artistKey = Symbol('fixture')
  const notebook = createNotebook({store,artistKey}), paintings = createPaintings({artistKey})
  const target = { enabled:true, protocol:'openai', model:'fixture-v1', endpoint:'https://art.invalid/secret-path', secret:'dummy' }
  const paints = [], requests = [], errors = [], polls = new Set()
  const studio = createStudio({store,notebook,paintings,artistKey, setup:() => target,
    fallback:fallback ? page=>async({requestId,windowId})=>studio.saveLocal({medium:'local',title:page.title,
      description:page.text},Buffer.from(samplePng,'base64'),artistKey,windowId,requestId) : undefined,
    paint:(prompt,options) => new Promise(resolve => {
      paints.push({prompt,options,resolve})
      options.paintOpts.signal.addEventListener('abort',() => resolve(null))
    }),
  })
  test.after(() => { React.resetInstances(); studio.close(); store.close() })
  let factory, Status, Settings, Main, push, tree, dict, intercept
  const navigated = []
  const win = {
    __ModuleLoader__: { load: bundle => { factory = bundle.factory } },
    location:{origin:'https://host.invalid'}, __LIANXI_PREVIEW__:preview,
    localStorage:{getItem:() => null,setItem:() => errors.push('private data written to localStorage')},
  }
  const doc = {
    baseURI:win.location.origin+prefix, head:{ appendChild:noop }, createElement:() => ({dataset:{}}),
    querySelector:() => null, addEventListener:noop, removeEventListener:noop,
  }
  class Events {
    addEventListener(kind,fn) { if (kind === 'message') push = fn }
    close() {}
  }
  const config = { engineEnabled:true,modelEnabled:true,museEnabled:true,autoEssayEnabled:false,modelTimeoutMs:60000, imageEnabled:true, localDrawingEnabled:true, imageProvider:'custom', imageProtocol:'openai', creativeNotesEnabled:true }
  async function fetch(url,options) {
    const body = JSON.parse(options.body || '{}')
    const req = {url,...options,body}
    requests.push(req)
    const path = prefix+'api/lianxi/'
    if (url === path+'models' && options.method === 'GET') return Response.json({ok:true,providers:[]})
    if (url === path+'config') {
      Object.assign(config,body.patch)
      if (configReply) return configReply(req,{...config})
      return Response.json(allowed ? {ok:true,config,secret:{configured:false}} : {ok:true,config})
    }
    if (url !== path+'studio' || options.method !== 'POST' || options.credentials !== 'same-origin' ||
        options.mode !== 'same-origin' || options.cache !== 'no-store' || options.redirect !== 'error') {
      errors.push('unexpected request: '+url)
      return Response.json({ok:false})
    }
    const result = intercept && await intercept(req)
    if (result instanceof Response) return result
    return Response.json(result || studio.run(body))
  }
  function timer(fn,delay) {
    if (delay === 1800) polls.add(fn)
    return fn
  }
  new Function('window','document','EventSource','fetch','setTimeout','clearTimeout',client)(
    win,doc,Events,fetch,timer,fn => polls.delete(fn))
  const t = (key,args={}) => {
    const label = dict[locale][key] ?? key
    return label.replace(/\{(\w+)\}/g,(_,name) => String(args[name] ?? ''))
  }
  factory(name => { assert.equal(name,'react'); return React }).apply({
    effect:fn => fn(), locale:{bind:() => t, register:(_,d) => {dict=d}},
    layout:{selectPanel:id => navigated.push(id)},
    sidebarRightTabs:{register:noop},
    slots:{ inject:(_,fn) => fn(), register:(options,component) => {
      if (options.key?.endsWith('#status')) Status = component
      if (options.key?.endsWith('#settings')) Settings = component
      if (options.key?.endsWith('#nav-status')) Main = component
      return noop
    } },
  })
  const render = () => { tree = React.renderToTree(main ? Main : Status,{t}); return tree }
  const status = changes => {
    push({data:JSON.stringify({type:'status', status:{
      clock:{hour:14}, emotion:{dims:{}}, studio:allowed, config,model:{connected:true},
      notebook:{count:2,recent:[{title:'SNAPSHOT_PRIVATE',preview:'SNAPSHOT_PRIVATE'}]},
      paintings:{...studio.counts(),recent:[{url:'https://outside.invalid/blocked.png',prompt:'SNAPSHOT_PRIVATE'}]},
      ...changes,
    }})})
    render()
  }
  const field = (name,root=tree) => flatten(root).find(node => node.props['data-lianxi-studio-field']===name)
  const find = (key,value) => flatten(tree).find(node => node.props['data-lianxi-'+key] === value)
  const action = name => find('studio-action',name)
  const flush = async () => { render(); await settle(); render() }
  const click = async node => {
    assert.ok(node,'missing control')
    assert.ok(!node.props.disabled,'disabled: '+text(node))
    node.props.onClick()
    await flush()
  }
  const change = async (key,value) => {
    const el = field(key)
    assert.ok(el && !el.props.disabled,'unavailable field '+key)
    el.props.onChange({target:{value}})
    await flush()
  }
  const tick = async () => {
    assert.equal(polls.size,1)
    const fn = [...polls][0]
    polls.delete(fn)
    fn()
    await flush()
  }
  const settings = async () => {
    React.renderToTree(Settings,{t})
    await settle()
    return React.renderToTree(Settings,{t})
  }
  let sequence=0
  const jot = (text='纸船顺着潮水漂向远处。',size='1024x1024',kind='draft') => {
    const title='潮汐手记 '+(++sequence)
    const fields={title,text,kind,book:kind==='draft'?'画稿':'随想'}
    assert.equal(studio.jot(fields,'fixture-artist-jot-'+sequence,artistKey,size).ok,true)
    return notebook.list().find(item=>item.title===title)
  }
  const finish = (index=0) => {
    const {prompt,options,resolve}=paints[index]
    const work=paintings.add({prompt,artist:options.artist,requestId:options.requestId,b64:samplePng},artistKey)
    assert.ok(work)
    resolve(work)
    return work
  }
  render()
  status()
  test.after(() => assert.deepEqual(errors,[]))
  return {
    jot,finish,notebook,paintings,paints,target,requests,polls,dict,config,field,find,action,click,change,flush,tick,settings,status,navigated,
    requestsFor:action => requests.filter(r=>r.body.action===action),
    submit:body => studio.run(body),
    paintDirect:()=>studio.paintOwn({requestId:'direct-fixture-001',title:'雨后的海',prompt:'远处的蓝色海面',
      permit:studio.paintPermit(),windowId:'web:studio-owner',valid:()=>true},artistKey),
    local:(title,description)=>studio.saveLocal({medium:'local',title,description},Buffer.from(samplePng,'base64'),artistKey),
    read:() => text(tree), nodes:() => flatten(tree),
    tab:name => click(find('studio-tab',name)), select:id => click(find('studio-id',id)),
    page:name => click(find('subtab',name)), use:name => click(action(name)),
    confirm:accept => click(find('confirm',accept?'accept':'cancel')),
    intercept:fn => {intercept=fn},
  }
}

test('旧宿主、非所有者和离线预览只显示数量，不读取目录、正文和外链', async t => {
  const f = fixture(t,{allowed:false})
  await f.page('vault')
  for (const studio of [undefined,null,false,'true']) {
    f.status({studio})
    assert.equal(f.find('studio-tab','notes'),undefined)
    assert.ok(f.find('notebook-empty',true) && f.find('paintings-empty',true))
    assert.doesNotMatch(f.read(),/SNAPSHOT_PRIVATE/)
    assert.ok(!f.nodes().some(el=>String(el.props.src).includes('outside.invalid')))
  }
  assert.equal(f.requests.length,0)
  const demo = fixture(t,{preview:true})
  await demo.page('vault')
  assert.equal(demo.find('studio-tab','notes'),undefined)
  assert.equal(demo.requests.length,0)
})

test('所有者主动打开目录，查找后再读全文。来源、类型、置顶、标星、版本与删除均可核对', async t => {
  const f = fixture(t)
  const text = '柳叶舟'.repeat(48)+'纸笺末尾'
  const saved = f.jot(text,'1024x1024','note')
  f.jot('月影')
  await f.page('vault')
  assert.equal(f.requests.length,0)
  await f.tab('notes')
  assert.equal(f.action('search').props['aria-label'],'查找')
  assert.match(client,/\.lx-studio \.lx-studio-search button\[type=submit\]\{min-width:44px\}/)
  f.status(); f.status()
  assert.equal(f.requests.length,1)
  assert.doesNotMatch(f.read(),/纸笺末尾/)
  await f.change('q','纸笺末尾')
  assert.equal(f.requests.length,1)
  f.nodes().find(n=>n.type==='form').props.onSubmit({preventDefault:noop})
  await f.flush()
  assert.equal(f.requests.at(-1).body.q,'纸笺末尾')
  assert.equal(f.find('studio-id','n2'),undefined)
  await f.select(saved.id)
  assert.ok(f.read().includes(text))
  assert.match(f.read(),/鲢汐/)
  await f.use('pin')
  await f.use('star')
  assert.equal(f.action('edit'),undefined)
  assert.deepEqual(f.requestsFor('notes.update').map(r=>r.body.patch),[{pinned:true},{favorite:true}])
  assert.equal(f.notebook.read(saved.id).text,text)
  assert.equal(f.notebook.read(saved.id).source,'lianxi')
  assert.equal(f.notebook.read(saved.id).kind,'note')
  await f.use('remove'); await f.confirm(false)
  assert.equal(f.requestsFor('notes.remove').length,0)
  await f.use('remove'); await f.confirm(true)
  assert.equal(f.requestsFor('notes.remove')[0].body.expectedVersion,3)
  assert.equal(f.notebook.read(saved.id),null)
})

test('由鲢汐动笔，取消不调用、重复确认只请求一次，签名页没有编辑入口',async t=>{
  const f=fixture(t)
  await f.page('vault'); await f.tab('notes')
  assert.equal(f.action('new'),undefined)
  assert.equal(f.field('text'),undefined)
  await f.use('compose')
  assert.match(f.read(),/截断时最多再试一次.*走神额度.*可能收费/)
  await f.confirm(false)
  assert.equal(f.requestsFor('notes.compose').length,0)
  f.intercept(req => {
    if (req.body.action==='notes.compose') return {ok:true,id:f.jot('我想画一阵微风。',undefined,'note').id}
  })
  await f.use('compose')
  const approve=f.find('confirm','accept')
  await f.click(approve);await f.click(approve)
  const sent=f.requestsFor('notes.compose')
  assert.equal(sent.length,1)
  assert.deepEqual(Object.keys(sent[0].body).sort(),['action','confirmed','requestId'])
  assert.equal(sent[0].body.confirmed,true)
  assert.match(sent[0].body.requestId,/^[\w-]{16,80}$/)
  assert.match(f.read(),/我想画一阵微风/)
  assert.equal(f.action('edit'),undefined)
  assert.equal(f.requestsFor('notes.create').length,0)
})

test('保留旧手记编辑，切页、收起和推送后不覆盖远端内容', async t => {
  const f = fixture(t)
  const old=f.notebook.write('旧手记')
  await f.page('vault'); await f.tab('notes'); await f.select(old.id);await f.use('edit')
  await f.change('text','今日微风')
  await f.change('book','天气')
  await f.change('title','小满')
  await f.tab('draw')
  await f.use('close')
  f.status()
  await f.tab('notes')
  assert.equal(f.field('text').props.value,'今日微风')
  await f.use('cancel'); await f.confirm(false)
  assert.equal(f.field('book').props.value,'天气')
  await f.use('save')
  assert.equal(f.requestsFor('notes.update').length,1)
  assert.equal(f.notebook.read('n1').title,'小满')
  await f.use('edit')
  await f.change('text','本机草稿')
  f.notebook.update('n1',{text:'远端已更改'},2)
  await f.use('save')
  assert.match(f.read(),/已在别处更改/)
  assert.equal(f.notebook.read('n1').text,'远端已更改')
  await f.page('vitals'); await f.page('vault')
  await f.tab('notes')
  assert.equal(f.field('text').props.value,'本机草稿')
  assert.equal(f.requestsFor('paint.start').length,0)
})

test('画室只列鲢汐确认来源的画稿。本子的画稿可置顶、标星和删除，不能改写或发图',async t=>{
  const f=fixture(t)
  const original=f.jot()
  f.notebook.write('我想画的景色')
  await f.page('vault'); await f.tab('notes')
  await f.select(original.id)
  assert.ok(f.read().includes(original.text))
  for(const forbidden of ['edit','export','review','saveDraft','useNote','copy','import']) assert.equal(f.action(forbidden),undefined)
  await f.use('pin'); await f.use('star')
  assert.deepEqual(f.requestsFor('notes.update').map(row=>row.body.patch),[{pinned:true},{favorite:true}])
  assert.equal(f.notebook.read(original.id).text,original.text)
  await f.tab('draw')
  assert.deepEqual(f.requests.at(-1).body,{action:'drafts.list',page:1})
  assert.ok(f.find('studio-id',original.id))
  assert.equal(f.find('studio-id','n2'),undefined)
  await f.tab('notes'); await f.select(original.id)
  await f.use('remove'); await f.confirm(false)
  assert.ok(f.notebook.read(original.id))
  await f.use('remove'); await f.confirm(true)
  assert.equal(f.notebook.read(original.id),null)
  assert.equal(f.requestsFor('paint.start').length,0)
})

test('画稿详情直接显示域名、模型、画幅和费用，一键绘制只发一次，旧回调不能重发',async t=>{
  const f=fixture(t)
  const draft=f.jot('夜里船窗映出一只萤火虫。','1024x1536')
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  assert.deepEqual(f.requests.at(-1).body,{action:'drafts.get',id:draft.id})
  assert.ok(f.find('studio-draft',draft.id))
  for (const key of ['prompt','size','file']) assert.equal(f.field(key),undefined)
  for (const key of ['saveDraft','chooseNote','copy','import','edit','reuse']) assert.equal(f.action(key),undefined)
  for(const term of ['art.invalid','fixture-v1','1024 × 1536',draft.text,'可能收费','立即绘制']) assert.ok(f.read().includes(term),term)
  assert.doesNotMatch(f.read(),/secret-path/)
  const stale=f.action('review').props.onClick
  await f.use('back')
  stale();await f.flush()
  await f.select(draft.id)
  stale();await f.flush()
  assert.equal(f.requestsFor('paint.start').length,0)
  const submit=f.action('review').props.onClick
  submit();submit();await f.flush()
  assert.equal(f.find('confirm','accept'),undefined)
  submit();await f.flush()
  const calls=f.requestsFor('paint.start')
  assert.equal(calls.length,1)
  const {requestId,configToken,...payload}=calls[0].body
  assert.match(requestId,/^[\w-]{16,80}$/)
  assert.ok(configToken)
  assert.deepEqual(payload,{action:'paint.start',draftId:draft.id,expectedVersion:draft.version,confirmed:true})
  assert.equal(f.paints.length,1)
  assert.equal(f.paints[0].prompt,draft.text)
  assert.equal(f.paints[0].options.paintOpts.size,'1024x1536')
  assert.ok(f.find('studio-job','running'))
  await f.tick()
  assert.equal(f.paints.length,1)
  const art=f.finish()
  await settle();await f.tick()
  assert.ok(f.find('studio-job','succeeded'))
  assert.equal(f.action('review'),undefined)
  await f.use('inspect')
  assert.ok(f.find('studio-art',art.id))
  assert.match(f.read(),/鲢汐绘/)
  assert.match(f.read(),/绘图服务/)
  assert.ok(f.read().includes(draft.text))
  await f.tab('draw')
  assert.equal(f.find('studio-id',draft.id),undefined)
})

for (const locale of ['zh','en']) test('审计异常只告警所有者，健康、缺失和权限收回时无残留 '+locale, async t=>{
  const f=fixture(t,{locale})
  const alarm=()=>f.find('audit-warning',true)
  const audit={ok:false,checked:42,firstBadId:43210,checkedAt:Date.now()}
  assert.equal(alarm(),undefined)
  f.status({opsHealth:{audit}})
  assert.equal(alarm().props.role,'alert')
  assert.match(text(alarm()),locale==='zh'?/审计链校验异常.*#43210.*停机/:/Audit chain verification failed.*#43210.*Stop the service/)
  f.status({opsHealth:{audit:{...audit,firstBadId:null}}})
  assert.ok(alarm())
  assert.doesNotMatch(text(alarm()),/#|null|undefined/)
  f.status({opsHealth:{audit:{...audit,ok:true}}})
  assert.equal(alarm(),undefined)
  f.status({studio:false,opsHealth:{audit}})
  assert.equal(alarm(),undefined)
  assert.doesNotMatch(f.read(),/43210|审计链校验异常|Audit chain verification failed/)
  assert.equal(f.requests.length,0)
})

test('加载设置途中收到较新首帧时补读一次，旧配置不覆盖首帧',async t=>{
  let reads=0
  const f=fixture(t,{locale:'en',configReply:(_req,config)=>{
    reads++
    return Response.json({ok:true,config,secret:{configured:false},configRevision:reads})
  }})
  f.status({configRevision:2,config:{imageEnabled:false}})
  const settings=f.settings()
  f.config.imageEnabled=false
  await settings
  const toggle=flatten(await f.settings()).find(n=>n.props['aria-label']==='Enable an external image service')
  assert.equal(reads,2)
  assert.equal(toggle.props['aria-checked'],false)
})

for (const versioned of [false,true]) test('配置保存回执晚到时保留最新状态和读取结果，带版本号 '+versioned, async t=>{
  const gate=Promise.withResolvers()
  let revision=1
  const f=fixture(t,{locale:'en',configReply:async(req,config)=>{
    const saving=req.method==='POST'
    const reply=Response.json({ok:true,config,secret:{configured:false},configRevision:versioned?(saving?2:revision):undefined})
    if (saving) await gate.promise
    return reply
  }})
  const image=async()=>flatten(await f.settings()).find(n=>n.props['aria-label']==='Enable an external image service').props
  f.status({configRevision:revision})
  const toggle=await image()
  assert.equal(toggle['aria-checked'],true)
  toggle.onClick()
  await settle()
  assert.equal(f.config.imageEnabled,false)
  f.config.imageEnabled=true
  revision=3
  f.status({configRevision:revision,config:{imageEnabled:true}})
  assert.equal((await image())['aria-checked'],true)
  gate.resolve()
  await settle()
  assert.equal((await image())['aria-checked'],true)
})

const imageToggle=async f=>flatten(await f.settings()).find(n=>n.props['aria-label']==='Enable an external image service')?.props

test('成功保存后到达的旧推送不能让开关回跳，重复旧帧共用一次核对',async t=>{
  const gate=Promise.withResolvers()
  let revision=1,reads=0
  const f=fixture(t,{locale:'en',configReply:async(req,config)=>{
    if(req.method==='POST') revision++
    else if(++reads===2) await gate.promise
    return Response.json({ok:true,config,secret:{configured:false},configRevision:revision})
  }})
  const old=()=>f.status({configRevision:1,config:{imageEnabled:true}})
  old()
  const first=await imageToggle(f)
  first.onClick();await settle()
  assert.equal(f.config.imageEnabled,false)
  assert.equal((await imageToggle(f))['aria-checked'],false)
  old();old()
  assert.equal((await imageToggle(f))['aria-checked'],false)
  assert.equal(reads,2)
  gate.resolve();await settle()
  f.status({configRevision:2,config:{imageEnabled:false}})
  assert.equal((await imageToggle(f))['aria-checked'],false)
})

test('新读取先于推送。当前帧到达后，晚到的低版本核对不能覆盖新版',async t=>{
  const gate=Promise.withResolvers()
  let reads=0
  const f=fixture(t,{locale:'en',configReply:async(_req,config)=>{
    if(++reads===2){
      await gate.promise
      return Response.json({ok:true,config:{...config,imageEnabled:true},secret:{configured:false},configRevision:3})
    }
    return Response.json({ok:true,config,secret:{configured:false},configRevision:4})
  }})
  f.config.imageEnabled=false
  const old=()=>f.status({configRevision:3,config:{imageEnabled:true}})
  old()
  assert.equal((await imageToggle(f))['aria-checked'],false)
  old()
  assert.equal((await imageToggle(f))['aria-checked'],false)
  assert.equal(reads,2)
  f.status({configRevision:4,config:{imageEnabled:false}})
  gate.resolve();await settle()
  assert.equal((await imageToggle(f))['aria-checked'],false)
})

test('宿主重启后以新读取确认修订号归零，后续推送仍正常生效',async t=>{
  const gate=Promise.withResolvers()
  let revision=8
  const f=fixture(t,{locale:'en',configReply:async(_req,config)=>{
    if(revision===0) await gate.promise
    return Response.json({ok:true,config,secret:{configured:false},configRevision:revision})
  }})
  const push=()=>f.status({configRevision:revision,config:{imageEnabled:f.config.imageEnabled}})
  push()
  assert.equal((await imageToggle(f))['aria-checked'],true)
  revision=0;f.config.imageEnabled=false;push()
  assert.equal((await imageToggle(f))['aria-checked'],true)
  gate.resolve();await settle()
  assert.equal((await imageToggle(f))['aria-checked'],false)
  revision=1;f.config.imageEnabled=true;push()
  assert.equal((await imageToggle(f))['aria-checked'],true)
})

test('宿主重启后先收到低版本保存回执时主动核对，不等下一条推送',async t=>{
  let revision=8,reads=0
  const f=fixture(t,{locale:'en',configReply:(req,config)=>{
    if(req.method==='POST') revision=1
    else reads++
    return Response.json({ok:true,config,secret:{configured:false},configRevision:revision})
  }})
  f.status({configRevision:8})
  const toggle=await imageToggle(f)
  toggle.onClick();await settle()
  assert.equal(reads,2)
  assert.equal((await imageToggle(f))['aria-checked'],false)
})

for(const version of [5,0]) test('撤权立即生效，迟到的所有者配置不能恢复私有控件，修订号 '+version,async t=>{
  const gate=Promise.withResolvers()
  let reads=0
  const f=fixture(t,{locale:'en',configReply:async(_req,config)=>{
    const read=++reads
    if(read===2) await gate.promise
    if(read>=3) return Response.json({ok:true,config:{imageEnabled:false},configRevision:version})
    return Response.json({ok:true,config,secret:{configured:false},configRevision:read+3})
  }})
  f.status({configRevision:4})
  assert.ok(await imageToggle(f))
  f.status({configRevision:5})
  await settle()
  assert.equal(reads,2)
  f.status({studio:undefined,configRevision:version,config:{imageEnabled:false}})
  assert.equal(await imageToggle(f),undefined)
  gate.resolve();await settle()
  assert.equal(await imageToggle(f),undefined)
})

test('绘图服务关闭即撤销提交资格。恢复后只接受重新核对过的画稿',async t=>{
  const f=fixture(t), draft=f.jot()
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  const review=f.action('review').props.onClick
  f.target.enabled=false
  f.status({configRevision:2,config:{imageEnabled:false}})
  assert.equal(f.action('review').props.disabled,true)
  assert.equal(f.find('confirm','accept'),undefined)
  review();await f.flush()
  assert.equal(f.action('review').props.disabled,true)
  f.target.enabled=true
  f.status({configRevision:3,config:{imageEnabled:true}})
  await f.flush()
  review();await f.flush()
  assert.equal(f.find('confirm','accept'),undefined)
  assert.equal(f.requestsFor('paint.start').length,0)
  assert.equal(f.paints.length,0)
  assert.equal(f.action('review').props.disabled,false)
})

test('模型变化后立即重读，改回原值也不接受旧回调。重复状态帧不影响最新按钮',async t=>{
  const f=fixture(t),draft=f.jot()
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  const approve=f.action('review').props.onClick
  for(const [i,model] of ['fixture-v2','fixture-v1'].entries()){
    f.target.model=model
    f.status({configRevision:i+2,config:{imageEnabled:true}})
    assert.equal(f.find('confirm','accept'),undefined)
    approve();await f.flush()
    assert.equal(f.requestsFor('drafts.get').length,i+2)
    assert.equal(f.requestsFor('paint.start').length,0)
    assert.ok(f.read().includes(model))
  }
  const draw=f.action('review').props.onClick
  f.status({configRevision:3,config:{imageEnabled:true}})
  assert.equal(f.requestsFor('drafts.get').length,3)
  draw();await f.flush()
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.paints.length,1)
})

test('快速切换配置只显示最新报价，旧读取晚到不能改写',async t=>{
  const f=fixture(t),draft=f.jot(),gate=Promise.withResolvers()
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  f.intercept(req=>{
    if(req.body.action==='drafts.get'&&f.target.model==='fixture-v2'){
      const previous=f.submit(req.body)
      return gate.promise.then(()=>previous)
    }
  })
  f.target.model='fixture-v2'
  f.status({configRevision:2})
  await f.flush()
  const second=f.requestsFor('drafts.get')[1]
  assert.equal(f.action('review').props.disabled,true)
  f.target.model='fixture-v3'
  f.status({configRevision:3})
  await f.flush()
  assert.equal(second.signal.aborted,true)
  gate.resolve();await f.flush()
  assert.equal(f.requestsFor('drafts.get').length,3)
  assert.match(f.read(),/fixture-v3/)
  assert.doesNotMatch(f.read(),/fixture-v2/)
  assert.equal(f.requestsFor('paint.start').length,0)
})

test('等待已提交的绘制回执时切换配置，不撤销请求也不再提交',async t=>{
  const f=fixture(t),draft=f.jot(),gate=Promise.withResolvers()
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  f.intercept(req=>{
    if(req.body.action==='paint.start'){
      const receipt=f.submit(req.body)
      return gate.promise.then(()=>receipt)
    }
  })
  await f.use('review')
  f.target.enabled=false
  f.status({configRevision:2,config:{imageEnabled:false}})
  await f.flush()
  assert.equal(f.requestsFor('paint.start')[0].signal.aborted,false)
  gate.resolve();await f.flush()
  f.finish();await settle();await f.tick()
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.requestsFor('paint.status').length,1)
  assert.equal(f.paints.length,1)
})

test('变更计费配置后要重新确认，通义画幅、取消和失败都不重复发起任务', async t => {
  const f = fixture(t)
  const draft=f.jot('水彩雪景')
  await f.page('vault'); await f.tab('draw'); await f.select(draft.id)
  Object.assign(f.target,{protocol:'dashscope',model:'fixture-v2'})
  await f.use('review')
  assert.equal(f.paints.length,0)
  assert.match(f.read(),/设置已变化/)
  assert.ok(f.read().includes(draft.text))
  assert.equal(f.field('prompt'),undefined)
  assert.match(f.read(),/fixture-v2/)
  await f.use('review')
  const [first,second] = f.requestsFor('paint.start')
  assert.notEqual(first.body.configToken,second.body.configToken)
  assert.notEqual(first.body.requestId,second.body.requestId)
  assert.equal(f.paints.length,1)
  assert.equal(f.paints[0].options.paintOpts.size,'1024*1024')
  await f.use('cancelJob'); await f.confirm(false)
  assert.equal(f.requestsFor('paint.cancel').length,0)
  await f.use('cancelJob')
  assert.match(f.read(),/仍可能计费/)
  await f.confirm(true)
  assert.equal(f.paints[0].options.paintOpts.signal.aborted,true)
  assert.ok(f.find('studio-job','cancelled'))
  assert.equal(f.polls.size,0)
  assert.deepEqual(f.requests.at(-1).body,{action:'drafts.get',id:draft.id})
  assert.equal(f.paints.length,1)
  await f.use('review')
  assert.match(text(f.find('dialog','confirm')),/重复计费/)
  assert.equal(f.paints.length,1)
  await f.confirm(true)
  assert.equal(f.paints.length,2)
  f.paints[1].options.onError('', 'timeout')
  f.paints[1].resolve(null)
  await settle(); await f.tick()
  assert.match(f.read(),/超时/)
  assert.ok(f.find('studio-job','unknown'))
  assert.equal(f.polls.size,0)
  assert.deepEqual(f.requests.at(-1).body,{action:'drafts.get',id:draft.id})
  await f.use('review');await f.confirm(false)
  assert.equal(f.paints.length,2)
  await f.use('review')
  assert.match(text(f.find('dialog','confirm')),/重复计费/)
  assert.equal(f.paints.length,2)
  assert.ok(text(f.find('dialog','confirm')).includes(draft.text))
  await f.confirm(true)
  assert.equal(f.paints.length,3)
  f.paints[2].resolve(null)
  await settle();await f.tick()
  assert.ok(f.find('studio-job','failed'))
  assert.deepEqual(f.requests.at(-1).body,{action:'drafts.get',id:draft.id})
  await f.use('review')
  const approvals=f.requestsFor('paint.start').map(r=>r.body)
  assert.equal(approvals.length,5)
  assert.equal(new Set(approvals.map(r=>r.configToken)).size,5)
  assert.equal(new Set(approvals.map(r=>r.requestId)).size,5)
  assert.ok(approvals.every(r=>r.draftId===draft.id && r.confirmed && !('prompt' in r) && !('size' in r)))
  f.finish(3);await settle();await f.tick()
  assert.ok(f.find('studio-job','succeeded'))
  await f.use('close'); await f.tab('draw')
  assert.equal(f.paints.length,4)
  assert.equal(f.find('studio-id',draft.id),undefined)
})

for (const locale of ['zh','en']) test('画室只在当前任务提示等待时限，重开后的画稿仍显示短状态 '+locale, async t=>{
  const f=fixture(t,{locale})
  const draft=f.jot('云朵')
  await f.page('vault'); await f.tab('draw'); await f.select(draft.id)
  await f.use('review')
  await f.use('close'); await f.tab('draw')
  assert.match(text(f.find('studio-job','running')),locale==='zh'?/5 分钟.*请勿重复提交/:/5 minutes.*Do not resubmit/)
  const card=text(f.find('studio-id',draft.id))
  assert.match(card,locale==='zh'?/绘制中/:/Drawing/)
  assert.doesNotMatch(card,/5 分钟|5 minutes/)
  assert.equal(f.requestsFor('paint.start').length,1)
})

test('提交后失去响应只查进度，收起时停轮询，完成后不能因重新打开而再绘', async t => {
  const f = fixture(t)
  const draft=f.jot('云朵')
  await f.page('vault'); await f.tab('draw'); await f.select(draft.id)
  await f.use('review')
  f.intercept(req => { if (req.body.action === 'paint.status') throw Error('offline') })
  await f.tick()
  assert.ok(f.find('studio-job','unknown'))
  assert.equal(f.polls.size,0)
  assert.ok(f.read().includes(draft.text))
  f.intercept(null)
  await f.use('check')
  assert.ok(f.find('studio-job','running'))
  await f.use('close')
  assert.equal(f.polls.size,0)
  const art=f.finish()
  await settle()
  await f.tab('draw')
  assert.ok(f.find('studio-job','succeeded'))
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.requestsFor('paint.status').length,2)
  await f.use('inspect')
  assert.ok(f.find('studio-art',art.id))
  await f.use('remove'); await f.confirm(true)
  await f.tab('draw')
  assert.ok(!f.find('studio-job','succeeded'))
  assert.equal(f.requestsFor('paint.start').length,1)
})

for (const prefix of ['/','/ui/']) test('署名作品与旧资料各走自己的查看、放大、下载和确认删除 '+prefix, async t=>{
  const f=fixture(t,{prefix})
  const imported=f.paintings.add({prompt:'旧导入',b64:samplePng,imported:true})
  const prior=f.paintings.add({prompt:'此前图片',url:'https://outside.invalid/a-secret-token'})
  const draft=f.jot('午后青石巷')
  await f.page('vault'); await f.tab('draw'); await f.select(draft.id)
  await f.use('review')
  const local=f.finish()
  await settle()
  f.status({paintings:{count:1,drafts:0,legacy:2,recent:[]}})
  await f.tab('gallery')
  const urls=()=>f.nodes().map(el=>el.props.src || el.props.href).filter(Boolean)
  const src=prefix+'api/lianxi/painting?id='
  assert.deepEqual(urls().filter(s=>s.includes('/painting?')),[src+local.id])
  assert.equal(f.find('studio-id',imported.id),undefined)
  assert.equal(f.find('studio-id',prior.id),undefined)
  assert.doesNotMatch(f.read(),/旧导入|此前图片/)
  assert.ok(!f.field('file') && !f.action('import'))
  await f.select(local.id)
  assert.match(f.read(),/仅本次运行/)
  assert.equal(f.action('download').props.href,src+local.id+'&download=1')
  assert.equal(f.action('download').props.download,true)
  await f.use('expand')
  assert.ok(f.nodes().some(n=>n.props.role==='dialog'))
  await f.use('collapse'); await f.use('star')
  assert.equal(f.paintings.get(local.id).favorite,true)
  for (const key of ['reuse','edit','copy','import','review']) assert.equal(f.action(key),undefined)
  await f.tab('materials')
  assert.equal(f.find('studio-id',local.id),undefined)
  assert.deepEqual(urls().filter(s=>s.includes('/painting?')),[src+imported.id+'&legacy=1'])
  assert.ok(urls().every(s=>!s.includes('outside.invalid')))
  await f.select(prior.id)
  assert.equal(f.action('download'),undefined)
  assert.match(f.read(),/不加载外部图片/)
  await f.use('back'); await f.select(imported.id)
  assert.ok(f.find('studio-material',imported.id))
  assert.equal(f.find('studio-art',imported.id),undefined)
  assert.doesNotMatch(f.read(),/鲢汐绘/)
  for (const key of ['star','unstar','reuse','edit','copy','review']) assert.equal(f.action(key),undefined)
  assert.equal(f.action('download').props.href,src+imported.id+'&legacy=1&download=1')
  await f.use('expand')
  assert.ok(urls().filter(s=>s.includes('/painting?')).every(s=>s.includes('&legacy=1')))
  await f.use('collapse')
  await f.use('remove'); await f.confirm(false)
  assert.ok(f.paintings.get(imported.id))
  await f.use('remove'); await f.confirm(true)
  assert.equal(f.paintings.get(imported.id),null)
  assert.equal(f.requestsFor('materials.remove')[0].body.expectedVersion,1)
  assert.ok(f.paintings.get(local.id))
  await f.tab('gallery'); await f.select(local.id)
  await f.use('remove'); await f.confirm(false)
  assert.ok(f.paintings.get(local.id))
  await f.use('remove'); await f.confirm(true)
  assert.equal(f.paintings.get(local.id),null)
  assert.equal(f.requestsFor('paintings.remove')[0].body.expectedVersion,2)
  assert.ok(f.paintings.get(prior.id))
})

test('切页、权限失效及关闭后丢弃滞后数据，不在后台恢复正文或绘图确认', async t => {
  const f = fixture(t)
  const note = f.notebook.write('不应出现的秘密正文',{title:'测试'})
  const draft=f.jot('仅本窗可见的画稿')
  await f.page('vault'); await f.tab('notes')
  let release
  f.intercept(req => req.body.action === 'notes.get' && new Promise(resolve => { release=resolve }))
  await f.select(note.id)
  const pending = f.requests.at(-1)
  await f.tab('draw')
  assert.equal(pending.signal.aborted,true)
  release()
  await f.flush()
  assert.ok(f.find('studio-id',draft.id))
  assert.doesNotMatch(f.read(),/秘密正文/)
  await f.select(draft.id)
  const accept = f.action('review').props.onClick
  f.status({studio:false})
  accept()
  await f.flush()
  assert.equal(f.paints.length,0)
  f.status({studio:true})
  await f.tab('draw')
  assert.equal(f.find('studio-draft',draft.id),undefined)
  f.intercept(() => new Promise(resolve => {release=resolve}))
  await f.tab('notes'); await f.use('close')
  release()
  await f.flush()
  assert.doesNotMatch(f.read(),/秘密正文/)
  assert.equal(f.find('studio-id',note.id),undefined)
})

test('无所有者配置元数据时仅保留普通设置，不加载模型和密钥控件',async t=>{
  const f=fixture(t,{allowed:false})
  const controls=flatten(await f.settings())
  const groups=controls.map(el=>el.props['data-lianxi-group']).filter(Boolean)
  assert.ok(groups.includes('emotion') && groups.includes('features'))
  for (const name of ['model','embed','image','search','budget','governance','retention']) assert.ok(!groups.includes(name))
  assert.ok(!controls.some(el=>el.props.type==='password'))
  assert.ok(!f.requests.some(r=>r.url.endsWith('/models')))
})

test('英文界面与画图协议、私聊记事开关可用，禁止访问时收回当前内容', async t => {
  const f = fixture(t,{locale:'en',configReply:(req,config)=>Response.json({ok:true,config,secret:{configured:false},configRevision:1})})
  for (const key of Object.keys(f.dict.zh).filter(key => key.startsWith('studio.'))) {
    assert.ok(f.dict.en[key],key)
  }
  const draft=f.jot()
  await f.page('vault'); await f.tab('draw');await f.select(draft.id)
  assert.match(f.read(),/Draw now/)
  f.intercept(() => ({ok:false,reason:'forbidden'}))
  await f.tab('notes')
  assert.equal(f.find('studio-tab','notes'),undefined)
  assert.match(f.read(),/Only the owner/)
  const findSetting = async label => flatten(await f.settings()).find(el=>el.props['aria-label']===label)
  const protocol = await findSetting('API protocol')
  assert.deepEqual(protocol.children.map(el=>el.props.value),['openai','dashscope'])
  assert.deepEqual(protocol.children.map(text),['OpenAI-compatible (sync)','Alibaba DashScope Wanx (async)'])
  protocol.props.onChange({target:{value:'dashscope'}})
  await settle()
  const creative = await findSetting('Let Lianxi write notes and art drafts')
  creative.props.onClick()
  await settle()
  assert.equal(f.config.localDrawingEnabled,true)
  const local=await findSetting('Let Lianxi paint locally')
  local.props.onClick()
  await settle()
  assert.equal(f.config.localDrawingEnabled,false)
  assert.equal(f.config.imageProtocol,'dashscope')
  assert.equal(f.config.creativeNotesEnabled,false)
  assert.equal(f.config.imageEnabled,true)
  assert.equal(f.paints.length,0)
})

test('模型额度用完不会写入假随笔。关闭外部服务仍可阅读鲢汐画稿，不能批准', async t => {
  const f = fixture(t)
  f.target.enabled=false
  const draft=f.jot('绯红的落叶')
  await f.page('vault'); await f.tab('draw');await f.select(draft.id)
  assert.ok(f.read().includes(draft.text))
  assert.equal(f.action('review').props.disabled,true)
  await f.tab('notes')
  f.intercept(req => req.body.action==='notes.compose' && {ok:false,reason:'budget'})
  await f.use('compose');await f.confirm(true)
  assert.match(f.read(),/额度/)
  assert.equal(f.requestsFor('notes.compose').length,1)
  assert.equal(f.notebook.count(),1)
  assert.equal(f.field('text'),undefined)
  assert.equal(f.paints.length,0)
})

test('有修改才拦截主导航。内页切换和阅读不提示，取消离开仍可编辑', async t => {
  const f = fixture(t,{main:true})
  const go = name => f.click(f.nodes().find(el => el.props['data-view'] === name))
  await f.page('vault'); await f.tab('notes')
  const old=f.notebook.write('旧手记')
  await f.use('refresh');await f.select(old.id);await f.use('edit');await f.change('text','勿忘小岛')
  await f.page('brain')
  assert.equal(f.find('confirm','accept'),undefined)
  await go('settings')
  assert.equal(f.navigated.length,0)
  assert.match(f.read(),/未保存的草稿/)
  await f.confirm(false); await f.page('vault'); await f.tab('notes')
  assert.equal(f.field('text').props.value,'勿忘小岛')
  await f.use('save')
  await f.tab('draw')
  await go('work')
  assert.equal(f.find('confirm','accept'),undefined)
  const active=()=>f.nodes().find(el=>el.props['data-view']&&el.props['aria-current']==='page')?.props['data-view']
  assert.equal(active(),'work')
  await go('status');await f.page('vault');await f.tab('notes');await f.select(old.id);await f.use('edit');await f.change('text','有更新的笔记')
  await go('settings'); await f.confirm(true)
  assert.equal(active(),'settings')
  assert.deepEqual(f.navigated,[])
})

test('提交绘制后即使应答丢失，也不会重投或发送新的请求编号', async t => {
  const f = fixture(t)
  const draft=f.jot('岸边日光')
  await f.page('vault'); await f.tab('draw'); await f.select(draft.id)
  f.intercept(req => {
    if (req.body.action==='paint.start') {
      f.submit(req.body)
      throw Error('lost reply')
    }
  })
  await f.use('review')
  assert.equal(f.paints.length,1)
  assert.ok(f.find('studio-job','unknown'))
  assert.equal(f.polls.size,0)
  f.intercept(null)
  await f.use('check')
  assert.ok(f.find('studio-job','running'))
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.requestsFor('paint.status')[0].body.requestId,f.requestsFor('paint.start')[0].body.requestId)
  await f.tab('notes')
  assert.equal(f.polls.size,0)
  assert.equal(f.field('prompt'),undefined)
  await f.tab('draw')
  assert.equal(f.paints.length,1)
  assert.equal(f.polls.size,1)
})

test('绘图 HTTP 失败后收起。重开时目录失联或只给别的任务，仍可单独查本次编号', async t => {
  const f = fixture(t)
  const draft=f.jot('云海')
  await f.page('vault'); await f.tab('draw'); await f.select(draft.id)
  f.intercept(req => {
    if (req.body.action==='paint.start') {
      f.submit(req.body)
      return Response.json({ok:false},{status:502})
    }
    if (req.body.action==='drafts.list') throw Error('offline')
  })
  await f.use('review')
  assert.ok(f.find('studio-job','unknown'))
  await f.use('close'); await f.tab('draw')
  assert.equal(f.action('review'),undefined)
  assert.ok(f.action('check'))
  await f.use('check')
  assert.ok(f.find('studio-job','running'))
  f.intercept(req => req.body.action==='drafts.list' && {
    ok:true,items:[],active:null,latest:{requestId:'other_request_001',state:'succeeded',paintingId:'p77'},
  })
  await f.use('close'); await f.tab('draw')
  assert.ok(f.find('studio-job','unknown'))
  await f.use('check')
  const starts = f.requestsFor('paint.start')
  assert.equal(starts.length,1)
  assert.deepEqual(f.requestsFor('paint.status').map(req=>req.body.requestId),[starts[0].body.requestId,starts[0].body.requestId])
  assert.equal(f.paints.length,1)
})

test('画册打开时随作品总数刷新。旧图即使被混入也不能冒充署名创作或触发读图',async t=>{
  const f=fixture(t)
  await f.page('vault');await f.tab('gallery')
  f.status();f.status()
  assert.equal(f.requestsFor('paintings.list').length,1)
  const item=f.local('点点星河','山海之间，一抹星光。')
  assert.ok(item.ok)
  f.intercept(req=>{
    if(req.body.action!=='paintings.list') return null
    const result=f.submit(req.body)
    result.items.push({id:'p4',title:'非署名资料',local:true,imported:true,medium:'local',source:'lianxi'},
      {id:'p5',title:'旧笔记附图',local:true,medium:'service',source:'owner'})
    return result
  })
  f.status()
  await f.flush()
  assert.equal(f.requestsFor('paintings.list').length,2)
  assert.equal(f.find('studio-id','p4'),undefined)
  assert.equal(f.find('studio-id','p5'),undefined)
  await f.select(item.id)
  assert.match(f.read(),/点点星河/)
  assert.match(f.read(),/鲢汐绘/)
  assert.match(f.read(),/本地画笔/)
  assert.match(f.read(),/山海之间/)
  assert.ok(f.local('听雨','一场凉雨落在春水里。').ok)
  f.status()
  await f.flush()
  assert.equal(f.requestsFor('paintings.list').length,2)
  assert.equal(f.paints.length,0)
})

test('403 not-artist 只拒绝该稿件，403 forbidden 收回全部私有内容',async t=>{
  const f=fixture(t)
  const draft=f.jot()
  await f.page('vault');await f.tab('draw')
  f.intercept(()=>Response.json({ok:false,reason:'not-artist'},{status:403}))
  await f.select(draft.id)
  assert.match(f.read(),/不属于鲢汐/)
  assert.ok(f.find('studio-tab','notes'))
  assert.equal(f.action('review'),undefined)
  f.intercept(()=>new Response(null,{status:403}))
  await f.tab('gallery')
  assert.equal(f.find('studio-tab','notes'),undefined)
  assert.doesNotMatch(f.read(),/潮汐手记/)
})

test('画稿含隐私时提示未发送，保留工作室访问且不重复调用',async t=>{
  const f=fixture(t)
  const draft=f.jot('河谷的风')
  await f.page('vault');await f.tab('draw')
  await f.select(draft.id)
  f.intercept(req=>req.body.action==='paint.start'&&{ok:false,reason:'privacy'})
  await f.use('review')
  assert.match(f.read(),/私密信息，未发送/)
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.paints.length,0)
  await f.tab('notes')
  assert.ok(f.find('studio-tab','gallery'))
})

test('拒绝跨作者详情，拟绘制的版本变化需要重读和重新确认',async t=>{
  const f=fixture(t)
  const draft=f.jot('沿岸的星光')
  await f.page('vault');await f.tab('draw')
  f.intercept(req=>req.body.action==='drafts.get'&&{ok:true,draft:{...draft,source:'owner',text:'来源不可信',size:'1024x1024'}})
  await f.select(draft.id)
  assert.doesNotMatch(f.read(),/来源不可信/)
  assert.equal(f.action('review'),undefined)
  f.intercept(null)
  await f.select(draft.id)
  f.intercept(req=>req.body.action==='paint.start'&&{ok:false,reason:'draft-changed'})
  await f.use('review')
  assert.equal(f.requestsFor('drafts.get').length,3)
  assert.equal(f.paints.length,0)
  assert.match(f.read(),/画稿已更新/)
  f.intercept(null)
  assert.equal(f.paints.length,0)
  await f.use('review')
  assert.equal(f.paints.length,1)
})

test('一份待画稿运行时，另一份画稿不能取消它、接管成品或被一并批准',async t=>{
  const f=fixture(t)
  const a=f.jot('只属于甲画稿的晚霞')
  const b=f.jot('只属于乙画稿的落雪')
  await f.page('vault');await f.tab('draw')
  await f.select(a.id);await f.use('review')
  await f.use('back');await f.select(b.id)
  assert.ok(f.action('review').props.disabled)
  assert.equal(f.action('cancelJob'),undefined)
  assert.equal(f.action('inspect'),undefined)
  assert.doesNotMatch(f.read(),/甲画稿/)
  f.finish();await settle();await f.tick()
  assert.equal(f.action('inspect'),undefined)
  assert.equal(f.paints.length,1)
  assert.match(f.read(),/乙画稿/)
  assert.doesNotMatch(f.read(),/甲画稿/)
  assert.equal(f.requestsFor('paint.start').length,1)
  await f.use('review')
  assert.equal(f.find('confirm','accept'),undefined)
  assert.equal(f.paints[1].prompt,b.text)
  assert.equal(f.requestsFor('paint.start').length,2)
})

test('结果未知的重试核对一次风险，取消不发；旧确认不能越权重发',async t=>{
  const f=fixture(t)
  const draft=f.jot()
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  await f.use('review')
  f.intercept(req=>req.body.action==='paint.status' && Response.json({ok:false},{status:502}))
  await f.tick()
  assert.ok(f.find('studio-job','unknown'))
  await f.use('review')
  assert.match(text(f.find('dialog','confirm')),/再次绘制可能重复计费/)
  assert.ok(text(f.find('dialog','confirm')).includes(draft.text))
  const old=f.find('confirm','accept').props.onClick
  await f.confirm(false)
  old();await f.flush()
  assert.equal(f.requestsFor('paint.start').length,1)
  await f.use('review')
  const stale=f.find('confirm','accept').props.onClick
  f.status({studio:false})
  stale();await f.flush()
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.paints.length,1)
})

test('外部绘图可能已完成而本地存储失败，重新提交前核对费用，取消不重发',async t=>{
  const f=fixture(t)
  const draft=f.jot()
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  await f.use('review')
  f.paints[0].options.onError('', 'storage')
  f.paints[0].resolve(null)
  await settle();await f.tick()
  assert.ok(f.find('studio-job','failed') || f.find('studio-job','unknown'))
  await f.use('review')
  assert.equal(f.paints.length,1)
  assert.match(text(f.find('dialog','confirm')),/重复计费/)
  await f.confirm(false)
  assert.equal(f.requestsFor('paint.start').length,1)
})

test('画室只展示受控失败分类，不回显服务原文，不把上一幅画的建议留给下一幅',async t=>{
  const f=fixture(t)
  await f.page('vault')
  let issue='quota'
  f.intercept(req=>req.body.action==='drafts.list'&&{ok:true,total:0,items:[],latest:{
    requestId:'art-receipt',state:'failed',reason:'failed',issue,message:'RAW_PROVIDER',
  }})
  await f.tab('draw')
  for(const [kind,detail] of [['quota',/余额/],['access',/权限/],['auth',/密钥/],['policy',/内容/],['size',/尺寸/],['download',/下载/]]){
    issue=kind
    await f.use('refresh')
    assert.match(text(f.find('studio-job','failed')),detail)
    assert.doesNotMatch(f.read(),/RAW_PROVIDER/)
  }
  issue='RAW_ISSUE'
  await f.use('refresh')
  assert.doesNotMatch(f.read(),/RAW_ISSUE|RAW_PROVIDER/)
})

test('私聊直接出图无需先有画稿，画室可跟进并查看作品，刷新不重发',async t=>{
  const f=fixture(t)
  const done=f.paintDirect()
  await f.page('vault');await f.tab('draw')
  assert.ok(f.find('studio-job','running'))
  assert.match(f.read(),/直接绘制/)
  assert.equal(f.action('review'),undefined)
  assert.equal(f.polls.size,1)
  await f.tick()
  const art=f.finish()
  await done;await f.tick()
  assert.equal(f.polls.size,0)
  assert.ok(f.find('studio-job','succeeded'))
  await f.use('inspect')
  assert.ok(f.find('studio-art',art.id))
  assert.ok(f.read().includes('雨后的海'))
  await f.tab('draw')
  assert.ok(f.action('inspect'))
  assert.equal(f.requestsFor('paint.start').length,0)
  assert.equal(f.paints.length,1)
})

for (const state of ['unknown','failed']) test('外部服务 '+state+' 时保留真实回执，本地补画可查看、删除',async t=>{
  const f=fixture(t,{fallback:true})
  const done=f.paintDirect()
  await f.page('vault');await f.tab('draw')
  if (state==='unknown') f.paints[0].options.onError('','timeout')
  f.paints[0].resolve(null)
  const result=await done
  assert.equal(result.fallback,state)
  await f.tick()
  assert.ok(f.find('studio-job',state))
  assert.match(f.read(),/本地画笔补画/)
  assert.equal(!!f.action('check'),state==='unknown')
  await f.use('inspect')
  assert.ok(f.find('studio-art',result.id))
  await f.use('remove');await f.confirm(true)
  await f.tab('draw')
  assert.equal(f.action('inspect'),undefined)
  assert.doesNotMatch(f.read(),/本地画笔补画/)
  assert.equal(f.paints.length,1)
})

test('画室停留在目录时只随直画任务的开始和结束刷新，打开的画稿不被抢走',async t=>{
  const f=fixture(t)
  const draft=f.jot('另一页的水墨')
  const status=drawing=>f.status({paintings:{drafts:1,count:0,drawing}})
  status(false)
  await f.page('vault');await f.tab('draw')
  const done=f.paintDirect()
  status(true);await f.flush()
  assert.ok(f.find('studio-job','running'))
  status(true);await f.flush()
  assert.equal(f.requestsFor('drafts.list').length,2)
  await f.select(draft.id)
  assert.ok(f.action('review').props.disabled)
  assert.equal(f.action('cancelJob'),undefined)
  f.finish();await done
  status(false);await f.flush();await f.tick()
  assert.equal(f.requestsFor('drafts.list').length,2)
  assert.ok(f.find('studio-draft',draft.id))
  assert.equal(f.action('inspect'),undefined)
  await f.use('back')
  assert.ok(f.find('studio-job','succeeded'))
  assert.equal(f.requestsFor('paint.start').length,0)
})

test('服务当前不支持完整画稿时禁止截字后发图，原稿仍可读',async t=>{
  const f=fixture(t)
  const draft=f.jot('云'.repeat(801))
  f.target.protocol='dashscope'
  await f.page('vault');await f.tab('draw');await f.select(draft.id)
  assert.ok(f.read().includes(draft.text))
  assert.ok(f.action('review').props.disabled)
  assert.equal(f.field('prompt'),undefined)
  assert.equal(f.paints.length,0)
})

test('旧资料列表和详情均不能借用作品。错误的标星回包不修改正在看的作品', async t => {
  const f=fixture(t)
  const older=f.paintings.add({prompt:'早期图片',b64:samplePng,imported:true})
  const {id}=f.local('月夜','月光落在湖面。')
  const work=f.submit({action:'paintings.get',id}).painting
  f.status()
  await f.page('vault')
  f.intercept(({body})=>{
    if (body.action==='materials.list') {
      const list=f.submit(body)
      list.items.push(work)
      return list
    }
    if (body.action==='materials.get') return {ok:true,painting:{...work,id:older.id}}
    if (body.action==='paintings.favorite') return {ok:true,painting:{...older,id}}
  })
  await f.tab('materials')
  assert.equal(f.find('studio-id',id),undefined)
  await f.select(older.id)
  assert.equal(f.action('download'),undefined)
  assert.doesNotMatch(f.read(),/月光落在湖面/)
  await f.tab('gallery');await f.select(id);await f.use('star')
  assert.ok(f.read().includes(work.description))
  assert.ok(f.find('studio-art',id))
  assert.ok(f.action('star'))
  assert.equal(f.requestsFor('paint.start').length,0)
})

test('检索断线后保留原查询和刷新入口，不触发付费操作',async t=>{
  const f=fixture(t)
  const {id}=f.local('月夜','月光落在湖面。')
  await f.page('vault');await f.tab('gallery');await f.change('q','月光')
  f.intercept(()=>{throw Error('offline')})
  f.nodes().find(n=>n.type==='form').props.onSubmit({preventDefault:noop})
  await f.flush()
  assert.match(f.read(),/连接中断/)
  f.intercept(null)
  await f.use('refresh')
  assert.deepEqual(f.requests.at(-1).body,{action:'paintings.list',q:'月光',page:1})
  assert.ok(f.find('studio-id',id))
  assert.equal(f.paints.length,0)
})

test('同编号但指向另一份画稿的回执不能接管本次批准或显示他稿成品',async t=>{
  const f=fixture(t)
  const a=f.jot('风中的灯'),b=f.jot('水里的月')
  await f.page('vault');await f.tab('draw');await f.select(a.id)
  f.intercept(({body})=>body.action==='paint.start'&&{ok:true,job:{
    requestId:body.requestId,draftId:b.id,state:'succeeded',paintingId:'p99',
  }})
  await f.use('review')
  assert.ok(f.find('studio-job','unknown'))
  assert.equal(f.action('inspect'),undefined)
  assert.equal(f.requestsFor('paint.start').length,1)
  assert.equal(f.requestsFor('paintings.get').length,0)
})

test('本子默认只接收一页，翻页不会累积；详情返回保留页码，全文搜索重置到首屏',async t=>{
  const f=fixture(t)
  for(let i=1;i<=15;i++) f.jot('我记下了第'+i+'次潮汐。'+'云'.repeat(84)+(i===1?'湾底的旧灯':'落日'),undefined,'note')
  await f.page('vault')
  await f.tab('notes')
  assert.equal(f.requestsFor('notes.list')[0].body.page,1)
  const shown=()=>f.nodes().filter(n=>n.props['data-lianxi-studio-id']).map(n=>n.props['data-lianxi-studio-id'])
  assert.deepEqual(shown(),['n15','n14','n13','n12','n11','n10'])
  assert.ok(f.action('prevPage').props.disabled)
  await f.use('nextPage')
  assert.deepEqual(shown(),['n9','n8','n7','n6','n5','n4'])
  await f.select('n7')
  await f.use('back')
  assert.equal(f.requestsFor('notes.list').at(-1).body.page,2)
  assert.equal(shown()[0],'n9')
  await f.change('q','湾底的旧灯')
  f.nodes().find(n=>n.type==='form').props.onSubmit({preventDefault:noop})
  await f.flush()
  assert.equal(f.requestsFor('notes.list').at(-1).body.page,1)
  assert.deepEqual(shown(),['n1'])
  assert.doesNotMatch(f.read(),/湾底的旧灯/)
  await f.use('resetSearch')
  assert.equal(shown()[0],'n15')
  await f.use('nextPage');await f.use('nextPage')
  assert.deepEqual(shown(),['n3','n2','n1'])
  assert.equal(f.action('nextPage').props.disabled,true)
  await f.use('prevPage')
  assert.equal(shown()[0],'n9')
})

test('画册只加载本页八张，跨页按画意搜索，手稿与旧资料分开',async t=>{
  const f=fixture(t)
  for(let i=1;i<=11;i++) {
    assert.ok(f.local('月影 '+i,i===1?'蓝色桥洞':'明月映在江心。').ok)
    f.jot(i===2?'画稿中的银杏叶':'落叶 '+i)
  }
  await f.page('vault');await f.tab('gallery')
  const shown=()=>f.nodes().filter(n=>n.props['data-lianxi-studio-id']).map(n=>n.props['data-lianxi-studio-id'])
  assert.equal(shown().length,8)
  await f.use('nextPage')
  assert.deepEqual(shown(),['p3','p2','p1'])
  await f.use('prevPage')
  const search=async q=>{
    await f.change('q',q)
    f.nodes().find(n=>n.type==='form').props.onSubmit({preventDefault:noop})
    await f.flush()
  }
  await search('蓝色桥洞')
  assert.deepEqual(shown(),['p1'])
  await f.tab('draw')
  assert.equal(shown().length,6)
  await search('银杏叶')
  assert.deepEqual(shown(),['n2'])
  assert.equal(f.paints.length,0)
  assert.ok(f.requests.every(r=>!r.url.includes('银杏')&&!r.url.includes('蓝色')))
})

test('预览只返回最新的两份原创摘要，置顶、手记、画稿和导入资料不能挤掉新作品',t=>{
  const f=fixture(t)
  const first=f.jot('我在读一本很长的小说。',undefined,'note')
  const recent=f.jot('我在码头画了一条船。'+'风'.repeat(100)+'正文末行',undefined,'note')
  assert.ok(f.submit({action:'notes.update',id:first.id,expectedVersion:first.version,patch:{pinned:true}}).ok)
  f.jot('画稿原文不会加入随笔预览')
  f.notebook.write('后来的主人手记')
  assert.ok(f.local('旧月','旧画').ok)
  assert.ok(f.local('新月','远处的船灯').ok)
  assert.ok(f.paintings.add({prompt:'导入素材',b64:samplePng,imported:true,requestId:'fixture-import-only'}))
  const result=f.submit({action:'preview'})
  assert.equal(result.note.id,recent.id)
  assert.equal(result.painting.title,'新月')
  assert.equal(result.note.preview.length,80)
  assert.doesNotMatch(JSON.stringify(result),/主人手记|画稿原文|导入素材|正文末行|旧月|"text"|"b64"|"prompt"|"description"/)
  assert.equal(f.submit({action:'preview',q:'额外参数'}).reason,'invalid')
  assert.equal(f.paints.length,0)
})

test('目录分页拒绝非法页，末页删空后夹到最后的有效页面',t=>{
  const f=fixture(t)
  for(const page of [null,'1',-1,0,1.1,NaN,2**54,true]) {
    for(const action of ['notes.list','paintings.list','materials.list','drafts.list']) {
      assert.equal(f.submit({action,page}).reason,'invalid')
    }
  }
  for(let i=0;i<7;i++)f.jot('第'+i+'幅素描')
  assert.equal(f.submit({action:'notes.list'}).items.length,7)
  const result=f.submit({action:'notes.list',page:200})
  assert.deepEqual([result.count,result.page,result.pages,result.items.length],[7,2,2,1])
  const [last]=result.items
  assert.ok(f.submit({action:'notes.remove',id:last.id,expectedVersion:last.version}).ok)
  const after=f.submit({action:'notes.list',page:2})
  assert.deepEqual([after.page,after.pages,after.items.length],[1,1,6])
})
