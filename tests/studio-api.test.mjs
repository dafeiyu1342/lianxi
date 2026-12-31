import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../panel/src/index.js'
import { createBrain } from '../engine/src/core/brain.js'
import { openStore } from '../engine/src/core/store.js'
import { createStudio } from '../engine/src/core/studio.js'
import { createNotebook } from '../engine/src/memory/notebook.js'
import { createPaintings, MAX_PAINTINGS } from '../engine/src/memory/paintings.js'
import { registerJot } from '../panel/src/jot.js'
import { registerDraw } from '../panel/src/draw.js'
import { BRUSHES, PALETTES, PAPERS } from '../engine/src/artist/plan.js'
import { invokeJson, invokeRoute, TEST_OWNER } from '../panel/test/mock-http.mjs'

// 只在临时目录活动，不加载用户配置、凭据或模型。
const image=readFileSync(new URL('../assets/icon-180.png',import.meta.url))
const pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const member={principal:{kind:'member'},signal:new AbortController().signal}
const cancelled={principal:{kind:'owner'},signal:AbortSignal.abort()}
const forbiddenPeers=[null,{},member,cancelled]
const engineRoot=fileURLToPath(new URL('../engine/',import.meta.url))
function folder(t) {
  const dir=mkdtempSync(join(tmpdir(),'lianxi-studio-http-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  writeFileSync(join(dir,'config.json'),JSON.stringify({
    modelEnabled:false,backupEnabled:false,embedMode:'off',sleepEnabled:false,speakEnabled:false,
  }))
  return dir
}
async function host(t,{withDraft=false,withOriginal=false,withArchivedNote=false}={}) {
  const dataRoot=folder(t)
  const artistKey=Symbol('storage-fixture')
  const images=createPaintings({dir:join(dataRoot,'paintings'),artistKey})
  const sample=images.add({prompt:'画册专用内容',b64:image.toString('base64')})
  const remote=images.add({prompt:'仅链接',url:'https://media.example.com/private?signature=private-marker'})
  const imported=images.add({prompt:'历史上传专用内容',imported:true,requestId:randomUUID(),b64:image.toString('base64')})
  // 图像与文件侧标记均合法，但没有引擎签发的创作回执，不能仅凭字段认定作者。
  const orphan=images.add({prompt:'无回执专用内容',requestId:randomUUID(),b64:image.toString('base64'),
    artist:{medium:'local',title:'无回执标题',description:'无回执描述'}},artistKey)
  assert.equal(orphan.artist.medium,'local')
  if (withArchivedNote) {
    const store=openStore(dataRoot)
    try {
      const written=createNotebook({store,artistKey}).write('本子专用内容',{title:'标题专用内容'})
      assert.equal(written.id,'n1')
    } finally { store.close() }
  }
  if (withOriginal) {
    // 相同的测试图走可信画笔通道，验证重启后只有对应编号的创作回执生效。
    const store=openStore(dataRoot)
    const notebook=createNotebook({store,artistKey})
    const studio=createStudio({store,notebook,paintings:images,artistKey})
    try {
      const artist={medium:'local',title:'桥下的锦鲤',description:'水面倒映着三朵荷花'}
      assert.ok(studio.saveLocal(artist,image,artistKey).ok)
    } finally { studio.close(); store.close() }
  }
  if (withDraft) {
    const brain=createBrain({dataRoot,paintFetch(){assert.fail('不应提交绘图')}})
    try {
      await brain.receive({payload:'晚上好',windowId:'rain',eventId:randomUUID()})
      assert.equal(brain.jotIdea('rain',{kind:'draft',title:'桥上的月光',text:'画稿专用内容'}),'saved')
      brain.endTurn('rain')
    } finally {
      brain.studio.close()
      brain.store.close()
    }
  }
  const effects=[], routes=new Map(),tools=new Map()
  await apply({
    webServer:{register(route){routes.set(route.path,route); return ()=>routes.delete(route.path)}},
    tools:{register(tool){tools.set(tool.name,tool);return ()=>tools.delete(tool.name)}},
    effect(fn){const dispose=fn(); if (dispose) effects.push(dispose)},
    on(){return ()=>{}}, agents:{list:()=>[]},
  },{engineRoot,dataRoot})
  t.after(async()=>{
    for (const off of effects.reverse()) await off()
    assert.equal(tools.size,0)
    assert.equal(routes.size,0)
  })
  const api='/api/lianxi/'
  const local='http://127.0.0.1'+api
  const call=(name,init={},peer=TEST_OWNER)=>invokeJson(routes.get(api+name),new Request(local+name,init),peer)
  const post=(body,peer=TEST_OWNER,headers={})=>call('studio',{method:'POST',
    headers:{'content-type':'application/json','x-role':'owner',...headers},body:JSON.stringify(body)},peer)
  const read=(query,peer=TEST_OWNER,headers={},method='GET')=>invokeRoute(routes.get(api+'painting'),
    new Request(local+'painting?'+query,{headers,method}),peer)
  return {post,call,read,tools,sample,remote,imported,orphan,routes,dataRoot}
}

test('巡检发现异常记录，仅向所有者返回序号和检查时间，不透露正文和目录',async t=>{
  const {call,dataRoot}=await host(t,{withDraft:true})
  const db=openStore(dataRoot)
  const {id}=db.prepare('SELECT id FROM audit_log ORDER BY id LIMIT 1').get()
  db.prepare('UPDATE audit_log SET payload=? WHERE id=?').run('private-ops-sentinel',id)
  db.close()
  for (const peer of forbiddenPeers) assert.equal((await call('ops',{},peer)).status,403)
  assert.equal((await call('ops',{headers:{origin:'https://other.invalid'}})).status,403)
  const report=await call('ops')
  assert.equal(report.status,200)
  assert.equal(report.body.audit.ok,false)
  assert.equal(report.body.audit.firstBadId,id)
  assert.ok(!JSON.stringify(report.body).includes(dataRoot))
  assert.doesNotMatch(JSON.stringify(report.body),/private-ops-sentinel|payload|record_hash/)
  assert.deepEqual((await call('status')).body.status.opsHealth.audit,report.body.audit)
  assert.ok(!Object.hasOwn((await call('status',{},member)).body.status,'opsHealth'))
})

test('按日诊断只限同源所有者读取和清理，清理后保留既有回执和审计', async t=>{
  const {call}=await host(t,{withDraft:true})
  const path='ops/diagnostics'
  const clear={method:'POST',headers:{'content-type':'application/json'},body:'{"action":"clear"}'}
  for (const peer of forbiddenPeers) {
    assert.equal((await call(path,{},peer)).status,403)
    assert.equal((await call(path,clear,peer)).status,403)
  }
  assert.equal((await call(path,{headers:{origin:'https://elsewhere.invalid'}})).status,403)
  assert.equal((await call(path,{...clear,headers:{...clear.headers,'sec-fetch-site':'cross-site'}})).status,403)
  assert.equal((await call(path,{method:'DELETE'})).status,405)
  assert.equal((await call(path,{...clear,body:'{"action":"clear","extra":true}'})).status,400)
  assert.equal((await call(path,{...clear,headers:{}})).status,415)
  const before=(await call('ops')).body
  assert.deepEqual((await call(path)).body.diagnostics,before.diagnostics)
  assert.equal(before.diagnostics.days[0].judge.disabled,1)
  assert.doesNotMatch(JSON.stringify(before.diagnostics),/晚上好|rain|画稿|[0-9]{11}/)
  assert.deepEqual((await call(path,clear)).body.diagnostics.days[0].judge,{})
  assert.equal((await call('ops')).body.audit.checked,before.audit.checked)
  assert.equal((await call('status')).body.status.diagnostics,undefined)
})

test('目录和本地图鉴权独立于状态页。正文不从状态泄露，旧链接绝不转交浏览器',async t=>{
  const {post,read,call,remote,sample,imported,orphan}=await host(t,{withArchivedNote:true})
  assert.equal((await call('status')).body.status.studio,true)
  assert.ok(!Object.hasOwn((await call('status',{},member)).body.status,'studio'))
  for (const peer of forbiddenPeers) {
    assert.equal((await post({action:'notes.list'},peer)).status,403)
    assert.equal((await post({action:'paintings.list'},peer)).status,403)
    assert.equal((await read('id='+sample.id,peer)).status,403)
    assert.equal((await post({action:'materials.list'},peer)).status,403)
    assert.equal((await post({action:'materials.get',id:sample.id},peer)).status,403)
    assert.equal((await post({action:'materials.remove',id:sample.id,expectedVersion:1},peer)).status,403)
    assert.equal((await read('id='+sample.id+'&legacy=1',peer)).status,403)
  }
  const body={action:'notes.create',requestId:randomUUID(),title:'标题专用内容',text:'本子专用内容'}
  assert.equal((await post(body,TEST_OWNER,{origin:'https://other.example.com'})).status,403)
  assert.equal((await post(body,TEST_OWNER,{'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await post(body,TEST_OWNER,{'content-type':'text/plain'})).status,415)
  assert.equal((await call('studio')).status,405)
  assert.equal((await post({...body,source:'lianxi'})).status,400)
  assert.equal((await post({...body,windowId:'self'})).status,400)
  for (const kind of ['draft','painting','']) assert.equal((await post({...body,kind})).status,400)
  assert.equal((await post(body)).status,400)
  const saved=await post({action:'notes.get',id:'n1'})
  assert.equal(saved.status,200)
  assert.equal(saved.body.note.kind,'note')
  assert.equal(saved.body.note.source,'owner')
  assert.equal((await post({...body,text:'换个正文仍不能代写'})).status,400)
  assert.equal((await post({action:'drafts.get',id:saved.body.note.id})).status,403)
  const notes=(await post({action:'notes.list'})).body
  assert.equal(notes.total,1)
  assert.ok(!Object.hasOwn(notes.items[0],'text'))
  assert.equal((await post({action:'notes.get',id:saved.body.note.id})).body.note.text,body.text)
  for (const peer of [TEST_OWNER,member]) {
    const frame=(await call('status',{},peer)).body.status
    assert.equal(frame.notebook.count,1)
    assert.equal(frame.paintings.count,0)
    assert.deepEqual(frame.paintings.recent,[])
    if (peer===TEST_OWNER) {
      assert.equal(frame.paintings.legacy,4)
      assert.equal(frame.paintings.drafts,0)
    } else {
      assert.ok(!Object.hasOwn(frame.paintings,'legacy') && !Object.hasOwn(frame.paintings,'drafts'))
    }
    assert.doesNotMatch(JSON.stringify(frame),/专用内容|private-marker|media\.example|仅链接|无回执/)
  }
  const gallery=(await post({action:'paintings.list'})).body
  assert.equal(gallery.total,0)
  assert.deepEqual(gallery.items,[])
  const materials=(await post({action:'materials.list'})).body
  assert.deepEqual(materials.items.map(x=>x.id).sort(),[sample.id,remote.id,imported.id,orphan.id].sort())
  assert.doesNotMatch(JSON.stringify([gallery,materials]),/private-marker|media\.example|"url"|"b64"|"artist"|"hash"|"artistBinding"/)
  assert.ok(!materials.items.some(p=>Object.hasOwn(p,'prompt')))
  for (const {id} of [sample,remote,imported,orphan]) {
    assert.equal((await post({action:'paintings.get',id})).status,404)
    assert.equal((await read('id='+id)).status,404)
  }
  const details=(await post({action:'materials.get',id:remote.id})).body.painting
  assert.equal(details.local,false)
  assert.equal(details.prompt,'仅链接')
  assert.doesNotMatch(JSON.stringify(details),/private-marker|media\.example/)
  assert.equal((await read('id='+remote.id+'&legacy=1')).status,404)
  assert.equal((await post({action:'notes.remove',id:saved.body.note.id,expectedVersion:1})).status,200)
  assert.equal((await post({action:'notes.get',id:saved.body.note.id})).status,404)
  assert.equal((await post({action:'notes.list'})).body.total,0)
  assert.equal((await post({...body,requestId:randomUUID(),kind:'note'})).status,400)
})

test('请鲢汐动笔只接受同源所有者明确确认的请求编号，正文不能代填',async t=>{
  const {post}=await host(t)
  const body={action:'notes.compose',requestId:randomUUID(),confirmed:true}
  for (const peer of forbiddenPeers) assert.equal((await post(body,peer)).status,403)
  assert.equal((await post(body,TEST_OWNER,{origin:'https://other.example.com'})).status,403)
  for (const extra of [{text:'代写'},{title:'指定'},{prompt:'正文'},{confirmed:false},{requestId:'no'},{confirmed:undefined}]) {
    assert.equal((await post({...body,...extra})).status,400)
  }
  const reply=await post(body)
  assert.equal(reply.status,409)
  assert.ok(['not-connected','disabled','busy'].includes(reply.body.reason))
  assert.equal((await post({action:'notes.list'})).body.total,0)
})

test('原图和下载只提供已校验的本机字节。重复参数、外站、未授权和旧版本删除均拒绝',async t=>{
  const {read,post,sample}=await host(t)
  const id=sample.id
  for (const q of ['','id=..%2Ffile','path=p1','id=p1&id=p2','id=p1&download=2',
    'id=p1&download=1&download=1','id=p1&name=x','id=p1.png','id=01','id=p1&url=https://other.example.com',
    'id=p1&legacy=0','id=p1&legacy=01','id=p1&legacy=1&legacy=1','id=p1&legacy=1&path=../file']) {
    assert.equal((await read(q)).status,400,q)
  }
  assert.equal((await read('id='+id,TEST_OWNER,{},'POST')).status,405)
  assert.equal((await read('id='+id,TEST_OWNER,{origin:'https://other.example.com'})).status,403)
  assert.equal((await read('id='+id,TEST_OWNER,{'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await read('id='+id+'&legacy=1',TEST_OWNER,{origin:'https://other.example.com'})).status,403)
  assert.equal((await read('id='+id+'&legacy=1',TEST_OWNER,{'sec-fetch-site':'cross-site'})).status,403)
  for (const download of [true,false]) {
    const query='id='+id+(download?'&download=1':'')
    assert.equal((await read(query)).status,404)
    const res=await read(query+'&legacy=1')
    assert.equal(res.status,200)
    assert.equal(res.headers.get('content-type'),'image/png')
    assert.equal(res.headers.get('cross-origin-resource-policy'),'same-origin')
    assert.match(res.headers.get('cache-control'),/no-store/)
    assert.equal(res.headers.get('x-content-type-options'),'nosniff')
    assert.equal(res.headers.get('content-disposition'),(download?'attachment':'inline')+'; filename="lianxi-'+id+'.png"')
    assert.ok(image.equals(Buffer.from(await res.arrayBuffer())))
  }
  assert.equal((await post({action:'paintings.favorite',id,expectedVersion:1,favorite:true})).status,404)
  assert.equal((await post({action:'paintings.remove',id,expectedVersion:1})).status,404)
  assert.equal((await post({action:'materials.remove',id,expectedVersion:2})).status,409)
  assert.equal((await read('id='+id+'&legacy=1')).status,200)
  assert.equal((await post({action:'materials.remove',id,expectedVersion:1})).status,200)
  assert.equal((await read('id='+id+'&legacy=1')).status,404)
  assert.equal((await post({action:'materials.get',id})).status,404)
})

test('重启后只把有独立回执的图列为鲢汐作品，历史资料无法反向访问、删除或复用同图回执',async t=>{
  const {post,call,read}=await host(t,{withOriginal:true})
  const gallery=(await post({action:'paintings.list'})).body
  assert.equal(gallery.total,1)
  const [{id,source,title,medium}]=gallery.items
  assert.deepEqual({source,title,medium},{source:'lianxi',title:'桥下的锦鲤',medium:'local'})
  assert.doesNotMatch(JSON.stringify(gallery),/"requestId"|"hash"|"artistBinding"|"prompt"|"description"/)
  const status=(await call('status')).body.status
  assert.equal(status.paintings.count,1)
  assert.equal(status.paintings.legacy,4)
  assert.deepEqual(status.paintings.recent,[])
  assert.doesNotMatch(JSON.stringify(status),/桥下的锦鲤|水面倒映/)
  const shared=(await call('status',{},member)).body.status
  assert.deepEqual(shared.paintings,{count:1,recent:[]})
  for (const peer of forbiddenPeers) {
    assert.equal((await post({action:'paintings.get',id},peer)).status,403)
    assert.equal((await post({action:'paintings.favorite',favorite:true,id,expectedVersion:1},peer)).status,403)
    assert.equal((await post({action:'paintings.remove',id,expectedVersion:1},peer)).status,403)
    assert.equal((await read('id='+id+'&download=1',peer)).status,403)
  }
  assert.equal((await post({action:'materials.get',id})).status,404)
  assert.equal((await post({action:'materials.remove',id,expectedVersion:1})).status,404)
  assert.equal((await read('id='+id+'&legacy=1')).status,404)
  assert.equal((await post({action:'paintings.get',id})).body.painting.description,'水面倒映着三朵荷花')
  const copy=await read('id='+id+'&download=1')
  assert.equal(copy.status,200)
  assert.deepEqual(Buffer.from(await copy.arrayBuffer()),image)
  const star=await post({action:'paintings.favorite',id,expectedVersion:1,favorite:true})
  assert.equal(star.body.painting.version,2)
  assert.equal(star.body.painting.source,'lianxi')
  assert.equal((await post({action:'paintings.remove',id,expectedVersion:1})).status,409)
  assert.equal((await post({action:'paintings.remove',id,expectedVersion:2})).status,200)
  assert.equal((await read('id='+id)).status,404)
  assert.equal((await post({action:'materials.list'})).body.total,4)
  assert.equal((await post({action:'paintings.list'})).body.total,0)
})

test('历史资料已达作品上限却没有独立创作回执时，新作品仍能落盘且不清理旧图',t=>{
  const dataRoot=folder(t), dir=join(dataRoot,'paintings'), artistKey=Symbol('artist')
  const artist={medium:'local',title:'莲花池',description:'水边小景'}
  const old=createPaintings({dir,artistKey})
  for (let i=0;i<MAX_PAINTINGS;i++) old.add({requestId:randomUUID(),artist,b64:pixel},artistKey)
  const store=openStore(dataRoot), notebook=createNotebook({store,artistKey})
  const studio=createStudio({store,notebook,paintings:createPaintings({dir,artistKey}),artistKey})
  try {
    assert.equal(studio.counts().legacy,MAX_PAINTINGS)
    const result=studio.saveLocal(artist,image,artistKey)
    assert.equal(result.persisted,true)
    assert.equal(studio.counts().count,1)
    const restored=createPaintings({dir,artistKey})
    assert.equal(restored.count(),MAX_PAINTINGS+1)
    assert.deepEqual(restored.read(result.id).bytes,image)
  } finally { studio.close(); store.close() }
})

test('工作室按有效创作回执限额，删除后腾出名额且新作品不复用旧编号',t=>{
  const store=openStore(folder(t)), artistKey=Symbol('artist')
  const notebook=createNotebook({store,artistKey})
  let serviceCalls=0
  const studio=createStudio({store,notebook,paintings:createPaintings({artistKey}),artistKey,
    setup:()=>({enabled:true,endpoint:'https://image.example.invalid',protocol:'openai',model:'fixture',secret:'fixture'}),
    paint(){serviceCalls++; throw Error('画册满额时不应提交')},
  })
  const artist={medium:'local',title:'荷塘',description:'池边的风'}
  const draw=()=>studio.saveLocal(artist,Buffer.from(pixel,'base64'),artistKey)
  try {
    const first=draw()
    for (let i=1;i<MAX_PAINTINGS;i++) assert.ok(draw().ok)
    assert.equal(draw().reason,'capacity')
    assert.equal(studio.hasRoom(),false)
    assert.ok(studio.jot({kind:'draft',book:'画稿',text:'薄雾掠过池塘'},randomUUID(),artistKey).ok)
    const [pending]=studio.run({action:'drafts.list'}).items
    const {draft,ready,configToken}=studio.run({action:'drafts.get',id:pending.id})
    assert.equal(ready,true)
    const requestId=randomUUID()
    assert.deepEqual(studio.run({action:'paint.start',draftId:draft.id,expectedVersion:draft.version,
      confirmed:true,configToken,requestId}),{ok:false,reason:'capacity'})
    assert.equal(serviceCalls,0)
    assert.equal(studio.run({action:'paint.status',requestId}).reason,'not-found')
    assert.ok(studio.run({action:'paintings.remove',id:first.id,expectedVersion:1}).ok)
    assert.equal(studio.hasRoom(),true)
    const last=draw()
    assert.ok(last.ok && last.id!==first.id)
    assert.equal(studio.counts().count,MAX_PAINTINGS)
  } finally { studio.close(); store.close() }
})

test('作品原图被换掉后立即撤下署名，原画册及历史资料都不能下载被换过的字节',async t=>{
  const {post,call,read,dataRoot}=await host(t,{withOriginal:true})
  const [{id}]=(await post({action:'paintings.list'})).body.items
  const file=join(dataRoot,'paintings',id+'.png')
  const changed=Buffer.from(image)
  changed[45]^=1
  writeFileSync(file,changed)
  assert.equal((await post({action:'paintings.list'})).body.total,0)
  assert.equal((await call('status')).body.status.paintings.count,0)
  assert.equal((await post({action:'paintings.get',id})).status,404)
  const legacy=(await post({action:'materials.get',id})).body.painting
  assert.equal(legacy.id,id)
  assert.doesNotMatch(JSON.stringify(legacy),/"source"|"artist"|"medium"|"requestId"|"hash"/)
  for (const mode of ['','&legacy=1']) assert.equal((await read('id='+id+mode+'&download=1')).status,404)
  writeFileSync(file,image)
  assert.equal((await post({action:'paintings.get',id})).body.painting.source,'lianxi')
})

test('聊天只追加自己的想法和画稿，重复调用不重复记，群聊、过期窗口和查档轮次不能写',async t=>{
  const dataRoot=folder(t)
  let fetches=0, tool
  const brain=createBrain({dataRoot,paintFetch:()=>{fetches++;throw Error('不应画图')}})
  t.after(()=>brain.store.close())
  registerJot({tools:{register(t){tool=t}}},brain)
  assert.equal(tool.name,'lianxi_jot')
  assert.match(tool.description,/no direct generation, read, edit, or delete/)
  assert.match(tool.description,/Never include private chat text/)
  assert.match(tool.parameters.properties.text.description,/note \(1-2000 chars\).*draft \(1-4000 chars\)/)
  assert.deepEqual(tool.parameters.required,['kind','text'])
  assert.match(tool.parameters.properties.title.description,/1-80 chars/)
  const draft={kind:'draft',title:'夜色',text:'满天繁星与城墙上的树影'}
  const exec=(args,sid='rain',signal)=>tool.execute(args,{agent:{session:{id:sid}},signal})
  const say=(payload,windowId='rain')=>brain.receive({payload,windowId,eventId:randomUUID()})
  assert.equal(await exec(draft),'Unavailable')
  await say('晚上好')
  assert.equal(await exec(draft,'other'),'Unavailable')
  assert.equal(await exec(draft,'rain',AbortSignal.abort()),'Unavailable')
  for (const args of [{...draft,windowId:'other'},{...draft,confirmed:true},{kind:'draft',text:''},
    {kind:'delete',id:'n1'},{kind:'draw',text:'直接画吧'},{...draft,source:'owner'},
    {kind:'note',text:'字'.repeat(2001)},{kind:'draft',text:'字'.repeat(4001)}]) {
    assert.equal(await exec(args),'Invalid entry')
  }
  assert.match(await exec(draft),/No image request was sent/)
  assert.match(await exec(draft),/No image request was sent/)
  assert.match(await exec({...draft,text:'同轮第二份'}),/Already/)
  assert.match(await exec({kind:'note',text:'一想到路灯就想起暖黄色的星光。'}),/note saved/)
  assert.equal(brain.notebook.count(),2)
  assert.equal(brain.notebook.list({kind:'draft'})[0].source,'lianxi')
  assert.equal(brain.notebook.list({kind:'note'})[0].source,'lianxi')
  brain.endTurn('rain')
  assert.equal(await exec(draft),'Unavailable')
  await say('晚霞刚散')
  assert.match(await exec({kind:'note',text:'字'.repeat(2000)}),/note saved/)
  assert.match(await exec({kind:'draft',text:'字'.repeat(4000)}),/No image request was sent/)
  brain.endTurn('rain')
  await say('看看天空','onebot-group-test')
  assert.equal(await exec(draft,'onebot-group-test'),'Unavailable')
  await say('翻档案：那年星空')
  assert.equal(await exec(draft),'Unavailable')
  assert.doesNotMatch(brain.cognition.renderBrief({windowId:'rain',message:'繁星'}),/城墙/)
  assert.equal(brain.notebook.count(),4)
  assert.equal(fetches,0)
})

test('旧上传路由已移除。上传资料和无回执图片可查看、下载、移除，不能冒充鲢汐作品',async t=>{
  const {post,call,read,routes,imported,orphan}=await host(t)
  assert.equal(routes.has('/api/lianxi/painting-import'),false)
  const payload={requestId:randomUUID(),confirmed:true,prompt:'花冠',b64:image.toString('base64')}
  for (const action of ['painting-import','paintings.import','materials.import','paintings.create']) {
    assert.equal((await post({action,...payload})).status,400)
  }
  for (const p of [imported,orphan]) {
    const current=(await post({action:'materials.get',id:p.id})).body.painting
    assert.equal(current.id,p.id)
    assert.equal(current.local,true)
    assert.doesNotMatch(JSON.stringify(current),/"artist"|"artistBinding"|"requestId"|"hash"|"url"|"b64"/)
    assert.equal((await read('id='+p.id+'&download=1')).status,404)
    const copy=await read('id='+p.id+'&legacy=1&download=1')
    assert.equal(copy.status,200)
    assert.deepEqual(Buffer.from(await copy.arrayBuffer()),image)
    assert.equal((await post({action:'materials.remove',id:p.id,expectedVersion:p.version})).status,200)
    assert.equal((await post({action:'materials.remove',id:p.id,expectedVersion:p.version})).status,404)
    assert.equal((await read('id='+p.id+'&legacy=1')).status,404)
  }
  assert.equal((await post({action:'materials.list'})).body.items.length,2)
  assert.equal((await post({action:'paintings.list'})).body.total,0)
  assert.equal((await call('status')).body.status.paintings.legacy,2)
})

test('当前私聊提交的画稿只供审阅，所有者不能改正文、篡改来源或借收藏混入改写',async t=>{
  const {post,call}=await host(t,{withDraft:true})
  const notes=await post({action:'notes.list',kind:'draft'})
  assert.equal(notes.status,200)
  assert.equal(notes.body.items.length,1)
  const {id,version}=notes.body.items[0]
  const fetchNote=async()=> (await post({action:'notes.get',id})).body.note
  const old=await fetchNote()
  assert.equal(old.source,'lianxi')
  assert.equal(old.kind,'draft')
  assert.equal(old.text,'画稿专用内容')
  const status=(await call('status')).body.status
  assert.equal(status.paintings.drafts,1)
  assert.equal(status.paintings.count,0)
  assert.doesNotMatch(JSON.stringify(status),/桥上的月光|画稿专用内容/)
  const {configToken,draft}=(await post({action:'drafts.get',id})).body
  assert.equal(draft.text,old.text)
  const approval={action:'paint.start',draftId:id,expectedVersion:version,configToken,requestId:randomUUID(),confirmed:true}
  for (const peer of forbiddenPeers) {
    for (const body of [{action:'drafts.list'},{action:'drafts.get',id},approval,
      {action:'paint.status',requestId:approval.requestId},{action:'paint.cancel',requestId:approval.requestId}]) {
      assert.equal((await post(body,peer)).status,403)
    }
  }
  for (const forged of [{prompt:'改成另一幅'},{size:'1024x1024'},{source:'lianxi'},
    {confirmed:false},{artist:{medium:'local'}},{b64:image.toString('base64')}]) {
    assert.equal((await post({...approval,...forged})).status,400)
  }
  for (const patch of [{text:'替换正文'},{book:'另一个本子'},{title:'重写题目'},{favorite:true,text:'夹带修改'}]) {
    const altered=await post({action:'notes.update',id,expectedVersion:version,patch})
    assert.equal(altered.status,409)
    assert.equal(altered.body.reason,'read-only')
    assert.deepEqual(await fetchNote(),old)
  }
  for (const patch of [{source:'owner'},{kind:'note'}]) {
    assert.equal((await post({action:'notes.update',id,expectedVersion:version,patch})).status,400)
  }
  const star=await post({action:'notes.update',id,expectedVersion:version,patch:{favorite:true}})
  assert.equal(star.status,200)
  assert.equal(star.body.note.favorite,true)
  assert.equal(star.body.note.version,version+1)
  assert.equal(star.body.note.text,old.text)
  assert.equal(star.body.note.source,'lianxi')
  const stale=await post(approval)
  assert.equal(stale.status,409)
  assert.equal(stale.body.reason,'draft-changed')
  assert.equal((await call('status')).body.status.paintings.drafts,1)
})

for(const blocked of [false,true]) test('本地画作回执区分持久保存与临时可取，同一轮只画一次，目录受阻='+blocked,async t=>{
  const dataRoot=folder(t)
  const album=join(dataRoot,'paintings')
  if (blocked) writeFileSync(album,'blocked') // 不依赖当前进程能否绕过只读权限。
  let calls=0
  const open=()=>createBrain({dataRoot,paintFetch(){calls++;throw Error('本地画笔不能调用外部服务')}})
  let brain=open()
  try {
    const tool=registerDraw({tools:{register:entry=>entry}},brain)
    const windowId='local-scene'
    await brain.receive({windowId,payload:'今晚有月亮',judged:{feelings:{}},meaning:new Map()})
    const plan={title:'荷塘',description:'湖面月光',palette:'jade',paper:'square',layers:[{brush:'moon',x:50,y:25,size:12}]}
    const draw=()=>tool.execute(plan,{agent:{session:{id:windowId}}})
    const result=await draw()
    assert.equal(result,blocked?'Temporary artwork. Download it from the gallery before restart.':'Local artwork saved.')
    assert.equal(await draw(),'Already drawn this turn')
    const {items}=brain.studio.run({action:'paintings.list'})
    assert.equal(items.length,1)
    const [{id,persisted}]=items
    assert.equal(persisted,!blocked)
    assert.equal(brain.studio.run({action:'paintings.get',id}).painting.persisted,!blocked)
    const original=brain.studio.image(id)
    assert.equal(original.mime,'image/png')
    assert.ok(original.bytes.length)
    brain.studio.close()
    brain.store.close()
    if (blocked) rmSync(album)
    brain=open()
    assert.equal(brain.studio.counts().count,blocked?0:1)
    assert.deepEqual(brain.studio.image(id),blocked?null:original)
    assert.equal(calls,0)
  } finally {
    brain.studio.close()
    brain.store.close()
  }
})

test('registerDraw：Schema 与 plan.js 对齐，未挂载/禁用/中止/无会话均守门返回 null 或 Unavailable',async()=>{
  // 未挂载 drawOwn 时必须返回 null
  assert.equal(registerDraw({tools:{register(){throw Error('不应注册')}}}, {config:{}}),null)
  assert.equal(registerDraw({}, {config:{}, drawOwn:async()=>'drawn'}),null)

  let tool, calls=0, nextState='drawn'
  const brain={
    config:{engineEnabled:true, localDrawingEnabled:true},
    async drawOwn(id,args,signal){
      calls++
      if (nextState==='throw') throw Error('internal-error')
      return nextState
    },
  }
  registerDraw({tools:{register(t){tool=t; return ()=>null}}}, brain)
  assert.equal(tool.name,'lianxi_draw')
  assert.equal(tool.host,'independent')
  assert.equal(tool.parameters.additionalProperties,false)
  assert.match(tool.description,/no external API or upload/)
  assert.match(tool.description,/effort budget <= 100/)
  assert.match(tool.description,/Never include private chat text/)
  assert.deepEqual(tool.parameters.properties.palette.enum,PALETTES)
  assert.deepEqual(tool.parameters.properties.paper.enum,PAPERS)
  assert.deepEqual(tool.parameters.properties.layers.items.properties.brush.enum,BRUSHES)
  assert.equal(tool.parameters.properties.layers.items.additionalProperties,false)
  assert.match(tool.parameters.properties.title.description,/1-80 chars/)
  assert.match(tool.parameters.properties.description.description,/1-320 chars/)
  assert.match(tool.parameters.properties.horizon.description,/25-85/)
  assert.match(tool.parameters.properties.layers.items.properties.size.description,/0\.06-10.*0\.1-130/)
  assert.match(tool.parameters.properties.layers.items.properties.opacity.description,/0\.08-1/)
  assert.match(tool.parameters.properties.layers.items.properties.angle.description,/-180 to 180/)
  assert.match(tool.parameters.properties.layers.items.properties.points.description,/4-128 even.*6-128 even/)

  const sample={title:'荷塘',description:'一幅小画',palette:'jade',paper:'square',layers:[{brush:'moon',x:50,y:25,size:12}]}
  assert.equal(await tool.execute(sample,undefined),'Unavailable')
  assert.equal(await tool.execute(sample,{agent:{session:{id:''}}}),'Unavailable')
  assert.equal(await tool.execute(sample,{agent:{session:{id:'s1'}},signal:AbortSignal.abort()}),'Unavailable')
  brain.config.localDrawingEnabled=false
  assert.equal(await tool.execute(sample,{agent:{session:{id:'s1'}}}),'Unavailable')
  brain.config.localDrawingEnabled=true
  brain.config.engineEnabled=false
  assert.equal(await tool.execute(sample,{agent:{session:{id:'s1'}}}),'Unavailable')
  assert.equal(calls,0,'守门拒绝时不得触发 drawOwn')

  brain.config.engineEnabled=true
  const expected=[
    ['drawn','Local artwork saved.'],
    ['invalid','Invalid drawing'],
    ['busy','Studio busy'],
    ['limit','Already drawn this turn'],
    ['capacity','Gallery full'],
    ['failed','Drawing failed'],
    ['unknown','Unavailable'],
    ['throw','Unavailable'],
  ]
  for (const [state,text] of expected) {
    nextState=state
    assert.equal(await tool.execute(sample,{agent:{session:{id:'s1'}}}),text,state)
  }
})
