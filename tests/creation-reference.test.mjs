import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBrain} from '../engine/src/core/brain.js'
import {createSection} from '../panel/src/cognition.js'
import {EngineHost} from '../panel/src/engine.js'
import * as configModule from '../engine/src/core/config.js'
import {preparing,requestBrief} from '../integrations/dsh/lianxi-request.mjs'

const a='web:local-a',b='web:local-b',ask='你今天写了几篇随笔？'
async function fixture(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'own-works-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    engineEnabled:true,auditEnabled:true,creativeNotesEnabled:true,localDrawingEnabled:true,stateInjectEnabled:true,
    privateSessionGroups:[[a,b]],timezone:'UTC',modelEnabled:false,embedMode:'off',speakEnabled:false,sleepEnabled:false,
    museEnabled:false,backupEnabled:false,retentionEnabled:false,
  }))
  const brain=createBrain({dataRoot,chatFetch:()=>assert.fail('offline')})
  const host=new EngineHost({dataRoot})
  Object.assign(host,{brain,configModule})
  let render
  const section=createSection({cognition:brain.cognition,config:brain.config,creationQuery:brain.creationQuery,
    creationHint:brain.creationHint,continuityHint:()=>assert.fail('不能夹带近况')})
  const dispose=section.register({systemPrompt:{section(){},context(slot){render=slot.text},refreshContext(){}}})
  t.after(async()=>{await dispose();brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  const send=(windowId,payload,fields={})=>brain.receive({windowId,payload,eventId:randomUUID(),
    judged:{feelings:{}},meaning:new Map(),...fields})
  async function write(id=a) {
    const turn=new AbortController()
    await send(id,'画室里的风铃响了',{turnSignal:turn.signal})
    assert.equal(brain.jotIdea(id,{kind:'note',title:'标题私用',text:'私人原文严禁混入聊天摘要'}),'saved')
    brain.endTurn(id)
  }
  async function offer(id=a,question=ask,extra={}) {
    const turn=new AbortController(),controller=new AbortController()
    const signal=controller.signal,context={session:{id},signal}
    assert.equal(render({...context,lianxiRequest:preparing}),'')
    await send(id,question,{turnSignal:turn.signal,signal,...extra})
    await section.prime(id,question,undefined,signal,turn.signal)
    const request=requestBrief(id,{signal})
    assert.equal(render({...context,lianxiRequest:request.slot}),'')
    return {turn,signal,context,controller,read:()=>request.project([])}
  }
  await write()
  return {brain,write,offer,send,render,section,save:patch=>host.saveConfig(patch,{actor:'owner'})}
}

test('同一私聊的独立问题只返回类别和计数，不进历史、普通宿主与绑定窗口',async t=>{
  const {brain,offer,render}=await fixture(t)
  const q=await offer()
  assert.equal(render(q.context),'')
  const projected=JSON.stringify(q.read())
  assert.match(projected,/今天在本私聊完成了1篇随笔。/)
  assert.doesNotMatch(projected,/私人原文|标题私用|local-a|Memory|Mood|画室|n1/)
  assert.equal(brain.creationHint(a,ask,new AbortController().signal),'')
  assert.equal(brain.creationHint(a,'你最近画了什么？',q.signal),'')
  brain.noteReply('今天在本私聊完成了1篇随笔。',{windowId:a,eventId:randomUUID()})
  brain.endTurn(a)
  assert.equal(brain.creationHint(a,ask,q.signal),'')
  assert.deepEqual((await offer(b)).read(),[])
  assert.deepEqual((await offer('onebot-group-123')).read(),[])
  assert.equal(brain.store.prepare("SELECT count(*) AS n FROM nodes WHERE content LIKE '%私人原文%' OR content LIKE '%1篇随笔%'").get().n,0)
  assert.equal(brain.llm.usage().gates.daily.used,0)
})

for(const cause of ['delete','scope','cancel','disabled','closed','queued']) test('作品摘要在真正发出前再次验证 '+cause,async t=>{
  const {brain,offer,save}=await fixture(t)
  const grant=brain.referencePermit(a,ask)
  if (cause==='queued') brain.revokeCreationReferences()
  const q=await offer(a,ask,{referenceAtEnqueue:grant})
  if (cause==='delete') assert.equal(brain.notebook.remove('n1',1),true)
  if (cause==='scope') {save({stateInjectEnabled:false});save({stateInjectEnabled:true})}
  if (cause==='cancel') q.controller.abort()
  if (cause==='disabled') {save({creativeNotesEnabled:false});save({creativeNotesEnabled:true})}
  if (cause==='closed') brain.endTurn(a)
  assert.deepEqual(q.read(),[])
})

test('上文夹带、图片配文、无编号和旧投影接口均不能访问作品',async t=>{
  const {brain,offer,send,section,render}=await fixture(t)
  for(const extra of [{media:{kind:'image'}},{eventId:undefined},{referenceAtEnqueue:null}]) {
    assert.deepEqual((await offer(a,ask,extra)).read(),[])
    brain.endTurn(a)
  }
  const q=await offer()
  let accepted=false
  render({...q.context,lianxiRequest:{phase:'request',version:1,accept(){accepted=true}}})
  assert.equal(accepted,false)
  await send(a,'第二条普通消息',{turnSignal:q.turn.signal,signal:q.signal})
  await section.prime(a,ask,undefined,q.signal,q.turn.signal)
  assert.equal(brain.creationHint(a,ask,q.signal),'')
})

test('真实本地画笔只给创作原窗计数，关闭重开画笔后旧请求不重获引用权',async t=>{
  const {brain,send,offer,save}=await fixture(t)
  const turn=new AbortController()
  await send(a,'画一弯月亮',{turnSignal:turn.signal})
  const plan={title:'私有画名',description:'不可转述的画面',palette:'jade',paper:'square',layers:[{brush:'moon',x:50,y:25,size:12}]}
  assert.equal(await brain.drawOwn(a,plan),'drawn')
  brain.endTurn(a)
  const question='你今天画了什么？'
  const eligible=await offer(a,question)
  const projection=JSON.stringify(eligible.read())
  assert.match(projection,/1幅画/)
  assert.doesNotMatch(projection,/私有画名|不可转述|月亮|PNG|base64/)
  brain.endTurn(a)
  assert.deepEqual((await offer(b,question)).read(),[])
  const old=await offer(a,question)
  save({localDrawingEnabled:false})
  save({localDrawingEnabled:true})
  assert.deepEqual(old.read(),[])
})

test('入队后同数替换不能沿用旧版本，当前轮明确询问才可读新数',async t=>{
  const {brain,write,offer}=await fixture(t)
  const grant=brain.referencePermit(a,ask)
  assert.ok(brain.studio.run({action:'notes.remove',id:'n1',expectedVersion:1}).ok)
  await write()
  assert.deepEqual((await offer(a,ask,{referenceAtEnqueue:grant})).read(),[])
  brain.endTurn(a)
  assert.match(JSON.stringify((await offer()).read()),/1篇随笔/)
})
