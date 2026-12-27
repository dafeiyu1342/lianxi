// 仅用内存传输测试同一轮后台调用的故障边界。
import test from 'node:test'
import assert from 'node:assert/strict'
import { guardSleepCalls, isTransientFailure } from '../engine/src/loop/sleep-llm.js'
import { createModel } from '../engine/src/core/model.js'
import { createLLM } from '../engine/src/core/llm.js'

test('一个传输被限流、取消、拒绝或预算已满，同轮下一个传输不会发出', async () => {
  for (const cause of [
    { code:'budget' }, { code:'network' }, { errorCode:'aborted' }, { name:'AbortError' },
    { status:401 }, { status:402 }, { status:'403' }, { statusCode:429 }, { status:503 },
  ]) {
    let calls=0
    const guard=guardSleepCalls(()=>true)
    const first=guard(async()=>{calls++;throw Object.assign(new Error(),cause)})
    const second=guard(async()=>{calls++})
    await assert.rejects(first(),isTransientFailure)
    await assert.rejects(second(),isTransientFailure)
    assert.equal(calls,1,JSON.stringify(cause))
  }
})

test('格式错误与真实截断允许下一次独立请求，混合限流标记优先停止', async () => {
  for (const cause of [{ code:'TRUNCATED' }, { status:400, code:'network' }, { status:404 }]) {
    const guard=guardSleepCalls(()=>true)
    await assert.rejects(guard(async()=>{throw Object.assign(new Error(),cause)})())
    assert.equal(await guard(async()=>42)(),42)
  }
  const guard=guardSleepCalls(()=>true)
  const request=guard(async()=>({ok:false, errorCode:'rate_limit',truncated:true}))
  await assert.rejects(request(),e=>e.code==='rate_limit')
  await assert.rejects(guard(async()=>assert.fail('不得重发'))(),isTransientFailure)
})

test('切换模型会使旧批次失效，忽略迟到的输出，新连接仍可使用',async()=>{
  const llm=createLLM()
  const model=createModel({llm,getConfig:()=>({modelEnabled:true,chatModel:'mock',
    chatApiEndpoint:'https://fixture.invalid/v1'}),getApiKey:()=>'fixture-only',
    fetchFn:async()=>Response.json({choices:[{message:{content:'正常'},finish_reason:'stop'}]})})
  assert.ok(await model.connect())
  const initial=model.signal
  const guard=guardSleepCalls(()=>!initial.aborted)
  await assert.rejects(guard(async()=>{
    assert.ok(await model.connect())
    return '迟到的结果'
  })(),isTransientFailure)
  assert.ok(initial.aborted)
  assert.notEqual(initial,model.signal)
  await assert.rejects(guard(async()=>assert.fail('不应改投新模型'))(),isTransientFailure)
  assert.equal(llm.usage().used,0)
  assert.equal((await llm.call('新请求')).text,'正常')
  model.disconnect()
})
