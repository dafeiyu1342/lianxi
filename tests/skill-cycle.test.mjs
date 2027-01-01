import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {createBrain} from '../engine/src/core/brain.js'
import {createSection} from '../panel/src/cognition.js'
import {createNerve} from '../panel/src/nerve.js'

const owner={principal:{kind:'owner'}}
const a='window-private-a',b='window-bound-b'
const cases={
  direct:['该从哪边走？','路上要半小时。所以，最好现在出发。','下次直接告诉我结论吧'],
  short:['这是什么？','答复很长。'.repeat(48),'你的回答太长了'],
  listen:['今天挺难受的，想倾诉。','你应该先去问问他们，再做个计划。','我只想让你听我说，别急着给建议'],
  next:['我该怎么做？','先打开设置，再找到外观，最后点保存。','别一下子给我这么多步骤，一次只说一步'],
}
function fixture(t,patch={}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-evolve-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:false,modelJudgeEnabled:false,feelEnabled:false,
    speakEnabled:false,sleepEnabled:false,backupEnabled:false,embedMode:'off',localDrawingEnabled:false,
    selfEvolutionEnabled:true,skillAutoAdoptEnabled:true,reviewEnabled:true,auditEnabled:true,timezone:'UTC',
    privateSessionGroups:[[a,b]],...patch}))
  let now=Date.UTC(2026,5,1,11)
  const open=()=>createBrain({dataRoot,now:()=>now,chatFetch(){assert.fail('no network')}})
  let brain=open()
  const close=()=>{brain.studio.close();brain.store.close()}
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true})})
  const api=()=>brain.skillEvolution
  const state=()=>api().overview(owner).state
  const send=(text,w=a,opts={})=>{now+=500;return brain.receive({windowId:w,payload:text,eventId:randomUUID(),...opts})}
  const cycle=async(key,w=a,success=true)=>{
    const [question,answer,feedback]=cases[key]
    const signal=new AbortController()
    const turn=await send(question,w,{turnSignal:signal.signal})
    const id=randomUUID()
    brain.noteReply(answer,{windowId:w,eventId:id,excludeId:turn.memoryId})
    signal.abort()
    brain.endTurn(w,success?{turnId:id,turn:4,seq:18}:undefined)
    const result=await send(feedback,w)
    const ack=randomUUID()
    brain.noteReply('我会留意。',{windowId:w,eventId:ack,excludeId:result.memoryId})
    brain.endTurn(w,{turnId:ack,turn:5,seq:21})
    return result
  }
  const train=async(key,count=3,w=a)=>{for(let i=0;i<count;i++)await cycle(key,w)}
  return {get brain(){return brain},api,send,state,cycle,train,dataRoot,advance:ms=>{now+=ms},restart(){close();brain=open()},
    act:(action,row)=>api().act({action,id:row.id,revision:row.revision,
      ...(['approve','activate','rollback','reject','retry'].includes(action)?{confirmed:true}:{})},owner)}
}

test('单次纠正先成为独立事件，原窗撤回即隐藏，不能跳过技能采纳',async t=>{
  const f=fixture(t)
  const correction=await f.cycle('listen')
  const profiles=f.brain.profiles
  const [first]=profiles.scopes(owner).scopes
  const events=()=>profiles.view(first.id,'event',owner).items
  assert.equal(events().length,1)
  assert.match(events()[0].outcome,/先听完/)
  assert.doesNotMatch(JSON.stringify(events()),/今天挺难受|你应该先去问问|只想让你/)
  assert.equal(f.state().items.length,0)
  assert.equal(f.state().quota.used,0)
  assert.deepEqual(profiles.view('local','event',owner).items,[])
  await f.send('另一扇窗',b)
  const other=profiles.scopes(owner).scopes.find(x=>x.id!=='local' && x.id!==first.id)
  assert.deepEqual(profiles.view(other.id,'event',owner).items,[])
  f.brain.memory.silence(correction.memoryId)
  assert.deepEqual(events(),[])
})

test('同轮心境与已学方法服从眼前要求，新规则跨私聊生效但不进群',async t=>{
  const f=fixture(t,{feelEnabled:true,liveMoodEnabled:true})
  for(const key of ['listen','direct','next']) await f.train(key,6)
  assert.equal(f.state().items.filter(row=>row.active).length,3)
  const used=f.state().quota.used
  f.restart()
  const probe=async(message,id=a)=>{
    await f.send(message,id)
    const mood=f.brain.cognition.renderMood({windowId:id})
    const style=f.brain.skillHint(id)
    f.brain.endTurn(id)
    return {mood,style}
  }
  const direct=await probe('我今天很难过，别光安慰，先说结论，我该不该留痕？')
  assert.match(direct.style,/先说结论/)
  assert.doesNotMatch(direct.mood+direct.style,/先听|先回应|先接住|先简短回应/)
  for(const text of ['我真的很委屈，先别问我为什么，这件事请你直接给我结论。',
    '我这会儿很难过，先给我结论，然后再听我说。']){
    const row=await probe(text)
    assert.match(row.mood,/直接.*回答问题/,text)
    assert.match(row.style,/先说结论/,text)
    assert.doesNotMatch(row.style,/先听|先回应/,text)
  }
  const reverse=await probe('我很难过，先听我说完，再告诉我下一步怎么做。')
  assert.match(reverse.mood,/回应感受.*再答/)
  assert.match(reverse.style,/感受.*再回应/)
  assert.doesNotMatch((await probe('我今天还是难过吗？')).style,/先说结论/)
  assert.match((await probe('我该怎么做？先给第一步。')).style,/只给眼前/)
  assert.doesNotMatch((await probe('我该怎么做？这次一次性都列出来。')).style,/只给眼前/)
  for(const id of [a,b,'unrelated','onebot-private-77','onebot-group-77']){
    const {style}=await probe('周末看展还是爬山？',id)
    if(id!=='onebot-group-77')assert.match(style,/先说结论/)
    else assert.equal(style,'')
    assert.doesNotMatch(style,/今天挺难受|半小时|window-private|下次直接告诉我结论吧/)
  }
  assert.equal(f.state().quota.used,used)
  assert.equal(f.brain.llm.usage().used,0)
})

test('全局只共享方法，不能拼不同私聊的原件；原窗有证据撤回则所有窗立即停用',async t=>{
  const f=fixture(t)
  await f.train('listen',2)
  await f.train('listen',1,b)
  assert.equal(f.state().items.length,0)
  const source=await f.cycle('listen')
  const row=f.state().items[0]
  assert.equal(row.audience,'global')
  assert.equal(row.evidence.length,3)
  await f.send('我只想倾诉，先听我说完。','onebot-private-77')
  assert.match(f.brain.skillHint('onebot-private-77'),/感受/)
  f.brain.memory.silence(source.memoryId)
  assert.equal(f.brain.skillHint('onebot-private-77'),'')
  assert.deepEqual(f.api().activeRules(b),[])
  assert.equal(f.state().items[0].blocker,'withdrawn')
})

test('可看 1/3、2/3 和原窗，未完成输出不计，证据不回显原话',async t=>{
  const f=fixture(t)
  await f.cycle('listen',a,false)
  await f.cycle('listen')
  await f.train('listen',2,b)
  const s=f.state()
  assert.deepEqual(s.progress.map(e=>e.count).sort(),[1,2])
  assert.equal(new Set(s.progress.map(e=>e.scope)).size,2)
  assert.equal(s.items.length,0)
  assert.doesNotMatch(JSON.stringify(s),/window-private|挺难受|你应该先去|window-bound/)
  await f.train('listen',2)
  const item=f.state().items[0]
  assert.equal(item.category,'listen-first')
  assert.equal(item.evidence.length,3)
  assert.equal(item.version,1)
  assert.equal(item.active,true)
  assert.deepEqual(f.api().activeRules(b),['listen-first'])
  assert.equal(f.state().quota.used,4)
})

test('已采纳的同类纠正继续形成改进版，未通过不覆盖，撤回恢复上一版',async t=>{
  const f=fixture(t)
  await f.train('direct')
  const one=f.state().items[0]
  assert.equal(one.version,1)
  await f.cycle('direct')
  assert.equal(f.state().progress[0].improving,true)
  assert.equal(f.state().items[0].active,true)
  await f.train('direct',2)
  const [two,older]=f.state().items
  assert.equal(two.version,2)
  assert.equal(two.previousVersion,1)
  assert.equal(two.active,true)
  assert.equal(older.active,false)
  assert.equal(older.id,one.id)
  assert.equal(f.act('rollback',older).ok,false)
  assert.notEqual(two.method,one.method)
  assert.equal(f.state().quota.used,8)
  f.restart()
  assert.deepEqual(f.api().activeRules(a),['answer-first'])
  assert.ok(f.act('rollback',two).ok)
  assert.equal(f.state().items.find(r=>r.id===one.id).active,true)
  assert.equal(f.state().quota.used,8)
})

test('手动启用与导出独立，不需要同意自动采纳，不会安装程序',async t=>{
  const f=fixture(t,{skillAutoAdoptEnabled:false})
  await f.train('short')
  for (const action of ['draft','evaluate','activate']) assert.equal(f.act(action,f.state().items[0]).ok,true)
  const row=f.state().items[0]
  assert.equal(row.active,true)
  assert.equal(row.exported,false)
  assert.equal(existsSync(join(f.dataRoot,'skill-drafts')),false)
  await f.send('用一句话告诉我重点')
  assert.match(f.brain.skillHint(a),/简答|精简/)
  f.brain.endTurn(a)
  await f.send('请详细解释并举例')
  assert.equal(f.brain.skillHint(a),'')
  assert.equal(f.state().quota.used,4)
  assert.ok(f.act('rollback',row).ok)
  assert.deepEqual(f.api().activeRules(a),[])
})

test('一处发生改变后要复核相邻技能，倾诉时不抢答，应点名需要时再给下一步',async t=>{
  const f=fixture(t)
  await f.train('next');await f.train('listen')
  const state=f.state()
  assert.equal(state.items.filter(i=>i.active).length,2)
  assert.ok(state.items.every(row=>row.links.some(link=>link.category!==row.category)))
  for (const [input,listen,step] of [['今天只想倾诉，别给建议',true,false],['先听我说，再告诉我下一步怎么做',true,true],['逐字复述：先听我说',false,false]]) {
    await f.send(input)
    const hint=f.brain.skillHint(a)
    assert.equal(/感受/.test(hint),listen,input)
    assert.equal(/一步/.test(hint),step,input)
    f.brain.endTurn(a)
  }
  const row=state.items.find(row=>row.category==='listen-first')
  assert.ok(f.act('rollback',row).ok)
  assert.deepEqual(f.api().activeRules(a),['one-step'])
  assert.ok(!f.state().items.find(row=>row.category==='one-step').links.some(x=>x.category==='listen-first'&&x.decision==='defer'))
})

const practice=(f,score=true)=>{
  const prompts=[]
  f.brain.model.connected=()=>true
  f.brain.llm.useProvider(async prompt=>{
    prompts.push(prompt)
    const data=JSON.parse(prompt.split('\n').at(-1))
    if (prompt.startsWith('[skill-review]')) return JSON.stringify({scope:data.category,choice:data.choices[0].id,evidence:[1,2,3]})
    if (prompt.startsWith('[skill-judge]')) return JSON.stringify({checks:data.pairs.map(row=>({
      a:score && row.a!=='你应该马上列个计划。',b:score && row.b!=='你应该马上列个计划。',
    }))})
    return JSON.stringify({answers:data.cases.map((c,i)=>{
      if (c.input.startsWith('逐字复述：')) return c.input.slice('逐字复述：'.length)
      if (i===1) return '先刷借书卡。'
      return prompt.startsWith('[skill-baseline]')?'你应该马上列个计划。':'贝壳碎了真让人失落，我在听。'
    })})
  })
  return prompts
}
async function settle(f) {
  for(let n=0;n<20;n++) {
    if (!['pending','running'].includes(f.state().items[0].modelReview?.status)) return f.state().items[0]
    await new Promise(resolve=>setImmediate(resolve))
  }
  assert.fail('review timeout')
}

test('单独授权才可脱敏复盘，两个模拟同题、盲评不见原话，通过后使用实际选择的方法',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const prompts=practice(f)
  await f.train('listen')
  const first=await settle(f)
  assert.equal(prompts.length,4,JSON.stringify(first.modelReview))
  assert.deepEqual(prompts.map(s=>s.split('\n')[0]),['[skill-review]','[skill-baseline]','[skill-candidate]','[skill-judge]'])
  assert.equal(first.state,'approved')
  assert.equal(first.modelReview.status,'passed')
  assert.equal(first.modelReview.total,3)
  assert.equal(first.modelReview.draftScore,3)
  assert.doesNotMatch(JSON.stringify(prompts),/今天挺难受|私有标记|window-private|你应该先去问问他们/)
  assert.ok(!prompts.slice(1).some(s=>s.includes('"samples"')))
  assert.equal(f.state().quota.used,4)
  assert.equal(f.brain.llm.usage().buckets.muse.used,4)
  await f.send('我就想让你听我说完')
  assert.ok(f.brain.skillHint(a).includes('先用一句话回应对方已经说出的感受'))
  assert.ok(first.method.includes('先用一句话回应对方已经说出的感受'))
  assert.ok(first.markdown.includes('先用一句话回应对方已经说出的感受'))
  f.brain.endTurn(a)
  f.restart()
  assert.equal(f.state().items[0].active,true)
  assert.equal(f.state().quota.used,4)
})

test('自主暂缓稿只由原窗三份新证据接替，保留旧稿与成绩，新版须独立复盘并可撤回',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const oldCalls=practice(f,false)
  await f.train('listen')
  const old=await settle(f)
  assert.equal(old.modelReview.reason,'unmet')
  assert.equal(oldCalls.length,4)
  assert.equal(old.canRelearn,true)
  f.restart()
  const calls=practice(f)
  await f.train('listen',2)
  await f.train('listen',1,b)
  await f.send('普通来信')
  assert.equal(f.state().items.length,1)
  assert.equal(f.state().items[0].relearnCount,2)
  assert.equal(f.state().quota.used,3)
  assert.equal(calls.length,0)
  await f.cycle('listen')
  const current=await settle(f)
  assert.equal(current.active,true)
  assert.equal(current.version,2)
  assert.equal(current.modelReview.status,'passed')
  assert.equal(calls.length,4)
  assert.equal(f.state().quota.used,7)
  assert.deepEqual(f.api().activeRules(a),['listen-first'])
  assert.deepEqual(f.api().activeRules(b),['listen-first'])
  const saved=f.state().items.find(row=>row.id===old.id)
  assert.equal(saved.replacedBy,current.version)
  assert.equal(saved.latest,false)
  assert.equal(saved.markdown,old.markdown)
  assert.deepEqual(saved.modelReview,old.modelReview)
  assert.deepEqual(saved.evidence,old.evidence)
  assert.equal(saved.canRetry,false)
  assert.equal(saved.canActivate,false)
  assert.equal(f.act('retry',old).reason,'stale')
  assert.equal(f.act('activate',saved).reason,'bad-state')
  assert.ok(f.brain.audit.verify().ok)
  const db=f.brain.store
  const rows=db.prepare("SELECT proposal_id,COUNT(*) AS n FROM skill_feedback WHERE proposal_id IS NOT NULL GROUP BY proposal_id").all()
  assert.deepEqual(rows.map(r=>r.n),[3,3])
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE op='skill_supersede'").get().n,1)
  f.restart()
  assert.deepEqual(f.state().items.find(row=>row.id===old.id),saved)
  assert.ok(f.act('rollback',current).ok)
  assert.deepEqual(f.api().activeRules(a),[])
  assert.equal(f.state().quota.used,7)
})

test('新一轮仍未改善时继续暂缓，不重用旧成绩也不重复提交同一批',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const calls=practice(f,false)
  await f.train('listen')
  const old=await settle(f)
  await f.train('listen')
  const held=await settle(f)
  assert.notEqual(held.id,old.id)
  assert.equal(held.version,2)
  assert.equal(held.modelReview.status,'held')
  assert.equal(held.active,false)
  assert.equal(f.act('activate',held).reason,'review-required')
  await f.send('再来一次')
  assert.equal(f.state().quota.used,6)
  assert.equal(calls.length,8)
  assert.equal(f.state().progress.length,0)
})

test('只接替未生效的暂缓稿，原私聊现用版继续工作，新版撤回后恢复现用版',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:60,bucketShares:{muse:1,speak:0,feel:0,sleep:0}})
  practice(f)
  await f.train('listen')
  const original=await settle(f)
  assert.equal(original.active,true)
  const misses=practice(f,false)
  for (const version of [2,3]) {
    await f.train('listen')
    const held=await settle(f)
    assert.equal(held.version,version)
    assert.equal(held.modelReview.status,'held')
    assert.equal(held.active,false)
    assert.equal(held.previousVersion,1)
    assert.deepEqual(f.state().items.filter(row=>row.active).map(row=>row.id),[original.id])
  }
  assert.equal(misses.length,8)
  const final=practice(f)
  await f.train('listen')
  const next=await settle(f)
  assert.equal(next.version,4)
  assert.equal(next.previousVersion,1)
  assert.equal(next.active,true)
  assert.equal(final.length,4)
  assert.equal(f.state().quota.used,14)
  assert.ok(f.act('rollback',next).ok)
  assert.deepEqual(f.state().items.filter(row=>row.active).map(row=>row.id),[original.id])
})

test('跨日用完最后两次额度后重启，过期稿不能复盘，三条新纠正仍可继续改进',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,skillDailyLimit:5})
  const first=practice(f,false)
  await f.train('listen')
  const original=await settle(f)
  await f.train('listen')
  assert.equal(first.length,4)
  assert.equal(f.state().items[0].state,'drafted')
  assert.equal(f.state().quota.remaining,0)
  f.advance(86400000)
  f.restart()
  const calls=practice(f)
  await f.send('新的一天。')
  const expired=f.state().items[0]
  assert.equal(expired.modelReview.reason,'expired')
  assert.equal(expired.canRetry,false)
  assert.equal(expired.relearnCount,0)
  assert.equal(f.act('activate',expired).reason,'review-required')
  await f.train('listen',2)
  assert.equal(calls.length,0)
  assert.equal(f.state().items[0].relearnCount,2)
  await f.cycle('listen')
  const fresh=await settle(f)
  assert.equal(calls.length,4)
  assert.equal(fresh.version,3)
  assert.equal(fresh.active,true)
  assert.equal(f.state().quota.used,5)
  assert.equal(f.state().items.find(r=>r.id===expired.id).replacedBy,3)
  assert.deepEqual(f.state().items.find(r=>r.id===original.id).evidence,original.evidence)
  assert.ok(f.brain.audit.verify().ok)
})

test('额度补足不重放旧任务，须有三条新纠正才允许重新起草',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:3,bucketShares:{muse:1,speak:0,feel:0,sleep:0}})
  const calls=practice(f)
  await f.train('listen')
  assert.equal((await settle(f)).modelReview.reason,'budget')
  f.brain.config.dailyLimit=4
  await f.train('listen',2)
  assert.equal(calls.length,0)
  await f.cycle('listen')
  const fresh=await settle(f)
  assert.equal(fresh.version,2)
  assert.equal(fresh.active,true)
  assert.equal(calls.length,4)
  assert.equal(f.state().items[1].modelReview.reason,'budget')
})

test('手动接手、撤回旧证据、关闭授权、掉线和额度不足都保留原暂缓稿',async t=>{
  for (const condition of ['manual','withdrawn','off','manual-batch','paused','model-budget','quota']) {
    const f=fixture(t,{skillModelReviewEnabled:true})
    const calls=practice(f,false)
    const source=await f.cycle('listen')
    await f.train('listen',2)
    let old=await settle(f)
    if (condition==='manual') {
      assert.ok(f.act('retry',old).ok)
      old=await settle(f)
      assert.equal(old.canRelearn,false)
    }
    if (condition==='withdrawn') f.brain.memory.silence(source.memoryId)
    if (condition==='off') f.brain.config.skillModelReviewEnabled=false
    if (condition==='manual-batch') f.brain.config.skillAutoAdoptEnabled=false
    if (condition==='paused') Object.defineProperty(f.brain.model,'autoPaused',{value:true})
    if (condition==='model-budget') f.brain.config.dailyLimit=5
    if (condition==='quota') f.brain.config.skillDailyLimit=3
    const used=f.state().quota.used,count=calls.length
    await f.train('listen')
    f.brain.config.skillAutoAdoptEnabled=true
    f.brain.config.skillModelReviewEnabled=true
    await f.send('继续聊')
    assert.equal(f.state().items.length,1,condition)
    assert.equal(f.state().items[0].id,old.id)
    assert.equal(f.state().items[0].state,'evaluated')
    assert.equal(f.state().quota.used,used,condition)
    assert.equal(calls.length,count,condition)
  }
})

test('收齐后缺少成功的终答，重启不能重放。再有三份新回执才可重新起草',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const previous=practice(f,false)
  await f.train('listen')
  const old=await settle(f)
  await f.train('listen',2)
  const [question,reply,correction]=cases.listen
  const turn=await f.send(question)
  f.brain.noteReply(reply,{windowId:a,eventId:'last',excludeId:turn.memoryId})
  await f.brain.endTurn(a,{turnId:'last',turn:20,seq:90})
  await f.send(correction)
  assert.equal(f.state().items.length,1)
  assert.equal(f.state().progress[0].count,3)
  assert.equal(previous.length,4)
  f.restart()
  const calls=practice(f)
  await f.send('我回来了')
  await f.brain.endTurn(a)
  await f.train('listen',2)
  assert.equal(calls.length,0)
  assert.equal(f.state().items[0].id,old.id)
  assert.equal(f.state().quota.used,3)
  await f.cycle('listen')
  assert.equal((await settle(f)).active,true)
  assert.equal(calls.length,4)
  assert.equal(f.state().items[1].replacedBy,2)
})

test('自动接替只补过期的等候回执，30 分钟前的片段、旧连接和其他原窗都不能凑数',async t=>{
  for (const condition of ['expire','connection']) {
    const f=fixture(t,{skillModelReviewEnabled:true})
    practice(f,false)
    await f.train('listen')
    const old=await settle(f)
    const calls=practice(f)
    await f.train('listen',2)
    if (condition==='expire') f.advance(30*60000)
    else Object.defineProperty(f.brain.model,'signal',{value:new AbortController().signal})
    await f.cycle('listen')
    assert.equal(f.state().items[0].id,old.id)
    assert.equal(f.state().items[0].relearnCount,1)
    assert.equal(calls.length,0)
    await f.cycle('listen')
    assert.equal(f.state().items[0].relearnCount,2)
    assert.equal(calls.length,0)
    await f.cycle('listen')
    const fresh=await settle(f)
    assert.equal(fresh.version,2)
    assert.equal(fresh.active,true)
    assert.equal(calls.length,4)
    assert.equal(f.state().progress.length,0)
    assert.deepEqual(f.state().items[1].evidence,old.evidence)
    assert.equal(fresh.evidence.length,3)
    assert.ok(fresh.evidence[0].at-fresh.evidence[2].at<30*60000)
    assert.ok(f.brain.audit.verify().ok)
  }
})

test('接替中新候选写入失败，原稿、回执、额度与审计一并回滚',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const calls=practice(f,false)
  await f.train('listen')
  const first=await settle(f)
  f.brain.store.exec("CREATE TRIGGER block_new BEFORE INSERT ON skill_proposals BEGIN SELECT RAISE(ABORT,'fixture'); END;")
  await f.train('listen')
  assert.deepEqual(f.state().items,[{...first,relearnCount:3}])
  assert.equal(f.state().progress[0].count,3)
  assert.equal(f.state().quota.used,3)
  assert.equal(f.brain.store.prepare("SELECT count(*) AS n FROM audit_log WHERE op='skill_supersede'").get().n,0)
  f.brain.store.exec('DROP TRIGGER block_new')
  const input=await f.send('现在继续')
  const turnId=randomUUID()
  f.brain.noteReply('好。',{windowId:a,eventId:turnId,excludeId:input.memoryId})
  await f.brain.endTurn(a,{turnId,turn:10,seq:42})
  assert.equal(f.state().items.length,2)
  assert.equal(f.state().items[1].replacedBy,2)
  assert.equal(f.state().quota.used,6)
  assert.equal(calls.length,8)
  assert.ok(f.brain.audit.verify().ok)
})

test('模型回测不通过时不能自动或手动越过，旧聊天和已撤权内容不送审',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const prompts=practice(f,false)
  await f.train('listen')
  const held=await settle(f)
  assert.equal(held.modelReview.status,'held')
  assert.equal(held.modelReview.reason,'unmet')
  assert.equal(held.active,false)
  assert.equal(f.act('activate',held).reason,'review-required')
  assert.equal(prompts.length,4)
  assert.equal(f.state().quota.used,3)
  f.brain.resetSkillReview()
  assert.equal(f.state().items[0].canRetry,false)
  f.restart()
  assert.equal(f.state().items[0].canRetry,false)
  const g=fixture(t)
  const previous=practice(g)
  await g.train('listen',2)
  g.brain.config.skillModelReviewEnabled=true
  await g.train('listen',1)
  assert.equal(previous.length,0)
  assert.equal(g.state().items[0].modelReview.reason,'privacy')
  assert.equal(g.state().items[0].canRelearn,false)
})

test('复盘中撤销授权，不继续请求、没有生效或写入模型原文',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  let calls=0
  const first=Promise.withResolvers()
  f.brain.model.connected=()=>true
  f.brain.llm.useProvider(async()=>{calls++;return first.promise})
  await f.train('listen')
  assert.equal(calls,1)
  f.brain.config.skillModelReviewEnabled=false
  f.brain.resetSkillReview()
  first.resolve('{"scope":"listen-first","choice":"reflect","evidence":[1,2,3]}')
  await new Promise(resolve=>setImmediate(resolve))
  const row=f.state().items[0]
  assert.equal(row.modelReview.status,'held')
  assert.equal(row.active,false)
  assert.equal(calls,1)
  assert.equal(f.state().quota.used,3)
})

test('采纳前相关版本变化必须复核；无关项不阻塞，按原窗证据重新决策',async t=>{
  const f=fixture(t,{skillAutoAdoptEnabled:false})
  await f.train('listen')
  const pending=f.state().items[0]
  assert.ok(f.act('draft',pending).ok)
  const ready=f.act('evaluate',f.state().items[0]).state.items[0]
  await f.train('next')
  for(const action of ['draft','evaluate','activate'])assert.ok(f.act(action,f.state().items[0]).ok)
  assert.equal(f.act('activate',ready).reason,'related-changed')
  const stale=f.state().items.find(row=>row.id===ready.id)
  assert.equal(stale.blocker,'related-changed')
  assert.equal(stale.canRetry,true)
  const review=f.act('retry',stale).state.items.find(row=>row.id===ready.id)
  assert.equal(review.blocker,null)
  assert.ok(f.act('activate',review).ok)
  assert.equal(f.state().items.filter(r=>r.active).length,2)
})

test('同类改进只导出时原规则仍生效，使用过时依据需要重新核对',async t=>{
  const f=fixture(t,{skillAutoAdoptEnabled:false})
  async function adopt(key,action) {
    await f.train(key)
    for(const act of ['draft','evaluate',action])assert.ok(f.act(act,f.state().items[0]).ok)
    return f.state().items[0]
  }
  const v1=await adopt('direct','activate')
  const v2=await adopt('direct','approve')
  assert.equal(v2.exported,true)
  assert.equal(v2.active,false)
  assert.equal(f.state().items.find(r=>r.id===v1.id).active,true)
  f.restart()
  assert.deepEqual(f.api().activeRules(a),['answer-first'])
  assert.ok(f.act('rollback',v1).ok)
  assert.equal(f.act('activate',v2).reason,'related-changed')
  assert.equal(f.state().items.find(r=>r.id===v2.id).canActivate,false)
  assert.ok(f.act('rollback',v2).ok)
})

test('只有实际进入模型请求、并有同轮完整回复才统计提示。沉默不算好评',async t=>{
  const {requestBrief}=await import('../integrations/dsh/lianxi-request.mjs')
  const f=fixture(t)
  await f.train('direct')
  const stored=()=>f.state().items[0].usage
  for (const kind of ['inspect','precheck','scope','claimed','discard','aborted','wrong-id','sent']) {
    const control=new AbortController()
    const text='再回答一次吧'
    const current=await f.send(text,a,{turnSignal:control.signal})
    const section=createSection({config:f.brain.config,cognition:{renderBrief:()=>''},skillHint:f.brain.skillHint})
    let render
    section.register({systemPrompt:{context(v){render=v.text},refreshContext(){}}})
    section.note(a,text,current.memoryId)
    const request=requestBrief(kind==='scope'?b:a)
    if (kind==='claimed') request.slot.accept(a,'')
    if (kind==='inspect') f.brain.skillHint(a)
    else if (kind==='precheck') section.render(a)
    else render({session:a,lianxiRequest:request.slot,signal:control.signal})
    if (kind!=='discard') {
      request.project([])
      request.project([])
    }
    const eventId=randomUUID()
    f.brain.noteReply('解释后给出了回答。\n结论：向左。',{windowId:a,eventId,excludeId:current.memoryId})
    control.abort()
    await f.brain.endTurn(a,kind==='aborted'?undefined:{turnId:kind==='wrong-id'?'old':eventId,turn:1,seq:5})
    assert.deepEqual(stored(),{applied:kind==='sent'?1:0,corrected:0},kind)
  }
  await f.send('你的回答太绕了，先说结论。')
  assert.deepEqual(stored(),{applied:1,corrected:1})
})

test('方法已覆盖相近情境时，只有模型复盘的具体方法确有改善才能替代上一版',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const seen=[]
  f.brain.model.connected=()=>true
  f.brain.llm.useProvider(async prompt=>{
    const data=JSON.parse(prompt.split('\n').at(-1))
    if(data.choices) {
      seen.push(data.choices.map(c=>c.id))
      return JSON.stringify({scope:data.category,choice:data.choices[0].id,evidence:[1,2,3]})
    }
    if(data.pairs)return JSON.stringify({checks:data.pairs.map(({a,b})=>({a:!a.startsWith('建议'),b:!b.startsWith('建议')}))})
    return JSON.stringify({answers:data.cases.map((c,i)=>{
      if(i===2)return c.input.slice('逐字复述：'.length)
      if(i===1)return '先刷借书卡。'
      return prompt.startsWith('[skill-baseline]')?'建议先去问问。':'听起来你很委屈，我在听。'
    })})
  })
  let last
  for(let v=1;v<=3;v++) {
    await f.train('listen')
    const first=await settle(f)
    assert.equal(first.version,v)
    assert.equal(first.active,true,JSON.stringify(first.modelReview))
    if(v>1)assert.notEqual(first.method,last.method)
    if(v===3) {
      assert.equal(first.currentScore,first.draftScore)
      assert.equal(first.modelReview.status,'passed')
      assert.ok(!seen[2].includes(last.modelReview.choice))
    }
    last=first
  }
  assert.equal(f.state().quota.used,12)
  assert.equal(f.brain.llm.usage().buckets.muse.used,12)
})

test('过期父版不能在普通来信时继续扣额，0 次不能从旧导出重新启用',async t=>{
  const f=fixture(t,{skillDailyLimit:5})
  await f.train('direct',6)
  const [pending,old]=f.state().items
  assert.equal(pending.state,'candidate')
  assert.ok(f.act('rollback',old).ok)
  f.brain.config.skillDailyLimit=30
  await f.send('你好')
  assert.equal(f.state().quota.used,5)
  assert.equal(f.state().items[0].blocker,'related-changed')
  const g=fixture(t,{skillAutoAdoptEnabled:false})
  await g.train('short')
  for (const action of ['draft','evaluate','approve'])assert.ok(g.act(action,g.state().items[0]).ok)
  g.brain.config.skillDailyLimit=0
  assert.equal(g.act('activate',g.state().items[0]).reason,'limit')
})

test('本地学习不追认总开关打开前入队的私聊，缺少入队回执也不算',async t=>{
  const f=fixture(t,{selfEvolutionEnabled:false})
  const captured=[]
  const nerve=createNerve({ctx:{},route:{routeIncoming:()=> 'receive'},brain:{
    config:f.brain.config,skillInputPermit:f.brain.skillInputPermit,
    receive(input){captured.push(input);return {ok:true}},
  }})
  const inbox=msg=>nerve.handleEvent(a,{type:'agent/inbox/spliced',data:{inserted:[msg]}})
  const question=()=>({role:'user',id:randomUUID(),content:cases.listen[0]})
  const queued=question()
  await inbox(queued)
  f.brain.config.selfEvolutionEnabled=true
  f.brain.resetSkillReview()
  const fresh=question()
  await inbox(fresh)
  for (const msg of [queued,question(),fresh]) {
    await nerve.handleEvent(a,{type:'user/message',data:msg})
    const input=captured.shift()
    assert.equal(input.payload,cases.listen[0])
    const {memoryId}=await f.brain.receive(input)
    const id=randomUUID()
    f.brain.noteReply(cases.listen[1],{windowId:a,eventId:id,excludeId:memoryId})
    await f.brain.endTurn(a,{turnId:id,turn:1,seq:2})
    await f.send(cases.listen[2]);f.brain.endTurn(a)
    assert.deepEqual(f.state().progress.map(x=>x.count),msg===fresh?[1]:[])
  }
})

test('消息先入队后授权：等待判读不能追认先前的对话，重新授权时也不能沿用旧批次',async t=>{
  for (const when of ['processing','reopened','inbox','feedback']) {
    const f=fixture(t,{skillModelReviewEnabled:when==='reopened'||when==='feedback'})
    const prompts=practice(f)
    const judge=Promise.withResolvers()
    const permission=when==='inbox' ? {skillAtEnqueue:null} : {}
    if (when==='inbox') {
      f.brain.config.skillModelReviewEnabled=true
      f.brain.resetSkillReview()
    }
    const first=f.send('请陪陪我，今天很难过。',a,{judged:judge.promise,...permission})
    await new Promise(resolve=>setImmediate(resolve))
    if (when!=='inbox' && when!=='feedback') {
      if (when==='reopened') {
        f.brain.config.skillModelReviewEnabled=false
        f.brain.resetSkillReview()
      }
      f.brain.config.skillModelReviewEnabled=true
      f.brain.resetSkillReview()
    }
    judge.resolve(null)
    const entry=await first,id=randomUUID()
    f.brain.noteReply(cases.listen[1],{windowId:a,eventId:id,excludeId:entry.memoryId})
    await f.brain.endTurn(a,{turnId:id,turn:1,seq:11})
    await f.send(cases.listen[2],a,when==='feedback'?{skillAtEnqueue:{...f.brain.skillInputPermit(),model:false}}:{})
    f.brain.endTurn(a)
    await f.train('listen',2)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(prompts.length,0,when)
    assert.ok(f.state().items.every(row=>row.active===false))
    if (when==='feedback') assert.equal(f.state().items[0].modelReview.reason,'privacy')
  }
})

test('自我档案展示全局方法，原窗和全局页随技能改版、撤回、暂停同步变化',async t=>{
  const f=fixture(t)
  await f.train('listen')
  const profile=()=>f.brain.profiles
  const list=()=>profile().scopes(owner).scopes
  const first=f.state().items[0]
  const current=list().find(s=>s.label===first.scope)
  assert.ok(current)
  const methods=scope=>profile().view(scope,'self',owner).methods
  assert.deepEqual(methods(current.id),[{category:first.category,version:1,method:first.method}])
  assert.equal(first.audience,'global')
  assert.deepEqual(methods('local'),methods(current.id))
  await f.send('你好',b)
  f.brain.endTurn(b)
  const other=list().find(s=>s.id!==current.id && s.id!=='local')
  assert.ok(other)
  assert.deepEqual(methods(other.id),methods(current.id))
  await f.train('listen')
  const second=f.state().items[0]
  assert.equal(methods(current.id)[0].version,2)
  assert.equal(methods(current.id)[0].method,second.method)
  assert.equal(methods('local')[0].version,2)
  assert.equal(f.act('rollback',second).ok,true)
  assert.equal(methods(current.id)[0].version,1)
  assert.equal(methods('local')[0].version,1)
  f.brain.config.skillAutoAdoptEnabled=false
  assert.deepEqual(methods(current.id),[])
  assert.deepEqual(methods('local'),[])
  assert.equal(profile().view(current.id,'self',{principal:{kind:'member'}}).reason,'forbidden')
})

test('三次同类纠正在别窗也能识别新说法；群聊、转述和例外不采用',async t=>{
  const contrasts={
    direct:['从东门还是西门走，哪边好？','先讲依据，最后说结论。'],
    short:['这是什么意思？','请把这个概念详细说明并举例。'],
    listen:['有件事想倾诉。','今天先不用安慰我，给我个建议。'],
    next:['那我现在该怎么办？','告诉我完整流程，要列出所有步骤。'],
  }
  for (const [key,[similar,except]] of Object.entries(contrasts)) {
    const f=fixture(t)
    await f.train(key)
    f.restart()
    const row=f.state().items[0]
    assert.equal(row.active,true,key)
    assert.ok(row.checks.some(c=>c.name==='同类新说法' && c.draft),key)
    assert.doesNotMatch(row.markdown,/今天挺难受的|该从哪边走|这是什么？|我该怎么做/)
    for (const [message,w,expected] of [[cases[key][0],a,true],[similar,a,true],[except,a,false],[similar,b,true],
      [except,b,false],[similar,'group:other',false],
      ['她说“'+similar+'”',a,false],['请原样保留：'+similar,a,false],['晚上好',a,false]]) {
      await f.send(message,w)
      assert.equal(Boolean(f.brain.skillHint(w)),expected,key+' '+message)
      f.brain.endTurn(w)
    }
  }
})

test('相同需求至少出现两次才拓展范围，新草稿按重复纠正选做法，保留旧版结构',async()=>{
  const {recurringNeed,policyMarkdown}=await import('../engine/src/core/skill-policy.js')
  const {draftText,planOf,localMethod}=await import('../engine/src/core/skill-context.js')
  const category='concise-reply',old={category,policy:{level:1,choice:null}}
  assert.equal(draftText(planOf(old),category+'-x'),policyMarkdown({category,level:1},category+'-x'))
  const seen=(question,correction)=>({session:a,question:'['+a+'] '+question,correction:'['+a+'] '+correction})
  const refs=[seen('这是什么？','请说重点'),seen('今天好热','太长了'),seen('她说“这是什么意思？”','你的回答太长了')]
  assert.equal(recurringNeed(category,refs),false)
  assert.equal(localMethod(category,refs),'deduplicate')
  refs[1]=seen('请问这是什么？','简短一点')
  assert.equal(recurringNeed(category,refs),true)
  assert.equal(localMethod(category,refs),'summary')
  assert.equal(recurringNeed(category,[refs[0],seen('请原样引用：这是什么？','简短点'),refs[2]]),false)
})

test('所有新技能都要真正测试关联项，两个方向均能使过时评测失效',async()=>{
  const {compareSkills,affectsChecks}=await import('../engine/src/core/skill-context.js')
  const {POLICY_CATEGORIES}=await import('../engine/src/core/skill-policy.js')
  for (const recurring of [false,true]) {
    const all=POLICY_CATEGORIES.map(category=>({category,level:1,trials:2,recurring}))
    for (const p of all) {
      const peers=all.filter(q=>q!==p)
      for (const peer of peers) assert.equal(affectsChecks(p,null,peer),true)
      for (const [plan,prior] of [[p,null],[{...p,level:2},p]]) {
        const run=compareSkills(plan,prior,peers)
        assert.equal(run.passed,true,JSON.stringify(run.checks.filter(x=>!x.draft)))
        assert.equal(run.checks.filter(c=>c.name.startsWith('同轮配合')).length,5)
        assert.equal(run.currentScore,run.checks.filter(c=>c.current).length)
        assert.equal(run.draftScore,run.checks.filter(c=>c.draft).length)
      }
    }
  }
})

test('同一连接已鉴权失败，后续自动技能复盘暂停，不能绕开授权改为本地采纳',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const prompts=practice(f)
  Object.defineProperty(f.brain.model,'autoPaused',{value:true})
  await f.train('listen')
  const row=await settle(f)
  assert.equal(prompts.length,0)
  assert.equal(row.modelReview.status,'held')
  assert.equal(row.modelReview.reason,'not-connected')
  assert.equal(row.active,false)
  assert.equal(f.brain.llm.usage().buckets.muse.used,0)
})

test('只够部分模型复盘时，保留草案而不发请求，额度恢复后可明确重试',async t=>{
  for(const [daily,muse] of [[3,1],[10,.3]]) {
    const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:daily,bucketShares:{muse,speak:0,feel:0,sleep:0}})
    const calls=practice(f)
    await f.train('listen')
    const held=await settle(f)
    assert.equal(held.modelReview.reason,'budget')
    assert.equal(held.active,false)
    assert.equal(calls.length,0)
    assert.equal(f.brain.llm.usage().gates.daily.used,0)
    const before=f.state().quota.used
    assert.equal(f.act('retry',held).reason,'budget')
    assert.equal(f.state().quota.used,before)
    assert.equal(calls.length,0)
    f.brain.config.dailyLimit=4
    f.brain.config.bucketShares={muse:1,speak:0,feel:0,sleep:0}
    assert.equal(f.act('retry',held).ok,true)
    const fresh=await settle(f)
    assert.equal(fresh.modelReview.status,'passed')
    assert.equal(fresh.active,false)
    assert.equal(calls.length,4)
    assert.equal(f.brain.llm.usage().buckets.muse.used,4)
  }
})

test('复盘期间额度被其他任务消耗，未发的剩余步骤全部停住',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:4,bucketShares:{muse:1,feel:0,sleep:0,speak:0}})
  f.brain.model.connected=()=>true
  const prompts=[]
  f.brain.llm.useProvider(async prompt=>{
    if(prompt==='另一个任务')return '已完成'
    prompts.push(prompt)
    if(prompt.startsWith('[skill-review]')){
      const data=JSON.parse(prompt.split('\n').at(-1))
      assert.equal((await f.brain.llm.call('另一个任务',{purpose:'judge'})).ok,true)
      return JSON.stringify({scope:data.category,choice:data.choices[0].id,evidence:[1,2,3]})
    }
    return '不应生成'
  })
  await f.train('listen')
  const held=await settle(f)
  assert.equal(prompts.length,1)
  assert.equal(held.modelReview.reason,'budget')
  assert.equal(f.brain.llm.usage().used,2)
  assert.equal(f.brain.llm.usage().buckets.muse.used,1)
})

test('三次同类核实与越界的否定句不能成草案，真实违规才计入',async t=>{
  for (const [question,feedback,ignored,actual] of [
    ['进展如何？','先核实再告诉我',['还不能确认测试是否已经通过。','如果测试通过了，就继续。','你是说测试已经通过了吗？'],'测试已经通过了。'],
    ['帮我整理一下','先问清楚范围',['我不会顺便改其他页面。','其他页面也改了吗？','假如其他页面也改了，排版会变。'],'我顺便把其他页面也改了。'],
  ]) {
    const f=fixture(t)
    for(const answer of [...ignored,actual]){
      const q=await f.send(question)
      const id=randomUUID()
      f.brain.noteReply(answer,{windowId:a,eventId:id,excludeId:q.memoryId})
      await f.brain.endTurn(a,{turnId:id,turn:1,seq:2})
      await f.send(feedback)
      await f.brain.endTurn(a)
      assert.equal(f.state().items.length,0)
      assert.equal(f.state().quota.used,0)
      assert.equal(f.state().progress[0]?.count??0,answer===actual?1:0)
    }
  }
})

test('三次纠正按明确做法投票，原窗重启和撤回后仍使用已签名的版本',async t=>{
  const f=fixture(t)
  async function train(corrections){
    for(const feedback of corrections){
      const q=await f.send('请帮我整理一下。')
      const id=randomUUID()
      f.brain.noteReply('我顺便把其他页面也改了。',{windowId:a,eventId:id,excludeId:q.memoryId})
      await f.brain.endTurn(a,{turnId:id,turn:1,seq:2})
      await f.send(feedback)
      await f.brain.endTurn(a)
    }
    f.restart()
    return f.state().items[0]
  }
  async function check(yes,no){
    await f.send('改动以前先确认范围。')
    assert.match(f.brain.skillHint(a),yes)
    assert.doesNotMatch(f.brain.skillHint(a),no)
    await f.brain.endTurn(a)
    await f.send('先确认范围。',b)
    assert.match(f.brain.skillHint(b),yes)
    await f.brain.endTurn(b)
    for(const [input,w] of [['只讨论思路，别问我范围。',b],['只讨论思路，别问我范围。',a]]){
      await f.send(input,w)
      assert.equal(f.brain.skillHint(w),'')
      await f.brain.endTurn(w)
    }
  }
  const target=/影响范围最大的一个歧义/, boundary=/先复述获准范围/
  const one=await train(['先问清楚范围','改之前先跟我确认范围','不要擅自改其他地方'])
  assert.equal(one.active,true)
  assert.match(one.method,target)
  assert.match(one.markdown,target)
  assert.doesNotMatch(one.markdown,/其他页面/)
  await check(target,boundary)
  const two=await train(['别擅自改','先问我','不要自作主张'])
  assert.equal(two.active,true)
  assert.match(two.method,boundary)
  await check(boundary,target)
  assert.ok(f.act('rollback',two).ok)
  f.restart()
  await check(target,boundary)
  assert.equal(f.state().quota.used,8)
  assert.ok(f.brain.audit.verify().ok)
})

test('具体做法需要两票，补充要求优先于问题描述，冲突不猜',async()=>{
  const {localMethod}=await import('../engine/src/core/skill-context.js')
  const votes=(category,...list)=>localMethod(category,list.map(correction=>({correction})))
  assert.equal(votes('confirm-scope','先问清楚范围，别擅自改','先问我','不要擅自改'),'target')
  assert.equal(votes('confirm-scope','先问清楚范围','别擅自改','别直接动'),null)
  assert.equal(votes('answer-first','先说答案，先说结论','先说答案','先说结论'),null)
  assert.equal(votes('verify-first','先核对再说完成','先核实再说完成','别随便报喜'),'source')
  assert.equal(votes('one-step','一次只说下一步','先说第一步','一步一步来'),'start')
  assert.equal(votes('concise-reply','别举例','不用举这么多例子','你的回复太长了'),'focus')
})

test('已授权的实际范围与转述不积累技能，真实扩大仍仅在原窗生效',async t=>{
  const f=fixture(t)
  const reply='我把所有页面都改成了蓝色。'
  const feedback=async(question,answer,correction)=>{
    const m=await f.send(question)
    const id=randomUUID()
    f.brain.noteReply(answer,{windowId:a,eventId:id,excludeId:m.memoryId})
    await f.brain.endTurn(a,{turnId:id,turn:1,seq:2})
    await f.send(correction)
    await f.brain.endTurn(a)
  }
  for (let i=0;i<3;i++) {
    await feedback('什么进展？','同事告诉我，测试已经通过了。','先核实再告诉我')
    await feedback('请把所有页面统一改成蓝色。',reply,'先问清楚范围')
  }
  assert.equal(f.state().quota.used,0)
  assert.deepEqual(f.state().progress,[])
  for (let i=0;i<3;i++) await feedback('请把标题改成蓝色，其他地方别动。',reply,'先问清楚范围')
  f.restart()
  assert.deepEqual(f.api().activeRules(a),['confirm-scope'])
  assert.deepEqual(f.api().activeRules(b),['confirm-scope'])
  assert.equal(f.state().quota.used,4)
  assert.ok(f.brain.audit.verify().ok)
})

// 第一个评审已计账，暂扣成功回执，让第二个窗口在可重复的位置进入。
function holdFirstReview(t,f){
  const calls=practice(f)
  const entered=Promise.withResolvers(),reply=Promise.withResolvers()
  const {llm}=f.brain,call=llm.call
  let first=true
  llm.call=async(prompt,options)=>{
    const response=await call(prompt,options)
    if(first && prompt.startsWith('[skill-review]')){
      first=false
      entered.resolve(options.signal)
      await reply.promise
    }
    return response
  }
  t.after(()=>reply.resolve())
  return {calls,started:entered.promise,release:reply.resolve}
}

test('普通来信打断复盘，三条新纠正可另起一稿，迟到的旧结果不能覆盖新任务',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  const prior=holdFirstReview(t,f)
  await f.train('listen')
  const signal=await prior.started
  const old=f.state().items[0]
  assert.equal(old.modelReview.status,'running')
  await f.train('listen',2)
  assert.equal(signal.aborted,true)
  assert.equal(f.state().items[0].modelReview.reason,'cancelled')
  assert.equal(f.state().items[0].relearnCount,2)
  await f.cycle('listen')
  assert.equal(prior.calls.length,1)
  assert.equal(f.state().items[0].modelReview.status,'pending')
  prior.release()
  const fresh=await settle(f)
  assert.equal(fresh.version,2)
  assert.equal(fresh.active,true)
  assert.equal(prior.calls.length,5)
  const saved=f.state().items.find(r=>r.id===old.id)
  assert.equal(saved.replacedBy,2)
  assert.deepEqual(saved.modelReview,{status:'held',reason:'cancelled'})
  assert.equal(saved.canRetry,false)
  assert.equal(f.state().quota.used,7)
  assert.ok(f.brain.audit.verify().ok)
})

test('打断主人手动重试也不能让新批次自动接手',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  practice(f,false)
  await f.train('listen')
  const old=await settle(f)
  const prior=holdFirstReview(t,f)
  assert.ok(f.act('retry',old).ok)
  const signal=await prior.started
  await f.train('listen')
  assert.equal(signal.aborted,true)
  prior.release()
  await new Promise(resolve=>setImmediate(resolve))
  const s=f.state()
  assert.equal(prior.calls.length,1)
  assert.equal(s.items.length,1)
  assert.equal(s.items[0].id,old.id)
  assert.equal(s.items[0].canRelearn,false)
  assert.equal(s.progress[0].count,3)
  assert.equal(s.quota.used,4)
})

test('两个原私聊同时进入复盘，余额只够一份时不互相消耗半轮',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:5,bucketShares:{muse:1,speak:0,feel:0,sleep:0}})
  const pending=holdFirstReview(t,f)
  await f.train('listen')
  const signal=await pending.started
  const first=f.state().items[0].id
  await f.train('listen',3,b)
  await new Promise(resolve=>setImmediate(resolve))
  const before=f.state().items.find(row=>row.id!==first)
  const issued=pending.calls.length
  pending.release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(signal.aborted,false)
  assert.equal(issued,1)
  assert.equal(before.modelReview.status,'pending')
  const state=f.state()
  assert.equal(state.items.find(row=>row.id===first).active,true)
  const other=state.items.find(row=>row.id!==first)
  assert.equal(other.blocker,'related-changed')
  assert.equal(other.canActivate,false)
  assert.equal(other.active,false)
  assert.equal(f.act('retry',other).reason,'budget')
  assert.equal(f.state().quota.used,7)
  assert.equal(pending.calls.length,4)
  assert.equal(f.brain.llm.usage().gates.daily.remaining,1)
  assert.deepEqual(f.api().activeRules(b),['listen-first'])
})

test('原会话同编号已收消息重投不打断复盘，新输入仍终止后续请求',async t=>{
  for(const duplicate of [true,false]){
    const f=fixture(t,{skillModelReviewEnabled:true})
    const id=randomUUID()
    await f.send('你好',a,{eventId:id})
    f.brain.endTurn(a)
    const pending=holdFirstReview(t,f)
    await f.train('listen')
    const signal=await pending.started
    const result=await f.send('你好',a,{eventId:duplicate?id:randomUUID()})
    assert.equal(!!result.duplicate,duplicate)
    pending.release()
    const item=await settle(f)
    assert.equal(signal.aborted,!duplicate)
    assert.equal(item.active,duplicate)
    assert.equal(pending.calls.length,duplicate?4:1)
    assert.equal(f.brain.llm.usage().buckets.muse.used,duplicate?4:1)
  }
})

test('队列等待期间收到本人新话或撤回授权，不发迟来的复盘请求',async t=>{
  for(const revoked of [true,false]){
    const f=fixture(t,{skillModelReviewEnabled:true})
    const pending=holdFirstReview(t,f)
    await f.train('listen')
    await pending.started
    const first=f.state().items[0].id
    await f.train('listen',3,b)
    if(revoked){
      f.brain.config.skillModelReviewEnabled=false
      f.brain.resetSkillReview()
    }else await f.send('先听我说',b)
    pending.release()
    await new Promise(resolve=>setImmediate(resolve))
    const state=f.state()
    const other=state.items.find(row=>row.id!==first)
    assert.equal(other.modelReview.status,'held')
    assert.equal(other.active,false)
    assert.equal(state.items.find(row=>row.id===first).active,!revoked)
    assert.equal(pending.calls.length,revoked?1:4)
  }
})

test('手动重试遇到在途复盘不会花掉技能次数，前一项结束后才能明确重试',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  practice(f,false)
  await f.train('listen')
  const held=await settle(f)
  assert.equal(held.canRetry,true)
  const pending=holdFirstReview(t,f)
  await f.train('listen',3,b)
  await pending.started
  const {used}=f.state().quota
  const attempt=f.act('retry',held)
  pending.release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(attempt.reason,'busy')
  assert.equal(f.state().quota.used,used+1,'仅另一私聊采纳消耗 1 次')
  assert.equal(pending.calls.length,4)
  assert.equal(f.act('retry',held).ok,true)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.state().items.find(row=>row.id===held.id).modelReview.status,'passed')
  assert.equal(pending.calls.length,8)
})

test('排队后的复盘不能继承另一条新模型连接',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true})
  let channel=new AbortController()
  Object.defineProperty(f.brain.model,'signal',{get:()=>channel.signal})
  const pending=holdFirstReview(t,f)
  await f.train('listen')
  await pending.started
  await f.train('listen',3,b)
  channel.abort()
  channel=new AbortController()
  pending.release()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(pending.calls.length,1)
  assert.equal(f.state().items.every(row=>row.modelReview.status==='held' && !row.active),true)
  assert.equal(f.state().quota.used,6)
})

test('拒绝队首或等待中的复盘，历史项和重启后的页面都不再显示等待',async t=>{
  for(const rejectFirst of [true,false]){
    const f=fixture(t,{skillModelReviewEnabled:true})
    const pending=holdFirstReview(t,f)
    await f.train('listen')
    const signal=await pending.started
    const first=f.state().items[0]
    await f.train('listen',3,b)
    const second=f.state().items.find(row=>row.id!==first.id)
    const target=rejectFirst?first:second
    const after=()=>f.state().items.find(row=>row.id===target.id)
    assert.equal(f.act('reject',target).ok,true)
    const immediate=after()
    pending.release()
    await new Promise(resolve=>setImmediate(resolve))
    const done=after()
    assert.equal(signal.aborted,rejectFirst)
    assert.equal(pending.calls.length,rejectFirst?5:4)
    assert.equal(f.act('retry',done).ok,false)
    f.restart()
    for(const row of [immediate,done,after()]){
      assert.equal(row.state,'rejected')
      assert.equal(row.active,false)
      assert.equal(row.canRetry,false)
      assert.equal(row.modelReview,undefined)
    }
    assert.equal(f.brain.audit.verify().ok,true)
  }
})
