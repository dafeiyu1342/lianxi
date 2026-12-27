// src/core/bedtime-sleep.test.js
// 手动入睡 / 叫醒（用户道晚安 → 鲢汐同步睡）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

const asleep = (b) => b.clock.snapshot().asleep

function fresh(opts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-bed-'))
  // 固定时区：EVENING 是「上海 19:30」这个绝对时刻，circadian 在 19:30 最清醒（byHour[19]≈-0.25）。
  // 不设时区的话，clock 用机器时区解析这个时刻——CI 跑在 UTC/纽约时它变成凌晨/上午，circadian 变正，
  // 「睡够了自动醒」就假失败。所以这里显式钉住时区，和 EVENING 的 +08:00 一致。
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai' }))
  const brain = createBrain({ dataRoot: dir, ...opts })
  return { brain, done: () => rmSync(dir, { recursive: true, force: true }) }
}

// 固定到傍晚 19:30（circadian 最清醒，byHour[19]≈-0.25）：身体睡够后 pressure 必然 < wakeAt，
// 这样「睡够了自动醒」的断言不依赖测试跑在几点（凌晨跑 circadian 是 +0.15，会假失败）。
const EVENING = () => new Date('2026-12-11T19:30:00+08:00').getTime()

test('goToSleep：不管困不困，用户说睡就睡', async () => {
  const { brain, done } = fresh()
  assert.equal(asleep(brain), false, '起始醒着')
  const ok = await brain.goToSleep()
  assert.equal(ok, true, '应当入睡成功')
  assert.equal(asleep(brain), true, '状态真的变成睡着')
  done()
})

test('goToSleep：整理完保持睡着，不立刻醒', async () => {
  const { brain, done } = fresh()
  await brain.goToSleep()
  // stayAsleep 语义：整理链跑完，仍保持 asleep（自动睡眠由 maybeWake 才叫醒）
  assert.equal(asleep(brain), true, '整理完不该自己醒')
  done()
})

test('goToSleep：已经在睡 → 返回 false，不重复入睡', async () => {
  const { brain, done } = fresh()
  await brain.goToSleep()
  const again = await brain.goToSleep()
  assert.equal(again, false, '已经睡着不再睡')
  done()
})

test('wakeUp：手动叫醒，状态回醒着', async () => {
  const { brain, done } = fresh()
  await brain.goToSleep()
  assert.equal(asleep(brain), true)
  const woke = brain.wakeUp()
  assert.equal(woke, true, '应当叫醒成功')
  assert.equal(asleep(brain), false, '状态回醒着')
  done()
})

test('wakeUp：本来就醒着 → 返回 false', () => {
  const { brain, done } = fresh()
  assert.equal(asleep(brain), false)
  assert.equal(brain.wakeUp(), false, '没睡不叫醒')
  done()
})

test('goToSleep 不设 sleepEnabled 的卡——手动睡是用户明确指令', async () => {
  const { brain, done } = fresh()
  brain.config.sleepEnabled = false
  const ok = await brain.goToSleep()
  assert.equal(ok, true, '即使 sleepEnabled=false，手动睡也要生效')
  assert.equal(asleep(brain), true)
  done()
})

test('工作模式不冻结生理时钟，睡够了也会自然醒来', async () => {
  const { brain, done } = fresh({ now: EVENING })
  await brain.sleepCycle({ reason: 'tired', stayAsleep: true })
  assert.equal(asleep(brain), true)
  brain.config.workModeEnabled = true
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 0, debtMs: 0, slowMs: 0 })
  await brain.tickAll({ at: EVENING() + 60_000 })
  assert.equal(asleep(brain), false)
  done()
})

test('对照：非工作模式，睡够了会自动醒', async () => {
  const { brain, done } = fresh({ now: EVENING })
  await brain.sleepCycle({ reason: 'tired', stayAsleep: true })
  assert.equal(asleep(brain), true)
  // 不设 workMode，把身体调到睡够（傍晚 circadian 最低，pressure 必低于 wakeAt）
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 0, debtMs: 0, slowMs: 0 })
  // 和注入的时钟共用同一个基准。
  await brain.tickAll({ at: EVENING() + 60_000 })
  // 非工作模式：maybeWake 该把睡够的她叫醒
  assert.equal(asleep(brain), false, '非工作模式睡够了自动醒')
  done()
})

test('forceAsleep：只置睡着，不跑整理（情绪不因此退到三成）', async () => {
  // 固定傍晚：circadian 最低、不会自动入睡。用真实时钟时凌晨压力高，receive+tickAll 会让大脑自己睡过去，
  // 下面的「起始醒着」断言就假失败（依赖测试跑在几点）。用同一虚拟时钟推进。
  const { brain, done } = fresh({ now: EVENING })
  // 造一点情绪：先记一条带情绪的事，让 emotion 有值
  await brain.receive({ payload: '我有点难过' })
  await brain.tickAll({ at: EVENING() + 60_000 })
  const before = brain.emotion.snapshot().dims
  assert.equal(asleep(brain), false)
  const ok = brain.forceAsleep()
  assert.equal(ok, true, '纯入睡要成功')
  assert.equal(asleep(brain), true, '状态睡着')
  const after = brain.emotion.snapshot().dims
  // 纯入睡不跑 endSleep，情绪不应被整体压到三成（对比 sleepCycle 会退到 0.3 倍）
  assert.deepEqual(after, before, '纯入睡不改情绪（整理链才退）')
  done()
})

test('forceAsleep：已经睡着 → 返回 false，不重复', async () => {
  const { brain, done } = fresh()
  brain.forceAsleep()
  assert.equal(brain.forceAsleep(), false, '已经睡着不再置')
  done()
})

test('夜间提取因果边失败时不消耗证据，重试后审计仍完整', async t => {
  const { brain, done } = fresh()
  t.after(() => { brain.store.close(); done() })
  brain.config.embedMode = 'off'
  brain.config.writeGate = 'warn'
  for (let i = 0; i < 3; i++) brain.cause.retain({ cause:'炉子', effect:'烫', value:-0.8 })
  const count = brain.store.prepare('SELECT count(*) AS n FROM cause_evidence WHERE digested=0')
  const fade = brain.cause.fade
  brain.cause.fade = () => { throw Error('模拟衰减中断') }
  await assert.rejects(brain.sleepCycle(), /模拟衰减中断/)
  assert.equal(brain.cause.edges().length, 0)
  assert.equal(count.get().n, 3)
  assert.ok(brain.audit.verify().ok)
  brain.cause.fade = fade
  await brain.sleepCycle()
  assert.equal(brain.cause.edges().length, 1)
  assert.equal(count.get().n, 0)
  assert.ok(brain.audit.verify().ok)
})
