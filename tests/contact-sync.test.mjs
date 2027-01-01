// 真实心跳与宿主收件时序。外部模型和发送通道都由本地合成回执代替。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as next} from 'node:timers/promises'
import {boot} from '../engine/src/index.js'
import * as route from '../engine/src/core/nerve-route.js'
import {createNerve} from '../panel/src/nerve.js'

const home='web:sync-original', other='web:sync-other'
const minute=60_000, hour=60*minute
const request='请提醒我买去杭州的车票。', reminder='记得买去杭州的车票。'
function fixture(t,{reply=()=>reminder,bound=false}={}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-contact-sync-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    timezone:'UTC',modelEnabled:false,modelJudgeEnabled:false,museEnabled:false,
    sleepEnabled:false,backupEnabled:false,embedMode:'off',speakEnabled:true,
    speakStart:'08:00',speakEnd:'22:00',quietStart:'23:00',quietEnd:'06:00',
    privateSessionGroups:bound?[[home,other]]:[],
  }))
  const calls=[]
  let at=Date.UTC(2026,8,1,12), seq=0, service, b
  function open() {
    const draw=t.mock.method(Math,'random',()=>0)
    service=boot({dataRoot,now:()=>at,chatFetch:()=>assert.fail('offline')})
    draw.mock.restore()
    b=service.brain
    b.model.connected=()=>true
    b.llm.useProvider((text,options)=>{
      assert.equal(options.purpose,'spontaneous')
      calls.push({text,signal:options.signal})
      return reply()
    })
  }
  open()
  t.after(()=>{service.stop();rmSync(dataRoot,{recursive:true,force:true})})
  async function say(payload=request,windowId=home,hold=false) {
    const turnSignal=new AbortController().signal
    const result=await b.receive({windowId,eventId:'in-'+ ++seq,payload,turnSignal,
      judged:{feelings:{},wants:[],got:[]},meaning:new Map()})
    if (!hold) await b.endTurn(windowId)
    return result
  }
  async function tick(desire=false,delay=minute) {
    at+=delay
    if (desire) for(let i=0;i<4;i++) b.loop.want('问候对方',{amount:1})
    await b.tickAll()
    at++
    await b.tickAll()
    await next()
  }
  async function stage(phase='output',desire=false,delay=minute) {
    const rec=await say(desire?'在呢。':request)
    await tick(desire,delay)
    assert.equal(b.pendingSpeak(),1)
    const {id}=b.speakStatus(null,home)
    if (phase!=='generated') {
      const {intent}=b.speakIntent()
      assert.ok(b.beginSpeak(intent) && b.acceptSpeak(intent))
      if (phase==='output') {
        assert.ok(b.admitSpeak(id,home))
        assert.ok(b.reportSpeak(id,home,'output'))
      }
    }
    return {id,...rec}
  }
  return {get b(){return b},calls,say,tick,stage,
    count:()=>b.store.prepare('SELECT count(*) n FROM contact_requests').get().n,
    restart(){assert.ok(service.stop());open();assert.ok(service.restored.ok)}}
}

test('真人还在等终答时跳过本窗，其他窗口有独立到期的约定仍可拟稿',async t=>{
  const f=fixture(t)
  await f.say(request,home,true)
  await f.tick()
  assert.equal(f.calls.length,0)
  assert.equal(f.count(),1)
  await f.say('请提醒我取书。',other)
  await f.tick(false,31*minute)
  assert.equal(f.calls.length,1)
  assert.match(f.calls[0].text,/取书/u)
  assert.doesNotMatch(f.calls[0].text,/杭州/u)
  assert.equal(f.b.speakIntent().intent.windowId,other)
})

for(const phase of ['start','generated','queued','output']) test('真人取消已进入宿主收件箱，准入前不越过它 '+phase,async t=>{
  const f=fixture(t)
  const handed=[]
  const agent={session:{id:home},status:'idle',inbox:{nextTurn:[]},followup(msg){handed.push(msg)}}
  const ctx={agents:{list:()=>[agent]},on:()=>()=>{}}
  const nerve=createNerve({ctx,brain:f.b,route})
  nerve.start()
  t.after(()=>nerve.stop())
  const rec=phase==='start'?await f.say():await f.stage(phase)
  const inserted=[{id:'cancel-now',role:'user',source:{kind:'user'},content:[{type:'text',text:'取消提醒。'}]}]
  agent.inbox.nextTurn.push(...inserted)
  await nerve.handleEvent(agent.session,{type:'agent/inbox/spliced',data:{inserted,target:'next-turn',start:0,removedCount:0}})
  if(phase==='start') {
    await f.tick()
    assert.equal(f.calls.length,0)
    assert.equal(f.count(),1)
  } else if(phase==='generated') {
    await nerve.drainSpeak()
    assert.equal(handed.length,0)
    assert.equal(f.count(),1)
  } else if(phase==='queued') assert.equal(f.b.admitSpeak(rec.id,home),false)
  else assert.equal(f.b.canTransmitSpeak(rec.id,home,rec.revision,reminder),false)
})

for(const mode of ['other','bound','changed','same']) test('拟稿期间按原窗和原指纹核验 '+mode,async t=>{
  const gate=Promise.withResolvers()
  const f=fixture(t,{reply:()=>gate.promise,bound:mode==='bound'})
  const rec=await f.say()
  await f.tick()
  assert.equal(f.calls.length,1)
  if(mode==='changed') f.b.memory.update(rec.memoryId,{content:'['+home+'] 请提醒我买去南京的车票。'})
  else await f.say('我刚刚到家了。',mode==='same'?home:other)
  gate.resolve(reminder)
  await next()
  assert.equal(f.b.pendingSpeak(),mode==='other'?1:0)
  if(mode==='other') {
    assert.equal(f.calls[0].signal.aborted,false)
    assert.equal(f.b.speakIntent().intent.windowId,home)
  } else assert.equal(f.b.speakStatus(null,home).state,'cancelled')
})

for(const phase of ['generated','queued','output']) test('短暂睡眠也撤销旧稿，不重发已移交的约定 '+phase,async t=>{
  const f=fixture(t)
  const {id,revision}=await f.stage(phase)
  f.b.forceAsleep()
  f.b.wakeUp()
  assert.equal(f.b.pendingSpeak(),0)
  assert.equal(f.b.admitSpeak(id,home),false)
  assert.equal(f.b.canTransmitSpeak(id,home,revision,reminder),false)
  assert.equal(f.count(),phase==='generated'?1:0)
  assert.equal(f.b.speakStatus(id,home).sentAt,null)
})

test('同编号原件变更，已经取走的旧稿也不能移交',async t=>{
  const f=fixture(t)
  const rec=await f.stage('generated')
  const {intent}=f.b.speakIntent()
  f.b.memory.update(rec.memoryId,{content:'['+home+'] 请提醒我取书。'})
  assert.equal(f.b.beginSpeak(intent),false)
  assert.equal(f.b.putDownSpeak(intent),false)
  assert.equal(f.count(),1)
})

for(const action of ['rejected','superseded','withdraw']) test('原件失效要早于模型调用被识别 '+action,async t=>{
  const f=fixture(t),{memoryId:id}=await f.say()
  if(action==='withdraw'){
    assert.ok(f.b.memory.vault.withdraw(id).ok)
    assert.equal(f.count(),0)
    assert.equal(f.b.loop.status().promised,0)
    f.b.memory.reactivate(id)
    f.restart()
  } else f.b.memory.update(id,action==='rejected'?{verificationState:'rejected'}:{tags:['origin:user','record:speech','superseded']})
  await f.tick()
  assert.equal(f.calls.length,0)
  assert.equal(f.b.pendingSpeak(),0)
})

test('原件撤回失败时不丢旧稿，成功后排队权与念头同时收回',async t=>{
  const f=fixture(t),{id,memoryId}=await f.stage('generated')
  f.b.store.exec("CREATE TEMP TRIGGER stop_delete BEFORE DELETE ON contact_requests BEGIN SELECT RAISE(IGNORE); END")
  assert.throws(()=>f.b.memory.vault.withdraw(memoryId),/撤回/u)
  assert.equal(f.b.speakStatus(id,home).state,'generated')
  assert.equal(f.b.pendingSpeak(),1)
  assert.equal(f.b.memory.get(memoryId).silenced,false)
  f.b.store.exec('DROP TRIGGER stop_delete')
  assert.ok(f.b.memory.vault.withdraw(memoryId).ok)
  assert.equal(f.b.pendingSpeak(),0)
  assert.equal(f.b.speakStatus(id,home).state,'cancelled')
  assert.equal(f.b.loop.status().promised,0)
})

test('已移交的原件被撤回后即使恢复也不重发，迟到回执不重新等待用户',async t=>{
  const f=fixture(t),{id,memoryId,revision}=await f.stage()
  assert.ok(f.b.memory.vault.withdraw(memoryId).ok)
  f.b.memory.reactivate(memoryId)
  assert.equal(f.b.canTransmitSpeak(id,home,revision,reminder),false)
  f.restart()
  assert.equal(f.b.reportSpeak(id,other,'sent'),false)
  assert.equal(f.b.reportSpeak(id,home,'sent'),true)
  assert.equal(f.b.reportSpeak(id,home,'delivered'),true)
  assert.equal(f.b.self.snapshot().pending,0)
  assert.equal(f.count(),0)
})

for (const [said,ask,block] of [
  ['我刚吃过午饭。','午饭吃了吗？',true],
  ['我刚吃过午饭。','嗨，你吃过午餐了吗？',true],
  ['我刚到家。','你到家了吗？',true],
  ['我下班了。','你下班了没？',true],
  ['我刚吃过午饭。','你吃过晚饭了吗？',false],
  ['我刚吃过午饭。','你到家了吗？',false],
  ['我还没吃午饭。','你吃过午饭了吗？',false],
  ['他说“我刚吃过午饭”。','你吃过午饭了吗？',false],
  ['我正准备吃午饭。','你吃过午饭了吗？',false],
  ['你已经吃过午饭了吗？','你吃过午饭了吗？',false],
]) test('只拦截刚明确回答的同一近况 '+said+' / '+ask,async t=>{
  const f=fixture(t,{reply:()=>ask})
  await f.say(said)
  await f.tick(true)
  assert.equal(f.calls.length,1)
  assert.equal(f.calls[0].text.includes(said),false)
  assert.equal(f.b.pendingSpeak(),block?0:1)
})

for (const mode of ['bound-other','expired','withdraw','restart']) test('近况只取原窗近期有效原件 '+mode,async t=>{
  const f=fixture(t,{reply:()=>'你吃过午饭了吗？',bound:true})
  const {memoryId}=await f.say('我刚吃过午饭。')
  if(mode==='withdraw') assert.ok(f.b.memory.vault.withdraw(memoryId).ok)
  if(mode==='restart') f.restart()
  await f.say('嗨。',mode==='bound-other'?other:home)
  await f.tick(true,mode==='expired'?31*minute:minute)
  assert.equal(f.calls.length,1)
  assert.equal(f.b.pendingSpeak(),mode==='restart'?0:1)
})

test('宿主最终改写的问候也要核对已答问题，明确约定仍然可以发送',async t=>{
  const f=fixture(t,{reply:()=>'我来打个招呼。'})
  await f.say('我刚吃过午饭。')
  const {id,revision}=await f.stage('output',true)
  assert.equal(f.b.canTransmitSpeak(id,home,revision,'你吃过午饭了吗？'),false)
  assert.equal(f.b.canTransmitSpeak(id,home,revision,'你到家了吗？'),true)
  const g=fixture(t,{reply:()=>'吃过午饭了吗？'})
  await g.say('我刚吃过午饭。')
  await g.say('请提醒我吃午饭。')
  await g.tick()
  assert.equal(g.b.pendingSpeak(),1)
})

test('刚聊过的日常问候不虚构久别，也不为改写再占一次模型额度',async t=>{
  const f=fixture(t,{reply:()=>'嘿，好久没冒泡了，来打个招呼。'})
  await f.say('傍晚在河边散步。')
  await f.tick(true,16*minute)
  assert.equal(f.calls.length,1)
  assert.equal(f.b.pendingSpeak(),0)
  assert.equal(f.b.speakStatus(null,home).state,'failed')
  assert.equal(f.b.readDiagnostics().days[0].speak.invalid,1)
  assert.match(f.calls[0].text,/不猜.*间隔/u)
  assert.doesNotMatch(f.calls[0].text,/河边|散步|16|web:/u)
})

test('发送前核对久别说法，保留日常话题、已约定事项和真正的久别问候',async t=>{
  const f=fixture(t,{reply:()=>'想跟你打声招呼。'})
  const {id,revision}=await f.stage('output',true,16*minute)
  for (const text of ['好久不见呀。','我好久没找你聊天了。','咱们好几天没说话啦。','很久没和你聊了。','嘿， 好 久 没 冒 泡 了！']) {
    assert.equal(f.b.canTransmitSpeak(id,home,revision,text),false,text)
  }
  for (const text of ['我好久没画过荷花了。','好久没聊这本小说了。','今天的好心情多留一会儿吧。']) {
    assert.equal(f.b.canTransmitSpeak(id,home,revision,text),true,text)
  }
  const g=fixture(t,{reply:()=>'好久不见，最近好吗？'})
  await g.say('在呢。')
  await g.tick(true,72*hour)
  assert.equal(g.b.pendingSpeak(),1)
  const h=fixture(t,{reply:()=>'记得读《好久不见》哦。'})
  await h.say('请提醒我读《好久不见》。')
  await h.tick()
  assert.equal(h.b.pendingSpeak(),1)
})

for (const state of ['sent','delivered','unknown','failed']) test('问候记账使用最终发送文字，跨重启只按实发去重 '+state,async t=>{
  let draft='第一份合成问候。'
  const f=fixture(t,{reply:()=>draft})
  const actual='这会儿一切顺利吗？'
  const first=await f.stage('output',true)
  assert.ok(f.b.canTransmitSpeak(first.id,home,first.revision,actual))
  assert.ok(f.b.reportSpeak(first.id,home,state))
  f.restart()
  draft='第二份合成问候。'
  const second=await f.stage('output',true,5*hour)
  const allowed=f.b.canTransmitSpeak(second.id,home,second.revision,' 这会儿一切顺利吗！')
  assert.equal(allowed,state==='unknown' || state==='failed')
  const rows=f.b.store.prepare("SELECT key,value FROM meta WHERE key GLOB 'outreach:greeting:*'").all()
  assert.doesNotMatch(JSON.stringify(rows),/第一份|第二份|顺利|web:sync/u)
  assert.ok(rows.length<=2)
})

test('已发问候独立于未决队列，失败尝试或重启不能挤掉一天内的去重摘要',async t=>{
  const f=fixture(t,{reply:()=>'我来打个招呼。'})
  const {id}=await f.stage('output',true)
  assert.ok(f.b.reportSpeak(id,home,'sent'))
  for(let n=0;n<260;n++) f.b.enqueueSpeak('未提交的合成草稿',{windowId:other})
  assert.equal(f.b.speakStatus(id,home),null)
  f.restart()
  await f.say('你好。')
  await f.tick(true,5*hour)
  assert.equal(f.calls.length,2)
  assert.equal(f.b.pendingSpeak(),0)
  await f.tick(true,20*hour)
  assert.equal(f.b.pendingSpeak(),1)
})

test('迟到回执以真实发送时刻去重。登记失败不拆分冷却、回执和问候',async t=>{
  const f=fixture(t,{reply:()=>'我来打个招呼。'})
  const {id}=await f.stage('output',true)
  assert.ok(f.b.reportSpeak(id,home,'unknown'))
  f.restart()
  await f.tick(false,24*hour)
  f.b.store.exec("CREATE TEMP TRIGGER no_digest BEFORE INSERT ON meta WHEN NEW.key GLOB 'outreach:greeting:sent:*' BEGIN SELECT RAISE(IGNORE); END")
  assert.throws(()=>f.b.reportSpeak(id,home,'sent'),/问候/u)
  assert.equal(f.b.speakStatus(id,home).state,'unknown')
  assert.equal(f.b.store.prepare("SELECT 1 FROM meta WHERE key='outreach:sent'").get(),undefined)
  f.b.store.exec('DROP TRIGGER no_digest')
  assert.ok(f.b.reportSpeak(id,home,'sent'))
  await f.say('你好。')
  await f.tick(true,5*hour)
  assert.equal(f.b.pendingSpeak(),0)
})

for(const phase of ['generated','queued']) test('新问候已经排队才收到上一条同文的成功回执 '+phase,async t=>{
  const f=fixture(t,{reply:()=>'今天过得如何？'})
  const first=await f.stage('output',true)
  assert.ok(f.b.reportSpeak(first.id,home,'unknown'))
  const second=await f.stage(phase,true,5*hour)
  assert.ok(f.b.reportSpeak(first.id,home,'sent'))
  if (phase==='generated') assert.equal(f.b.speakIntent().ok,false)
  else assert.equal(f.b.admitSpeak(second.id,home),false)
  assert.equal(f.b.speakStatus(second.id,home).state,'cancelled')
  assert.equal(f.b.pendingSpeak(),0)
})
