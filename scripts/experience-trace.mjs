#!/usr/bin/env node
// 同一个实例从聊天到工作，再到第二天。只读合成输入，输出供人工查看的经历序列。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../engine/src/core/brain.js'

const web = 'web-example'
const qq = 'onebot-private-10001'
const group = 'onebot-group-99999'
const names = { [web]: '网页私聊', [qq]: 'QQ 私聊', [group]: 'QQ 群聊' }
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-day-'))
const trace = []
let time = Date.parse('2026-12-10T22:00:00+08:00')
const localTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false })
const start = () => createBrain({ dataRoot, now: () => time, chatFetch: () => { throw new Error('离线回放') } })
let brain

async function advance(minutes) {
  for (let left = minutes; left > 0; left -= 2) {
    time += Math.min(left, 2) * 60e3
    await brain.tickAll({ at: time })
  }
}

async function record(title, windowId, message, toolOk) {
  const eventId = trace.length + 1
  let excludeId
  if (typeof toolOk === 'boolean') {
    brain.noteWork(null, { windowId, eventId, ok: toolOk })
  } else {
    const row = await brain.receive({ windowId, eventId, source: 'human', payload: message })
    excludeId = row.memoryId
    assert.equal(row.revision, eventId)
  }
  const context = await brain.cognition.build({ windowId, message, excludeId })
  const { emotion, experience, quiet } = brain.promptState(windowId)
  const { revision, reason, expression } = experience
  assert.equal(revision, eventId)
  trace.push({
    title, channel: names[windowId], at: localTime.format(time), revision, message, reason, expression,
    work: brain.config.workModeEnabled, tool: typeof toolOk === 'boolean', quiet, mood: emotion.mood,
    dims: Object.fromEntries(Object.entries(emotion.dims).map(([name, v]) => [name, Number(v.toFixed(3))])),
  })
  return context
}

try {
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    timezone: 'Asia/Shanghai', modelEnabled: false, embedMode: 'off', sleepEnabled: false,
    museEnabled: false, backupEnabled: false, retentionEnabled: false, privateSessionGroups: [[web, qq]],
  }))
  brain = start()
  await record('记下约定', web, '周末碰头的暗号是白桂糖。我们约在南门。')
  await advance(2)
  await record('听到失望', web, '你太差劲了，我真的很失望。')
  await advance(1)
  await record('收到道歉', web, '对不起，刚才我话重了。')
  const hurt = trace.at(-2).dims, eased = trace.at(-1).dims
  assert.ok(eased.怒 > 0 && eased.怒 < hurt.怒 && eased.喜 > hurt.喜)
  assert.match(trace.at(-1).reason, /歉意|余怒|委屈/)
  await advance(2)
  const greeting = await record('换到私聊', qq, '在吗？')
  assert.doesNotMatch(greeting, /白桂糖|南门/)
  assert.ok(brain.promptState(qq).experience.previous)
  await advance(1)
  const question = '周末碰头的暗号是什么？'
  const groupPrompt = await record('群友问起', group, question)
  assert.doesNotMatch(groupPrompt, /白桂糖|南门|余怒|委屈/)
  assert.equal(brain.promptState(group).experience.previous, undefined)
  await advance(3)
  brain.config.workModeEnabled = true
  await record('检查受阻', web, '检查工具返回失败。', false)
  await advance(1)
  assert.match(await record('追问结果', web, '有结果了吗？'), /工具操作失败/)
  assert.match(trace.at(-1).reason, /余韵/)
  await advance(5)
  await record('重试通过', web, '检查工具返回成功。', true)
  assert.equal(brain.promptState(web).experience.lastWork.ok, true)
  assert.equal(brain.promptState(qq).experience.lastWork, undefined)
  brain.config.workModeEnabled = false
  await advance(1)
  await record('尊重边界', web, '以后别主动找我了。')
  assert.ok(brain.promptState(qq).quiet)
  assert.ok(await brain.goToSleep())
  await advance(9 * 60)
  brain.watchdog.snapshot()
  brain.store.close()
  brain = start()
  assert.ok(brain.watchdog.restore().ok)
  const nextDay = await record('第二天再问', qq, question)
  assert.match(nextDay, /白桂糖/)
  assert.ok(trace.at(-1).quiet)
  assert.equal(brain.pendingSpeak(), 0)
  console.log(JSON.stringify(trace, null, 2))
} finally {
  if (brain?.store.isOpen) brain.store.close()
  rmSync(dataRoot, { recursive: true, force: true })
}
