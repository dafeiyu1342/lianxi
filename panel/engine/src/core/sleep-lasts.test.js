// src/core/sleep-lasts.test.js
// 睡眠要睡一段时间（来自浸泡测试）。
//
// 原来：sleepCycle 入睡 → 整理（微秒级）→ 立刻醒来，睡着的时间约等于 0。睡眠债是在「睡着的这段时间」里按比例偿还的
// （睡一小时消掉两小时醒着攒的困），所以债永远还不掉：浸泡测试里两天后压力 3.5（撑不住是 1.5）、债 32 小时，
// 每小时一次无效的睡觉。clock 里 SLEEP.wakeAt / maxHours / restedEnough() 都在，只是 brain 从来没用过。
//
// 现在：自动睡眠（困到撑不住）整理完保持睡着；睡到困意退到 wakeAt 以下自然醒，最多睡 maxHours；
// 用户发消息把她叫醒；深度整理的闹钟兜底只整理不睡；手动 sleepCycle() 照旧整理完就醒。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

const MIN = 60e3
const HOUR = 3600e3

async function withVirtualTime(startIso, fn) {
  const realNow = Date.now
  const realRandom = Math.random
  let V = Date.parse(startIso)
  let seed = 11
  Date.now = () => V
  Math.random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-sleeplasts-'))
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai' }))
    return await fn({ dir, advance: (ms) => { V += ms }, now: () => V })
  } finally {
    Date.now = realNow
    Math.random = realRandom
    rmSync(dir, { recursive: true, force: true })
  }
}

const asleep = (b) => b.clock.snapshot().asleep

/** 调到「困到撑不住、没熬过头」：pressure ∈ [1.52, 1.58)。pressure 含昼夜偏移，所以按此刻的钟点现找醒了多久。 */
function intoSleepWindow(brain) {
  for (let h = 16; h <= 40; h += 0.25) {
    brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: h * HOUR })
    const p = brain.clock.pressure()
    if (p >= 1.52 && p < 1.58) return p
  }
  throw new Error('找不到「困但没熬过头」的窗口')
}

/**
 * 每 2 分钟走一次心跳，直到 until() 为真或到 maxMin。返回走了多少分钟。
 * 步长不能超过 2 分钟：时钟把「隔得比 MAX_STEP（2 分钟）还久的两次心跳」当作程序关了，那段不算在场，也就没有睡着的时间。
 */
async function runUntil(brain, ctx, until, maxMin = 14 * 60, step = 2) {
  let m = 0
  while (m < maxMin && !until()) {
    ctx.advance(step * MIN)
    await brain.tickAll({ at: ctx.now() })
    m += step
  }
  return m
}

test('自动睡眠整理完保持睡着，不是立刻醒来；睡着的这一段从此刻起算', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  intoSleepWindow(brain)
  const r = await brain.maybeSleep()
  assert.ok(r && !r.error && r.offline !== undefined, '整理跑了')
  assert.equal(asleep(brain), true, '整理完还睡着')
  const st = brain.status().sleeping
  assert.equal(st.asleep, true)
  assert.equal(st.slept, 1)
  assert.equal(st.sinceMs, ctx.now())
  // 过了半小时还睡着（没有睡够）
  await runUntil(brain, ctx, () => false, 30)
  assert.equal(asleep(brain), true)
}))

test('睡着的时间把债还掉：睡够了（困意 < wakeAt）自然醒，醒来时压力和债都下来了', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  const before = intoSleepWindow(brain)
  await brain.maybeSleep()
  const debt0 = brain.clock.snapshot().debtHours
  const slept = await runUntil(brain, ctx, () => !asleep(brain))
  assert.equal(asleep(brain), false, `醒了（睡了 ${slept} 分钟）`)
  assert.equal(brain.status().sleeping.woke.rested, 1, '是睡够了自然醒，不是睡满或被叫醒')
  assert.ok(slept >= 4 * 60 && slept <= 12 * 60, `一觉睡 ${slept / 60} 小时：合理的范围（几个小时到半天）`)
  assert.ok(brain.clock.pressure() < before - 1, `压力降下来了：${before} → ${brain.clock.pressure()}`)
  // 「睡够」看的是困意 < wakeAt，而困意里减着上午的昼夜分量（−0.12），所以醒来时还可能剩几小时急债——原版就是这样；
  // 这里只要求债比入睡时明显少，会不会一天天累积由多天的浸泡测试看
  const c = brain.clock.snapshot()
  assert.ok(c.debtHours < debt0, `债还掉了一部分：${debt0}h → ${c.debtHours}h`)
  assert.ok(c.awakeHours + c.debtHours < 5, `醒着攒的 + 欠的，总共不到 5 小时的困意：${c.awakeHours}h + ${c.debtHours}h`)
  assert.equal(brain.clock.restedEnough(), true)
  assert.equal(brain.maybeSleep(), null, '睡够了不会又睡')
}))

test('睡满 maxHours 也醒（不许一直睡）：困得太厉害，12 小时还没睡够', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 30 * HOUR, debtMs: 30 * HOUR })   // 欠得太多，一觉还不完
  await brain.maybeSleep()
  assert.equal(asleep(brain), true)
  const woke = () => brain.status().sleeping.woke
  const slept = await runUntil(brain, ctx, () => woke().max + woke().rested > 0, 15 * 60)
  assert.equal(woke().max, 1, '是睡满了醒的')
  assert.equal(woke().rested, 0)
  assert.ok(Math.abs(slept - brain.clock.SLEEP.maxHours * 60) <= 10, `睡了 ${slept / 60} 小时 ≈ maxHours`)
  // 债没还完（要好几觉才补回来）：所以醒来后仍然很困，会再去睡——这是对的，不是缺陷
  assert.equal(brain.clock.restedEnough(), false)
}))

test('用户发消息把她叫醒：醒来，债只还了睡着的那一部分', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  const before = intoSleepWindow(brain)
  await brain.maybeSleep()
  await runUntil(brain, ctx, () => false, 90)           // 睡了一个半小时
  assert.equal(asleep(brain), true)
  await brain.receive({ windowId: 'A', payload: '在吗' })
  assert.equal(asleep(brain), false, '被叫醒了')
  assert.equal(brain.status().sleeping.woke.called, 1)
  const after = brain.clock.pressure()
  assert.ok(after < before, `睡了一会儿，还了一点：${before} → ${after}`)
  assert.ok(after > 0.8, `但远没睡够：${after}`)
  assert.equal(brain.status().sleeping.asleep, false)
}))

test('没睡着时发消息不算「叫醒」，计数不动', () => withVirtualTime('2026-12-10T09:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  await brain.receive({ windowId: 'A', payload: '早' })
  assert.deepEqual(brain.status().sleeping.woke, { rested: 0, max: 0, called: 0 })
}))

test('睡着时不走神（也就不会在睡梦里一遍遍重新唤起情绪）', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  for (let i = 0; i < 6; i++) brain.tunnel.plant(`第${i}回怕炉子烫，手指一碰就缩回来`, { id: `f${i}`, emotion: { name: '恐', value: 0.9 } })
  intoSleepWindow(brain)
  await brain.maybeSleep()
  let drifted = 0
  const orig = brain.recaller.surface
  brain.recaller.surface = (...a) => { drifted++; return orig(...a) }
  brain.loop.tick = () => ({ state: 'awake', reason: 'urge', action: { type: 'muse', label: '走神' } })   // 心绪乱到最想走神
  await runUntil(brain, ctx, () => false, 60)
  assert.equal(asleep(brain), true)
  assert.equal(drifted, 0, '睡着：一次都没走神')
}))

test('深度整理的闹钟兜底只整理，不睡（它是「一整天没睡成」的兜底，不是睡觉）', () => withVirtualTime('2026-12-10T04:10:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  assert.equal(brain.clock.hourOf(), 4)
  const p = brain.maybeDeepTidy()
  assert.ok(p, '到点了')
  await p
  assert.equal(asleep(brain), false, '整理完就醒着')
  assert.equal(brain.status().sleeping.slept, 0)
}))

test('手动 sleepCycle() 照旧：整理完就醒（不留在睡着里）', () => withVirtualTime('2026-12-10T10:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  const r = await brain.sleepCycle()
  assert.ok(r.offline)
  assert.equal(asleep(brain), false)
  const r2 = await brain.sleepCycle({ stayAsleep: true })
  assert.equal(asleep(brain), true, 'stayAsleep:true 才留着')
  assert.ok(r2.offline)
}))

test('手动哄睡至少休息十分钟，显式叫醒仍立即生效', () => withVirtualTime('2026-12-11T19:30:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  assert.equal(await brain.goToSleep(), true)
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 0, debtMs: 0, slowMs: 0 })
  ctx.advance(MIN)
  await brain.tickAll({ at: ctx.now() })
  assert.equal(asleep(brain), true, '低压力不能让刚手动睡着的她下一拍醒来')
  ctx.advance(9 * MIN)
  await brain.tickAll({ at: ctx.now() })
  assert.equal(asleep(brain), false, '满十分钟后，已睡够就正常醒来')
  assert.equal(brain.status().sleeping.woke.rested, 1)

  await brain.goToSleep()
  assert.equal(brain.wakeUp(), true, '明确叫醒不受最短休息限制')
  assert.equal(asleep(brain), false)
}))

test('手动最短休息截止时间随睡眠快照恢复', () => withVirtualTime('2026-12-11T19:30:00+08:00', async (ctx) => {
  const a = createBrain({ dataRoot: ctx.dir })
  assert.equal(await a.goToSleep(), true)
  a.clock.loadState({ ...a.clock.snapshot(), awakeMs: 0, debtMs: 0, slowMs: 0 })
  a.watchdog.snapshot()

  const b = createBrain({ dataRoot: ctx.dir })
  assert.equal(b.watchdog.restore().ok, true)
  assert.equal(asleep(b), true)
  ctx.advance(MIN)
  await b.tickAll({ at: ctx.now() })
  assert.equal(asleep(b), true, '重启不能丢掉剩余的最短休息时间')
  ctx.advance(9 * MIN)
  await b.tickAll({ at: ctx.now() })
  assert.equal(asleep(b), false, '截止时间到后仍按睡够规则醒来')
}))

test('整理出错不能卡在睡着里：出错就醒', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  brain.cause.reflect = () => { throw new Error('boom') }
  await assert.rejects(brain.sleepCycle({ stayAsleep: true }), /boom/)
  assert.equal(asleep(brain), false, '出错就醒')
  assert.equal(brain.status().sleeping.slept, 0)
}))

test('睡着时重启：恢复出来还是睡着，从恢复的这一刻起算，照样能醒', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const a = createBrain({ dataRoot: ctx.dir })
  intoSleepWindow(a)
  await a.maybeSleep()
  await runUntil(a, ctx, () => false, 60)
  a.watchdog.snapshot()
  assert.equal(asleep(a), true)
  const b = createBrain({ dataRoot: ctx.dir })
  assert.equal(b.watchdog.restore().ok, true)
  assert.equal(asleep(b), true, '恢复出来还睡着')
  await runUntil(b, ctx, () => !asleep(b))
  assert.equal(asleep(b), false, '照样能自己醒')
  assert.equal(b.status().sleeping.woke.rested + b.status().sleeping.woke.max, 1)
}))

test('睡眠开关关掉：不睡（原行为）', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  brain.config.sleepEnabled = false
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 40 * HOUR })
  assert.equal(brain.maybeSleep(), null)
  assert.equal(asleep(brain), false)
}))

test('入睡即清空醒着时长，提前被用户叫醒后从 0 重新计时，困意照常保留', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  intoSleepWindow(brain)
  await brain.maybeSleep()
  assert.equal(asleep(brain), true)
  assert.equal(brain.clock.snapshot().awakeHours, 0, '入睡后醒着时长立刻清零')

  await runUntil(brain, ctx, () => false, 90)
  assert.equal(asleep(brain), true)
  assert.equal(brain.clock.snapshot().awakeHours, 0, '睡着期间醒着时长保持 0')

  await brain.receive({ windowId: 'A', payload: '在吗' })
  assert.equal(asleep(brain), false, '被用户叫醒')
  assert.equal(brain.clock.snapshot().awakeHours, 0, '刚被叫醒时醒着时长为 0')
  const pAtWake = brain.clock.pressure()
  assert.ok(pAtWake > 0.8, `提前叫醒后困意照常保留：${pAtWake}`)

  await runUntil(brain, ctx, () => false, 30)
  assert.equal(asleep(brain), false, '醒后 30 分钟仍清醒')
  assert.equal(brain.clock.snapshot().awakeHours, 0.5, '睡醒 30 分钟后醒着时长应从 0 计到 0.5 小时')
  assert.ok(brain.clock.pressure() > pAtWake, `睡醒后困意继续上升：${pAtWake} → ${brain.clock.pressure()}`)

  await runUntil(brain, ctx, () => asleep(brain), 60)
  assert.equal(asleep(brain), true, '困意继续攒到 1.5 后会再次入睡')
  assert.equal(brain.clock.snapshot().awakeHours, 0, '再次入睡后醒着时长再次清零')
}))

test('睡着时重启恢复保留剩余困意且醒着时长为 0', () => withVirtualTime('2026-12-10T01:00:00+08:00', async (ctx) => {
  const a = createBrain({ dataRoot: ctx.dir })
  intoSleepWindow(a)
  await a.maybeSleep()
  await runUntil(a, ctx, () => false, 60)
  const pBefore = a.clock.pressure()
  a.watchdog.snapshot()

  const b = createBrain({ dataRoot: ctx.dir })
  assert.equal(b.watchdog.restore().ok, true)
  assert.equal(asleep(b), true)
  assert.equal(b.clock.snapshot().awakeHours, 0)
  assert.ok(Math.abs(b.clock.pressure() - pBefore) < 1e-6, `重启后困意应与重启前一致：${pBefore} → ${b.clock.pressure()}`)

  ctx.advance(2 * MIN)
  await b.tickAll({ at: ctx.now() })
  assert.equal(asleep(b), true, '不会因为 awakeMs 为 0 误判已睡够立即醒')

  await runUntil(b, ctx, () => !asleep(b))
  assert.equal(asleep(b), false)
  assert.equal(b.clock.snapshot().awakeHours, 0, '自然醒瞬间醒着时长为 0')
}))

test('闹钟兜底 maybeDeepTidy() 只整理不睡，不清空已醒时长', () => withVirtualTime('2026-12-10T04:10:00+08:00', async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 6 * HOUR })
  assert.equal(brain.clock.snapshot().awakeHours, 6)
  const p = brain.maybeDeepTidy()
  assert.ok(p, '04:10 应触发闹钟兜底整理')
  await p
  assert.equal(asleep(brain), false, '整理完保持醒着')
  assert.equal(brain.clock.snapshot().awakeHours, 6, '闹钟兜底不是睡觉，不应清空已醒时长')
}))
