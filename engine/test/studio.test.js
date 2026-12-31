// 真实 SQLite 与本地画册，使用合成文字、项目自带的小图和固定响应。不得连接外部服务。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createBrain } from '../src/core/brain.js'
import { imagine, validatePlan } from '../src/artist/plan.js'
import { randomSeed } from '../src/artist/surface.js'

const png=readFileSync(new URL('../../assets/icon-180.png',import.meta.url))
const prompt='雨后的玻璃窗和一朵浅紫色的花'
const image=()=>Response.json({data:[{b64_json:png.toString('base64')}]})
const next=()=>new Promise(resolve=>setImmediate(resolve))

function setup(t,respond=image,now=Date.now) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-creation-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    imageEnabled:true, imageApiEndpoint:'https://studio.example.com/v1', imageModel:'test-image',
    embedMode:'off', modelEnabled:false, sleepEnabled:false, speakEnabled:false, backupEnabled:false,
  }))
  const calls=[]
  let brain
  const open=()=>createBrain({dataRoot,now,paintFetch(url,init){
    calls.push({url,body:JSON.parse(init.body),signal:init.signal})
    return respond(url,init)
  },chatFetch(){assert.fail('不调用模型')}})
  brain=open()
  brain.saveSecret('image','test-creative-fixture')
  const act=(action,input={})=>brain.studio.run({action,...input})
  async function ticket({text=prompt,size='1024x1024'}={}) {
    const windowId='studio-test'
    await brain.receive({windowId,payload:'看到花开了'})
    assert.equal(brain.jotIdea(windowId,{kind:'draft',text,size}),'saved')
    brain.endTurn(windowId)
    const {id}=act('drafts.list').items[0]
    const {draft,configToken}=act('drafts.get',{id})
    assert.equal(draft.text,text)
    return {draftId:id,expectedVersion:draft.version,requestId:randomUUID(),confirmed:true,configToken}
  }
  function restart(crashed=false) {
    if (!crashed) brain.studio.close()
    brain.store.close()
    brain=open()
  }
  t.after(()=>{ brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true}) })
  return {calls,act,ticket,restart,dataRoot,get brain(){return brain},async wait(requestId){
    for (let i=0;i<100;i++) {
      const {job}=act('paint.status',{requestId})
      if (job?.state!=='running') return job
      await next()
    }
    throw Error('画图任务未结束')
  }}
}

test('本子目录限制、幂等新建、过期页面与重启后删除保护',t=>{
  const {act,restart,calls,brain}=setup(t)
  const entry={requestId:randomUUID(),text:'海岸的旧船'+ '蓝'.repeat(300)+'🪷',book:'',title:'',pinned:true}
  const {note}=act('notes.create',entry)
  assert.equal(note.source,'owner')
  assert.equal(note.book,'默认')
  assert.equal(note.version,1)
  assert.equal(act('notes.create',entry).note.id,note.id)
  assert.equal(act('notes.create',{...entry,text:'另一篇'}).reason,'conflict')
  const {items,total,limits}=act('notes.list',{q:'旧船',kind:'note'})
  assert.equal(items.length,1)
  assert.equal(total,1)
  assert.equal(limits.pieces,200)
  assert.ok(!('text' in items[0]) && items[0].preview.length<=80)
  const id=note.id
  assert.equal(act('notes.get',{id}).note.text,entry.text)
  assert.equal(act('notes.update',{id,expectedVersion:1,patch:{favorite:true}}).note.version,2)
  assert.equal(act('notes.update',{id,expectedVersion:1,patch:{title:'旧窗口'}}).reason,'conflict')
  assert.equal(act('notes.remove',{id,expectedVersion:1}).reason,'conflict')
  assert.equal(act('notes.update',{id,expectedVersion:2,patch:{source:'lianxi'}}).reason,'invalid')
  assert.equal(act('notes.list',{q:'x'.repeat(121)}).reason,'invalid')
  assert.equal(act('notes.list',{favorite:true}).count,1)
  assert.equal(brain.memory.count(),0)
  assert.equal(act('notes.remove',{id,expectedVersion:2}).ok,true)
  restart()
  assert.equal(act('notes.create',entry).reason,'not-found')
  assert.equal(act('notes.list').total,0)
  assert.equal(calls.length,0)
})

test('本子和请求凭据同一事务落库，写盘报错不会留下半页或重复记录',t=>{
  const {brain,act}=setup(t)
  const fields={text:'新想法',requestId:randomUUID()}
  brain.store.exec("CREATE TRIGGER no_receipt BEFORE INSERT ON studio_requests BEGIN SELECT RAISE(ABORT,'sample-private-path'); END")
  assert.deepEqual(act('notes.create',fields),{ok:false,reason:'storage'})
  assert.equal(brain.notebook.snapshot().count,0)
  brain.store.exec('DROP TRIGGER no_receipt')
  assert.equal(act('notes.create',fields).note.id,'n1')
  assert.equal(act('notes.create',fields).note.id,'n1')
  assert.equal(brain.notebook.snapshot().count,1)
  assert.doesNotMatch(JSON.stringify(brain.store.prepare('SELECT * FROM studio_requests').all()),/新想法/)
})

test('画稿只存在本地。必须明确确认且配置原样，未经批准或无密钥均不接触服务',async t=>{
  const {brain,act,ticket,calls}=setup(t)
  const draft=act('notes.create',{kind:'draft',text:prompt,requestId:randomUUID()})
  assert.equal(draft.reason,'invalid')
  const job=await ticket()
  const quote=act('drafts.get',{id:job.draftId})
  assert.equal(quote.target,'https://studio.example.com')
  assert.equal(quote.model,'test-image')
  assert.ok(!JSON.stringify(quote).includes('creative-fixture'))
  for (const bad of [{confirmed:false},{confirmed:'true'},{confirmed:null},{prompt:' '},{prompt:'x'.repeat(4001)},
    {noteId:job.draftId},{size:'9999x9999'},{requestId:''},{apiKey:'other'},{model:'other'},{url:'https://else.invalid'}]) {
    assert.equal(act('paint.start',{...job,...bad}).reason,'invalid')
  }
  brain.config.imageEnabled=false
  assert.equal(act('paint.start',job).reason,'disabled')
  brain.config.imageEnabled=true
  brain.config.imageModel='other'
  assert.equal(act('paint.start',job).reason,'config-changed')
  brain.config.imageModel='test-image'
  brain.saveSecret('image','test-rotated-key')
  assert.equal(act('paint.start',job).reason,'config-changed')
  brain.saveSecret('image','')
  assert.equal(act('paint.start',job).reason,'not-configured')
  brain.saveSecret('image','test-owner-image')
  brain.config.imageProtocol='dashscope'
  assert.equal(act('paint.start',await ticket({text:'a'.repeat(801)})).reason,'invalid')
  assert.equal(brain.store.prepare("SELECT COUNT(*) n FROM studio_requests WHERE kind='paint'").get().n,0)
  assert.equal(calls.length,0)
})

test('单次确认与重放只生成一张。保存、收藏、重启、另存、删除与重复回执一致',async t=>{
  const fix=setup(t)
  const {act,calls,ticket,restart,wait}=fix
  const body=await ticket({size:'1024x1536'})
  const {requestId}=body
  assert.equal(act('paint.start',body).job.state,'running')
  assert.equal(act('paint.start',body).job.state,'running')
  assert.equal(act('paint.start',{...body,prompt:'替换'}).reason,'invalid')
  assert.equal(act('paint.start',{...body,requestId:randomUUID()}).reason,'busy')
  const job=await wait(requestId)
  assert.equal(job.state,'succeeded')
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].body,{prompt,n:1,model:'test-image',size:'1024x1536'})
  const id=job.paintingId
  assert.equal(act('paintings.list').total,1)
  assert.equal(act('paintings.get',{id}).painting.local,true)
  assert.equal(act('paintings.favorite',{id,expectedVersion:1,favorite:true}).painting.favorite,true)
  assert.equal(act('paintings.remove',{id,expectedVersion:1}).reason,'conflict')
  assert.ok(fix.brain.studio.image(id).bytes.equals(png))
  restart()
  assert.deepEqual(act('paint.status',{requestId}).job,job)
  assert.equal(act('paintings.list',{favorite:true}).count,1)
  assert.ok(fix.brain.studio.image(id).bytes.equals(png))
  assert.equal(act('paintings.remove',{id,expectedVersion:2}).ok,true)
  assert.equal(fix.brain.studio.image(id),null)
  assert.equal(act('paint.start',body).job.state,'succeeded')
  assert.equal(act('paintings.list').total,0)
  assert.equal(act('drafts.list').latest,null)
  assert.equal(calls.length,1)
})

test('取消与晚到结果不入画册，网络失败不暗中重发',async t=>{
  let release
  const deferred=new Promise(resolve=>{release=resolve})
  const {act,ticket,calls,wait}=setup(t,()=>deferred)
  const job=await ticket()
  act('paint.start',job)
  await next()
  assert.equal(calls.length,1)
  const during=act('drafts.get',{id:job.draftId})
  assert.equal(act('paint.cancel',{requestId:job.requestId}).job.state,'cancelled')
  release(image())
  await next()
  assert.equal((await wait(job.requestId)).state,'cancelled')
  assert.equal(act('paint.start',job).job.state,'cancelled')
  assert.equal(act('paint.start',{...job,requestId:randomUUID()}).reason,'config-changed')
  assert.equal(act('paint.start',{...job,requestId:randomUUID(),configToken:during.configToken}).reason,'config-changed')
  const refreshed=act('drafts.get',{id:job.draftId})
  assert.notEqual(refreshed.configToken,job.configToken)
  assert.equal(refreshed.latest.draftId,job.draftId)
  const sibling=await ticket({text:'另一枝花'})
  assert.equal(act('drafts.get',{id:sibling.draftId}).latest,null)
  assert.equal(act('paintings.list').total,0)
  assert.equal(calls.length,1)
})

test('任一实例更换密钥后又换回，其他实例也不能沿用原确认',async t=>{
  const {brain,ticket,act,dataRoot,calls}=setup(t)
  const old=await ticket()
  const other=createBrain({dataRoot})
  try {
    other.saveSecret('image','test-rotated-key')
    other.saveSecret('image','test-creative-fixture')
    assert.equal(act('paint.start',old).reason,'config-changed')
    assert.equal(calls.length,0)
    const q=act('drafts.get',{id:old.draftId})
    assert.equal(q.ready,true)
    assert.notEqual(q.configToken,old.configToken)
    assert.equal(brain.studio.counts().drafts,1)
  } finally {other.studio.close();other.store.close()}
})

test('另一个实例不会把在途画稿当成中断任务，也不能重复出图或删除该稿',async t=>{
  let release
  const fix=setup(t,()=>new Promise(resolve=>{release=resolve}))
  const {act,ticket,calls,wait,restart,dataRoot}=fix
  const job=await ticket()
  assert.ok(act('paint.start',job).ok)
  const other=createBrain({dataRoot,paintFetch(){calls.push('unexpected');return image()}})
  try {
    const q=other.studio.run({action:'drafts.get',id:job.draftId})
    assert.equal(q.active.state,'running')
    assert.equal(other.studio.run({action:'paint.start',...job,configToken:q.configToken,requestId:randomUUID()}).reason,'busy')
    assert.equal(other.studio.run({action:'notes.remove',id:job.draftId,expectedVersion:1}).reason,'busy')
    assert.equal(act('paint.status',{requestId:job.requestId}).job.state,'running')
  } finally {other.studio.close();other.store.close()}
  release(image())
  const result=await wait(job.requestId)
  assert.equal(result.state,'succeeded')
  restart()
  assert.deepEqual(act('paint.start',job).job,result)
  assert.equal(calls.length,1)
  assert.equal(act('paintings.list').total,1)
})

test('画图遇上进程退出，重启后核对落盘结果或标为未知，绝不据此自动重发',async t=>{
  const fix=setup(t,()=>new Promise(()=>{}))
  const {act,ticket,calls,restart}=fix
  const task=await ticket()
  act('paint.start',task)
  await next()
  restart()
  assert.equal(act('paint.start',task).job.state,'unknown')
  const second=await ticket()
  act('paint.start',second)
  await next()
  fix.brain.paintings.add({prompt,requestId:second.requestId,b64:png.toString('base64')})
  restart()
  assert.equal(act('paint.status',{requestId:second.requestId}).job.state,'unknown')
  assert.equal(act('paint.start',second).job.state,'unknown')
  assert.equal(act('materials.list').total,1)
  assert.equal(act('paintings.list').total,0)
  assert.equal(calls.length,2)
})

for (const [state,service] of [
  ['unknown',()=>{throw Error('secret-in-url-and-response')}],
  ['failed',()=>new Response('secret-in-url-and-response',{status:403})],
]) test('画图上游错误不回显凭据，查询和重放不再提交 '+state,async t=>{
  const {act,ticket,calls,wait,brain}=setup(t,service)
  brain.config.localDrawingEnabled=false
  const task=await ticket()
  act('paint.start',task)
  const job=await wait(task.requestId)
  assert.equal(job.state,state)
  assert.doesNotMatch(JSON.stringify([job,act('paintings.list'),brain.status().tools.image]),/secret-in-url|creative-fixture/)
  assert.equal(act('paint.start',task).job.state,state)
  assert.equal(calls.length,1)
})

test('回执未登记禁止发出请求，结果写盘异常只重试本地回执',async t=>{
  const {act,ticket,calls,wait,brain}=setup(t)
  const task=await ticket()
  brain.store.exec("CREATE TRIGGER refused BEFORE INSERT ON studio_requests BEGIN SELECT RAISE(IGNORE); END")
  assert.deepEqual(act('paint.start',task),{ok:false,reason:'storage'})
  assert.equal(calls.length,0)
  brain.store.exec("DROP TRIGGER refused; CREATE TRIGGER readonly_result BEFORE UPDATE ON studio_requests BEGIN SELECT RAISE(ABORT,'busy'); END")
  const start=act('paint.start',task)
  assert.ok(start.ok)
  const done=await wait(task.requestId)
  assert.equal(done.state,'succeeded')
  assert.equal(act('drafts.list').latest.paintingId,done.paintingId)
  assert.deepEqual(act('paint.start',task).job,done)
  assert.ok(brain.studio.image(done.paintingId).bytes.equals(png))
  const extra=await ticket({text:'另一份草稿'})
  assert.equal(act('paint.start',extra).reason,'storage')
  assert.equal(calls.length,1)
  brain.store.exec('DROP TRIGGER readonly_result')
  assert.ok(act('paint.start',extra).ok)
  assert.equal((await wait(extra.requestId)).state,'succeeded')
  assert.equal(calls.length,2)
  assert.equal(brain.store.prepare("SELECT count(*) n FROM studio_requests WHERE state='running'").get().n,0)
})

test('数量刷新不读取笔记内容和画作元数据，私密材料不进入自动引用',async t=>{
  const {brain,act}=setup(t)
  const marker='花楸寺钟声样本'
  act('notes.create',{text:marker,requestId:randomUUID()})
  brain.paintings.add({prompt:marker,b64:png.toString('base64')})
  for (const target of [brain.notebook,brain.paintings]) {
    for (const name of ['list','snapshot','read']) target[name]=()=>assert.fail('不应读取作品或笔记正文')
  }
  const result=brain.view({countsOnly:true})
  assert.deepEqual(result.notebook,{count:1})
  assert.deepEqual(result.paintings,{count:0,legacy:1,drafts:0})
  assert.ok(!JSON.stringify(result).includes(marker))
  assert.deepEqual(await brain.cognition.recall({message:marker,windowId:'river'}),[])
})

test('旧文件占用的请求号不得再次送审，失效稿不计入待审数',async t=>{
  const {brain,act,ticket,calls}=setup(t)
  const job=await ticket()
  assert.equal(brain.studio.counts().drafts,1)
  brain.paintings.add({prompt:'历史资料',imported:true,requestId:job.requestId,b64:png.toString('base64')})
  assert.equal(act('paint.start',job).reason,'conflict')
  brain.store.exec("UPDATE notebook_entries SET title='误改'")
  assert.equal(act('drafts.list').total,0)
  assert.equal(brain.studio.counts().drafts,0)
  assert.equal(act('paint.start',{...job,requestId:randomUUID()}).reason,'not-artist')
  assert.equal(calls.length,0)
})

test('作品已签收而任务状态未写完，重启只修复回执',async t=>{
  const {act,ticket,calls,wait,brain,restart}=setup(t)
  const task=await ticket()
  brain.store.exec("CREATE TRIGGER busy BEFORE UPDATE ON studio_requests BEGIN SELECT RAISE(ABORT,'busy'); END")
  act('paint.start',task)
  const done=await wait(task.requestId)
  assert.equal(done.state,'succeeded')
  brain.store.exec('DROP TRIGGER busy')
  // 按进程崩溃模拟，不能先 close 工作室补写。
  restart(true)
  assert.equal(act('paint.start',task).job.state,'succeeded')
  assert.equal(act('drafts.list').total,0)
  assert.equal(calls.length,1)
})

test('本地画笔只在本轮私聊有效，支持取消、并发拒绝、重启与独立开关',async t=>{
  const fix=setup(t)
  const {brain,act,calls,restart}=fix
  const windowId='river'
  const plan=imagine({hour:20,mood:0,dims:{思:0,喜:0}},randomSeed(7))
  const draw=signal=>brain.drawOwn(windowId,plan,signal)
  assert.equal(await draw(),'unavailable')
  await brain.receive({windowId:'group:river',payload:'花开了'})
  assert.equal(await brain.drawOwn('group:river',plan),'unavailable')
  await brain.receive({windowId,payload:'翻档案：桂花渡的暗号'})
  assert.equal(await draw(),'unavailable')
  await brain.receive({windowId,payload:'今天的月亮很好看'})
  brain.config.localDrawingEnabled=false
  assert.equal(await draw(),'unavailable')
  brain.config.localDrawingEnabled=true
  brain.config.imageEnabled=false
  const invalid={...plan,layers:Array(21).fill({brush:'koi',x:10,y:20,size:5})}
  assert.equal(await brain.drawOwn(windowId,invalid),'invalid')
  assert.equal(validatePlan({...plan,title:'\u200b'}),false)
  const abort=new AbortController()
  const pending=draw(abort.signal)
  assert.equal(await draw(),'busy')
  abort.abort()
  assert.equal(await pending,'unavailable')
  const interrupted=draw()
  brain.endTurn(windowId)
  assert.equal(await interrupted,'unavailable')
  assert.equal(act('paintings.list').count,0)
  await brain.receive({windowId,payload:'画一幅风景吧'})
  assert.equal(await draw(),'drawn')
  assert.equal(await draw(),'limit')
  const [work]=act('paintings.list').items
  assert.equal(work.medium,'local')
  assert.equal(work.title,plan.title)
  const original=brain.studio.image(work.id)
  assert.equal(original.mime,'image/png')
  assert.ok(original.bytes.length>10000)
  restart()
  assert.deepEqual(fix.brain.studio.image(work.id),original)
  assert.deepEqual(fix.brain.studio.counts(),{count:1,legacy:0,drafts:0})
  assert.equal(calls.length,0)
})

test('内循环清醒空闲后才能自主作画，24 小时内不重复，不占用外部绘图',async t=>{
  let at=new Date(2026,9,18,12).getTime()
  const {brain,calls,act}=setup(t,image,()=>at)
  brain.config.imageEnabled=false
  brain.loop.tick=()=>({reason:'urge',action:{type:'muse'}})
  const step=async minutes=>{at+=minutes*60000; await brain.tickAll()}
  await step(19)
  brain.config.workModeEnabled=true
  await step(2)
  brain.config.workModeEnabled=false
  brain.config.localDrawingEnabled=false
  await step(2)
  assert.equal(act('paintings.list').count,0)
  brain.config.localDrawingEnabled=true
  const saved=new Promise(resolve=>brain.bus.once('studio:changed',resolve))
  await step(1)
  await saved
  assert.equal(act('paintings.list').count,1)
  await step(45)
  assert.equal(brain.store.prepare("SELECT count(*) n FROM art_intents").get().n,1)
  assert.equal(calls.length,0)
  assert.equal(brain.memory.count(),0)
})

for (const terminal of ['cancelled','failed']) {
  test('回执临时写失败后只补写本地 '+terminal+'，画稿查询、重放和删除保持一致',async t=>{
    const service=Promise.withResolvers()
    const {act,ticket,calls,brain,wait,restart}=setup(t,()=>service.promise)
    brain.config.localDrawingEnabled=false
    const approval=await ticket()
    const {requestId,draftId:id}=approval
    assert.ok(act('paint.start',approval).ok)
    const during=act('drafts.get',{id}).configToken
    brain.store.exec("CREATE TRIGGER offline BEFORE UPDATE ON studio_requests WHEN OLD.kind='paint' BEGIN SELECT RAISE(ABORT,'busy'); END")
    if (terminal==='cancelled') assert.equal(act('paint.cancel',{requestId}).job.state,'cancelled')
    service.resolve(Response.json({error:'fixture'},{status:503}))
    assert.equal((await wait(requestId)).state,terminal)
    assert.equal(act('paint.start',approval).job.state,terminal)
    const pending=act('drafts.get',{id})
    assert.equal(pending.draft.state,terminal)
    assert.equal(pending.active,null)
    assert.equal(act('drafts.list').items[0].state,terminal)
    assert.equal(act('paint.start',{...approval,configToken:pending.configToken,requestId:randomUUID()}).reason,'storage')
    assert.equal(calls.length,1)
    brain.store.exec('DROP TRIGGER offline')
    const [page,list,job]=await Promise.all([
      Promise.resolve().then(()=>act('drafts.get',{id})),
      Promise.resolve().then(()=>act('drafts.list')),
      Promise.resolve().then(()=>act('paint.status',{requestId})),
    ])
    assert.equal(page.draft.state,terminal)
    assert.equal(list.items[0].state,terminal)
    assert.equal(page.active,null)
    assert.equal(list.active,null)
    assert.deepEqual(page.latest,job.job)
    assert.equal(job.job.state,terminal)
    assert.equal(brain.store.prepare("SELECT state FROM studio_requests WHERE request_id=?").get(requestId).state,terminal)
    for (const configToken of [approval.configToken,during]) {
      assert.equal(act('paint.start',{...approval,configToken,requestId:randomUUID()}).reason,'config-changed')
    }
    restart()
    assert.equal(act('paint.start',approval).job.state,terminal)
    assert.equal(act('notes.remove',{id,expectedVersion:1}).ok,true)
    assert.equal(act('drafts.list').total,0)
    assert.equal(calls.length,1)
  })
}

test('关停时画稿取消回执仍不可写，重启保留未知状态，不重交旧批准',async t=>{
  const {act,ticket,calls,brain,restart}=setup(t,()=>new Promise(()=>{}))
  const approval=await ticket()
  const {requestId,draftId:id}=approval
  assert.ok(act('paint.start',approval).ok)
  brain.store.exec("CREATE TEMP TRIGGER offline BEFORE UPDATE ON studio_requests WHEN OLD.kind='paint' BEGIN SELECT RAISE(ABORT,'busy'); END")
  assert.equal(act('paint.cancel',{requestId}).job.state,'cancelled')
  restart()
  const {draft,latest,active}=act('drafts.get',{id})
  assert.equal(draft.state,'unknown')
  assert.equal(active,null)
  assert.equal(latest.draftId,id)
  assert.equal(latest.requestId,requestId)
  assert.equal(act('paint.status',{requestId}).job.state,'unknown')
  assert.deepEqual(act('paint.start',approval).job,latest)
  assert.equal(act('paint.start',{...approval,requestId:randomUUID()}).reason,'config-changed')
  assert.equal(calls.length,1)
})
