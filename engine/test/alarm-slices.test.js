import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as turn } from 'node:timers/promises'
import { boot } from '../src/index.js'

function setup(t, size = 0) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'tidy-slice-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    timezone:'UTC', deepTidyHour:4, modelEnabled:false, embedMode:'off', backupEnabled:false,
    sleepEnabled:true, speakEnabled:false, museEnabled:false, localDrawingEnabled:false,
  }))
  let at = Date.UTC(2026, 4, 3, 4, 10)
  let runtime = boot({dataRoot, now:()=>at})
  t.after(() => { runtime.stop(); rmSync(dataRoot, {recursive:true, force:true}) })
  const b = runtime.brain
  b.clock.loadState({...b.clock.state(), awakeMs:60000})
  for (let i = 0; i < size; i++) {
    b.memory.add({id:'e'+i, layer:'contextual', content:'今天在花园给紫罗兰浇水 '+i,
      tags:['origin:user','record:speech'], session:'window-'+(i % 2)})
  }
  return {b, dataRoot, advance:ms=>{at+=ms}, restart() {
    assert.ok(runtime.stop())
    runtime = boot({dataRoot, now:()=>at})
    assert.equal(runtime.restored.ok, true)
    assert.equal(runtime.restored.skipped, 0)
    return runtime.brain
  }}
}

function unlocked(b) {
  // 兼容 Node 22.13 上还没有 isTransaction 的情形。
  b.store.exec('BEGIN IMMEDIATE; ROLLBACK')
}

test('闹钟整理主动让出事件循环，真人收件后旧任务不能结束新一轮的睡眠', async t => {
  const { b } = setup(t, 192)
  let done = false
  const task = b.maybeDeepTidy().finally(()=>{done=true})
  await turn()
  assert.equal(done, false)
  unlocked(b)
  const received = await b.receive({windowId:'window-0', eventId:'new', payload:'我回来啦'})
  assert.ok(received.ok)
  assert.equal(b.forceAsleep(), true)
  assert.equal((await task).interrupted, true)
  assert.equal(b.clock.snapshot().asleep, true)
  assert.equal(b.sleep.state().sleptAt, 0)
  assert.equal(b.experience.snapshot().revision, 1)
})

test('整理中的快照和关停都保留入场前的清醒时间，真正入睡仍可恢复', async t => {
  const ctx = setup(t)
  const p = ctx.b.maybeDeepTidy()
  const checkpoint = ctx.b.watchdog.snapshot()
  assert.ok(checkpoint)
  const next = ctx.restart()
  assert.equal((await p).interrupted, true)
  assert.equal(next.clock.snapshot().asleep, false)
  assert.equal(next.clock.state().awakeMs, 60000)
  assert.equal(next.sleep.state().sleptAt, 0)
  assert.equal(next.forceAsleep(), true)
  assert.equal(ctx.restart().clock.snapshot().asleep, true)
})

test('只在完整收尾后跨重启保存日闸，次日恢复正常', async t => {
  const ctx = setup(t, 65)
  const result = await ctx.b.maybeDeepTidy()
  assert.equal(result.consolidated.merged, 65)
  assert.equal(result.consolidated.groups.length, 17)
  assert.equal(result.grown.length, 17)
  const b = ctx.restart()
  assert.equal(b.maybeDeepTidy(), null)
  ctx.advance(86400000)
  assert.ok((await b.maybeDeepTidy()).offline)
})

test('首个整理起点无法保存时不提交孤立产物', async t=>{
  const ctx=setup(t,8)
  ctx.b.store.exec(`CREATE TEMP TRIGGER skip_floor BEFORE INSERT ON meta
    WHEN NEW.key='alarm_products_after' BEGIN SELECT RAISE(IGNORE); END`)
  assert.match((await ctx.b.maybeDeepTidy()).error,/整理起点/)
  assert.equal(ctx.b.memory.count({layer:'knowledge'}),0)
  assert.equal(ctx.b.sleep.state().lastDeepTidy,null)
  const next=ctx.restart()
  assert.ok((await next.maybeDeepTidy()).offline)
  assert.equal(next.memory.count({layer:'knowledge'}),2)
})

test('写日结回执失败不能消费因果证据，已提交的摘要在重启重试后仍只有一份', async t => {
  const ctx=setup(t,4)
  const {b}=ctx
  for (let i=0;i<3;i++) b.cause.retain({cause:'炉子',effect:'烫',value:-0.8})
  b.store.exec(`CREATE TEMP TRIGGER skip_receipt BEFORE INSERT ON meta
    WHEN NEW.key='alarm_completed_day' BEGIN SELECT RAISE(IGNORE); END`)
  assert.match((await b.maybeDeepTidy()).error,/日结回执/)
  assert.equal(b.sleep.state().lastDeepTidy,null)
  assert.equal(b.cause.edges().length,0)
  assert.equal(b.memory.count({layer:'knowledge'}),2)
  assert.ok(b.audit.verify().ok)
  const next=ctx.restart()
  assert.ok((await next.maybeDeepTidy()).offline)
  assert.equal(next.sleep.state().lastDeepTidy,'2026-05-03')
  assert.equal(next.cause.edges().length,1)
  assert.equal(next.memory.count({layer:'knowledge'}),2)
  assert.ok(next.audit.verify().ok)
})

test('整理产物在后续等待中被撤回，不会借旧正文重回隧道', async t => {
  const {b} = setup(t)
  const rows = ['星桥的草坪开出紫罗兰','星桥的草坪旁铺了石板路']
  for (const [i,text] of rows.entries()) {
    const id='u'+i
    b.memory.add({id,session:'garden',content:'[garden] '+text,tags:['origin:user','record:speech']})
    b.memory.add({id:id+'-jot',session:'garden',content:text,tags:['origin:user','record:speech','jot','source-id:'+id]})
  }
  let removed
  const result = await b.sleepCycle({reason:'alarm',llm:async ({purpose})=>{
    if (purpose==='generalize') return {text:'这是一条待撤回的常识'}
    if (!removed) {
      removed=b.store.prepare("SELECT id FROM nodes WHERE tags LIKE '%record:generalization%'").get()?.id
      assert.equal(b.memory.vault.withdraw('u0').ok,true)
    }
    return {}
  }})
  assert.ok(removed && b.memory.isDetached(removed))
  assert.equal(result.interrupted,true)
  assert.equal(b.sleep.state().sleptAt,0)
  assert.equal(b.sleep.state().lastDeepTidy,null)
  assert.ok(!b.tunnel.node(removed))
  assert.ok(!result.grown?.includes(removed))
  assert.equal(b.audit.verify().ok, true)
})


test('摘要按批一起提交，批间可收件，当前组不留半条来源', async t => {
  const ctx = setup(t, 192)
  const {b} = ctx
  const silence = b.memory.silence
  let cut
  b.memory.silence = (id, reason) => {
    const result = silence(id, reason)
    if (!cut && reason==='consolidated') cut = turn().then(async()=>{
      unlocked(b)
      const partial = b.memory.count({layer:'knowledge'})
      const response = await b.receive({windowId:'window-1',eventId:'interrupt',payload:'那棵树刚发芽'})
      return {partial, response}
    })
    return result
  }
  const phase = await b.maybeDeepTidy()
  const {partial,response} = await cut
  assert.ok(partial>0 && partial<48)
  assert.equal(phase.interrupted,true)
  assert.ok(response.ok)
  assert.equal(b.memory.count({layer:'knowledge'}),partial)
  const next = ctx.restart()
  assert.equal(next.experience.snapshot().revision,1)
  assert.equal(next.sleep.state().sleptAt,0)
  const saved = next.memory.list({layer:'knowledge',limit:null})
  assert.equal(saved.length,partial)
  for (const row of saved) {
    assert.equal(row.tags.filter(x=>x.startsWith('derived-from:')).length,4)
    assert.ok(next.tunnel.node(row.id))
  }
  assert.ok((await next.maybeDeepTidy()).offline)
  const summaries = next.memory.list({layer:'knowledge',limit:null})
  const references = summaries.flatMap(row=>row.tags.filter(x=>x.startsWith('derived-from:e')))
  assert.equal(references.length,192)
  assert.equal(new Set(references).size,192)
  assert.equal(next.audit.verify().ok,true)
})

test('同批第二次归并失败，回滚本批且不种半份产物',async t=>{
  const {b}=setup(t,32)
  let n=0
  const silence=b.memory.silence
  b.memory.silence=(id,reason)=>{
    if (reason==='consolidated' && ++n===5) throw Error('模拟归并出错')
    return silence(id,reason)
  }
  await assert.rejects(b.sleepCycle({reason:'alarm'}), /模拟归并出错/)
  assert.equal(b.memory.count({layer:'knowledge'}),0)
  assert.ok(Array.from({length:32},(_,i)=>b.memory.get('e'+i)).every(r=>!r.silenced))
  assert.equal(b.tunnel.nodes.length,0)
  assert.equal(b.audit.verify().ok,true)
})


for (const phase of ['generalization','reflection']) {
  test('已提交的'+(phase==='reflection'?'反思':'常识')+'在批间中断和重启后有唯一关联', async t=>{
    const ctx=setup(t,100)
    const {b}=ctx
    for (const [i,text] of ['我喜欢星桥草坪边紫罗兰开花','我喜欢星桥草坪旁石板路'].entries()) {
      const id='u'+i
      b.memory.add({id,session:'garden',content:'[garden] '+text,tags:['record:speech','origin:user']})
      b.memory.add({id:id+'-j',session:'garden',content:text,tags:['record:speech','origin:user','jot','source-id:'+id]})
    }
    const job=b.maybeDeepTidy()
    const find=()=>b.memory.list({limit:null,filter:r=>r.tags.includes('record:'+phase)})
    for (let i=0;i<30&&!find().length;i++) await turn()
    const links = find()
    assert.equal(links.length,1)
    assert.equal(b.sleep.state().sleptAt,0)
    unlocked(b)
    await b.receive({windowId:'garden',eventId:'return',payload:'早上好'})
    assert.equal((await job).interrupted,true)
    const next=ctx.restart()
    const count=()=>next.tunnel.nodes.filter(x=>!x.copyOf && !x.shell && (x.memId||x.id)===links[0].id).length
    assert.equal(count(),1)
    assert.ok((await next.maybeDeepTidy()).offline)
    assert.equal(count(),1)
  })
}


test('普通心跳不把整理当成睡醒，状态页显示真实清醒时长', async t=>{
  const ctx=setup(t,64)
  ctx.advance(8*3600e3)
  const {b}=ctx
  b.clock.tick()
  b.config.deepTidyHour=b.clock.hourOf()
  const awake=b.clock.snapshot().awakeHours
  const job=b.maybeDeepTidy()
  await turn()
  const visible=b.status()
  assert.equal(visible.sleeping.asleep,false)
  assert.deepEqual(await b.interact('pat',{eventId:'pause-pat'}),{ok:false,reason:'tidying'})
  assert.equal(visible.clock.asleep,false)
  assert.equal(visible.clock.awakeHours,awake)
  assert.equal(Object.hasOwn(visible.clock,'lastSeen'),false)
  ctx.advance(1000)
  await b.tickAll()
  assert.equal((await job).consolidated.merged,64)
  assert.equal(b.clock.snapshot().asleep,false)
})

for (const cancel of ['none','message','wake','stop']) {
  test('晚安接在闹钟整理之后，新的决定优先 '+({none:'正常入睡',message:'新消息',wake:'唤醒',stop:'关停'})[cancel],async t=>{
    const ctx=setup(t,4)
    const {b}=ctx
    const job=b.maybeDeepTidy()
    await turn()
    await b.receive({windowId:'one',eventId:'night',payload:'晚安，去睡吧'})
    const rest=b.goToSleep()
    if (cancel==='wake') b.wakeUp()
    if (cancel==='message') await b.receive({windowId:'one',eventId:'again',payload:'我又回来了'})
    if (cancel==='stop') ctx.restart()
    assert.equal((await job).interrupted,true)
    assert.equal(await rest,cancel==='none')
    assert.equal(b.clock.snapshot().asleep,cancel==='none')
    assert.equal(b.sleep.state().manualRestUntil>0,cancel==='none')
  })
}


for (const oldSnapshot of [true,false]) {
  test('数据库比快照新时只补有效摘要，不重复关联 '+(oldSnapshot?'旧快照':'无快照'),async t=>{
    const ctx=setup(t,128)
    const {b}=ctx
    const copy=mkdtempSync(join(tmpdir(),'tidy-recovery-'))
    t.after(()=>rmSync(copy,{recursive:true,force:true}))
    if (oldSnapshot) {
      // 让旧的已清理情景占用最高行号，再交还给新摘要。
      for (let i=0;i<8;i++) b.memory.add({id:'obsolete-'+i,session:'gone',silent:true,
        content:'旧的情景摘记',tags:['generalized']})
      assert.ok(b.watchdog.snapshot())
      cpSync(join(ctx.dataRoot,'snapshots'),join(copy,'snapshots'),{recursive:true})
      ctx.advance(2*86400000)
      b.config.retentionDays.contextual=1
      assert.equal(b.retention.run({force:true}).purged.contextual,8)
    }
    const task=b.maybeDeepTidy()
    for (let i=0;i<40 && b.memory.count({layer:'knowledge'})===0;i++) await turn()
    unlocked(b)
    const summaries=b.memory.list({layer:'knowledge'})
    assert.ok(summaries.length>1 && summaries.length<32)
    const id=summaries[0].tags.find(t=>t.startsWith('derived-from:')).slice(13)
    assert.equal(b.memory.vault.withdraw(id).ok,true)
    assert.equal((await task).interrupted,true)
    ctx.restart()
    for(const file of ['config.json','state.db'])cpSync(join(ctx.dataRoot,file),join(copy,file))
    const options={dataRoot:copy,now:()=>Date.UTC(2026,4,oldSnapshot?5:3,4,15)}
    const restored=boot(options)
    try {
      const n=restored.brain
      assert.ok(!n.tunnel.node(summaries[0].id))
      for (const row of summaries.slice(1)) assert.ok(n.tunnel.node(row.id))
      assert.ok((await n.maybeDeepTidy()).offline)
      assert.ok(n.audit.verify().ok)
    }finally{restored.stop()}
    const again=boot(options)
    try {
      const n=again.brain
      const ids=n.tunnel.nodes.filter(x=>!x.copyOf && !x.shell).map(x=>x.memId||x.id)
      for (const row of n.memory.list({layer:'knowledge'})) assert.equal(ids.filter(id=>id===row.id).length,1)
      assert.ok(!ids.includes(summaries[0].id))
    }finally{again.stop()}
  })
}

for (const phase of ['generalization','reflection']) {
  test('多窗摘记按原顺序分段，'+(phase==='reflection'?'反思':'归纳')+'批间能响应唤醒',async t=>{
    const ctx=setup(t)
    const {b}=ctx
    for (let i=0;i<96;i++) {
      const id='user-'+i,session='window-'+Math.floor(i/4),text='我喜欢去星桥看看花园里的纸船 '+i
      b.memory.add({id,session,content:'['+session+'] '+text,tags:['origin:user','record:speech']})
      b.memory.add({id:id+'-j',session,content:text,tags:['origin:user','record:speech','jot','source-id:'+id]})
    }
    const job=b.maybeDeepTidy()
    const read=brain=>brain.memory.list({limit:null,filter:r=>r.tags.includes('record:'+phase)})
    for(let i=0;i<90&&!read(b).length;i++) await turn()
    const count=read(b).length
    assert.ok(count>0&&count<24)
    unlocked(b)
    assert.ok(b.wakeUp())
    assert.ok((await job).interrupted)
    assert.equal(read(b).length,count)
    const next=ctx.restart()
    assert.ok((await next.maybeDeepTidy()).offline)
    const products=read(next)
    assert.equal(products.length,24)
    assert.equal(new Set(products.map(r=>r.session)).size,24)
    for(const p of products) {
      assert.ok(next.tunnel.node(p.id))
      for (const ref of p.tags.filter(tag=>tag.startsWith('derived-from:'))) assert.equal(next.memory.get(ref.slice(13)).session,p.session)
    }
    assert.ok(next.audit.verify().ok)
  })
}


test('批间心跳按清醒状态推进一次，收尾后不重复衰减',async t=>{
  const ctx=setup(t,98)
  const {b}=ctx
  b.emotion.stir('喜',0.33)
  const task=b.maybeDeepTidy()
  await turn()
  const before=b.emotion.state()
  const steps=[]
  const tick=b.emotion.tick
  b.emotion.tick=(elapsed,opts)=>{steps.push([elapsed,opts.asleep]);return tick(elapsed,opts)}
  ctx.advance(30000)
  await b.tickAll()
  assert.notDeepEqual(b.emotion.state(),before)
  assert.deepEqual(steps,[[.5,false]])
  assert.ok((await task).offline)
  const settled=b.emotion.state()
  await b.tickAll()
  assert.deepEqual(b.emotion.state(),settled)
  assert.deepEqual(steps,[[.5,false]])
})


test('连续两次仅有 SQLite 新进度，第二次整理不覆盖第一次的恢复起点',async t=>{
  const ctx=setup(t,192)
  const options={now:()=>Date.UTC(2026,4,3,4,15)}
  let b=ctx.b
  let current=ctx.dataRoot
  let restart=()=>ctx.restart()
  for(let i=0;i<2;i++){
    const before=b.memory.count({layer:'knowledge'})
    const p=b.maybeDeepTidy()
    for (let j=0;j<50 && b.memory.count({layer:'knowledge'})===before;j++) await turn()
    unlocked(b)
    assert.ok(b.wakeUp())
    assert.ok((await p).interrupted)
    const products=b.memory.list({layer:'knowledge'})
    assert.ok(products.length>before)
    const dir=mkdtempSync(join(tmpdir(),'tidy-copy-'))
    t.after(()=>rmSync(dir,{recursive:true,force:true}))
    restart()
    for(const f of ['state.db','config.json'])cpSync(join(current,f),join(dir,f))
    const next=boot({...options,dataRoot:dir})
    t.after(()=>next.stop())
    b=next.brain
    current=dir
    restart=next.stop
    for(const row of products)assert.ok(b.tunnel.node(row.id))
    assert.equal(b.audit.verify().ok,true)
  }
})


test('旧快照不能把已经撤回且到期清理的经历种回来，纯图节点要保留',async t=>{
  const ctx=setup(t)
  const {b}=ctx
  const dir=mkdtempSync(join(tmpdir(),'tidy-after-expiry-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const r=await b.receive({windowId:'room',eventId:'receipt',payload:'早上花园里有新开的紫罗兰。'})
  await b.endTurn('room')
  b.tunnel.plant('不来自数据库的独立节点',{id:'standalone'})
  assert.ok((await b.maybeDeepTidy()).offline)
  b.watchdog.snapshot()
  cpSync(join(ctx.dataRoot,'snapshots'),join(dir,'snapshots'),{recursive:true})
  assert.ok(b.memory.vault.withdraw(r.memoryId).ok)
  ctx.advance(2*86400000)
  b.config.retentionDays.contextual=1
  b.retention.run({force:true})
  assert.equal(b.memory.get(r.memoryId),null)
  ctx.restart()
  for(const f of ['state.db','config.json'])cpSync(join(ctx.dataRoot,f),join(dir,f))
  const next=boot({dataRoot:dir,now:()=>Date.UTC(2026,4,5,4,11)})
  try{
    assert.ok(next.restored.ok)
    assert.equal(next.brain.tunnel.nodes.some(n=>(n.memId||n.id)===r.memoryId),false)
    assert.ok(next.brain.tunnel.node('standalone'))
  }finally{next.stop()}
})

test('闹钟退出的同一轮 Promise 中先收到唤醒，排队的晚安不能重新入睡',async t=>{
  const {b}=setup(t,6)
  const task=b.maybeDeepTidy()
  const wake=task.then(()=>b.wakeUp())
  const rest=b.goToSleep()
  await wake
  assert.equal(await rest,false)
  assert.equal(b.clock.snapshot().asleep,false)
  assert.equal(b.sleep.state().manualRestUntil,0)
})

test('未结束的私聊在整理中读取当轮语气，不能把临时状态当成真正入睡',async t=>{
  const {b}=setup(t,8)
  const windowId='open'
  await b.receive({windowId,eventId:'q1',payload:'想和你聊聊天'})
  const sig=b.cognition.moodKey(windowId)
  const answer=b.senseState(windowId)
  const task=b.maybeDeepTidy()
  await turn()
  assert.equal(b.status().sleeping.asleep,false)
  assert.equal(b.promptState(windowId).clock.asleep,false)
  assert.equal(b.moodState(windowId).clock.asleep,false)
  assert.equal(b.cognition.moodKey(windowId),sig)
  assert.equal(b.senseState(windowId),answer)
  assert.doesNotMatch(b.cognition.renderMood({windowId}),/刚睡醒迷糊/u)
  assert.doesNotMatch(b.cognition.render({windowId,message:'想和你聊聊天'}),/你在睡着/u)
  await task
})

test('等待超过两分钟且每秒心跳的整理不能算作离线',async t=>{
  const {b,advance}=setup(t,6)
  b.config.embedMode='local'
  const gate=Promise.withResolvers()
  b.embedder.index=()=>gate.promise
  const start=b.clock.state()
  const task=b.maybeDeepTidy()
  for(let i=0;i<125;i++){
    advance(1000)
    await b.tickAll()
  }
  gate.resolve(0)
  assert.ok((await task).offline)
  assert.equal(b.clock.state().livedMs-start.livedMs,125000)
  assert.equal(b.clock.state().absentMin,start.absentMin)
})

for (const purpose of ['generalize','retell']) {
  test('撤销整理后模型报错也不能继续规则写入 '+purpose,async t=>{
    const {b}=setup(t)
    for (const [i,text] of ['星桥草坪里有一株开花的紫罗兰','星桥草坪旁边有一条小小的青石路'].entries()) {
      const id='source'+i
      b.memory.add({id,session:'garden',content:text,tags:['origin:user','record:speech']})
      if (purpose==='generalize') b.memory.add({id:id+'-j',session:'garden',content:text,tags:['origin:user','record:speech','jot','source-id:'+id]})
    }
    let calls=0
    const pending=Promise.withResolvers()
    const entered=Promise.withResolvers()
    const work=b.sleepCycle({reason:'alarm',llm:({purpose})=>{
      calls++
      entered.resolve(purpose)
      return pending.promise
    }})
    assert.equal(await entered.promise,purpose)
    b.wakeUp()
    pending.reject(Object.assign(new Error('invalid_request'),{status:400}))
    assert.ok((await work).interrupted)
    assert.equal(calls,1)
    assert.equal(b.memory.count({layer:'knowledge'}),0)
    for (const row of b.memory.list({layer:'contextual'})) {
      assert.equal(row.tags.some(t=>t==='retold'||t==='generalized'),false)
    }
    assert.equal(b.sleep.state().lastDeepTidy,null)
    assert.ok(b.audit.verify().ok)
  })
}

test('正常心跳跨过两分钟时仍按实测压力计时，实际离线时不计高压',async t=>{
  const {b,advance}=setup(t)
  b.clock.loadState({...b.clock.state(),sleepDriveMs:16*3600000})
  b.config.embedMode='local'
  const gate=Promise.withResolvers()
  b.embedder.index=()=>gate.promise
  const tick=b.neurochem.tick
  const readings=[]
  b.neurochem.tick=(dt,input)=>{
    readings.push([dt,input.pressure,input.asleep])
    return tick(dt,input)
  }
  const base=b.neurochem.level('cortisol')
  const task=b.maybeDeepTidy()
  for(let i=0;i<125;i++){advance(1000);await b.tickAll()}
  gate.resolve(0)
  assert.ok((await task).offline)
  await b.tickAll()
  const minutes=readings.filter(([,p,asleep])=>p>.6&&!asleep).reduce((sum,[dt])=>sum+dt,0)
  assert.ok(Math.abs(minutes-125/60)<.00001)
  assert.ok(b.neurochem.level('cortisol')>base)
  advance(300000)
  await b.tickAll()
  assert.equal(readings.at(-1)[1],0)
})

test('撤销一个会话的模型等待后不再以本地规则改写其他窗口的节点',async t=>{
  const {b}=setup(t)
  const original='傍晚我在花园长椅上读书，天黑了就回家'
  const nodes=['a','b'].map((session,i)=>{
    const id='n-'+i
    b.memory.add({id,session,content:original,tags:['origin:user','record:speech','retold','retell-checked:v4']})
    const n=b.tunnel.plant(original,{id,origin:'user'})
    n.rewrite=true
    return n
  })
  const entered=Promise.withResolvers()
  const reply=Promise.withResolvers()
  const job=b.sleepCycle({reason:'alarm',llm:args=>{
    entered.resolve(args.purpose)
    return reply.promise
  }})
  assert.equal(await entered.promise,'retell')
  b.wakeUp()
  reply.reject(Object.assign(new Error('invalid_request'),{status:400}))
  assert.ok((await job).interrupted)
  for(const n of nodes){
    assert.equal(n.text,original)
    assert.equal(n.rewrite,true)
  }
})

test('旧等待在收件之前按实际时间结算，下一拍不能追扣新情绪和节点',async t=>{
  const {b,advance}=setup(t)
  b.config.embedMode='local'
  const gate=Promise.withResolvers()
  b.embedder.index=()=>gate.promise
  const job=b.maybeDeepTidy()
  for(let i=0;i<125;i++){
    advance(1000)
    await b.tickAll()
  }
  const entry=await b.receive({windowId:'awake',eventId:'return',payload:'今天遇到了一件大好事',
    judged:{feelings:{喜:0.8}},meaning:new Map()})
  assert.ok(entry.ok)
  gate.resolve(0)
  assert.ok((await job).interrupted)
  const calls=[]
  for(const [obj,key] of [[b.emotion,'tick'],[b.tunnel,'fade']]){
    const run=obj[key]
    obj[key]=(elapsed,...args)=>{ calls.push(elapsed); return run(elapsed,...args) }
  }
  advance(1000)
  await b.tickAll()
  assert.deepEqual(calls,[1/60,1/60])
})

test('整理和同样时长的清醒等待消耗相同的真实时间，疲劳不能按睡眠速度回落',async t=>{
  const primary=setup(t)
  const control=setup(t)
  control.b.config.sleepEnabled=false
  const gate=Promise.withResolvers()
  const b=primary.b
  b.config.embedMode='local'
  b.embedder.index=()=>gate.promise
  for(const ctx of [primary,control]){
    ctx.b.clock.loadState({...ctx.b.clock.state(),sleepDriveMs:2*3600000,strain:.67})
  }
  const job=b.maybeDeepTidy()
  for(let i=0;i<125;i++){
    for(const ctx of [primary,control]) {
      ctx.advance(1000)
      await ctx.b.tickAll()
    }
  }
  gate.resolve(0)
  assert.ok((await job).offline)
  const keys=['strain','sleepDriveMs','awakeMs','livedMs','absentMin','debtMs']
  const expected=control.b.clock.state()
  for (const key of keys) assert.equal(b.clock.state()[key],expected[key],key)
  const after=primary.restart().clock.state()
  for (const key of keys) assert.equal(after[key],expected[key],key)
})

test('等待中的心跳照常推进需要和无聊，不在收到新话后补算',async t=>{
  const a=setup(t),control=setup(t)
  const gate=Promise.withResolvers()
  control.b.config.sleepEnabled=false
  a.b.config.embedMode='local'
  a.b.embedder.index=()=>gate.promise
  for(const {b} of [a,control]){
    b.self.needsStep({asleep:false})
    b.loop.boredom.loadState({bored:.27,engagement:0})
    b.loop.rest(20)
    b.clock.loadState({...b.clock.state(),lastSeen:Date.UTC(2026,4,3,2)})
  }
  const job=a.b.maybeDeepTidy()
  for(let i=0;i<125;i++){
    for(const ctx of [a,control]){ctx.advance(1000);await ctx.b.tickAll()}
  }
  const snapshot=b=>({needsAt:b.self.state().me.needsAt,bored:b.loop.boredom.level(),needs:b.self.state().me.setpoints})
  const atArrival=[snapshot(a.b),snapshot(control.b)]
  for (const {b} of [a,control]){
    await b.receive({windowId:'session',eventId:'next',payload:'今天还好吗',judged:{feelings:{}},meaning:new Map()})
  }
  gate.resolve(0)
  assert.ok((await job).interrupted)
  for(const ctx of [a,control]){ctx.advance(1000);await ctx.b.tickAll()}
  assert.deepEqual(atArrival[0],atArrival[1])
  assert.deepEqual(snapshot(a.b),snapshot(control.b))
})

test('强制入睡后未释放的整理任务不能遮盖真实睡态',async t=>{
  const {b}=setup(t)
  const gate=Promise.withResolvers()
  b.config.embedMode='local'
  b.embedder.index=()=>gate.promise
  const job=b.maybeDeepTidy()
  assert.ok(b.forceAsleep())
  const response=await b.interact('pat',{eventId:'sleepnow'})
  assert.ok(b.status().sleeping.asleep)
  gate.resolve(0)
  assert.ok((await job).interrupted)
  assert.deepEqual(response,{ok:false,reason:'asleep'})
})

test('整理不触发新的自主动作，原先的休息仍会正常到期',async t=>{
  const {b,advance}=setup(t)
  const gate=Promise.withResolvers()
  b.config.embedMode='local'
  b.embedder.index=()=>gate.promise
  b.loop.rest(1)
  const before=b.loop.status()
  assert.ok(before.resting)
  const job=b.maybeDeepTidy()
  for(let i=0;i<65;i++){
    advance(1000)
    await b.tickAll()
  }
  const state=b.status().loop
  gate.resolve(0)
  assert.ok((await job).offline)
  assert.equal(state.resting,false)
  assert.equal(state.museCalls,before.museCalls)
  assert.equal(b.pendingSpeak(),0)
})

test('闹钟释放时已提交的同号重投不能冒充新消息取消晚安',async t=>{
  const {b}=setup(t,4)
  const input={windowId:'same',eventId:'one',payload:'窗前的花开了。'}
  const first=await b.receive(input)
  await b.endTurn('same')
  const job=b.maybeDeepTidy()
  const replay=job.then(()=>b.receive(input))
  const requested=b.goToSleep()
  const duplicate=await replay
  assert.ok(duplicate.duplicate)
  assert.equal(duplicate.revision,first.revision)
  assert.equal(await requested,true)
  assert.ok(b.clock.snapshot().asleep)
  assert.equal(b.experience.snapshot().revision,1)
})

for (const earlier of [false,true]) {
  test('旧快照恢复时按写入顺序重建同分贴合 '+(earlier?'收件后整理再收件':'先整理再收件'),async t=>{
    const ctx=setup(t)
    const {b}=ctx
    const copy=mkdtempSync(join(tmpdir(),'tidy-order-'))
    t.after(()=>rmSync(copy,{recursive:true,force:true}))
    b.watchdog.snapshot()
    cpSync(join(ctx.dataRoot,'snapshots'),join(copy,'snapshots'),{recursive:true})
    const windowId='ordered'
    const hear=async(eventId,payload)=>{
      const r=await b.receive({windowId,eventId,payload,judged:{feelings:{}},meaning:new Map()})
      assert.ok(r.ok)
      await b.endTurn(windowId)
      return r.memoryId
    }
    if(earlier)await hear('first','小溪旁边有紫色的花和蝴蝶')
    for(let i=0;i<8;i++)b.memory.add({id:'o'+i,session:windowId,content:'公园云朵树荫',
      tags:['record:speech','origin:user']})
    const job=b.maybeDeepTidy()
    const find=()=>b.memory.list({layer:'knowledge',filter:r=>r.tags.includes('record:summary')})
    for(let i=0;i<30 && find().length<2;i++)await turn()
    const products=find().reverse()
    assert.ok(products.length>=2)
    const id=await hear('last',products[0].content.split('\n')[1])
    assert.ok((await job).interrupted)
    const related=b.tunnel.contacts.map(pair=>pair.slice())
    assert.ok(related.length>=2)
    const order=b.tunnel.nodes.map(n=>n.id)
    ctx.restart()
    for(const file of ['state.db','config.json'])cpSync(join(ctx.dataRoot,file),join(copy,file))
    const next=boot({dataRoot:copy,now:()=>Date.UTC(2026,4,3,4,11)})
    try{
      const restored=next.brain
      assert.deepEqual(restored.tunnel.nodes.map(n=>n.id),order)
      assert.deepEqual(restored.tunnel.contacts,related)
      assert.ok(restored.memory.vault.withdraw(id).ok)
      assert.deepEqual(restored.tunnel.contacts,related.filter(pair=>!pair.includes(id)))
    }finally{next.stop()}
  })
}

test('晚安接管定时整理后在同一小时醒来并重启，原日只衰减一次',async t=>{
  const ctx=setup(t,8)
  const {b}=ctx
  for (let i=0;i<3;i++) b.cause.retain({cause:'工坊',effect:'安静',value:-.8})
  b.cause.reflect()
  const initial=b.cause.edges()[0].value
  const scheduled=b.maybeDeepTidy()
  const bedtime=b.goToSleep()
  assert.equal((await scheduled).interrupted,true)
  assert.equal(await bedtime,true)
  assert.ok(b.wakeUp())
  const once=b.cause.edges()[0].value
  assert.ok(Math.abs(once)<Math.abs(initial))
  assert.equal(b.maybeDeepTidy(),null)
  const restarted=ctx.restart()
  assert.equal(restarted.sleep.state().lastDeepTidy,'2026-05-03')
  assert.equal(restarted.maybeDeepTidy(),null)
  assert.equal(restarted.cause.edges()[0].value,once)
  assert.equal(restarted.memory.count({layer:'knowledge'}),2)
  assert.ok(restarted.audit.verify().ok)
})

test('普通晚安不预占今日定时整理，接管中止不登记已完成',async t=>{
  const plain=setup(t,4)
  assert.equal(await plain.b.goToSleep(),true)
  assert.equal(plain.b.sleep.state().lastDeepTidy,null)
  const {b}=setup(t,4)
  const scheduled=b.maybeDeepTidy()
  const bedtime=b.goToSleep()
  b.wakeUp()
  assert.equal((await scheduled).interrupted,true)
  assert.equal(await bedtime,false)
  assert.equal(b.sleep.state().lastDeepTidy,null)
  assert.equal(b.store.prepare("SELECT value FROM meta WHERE key='alarm_completed_day'").get(),undefined)
})

for (const repeat of [false,true]) test('跨日接管的晚安被叫醒，已提交的常识不能落后于快照游标，再次晚安='+repeat,async t=>{
  const ctx=setup(t)
  const {b}=ctx
  const wait=Promise.withResolvers(),second=Promise.withResolvers()
  for(let i=0;i<4;i++) {
    const id='m'+i,session=i<2?'a':'b',content='小桥边的紫罗兰花期观察'+i,tags=['record:speech','origin:user']
    b.memory.add({id,session,content:'['+session+'] '+content,tags})
    b.memory.add({id:id+'j',session,content,tags:[...tags,'jot','source-id:'+id]})
  }
  b.config.deepTidyHour=23
  ctx.advance((19*60+49)*60000+59000)
  b.model.connected=()=>true
  let calls=0
  b.llm.useProvider(async()=>{
    if (++calls===2) {second.resolve();await wait.promise}
    return '多次观察花期'
  })
  const alarm=b.maybeDeepTidy()
  ctx.advance(2000)
  if (repeat) {
    const prior=b.goToSleep()
    b.wakeUp()
    assert.equal(await prior,false)
    await alarm
  }
  const bedtime=b.goToSleep()
  await Promise.race([second.promise,bedtime.then(()=>assert.fail('没有等待第二批'))])
  assert.ok(b.wakeUp())
  wait.resolve()
  assert.equal((await alarm).interrupted,true)
  assert.equal(await bedtime,false)
  function verify(brain) {
    const rows=brain.memory.list({layer:'knowledge',limit:null}).filter(row=>row.tags.includes('record:generalization'))
    assert.equal(rows.length,1)
    assert.equal(brain.tunnel.nodes.filter(n=>!n.shell && (n.memId||n.id)===rows[0].id).length,1)
    assert.equal(brain.sleep.state().lastDeepTidy,null)
  }
  verify(b)
  verify(ctx.restart())
})
