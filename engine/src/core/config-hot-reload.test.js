// 配置热更新回归测试：预算、分桶、全局时区、意志力上限与备份槽位在运行时修改后立刻生效，无需重启。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { createLoop } from '../loop/loop.js'

const CROSS_DAY_UTC = Date.parse('2026-12-10T16:30:00Z') // 上海 2026-12-11 00:30 / 纽约 2026-12-10 11:30

function makeBrain(t, extra = {}, { now = () => CROSS_DAY_UTC } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-hot-reload-'))
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    embedMode: 'off',
    modelEnabled: false,
    sleepEnabled: false,
    speakEnabled: false,
    backupEnabled: false,
    ...extra,
  }))
  const brain = createBrain({ dataRoot: root, now })
  t.after(() => {
    if (brain.store.isOpen) brain.store.close()
    rmSync(root, { recursive: true, force: true })
    rmSync(`${root}.backup`, { recursive: true, force: true })
  })
  return { root, brain }
}

test('LLM dailyLimit、llmLimits 与 bucketShares 热更新立刻生效', async t => {
  const { brain } = makeBrain(t, {
    dailyLimit: 2,
    llmLimits: { sleep: 1 },
    bucketShares: { muse: 0.5, speak: 0, sleep: 0, feel: 0 },
  })
  assert.equal(brain.llm.limits.daily, 2)
  assert.equal(brain.llm.limits.sleep, 1)
  assert.equal(brain.llm.usage().buckets.speak.limit, 0)

  // 用满初始每日上限 2
  assert.equal((await brain.llm.call('a', { purpose: 'chat' })).ok, true)
  assert.equal((await brain.llm.call('b', { purpose: 'chat' })).ok, true)
  const blocked = await brain.llm.call('c', { purpose: 'chat' })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.reason, 'budget_exceeded')

  // 热改 dailyLimit=6：无需重启立刻放行（留足余量便于后续测试分桶限流）
  brain.config.dailyLimit = 6
  assert.equal(brain.llm.limits.daily, 6)
  assert.equal(brain.llm.usage().limit, 6)
  assert.equal(brain.llm.usage().remaining, 4)
  assert.equal((await brain.llm.call('c', { purpose: 'chat' })).ok, true)

  // 热改 llmLimits.sleep=3
  brain.config.llmLimits = { sleep: 3 }
  assert.equal(brain.llm.limits.sleep, 3)
  assert.equal(brain.llm.usage().gates.sleep.limit, 3)

  // speak 分桶为 0 时被拦；热改 bucketShares.speak=0.5 后立刻放行
  const speakBlocked = await brain.llm.call('hi', { purpose: 'speak' })
  assert.equal(speakBlocked.ok, false)
  assert.equal(speakBlocked.reason, 'bucket_exceeded')

  brain.config.bucketShares = { muse: 0.5, speak: 0.5, sleep: 0, feel: 0 }
  assert.equal(brain.llm.shares.speak, 0.5)
  assert.equal(brain.llm.usage().buckets.speak.limit, 3)
  assert.equal((await brain.llm.call('hi', { purpose: 'speak' })).ok, true)

  // 再次热改回 0 后立刻重新拦下
  brain.config.bucketShares = { muse: 0.5, speak: 0, sleep: 0, feel: 0 }
  assert.equal(brain.llm.usage().buckets.speak.limit, 0)
  const speakBlockedAgain = await brain.llm.call('hi2', { purpose: 'speak' })
  assert.equal(speakBlockedAgain.ok, false)
  assert.equal(speakBlockedAgain.reason, 'bucket_exceeded')
})

test('全局 timezone 热更新同步生效于 clock、llm、willpower、psyche、tunnel、consequence 与 loop', async t => {
  const { brain } = makeBrain(t, { timezone: 'Asia/Shanghai', dailyLimit: 5, willpowerLimit: 3 })

  // 上海：2026-12-11 00:30
  assert.equal(brain.clock.hourOf(), 0)
  assert.equal(brain.llm.usage().day, '2026-12-11')
  assert.equal(brain.willpower.snapshot().day, '2026-12-11')
  assert.equal((await brain.llm.call('sh', { purpose: 'chat' })).ok, true)
  assert.equal(brain.llm.usage().used, 1)
  assert.equal(brain.willpower.spend().ok, true)
  assert.equal(brain.willpower.snapshot().used, 1)
  brain.psyche.meet(CROSS_DAY_UTC)
  const node = brain.tunnel.plant('跨时区练习节点', { id: 'tz-node-1', at: CROSS_DAY_UTC })
  brain.tunnel.recollect(node, 1, CROSS_DAY_UTC, { allowRewrite: false })
  assert.equal(node.practiced, '2026-12-11')
  assert.equal(node.practiceDays, 1)
  brain.consequence.act('好的', 's1')
  brain.consequence.consequence(0.5, 's1')
  assert.deepEqual(brain.consequence.state().acts.short.days, ['2026-12-11'])

  // 热切纽约：2026-12-10 11:30（无需重启）
  brain.config.timezone = 'America/New_York'
  assert.equal(brain.clock.hourOf(), 11)
  assert.equal(brain.llm.usage().day, '2026-12-10')
  assert.equal(brain.llm.usage().used, 0, '不串上海 2026-12-11 的用量')
  assert.equal(brain.willpower.snapshot().day, '2026-12-10')
  assert.equal(brain.willpower.snapshot().used, 0, '不串上海 2026-12-11 的意志力')
  brain.psyche.meet(CROSS_DAY_UTC)
  assert.equal(brain.psyche.state().chatDays.length, 2)
  brain.tunnel.recollect(node, 1, CROSS_DAY_UTC, { allowRewrite: false })
  assert.equal(node.practiced, '2026-12-10')
  assert.equal(node.practiceDays, 2)
  brain.consequence.act('明白', 's1')
  brain.consequence.consequence(0.5, 's1')
  assert.deepEqual(brain.consequence.state().acts.short.days.sort(), ['2026-12-10', '2026-12-11'])

  // loop 跨时区切日重置 museCalls
  let tz = 'Asia/Shanghai'
  const loop = createLoop({ now: () => CROSS_DAY_UTC, random: () => 0, timezone: () => tz })
  loop.setPromised(1)
  assert.equal(loop.tick().museCalls, 1)
  tz = 'America/New_York'
  loop.setPromised(0)
  assert.equal(loop.tick().museCalls, 0)

  // 热改回跟随系统时区不抛错
  brain.config.timezone = null
  assert.doesNotThrow(() => {
    brain.clock.hourOf()
    brain.llm.usage()
    brain.willpower.snapshot()
  })
})

test('willpowerLimit 热更新生效且兼容 loadState 临时夹紧语义', t => {
  const { brain } = makeBrain(t, { willpowerLimit: 1 })
  assert.equal(brain.willpower.spend().ok, true)
  assert.equal(brain.willpower.remaining(), 0)
  assert.equal(brain.willpower.spend().ok, false)

  // 热调高上限：立刻可用
  brain.config.willpowerLimit = 3
  assert.equal(brain.willpower.remaining(), 2)
  assert.equal(brain.willpower.spend().ok, true)
  assert.equal(brain.willpower.remaining(), 1)

  // 热调为 0：永不否决
  brain.config.willpowerLimit = 0
  assert.equal(brain.willpower.remaining(), 0)
  assert.equal(brain.willpower.spend().ok, false)

  // 恢复到 3 后验证 loadState 临时夹紧仍有效
  brain.config.willpowerLimit = 3
  assert.equal(brain.willpower.snapshot().limit, 3)
  brain.willpower.loadState({ limit: 1 })
  assert.equal(brain.willpower.snapshot().limit, 1)

  // 后续再次热改配置应清除临时夹紧，按新配置 4 生效
  brain.config.willpowerLimit = 4
  assert.equal(brain.willpower.snapshot().limit, 4)
  assert.equal(brain.willpower.remaining(), 2)
})

test('backupSlots 热更新控制滚动槽位数量', t => {
  const { brain } = makeBrain(t, { backupSlots: 2 })
  assert.equal(brain.rollingBackup.list().length, 2)
  brain.rollingBackup.backup()
  brain.rollingBackup.backup()
  brain.rollingBackup.backup()
  assert.equal(brain.rollingBackup.list().length, 2)
  assert.equal(brain.rollingBackup.list().filter((x) => x.ok).length, 2)

  brain.config.backupSlots = 4
  assert.equal(brain.rollingBackup.list().length, 4)
  brain.rollingBackup.backup()
  brain.rollingBackup.backup()
  brain.rollingBackup.backup()
  brain.rollingBackup.backup()
  assert.equal(brain.rollingBackup.list().filter((x) => x.ok).length, 4)
})
