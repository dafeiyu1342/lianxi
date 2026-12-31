import test from 'node:test'
import assert from 'node:assert/strict'
import {createPsyche} from '../engine/src/emotion/psyche.js'
import {createEmotion} from '../engine/src/emotion/emotion.js'
import {createSelf} from '../engine/src/self/self.js'
import {safeProfileText} from '../engine/src/memory/profile-fields.js'
import {DEFAULT_SELF,selfPortrait} from '../engine/src/self/portrait.js'

const fixture=()=>({
  psyche:createPsyche(),emotion:createEmotion(),config:{feelEnabled:true},
  self:createSelf({selves:()=>assert.fail('自我档案不能读取记忆原文')}),
})
function fields(input) {
  const rows=selfPortrait(input)
  assert.equal(new Set(rows.map(row=>row.field)).size,rows.length)
  for (const {field,value} of rows) assert.ok(safeProfileText(field) && safeProfileText(value),field)
  return Object.fromEntries(rows.map(({field,value})=>[field,value]))
}

test('初始底稿可安全建档，各实例共享只读值，不编造经历或按当前心情改写',()=>{
  const f=fixture()
  assert.deepEqual(DEFAULT_SELF.map(row=>row.field),['身份','形象','性格','偏好','习惯'])
  assert.ok(Object.isFrozen(DEFAULT_SELF) && DEFAULT_SELF.every(Object.isFrozen))
  const initial=fields(f)
  assert.match(initial.身份,/鲢汐/u)
  assert.match(initial.形象,/淡紫.*长发.*金色.*眼睛.*花冠.*鱼鳍/u)
  assert.equal(initial.创作经历,undefined)
  assert.equal(initial.自我调整,undefined)
  assert.deepEqual(selfPortrait(f).slice(0,5),DEFAULT_SELF)
  f.emotion.stir('怒',.2)
  assert.deepEqual(fields(f),initial)
  f.config.feelEnabled=false
  assert.deepEqual(selfPortrait(f),DEFAULT_SELF)
})

test('只有重复行为、成功经验和确有依据的调整进入自我档案，不输出私聊标签或原文',()=>{
  const f=fixture()
  const train=()=>{
    f.psyche.noteReply('PRIVATE_USER，辛苦了，抱抱。')
    f.psyche.careAbout('PRIVATE_FEELING 我喜欢的东西',.5,.9)
    f.psyche.noteTool('paint')
    f.self.noteAgency('paint',0,{label:'PRIVATE_TITLE'})
    f.self.noteKnowing('PRIVATE_MEMORY',.9,false)
  }
  train();train()
  const partial=fields(f)
  assert.equal(partial.说话倾向,undefined)
  assert.equal(partial.在意,undefined)
  assert.equal(partial.记忆判断,undefined)
  train()
  assert.equal(fields(f).创作经历,undefined)
  f.self.noteAgency('search',1,{label:'PRIVATE_QUERY'})
  f.self.noteAgency('paint',1,{label:'PRIVATE_TITLE'})
  f.self.noteAgency('PRIVATE_SPECIAL',1)
  f.psyche.practiceReframe(.15)
  const changed=fields(f)
  assert.match(changed.说话倾向,/短话/u)
  assert.match(changed.交流方式,/感受/u)
  assert.match(changed.常用做法,/画/u)
  assert.match(changed.在意,/欢喜/u)
  assert.match(changed.创作经历,/完成/u)
  assert.match(changed.查找资料,/网上/u)
  assert.match(changed.自我调整,/角度/u)
  assert.match(changed.记忆判断,/再核对/u)
  assert.doesNotMatch(JSON.stringify(changed),/PRIVATE|喜欢的东西|\d/u)
  const reopened=fixture()
  reopened.psyche.loadState(f.psyche.state())
  reopened.self.loadState(f.self.state())
  assert.deepEqual(fields(reopened),changed)
})

test('多个做法同频时不强判个人偏好，后续稳定变化再更新',()=>{
  const f=fixture()
  const long='窗前的月色'.repeat(82)
  for(let i=0;i<3;i++) {
    f.psyche.noteReply('好。')
    f.psyche.noteReply(long)
  }
  assert.equal(fields(f).说话倾向,undefined)
  f.psyche.noteReply(long)
  assert.match(fields(f).说话倾向,/细节/u)
  for(let i=0;i<2;i++)f.psyche.noteReply('嗯。')
  assert.match(fields(f).说话倾向,/短话/u)
  assert.equal(fields(fixture()).说话倾向,undefined)
})
