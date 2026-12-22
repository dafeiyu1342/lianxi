import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply } from '../panel/src/index.js'
import { createBrain } from '../engine/src/core/brain.js'
import { createPaintings } from '../engine/src/memory/paintings.js'
import { registerJot } from '../panel/src/jot.js'
import { invokeJson, invokeRoute, TEST_OWNER } from '../panel/test/mock-http.mjs'

// 只在临时目录活动，不加载用户配置、凭据或模型。
const image=readFileSync(new URL('../assets/icon-180.png',import.meta.url))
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
async function host(t) {
  const dataRoot=folder(t)
  const images=createPaintings({dir:join(dataRoot,'paintings')})
  const sample=images.add({prompt:'画册专用内容',b64:image.toString('base64')})
  const remote=images.add({prompt:'仅链接',url:'https://media.example.com/private?signature=private-marker'})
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
  return {post,call,read,tools,sample,remote}
}

test('目录和本地图鉴权独立于状态页。正文不从状态泄露，旧链接绝不转交浏览器',async t=>{
  const {post,read,call,remote,sample}=await host(t)
  assert.equal((await call('status')).body.status.studio,true)
  assert.ok(!Object.hasOwn((await call('status',{},member)).body.status,'studio'))
  for (const peer of forbiddenPeers) {
    assert.equal((await post({action:'notes.list'},peer)).status,403)
    assert.equal((await post({action:'paintings.list'},peer)).status,403)
    assert.equal((await read('id='+sample.id,peer)).status,403)
  }
  const body={action:'notes.create',requestId:randomUUID(),title:'标题专用内容',text:'本子专用内容'}
  assert.equal((await post(body,TEST_OWNER,{origin:'https://other.example.com'})).status,403)
  assert.equal((await post(body,TEST_OWNER,{'sec-fetch-site':'cross-site'})).status,403)
  assert.equal((await post(body,TEST_OWNER,{'content-type':'text/plain'})).status,415)
  assert.equal((await call('studio')).status,405)
  assert.equal((await post({...body,source:'lianxi'})).status,400)
  assert.equal((await post({...body,windowId:'self'})).status,400)
  const saved=await post(body)
  assert.equal(saved.status,200)
  assert.equal((await post(body)).body.note.id,saved.body.note.id)
  const notes=(await post({action:'notes.list'})).body
  assert.equal(notes.total,1)
  assert.ok(!Object.hasOwn(notes.items[0],'text'))
  assert.equal((await post({action:'notes.get',id:saved.body.note.id})).body.note.text,body.text)
  for (const peer of [TEST_OWNER,member]) {
    const frame=(await call('status',{},peer)).body.status
    assert.equal(frame.notebook.count,1)
    assert.equal(frame.paintings.count,2)
    assert.doesNotMatch(JSON.stringify(frame),/专用内容|private-marker|media\.example|仅链接/)
  }
  const gallery=(await post({action:'paintings.list'})).body
  assert.equal(gallery.items.length,2)
  assert.doesNotMatch(JSON.stringify(gallery),/private-marker|media\.example|"url"|"b64"/)
  assert.ok(!gallery.items.some(p=>Object.hasOwn(p,'prompt')))
  const details=(await post({action:'paintings.get',id:remote.id})).body.painting
  assert.equal(details.local,false)
  assert.equal(details.prompt,'仅链接')
  assert.doesNotMatch(JSON.stringify(details),/private-marker|media\.example/)
  assert.equal((await read('id='+remote.id)).status,404)
})

test('原图和下载只提供已校验的本机字节。重复参数、外站、未授权和旧版本删除均拒绝',async t=>{
  const {read,post,sample}=await host(t)
  const id=sample.id
  for (const q of ['','id=..%2Ffile','path=p1','id=p1&id=p2','id=p1&download=2',
    'id=p1&download=1&download=1','id=p1&name=x','id=p1.png','id=01','id=p1&url=https://other.example.com']) {
    assert.equal((await read(q)).status,400,q)
  }
  assert.equal((await read('id='+id,TEST_OWNER,{},'POST')).status,405)
  assert.equal((await read('id='+id,TEST_OWNER,{origin:'https://other.example.com'})).status,403)
  assert.equal((await read('id='+id,TEST_OWNER,{'sec-fetch-site':'cross-site'})).status,403)
  for (const download of [true,false]) {
    const res=await read('id='+id+(download?'&download=1':''))
    assert.equal(res.status,200)
    assert.equal(res.headers.get('content-type'),'image/png')
    assert.equal(res.headers.get('cross-origin-resource-policy'),'same-origin')
    assert.match(res.headers.get('cache-control'),/no-store/)
    assert.equal(res.headers.get('x-content-type-options'),'nosniff')
    assert.equal(res.headers.get('content-disposition'),(download?'attachment':'inline')+'; filename="lianxi-'+id+'.png"')
    assert.ok(image.equals(Buffer.from(await res.arrayBuffer())))
  }
  const star=await post({action:'paintings.favorite',id,expectedVersion:1,favorite:true})
  assert.equal(star.body.painting.version,2)
  assert.equal((await post({action:'paintings.remove',id,expectedVersion:1})).status,409)
  assert.equal((await post({action:'paintings.remove',id,expectedVersion:2})).status,200)
  assert.equal((await read('id='+id)).status,404)
})

test('聊天只追加自己的想法和画稿，重复调用不重复记，群聊、过期窗口和查档轮次不能写',async t=>{
  const dataRoot=folder(t)
  let fetches=0, tool
  const brain=createBrain({dataRoot,paintFetch:()=>{fetches++;throw Error('不应画图')}})
  t.after(()=>brain.store.close())
  registerJot({tools:{register(t){tool=t}}},brain)
  assert.equal(tool.name,'lianxi_jot')
  const draft={kind:'draft',title:'夜色',text:'满天繁星与城墙上的树影'}
  const exec=(args,sid='rain',signal)=>tool.execute(args,{agent:{session:{id:sid}},signal})
  const say=(payload,windowId='rain')=>brain.receive({payload,windowId,eventId:randomUUID()})
  assert.equal(await exec(draft),'Unavailable')
  await say('晚上好')
  assert.equal(await exec(draft,'other'),'Unavailable')
  assert.equal(await exec(draft,'rain',AbortSignal.abort()),'Unavailable')
  for (const args of [{...draft,windowId:'other'},{...draft,confirmed:true},{kind:'draft',text:''},
    {kind:'delete',id:'n1'},{kind:'draw',text:'直接画吧'},{...draft,source:'owner'}]) {
    assert.equal(await exec(args),'Invalid entry')
  }
  assert.match(await exec(draft),/Owner approval/)
  assert.match(await exec(draft),/Owner approval/)
  assert.match(await exec({...draft,text:'同轮第二份'}),/Already/)
  assert.match(await exec({kind:'note',text:'一想到路灯就想起暖黄色的星光。'}),/note saved/)
  assert.equal(brain.notebook.count(),2)
  assert.equal(brain.notebook.list({kind:'draft'})[0].source,'lianxi')
  assert.equal(brain.notebook.list({kind:'note'})[0].source,'lianxi')
  brain.endTurn('rain')
  assert.equal(await exec(draft),'Unavailable')
  await say('看看天空','onebot-group-test')
  assert.equal(await exec(draft,'onebot-group-test'),'Unavailable')
  await say('翻档案：那年星空')
  assert.equal(await exec(draft),'Unavailable')
  assert.doesNotMatch(brain.cognition.renderBrief({windowId:'rain',message:'繁星'}),/城墙/)
  assert.equal(brain.notebook.count(),2)
  assert.equal(fetches,0)
})

test('手动导入必须确认，受限于本机图片格式、权限与大小。成功后标明来源并可下载原字节',async t=>{
  const {call,post,read}=await host(t)
  const upload=(payload,peer=TEST_OWNER,headers={})=>call('painting-import',{
    method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(payload),
  },peer)
  const data={requestId:randomUUID(),confirmed:true,prompt:'紫色花冠和金色眼睛',b64:image.toString('base64')}
  for (const peer of forbiddenPeers) assert.equal((await upload(data,peer)).status,403)
  assert.equal((await upload(data,TEST_OWNER,{origin:'https://else.example.com'})).status,403)
  assert.equal((await upload(data,TEST_OWNER,{'content-type':'text/plain'})).status,415)
  assert.equal((await upload({...data,confirmed:false})).status,400)
  assert.equal((await upload({...data,path:'../x.png'})).status,400)
  assert.equal((await upload({...data,b64:Buffer.from('<svg/>').toString('base64')})).body.reason,'bad-image')
  const first=await upload(data)
  assert.equal(first.status,200)
  const p=first.body.painting
  assert.ok(p.local && p.persisted && p.imported)
  assert.equal(p.prompt,data.prompt)
  assert.equal((await upload(data)).body.painting.id,p.id)
  assert.equal((await upload({...data,prompt:'已改变'})).status,409)
  const list=(await post({action:'paintings.list'})).body
  assert.equal(list.total,3)
  assert.equal(list.latest,null)
  assert.ok(list.items.some(row=>row.imported && row.id===p.id))
  assert.ok(!JSON.stringify(list).includes('b64'))
  assert.ok(Buffer.from(await (await read('id='+p.id+'&download=1')).arrayBuffer()).equals(image))
  assert.equal((await post({action:'paintings.remove',id:p.id,expectedVersion:p.version})).status,200)
  assert.equal((await upload(data)).status,404)
  assert.equal((await post({action:'paintings.list'})).body.total,2)
})
