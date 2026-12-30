// 仅使用隔离数据目录、合成回包和手动推进的时钟，服务桩只计发起次数。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as turn} from 'node:timers/promises'
import {createBrain} from '../src/core/brain.js'

function fixture(t,respond) {
  const dataRoot=mkdtempSync(join(tmpdir(),'background-meter-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    timezone:'UTC',chatChannel:'host',chatHostProvider:'fixture',chatModel:'small',
    modelEnabled:true,modelJudgeEnabled:true,chatAutoConnect:true,embedMode:'off',speakEnabled:false,
    backupEnabled:false,retentionEnabled:false,museEnabled:false,sleepEnabled:false,
  }))
  let wall=Date.UTC(2026,2,12,12),steady=0,calls=0
  t.mock.method(performance,'now',()=>steady)
  const hostLlm={async *stream({signal}){
    const reply=await respond(++calls,signal)
    if (reply.text) yield {type:'text-delta',text:reply.text,index:0}
    if (reply.usage) yield {type:'usage',usage:reply.usage}
    yield {type:'finish',reason:reply.reason}
  }}
  const open=()=>createBrain({dataRoot,now:()=>wall,hostLlm})
  let b=open()
  const close=()=>{b.studio.close();b.store.close()}
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true})})
  return {get brain(){return b},get calls(){return calls},
    step(ms,elapsed){wall+=ms;steady+=elapsed},
    restart(){close();b=open()}}
}

const retryable={reason:{kind:'error',failure:{code:'TIMEOUT'}}}
const connected={text:'好',reason:{kind:'stop'}}

test('失败后回拨墙钟，新的真人输入不重复触发探针，原 30 秒后恢复',async t=>{
  const f=fixture(t,()=>retryable)
  const send=i=>f.brain.receive({eventId:String(i),windowId:'web:fixture',payload:'合成问候'+i,meaning:new Map()})
  await send(0)
  for(let i=1;i<5;i++){
    f.step(-1000,1000)
    await send(i)
  }
  assert.equal(f.calls,1)
  f.step(-3600e3,25999)
  await send(5)
  assert.equal(f.calls,1)
  f.step(0,1)
  await send(6)
  assert.equal(f.calls,2)
  assert.equal(f.brain.llm.usage().used,0)
})

test('中止后回拨仍退避，不阻止主人明确手动重连',async t=>{
  const f=fixture(t,async(n,signal)=>{
    if(n===1)await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    return connected
  })
  const ctrl=new AbortController()
  const attempt=f.brain.model.ensureConnected({signal:ctrl.signal})
  ctrl.abort()
  assert.equal(await attempt,false)
  f.step(-1000,1000)
  assert.equal(await f.brain.model.ensureConnected(),false)
  assert.equal(f.calls,1)
  assert.equal(await f.brain.model.connect(),true)
  assert.equal(f.calls,2)
  assert.equal(f.brain.llm.usage().used,0)
})

test('系统时间大幅前跳不能提前结束同一进程的失败退避',async t=>{
  const f=fixture(t,()=>retryable)
  const {model}=f.brain
  assert.equal(await model.ensureConnected(),false)
  f.step(3600e3,1000)
  assert.equal(await model.ensureConnected(),false)
  assert.equal(f.calls,1)
  f.step(5000,28999)
  assert.equal(await model.ensureConnected(),false)
  assert.equal(f.calls,1)
  f.step(1000,1)
  assert.equal(await model.ensureConnected(),false)
  assert.equal(f.calls,2)
})

test('重启已确定剩余退避时间，之后的墙钟前跳不能令心跳提前补发',async t=>{
  const f=fixture(t,()=>connected)
  assert.ok(await f.brain.model.ensureConnected({startup:true}))
  f.step(12000,12000)
  f.restart()
  const {model}=f.brain
  assert.equal(await model.ensureConnected({startup:true}),false)
  f.step(3600e3,17999)
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,1)
  f.step(0,1)
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,2)
  assert.equal(f.brain.llm.usage().used,0)
})

for (const shift of [-3600e3,0,20e3]) test('重启时按剩余窗口等待，回拨时心跳仅补一次 '+shift,async t=>{
  const f=fixture(t,()=>connected)
  assert.ok(await f.brain.model.ensureConnected({startup:true}))
  f.step(shift,0)
  f.restart()
  const model=f.brain.model
  assert.equal(await model.ensureConnected({startup:true}),false)
  const wait=30e3-Math.max(0,shift)
  f.step(-2*3600e3,wait-1)
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,1)
  f.step(-1000,1)
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,2)
  assert.ok(model.connected())
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,2)
  assert.equal(f.brain.llm.usage().used,0)
})

test('回拨后重启再校回上次发送时刻，不把校准当成已等待一小时',async t=>{
  const f=fixture(t,()=>connected)
  assert.ok(await f.brain.model.ensureConnected({startup:true}))
  f.step(-3600e3,0)
  f.restart()
  const model=f.brain.model
  assert.equal(await model.ensureConnected({startup:true}),false)
  f.step(3600e3,1000)
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,1)
  f.step(29000,29000)
  model.resumeAutoConnect()
  await turn()
  assert.equal(f.calls,2)
})

const page=JSON.stringify({title:'窗边',text:'我想在雨停后的窗边画一朵淡紫色的小花。'})
const usage={inputTokens:3,outputTokens:2,cacheReadTokens:5,cacheWriteTokens:2,totalTokens:12}
for(const bad of [3,-1,1.5,'1',null])test('宿主异常推理计数不能借截断触发第二次调用 '+JSON.stringify(bad),async t=>{
  const f=fixture(t,n=>n===1?connected:{text:page,usage:{...usage,reasoningTokens:bad},reason:{kind:'length'}})
  const b=f.brain
  assert.ok(await b.model.connect())
  assert.equal((await b.writeEssay('synthetic-note-0001')).ok,false)
  assert.equal(f.calls,2) // 手动探针和唯一一次业务调用
  assert.equal(b.llm.usage().used,1)
  assert.equal(b.llm.usage().buckets.muse.used,1)
  const [row]=b.llm.auxUsage().routes
  assert.deepEqual([row.calls,row.truncated,row.reported,row.unreported],[1,0,0,1])
  assert.equal(b.notebook.count(),0)
})

test('缺少输出总量时只按已知输入和推理下限排除矛盾，不补出缓存命中',async t=>{
  const f=fixture(t,n=>n===1?connected:{text:page,reason:{kind:n===2?'length':'stop'},
    usage:{inputTokens:3,cacheReadTokens:2,cacheWriteTokens:1,reasoningTokens:5,totalTokens:n===2?10:12}})
  const b=f.brain
  assert.ok(await b.model.connect())
  const call=()=>b.llm.call('合成材料',{purpose:'muse',includeMeta:true})
  const bad=await call()
  assert.equal(bad.errorCode,'bad_response')
  assert.notEqual(bad.truncated,true)
  assert.ok((await call()).ok)
  const [row]=b.llm.auxUsage().routes
  assert.deepEqual([row.calls,row.truncated,row.reported,row.unreported],[2,0,0,2])
})

test('宿主明确报告零命中和缺报分别记账，合法截断可重试，推理不重复计入',async t=>{
  const f=fixture(t,n=>n===1?connected:{text:page,reason:{kind:n===2?'length':'stop'},
    usage:{inputTokens:3,outputTokens:2,reasoningTokens:2,totalTokens:5,...(n===3?{cacheReadTokens:0}:{})}})
  const b=f.brain
  assert.ok(await b.model.connect())
  assert.ok((await b.writeEssay('synthetic-note-0001')).ok)
  assert.equal(f.calls,3)
  const [row]=b.llm.auxUsage().routes
  assert.deepEqual([row.calls,row.truncated,row.reported,row.unreported,row.input,row.cached],[2,1,1,1,3,0])
  assert.equal(b.llm.usage().used,2)
  assert.equal(b.notebook.count(),1)
  f.restart()
  assert.ok((await f.brain.writeEssay('synthetic-note-0001')).ok)
  assert.equal(f.calls,3)
  assert.equal(f.brain.llm.usage().used,2)
})
