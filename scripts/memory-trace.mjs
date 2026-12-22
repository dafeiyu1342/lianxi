// 用临时库演示一件事从待办、久未确认、结案到沉淀。输出只含本脚本的合成输入。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBrain } from '../engine/src/core/brain.js'
import { AFFAIR_LABELS } from '../engine/src/memory/affairs.js'

const day = 86400e3
const root = mkdtempSync(join(tmpdir(),'lianxi-layers-'))
const original = 'river'
const other = 'mountain'
let clock = Date.parse('2026-03-01T08:00:00+08:00')
let seq = 0
const timeline = []
writeFileSync(join(root,'config.json'),JSON.stringify({
  timezone:'Asia/Shanghai', embedMode:'off', backupEnabled:false, modelEnabled:false,
  speakEnabled:false, museEnabled:false, privateSessionGroups:[[original,other]],
}))
const brain = createBrain({dataRoot:root, now:()=>clock, chatFetch:()=>assert.fail('回放不得请求外部模型')})
const memory = brain.memory
const say = payload => brain.receive({payload,windowId:original,eventId:++seq})
const reference = async (message,windowId=original) => {
  await brain.cognition.prime(message,{windowId})
  const text = brain.cognition.renderBrief({message,windowId})
  brain.cognition.forgetEvidence(windowId)
  return text
}
try {
  const ticket = (await say('明天要买去杭州的车票')).memoryId
  const fact = (await say('我喜欢桂花乌龙')).memoryId
  const left = (await say('下个月要提交松柏项目周报')).memoryId
  const record = async (event,state,question) => {
    const actual = memory.affairs.status(ticket)?.state
    const decision = memory.archiveDecision(ticket)
    assert.equal(actual || decision.reason,state)
    const prompt = await reference(question)
    timeline.push({ day:Math.floor((clock-Date.parse('2026-03-01T08:00:00+08:00'))/day),
      event, state:AFFAIR_LABELS[actual] || '已归档', decision:decision.reason, question, prompt,
      counts:brain.status({compact:true}).affairs })
    return prompt
  }
  assert.match(await record('明天要买去杭州的车票','open','我有哪些待办？'),/Open.*杭州/)
  clock += 31*day
  memory.archiveDue()
  assert.match(await record('31 天没有下文','stale','哪些事情很久没提了？'),/Stale.*杭州/)
  assert.doesNotMatch(await reference('我有哪些待办？',other),/杭州|松柏/)
  await say('去杭州的车票买好了吗？')
  assert.match(await record('去杭州的车票买好了吗？','open','我有哪些待办？'),/Open.*杭州/)
  clock += day
  await say('去杭州的车票已经买好了')
  assert.match(await record('去杭州的车票已经买好了','done','我已经完成了哪些事？'),/Done.*杭州/)
  assert.doesNotMatch(await reference('我有哪些待办？'),/杭州/)
  clock += 29*day
  memory.archiveDue()
  assert.equal(memory.get(ticket).archived,undefined)
  clock += day
  memory.archiveDue()
  assert.doesNotMatch(await record('办完后满 30 天','archived','杭州的车票买好了吗？'),/杭州/)
  const request = '翻档案，查找杭州的车票'
  const found = await record('在原私聊按主题回查','archived',request)
  assert.match(found,/Archive User.*杭州的车票已经买好了/)
  assert.match(found,/Archive User.*明天要买去杭州/)
  assert.doesNotMatch(await reference(request,other),/杭州/)
  assert.doesNotMatch(await reference(request,'group:lake'),/杭州/)
  assert.doesNotMatch(await reference('早安'),/杭州/)
  assert.equal(memory.get(ticket).content,'')
  assert.equal(memory.get(ticket).access_count,0)
  assert.equal(memory.get(fact).archived,undefined)
  assert.equal(memory.affairs.status(left).state,'stale')
  assert.equal(brain.audit.verify().ok,true)
  console.log(JSON.stringify({archiveAfterDays:brain.config.archiveAfterDays, timeline,
    dailyTiers:memory.tiers(), auditsVerified:true},null,2))
} finally {
  brain.store.close()
  rmSync(root,{recursive:true,force:true})
}
