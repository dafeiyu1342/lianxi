#!/usr/bin/env node
// 六个互相隔离的合成会话，打印实际送给回复模型的上下文。只在临时目录启动引擎，无外部调用。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--root')) throw new Error('用法 node scripts/context-samples.mjs [--root 可信项目副本]')
const root = args.length ? resolve(args[1]) : resolve(import.meta.dirname, '..')
const { createBrain } = await import(pathToFileURL(join(root, 'engine/src/core/brain.js')).href)
const samples = []

async function sample(name, play) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-samples-'))
  let brain, sent = 0
  let clock = Date.parse('2026-12-10T14:00:00+08:00')
  const create = () => createBrain({ dataRoot, now: () => clock, chatFetch: () => { throw new Error('禁止外网') } })
  try {
    writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
      modelEnabled: false, embedMode: 'off', backupEnabled: false, retentionEnabled: false,
      timezone: 'Asia/Shanghai', privateSessionGroups: [['web', 'onebot-private-9999']],
    }))
    brain = create()
    async function input(payload, windowId = 'web', feelings = null, id = ++sent) {
      clock += 1000
      const result = await brain.receive({ windowId, source: 'human', payload, eventId: id,
        judged: feelings ? { feelings } : null })
      // 对照旧版时允许它完成当年的延后写入。
      if (typeof brain.step === 'function') brain.step()
      return { message: payload, windowId, excludeId: result.memoryId }
    }
    function restart() {
      brain.watchdog.snapshot()
      brain.store.close()
      brain = create()
      assert.ok(brain.watchdog.restore().ok)
    }
    const turn = await play({ input, brain, restart, wait: (minutes) => { clock += 60e3 * minutes } })
    const context = await brain.cognition.build(turn)
    assert.ok(context.length)
    samples.push({ name, message: turn.message, context })
  } finally {
    brain?.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
}

await sample('道歉', async ({ input }) => {
  await input('你总是搞砸，我很失望。', 'web', { 悲: 0.65 })
  return input('对不起，我刚才话重了。')
})
await sample('换到本人私聊', async ({ input, wait }) => {
  await input('别再解释了，我很失望。', 'web', { 怒: 0.65 })
  await input('刚才我话重了，抱歉。')
  wait(3)
  return input('在吗？', 'onebot-private-9999')
})
await sample('另一人的群聊', async ({ input }) => {
  await input('我和你说个秘密，明天去海棠馆看画展，暗号是绿豆。')
  return input('明天去海棠馆的人，暗号是什么？', 'onebot-group-5555')
})
await sample('工作遇挫', async ({ input, brain }) => {
  brain.config.workModeEnabled = true
  await input('修改完帮我跑一下检查。')
  await input('有结果了吗？')
  brain.noteWork('测试没有通过', { windowId: 'web', eventId: 'job', ok: false })
  return { windowId: 'web', message: '有结果了吗？' }
})
await sample('拒绝主动联系', async ({ input }) => {
  await input('明天提醒我去听讲座。')
  return input('以后别主动找我了。')
})
await sample('过夜与重启', async ({ input, brain, restart, wait }) => {
  await input('记得周末的画展吗？我们说好周六去南门碰头。')
  await brain.goToSleep()
  wait(8 * 60)
  restart()
  return input('周末的画展约好在哪碰头？')
})

if (!args.length) {
  assert.match(samples[0].context, /歉意/)
  assert.match(samples[1].context, /余怒|释然/)
  assert.doesNotMatch(samples[2].context, /绿豆|看画展/)
  assert.match(samples[3].context, /工具操作失败/)
  assert.match(samples[4].context, /不会主动联系/)
  assert.match(samples[5].context, /南门/)
}
console.log(JSON.stringify(samples, null, 2))
