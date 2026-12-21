// 独立离线示例。使用临时库、合成原话与模拟宿主回执，既不调用模型也不联系外部用户。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../engine/src/core/brain.js'

const root = mkdtempSync(join(tmpdir(), 'lianxi-continuity-'))
const day = 86_400_000
let time = Date.parse('2026-06-10T14:00:00+08:00')
let brain, sequence = 0
const trace = {}
function open() {
  return createBrain({ dataRoot:root, now:()=>time, chatFetch:()=>assert.fail('禁止外部请求') })
}
function restart() {
  brain.watchdog.snapshot()
  brain.store.close()
  brain = open()
  assert.equal(brain.watchdog.restore().ok,true)
}
const say = (payload,windowId = 'east') => brain.receive({ windowId, payload, eventId:++sequence })
const recall = (message,windowId = 'east') => brain.cognition.recall({ windowId,message })
const setting = body => brain.evolution.act({ ...body, revision:brain.evolution.overview().revision },
  { principal:{ kind:'owner' } })

try {
  writeFileSync(join(root,'config.json'),JSON.stringify({
    timezone:'Asia/Shanghai', privateSessionGroups:[['east','west']], embedMode:'off',
    backupEnabled:false, retentionEnabled:false, modelEnabled:false, sleepEnabled:false,
  }))
  brain = open()
  await say('我的生日是五月七号。')
  await say('不对，是五月九号。')
  const question = '还记得我的生日吗？'
  const actual = await brain.cognition.build({windowId:'west',message:question})
  assert.match(actual,/更正生日.*五月九号/)
  assert.doesNotMatch(actual,/五月七号/)
  const blocked = await recall(question,'qq-group-35')
  assert.equal(blocked.length,0)
  trace.memory = { question, line:actual.split('\n').find(l=>l.includes('更正生日')).trim(), groupHits:blocked.length }

  const growth = []
  for (let i=0;i<3;i++) {
    brain.noteReply('结论是可以。',{windowId:'east',eventId:++sequence})
    await say('这次回答长度刚好')
    growth.push(brain.promptState('east').expressionStyle?.length?.value ?? null)
    time += day
  }
  assert.deepEqual(growth,[null,null,'brief'])
  await say('以后回答详细一点')
  const explicit = brain.promptState('east').expressionStyle.length.value
  assert.equal(explicit,'detailed')
  await say('忘记我之前的表达偏好')
  restart()
  const reset = brain.promptState('west').expressionStyle
  assert.equal(reset,null)
  trace.expression = { growth, explicit, reset }

  const strengths = []
  for (let i=0;i<4;i++) {
    strengths.push(brain.self.foresee({ kind:'tired', sure:.7, calibrate:true }).sure)
    time += day
    brain.self.checkForesee({ tired:()=>false })
  }
  assert.deepEqual(strengths,[.7,.7,.7,.5])
  trace.self = { signals:[.7,.7,.7,.7], confidence:strengths }

  const request = await say('请提醒我给薄荷浇水。')
  const intent = brain.enqueueSpeak('给薄荷浇水。', {
    windowId:'east',kind:'spontaneous',reason:'promised',requestId:request.memoryId,revision:request.revision,
  })
  const delivery = []
  function observe() {
    const { state, transport } = brain.speakStatus(intent.id,'east')
    delivery.push({ state, transport })
  }
  observe()
  assert.ok(brain.beginSpeak(brain.speakIntent().intent))
  assert.ok(brain.acceptSpeak(intent))
  observe()
  assert.ok(brain.admitSpeak(intent.id,'east'))
  assert.ok(brain.reportSpeak(intent.id,'east','output'))
  observe()
  assert.equal(brain.self.snapshot().pending,0)
  assert.ok(!brain.reportSpeak(intent.id,'west','delivered'))
  for (const phase of ['sent','delivered']) {
    assert.ok(brain.reportSpeak(intent.id,'east',phase))
    observe()
  }
  assert.equal(brain.self.snapshot().pending,1)
  assert.equal(brain.pendingSpeak(),0)
  trace.simulatedDelivery = delivery
  const totals = brain.status().relationshipSummary
  assert.deepEqual(Object.keys(totals).sort(),['chatDays','turns','visits'])
  assert.equal(totals.turns,8)
  trace.relationshipSummary = totals

  assert.equal(brain.evolution.isEnabled(),false)
  brain.config.selfEvolutionEnabled = true
  const proposal = setting({action:'propose',key:'memoryLimit',value:2})
  assert.ok(proposal.ok)
  const pid = proposal.state.pending[0].pid
  const approved = setting({action:'approve',pid})
  assert.ok(approved.ok)
  const restored = setting({action:'rollback',pid})
  assert.ok(restored.ok)
  const limits = [proposal,approved,restored].map(result=>result.state.settings.memoryLimit)
  assert.deepEqual(limits,[5,2,5])
  assert.ok(brain.audit.verify().ok)
  trace.review = { limits, pending:restored.state.pending.length, active:restored.state.active.length }
  console.log(JSON.stringify(trace,null,2))
} finally {
  if (brain?.store?.isOpen) brain.store.close()
  rmSync(root,{recursive:true,force:true})
}
