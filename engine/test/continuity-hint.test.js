// 只检查真人回执、短提示和临发复核。隔离临时库，无模型、检索或外部请求。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {boot} from '../src/index.js'
import * as configModule from '../src/core/config.js'
import {EngineHost} from '../../panel/src/engine.js'
import {createSection} from '../../panel/src/cognition.js'
import {preparing,requestBrief} from '../../panel/src/lianxi-request.mjs'

const home='web:home', other='onebot-private-1234'
const hour=3600e3, start=Date.UTC(2026,1,10,13)
const greeting='鲢汐，我回来啦！', activity='我最近在学画画。', update='上次那件事有结果了。'
const welcome=/welcome them back/i, acknowledge=/acknowledge their update/i
function fixture(t,patch={}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'return-hint-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({timezone:'UTC',modelEnabled:false,embedMode:'off',
    sleepEnabled:false,museEnabled:false,speakEnabled:false,backupEnabled:false,retentionEnabled:false,...patch}))
  let at=start,seq=0,service
  const open=()=>boot({dataRoot,now:()=>at,chatFetch:()=>assert.fail('unexpected model request')})
  service=open()
  t.after(()=>{service.stop();rmSync(dataRoot,{recursive:true,force:true})})
  const send=async(payload,options={})=>{
    const {brain:b}=service
    const life=new AbortController()
    const record=await b.receive({windowId:home,payload,eventId:String(++seq),turnSignal:life.signal,
      judged:{feelings:{}},meaning:new Map(),...options})
    assert.ok(record.ok)
    return {id:record.memoryId,life}
  }
  const previous=async(text=activity,windowId=home)=>{
    const {id}=await send(text,{windowId})
    await service.brain.endTurn(windowId)
    return id
  }
  return {
    get b(){return service.brain},
    send,previous,
    advance(ms){at+=ms},
    restart(){assert.equal(service.stop(),true);service=open();assert.ok(service.restored.ok)},
    set(patch){
      const host=new EngineHost({dataRoot})
      Object.assign(host,{brain:service.brain,configModule})
      host.saveConfig(patch,{actor:'owner'})
    },
    hint(id,sid=home){return service.brain.continuityHint(sid,id,()=>{})},
  }
}

test('普通文本和首见不加提示，久别也只认原窗真人回执，重启后仅输出固定短句',async t=>{
  const f=fixture(t)
  const old=await f.previous()
  f.advance(72*hour)
  f.restart()
  const {id}=await f.send(greeting)
  const hint=f.hint(id)
  assert.match(hint,welcome)
  assert.ok(hint.length<=100)
  assert.doesNotMatch(hint,/[\d\p{Script=Han}]|web|home/u)
  assert.equal(f.hint(old),'')
  assert.equal(f.hint(id,other),'')
  assert.equal(f.b.memory.get(old).access_count,0)
  assert.equal(f.b.llm.usage().used,0)
  assert.equal(f.b.pendingSpeak(),0)
  assert.equal(f.b.referencePermit(home,'帮我整理一下这份材料').continuity,undefined)
  await f.b.endTurn(home)
  assert.equal(f.hint(id),'')
})

test('近况只接本人主动分享，按完整间隔而非跨过午夜',async t=>{
  const f=fixture(t,{quietStart:'00:00',quietEnd:'00:00'})
  assert.equal(f.hint((await f.send(greeting)).id),'')
  f.advance(10*hour+59*60e3)
  await f.previous()
  f.advance(2*60e3)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  f.advance(11*hour)
  await f.previous()
  f.advance(3*hour)
  assert.match(f.hint((await f.send(update)).id),acknowledge)
  await f.previous()
  f.advance(8*24*hour)
  assert.equal(f.hint((await f.send(update)).id),'')
})

test('跨过夏令时的三个日历日仍按实际经过的小时判定',async t=>{
  const f=fixture(t,{timezone:'America/New_York'})
  f.advance(Date.UTC(2026,2,6,20)-start)
  await f.previous()
  f.advance(71*hour)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  await f.previous()
  f.advance(72*hour)
  assert.match(f.hint((await f.send(greeting)).id),welcome)
})

test('排队签票与实际收件相隔十秒时，时间上下限只比较两次真实回执',async t=>{
  for (const [line,gap,expected] of [
    [greeting,72*hour,welcome],[greeting,72*hour-1,null],
    [update,2*hour,acknowledge],[update,2*hour-1,null],
    [update,168*hour,acknowledge],[update,168*hour+1,null],
  ]) {
    const f=fixture(t)
    const first=f.b.referencePermit(home,activity)
    f.advance(10000)
    await f.send(activity,{referenceAtEnqueue:first})
    f.b.endTurn(home)
    const at=f.b.experience.snapshot().at
    f.advance(gap-10000)
    const second=f.b.referencePermit(home,line)
    f.advance(10000)
    const {id}=await f.send(line,{referenceAtEnqueue:second})
    assert.equal(f.b.experience.snapshot().at-at,gap)
    if (expected) assert.match(f.hint(id),expected)
    else assert.equal(f.hint(id),'')
  }
})

test('不推断无主语的近况，只接明确自述，迟到的旧回执不复用',async t=>{
  const f=fixture(t)
  await f.previous()
  f.advance(2*hour)
  assert.equal(f.hint((await f.send('最近挺好。')).id),'')
  await f.previous()
  f.advance(2*hour)
  assert.match(f.hint((await f.send('我最近过得挺好。')).id),acknowledge)
  await f.previous()
  f.advance(72*hour)
  const entry=await f.send(greeting,{eventId:'delayed'})
  assert.match(f.hint(entry.id),welcome)
  f.advance(30_000)
  assert.equal(f.hint(entry.id),'')
  await f.b.endTurn(home)
  f.advance(72*hour)
  const replay=await f.send(greeting,{eventId:'delayed'})
  assert.equal(replay.id,entry.id)
  assert.equal(f.hint(replay.id),'')
})

test('历史证据被锁定、改口或取消时，临发不能再用原提示',async t=>{
  const f=fixture(t)
  for(const action of ['protected','corrected','rejected','work','no-key','no-access']){
    const prior=await f.previous()
    f.advance(72*hour)
    const entry=await f.send(greeting,action==='work'?{workAtEnqueue:true}:action==='no-key'?{eventId:null}:
      action==='no-access'?{referenceAtEnqueue:null}:{})
    if(action==='protected')assert.ok(f.b.memory.vault.setProtected(prior,true).ok)
    if(action==='corrected'){
      const row=f.b.memory.get(prior)
      f.b.memory.update(prior,{tags:[...row.tags,'corrects:meeting']})
    }
    if(action==='rejected') f.b.memory.update(prior,{verificationState:'rejected'})
    assert.equal(f.hint(entry.id),'',action)
  }
})

for(const action of ['off','after','queued'])test('重启不恢复无授权的既往回执 '+action,async t=>{
  const f=fixture(t)
  const grant=f.b.referencePermit(home,activity)
  if(action==='after')await f.previous()
  f.set({stateInjectEnabled:false})
  if(action==='off')await f.previous()
  f.set({stateInjectEnabled:true})
  if(action==='queued'){
    await f.send(activity,{referenceAtEnqueue:grant})
    await f.b.endTurn(home)
  }
  f.restart()
  f.advance(72*hour)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  await f.previous()
  f.restart()
  f.advance(72*hour)
  assert.match(f.hint((await f.send(greeting)).id),welcome)
})

test('关闭开关失败时配置与无身份回执一起保留',async t=>{
  const f=fixture(t)
  await f.previous()
  const marker=f.b.store.prepare("SELECT value FROM meta WHERE key='continuity:revision'")
  assert.equal(marker.get()?.value,String(f.b.experience.snapshot().revision))
  f.b.store.exec(`CREATE TEMP TRIGGER fail_revoke BEFORE DELETE ON meta
    WHEN OLD.key='continuity:revision' BEGIN SELECT RAISE(ABORT,'test'); END`)
  assert.throws(()=>f.set({workModeEnabled:true}),/config-save-failed/)
  assert.equal(f.b.config.workModeEnabled,false)
  assert.equal(marker.get().value,String(f.b.experience.snapshot().revision))
  f.restart()
  f.advance(72*hour)
  assert.match(f.hint((await f.send(greeting)).id),welcome)
})

test('撤回、更正、转述、健康、档案、工作和群聊不提供衔接线索',async t=>{
  const f=fixture(t)
  for(const text of ['更正一下，我没在学画画','他说“我最近在学画画”','我最近在看病','我最近很焦虑','我最近在做项目部署','我正在准备复诊']) {
    await f.previous(text)
    f.advance(72*hour)
    assert.equal(f.hint((await f.send(greeting)).id),'',text)
  }
  for(const text of ['我没回来','她说“我回来啦”','如果我回来了呢','查我的档案','翻档案：我最近在学画画','我回来啦，帮我查代码','我回来啦，别问','我最近手术后好了很多','你最近怎么样？']) {
    await f.previous()
    f.advance(72*hour)
    assert.equal(f.hint((await f.send(text)).id),'',text)
  }
  const old=await f.previous()
  f.advance(72*hour)
  assert.ok(f.b.memory.vault.withdraw(old).ok)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  await f.previous(activity,'onebot-group-1234')
  f.advance(72*hour)
  assert.equal(f.hint((await f.send(greeting,{windowId:'onebot-group-1234'})).id,'onebot-group-1234'),'')
})

test('多端切换不借用绑定窗口，迟到收件、免打扰和时钟倒拨均不猜测',async t=>{
  const f=fixture(t,{privateSessionGroups:[[home,other]]})
  await f.previous()
  f.advance(96*hour)
  await f.previous(activity,other)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  f.advance(72*hour)
  const grant=f.b.referencePermit(home,greeting)
  await f.previous(activity,other)
  assert.equal(f.hint((await f.send(greeting,{referenceAtEnqueue:grant})).id),'')
  await f.previous()
  f.advance(-72*hour)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  f.advance(72*hour)
  await f.previous()
  f.advance(72*hour)
  f.b.experience.setQuiet(other,true)
  assert.equal(f.hint((await f.send(greeting)).id),'')
  f.b.experience.setQuiet(other,false)
  await f.previous()
  f.advance(82*hour)
  assert.equal(f.hint((await f.send(greeting)).id),'')
})

test('排队或临发期间撤权后立即重开，不得用新授权补发旧提示',async t=>{
  const f=fixture(t)
  for(const key of ['stateInjectEnabled','feelEnabled','liveMoodEnabled','workModeEnabled']) {
    await f.previous()
    f.advance(72*hour)
    const grant=f.b.referencePermit(home,greeting)
    assert.ok(grant.continuity)
    const was=f.b.config[key]
    f.set({[key]:!was})
    f.set({[key]:was})
    assert.equal(f.hint((await f.send(greeting,{referenceAtEnqueue:grant})).id),'',key)
    await f.previous()
    f.advance(72*hour)
    const {id}=await f.send(greeting)
    assert.match(f.hint(id),welcome)
    f.set({[key]:!was})
    f.set({[key]:was})
    assert.equal(f.hint(id),'',key)
  }
})

for(const action of ['accepted','withdraw','current','abort','append','quiet','rewind','revoke']) {
  test('只在原回合临发复核通过后提供一次，工具续步不重复 '+action,async t=>{
    const f=fixture(t)
    const prior=await f.previous()
    f.advance(72*hour)
    const {id,life}=await f.send(greeting)
    const frame=new AbortController()
    let render
    // 固定空记忆和空情绪，单独核实这一个贡献者。
    const section=createSection({config:f.b.config,continuityHint:f.b.continuityHint,
      cognition:{prime:async()=>{},renderBrief:()=>'',renderMood:()=>''}})
    const stop=section.register({systemPrompt:{context(v){render=v.text;return ()=>{}},refreshContext(){}}})
    t.after(stop)
    const context={session:home,signal:frame.signal}
    render({...context,lianxiRequest:preparing})
    await section.prime(home,greeting,id,frame.signal,life.signal)
    const prepare=()=>{
      const request=requestBrief(home,{signal:frame.signal,turn:5})
      render({...context,lianxiRequest:request.slot})
      return ()=>request.project([])
    }
    assert.equal(render(context),'')
    prepare()
    const send=prepare()
    assert.match(f.hint(id),welcome)
    if(action==='withdraw')assert.ok(f.b.memory.vault.withdraw(prior).ok)
    if(action==='current')assert.ok(f.b.memory.vault.withdraw(id).ok)
    if(action==='abort')life.abort()
    if(action==='append')await f.send(greeting,{turnSignal:life.signal})
    if(action==='quiet')f.b.experience.setQuiet(home,true)
    if(action==='revoke'){
      f.set({liveMoodEnabled:false})
      f.set({liveMoodEnabled:true})
    }
    if(action==='rewind')f.advance(-1000)
    if(action==='accepted')assert.match(JSON.stringify(send()),welcome)
    else assert.deepEqual(send(),[])
    assert.deepEqual(prepare()(),[])
    assert.equal(f.b.llm.usage().used,0)
  })
}
