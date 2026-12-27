import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../engine/src/core/brain.js'
import * as route from '../engine/src/core/nerve-route.js'
import {createNerve} from '../panel/src/nerve.js'
import {EngineHost} from '../panel/src/engine.js'
import {apply} from '../panel/src/index.js'
import {invokeJson, TEST_OWNER} from '../panel/test/mock-http.mjs'

const blank = {reported:0,unreported:0,input:0,cached:0}
const settings = {embedMode:'off',sleepEnabled:false,backupEnabled:false,speakEnabled:false,museEnabled:false,modelEnabled:false}
function root(t, config=settings) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-counts-'))
  writeFileSync(join(dataRoot,'config.json'), JSON.stringify(config))
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}))
  return dataRoot
}

test('真人私聊按完成的模型步骤统计，含纯工具步。去重、跨轮、群聊、中断、缺失与显式零各自处理', async t=>{
  const dataRoot=root(t)
  const brain=createBrain({dataRoot})
  const nerve=createNerve({ctx:{},brain,route})
  t.after(()=>{nerve.stop();brain.studio.close();brain.store.close()})
  const say=(session,type,data,seq)=>nerve.handleEvent(session,{type,data,seq})
  const user=async session=>{
    await say(session,'turn/start',{turn:1},1)
    await say(session,'user/message',{role:'user',id:'test-msg',source:{kind:'user'},content:'合成问候'},2)
  }
  const reply=(session,seq,usage,extra={})=>say(session,'assistant/message',{
    turn:1,step:seq-2,usage,message:{role:'assistant',id:'test-step-'+seq,source:{kind:'model'},
      content:[seq===3?{type:'tool-call'}:{type:'text',text:'好'}]},...extra,
  },seq)
  const hit={inputTokens:10,cacheReadTokens:90,cacheWriteTokens:0,outputTokens:8}
  const zero={inputTokens:200,cacheReadTokens:0,cacheWriteTokens:2,outputTokens:2}
  const id='private-a', group='onebot-group-111'
  await reply(id,3,hit)
  await user(group)
  await reply(group,3,hit)
  await user(id)
  await reply(id,3,hit)
  await reply(id,3,hit)
  await reply(id,4,hit,{interrupted:true})
  await reply(id,5,hit,{turn:2})
  await reply(id,6,hit,{message:{role:'assistant',id:'fake',source:{kind:'plugin:x'},content:[]}})
  await reply(id,7,undefined)
  await reply(id,8,{...hit,totalTokens:4})
  await reply(id,9,zero)
  await reply(id,3,hit)
  await say(id,'turn/end',{turn:1,reason:{kind:'completed'}},10)
  await reply(id,11,hit)
  const first=brain.view().cacheUsage
  assert.deepEqual(first,{dialogue:{reported:2,unreported:2,input:302,cached:90},background:blank})
  first.dialogue.input=10000
  assert.equal(brain.status().cacheUsage.dialogue.input,302)
  assert.equal(brain.llm.usage().used,0)
})

test('后台统计不记探针，不存正文或路由，不跨重启，预算独立保留',async t=>{
  const dataRoot=root(t,{...settings, modelEnabled:true,chatModel:'test-model',chatApiEndpoint:'https://fixture.invalid/v1'})
  let n=0
  const brain=createBrain({dataRoot,chatFetch:async()=>Response.json({
    choices:[{message:{content:'模拟结果'},finish_reason:'stop'}],
    usage:++n===3 ? {prompt_tokens:5} : {prompt_tokens:50,prompt_cache_hit_tokens:30,prompt_cache_miss_tokens:20,completion_tokens:7},
  })})
  try {
    brain.saveSecret('main','test-only-placeholder')
    assert.equal(await brain.model.connect(),true)
    assert.deepEqual(brain.view().cacheUsage.background,blank)
    for (const prompt of ['测试甲','测试乙']) await brain.llm.call(prompt,{purpose:'judge',includeMeta:true})
    assert.deepEqual(brain.status().cacheUsage,{dialogue:blank,background:{reported:1,unreported:1,input:50,cached:30}})
    assert.equal(n,3)
  } finally {brain.studio.close();brain.store.close()}
  const after=createBrain({dataRoot})
  t.after(()=>{after.studio.close();after.store.close()})
  assert.equal(after.llm.usage().used,2)
  assert.deepEqual(after.view().cacheUsage,{dialogue:blank,background:blank})
})

test('状态只给同源所有者显示白名单数值，旧宿主或非法数据不生成计量',async t=>{
  const host=new EngineHost()
  const value={dialogue:{...blank,secret:'forbidden'},background:{...blank},other:'forbidden'}
  host.brain={view:()=>({cacheUsage:value})}
  assert.deepEqual(host.status().cacheUsage,{dialogue:blank,background:blank})
  value.dialogue.cached=3
  assert.ok(!host.status().cacheUsage)
  host.brain={view:()=>({})}
  assert.ok(!host.status().cacheUsage)
  const routes=new Map(),effects=[]
  await apply({
    webServer:{register(r){routes.set(r.path,r);return ()=>routes.delete(r.path)}},
    effect(fn){const off=fn();if(off)effects.push(off)},on(){return ()=>{}},agents:{list:()=>[]},
  },{dataRoot:root(t)})
  t.after(async()=>{for(const off of effects.reverse())await off()})
  const path='/api/lianxi/status'
  const view=async peer=>(await invokeJson(routes.get(path),new Request('http://127.0.0.1'+path),peer)).body.status
  assert.deepEqual((await view(TEST_OWNER)).cacheUsage,{dialogue:blank,background:blank})
  for (const peer of [null,{}, {principal:{kind:'member'}}]) assert.equal(Object.hasOwn(await view(peer),'cacheUsage'),false)
})
