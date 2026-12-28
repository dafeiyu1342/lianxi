import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBrain} from '../engine/src/core/brain.js'

const owner={principal:{kind:'owner'}}
const a='fixture-dialogue-a', b='fixture-dialogue-b'
const short=['合成的冗长回答。'.repeat(30),'你的回答太长了']
const direct=['要走半小时。所以，最好现在出发。','你的回答太绕了，先说结论']

function fixture(t,patch={}) {
  const root=mkdtempSync(join(tmpdir(),'skill-waiting-'))
  const config={modelEnabled:false,embedMode:'off',backupEnabled:false,sleepEnabled:false,speakEnabled:false,
    feelEnabled:false,modelJudgeEnabled:false,timezone:'UTC',privateSessionGroups:[[a,b]],
    selfEvolutionEnabled:true,reviewEnabled:true,auditEnabled:true,skillAutoAdoptEnabled:false,...patch}
  writeFileSync(join(root,'config.json'),JSON.stringify(config))
  let time=Date.UTC(2026,5,1,12),serial=0,network=0
  const open=()=>createBrain({dataRoot:root,now:()=>time,chatFetch(){network++;throw Error('offline')}})
  let brain=open()
  function close(){brain.studio.close();brain.store.close()}
  t.after(()=>{close();rmSync(root,{recursive:true,force:true});assert.equal(network,0)})
  const state=()=>brain.skillEvolution.overview(owner).state
  const say=(payload='换个话题',windowId=a,opts={})=>{
    time+=500
    return brain.receive({windowId,payload,eventId:'m'+(++serial),...opts})
  }
  async function corrections(n=3,[reply,text]=short,windowId=a) {
    let sent
    for(let i=0;i<n;i++) {
      const question=await say('合成问题 '+serial,windowId)
      const id='r'+(++serial)
      brain.noteReply(reply,{windowId,eventId:id,excludeId:question.memoryId})
      await brain.endTurn(windowId,{turnId:id,turn:1,seq:2})
      sent=await say(text,windowId)
      assert.ok(sent.ok)
    }
    return sent
  }
  function act(action,row=state().items[0]) {
    const result=brain.skillEvolution.act({action,id:row.id,revision:row.revision,
      ...(['activate','reject','rollback'].includes(action)?{confirmed:true}:{})},owner)
    assert.ok(result.ok,result.reason)
    return result.state
  }
  return {get brain(){return brain},state,say,corrections,act,restart(){close();brain=open()},
    tomorrow(){time+=86400000},
    waiting:()=>brain.store.prepare('SELECT revision FROM skill_feedback WHERE proposal_id IS NULL ORDER BY revision').all().map(x=>x.revision),
    flags:()=>brain.store.prepare("SELECT count(*) n FROM meta WHERE key LIKE 'skill:waiting:%'").get().n}
}

test('待审时另外收三份，已封存不覆盖。不同窗口、重放和未授权输入不续办',async t=>{
  const f=fixture(t)
  await f.corrections()
  const old=f.state().items[0]
  await f.corrections(1)
  f.act('draft')
  await f.corrections(1)
  f.act('evaluate')
  const reviewed=f.state().items[0]
  await f.corrections(1)
  const queued=f.waiting()
  assert.equal(queued.length,3)
  assert.deepEqual(f.state().items,[reviewed])
  assert.deepEqual(f.state().progress.map(p=>[p.count,p.waiting]),[[3,true]])
  await f.corrections(1)
  assert.deepEqual(f.waiting(),queued)
  assert.equal(f.state().quota.used,3)
  f.act('reject')
  assert.equal(f.state().items.length,1)
  f.restart()
  await f.say('同组另一窗',b)
  await f.say('群聊','onebot-group-123')
  await f.say('无入队授权',a,{skillAtEnqueue:null})
  assert.equal(f.state().items.length,1)
  f.brain.config.skillAutoAdoptEnabled=true
  await f.say('原窗回来',a,{eventId:'single'})
  const next=f.state().items[0]
  assert.equal(next.version,2)
  assert.equal(next.state,'candidate')
  assert.equal(next.autoEligible,false)
  assert.equal(next.evidenceCount,3)
  assert.equal(f.state().items.find(r=>r.id===old.id).state,'rejected')
  assert.deepEqual(f.waiting(),[])
  assert.equal(f.flags(),0)
  await f.say('原窗回来',a,{eventId:'single'})
  await f.say()
  assert.equal(f.state().quota.used,4)
  assert.ok(f.brain.audit.verify().ok)
})

test('手动额度只有一次，第二类三份完整保留。跨天仍需原窗授权，0 次不采集也不恢复',async t=>{
  const f=fixture(t,{skillDailyLimit:1})
  await f.corrections()
  await f.corrections(3,direct)
  assert.equal(f.waiting().length,3)
  assert.equal(f.state().quota.used,1)
  assert.equal(f.state().items.length,1)
  f.restart()
  f.tomorrow()
  f.brain.config.skillDailyLimit=0
  await f.say()
  await f.corrections(1)
  assert.equal(f.waiting().length,3)
  f.brain.config.skillDailyLimit=1
  await f.say('其他私聊',b)
  assert.equal(f.state().quota.used,0)
  await f.say()
  const s=f.state()
  assert.equal(s.items.length,2)
  assert.equal(s.items[0].category,'answer-first')
  assert.equal(s.items[0].state,'candidate')
  assert.equal(s.quota.used,1)
  assert.equal(f.flags(),0)
  assert.equal(s.progress.length,0)
})

test('手动时的部分证据不可因开启自主开关而追认；新一批仍能自主推进',async t=>{
  const f=fixture(t)
  await f.corrections(2)
  f.restart()
  f.brain.config.skillAutoAdoptEnabled=true
  await f.corrections(1)
  const [row]=f.state().items
  assert.equal(row.state,'candidate')
  assert.equal(row.autoEligible,false)
  await f.corrections()
  assert.equal(f.waiting().length,3)
  f.act('reject')
  assert.equal(f.state().quota.used,1)
  await f.say()
  const s=f.state()
  assert.equal(s.items[0].active,true)
  assert.equal(s.quota.used,5)
  assert.equal(s.progress.length,0)
  assert.ok(f.brain.audit.verify().ok)
})

test('启用旧版后仍待原窗来信才建下一版，自动权限和原件撤回各自生效',async t=>{
  const f=fixture(t)
  await f.corrections()
  f.act('draft');f.act('evaluate')
  const last=await f.corrections()
  assert.equal(f.waiting().length,3)
  const activated=f.act('activate').items[0]
  assert.equal(activated.active,true)
  assert.equal(f.state().quota.used,4)
  f.brain.memory.silence(last.memoryId)
  await f.say()
  assert.equal(f.state().items.length,1)
  assert.equal(f.state().progress[0].count,2)
  await f.corrections(1)
  const [next,prior]=f.state().items
  assert.equal(next.state,'candidate')
  assert.equal(next.previousVersion,1)
  assert.equal(prior.id,activated.id)
  assert.equal(prior.active,true)
  assert.equal(f.state().quota.used,5)
  assert.equal(f.flags(),0)
})

test('等候签名与扣额事务失败均不可越过审核或影响正常收件',async t=>{
  const f=fixture(t)
  await f.corrections()
  await f.corrections()
  f.act('reject')
  const db=f.brain.store
  const key=db.prepare("SELECT key,value FROM meta WHERE key LIKE 'skill:waiting:%'").get()
  assert.ok(key)
  db.prepare("UPDATE meta SET value='corrupt' WHERE key=?").run(key.key)
  assert.ok((await f.say()).ok)
  assert.equal(f.state().items.length,1)
  db.prepare('UPDATE meta SET value=? WHERE key=?').run(key.value,key.key)
  db.exec("CREATE TRIGGER skip_meter BEFORE UPDATE ON meta WHEN NEW.key='skill:meter:v1' BEGIN SELECT RAISE(IGNORE); END")
  assert.ok((await f.say()).ok)
  assert.equal(f.state().quota.used,1)
  assert.equal(f.waiting().length,3)
  assert.equal(f.flags(),1)
  db.exec('DROP TRIGGER skip_meter')
  await f.say()
  assert.equal(f.state().quota.used,2)
  assert.equal(f.flags(),0)
  assert.ok(f.brain.audit.verify().ok)
})

test('自主收集可跨重启，次数用完和旧草案待审同时发生时也只建一次',async t=>{
  const f=fixture(t,{skillDailyLimit:1,skillAutoAdoptEnabled:true})
  await f.corrections()
  await f.corrections(2)
  f.restart()
  await f.corrections(1)
  assert.equal(f.waiting().length,3)
  assert.equal(f.flags(),1)
  assert.equal(f.state().quota.used,1)
  f.act('reject')
  f.restart()
  await f.say()
  assert.equal(f.state().items.length,1)
  f.tomorrow()
  await f.say()
  const s=f.state()
  assert.equal(s.items.length,2)
  assert.equal(s.items[0].autoEligible,true)
  assert.equal(s.items[0].state,'candidate')
  assert.equal(s.quota.used,1)
  assert.equal(f.flags(),0)
  await f.say()
  assert.equal(f.state().quota.used,1)
})

test('等候时已要求模型复盘，关闭后恢复不会自动按纯本地通过',async t=>{
  const f=fixture(t)
  await f.corrections()
  f.brain.config.skillAutoAdoptEnabled=true
  f.brain.config.skillModelReviewEnabled=true
  await f.corrections()
  f.act('reject')
  f.brain.config.skillModelReviewEnabled=false
  f.brain.resetSkillReview()
  await f.say()
  const [next]=f.state().items
  assert.equal(next.state,'evaluated')
  assert.equal(next.modelReview.status,'held')
  assert.equal(next.modelReview.reason,'cancelled')
  assert.equal(next.active,false)
  assert.equal(f.act('reject').quota.used,4)
})

test('已选中的自动权限只对授权后的完整应答、纠正对生效',async t=>{
  const f=fixture(t,{skillAutoAdoptEnabled:true})
  await f.corrections(2)
  f.brain.config.skillAutoAdoptEnabled=false
  const q=await f.say('再说说看')
  f.brain.noteReply(short[0],{windowId:a,eventId:'last-answer',excludeId:q.memoryId})
  await f.brain.endTurn(a,{turnId:'last-answer',turn:1,seq:40})
  f.brain.config.skillAutoAdoptEnabled=true
  await f.say(short[1])
  const [row]=f.state().items
  assert.equal(row.state,'candidate')
  assert.equal(row.autoEligible,false)
  assert.equal(f.state().quota.used,1)
})

test('技能分页保留原私聊的早期待审及生效项，停用后仍可翻页撤回', async t=>{
  const f=fixture(t)
  await f.corrections()
  const first=f.state().items[0]
  for (const action of ['draft','evaluate','activate']) f.act(action)
  await f.corrections(3,direct,b)
  const pending=f.state().items[0]
  for (let i=0;i<100;i++) {
    if ([25,55,85].includes(i)) f.tomorrow()
    await f.corrections(3,short,'page-fixture-'+i)
  }
  f.restart()
  const api=f.brain.skillEvolution
  const front=api.overview(owner).state
  assert.equal(front.items.length,100)
  assert.deepEqual(front.pagination,{page:1,pages:2,total:102})
  const tail=api.overview(owner,2).state
  assert.deepEqual(tail.pagination,{page:2,pages:2,total:102})
  assert.deepEqual(tail.items.map(x=>x.id),[pending.id,first.id])
  assert.equal(new Set([...front.items,...tail.items].map(x=>x.id)).size,102)
  assert.equal(tail.items[1].active,true)
  assert.deepEqual(api.overview(owner,1_000_000).state.pagination,tail.pagination)
  const command={action:'reject',id:pending.id,revision:pending.revision,confirmed:true}
  for (const page of [0,-1,1.5,'2',null,Infinity]) {
    assert.equal(api.overview(owner,page).reason,'invalid')
    assert.equal(api.act(command,owner,page).reason,'invalid')
  }
  assert.equal(api.overview(null,2).reason,'forbidden')
  const decision=api.act(command,owner,2)
  assert.deepEqual(decision.state.items.map(x=>x.id),[first.id,pending.id])
  assert.equal(decision.state.items[1].state,'rejected')
  assert.equal(api.act(command,owner,2).reason,'stale')
  assert.equal(decision.state.quota.used,front.quota.used)
  f.brain.config.selfEvolutionEnabled=false
  const disabled=api.overview(owner).state
  assert.equal(disabled.items.length,100)
  assert.deepEqual(disabled.pagination,{page:1,pages:2,total:101})
  const [active]=api.overview(owner,2).state.items
  assert.equal(active.id,first.id)
  const undo=api.act({id:active.id,revision:active.revision,action:'rollback',confirmed:true},owner,2)
  assert.equal(undo.ok,true)
  assert.deepEqual(undo.state.pagination,{page:1,pages:1,total:100})
  assert.equal(undo.state.items.length,100)
  f.brain.config.selfEvolutionEnabled=true
  assert.deepEqual(api.activeRules(a),[])
  assert.ok(f.brain.audit.verify().ok)
})

test('收集中按有效的原窗进度独立翻页，撤回来源后空尾页退回且不消费额度',async t=>{
  const f=fixture(t)
  await f.corrections(3,direct)
  const api=f.brain.skillEvolution
  const initial=f.state()
  const {id,revision}=initial.items[0]
  const command={id,revision,action:'draft'}
  for (const p of [0,-2,'2',1.5,NaN,Infinity,null]) {
    assert.equal(api.overview(owner,1,p).reason,'invalid')
    assert.equal(api.act(command,owner,1,p).reason,'invalid')
  }
  assert.equal(api.overview({principal:{kind:'member'}},1,2).reason,'forbidden')
  assert.equal(api.act(command,{...owner,signal:AbortSignal.abort()},1,2).reason,'forbidden')
  await f.corrections(2,short,b)
  const first=f.state().progress[0]
  for(let i=0;i<81;i++) await f.corrections(1,short,'progress-window-'+i)
  const head=f.state()
  assert.deepEqual(head.progressPagination,{page:1,pages:2,total:82})
  assert.equal(head.progress.length,80)
  assert.equal(head.pagination,undefined)
  const tail=api.overview(owner,1,2).state
  assert.deepEqual(tail.progressPagination,{page:2,pages:2,total:82})
  assert.deepEqual(tail.progress.map(row=>row.count),[1,2])
  assert.deepEqual(tail.progress[1],first)
  assert.equal(new Set([...head.progress,...tail.progress].map(row=>row.scope)).size,82)
  assert.doesNotMatch(JSON.stringify(tail.progress),/window-|fixture-|合成|问题|太长/)
  assert.deepEqual(api.overview(owner,1,9999).state,tail)
  assert.deepEqual(tail.quota,initial.quota)
  const written=api.act(command,owner,2,2).state
  assert.deepEqual(written.pagination,{page:1,pages:1,total:1})
  assert.deepEqual(written.progress,tail.progress)
  assert.equal(written.quota.used,initial.quota.used+1)
  const remove=f.brain.store.prepare("UPDATE nodes SET silenced=1 WHERE session=?")
  assert.ok(remove.run('progress-window-80').changes)
  assert.ok(remove.run('progress-window-79').changes)
  const reduced=api.overview(owner,1,2).state
  assert.deepEqual(reduced.progressPagination,{page:1,pages:1,total:80})
  assert.equal(reduced.progress.length,80)
  assert.deepEqual(reduced.progress.at(-1),first)
  assert.deepEqual(reduced.progress.slice(0,78),head.progress.slice(2))
  f.brain.config.selfEvolutionEnabled=false
  const disabled=api.overview(owner,1,2).state
  assert.equal(disabled.progress,undefined)
  assert.equal(disabled.progressPagination,undefined)
})
