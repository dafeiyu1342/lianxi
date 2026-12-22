// node --test panel/test/studio-ui.mjs
// 真面板组件 + 内存 SQLite + 真创作接口。只模拟宿主鉴权、UI 事件和绘图服务，不发网络请求。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createStudio } from '../engine/src/core/studio.js'
import { createNotebook } from '../engine/src/memory/notebook.js'
import { createPaintings } from '../engine/src/memory/paintings.js'
import * as React from './mini-react.mjs'

const client = readFileSync(new URL('../client.js', import.meta.url),'utf8')
const samplePng = readFileSync(new URL('../../assets/icon-180.png',import.meta.url)).toString('base64')
const settle = () => new Promise(resolve => setImmediate(resolve))
const noop = () => {}
const flatten = el => !el || typeof el !== 'object' ? [] : [el, ...el.children.flatMap(flatten)]
const text = el => !el || typeof el !== 'object' ? String(el ?? '') : el.children.map(text).join(' ')

function fixture(test, { locale = 'zh', prefix = '/ui/', allowed = true, preview = false, main = false } = {}) {
  React.resetInstances()
  const store = new DatabaseSync(':memory:')
  const notebook = createNotebook({store}), paintings = createPaintings()
  const target = { enabled:true, protocol:'openai', model:'fixture-v1', endpoint:'https://art.invalid/secret-path', secret:'dummy' }
  const paints = [], requests = [], errors = [], polls = new Set()
  const studio = createStudio({store,notebook,paintings, setup:() => target,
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
  const config = { imageEnabled:true, imageProvider:'custom', imageProtocol:'openai', creativeNotesEnabled:true }
  async function fetch(url,options) {
    const body = JSON.parse(options.body || '{}')
    const req = {url,...options,body}
    requests.push(req)
    const path = prefix+'api/lianxi/'
    if (url === path+'models' && options.method === 'GET') return Response.json({ok:true,providers:[]})
    if (url === path+'config') {
      Object.assign(config,body.patch)
      return Response.json({ok:true,config,secret:{configured:false}})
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
      clock:{hour:14}, emotion:{dims:{}}, studio:allowed,
      notebook:{count:2,recent:[{title:'SNAPSHOT_PRIVATE',preview:'SNAPSHOT_PRIVATE'}]},
      paintings:{count:1,recent:[{url:'https://outside.invalid/blocked.png',prompt:'SNAPSHOT_PRIVATE'}]},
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
  render()
  status()
  test.after(() => assert.deepEqual(errors,[]))
  return {
    notebook,paintings,paints,target,requests,polls,dict,config,field,find,action,click,change,flush,tick,settings,status,navigated,
    requestsFor:action => requests.filter(r=>r.body.action===action),
    submit:body => studio.run(body),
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
  const saved = f.notebook.write(text,{book:'小记',title:'湖上',source:'lianxi'})
  f.notebook.write('月影',{book:'画稿',kind:'draft'})
  await f.page('vault')
  assert.equal(f.requests.length,0)
  await f.tab('notes')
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
  await f.use('edit')
  await f.change('text','改过的正文')
  await f.use('save')
  assert.deepEqual(f.requestsFor('notes.update').map(r=>r.body.patch),[{pinned:true},{favorite:true},{text:'改过的正文'}])
  assert.equal(f.notebook.read(saved.id).source,'lianxi')
  assert.equal(f.notebook.read(saved.id).kind,'note')
  await f.use('remove'); await f.confirm(false)
  assert.equal(f.requestsFor('notes.remove').length,0)
  await f.use('remove'); await f.confirm(true)
  assert.equal(f.requestsFor('notes.remove')[0].body.expectedVersion,4)
  assert.equal(f.notebook.read(saved.id),null)
})

test('未保存的内容在切页、收起和实时推送后保留。冲突提示后不覆盖远端内容', async t => {
  const f = fixture(t)
  await f.page('vault'); await f.tab('notes'); await f.use('new')
  await f.change('text','今日微风')
  await f.change('book','天气')
  await f.change('title','小满')
  await f.tab('draw'); await f.change('prompt','湖面')
  await f.use('close')
  f.status()
  await f.tab('notes')
  assert.equal(f.field('text').props.value,'今日微风')
  await f.use('cancel'); await f.confirm(false)
  assert.equal(f.field('book').props.value,'天气')
  await f.use('save')
  const create = f.requestsFor('notes.create')
  assert.equal(create.length,1)
  assert.match(create[0].body.requestId,/^[\w-]{16,80}$/)
  assert.equal(f.notebook.read('n1').title,'小满')
  await f.use('edit')
  await f.change('text','本机草稿')
  f.notebook.update('n1',{text:'远端已更改'},1)
  await f.use('save')
  assert.match(f.read(),/已在别处更改/)
  assert.equal(f.notebook.read('n1').text,'远端已更改')
  await f.page('vitals'); await f.page('vault')
  await f.tab('notes')
  assert.equal(f.field('text').props.value,'本机草稿')
  await f.tab('draw')
  assert.equal(f.field('prompt').props.value,'湖面')
})

test('本子和画稿可在本地转换与编辑，替换和真实绘图分别确认，旧确认和双击失效', async t => {
  const f = fixture(t)
  f.notebook.write('一只小猫',{kind:'draft',source:'lianxi'})
  f.notebook.write('桃树开花',{source:'owner'})
  await f.page('vault'); await f.tab('draw')
  await f.use('chooseDraft')
  assert.deepEqual(f.requests.at(-1).body,{action:'notes.list',kind:'draft'})
  assert.equal(f.find('studio-id','n2'),undefined)
  await f.select('n1')
  assert.equal(f.field('prompt').props.value,'一只小猫')
  await f.change('prompt','一只白猫')
  await f.use('chooseNote'); await f.select('n2')
  await f.confirm(false); await f.use('toDraw')
  assert.equal(f.field('prompt').props.value,'一只白猫')
  await f.use('saveDraft')
  assert.equal(f.notebook.read('n3').kind,'draft')
  assert.equal(f.notebook.read('n3').source,'owner')
  assert.equal(f.notebook.read('n3').text,'一只白猫')
  await f.use('review')
  assert.match(f.read(),/art\.invalid/)
  assert.doesNotMatch(f.read(),/secret-path/)
  const stale = f.find('confirm','accept').props.onClick
  await f.change('prompt','一片蓝色花海')
  stale()
  await f.flush()
  assert.equal(f.paints.length,0)
  await f.change('size','1024x1536')
  await f.use('review'); await f.confirm(false)
  assert.equal(f.requestsFor('paint.start').length,0)
  await f.use('review')
  const submit = f.find('confirm','accept').props.onClick
  submit(); submit(); await f.flush()
  const calls = f.requestsFor('paint.start')
  assert.equal(calls.length,1)
  assert.equal(calls[0].body.confirmed,true)
  assert.equal(calls[0].body.prompt,'一片蓝色花海')
  assert.equal(calls[0].body.size,'1024x1536')
  assert.equal(f.paints.length,1)
  assert.ok(f.find('studio-job','running'))
  await f.tick()
  assert.equal(f.paints.length,1)
  f.paints[0].resolve(f.paintings.add({prompt:'一片蓝色花海',b64:samplePng,requestId:f.paints[0].options.requestId}))
  await settle(); await f.tick()
  assert.ok(f.find('studio-job','succeeded'))
  await f.use('inspect')
  assert.ok(f.find('studio-art','p1'))
})

test('变更计费配置后要重新确认，通义长度限制、取消和失败都不重复发起任务', async t => {
  const f = fixture(t)
  await f.page('vault'); await f.tab('draw')
  await f.change('prompt','水彩雪景'); await f.use('review')
  Object.assign(f.target,{protocol:'dashscope',model:'fixture-v2'})
  await f.confirm(true)
  assert.equal(f.paints.length,0)
  assert.match(f.read(),/设置已变化/)
  assert.equal(f.field('prompt').props.value,'水彩雪景')
  await f.change('prompt','画'.repeat(801))
  assert.ok(f.action('review').props.disabled)
  await f.change('prompt','水彩雪景')
  await f.use('review')
  assert.match(f.read(),/fixture-v2/)
  await f.confirm(true)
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
  await f.use('review'); await f.confirm(true)
  f.paints[1].options.onError('', 'timeout')
  f.paints[1].resolve(null)
  await settle(); await f.tick()
  assert.match(f.read(),/超时/)
  assert.equal(f.polls.size,0)
  await f.use('close'); await f.tab('draw')
  assert.equal(f.paints.length,2)
})

test('提交后失去响应只查进度，收起时停轮询，完成后不能因重新打开而再绘', async t => {
  const f = fixture(t)
  await f.page('vault'); await f.tab('draw')
  await f.change('prompt','云朵')
  await f.use('review'); await f.confirm(true)
  f.intercept(req => { if (req.body.action === 'paint.status') throw Error('offline') })
  await f.tick()
  assert.ok(f.find('studio-job','unknown'))
  assert.equal(f.polls.size,0)
  assert.equal(f.field('prompt').props.value,'云朵')
  f.intercept(null)
  await f.use('check')
  assert.ok(f.find('studio-job','running'))
  await f.use('close')
  assert.equal(f.polls.size,0)
  const art=f.paintings.add({prompt:'云朵',b64:samplePng,requestId:f.paints[0].options.requestId})
  f.paints[0].resolve(art)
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

for (const prefix of ['/','/ui/']) test('画册只取本机图片，可放大、下载、标星、取提示词和确认删除 '+prefix, async t => {
  const f = fixture(t,{prefix})
  const local = f.paintings.add({prompt:'午后青石巷',b64:samplePng})
  const other = f.paintings.add({prompt:'早年的画',url:'https://outside.invalid/a-secret-token'})
  await f.page('vault'); await f.tab('gallery')
  const urls = () => f.nodes().map(el=>el.props.src || el.props.href).filter(Boolean)
  const src = prefix+'api/lianxi/painting?id='+local.id
  assert.deepEqual(urls().filter(s=>s.includes('/painting?')),[src])
  assert.ok(urls().every(s=>!s.includes('outside.invalid')))
  await f.select(other.id)
  assert.equal(f.action('download'),undefined)
  assert.match(f.read(),/不加载外部图片/)
  await f.use('back')
  await f.select(local.id)
  assert.match(f.read(),/仅本次运行/)
  assert.equal(f.action('download').props.href,src+'&download=1')
  assert.equal(f.action('download').props.download,true)
  await f.use('expand')
  assert.ok(f.nodes().some(n=>n.props.role==='dialog'))
  await f.use('collapse')
  await f.use('star')
  assert.equal(f.paintings.get(local.id).favorite,true)
  await f.use('reuse')
  assert.equal(f.field('prompt').props.value,'午后青石巷')
  assert.equal(f.paints.length,0)
  await f.tab('gallery'); await f.select(local.id)
  await f.use('remove'); await f.confirm(false)
  assert.ok(f.paintings.get(local.id))
  await f.use('remove'); await f.confirm(true)
  assert.equal(f.paintings.get(local.id),null)
  assert.equal(f.requestsFor('paintings.remove')[0].body.expectedVersion,2)
  assert.ok(f.paintings.get(other.id))
})

test('切页、权限失效及关闭后丢弃滞后数据，不在后台恢复正文或绘图确认', async t => {
  const f = fixture(t)
  const note = f.notebook.write('不应出现的秘密正文',{title:'测试'})
  await f.page('vault'); await f.tab('notes')
  let release
  f.intercept(req => req.body.action === 'notes.get' && new Promise(resolve => { release=resolve }))
  await f.select(note.id)
  const pending = f.requests.at(-1)
  await f.tab('draw')
  assert.equal(pending.signal.aborted,true)
  release()
  await f.flush()
  assert.ok(f.field('prompt'))
  assert.doesNotMatch(f.read(),/秘密正文/)
  await f.change('prompt','仅本窗可见的画稿'); await f.use('review')
  const accept = f.find('confirm','accept').props.onClick
  f.status({studio:false})
  accept()
  await f.flush()
  assert.equal(f.paints.length,0)
  f.status({studio:true})
  await f.tab('draw')
  assert.equal(f.field('prompt').props.value,'')
  f.intercept(() => new Promise(resolve => {release=resolve}))
  await f.tab('notes'); await f.use('close')
  release()
  await f.flush()
  assert.doesNotMatch(f.read(),/秘密正文/)
  assert.equal(f.find('studio-id',note.id),undefined)
})

test('英文界面与画图协议、私聊记事开关可用，禁止访问时收回当前内容', async t => {
  const f = fixture(t,{locale:'en'})
  for (const key of Object.keys(f.dict.zh).filter(key => key.startsWith('studio.'))) {
    assert.ok(f.dict.en[key],key)
  }
  await f.page('vault'); await f.tab('draw')
  assert.match(f.read(),/Review drawing/)
  f.intercept(() => ({ok:false,reason:'forbidden'}))
  await f.tab('notes')
  assert.equal(f.find('studio-tab','notes'),undefined)
  assert.match(f.read(),/Only the owner/)
  const findSetting = async label => flatten(await f.settings()).find(el=>el.props['aria-label']===label)
  const protocol = await findSetting('API protocol')
  assert.deepEqual(protocol.children.map(el=>el.props.value),['openai','dashscope'])
  protocol.props.onChange({target:{value:'dashscope'}})
  await settle()
  const creative = await findSetting('Let Lianxi write notes and art drafts')
  creative.props.onClick()
  await settle()
  assert.equal(f.config.imageProtocol,'dashscope')
  assert.equal(f.config.creativeNotesEnabled,false)
  assert.equal(f.config.imageEnabled,true)
  assert.equal(f.paints.length,0)
})

test('保存画稿失败保留正文，可继续编辑。关掉画图也能保存，本地草稿不会触发收费', async t => {
  const f = fixture(t)
  f.target.enabled=false
  await f.page('vault'); await f.tab('draw')
  await f.change('prompt','红叶')
  assert.equal(f.action('review').props.disabled,true)
  f.intercept(req => req.body.action==='notes.create' && {ok:false,reason:'storage'})
  await f.use('saveDraft')
  assert.match(f.read(),/本地存储/)
  assert.equal(f.field('prompt').props.value,'红叶')
  await f.use('saveDraft')
  const [a,b] = f.requestsFor('notes.create')
  assert.equal(a.body.requestId,b.body.requestId)
  f.intercept(null)
  await f.change('prompt','红叶与白云')
  await f.use('saveDraft')
  assert.notEqual(f.requests.at(-1).body.requestId,b.body.requestId)
  assert.equal(f.notebook.read('n1').text,'红叶与白云')
  assert.equal(f.find('studio-dirty',true),undefined)
  assert.equal(f.paints.length,0)
})

test('有修改才拦截主导航。内页切换和阅读不提示，取消离开仍可编辑', async t => {
  const f = fixture(t,{main:true})
  const go = name => f.click(f.nodes().find(el => el.props['data-view'] === name))
  await f.page('vault'); await f.tab('notes')
  await f.use('new'); await f.change('text','勿忘小岛')
  await f.page('brain')
  assert.equal(f.find('confirm','accept'),undefined)
  await go('settings')
  assert.equal(f.navigated.length,0)
  assert.match(f.read(),/未保存的草稿/)
  await f.confirm(false); await f.page('vault'); await f.tab('notes')
  assert.equal(f.field('text').props.value,'勿忘小岛')
  await f.use('save')
  await f.use('useNote')
  await go('work')
  assert.equal(f.find('confirm','accept'),undefined)
  assert.deepEqual(f.navigated,['@local/lianxi-panel#nav-work'])
  await f.change('prompt','有更新的画稿')
  await go('settings'); await f.confirm(true)
  assert.deepEqual(f.navigated,['@local/lianxi-panel#nav-work','@local/lianxi-panel#nav-settings'])
})

test('提交绘制后即使应答丢失，也不会重投或发送新的请求编号', async t => {
  const f = fixture(t)
  await f.page('vault'); await f.tab('draw')
  await f.change('prompt','岸边日光')
  f.intercept(req => {
    if (req.body.action==='paint.start') {
      f.submit(req.body)
      throw Error('lost reply')
    }
  })
  await f.use('review'); await f.confirm(true)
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
  await f.page('vault'); await f.tab('draw')
  await f.change('prompt','云海')
  f.intercept(req => {
    if (req.body.action==='paint.start') {
      f.submit(req.body)
      return Response.json({ok:false},{status:502})
    }
    if (req.body.action==='paintings.list') throw Error('offline')
  })
  await f.use('review'); await f.confirm(true)
  assert.ok(f.find('studio-job','unknown'))
  await f.use('close'); await f.tab('draw')
  assert.ok(f.action('review').props.disabled)
  assert.equal(f.field('prompt').props.value,'云海')
  await f.use('check')
  assert.ok(f.find('studio-job','running'))
  f.intercept(req => req.body.action==='paintings.list' && {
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
