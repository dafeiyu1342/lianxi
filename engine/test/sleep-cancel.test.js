// 只通过配置入口和合成回执验证，不读用户文件、不请求外部服务。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setImmediate as next} from 'node:timers/promises'
import {boot} from '../src/index.js'
import * as configModule from '../src/core/config.js'
import {EngineHost} from '../../panel/src/engine.js'

async function fixture(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'tidy-interrupt-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    timezone:'UTC',deepTidyHour:12,modelEnabled:true,modelJudgeEnabled:false,chatModel:'stub',
    chatApiEndpoint:'https://fixture.invalid/v1',chatAutoConnect:false,embedMode:'off',sleepEnabled:true,
    speakEnabled:false,museEnabled:false,localDrawingEnabled:false,backupEnabled:false,retentionEnabled:false,
  }))
  let at=Date.UTC(2026,3,16,12,5),probe=true
  const calls=[],started=Promise.withResolvers(),resume=Promise.withResolvers()
  const service=boot({dataRoot,now:()=>at,async chatFetch(url,{signal}){
    assert.equal(new URL(url).hostname,'fixture.invalid')
    if (!probe) {
      calls.push(signal)
      started.resolve()
      if (calls.length===1)await resume.promise
    }
    const content=probe?'ok':'迟到的归纳'
    probe=false
    return Response.json({choices:[{message:{content},finish_reason:'stop'}]})
  }})
  t.after(()=>{resume.resolve();service.stop();rmSync(dataRoot,{recursive:true,force:true})})
  const brain=service.brain
  const host=new EngineHost({dataRoot})
  Object.assign(host,{brain,configModule})
  brain.saveSecret('main','synthetic-fixture')
  assert.equal(await brain.model.connect(),true)
  for(const session of ['first','second'])for(const [n,text] of ['小桥边的紫罗兰正在盛开','小桥边的石板上沾满了雨水'].entries()){
    const id=session+n, tags=['record:speech','origin:user']
    brain.memory.add({id,session,content:'['+session+'] '+text,tags})
    brain.memory.add({id:id+'-jot',session,content:text,tags:[...tags,'jot','source-id:'+id]})
  }
  return {brain,calls,resume:resume.resolve,started:started.promise,
    engine:value=>host.saveConfig({engineEnabled:value},{actor:'owner'}),
    automatic:value=>host.saveConfig({sleepEnabled:value},{actor:'owner'}),
    async tick(){at+=1000;await brain.tickAll()},
  }
}

for(const kind of ['alarm','manual']){
  test(kind+' 自动整理关闭后立即重开，只中断定时整理，不撤销手动晚安',async t=>{
    const {brain:b,calls,automatic,started,resume}=await fixture(t)
    const job=kind==='alarm'?b.maybeDeepTidy():b.goToSleep()
    await Promise.race([started,job.then(()=>assert.fail('未等待首批'))])
    automatic(false)
    automatic(true)
    const cancelled=calls[0].aborted
    resume()
    const result=await job
    assert.equal(cancelled,kind==='alarm')
    if(kind==='alarm'){
      assert.ok(result.interrupted)
      assert.equal(b.view().lastDeepTidy,null)
      assert.equal(calls.length,1)
      assert.equal(b.memory.count({layer:'knowledge'}),0)
    }else{
      assert.equal(result,true)
      assert.ok(b.clock.snapshot().asleep)
    }
    assert.ok(b.audit.verify().ok)
  })

  for(const action of ['disable','reopen','message','wake','tick']){
    test(kind+' 等待首批期间 '+action+' 正确处理取消、唤醒与后续调用',async t=>{
      const {brain:b,calls,tick,engine,started,resume}=await fixture(t)
      assert.ok(b.clock.restedEnough())
      const work=kind==='manual'?b.goToSleep():b.maybeDeepTidy()
      assert.ok(work)
      await Promise.race([started,work.then(()=>assert.fail('未等待首批'))])
      if(action==='disable'||action==='reopen'){
        engine(false)
        if(action==='reopen')engine(true)
      }
      if(action==='wake')assert.ok(b.wakeUp())
      if(action==='message'){
        const r=await b.receive({windowId:'fresh',eventId:'incoming',payload:'我来了。',judged:{feelings:{}},meaning:new Map()})
        assert.ok(r.ok && r.memoryId)
        b.endTurn('fresh')
      }
      if(action==='tick')await tick()
      const interrupted=calls[0].aborted
      resume()
      const result=await work
      await next()
      if(action==='tick'){
        assert.ok(kind==='manual'?result===true:!!result.offline)
        assert.equal(b.clock.snapshot().asleep,kind==='manual')
        assert.ok(calls.length>=2)
      }else{
        assert.equal(calls.length,1)
        assert.equal(b.llm.usage().gates.sleep.used,1)
        assert.equal(b.sleep.state().sleptAt,0)
        assert.equal(b.view().lastDeepTidy,null)
        assert.ok(kind==='manual'?result===false:result.interrupted===true)
        assert.equal(b.clock.snapshot().asleep,false)
        assert.equal(b.store.prepare("SELECT count(*) n FROM nodes WHERE layer IN ('knowledge','self')").get().n,0)
        assert.equal(interrupted,true)
      }
      assert.ok(b.audit.verify().ok)
    })
  }
}
