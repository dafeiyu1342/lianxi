import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createCognition} from '../engine/src/cognition.js'
import {createBrain} from '../engine/src/core/brain.js'
import {expressionHints} from '../engine/src/brief.js'
import {sessionKey} from '../engine/src/core/experience.js'
import {createSection} from '../panel/src/cognition.js'
import {EngineHost} from '../panel/src/engine.js'

function fixture(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-short-reply-'))
  let at=Date.UTC(2026,11,27,4)
  const now=()=>at
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    modelEnabled:false,embedMode:'off',backupEnabled:false,liveMoodEnabled:true,timezone:'UTC',
    workModeEnabled:false,sleepEnabled:false,speakEnabled:false,museEnabled:false,
  }))
  const b=createBrain({dataRoot,now})
  const sec=createSection({cognition:b.cognition,config:b.config})
  const host=new EngineHost({dataRoot})
  host.brain=b
  const counts={}
  for (const [name,target,key] of [['full',b,'promptState'],['mood',b,'moodState'],['clock',b.clock,'snapshot'],
    ['exp',b.experience,'view'],['prompt',b.voice,'prompt'],['lessons',b.consequence,'snapshot']]) {
    const read=target[key]
    counts[name]=0
    target[key]=(...args)=>{counts[name]++;return read(...args)}
  }
  function reset(){for(const name of Object.keys(counts))counts[name]=0}
  t.after(()=>{b.studio.close();b.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  return {b,sec,counts,reset,now,host,advance:ms=>{at+=ms}}
}

test('短回复和工具续步每次只取一份当前心境，没有余韵不重建整份状态',async t=>{
  const {b,sec,counts,reset}=fixture(t)
  const step=new AbortController(),life=new AbortController(),windowId='web:first'
  const a=await b.receive({windowId,eventId:'one',payload:'真谢谢你',turnSignal:life.signal,judged:{feelings:{感激:.8}}})
  assert.equal(b.experience.view(windowId).lingering,undefined)
  await sec.prime(windowId,'真谢谢你',a.memoryId,step.signal,life.signal)
  reset()
  const rendered=Array.from({length:6},()=>sec.render(windowId,step.signal))
  assert.equal(new Set(rendered).size,1)
  assert.match(rendered[0],/Mood/)
  assert.deepEqual(counts,{full:0,mood:6,clock:6,exp:6,prompt:0,lessons:0})
  b.config.liveMoodEnabled=false
  reset()
  assert.doesNotMatch(sec.render(windowId,step.signal),/Mood/)
  assert.deepEqual(counts,{full:0,mood:0,clock:0,exp:0,prompt:0,lessons:0})
  b.config.liveMoodEnabled=true
  assert.equal(sec.render(windowId,step.signal),rendered[0])
  life.abort()
  assert.equal(sec.render(windowId,step.signal),'')
})

test('授权撤回和本轮状态结束不沿用旧情绪，稀疏旧接口仍按缺少的字段回读',async t=>{
  const {b,sec,counts,reset,advance,now}=fixture(t)
  const step=new AbortController(),life=new AbortController()
  const a=await b.receive({windowId:'a',eventId:'warm',payload:'真是太开心了！',turnSignal:life.signal})
  await sec.prime('a','真是太开心了！',a.memoryId,step.signal,life.signal)
  assert.match(sec.render('a',step.signal),/Mood/)
  b.endTurn('a')
  const remaining=b.cognition.renderMood({windowId:'a'})
  assert.equal(sec.render('a',step.signal),remaining?'Mood\n'+remaining:'')
  reset()
  assert.ok(b.cognition.moodKey('other'))
  assert.equal(counts.full,0)
  const other={config:b.config,experience:{view:()=>({revision:2,at:now(),nuances:[]})},clock:b.clock,
    promptState:()=>({experience:{lingering:{kind:'hurt',at:now(),level:.8,soothed:false}}})}
  const legacy=createCognition({brain:other,now})
  assert.deepEqual(JSON.parse(legacy.moodKey('a'))[3],['hurt',false])
  other.experience.view=()=>({revision:2,at:now(),nuances:[],lingering:null})
  other.promptState=()=>assert.fail('明确的空余韵不该触发回退')
  assert.equal(JSON.parse(legacy.moodKey('a'))[3],null)
  advance(5*3600e3)
  assert.doesNotMatch(sec.render('a',step.signal),/Mood/)
})

test('短语气提示不读取全局习惯，面板仍显示原统计，私聊反馈只能由原窗结算',async t=>{
  const {b,host,counts,reset,now}=fixture(t)
  for (const [i,text] of ['请说短一点','我今天想去看花','谢谢你'].entries()) {
    await b.receive({windowId:'a',eventId:'e'+i,payload:text})
  }
  b.noteReply('可以先看看花店还开着吗？',{windowId:'a',eventId:'r'})
  const pending=b.consequence.pendingAt(sessionKey('a'))
  assert.ok(pending!==null)
  await b.receive({windowId:'b',eventId:'other',payload:'我很生气'})
  assert.equal(b.consequence.pendingAt(sessionKey('a')),pending)
  const expected=expressionHints(b.promptState('a'),now())
  const details=b.status()
  reset()
  assert.equal(b.cognition.styleBrief('a'),expected)
  assert.equal(counts.full,0)
  const stats=host.status()
  assert.deepEqual(stats.voice.avg,details.voice.avg)
  assert.equal(stats.voice.turns,details.voice.turns)
  assert.equal(stats.voice.style,details.voice.style)
  assert.equal(counts.prompt,0)
  assert.equal(counts.lessons,0)
  assert.equal(b.promptState('b').voice.turns,1)
  await b.receive({windowId:'a',eventId:'done',payload:'谢谢，这样就好！'})
  assert.equal(b.consequence.pendingAt(sessionKey('a')),null)
})
