import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {boot} from '../src/index.js'
import {SPEAK_TTL} from '../src/core/contact-delivery.js'
import {EngineHost} from '../../panel/src/engine.js'
import * as configModule from '../src/core/config.js'

const A='web:synthetic-first', B='web:synthetic-other'
const proofKey='outreach:attribution'
const hour=3600e3

function fixture(t,settings={}) {
  const root=mkdtempSync(join(tmpdir(),'contact-attribution-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({timezone:'UTC',modelEnabled:false,
    speakEnabled:true,embedMode:'off',sleepEnabled:false,backupEnabled:false,...settings}))
  let at=Date.UTC(2026,3,5,12)
  const open=()=>boot({dataRoot:root,now:()=>at,chatFetch:()=>assert.fail('offline')})
  let service=open(), b=service.brain
  t.after(()=>{service.stop();rmSync(root,{recursive:true,force:true})})
  async function send(id,payload,windowId=A){
    const row=await b.receive({windowId,eventId:id,payload,judged:{feelings:{}},meaning:new Map()})
    b.endTurn(windowId)
    return row
  }
  async function draft(windowId=A){
    const request=await send('request','请提醒我买去杭州的车票',windowId)
    const row=b.enqueueSpeak('合成提示',{windowId,kind:'spontaneous',reason:'promised',requestId:request.memoryId,revision:request.revision})
    assert.ok(b.speakIntent().ok)
    return row
  }
  async function handed(windowId=A){
    const row=await draft(windowId)
    assert.ok(b.beginSpeak(row))
    assert.ok(b.acceptSpeak(row))
    assert.ok(b.admitSpeak(row.id,windowId))
    assert.ok(b.reportSpeak(row.id,windowId,'output'))
    return row
  }
  return {get b(){return b},send,draft,handed,advance:ms=>{at+=ms},
    proof:()=>b.store.prepare('SELECT value FROM meta WHERE key=?').get(proofKey)?.value,
    save(patch){
      const host=new EngineHost({dataRoot:root})
      Object.assign(host,{brain:b,configModule})
      return host.saveConfig(patch,{actor:'owner'})
    },
    restart(patch){
      assert.ok(service.stop())
      if(patch)configModule.saveConfig(patch,root)
      service=open()
      b=service.brain
      assert.ok(service.restored.ok)
    }}
}

for(const key of ['speakEnabled','engineEnabled','workModeEnabled']){
  test('停机改为禁止主动联系，重启再授权仍不恢复旧回应资格 '+key,async t=>{
    const f=fixture(t)
    const {id}=await f.handed()
    const value=f.b.config[key]
    assert.ok(f.proof())
    f.restart({[key]:!value})
    assert.equal(f.b.config[key],!value)
    assert.equal(f.proof(),undefined)
    f.save({[key]:value})
    assert.equal(f.b.reportSpeak(id,A,'sent'),true)
    assert.equal(f.b.self.snapshot().pending,0)
    await f.send('unrelated','接下来聊点别的')
    assert.equal(f.b.self.snapshot().agency.some(row=>row.name==='reach'),false)
    assert.equal(f.b.readDiagnostics().days[0].delivery.sent,1)
  })
}

for (const failure of ["ABORT,'synthetic'","IGNORE"]) {
  test('面板停用时旧回应资格清除失败，配置和许可同时回滚 '+failure,async t=>{
    const f=fixture(t)
    const row=await f.handed()
    const prior=f.proof()
    f.b.store.exec("CREATE TEMP TRIGGER blocked BEFORE DELETE ON meta WHEN OLD.key='outreach:attribution' BEGIN SELECT RAISE("+failure+"); END")
    assert.throws(()=>f.save({speakEnabled:false}),/config-save-failed/)
    assert.equal(f.b.config.speakEnabled,true)
    assert.equal(f.proof(),prior)
    assert.equal(f.b.canTransmitSpeak(row.id,A,row.revision),true)
    f.restart()
    assert.equal(f.b.config.speakEnabled,true)
    assert.equal(f.proof(),prior)
    f.save({speakEnabled:false})
    f.save({speakEnabled:true})
    assert.equal(f.b.reportSpeak(row.id,A,'delivered'),true)
    assert.equal(f.b.self.snapshot().pending,0)
  })
}

for (const failure of ["ABORT,'synthetic'","IGNORE"]) test('撤销草稿失败时保留原配置和移交权 '+failure,async t=>{
  const f=fixture(t)
  const row=await f.draft()
  f.b.store.exec("CREATE TEMP TRIGGER blocked BEFORE UPDATE ON contact_delivery WHEN NEW.phase='cancelled' BEGIN SELECT RAISE("+failure+"); END")
  assert.throws(()=>f.save({speakEnabled:false}),/config-save-failed/)
  assert.equal(f.b.config.speakEnabled,true)
  assert.equal(f.b.speakStatus(row.id,A).state,'generated')
  f.b.store.exec('DROP TRIGGER blocked')
  f.save({speakEnabled:false})
  assert.equal(f.b.speakStatus(row.id,A).state,'cancelled')
  assert.equal(f.b.beginSpeak(row),false)
})

for(const phase of ['new','withdraw','closed','changed','cancel','forbid','off','work','legacy','invalid']){
  test('迟到回执如实入账，但旧联系不能重新等待回应 '+phase,async t=>{
    const f=fixture(t)
    const {id,requestId}=await f.handed()
    if(phase==='new') {
      // 不前进时钟，严格按交接时的修订号判断先后。
      await f.send('later1','我看到了。')
      await f.send('later2','再聊点别的。')
    }
    if(phase==='withdraw')assert.ok(f.b.memory.vault.withdraw(requestId).ok)
    if(phase==='closed')assert.ok(f.b.memory.vault.setAffairState(requestId,'done').ok)
    if(phase==='changed')f.b.memory.update(requestId,{content:'['+A+'] 请提醒我取书'})
    if(phase==='cancel')await f.send('cancel','取消提醒')
    if(phase==='forbid'){
      await f.send('refuse','别再主动联系我了')
      await f.send('allow','你可以主动联系我了')
      assert.equal(f.b.experience.quiet(A),false)
    }
    if(phase==='off'||phase==='work'){
      const key=phase==='off'?'speakEnabled':'workModeEnabled'
      const original=f.b.config[key]
      f.save({[key]:!original})
      f.save({[key]:original})
    }
    if(phase==='legacy')f.b.store.prepare('DELETE FROM meta WHERE key=?').run(proofKey)
    if(phase==='invalid')f.b.store.prepare("UPDATE meta SET value='malformed' WHERE key=?").run(proofKey)
    f.restart()
    assert.equal(f.b.reportSpeak(id,B,'sent'),false)
    assert.equal(f.b.reportSpeak(id,A,'sent'),true)
    assert.equal(f.b.reportSpeak(id,A,'sent'),false)
    assert.equal(f.b.speakStatus(id,A).state,'sent')
    assert.equal(f.b.readDiagnostics().days[0].delivery.sent,1)
    assert.equal(f.b.pendingSpeak(),0)
    assert.equal(f.b.self.snapshot().pending,0)
    assert.equal(f.b.reportSpeak(id,A,'delivered'),true)
    assert.equal(f.b.self.snapshot().pending,0)
    assert.equal(f.b.canTransmitSpeak(id,A,0),false)
    assert.equal(f.b.store.prepare('SELECT count(*) n FROM contact_requests').get().n,0)
  })
}

for (const lead of ['receive','status','heartbeat']) test('排队超时与新收件同刻，结算不依赖先后顺序 '+lead,async t=>{
  const f=fixture(t)
  const draft=await f.draft()
  assert.ok(f.b.beginSpeak(draft))
  assert.ok(f.b.acceptSpeak(draft))
  f.advance(SPEAK_TTL)
  if (lead==='status') f.b.speakStatus(draft.id,A)
  if (lead==='heartbeat') await f.b.tickAll()
  await f.send('new','我回来了')
  await f.b.tickAll()
  assert.deepEqual(f.b.readDiagnostics().days[0].delivery,{submitting:1,unknown:1})
  f.restart()
  assert.equal(f.b.reportSpeak(draft.id,A,'delivered'),true)
  assert.equal(f.b.reportSpeak(draft.id,A,'delivered'),false)
  assert.deepEqual(f.b.readDiagnostics().days[0].delivery,{submitting:1,unknown:1,delivered:1})
  assert.equal(f.b.self.snapshot().pending,0)
  assert.equal(f.b.pendingSpeak(),0)
})

test('新来信撤销排队时事务失败，下一心跳仍能按原期限结算超时',async t=>{
  const f=fixture(t)
  const draft=await f.draft()
  assert.ok(f.b.beginSpeak(draft))
  assert.ok(f.b.acceptSpeak(draft))
  f.advance(SPEAK_TTL)
  f.b.store.exec("CREATE TEMP TRIGGER abort_input BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT,'synthetic rejection'); END")
  await assert.rejects(f.send('new','我回来了'),/synthetic rejection/)
  f.b.store.exec('DROP TRIGGER abort_input')
  assert.deepEqual(f.b.readDiagnostics().days[0].delivery,{submitting:1})
  await f.b.tickAll()
  assert.deepEqual(f.b.readDiagnostics().days[0].delivery,{submitting:1,unknown:1})
})

test('正常延迟越过草稿有效期，另一私聊新件和重启不剥夺已提交联系的归因',async t=>{
  const f=fixture(t)
  const {id,requestId}=await f.handed()
  assert.ok(f.proof())
  assert.ok(!f.proof().includes(A) && !f.proof().includes(id) && !f.proof().includes(requestId))
  assert.doesNotMatch(f.proof(),/杭州|request|合成提示/)
  await f.send('different','另一窗自己的问题',B)
  f.advance(45*60e3)
  f.restart()
  assert.equal(f.b.canTransmitSpeak(id,A,1),false)
  assert.equal(f.b.reportSpeak(id,A,'sent'),true)
  assert.equal(f.b.self.snapshot().pending,1)
  assert.equal(f.b.reportSpeak(id,A,'delivered'),true)
  assert.equal(f.b.self.snapshot().pending,1)
  assert.equal(f.proof(),undefined)
})

test('两窗超过冷却仍分别未决，重启并反序确认只消费原凭据',async t=>{
  const f=fixture(t)
  const a=await f.handed()
  assert.equal(f.b.reportSpeak(a.id,A,'unknown'),true)
  f.advance(4*hour)
  const b=await f.handed(B)
  assert.equal(f.b.reportSpeak(b.id,B,'unknown'),true)
  f.restart()
  assert.equal(f.b.reportSpeak(b.id,B,'sent'),true)
  assert.equal(f.b.self.snapshot().pending,1)
  assert.ok(f.proof())
  assert.equal(f.b.reportSpeak(a.id,A,'delivered'),true)
  assert.equal(f.b.self.snapshot().pending,2)
  assert.equal(f.proof(),undefined)
  assert.equal(f.b.reportSpeak(a.id,A,'sent'),false)
})

test('交接和首次回执失败时同时回滚归因凭据，重试只结算一次',async t=>{
  const f=fixture(t)
  const d=await f.draft()
  f.b.store.exec("CREATE TEMP TRIGGER block_marker BEFORE INSERT ON meta WHEN NEW.key='outreach:attribution' BEGIN SELECT RAISE(ABORT,'marker fault'); END")
  assert.throws(()=>f.b.beginSpeak(d),/marker fault/)
  assert.equal(f.proof(),undefined)
  assert.equal(f.b.speakStatus(d.id,A).state,'generated')
  assert.equal(f.b.store.prepare('SELECT count(*) n FROM contact_requests').get().n,1)
  f.b.store.exec('DROP TRIGGER block_marker')
  assert.ok(f.b.beginSpeak(d))
  assert.ok(f.b.acceptSpeak(d))
  const before=f.proof()
  f.b.store.exec("CREATE TEMP TRIGGER block_receipt BEFORE INSERT ON meta WHEN NEW.key='outreach:sent' BEGIN SELECT RAISE(ABORT,'receipt fault'); END")
  assert.throws(()=>f.b.reportSpeak(d.id,A,'sent'),/receipt fault/)
  assert.equal(f.proof(),before)
  assert.equal(f.b.speakStatus(d.id,A).state,'queued')
  f.b.store.exec('DROP TRIGGER block_receipt')
  assert.equal(f.b.reportSpeak(d.id,A,'sent'),true)
  assert.equal(f.proof(),undefined)
  assert.equal(f.b.self.snapshot().pending,1)
})

test('明确失败不保留归因，也不因重复回执重建',async t=>{
  const f=fixture(t)
  const d=await f.handed()
  assert.ok(f.proof())
  assert.ok(f.b.reportSpeak(d.id,A,'failed'))
  assert.equal(f.proof(),undefined)
  assert.equal(f.b.reportSpeak(d.id,A,'delivered'),false)
  assert.equal(f.b.self.snapshot().pending,0)
})

test('待取件被真人新消息明确取消后回收标记',async t=>{
  const f=fixture(t)
  const draft=await f.draft()
  assert.ok(f.b.beginSpeak(draft))
  assert.ok(f.b.acceptSpeak(draft))
  await f.send('new-one','我已经在这里了。')
  assert.equal(f.b.speakStatus(draft.id,A).state,'cancelled')
  assert.equal(f.proof(),undefined)
  assert.equal(f.b.reportSpeak(draft.id,A,'sent'),false)
})

test('已交接的跨窗消息不因另一窗拒绝而丢失；绑定同一人拒绝后不恢复旧归因',async t=>{
  const f=fixture(t,{privateSessionGroups:[[A,'other-bound']]})
  const a=await f.handed()
  f.advance(4*hour)
  const b=await f.handed(B)
  await f.send('decline','别主动找我了','other-bound')
  await f.send('reopen','你可以主动联系我了','other-bound')
  f.restart()
  assert.ok(f.b.reportSpeak(a.id,A,'sent'))
  assert.equal(f.b.self.snapshot().pending,0)
  assert.ok(f.b.reportSpeak(b.id,B,'sent'))
  assert.equal(f.b.self.snapshot().pending,1)
  assert.equal(f.proof(),undefined)
})

test('超过四小时后才收到成功回执，仍保留发送冷却，后续无关消息不算旧约定回应',async t=>{
  const f=fixture(t)
  const first=await f.handed()
  await f.send('new-one','收到了，谢谢。')
  f.advance(4*hour)
  assert.ok(f.b.reportSpeak(first.id,A,'delivered'))
  assert.equal(f.b.self.snapshot().pending,0)
  const next=await f.draft(B)
  assert.equal(f.b.beginSpeak(next),false)
  assert.equal(f.b.readDiagnostics().days[0].delivery.delivered,1)
  assert.equal(f.b.speakStatus(first.id,A).state,'delivered')
})

test('交接后发言时段结束不抹掉真实成功回执或原窗有效归因',async t=>{
  const f=fixture(t)
  const d=await f.handed()
  f.advance(8*hour)
  assert.equal(f.b.canSpeak(A),false)
  assert.ok(f.b.reportSpeak(d.id,A,'delivered'))
  assert.equal(f.b.self.snapshot().pending,1)
  assert.equal(f.proof(),undefined)
})

test('无约定的问候也按原窗口核验，归因凭据不能多于投递账本',async t=>{
  const f=fixture(t)
  const rows=[]
  for(let i=0;i<257;i++){
    const windowId='web:dialogue-'+i
    const d=f.b.enqueueSpeak('合成问候',{kind:'spontaneous',reason:'desire',windowId,revision:f.b.experience.snapshot().revision})
    assert.ok(f.b.beginSpeak(f.b.speakIntent().intent))
    assert.ok(f.b.reportSpeak(d.id,windowId,'unknown'))
    rows.push(d)
    f.advance(24*hour)
  }
  const {b}=f
  assert.equal(b.store.prepare('SELECT count(*) n FROM contact_delivery').get().n,256)
  assert.equal(Object.keys(JSON.parse(f.proof())).length,256)
  assert.doesNotMatch(f.proof(),/dialogue|合成问候/)
  assert.equal(b.reportSpeak(rows[0].id,rows[0].windowId,'sent'),false)
  assert.equal(b.self.snapshot().pending,0)
  const latest=rows.at(-1)
  assert.ok(b.reportSpeak(latest.id,latest.windowId,'sent'))
  assert.equal(b.self.snapshot().pending,1)
  assert.equal(Object.keys(JSON.parse(f.proof())).length,255)
  assert.doesNotMatch(JSON.stringify([b.ops(),b.view({countsOnly:true})]),/outreach:attribution|合成问候|web:dialogue/)
})
