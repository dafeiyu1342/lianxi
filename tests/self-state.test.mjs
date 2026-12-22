// 只读感受工具与记忆召回分开验证。不用外部模型、网络或任何真实会话。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBrain } from '../engine/src/core/brain.js'
import { currentFeeling } from '../engine/src/core/self-state.js'
import { loadConfig, saveConfig } from '../engine/src/core/config.js'
import { registerSelfState } from '../panel/src/self-state.js'
import { createNerve } from '../panel/src/nerve.js'

function folder(t,config={}) {
  const dataRoot = mkdtempSync(join(tmpdir(),'lianxi-sense-'))
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    modelEnabled:false,embedMode:'off',backupEnabled:false,speakEnabled:false, ...config,
  }))
  return dataRoot
}

test('状态通道只读固定词表，允许悲喜交集，从不返回原始数值和原因',()=>{
  const body = {asleep:false,sleepiness:.92}
  const frame = {mood:.4,dims:{喜:.41,悲:.27,惊:.1,不应出现:100},rumination:'合成私聊编号'}
  assert.equal(currentFeeling(frame,body,.19),'mood=bright, feeling=joyful+sad, energy=low, sleepy')
  assert.equal(currentFeeling(null,{asleep:true},.92),'energy=high, asleep')
  assert.equal(currentFeeling({mood:-.3,dims:{}},{},.6),'mood=low, feeling=calm, energy=normal, awake')
})

test('升级继承旧版关闭意愿，后续独立切换状态和记忆，保存其他配置不会重开',t=>{
  const root = folder(t,{stateInjectEnabled:false})
  assert.equal(loadConfig(root).selfSenseEnabled,false)
  saveConfig({museEnabled:false},root)
  assert.equal(loadConfig(root).selfSenseEnabled,false)
  saveConfig({selfSenseEnabled:true},root)
  assert.equal(loadConfig(root).stateInjectEnabled,false)
  assert.equal(loadConfig(root).selfSenseEnabled,true)
  saveConfig({stateInjectEnabled:true,selfSenseEnabled:false},root)
  assert.equal(loadConfig(root).selfSenseEnabled,false)
  assert.equal(loadConfig(root).stateInjectEnabled,true)
})

test('只有当前已准入的私聊能调用，无参、只读、可停用。工具不能改名查别的会话',async t=>{
  const dataRoot = folder(t)
  const brain = createBrain({dataRoot,now:()=>1777000000000,chatFetch:()=>assert.fail('不能调用外部模型')})
  t.after(()=>brain.store.close())
  let tool
  const ctx = {tools:{ register(definition) {tool=definition;return ()=>{tool=null}}}}
  const dispose = registerSelfState(ctx,brain)
  assert.equal(tool.name,'lianxi_state')
  assert.deepEqual(tool.parameters,{type:'object',properties:{},additionalProperties:false})
  assert.equal(registerSelfState({},brain),null)
  const execute = (windowId='a',args={},signal) => tool.execute(args,{agent:{session:{id:windowId}},signal})
  assert.equal(await execute(),'Unavailable')
  const nerve = createNerve({ctx,brain,route:{routeIncoming:s=>s==='user'?'receive':'drop'}})
  const hear = (windowId,text) => nerve.handleEvent(windowId,{type:'user/message',
    data:{role:'user',source:{kind:'user'},content:[{type:'text',text}]}})
  await hear('a','我叫晴雨，私聊里的编号是 90812。')
  await hear('group:b','你现在的心情如何？')
  assert.equal(await execute('group:b'),'Unavailable')
  assert.equal(await execute('other'),'Unavailable')
  assert.equal(await tool.execute({},{}),'Unavailable')
  assert.equal(await execute('a',{windowId:'other'}),'Unavailable')
  assert.equal(await execute('a',{query:'晴雨'}),'Unavailable')
  assert.equal(await execute('a',{},AbortSignal.abort()),'Unavailable')
  brain.config.stateInjectEnabled=false
  const before = brain.store.prepare('SELECT total_changes() n').get().n
  const emotions = brain.emotion.state()
  const state = await execute()
  assert.match(state,/^mood=[a-z]+, feeling=[a-z+]+, energy=[a-z]+, awake$/)
  assert.doesNotMatch(state,/晴雨|90812|\d|group|trust|rumination/)
  assert.equal(await execute(),state)
  assert.equal(brain.store.prepare('SELECT total_changes() n').get().n,before)
  assert.deepEqual(brain.emotion.state(),emotions)
  brain.config.selfSenseEnabled=false
  brain.config.stateInjectEnabled=true
  assert.equal(await execute(),'Unavailable')
  await brain.cognition.prime('我叫什么名字？',{windowId:'a'})
  assert.match(brain.cognition.renderBrief({windowId:'a',message:'我叫什么名字？'}),/晴雨/)
  brain.config.selfSenseEnabled=true
  brain.config.feelEnabled=false
  assert.match(await execute(),/^energy=/)
  await nerve.handleEvent('a',{type:'turn/end'})
  assert.equal(await execute(),'Unavailable')
  nerve.stop()
  dispose()
  assert.equal(tool,null)
})
