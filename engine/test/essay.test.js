import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createNotebook } from '../src/memory/notebook.js'
import { createLLM } from '../src/core/llm.js'
import { ensureStudioSchema } from '../src/core/studio-store.js'
import { createEssayWriter } from '../src/loop/essay.js'

const minute = 60_000
const piece = suffix => JSON.stringify({ title:'窗边', text:'我想把夜色折成一只小船，安静地看它泊在水边。' + suffix })
function fixture(t, options = {}) {
  let time = Date.UTC(2026,0,1,9)
  const now = () => time
  const artistKey = Symbol()
  const store = new DatabaseSync(':memory:')
  ensureStudioSchema(store)
  const notebook = createNotebook({store,now,artistKey})
  const config = {modelTimeoutMs:60000,engineEnabled:true,creativeNotesEnabled:true,museEnabled:true,autoEssayEnabled:true}
  const state = {hour:9.5,mood:0.3,ready:true,idle:true,connected:true,changes:0}
  const calls = []
  const llm = createLLM({store,now,limits:{daily:options.daily ?? 30,sleep:2},provider:async (prompt,opts)=>{
    calls.push({prompt,opts})
    return options.answer ? options.answer(calls.length) : piece(String(calls.length))
  }})
  const open = () => createEssayWriter({store,notebook,artistKey,config,llm,now,
    model:{connected:()=>state.connected},frame:()=>state,notify:()=>state.changes++})
  const writer = open()
  t.after(()=>{writer.close();store.close()})
  return {store,writer,open,notebook,artistKey,config,state,calls,llm,advance:ms=>{time+=ms}}
}

test('主人只触发写作，模型只拿时段和粗粒度心境，正文和回执原子写入',async t=>{
  const {writer,open,store,notebook,calls,state,llm}=fixture(t)
  const owner=notebook.write('PRIVATE_BODY',{book:'PRIVATE_BOOK'})
  state.prompt='PRIVATE_OTHER'
  const id=randomUUID()
  assert.equal((await writer.write({requestId:id,text:'伪造正文'})).reason,'invalid')
  const result=await writer.write(id)
  assert.deepEqual(result,{ok:true,id:'n2'})
  assert.equal(state.changes,1)
  assert.equal(calls.length,1)
  assert.equal(calls[0].opts.purpose,'muse')
  assert.equal(calls[0].opts.gate,'daily')
  assert.equal(llm.usage().buckets.muse.used,1)
  assert.equal(llm.usage().gates.daily.used,1)
  assert.equal(llm.usage().gates.sleep.used,0)
  assert.ok(!JSON.stringify(calls).includes(id))
  assert.doesNotMatch(JSON.stringify(calls),/PRIVATE_|9\.5|0\.3/)
  const note=notebook.read(result.id)
  assert.equal(note.source,'lianxi')
  assert.equal(note.kind,'note')
  assert.equal(note.text,JSON.parse(piece('1')).text)
  assert.equal(notebook.update(note.id,{title:'偷偷改'},1).code,'read-only')
  store.exec("CREATE TRIGGER lock_page BEFORE UPDATE OF book,title,text ON notebook_entries WHEN OLD.source='lianxi' BEGIN SELECT RAISE(ABORT,'immutable'); END")
  assert.equal(notebook.update(note.id,{favorite:true,pinned:true},1).version,2)
  assert.deepEqual(await open().write(id),result)
  assert.equal(calls.length,1)
  assert.equal(notebook.remove(note.id,2),true)
  assert.equal((await writer.write(id)).reason,'duplicate')
  assert.equal(calls.length,1)
  assert.deepEqual(notebook.read(owner.id),owner)
  const ledger=store.prepare('SELECT * FROM studio_requests').all()
  assert.equal(ledger.length,1)
  assert.doesNotMatch(JSON.stringify(ledger),/窗边|夜色|PRIVATE_/)
})

test('自主写作遵守暖机、安静、开关和本地日界，手动独立',async t=>{
  const {writer,open,state,calls,config,advance}=fixture(t)
  config.timezone='UTC'
  advance(20*minute-1)
  await writer.muse()
  advance(1)
  state.idle=false
  await writer.muse()
  state.idle=true
  config.autoEssayEnabled=false
  await writer.muse()
  assert.equal(calls.length,0)
  assert.ok((await writer.write(randomUUID())).ok)
  config.autoEssayEnabled=true
  assert.ok((await writer.muse()).ok)
  const reboot=open()
  advance(14*60*minute+40*minute-1)
  await reboot.muse()
  assert.equal(calls.length,2)
  advance(1)
  assert.ok((await reboot.muse()).ok)
  assert.equal(calls.length,3)
})

test('模型未接、忙、关闭、已满或走神份额耗尽都不调用模型',async t=>{
  const {state,writer,calls,config,notebook}=fixture(t,{daily:3})
  state.connected=false
  assert.equal((await writer.write(randomUUID())).reason,'not-connected')
  state.connected=true
  state.ready=false
  assert.equal((await writer.write(randomUUID())).reason,'busy')
  state.ready=true
  config.workModeEnabled=true
  assert.equal((await writer.write(randomUUID())).reason,'busy')
  config.workModeEnabled=false
  config.creativeNotesEnabled=false
  assert.equal((await writer.write(randomUUID())).reason,'disabled')
  config.creativeNotesEnabled=true
  const full=notebook.write('𠮷'.repeat(10000))
  assert.equal((await writer.write(randomUUID())).reason,'capacity')
  assert.equal(calls.length,0)
  notebook.remove(full.id)
  assert.ok((await writer.write(randomUUID())).ok)
  assert.equal((await writer.write(randomUUID())).reason,'budget')
  assert.equal(calls.length,1)
})

test('写作中阻止重入，晚到结果须复核主人授权、空闲状态和停机',async t=>{
  for (const cause of ['abort','busy','disable','close']) {
    const gate=Promise.withResolvers()
    const {writer,open,state,calls,notebook,config}=fixture(t,{answer:()=>gate.promise})
    const id=randomUUID(), ctrl=new AbortController()
    const task=writer.write(id,ctrl.signal)
    assert.equal((await writer.write(randomUUID())).reason,'busy')
    assert.equal((await open().write(randomUUID())).reason,'busy')
    if(cause==='abort') ctrl.abort()
    if(cause==='busy') state.ready=false
    if(cause==='disable') config.autoEssayEnabled=config.creativeNotesEnabled=false
    if(cause==='close') writer.close()
    gate.resolve(piece('晚到'))
    assert.equal((await task).ok,false)
    assert.equal(calls.length,1)
    assert.equal(notebook.count(),0)
    assert.equal(state.changes,0)
  }
})

test('伪造对话、代用户发言、额外字段、模型失败和重复内容均不入册',async t=>{
  const bad=['[LLM占位] muse','{"title":"x"}',piece('你刚才告诉我一个秘密。'),piece('主人发来消息。'),piece('我刚才和小明聊了一个小时。'),
    JSON.stringify({title:'x',text:'主人用第一人称写的事情。'}),JSON.stringify({...JSON.parse(piece('')),source:'owner'})]
  const {writer,notebook,state,calls}=fixture(t,{answer:n=>{
    if(n<=bad.length)return bad[n-1]
    if(n===bad.length+1)throw Error('SENSITIVE_FAILURE')
    return piece('相同')
  }})
  for(const item of bad) assert.equal((await writer.write(randomUUID())).reason,'bad_response',item)
  const id=randomUUID()
  assert.deepEqual(await writer.write(id),{ok:false,reason:'failed'})
  assert.equal((await writer.write(id)).reason,'duplicate')
  assert.equal(calls.length,bad.length+1)
  assert.equal(notebook.count(),0)
  assert.ok((await writer.write(randomUUID())).ok)
  assert.equal((await writer.write(randomUUID())).reason,'duplicate')
  assert.equal(notebook.count(),1)
  assert.equal(state.changes,1)
})

test('入册回执失败回滚整页，不泄漏异常，不与外部画稿和用户编号冲突',async t=>{
  const {writer,store,notebook,state,calls}=fixture(t)
  const id=randomUUID()
  store.prepare("INSERT INTO studio_requests VALUES (?,'paint','fixture','running',null,null,1,1)").run(id)
  store.exec("CREATE TRIGGER fail_note BEFORE UPDATE OF state ON studio_requests WHEN NEW.kind='note' AND NEW.state='succeeded' BEGIN SELECT RAISE(ABORT,'SECRET'); END")
  assert.deepEqual(await writer.write(id),{ok:false,reason:'storage'})
  assert.equal(notebook.count(),0)
  assert.equal(state.changes,0)
  store.exec('DROP TRIGGER fail_note')
  assert.equal((await writer.write(id)).reason,'duplicate')
  assert.equal(calls.length,1)
  assert.equal(store.prepare('SELECT state FROM studio_requests WHERE request_id=?').get(id).state,'running')
})

test('自动尝试即使失败也不得在同一日重新扣款',async t=>{
  const {writer,advance,calls,open,config}=fixture(t,{answer:()=>''})
  config.timezone='UTC'
  advance(20*minute)
  assert.equal((await writer.muse()).ok,false)
  const again=open()
  advance(14*60*minute)
  await again.muse()
  assert.equal(calls.length,1)
})

test('改小后按当天已发起次数判断，回拨不能重获次数，坏配置不能当作不限',async t=>{
  const {writer,config,advance,calls}=fixture(t)
  config.timezone='UTC'
  advance(30*minute)
  config.autoEssayDailyLimit=2
  assert.equal((await writer.muse()).ok,true)
  advance(30*minute)
  assert.equal((await writer.muse()).ok,true)
  advance(-minute)
  config.autoEssayDailyLimit=0
  assert.equal((await writer.muse()).ok,false)
  advance(2*minute)
  for (const limit of [1,2,-1,1.5,'0',null]) {
    config.autoEssayDailyLimit=limit
    assert.equal((await writer.muse()).ok,false)
  }
  assert.equal(calls.length,2)
  config.autoEssayDailyLimit=3
  assert.equal((await writer.muse()).ok,true)
  assert.equal(calls.length,3)
})

test('自动随笔按配置时区换日。跨重启沿用旧账，缺项默认一次',async t=>{
  const {writer,open,config,calls,advance}=fixture(t)
  config.timezone='Asia/Tokyo'
  assert.equal(config.autoEssayDailyLimit,undefined)
  advance(20*minute)
  assert.ok((await writer.muse()).ok)
  writer.close()
  const reboot=open()
  advance(340*minute-1)
  assert.equal((await reboot.muse()).ok,false)
  advance(1)
  assert.ok((await reboot.muse()).ok)
  assert.equal((await reboot.muse()).ok,false)
  assert.equal(calls.length,2)
  reboot.close()
})

test('不限自动篇数时日常与走神额度仍限制模型开销',async t=>{
  const f=fixture(t)
  f.config.autoEssayDailyLimit=0
  f.advance(20*minute)
  const cap=f.llm.usage().buckets.muse.limit
  assert.ok(cap>=2 && cap<f.llm.usage().gates.daily.limit)
  for(let i=0;i<cap;i++) assert.ok((await f.writer.muse()).ok)
  assert.equal(f.llm.checkBudget('daily'),true)
  assert.deepEqual(await f.writer.muse(),{ok:false,reason:'budget'})
  assert.equal(f.calls.length,cap)
  const daily=fixture(t,{daily:2})
  daily.config.autoEssayDailyLimit=0
  daily.advance(20*minute)
  for(let i=0;i<2;i++) assert.ok((await daily.llm.call('合成判读',{purpose:'judge'})).ok)
  assert.deepEqual(await daily.writer.muse(),{ok:false,reason:'budget'})
  assert.equal(daily.calls.length,2)
})

test('自定义两次，失败与中断各占一次，重启不重发，手动写作独立',async t=>{
  const entered=Promise.withResolvers(),gate=Promise.withResolvers()
  const f=fixture(t,{answer:async n=>{
    if(n===1) return 'invalid'
    if(n===2) {entered.resolve();await gate.promise}
    return piece(String(n))
  }})
  f.config.timezone='UTC'
  f.config.autoEssayDailyLimit=2
  f.advance(20*minute)
  assert.equal((await f.writer.muse()).reason,'bad_response')
  const pending=f.writer.muse()
  await entered.promise
  f.writer.interrupt({autoOnly:true})
  gate.resolve()
  assert.equal((await pending).reason,'cancelled')
  f.writer.close()
  const reboot=f.open()
  f.advance(20*minute)
  assert.equal((await reboot.muse()).ok,false)
  assert.equal(f.calls.length,2)
  assert.ok((await reboot.write(randomUUID())).ok)
  assert.equal(f.calls.length,3)
  reboot.close()
})

test('写作用较短的用户超时，授权取消或输入不合法时不提交',async t=>{
  const {writer,config,calls,notebook}=fixture(t)
  config.modelTimeoutMs=1500
  assert.equal((await writer.write(randomUUID(),AbortSignal.abort())).reason,'cancelled')
  assert.equal((await writer.write(randomUUID(),{text:'外来内容'})).reason,'invalid')
  assert.equal(calls.length,0)
  assert.ok((await writer.write(randomUUID())).ok)
  assert.equal(calls[0].opts.timeoutMs,1500)
  config.modelTimeoutMs=90000
  assert.ok((await writer.write(randomUUID())).ok)
  assert.equal(calls[1].opts.timeoutMs,30000)
  assert.equal(notebook.count(),2)
})

test('恢复时只收回已失效的随笔占用，迟到的结果不覆盖新页',async t=>{
  const waiting=Promise.withResolvers()
  const {writer,open,advance,notebook,store,calls}=fixture(t,{answer:n=>n===1 ? waiting.promise : piece('新稿')})
  const oldId=randomUUID()
  const original=writer.write(oldId)
  const second=open()
  assert.equal((await second.write(randomUUID())).reason,'busy')
  advance(minute+1)
  assert.ok((await second.write(randomUUID())).ok)
  waiting.resolve(piece('过期'))
  assert.equal((await original).ok,false)
  assert.equal((await second.write(oldId)).reason,'duplicate')
  assert.equal(calls.length,2)
  assert.equal(notebook.count(),1)
  assert.ok(notebook.read('n1').text.endsWith('新稿'))
  const states=store.prepare("SELECT state FROM studio_requests WHERE kind='note' ORDER BY created").all()
  assert.deepEqual(states.map(r=>r.state),['unknown','succeeded'])
})

test('写作中工作室仍可登记画稿，绘图查询只接受真正的画作编号',async t=>{
  const {createStudio}=await import('../src/core/studio.js')
  const waiting=Promise.withResolvers()
  const {writer,store,notebook,artistKey}=fixture(t,{answer:()=>waiting.promise})
  const studio=createStudio({store,notebook,artistKey,paintings:{albumEntries:()=>[]}})
  const id=randomUUID()
  const running=writer.write(id)
  const active=store.prepare("SELECT request_id FROM studio_requests WHERE kind='note' AND state='running'").get()
  assert.ok(active)
  assert.equal(studio.run({action:'paint.status',requestId:active.request_id}).reason,'invalid')
  assert.equal(studio.run({action:'paint.status',requestId:id}).reason,'not-found')
  assert.ok(studio.jot({book:'画稿',title:'月亮',kind:'draft',text:'青山与月亮'},id,artistKey).ok)
  store.prepare("INSERT INTO studio_requests VALUES (?,'paint','fixture','running',null,null,1,1)").run(randomUUID())
  waiting.resolve(piece('新稿'))
  const result=await running
  assert.equal(result.ok,true)
  assert.equal(studio.run({action:'notes.update',id:result.id,expectedVersion:1,patch:{text:'改写'}}).reason,'read-only')
  assert.equal(studio.run({action:'notes.update',id:result.id,expectedVersion:1,patch:{pinned:true}}).note.pinned,true)
  assert.equal(notebook.read('n1').kind,'draft')
  assert.equal(store.prepare("SELECT count(*) n FROM studio_requests WHERE kind='paint' AND state='running'").get().n,1)
  studio.close()
})

test('开始前须落占用，不能认领其他回执或取回其他栏目正文',async t=>{
  const {writer,store,notebook,calls}=fixture(t)
  const owner=notebook.write('含私密原文的用户笔记')
  for (const method of ['snapshot','read','list']) notebook[method]=()=>assert.fail('写作不能查阅本子')
  store.exec("CREATE TRIGGER stop_note BEFORE INSERT ON studio_requests WHEN NEW.kind='note' BEGIN SELECT RAISE(ABORT,'private'); END")
  assert.deepEqual(await writer.write(randomUUID()),{ok:false,reason:'storage'})
  assert.equal(calls.length,0)
  store.exec('DROP TRIGGER stop_note')
  const id=randomUUID()
  store.prepare("INSERT INTO studio_requests VALUES (?,'note','fixture','succeeded',?,null,1,1)").run(id,owner.id)
  assert.deepEqual(await writer.write(id),{ok:true,id:'n2'})
  assert.equal(calls.length,1)
  assert.doesNotMatch(JSON.stringify(calls),/私密原文/)
  const previouslyUsed=store.prepare("SELECT request_id FROM studio_requests WHERE result_id='n2'").get().request_id
  assert.equal((await writer.write(previouslyUsed)).reason,'invalid')
  assert.equal(calls.length,1)
})
