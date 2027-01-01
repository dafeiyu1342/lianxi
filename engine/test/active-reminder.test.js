// 只验证本地交接许可，不调用模型或真实发送通道。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../src/core/brain.js'
import {boot} from '../src/index.js'

async function fixture(t){
  const dataRoot=mkdtempSync(join(tmpdir(),'contact-source-'))
  const windowId='onebot-private-123'
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({timezone:'UTC',modelEnabled:false,
    embedMode:'off',sleepEnabled:false,backupEnabled:false,speakEnabled:true}))
  let at=Date.UTC(2026,2,1,13)
  const brain=createBrain({dataRoot,now:()=>at})
  t.after(()=>{if(brain.store.isOpen){brain.studio.close();brain.store.close()};rmSync(dataRoot,{recursive:true,force:true})})
  const request=await brain.receive({windowId,eventId:'request',payload:'明天提醒我买去杭州的车票',judged:{feelings:{}},meaning:new Map()})
  await brain.endTurn(windowId)
  at+=86400e3
  const requestId=request.memoryId
  const intent=brain.enqueueSpeak('待发提醒',{kind:'spontaneous',reason:'promised',windowId,requestId,revision:request.revision})
  assert.equal(brain.beginSpeak(brain.speakIntent().intent),true)
  assert.equal(brain.acceptSpeak(intent),true)
  const admit=()=>brain.admitSpeak(intent.id,windowId)
  const send=()=>brain.canTransmitSpeak(intent.id,windowId,request.revision)
  const complete=()=>brain.reportSpeak(intent.id,windowId,'output')
  return {dataRoot,brain,intent,requestId,admit,send,complete,advance:ms=>{at+=ms}}
}

function revisions(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'contact-change-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({timezone:'UTC',modelEnabled:false,
    embedMode:'off',sleepEnabled:false,backupEnabled:false,speakEnabled:true,speakStart:'08:00',speakEnd:'21:00'}))
  let at=Date.UTC(2026,8,1,12),sequence=0,brain,app
  const prompts=[]
  function start() {
    const draw=t.mock.method(Math,'random',()=>0)
    app=boot({dataRoot,now:()=>at})
    draw.mock.restore()
    brain=app.brain
    brain.model.connected=()=>true
    brain.llm.useProvider((prompt,{purpose})=>{
      assert.equal(purpose,'spontaneous')
      prompts.push(prompt)
      return '别忘了留点时间。'
    })
  }
  function close(){app.stop()}
  start()
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true})})
  async function say(payload,windowId='web-A'){
    const r=await brain.receive({windowId,eventId:'in-'+ ++sequence,payload,judged:{feelings:{}},meaning:new Map()})
    await brain.endTurn(windowId)
    return r.memoryId
  }
  return {say,get b(){return brain},restart(){close();start()},prompts,
    async tick(minutes){at+=minutes*60000;await brain.tickAll();at++;await brain.tickAll();await new Promise(resolve=>setImmediate(resolve))},
    requests(){return brain.store.prepare('SELECT memory_id FROM contact_requests ORDER BY rowid').all().map(r=>r.memory_id)}}
}

for (const [change,city] of [
  ['刚才说错了，改成明天提醒我买去南京的车票。','南京'],
  ['更正一下，买去杭州的车票改到明天再提醒。','杭州'],
]) test('改口只保留新约定，重启后仍按原窗的新时间和对象拟稿 '+city,async t=>{
  const f=revisions(t)
  const first=await f.say('请提醒我买去杭州的车票。')
  const next=await f.say(change)
  assert.deepEqual(f.requests(),[next])
  assert.equal(f.b.memory.get(first).content,'[web-A] 请提醒我买去杭州的车票。')
  assert.deepEqual(f.b.memory.affairs.list('web-A').map(row=>row.id),[next])
  f.restart()
  await f.tick(31)
  assert.equal(f.prompts.length,0)
  await f.tick(1440)
  assert.equal(f.prompts.length,1)
  assert.ok(f.prompts[0].includes('买去'+city+'的车票'))
  assert.doesNotMatch(f.prompts[0],/说错了|更正一下/)
  assert.equal(f.b.memory.affairs.status(next).state,'open')
  await f.say('我已经买好去'+city+'的车票了。')
  assert.equal(f.b.memory.affairs.status(next).state,'done')
  assert.deepEqual(f.requests(),[])
})

test('改口证据不唯一、引用、疑问、条件句、不同私聊都不改动原件',async t=>{
  const f=revisions(t)
  const first=await f.say('请提醒我买去杭州的车票。')
  const change='刚才说错了，改成明天提醒我买去南京的车票'
  await f.say(change,'web-B')
  for (const text of ['“'+change+'”',change+'吗？','如果'+change,'刚才说错了，改成明天提醒我爸爸买票',
    '更正一下，买去南京的车票改到明天再提醒。','更正一下，买去杭州的车票改到没空再提醒。']) await f.say(text)
  assert.deepEqual(f.requests(),[first])
  const second=await f.say('后天提醒我买去杭州的车票。')
  await f.say('更正一下，买去杭州的车票改到明天再提醒。')
  await f.say(change)
  assert.deepEqual(f.requests(),[first,second])
  for(const id of [first,second]) assert.equal(f.b.memory.affairs.status(id).state,'open')
})

test('宿主改写成虚报已办的消息后不能获准发送，正常提醒仍可通过',async t=>{
  const {brain,intent,admit,complete}=await fixture(t)
  assert.ok(admit())
  assert.ok(complete())
  const canSend=text=>brain.canTransmitSpeak(intent.id,intent.windowId,intent.revision,text)
  assert.equal(canSend('读书会那边我订好座位了，你记得到时候来啊。'),false)
  assert.equal(canSend('我帮你订好座位啦。'),false)
  assert.equal(canSend('闹钟设好啦！'),false)
  assert.equal(canSend('记得订好座位啦。'),true)
  assert.equal(canSend('我已经替你设好闹钟了。'),false)
  assert.equal(canSend('你要订的座位订好了吗？'),true)
  for (const claim of ['我已经帮你买好车票了。','我给你买好了两张去杭州的高铁票。','机票我已帮你订好了。','我帮你把车票买好了。',
    '你的车票我已经买好了。','我已经成功帮你买好车票了。','我帮你买好了明天去杭州的两张车票。',
    '你的提醒我定好了。','刚抢到去北京的2张高铁票。']) {
    assert.equal(canSend(claim),false,claim)
  }
  for (const valid of ['你车票买好了吗？','我没帮你买过车票。','别忘了买票。','你说“我买好车票了”。','记得买好去杭州的车票。',
    '你的车票我还没买好。','你的车票你买好了。','你已经成功买好车票了。','你说你的车票我已经买好了。','你的车票我买好了吗？',
    '你订好了车票。','我列好去上海的两张车票预算了。','你的提醒我还没定好。']) {
    assert.equal(canSend(valid),true,valid)
  }
})

for (const phase of ['queued','processing']) {
  for (const action of ['withdraw','done','cancelled','reopen','replace','off','normal']) {
    test('提醒交接 '+phase+' 后再次核对最初原件 '+action,async t=>{
      const {brain:b,intent,requestId:id,admit,send,complete}=await fixture(t)
      if (phase==='processing')assert.ok(admit())
      if (action==='withdraw')assert.ok(b.memory.vault.withdraw(id).ok)
      if (action==='replace')b.memory.update(id,{content:'['+intent.windowId+'] 明天提醒我去取书'})
      if (action==='off')b.config.speakEnabled=false
      if (action==='done'||action==='cancelled')assert.ok(b.memory.vault.setAffairState(id,action).ok)
      if (action==='reopen'){
        assert.ok(b.memory.vault.setAffairState(id,'done').ok)
        assert.ok(b.memory.vault.setAffairState(id,'open').ok)
      }
      const permitted=action==='normal'
      if (phase==='queued')assert.equal(admit(),permitted)
      else {
        assert.ok(complete())
        assert.equal(send(),permitted)
      }
      assert.equal(b.store.prepare('SELECT count(*) n FROM contact_requests').get().n,0)
      assert.equal(b.pendingSpeak(),0)
      assert.equal(b.beginSpeak(intent),false)
      assert.equal(b.speakStatus(intent.id,intent.windowId).sentAt,null)
    })
  }
}

for(const room of ['same','other'])test('旧提醒已入队，先收到取消提醒 '+room,async t=>{
  const {brain:b,intent,admit}=await fixture(t)
  const current=room==='same'?intent.windowId:'onebot-private-456'
  await b.receive({windowId:current,eventId:'stop-reminder',payload:'取消提醒',judged:{feelings:{}},meaning:new Map()})
  await b.endTurn(current)
  assert.equal(admit(),room!=='same')
  assert.equal(b.pendingSpeak(),0)
})

for(const [payload,permit] of [
  ['取消提醒我还书',true],['取消明天的提醒',true],['取消今天的通知',true],
  ['取消今天的提醒',false],['取消买去杭州的车票的提醒',false],['我刚刚到家了',false]
]) test('移交后只撤对应约定，普通真人来信仍优先 '+payload,async t=>{
  const {brain:b,intent,admit,complete}=await fixture(t)
  const {windowId,id}=intent
  const input=await b.receive({windowId,eventId:'cancel',payload,judged:{feelings:{}},meaning:new Map()})
  b.endTurn(windowId)
  assert.equal(admit(),permit)
  if(permit){
    assert.ok(complete())
    assert.equal(b.canTransmitSpeak(id,windowId,input.revision),true)
  }
  assert.equal(b.beginSpeak(intent),false)
  assert.equal(b.pendingSpeak(),0)
})

test('已交接的提醒不能跨停用重开或重启获得新的发送许可',async t=>{
  const {brain:b,intent,admit,send,complete,dataRoot}=await fixture(t)
  assert.ok(admit() && complete() && send())
  b.config.speakEnabled=false
  b.interruptSpeak()
  b.config.speakEnabled=true
  assert.equal(send(),false)
  b.studio.close()
  b.store.close()
  const restored=createBrain({dataRoot,now:()=>intent.at})
  t.after(()=>{restored.studio.close();restored.store.close()})
  assert.equal(restored.canTransmitSpeak(intent.id,intent.windowId,intent.revision),false)
  assert.equal(restored.pendingSpeak(),0)
})

test('普通问候不能覆盖仍在移交中的预约许可，冷却后只允许新件',async t=>{
  const {brain:b,intent,admit,send,complete,advance}=await fixture(t)
  const next=()=>b.enqueueSpeak('合成问候',{kind:'spontaneous',reason:'desire',
    windowId:'web:other',revision:b.experience.snapshot().revision})
  const held=next()
  assert.equal(b.beginSpeak(b.speakIntent().intent),false)
  assert.ok(admit() && complete() && send())
  advance(4*3600000)
  assert.equal(b.beginSpeak(held),false)
  const fresh=next()
  assert.ok(b.beginSpeak(b.speakIntent().intent))
  assert.equal(send(),false)
  assert.equal(b.admitSpeak(fresh.id,fresh.windowId),true)
  assert.equal(b.reportSpeak(fresh.id,fresh.windowId,'output'),true)
  assert.ok(b.canTransmitSpeak(fresh.id,fresh.windowId,fresh.revision))
  assert.equal(b.canTransmitSpeak(intent.id,intent.windowId,intent.revision),false)
})
