import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as next,setTimeout as wait} from 'node:timers/promises'
import {createBrain} from '../src/core/brain.js'
import * as route from '../src/core/nerve-route.js'
import {createNerve} from '../../panel/src/nerve.js'

const minute=60_000
async function setup(t,online) {
  let at=Date.UTC(2026,11,10,6),number=0,lists=0
  const root=mkdtempSync(join(tmpdir(),'reminder-ready-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({
    timezone:'Asia/Shanghai',modelEnabled:true,chatModel:'fixture',chatApiEndpoint:'https://example.invalid/v1',
    modelJudgeEnabled:false,embedMode:'off',sleepEnabled:false,backupEnabled:false,localDrawingEnabled:false,
    quietStart:'22:00',quietEnd:'07:00',speakStart:'12:00',speakEnd:'19:00',
  }))
  const calls=[],delivered=[]
  const draw=t.mock.method(Math,'random',()=>0)
  const b=createBrain({dataRoot:root,now:()=>at,chatFetch:async(_,init)=>{
    const prompt=JSON.parse(init.body).messages.at(-1).content
    if (prompt!=='在吗？回一个字就行。') calls.push(prompt)
    return Response.json({choices:[{message:{role:'assistant',content:'到了约定时间。'}}]})
  }})
  draw.mock.restore()
  const ctx={on:()=>()=>{},agents:{list(){
    lists++
    return online.map(id=>({session:{id},status:'idle',followup(){delivered.push(id);return {accepted:true}}}))
  }}}
  const nerve=createNerve({ctx,brain:b,route})
  nerve.start()
  t.after(()=>{nerve.stop();b.studio.close();b.store.close();rmSync(root,{recursive:true,force:true})})
  b.saveSecret('main','synthetic-only')
  assert.equal(await b.model.connect(),true)
  const send=async(windowId,payload)=>{
    const r=await b.receive({windowId,payload,eventId:String(++number),judged:{feelings:{}},meaning:new Map()})
    await b.endTurn(windowId)
    return r
  }
  const step=async(ms=1)=>{
    at+=ms
    await b.tickAll()
    at++
    await b.tickAll()
    await next()
  }
  const pending=()=>b.store.prepare('SELECT count(*) AS n FROM contact_requests').get().n
  return {b,send,step,pending,calls,delivered,nerve,lists:()=>lists,advance:ms=>{at+=ms}}
}

test('未来约定保持可见，不挤掉日常走神。到期立即取得选择优先权',async t=>{
  const f=await setup(t,['a'])
  await f.send('a','下周一提醒我买船票')
  assert.equal(f.b.loop.status().promised,1)
  assert.ok(f.b.loop.urge()<1)
  f.b.loop.setRestless(1)
  for(let i=0;i<5;i++) assert.equal(f.b.loop.tick().action.type,'muse')
  assert.equal(f.lists(),0)
  f.advance(82*60*minute)
  assert.equal(f.b.loop.tick().action.type,'promised')
  assert.equal(f.pending(),1)
})

test('将到期的约定不能被临时问候占用冷却时间',async t=>{
  const f=await setup(t,['a'])
  await f.send('a','今天14:20提醒我取书')
  for(let i=0;i<4;i++) f.b.loop.want('想问候对方',{amount:1})
  await f.step(1000)
  await f.nerve.drainSpeak()
  assert.equal(f.calls.length,0)
  assert.equal(f.pending(),1)
  await f.step(31*minute)
  await f.nerve.drainSpeak()
  assert.equal(f.calls.length,1)
  assert.match(f.calls[0],/取书/u)
  assert.deepEqual(f.delivered,['a'])
  assert.equal(f.pending(),0)
})

test('休整中约定刚到期即优先复核，早一分钟不提前，移交后不重投',async t=>{
  const f=await setup(t,['a'])
  await f.send('a','今天14:01提醒我给花浇水')
  f.b.loop.rest(30)
  await f.step(59_000)
  assert.equal(f.calls.length,0)
  await f.step(1000)
  await f.nerve.drainSpeak()
  assert.deepEqual(f.delivered,['a'])
  await f.step(2*minute)
  await f.nerve.drainSpeak()
  assert.equal(f.calls.length,1)
  assert.equal(f.pending(),0)
})

for (const state of ['ready','cancelled','stopped','working']) {
  test('新稿就绪主动通知宿主，不等下一分钟，传送前再查许可 '+state,async t=>{
    const f=await setup(t,['a'])
    const events=[]
    f.b.bus.on('speak:ready',data=>events.push(data))
    await f.send('a','请提醒我浇花')
    await f.step()
    assert.equal(f.calls.length,1)
    assert.deepEqual(events,[{}])
    if (state==='stopped') f.nerve.stop()
    if (state==='working') f.b.config.workModeEnabled=true
    if (state==='cancelled') await f.send('a','不用提醒我了')
    await wait(350)
    assert.deepEqual(f.delivered,state==='ready'?['a']:[])
    if (state==='ready') {
      await f.nerve.drainSpeak()
      assert.deepEqual(f.delivered,['a'])
      assert.equal(f.pending(),0)
    }
  })
}

for (const cancel of [false,true]) {
  test('到期时普通回复仍在进行，短暂让位后复查'+(cancel?'已撤销的约定':'有效约定'),async t=>{
    const f=await setup(t,['a'])
    const turn=new AbortController()
    await f.b.receive({windowId:'a',eventId:'original',payload:'请提醒我给花浇水',turnSignal:turn.signal,
      judged:{feelings:{}},meaning:new Map()})
    await f.step()
    assert.equal(f.b.readDiagnostics().days[0].speak.busy,1)
    await f.step(1000)
    assert.equal(f.calls.length,0)
    assert.equal(f.pending(),1)
    await f.b.endTurn('a')
    if (cancel) await f.send('a','不用提醒我了')
    await f.step(6000)
    await f.nerve.drainSpeak()
    assert.equal(f.calls.length,cancel?0:1)
    assert.deepEqual(f.delivered,cancel?[]:['a'])
    assert.equal(f.pending(),0)
  })
}

for(const id of ['a','onebot-private-731']){
  test('不可达的首个原窗不抢走在线窗口的生成额度 '+id,async t=>{
    const f=await setup(t,id==='a'?['b']:[id,'b'])
    await f.send(id,'请提醒我浇花')
    await f.send('b','请提醒我取书')
    await f.step()
    assert.equal(f.calls.length,1)
    assert.match(f.calls[0],/取书/)
    assert.doesNotMatch(f.calls[0],/浇花/)
    await f.nerve.drainSpeak()
    assert.deepEqual(f.delivered,['b'])
    assert.equal(f.pending(),1)
    assert.equal(f.b.llm.usage().used,1)
  })
}

test('生成后离线的草稿过期仍保留约定，其他窗口能在下一次生成时取得机会',async t=>{
  const online=['a','b'], f=await setup(t,online)
  await f.send('a','请提醒我浇花')
  await f.send('b','请提醒我取书')
  await f.step()
  assert.match(f.calls[0],/浇花/)
  online.shift()
  await f.nerve.drainSpeak()
  assert.equal(f.pending(),2)
  await f.step(31*minute)
  assert.equal(f.calls.length,2)
  assert.match(f.calls[1],/取书/)
  await f.nerve.drainSpeak()
  assert.deepEqual(f.delivered,['b'])
  assert.equal(f.pending(),1)
  assert.equal(f.b.speakStatus(null,'a').state,'cancelled')
})

test('没有可达窗口不消耗额度，恢复后仍向原窗交接一次',async t=>{
  const online=[], f=await setup(t,online)
  await f.send('a','请提醒我浇花')
  for(let i=0;i<3;i++) await f.step(31*minute)
  assert.equal(f.calls.length,0)
  assert.equal(f.b.llm.usage().used,0)
  assert.equal(f.pending(),1)
  online.push('a')
  await f.step(31*minute)
  await f.nerve.drainSpeak()
  assert.deepEqual(f.delivered,['a'])
  assert.equal(f.b.llm.usage().used,1)
})

test('撤销事务失败后仍能按既有约定生成',async t=>{
  const f=await setup(t,['a'])
  await f.send('a','请提醒我浇花')
  f.b.store.exec("CREATE TEMP TRIGGER fail_commit BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT,'fixture'); END")
  await assert.rejects(f.send('a','取消提醒'),/fixture/)
  f.b.store.exec('DROP TRIGGER fail_commit')
  assert.equal(f.pending(),1)
  assert.equal(f.b.loop.urge(),1)
  await f.step()
  assert.equal(f.calls.length,1)
})
