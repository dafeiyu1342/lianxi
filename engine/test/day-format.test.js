import test from 'node:test'
import assert from 'node:assert/strict'
import {cpSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {boot} from '../src/index.js'
import {openStore} from '../src/core/store.js'
import {dayKey} from '../src/core/day.js'
import {createExperience,sessionKey} from '../src/core/experience.js'
import {createWillpower} from '../src/core/willpower.js'
import {createPsyche} from '../src/emotion/psyche.js'
import {createLoop} from '../src/loop/loop.js'
import {createTunnel} from '../src/memory/tunnel.js'
import {createConsequence} from '../src/memory/consequence.js'

const zone=Intl.DateTimeFormat().resolvedOptions().timeZone
const start=Date.UTC(2026,11,28,13)
const day=86400e3
function root(t) {
  const dir=mkdtempSync(join(tmpdir(),'same-day-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
function startBrain(dir,timezone,now) {
  writeFileSync(join(dir,'config.json'),JSON.stringify({
    timezone,modelEnabled:false,modelJudgeEnabled:false,embedMode:'off',deepTidyHour:new Date(start).getHours(),
    sleepEnabled:true,speakEnabled:false,museEnabled:false,backupEnabled:false,retentionEnabled:false,
  }))
  return boot({dataRoot:dir,now,chatFetch:()=>assert.fail('offline')})
}

for (const initial of [null, zone]) {
  const next=initial?null:zone
  test('同一日期沿用既有会话和否决账键，切时区并重启仍不重复 '+initial,async t=>{
    const dir=root(t), label=dayKey(start,initial)
    let at=start, service=startBrain(dir,initial,()=>at)
    t.after(()=>service.stop())
    let b=service.brain
    const send=(windowId,eventId)=>b.receive({windowId,eventId,payload:'合成问候',judged:{feelings:{}},meaning:new Map()})
    b.config.willpowerLimit=1
    await send('a','first')
    assert.equal(b.willpower.spend().ok,true)
    b.config.timezone=next
    assert.equal(b.willpower.spend().ok,false)
    await send('a','second')
    assert.equal(b.experience.relationship('a').chatDays,1)
    assert.equal(service.stop(),true)
    service=startBrain(dir,next,()=>at)
    b=service.brain
    b.config.willpowerLimit=1
    assert.equal(b.willpower.spend().ok,false)
    await send('a','third')
    await send('b','fourth')
    assert.equal(b.experience.summary().chatDays,1)
    assert.equal(b.experience.summary().turns,4)
    for(const table of ['contact_days','relationship_days','experiences']){
      const days=b.store.prepare('SELECT DISTINCT day FROM '+table).all().map(r=>r.day)
      assert.deepEqual(days,[label])
    }
    at+=day
    await send('a','tomorrow')
    assert.equal(b.experience.relationship('a').chatDays,2)
    assert.equal(b.willpower.spend().ok,true)
  })

  test('整理闹钟按同一日判定，包括快照恢复 '+initial,async t=>{
    const dir=root(t)
    let at=start,service=startBrain(dir,initial,()=>at)
    t.after(()=>service.stop())
    assert.ok(await service.brain.maybeDeepTidy())
    const saved=service.brain.view().lastDeepTidy
    assert.equal(saved,dayKey(start,initial))
    service.brain.config.timezone=next
    assert.equal(await service.brain.maybeDeepTidy(),null)
    assert.equal(service.stop(),true)
    service=startBrain(dir,next,()=>at)
    assert.equal(service.brain.view().lastDeepTidy,saved)
    assert.equal(await service.brain.maybeDeepTidy(),null)
    at+=day
    assert.ok(await service.brain.maybeDeepTidy())
  })

  test('日结已提交但新快照还没写时切换同一时区，不重复整理 '+initial,async t=>{
    const dir=root(t),copy=root(t)
    let at=start
    const first=startBrain(dir,initial,()=>at)
    try {
      first.brain.watchdog.snapshot()
      cpSync(join(dir,'snapshots'),join(copy,'snapshots'),{recursive:true})
      assert.ok((await first.brain.maybeDeepTidy()).offline)
    } finally { first.stop() }
    cpSync(join(dir,'state.db'),join(copy,'state.db'))
    const recovered=startBrain(copy,next,()=>at)
    t.after(()=>recovered.stop())
    assert.ok(recovered.restored.ok)
    assert.equal(recovered.brain.view().lastDeepTidy,dayKey(start,initial))
    assert.equal(recovered.brain.maybeDeepTidy(),null)
    at+=day
    assert.ok((await recovered.brain.maybeDeepTidy()).offline)
  })

  test('聊天、习惯、练习和走神以日期去重，保留旧标签 '+initial,()=>{
    let at=start,tz=initial
    const options={now:()=>at,timezone:()=>tz}
    const p=createPsyche(options),c=createConsequence(options),g=createTunnel(options)
    const n=g.plant('合成计时样本',{id:'item'})
    const loop=createLoop({...options,random:()=>0})
    loop.setPromised(true)
    const step=()=>{
      p.meet()
      g.recollect(n,1,at)
      c.act('合成简短回复')
      c.consequence(1)
      loop.tick()
    }
    step()
    tz=next
    step()
    assert.deepEqual(p.state().chatDays,[dayKey(start,initial)])
    assert.equal(n.practiceDays,1)
    assert.deepEqual(c.state().acts.short.days,[dayKey(start,initial)])
    assert.equal(loop.status().museCalls,2)
    at+=day
    step()
    assert.equal(p.snapshot().chatDays,2)
    assert.equal(n.practiceDays,2)
    assert.equal(c.state().acts.short.days.length,2)
    assert.equal(loop.status().museCalls,1)
  })
}

test('旧格式与 ISO 账并存只累计原数，新增一次仅增加一格，旧快照不能覆盖账',t=>{
  const db=openStore(root(t))
  t.after(()=>db.close())
  const legacy='willpower:'+dayKey(start),iso='willpower:'+dayKey(start,zone)
  const add=db.prepare('INSERT INTO meta(key,value) VALUES (?,?)')
  add.run(legacy,'2');add.run(iso,'1')
  const w=createWillpower({now:()=>start,store:db,limit:4})
  assert.equal(w.remaining(),1)
  assert.equal(w.spend().ok,true)
  assert.equal(w.spend().ok,false)
  assert.equal(db.prepare('SELECT value FROM meta WHERE key=?').get(legacy).value,'2')
  assert.equal(db.prepare('SELECT value FROM meta WHERE key=?').get(iso).value,'2')
  const again=createWillpower({now:()=>start,store:db,limit:4,timezone:zone})
  again.loadState({day:dayKey(start),used:1,limit:4})
  assert.equal(again.remaining(),0)
})

test('不同会话旧日期格式混用只沿用各自的键，不改历史值',async t=>{
  const service=startBrain(root(t),zone,()=>start)
  t.after(()=>service.stop())
  const b=service.brain
  b.config.privateSessionGroups=[['a','c']]
  for (const [scope,tag] of [['a',dayKey(start)],['b',dayKey(start,zone)]]) {
    b.store.prepare('INSERT INTO contact_days(session_hash,day,turns) VALUES (?,?,?)').run(sessionKey(scope),tag,3)
  }
  for (const id of ['a','b']){
    await b.receive({windowId:id,eventId:'same',payload:'合成问候',judged:{feelings:{}},meaning:new Map()})
    const rows=b.store.prepare('SELECT day,turns FROM contact_days WHERE session_hash=?').all(sessionKey(id))
    assert.equal(rows.length,1)
    assert.equal(rows[0].turns,4)
    assert.equal(rows[0].day,dayKey(start,id==='a'?null:zone))
  }
  await b.receive({windowId:'c',eventId:'also',payload:'合成问候',judged:{feelings:{}},meaning:new Map()})
  assert.equal(b.experience.relationship('a').chatDays,1)
  assert.equal(b.store.prepare('SELECT day FROM contact_days WHERE session_hash=?').get(sessionKey('c')).day,dayKey(start))
})

test('同窗已有两份日期键时，当天的感谢不冲掉另一键的冲突',t=>{
  const store=openStore(root(t))
  t.after(()=>store.close())
  const x=createExperience({store,config:{timezone:'UTC',feelEnabled:false}})
  const scope=sessionKey('a'), at=Date.UTC(2026,1,3,1)
  for (const [label,conflict] of [['Tue Feb 03 2026',at],['2026-02-03',null]]) {
    store.prepare('INSERT INTO contact_days(session_hash,day,turns) VALUES(?,?,?)').run(scope,label,1)
    store.prepare('INSERT INTO relationship_days(session_hash,day,visits,visit_at,conflict_at) VALUES(?,?,?,?,?)')
      .run(scope,label,1,at,conflict)
  }
  const legacy=store.prepare('SELECT * FROM relationship_days WHERE day=?')
  const prior=legacy.get('Tue Feb 03 2026')
  const thanks=hours=>x.loadState(x.commit({key:'t'+hours,at:at+hours*3600e3,windowId:'a',
    source:'human',memoryId:null,relationSignal:'support'},{}))
  thanks(7)
  assert.equal(store.prepare('SELECT count(*) n FROM relationship_days').get().n,2)
  assert.deepEqual(legacy.get('Tue Feb 03 2026'),prior)
  assert.equal(legacy.get('2026-02-03').support_at,null)
  thanks(24)
  assert.equal(legacy.get('2026-02-04').support_at,at+day)
})

test('前一天的两份旧账不会被选为今天的余额，也不会被改写',t=>{
  const db=openStore(root(t))
  t.after(()=>db.close())
  for (const tz of [null,zone]) {
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('willpower:'+dayKey(start-day,tz),'2')
  }
  const before=db.prepare("SELECT key,value FROM meta WHERE key LIKE 'willpower:%' ORDER BY key").all()
  const w=createWillpower({now:()=>start,store:db,limit:1,timezone:zone})
  assert.equal(w.spend().ok,true)
  assert.equal(w.spend().ok,false)
  for (const row of before) assert.equal(db.prepare('SELECT value FROM meta WHERE key=?').get(row.key).value,row.value)
})

for(const prior of [1,11]) test('同日两行按最近有效来访和合计上限判定新增，原访次 '+(prior+1),t=>{
  const store=openStore(root(t))
  t.after(()=>store.close())
  const x=createExperience({store,config:{timezone:'UTC',feelEnabled:false}})
  const scope=sessionKey('a'), at=Date.UTC(2026,1,3,8), minute=60_000
  for(const [label,count,last] of [['Tue Feb 03 2026',prior,at],['2026-02-03',1,at-60*minute]]) {
    store.prepare('INSERT INTO contact_days(session_hash,day,turns) VALUES(?,?,?)').run(scope,label,count)
    store.prepare('INSERT INTO relationship_days(session_hash,day,visits,visit_at) VALUES(?,?,?,?)')
      .run(scope,label,count,last)
  }
  const receive=delay=>x.loadState(x.commit({key:'msg'+delay,at:at+delay,windowId:'a',source:'human',memoryId:null},{}))
  receive(30*minute-1)
  assert.equal(x.summary().visits,prior+1)
  receive(30*minute)
  assert.equal(x.summary().visits,prior===11 ? 12 : 3)
  assert.equal(x.summary().turns,prior+3)
  assert.equal(store.prepare('SELECT count(*) n FROM relationship_days').get().n,2)
  assert.equal(store.prepare('SELECT visits FROM relationship_days WHERE day=?').get('Tue Feb 03 2026').visits,prior)
})

test('两份旧联系只有一行有真实到访时间，不能靠另一行的轮次回退增加访次',t=>{
  const store=openStore(root(t))
  t.after(()=>store.close())
  const x=createExperience({store,config:{timezone:'UTC',feelEnabled:false}})
  const session=sessionKey('a'), at=Date.UTC(2026,1,3,8)
  const old='Tue Feb 03 2026', iso='2026-02-03'
  for (const [key,turns] of [[old,11],[iso,1]]) {
    store.prepare('INSERT INTO contact_days(session_hash,day,turns) VALUES(?,?,?)').run(session,key,turns)
  }
  store.prepare('INSERT INTO relationship_days(session_hash,day,visits,visit_at) VALUES(?,?,?,?)').run(session,old,11,at)
  const visits=()=>store.prepare('SELECT day,visits,visit_at FROM relationship_days').all()
  const saved=visits()
  for (const delay of [1,3600e3]) {
    x.loadState(x.commit({key:'t'+delay,at:at+delay,windowId:'a',source:'human',memoryId:null},{}))
    assert.equal(x.summary().visits,12)
    assert.deepEqual(visits(),saved)
  }
  assert.equal(x.summary().turns,14)
})

test('不同机器时区从旧的同日标签恢复到 UTC，按原日历定位，不按新机器午夜解析',t=>{
  const db=openStore(root(t))
  t.after(()=>db.close())
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('willpower:Tue Feb 03 2026','1')
  let at=Date.UTC(2026,1,3,23,59,59,999)
  const w=createWillpower({now:()=>at,store:db,limit:1,timezone:'UTC'})
  assert.equal(w.spend().ok,false)
  at++
  assert.equal(w.spend().ok,true)
  assert.equal(w.snapshot().day,'2026-02-04')
})

test('双键均缺来访时间时保留原计数，不发明历史间隔，未满的当天仍按原规则增加',t=>{
  const store=openStore(root(t))
  t.after(()=>store.close())
  const at=Date.UTC(2026,1,3,8)
  for(const [old,iso] of [[7,7],[12,1],[1,12],[11,1],[1,1]]){
    const x=createExperience({store,config:{timezone:'UTC',feelEnabled:false}})
    const windowId=old+'-'+iso, scope=sessionKey(windowId)
    for(const [date,count] of [['Tue Feb 03 2026',old],['2026-02-03',iso]]){
      store.prepare('INSERT INTO contact_days(session_hash,day,turns) VALUES(?,?,?)').run(scope,date,count)
    }
    const before=x.summary().visits
    const receive=ms=>x.loadState(x.commit({key:windowId+'-'+ms,at:at+ms,windowId,source:'human',memoryId:null},{}))
    receive(0)
    const extra=old+iso<12 ? 1 : 0
    assert.equal(x.summary().visits,before+extra,windowId)
    const rows=store.prepare('SELECT visits,visit_at,visit_gaps FROM relationship_days WHERE session_hash=?').all(scope)
    assert.equal(rows.length,1)
    assert.equal(rows[0].visits,iso+extra)
    assert.equal(rows[0].visit_at,at)
    assert.equal(rows[0].visit_gaps,'[]')
    receive(1)
    assert.equal(x.summary().visits,before+extra,windowId)
  }
})

test('真正跨日跟随配置，而不是把同一时刻的两个日期误合并',()=>{
  const at=Date.UTC(2026,11,28,18)
  let tz='UTC'
  const w=createWillpower({now:()=>at,timezone:()=>tz,limit:1})
  assert.equal(w.spend().ok,true)
  tz='Asia/Shanghai'
  assert.equal(w.snapshot().day,'2026-12-29')
  assert.equal(w.spend().ok,true)
})
