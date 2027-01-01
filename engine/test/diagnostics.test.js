import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../src/core/brain.js'
import {openStore} from '../src/core/store.js'
import {createDiagnostics} from '../src/core/diagnostics.js'
import {createDelivery,SPEAK_TTL} from '../src/core/contact-delivery.js'

function fixture(t, options={}) {
  const root=mkdtempSync(join(tmpdir(),'lianxi-ops-days-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({timezone:'UTC',backupEnabled:false,embedMode:'off',
    modelEnabled:false,sleepEnabled:false,museEnabled:false, ...options}))
  let at=Date.UTC(2026,11,28,14)
  const open=()=>createBrain({dataRoot:root,now:()=>at,
    chatFetch:async()=>Response.json({choices:[{message:{content:'ok'}}]})})
  let b=open()
  const close=()=>{b.studio.close();b.store.close()}
  t.after(()=>{close();rmSync(root,{recursive:true,force:true})})
  return {get brain(){return b}, advance(ms){at+=ms}, restart(){close();b=open()},
    stats:()=>b.ops().diagnostics.days[0],send:(text,eventId)=>b.receive({windowId:'web:hidden',payload:text,eventId})}
}

test('无需按编号查消息，心跳也会结算超时移交，只算一次并保留迟到回执',async t=>{
  for (const phase of ['submitting','queued','processing','output','sent']) {
    const f=fixture(t,{speakEnabled:true,speakStart:'00:00',speakEnd:'23:59'})
    const b=f.brain, windowId='web:receipt'
    const intent=b.enqueueSpeak('合成提醒',{windowId})
    const {id}=intent
    assert.equal(b.beginSpeak(b.speakIntent().intent),true)
    if (phase!=='submitting') assert.ok(b.acceptSpeak(intent))
    if (['processing','output','sent'].includes(phase)) assert.ok(b.admitSpeak(id,windowId))
    if (['output','sent'].includes(phase)) assert.ok(b.reportSpeak(id,windowId,'output'))
    if (phase==='sent') assert.ok(b.reportSpeak(id,windowId,'sent'))
    const actual=()=>b.store.prepare('SELECT phase FROM contact_delivery WHERE id=?').get(id).phase
    const stuck=!['output','sent'].includes(phase)
    f.advance(SPEAK_TTL-1)
    await b.tickAll()
    assert.equal(actual(),phase)
    f.advance(1)
    await b.tickAll()
    assert.equal(actual(),stuck?'unknown':phase)
    f.advance(SPEAK_TTL)
    await b.tickAll()
    assert.equal(f.stats().delivery.unknown,stuck?1:undefined)
    assert.equal(b.pendingSpeak(),0)
    if (stuck) {
      assert.ok(b.reportSpeak(id,windowId,'sent'))
      assert.equal(b.reportSpeak(id,windowId,'sent'),false)
      assert.deepEqual(f.stats().delivery,{submitting:1,unknown:1,sent:1})
      f.restart()
      assert.equal(f.stats().delivery.unknown,1)
    }
  }
})

for(const delay of [SPEAK_TTL-10,-60_000]) test('移交从最后一次状态改变起算，时间变化 '+delay,async t=>{
  const f=fixture(t,{speakEnabled:true})
  const b=f.brain, windowId='web:receipt'
  const intent=b.enqueueSpeak('合成提醒',{windowId})
  assert.ok(b.beginSpeak(b.speakIntent().intent))
  f.advance(delay)
  assert.ok(b.acceptSpeak(intent))
  f.advance(10)
  await b.tickAll()
  assert.equal(f.stats().delivery.unknown,undefined)
  f.advance(SPEAK_TTL-10)
  await b.tickAll()
  assert.equal(f.stats().delivery.unknown,1)
  assert.equal(b.speakStatus(intent.id,windowId).state,'unknown')
})

test('清空计数后旧连接的结果不能覆盖新连接的未决任务',t=>{
  const root=mkdtempSync(join(tmpdir(),'lianxi-ops-clear-'))
  const one=openStore(root),two=openStore(root)
  t.after(()=>{one.close();two.close();rmSync(root,{recursive:true,force:true})})
  const create=store=>createDiagnostics({store,now:()=>Date.UTC(2026,11,28,10),config:{timezone:'UTC'}})
  const a=create(one),b=create(two)
  const previous=a.startDraft()
  b.clear()
  const current=b.startDraft()
  previous('drafted')
  assert.deepEqual(b.read().days[0].speak,{pending:1})
  current('failed')
  current('drafted')
  assert.deepEqual(a.read().days[0].speak,{failed:1})
})

test('已移交的批量取消与重启未决计入传送阶段，保留未移交稿件的区别',t=>{
  const root=mkdtempSync(join(tmpdir(),'lianxi-ops-receipt-'))
  const store=openStore(root),now=()=>Date.UTC(2026,11,28,10)
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true})})
  const diagnostics=createDiagnostics({store,now,config:{timezone:'UTC'}})
  const create=()=>createDelivery({store,now,diagnostics})
  const delivery=create()
  function enqueue(scope) {
    const id=delivery.start(scope)
    for(const phase of ['generated','submitting','queued']) assert.ok(delivery.move(id,scope,phase))
    return id
  }
  delivery.start('test')
  enqueue('test')
  enqueue('test')
  const pending=enqueue('other')
  delivery.cancel('test')
  delivery.cancel('test')
  assert.deepEqual(diagnostics.read().days[0].delivery,{submitting:3,cancelled:2})
  assert.equal(create().status(pending,'other').state,'unknown')
  create()
  assert.deepEqual(diagnostics.read().days[0].delivery,{submitting:3,cancelled:2,unknown:1})
})

test('仅记录成功登记的真人判读，不存标识和内容。跨年保留七个自然日，重启与清理不动预算和原件', async t=>{
  const f=fixture(t)
  const receipt=await f.send('不要记录这串 hidden-content','hidden-key')
  await f.send('重投','hidden-key')
  await f.brain.receive({source:'automation',payload:'自动化'})
  await f.brain.receive({payload:'取消',signal:AbortSignal.abort()})
  await f.brain.tickAll()
  assert.deepEqual(f.stats().judge,{disabled:1})
  assert.deepEqual(f.stats().speak,{})
  assert.equal(f.brain.status().diagnostics,undefined)
  f.restart()
  assert.deepEqual(f.stats().judge,{disabled:1})
  const data=JSON.stringify(f.brain.ops().diagnostics)
  assert.doesNotMatch(data,/hidden|记录这串|2026-12-28T|17984/)
  for (let i=0;i<8;i++) {
    f.advance(86400e3)
    await f.send('还有一件事','new-'+i)
  }
  const days=f.brain.ops().diagnostics.days
  assert.equal(days.length,7)
  assert.equal(days[0].date,'2027-01-05')
  assert.equal(days.at(-1).date,'2026-12-30')
  assert.equal(f.brain.store.prepare("SELECT count(*) n FROM meta WHERE key GLOB 'ops:day:*'").get().n,7)
  const before=f.brain.llm.usage()
  f.brain.clearDiagnostics()
  f.restart()
  assert.deepEqual(f.stats().judge,{})
  assert.deepEqual(f.brain.llm.usage(),before)
  assert.equal((await f.send('重投','hidden-key')).memoryId,receipt.memoryId)
  assert.deepEqual(f.stats().judge,{})
})

test('诊断按真实判读路径归因，不把查档、无效回复、截断和额度不足都写成超时',async t=>{
  const f=fixture(t,{modelEnabled:true,modelJudgeEnabled:true,chatModel:'test',chatApiEndpoint:'https://fixture.invalid/v1'})
  const b=f.brain
  b.saveSecret('main','fixture-model-key')
  assert.equal(await b.model.connect(),true)
  const replies=[{ok:true,truncated:true,text:'partial'}, {ok:true,text:'invalid'}, {ok:false,errorCode:'budget'},
    {ok:true,text:'  { "feelings": {} } '}, {ok:true,text:'{"feelings":{"未知":1}}'},
    {ok:false,errorCode:'timeout'}, {ok:true,text:'{"feelings":{"喜":0.4},"wants":[],"got":[]}'}]
  b.llm.call=async()=>replies.shift()
  await f.send('查看我的档案','profile')
  for(let i=0;i<7;i++) await f.send('我有点开心'+i,'j'+i)
  assert.deepEqual(f.stats().judge,{archive:1,truncated:1,invalid:2,neutral:1,budget:1,timeout:1,model:1})
})

test('只在产生意图时记一次机会。首个拦截原因优先，预算拦截不占用额度',async t=>{
  const f=fixture(t)
  const b=f.brain
  b.model.connected=()=>true
  b.config.bucketShares={speak:0}
  await f.send('请提醒我喝水','water')
  f.advance(60000)
  await b.tickAll()
  assert.deepEqual(f.stats().speak,{bucket:1})
  assert.equal(b.llm.usage().used,0)
  assert.equal(b.pendingSpeak(),0)
})

test('主动拟稿按意图日结算一次，移交、宿主成文和送达分别计数。乱序和重复回执不重复计数',async t=>{
  const f=fixture(t)
  const b=f.brain
  b.model.connected=()=>true
  let finish
  b.llm.useProvider(()=>new Promise(resolve=>{finish=resolve}))
  await f.send('请提醒我喝水','water')
  f.advance(60000)
  await b.tickAll()
  assert.deepEqual(f.stats().speak,{pending:1})
  finish('现在要喝点水吗')
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(f.stats().speak,{drafted:1})
  const {intent}=b.speakIntent()
  const {id,windowId}=intent
  assert.equal(b.beginSpeak(intent),true)
  assert.equal(b.admitSpeak(id,windowId),true)
  assert.equal(b.reportSpeak(id,windowId,'output'),true)
  assert.deepEqual(f.stats().delivery,{submitting:1,output:1})
  assert.equal(b.reportSpeak(id,windowId,'sent'),true)
  assert.equal(b.reportSpeak(id,windowId,'sent'),false)
  assert.deepEqual(f.stats().delivery,{submitting:1,output:1,sent:1})
  assert.equal(b.reportSpeak(id,windowId,'delivered'),true)
  assert.deepEqual(f.stats().delivery,{submitting:1,output:1,sent:1,delivered:1})
})

test('跨日只结算原意图一次，清理不会被在途回包撤销',async t=>{
  for (const clear of [false,true]) {
    const f=fixture(t,{speakStart:'23:00',speakEnd:'02:00',quietStart:'03:00',quietEnd:'07:00'})
    const b=f.brain
    b.model.connected=()=>true
    let resolve
    b.llm.useProvider(()=>new Promise(done=>{resolve=done}))
    f.advance(10*3600e3-61000)
    await f.send('请提醒我喝水','water')
    f.advance(60000)
    await b.tickAll()
    assert.deepEqual(f.stats().speak,{pending:1})
    if(clear) b.clearDiagnostics()
    f.advance(1500)
    resolve({text:'截断的内容',finishReason:'length',truncated:true})
    await new Promise(done=>setImmediate(done))
    assert.deepEqual(f.stats().speak,{})
    assert.deepEqual(b.readDiagnostics().days[1].speak,clear?{}:{truncated:1})
    assert.equal(b.pendingSpeak(),0)
    assert.equal(b.llm.usage().used,0,'跨日后只查看今日预算')
  }
})

test('模型回包无权限或内容无法识别时不泄露错误内容，数据库内异常字段不可从诊断读出',async t=>{
  const f=fixture(t)
  const b=f.brain
  await f.send('第一条','one')
  const db=b.store
  db.exec(`UPDATE meta SET value='{"judge":{"arbitrary-secret":42,"model":-1},"hidden-id":"donotreveal"}' WHERE key GLOB 'ops:day:*'`)
  assert.equal(b.readDiagnostics().incomplete,true)
  assert.deepEqual(f.stats().judge,{})
  assert.doesNotMatch(JSON.stringify(b.readDiagnostics()),/arbitrary|hidden|donotreveal/)
  db.exec(`UPDATE meta SET value='corrupt' WHERE key GLOB 'ops:day:*'`)
  assert.equal((await f.send('第二条','two')).ok,true)
  assert.equal(b.readDiagnostics().incomplete,true)
  b.clearDiagnostics()
  assert.equal(b.readDiagnostics().incomplete,false)
  assert.deepEqual(f.stats().judge,{})
})

test('离线、冷却、关闭、工作和静默各按首个阻拦原因记一次，不因查状态或普通心跳增加',async t=>{
  for (const [reason,prepare] of [
    ['offline',b=>b.watchSpeakTargets(()=>()=>false)],
    ['disabled',b=>{b.config.speakEnabled=false}],
    ['cooling',b=>b.store.prepare("INSERT OR REPLACE INTO meta(key,value) VALUES('outreach:attempt',?)").run(String(Date.UTC(2026,11,28,14)))],
    ['work',b=>{b.config.workModeEnabled=true}],
    ['window',b=>{b.config.quietStart='13:00'; b.config.quietEnd='15:00'}],
  ]) {
    const f=fixture(t)
    const b=f.brain
    b.model.connected=()=>true
    await f.send('请提醒我喝水','water')
    prepare(b)
    f.advance(60000)
    await b.tickAll()
    b.status()
    await b.tickAll()
    assert.deepEqual(f.stats().speak,{[reason]:1},reason)
    assert.equal(b.llm.usage().used,0)
  }
})

test('关停时同步结算未决拟稿，迟到的跨日答复不改账',async t=>{
  const f=fixture(t,{speakStart:'23:00',speakEnd:'02:00',quietStart:'03:00',quietEnd:'07:00'})
  const b=f.brain
  b.model.connected=()=>true
  let resolve
  b.llm.useProvider(()=>new Promise(done=>{resolve=done}))
  f.advance(10*3600e3-61000)
  await f.send('请提醒我喝水','water')
  f.advance(60000)
  await b.tickAll()
  assert.deepEqual(f.stats().speak,{pending:1})
  f.advance(1500)
  f.restart()
  resolve('迟到的结果')
  await new Promise(done=>setImmediate(done))
  assert.deepEqual(f.stats().speak,{})
  assert.deepEqual(f.brain.readDiagnostics().days[1].speak,{cancelled:1})
  assert.equal(f.brain.pendingSpeak(),0)
})
