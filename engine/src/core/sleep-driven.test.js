// src/core/sleep-driven.test.js
// 困意驱动的睡眠（规格 v1.3 G2 / V2 / V3 / V12 / V13）。
//
// 病根（文档第六节）：睡眠以前只有闹钟（maybeDeepTidy 看 deepTidyHour），困意完全没参与；
// sleepBlocked 不存在，所以再激动也照样睡；asleep 只在整理期间。
// 这里验的就是「困了才睡、太激动先别睡但最多挡 1 小时、睡完情绪降下来」。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { emotionArousal } from '../emotion/psyche.js'

const HOUR = 3600e3
const asleep = (brain) => brain.clock.snapshot().asleep

function freshBrain(config = {}, now = Date.now) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-sleep-'))
  const brain = createBrain({ dataRoot: dir, now })
  Object.assign(brain.config, config)
  return { dir, brain, done: () => rmSync(dir, { recursive: true, force: true }) }
}

/** 把身体调到「醒了 hours 小时」的状态。 */
function wakeFor(brain, hours) {
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: hours * HOUR })
}

/**
 * 把身体调进「困到快撑不住、但还没熬过头」的窗口：pressure ∈ [1.5, 1.6)。
 * 不能写死 awake 小时数——pressure 里含昼夜偏移，写死会让测试看跑的时刻。
 * @returns {number} 调好后的 pressure
 */
function intoSleepWindow(brain) {
  for (let h = 20; h <= 34; h += 0.25) {
    brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: h * HOUR })
    const p = brain.clock.pressure()
    if (p >= 1.52 && p < 1.58) return p
  }
  throw new Error('找不到「困但没熬过头」的窗口')
}

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 1)) }

const arousalOf = (brain) => emotionArousal(brain.emotion.snapshot().dims)

/** 把唤醒度真推到目标值：单次 apply 封顶 0.25，所以要多推几次（不是反复 feel，就是连着受惊）。 */
function arouse(brain, rounds = 3) {
  for (let i = 0; i < rounds; i++) brain.emotion.apply({ 惊: 0.25, 恐: 0.25 })
  return arousalOf(brain)
}

test('V2：困到撑不住自己就睡了，不用等 deepTidyHour 那个闹钟', async () => {
  const { brain, done } = freshBrain()
  try {
    wakeFor(brain, 2)
    assert.equal(brain.clock.exhausted(), false, '才醒 2 小时：不困')
    assert.equal(await brain.maybeSleep(), null, '不困不睡')

    const pressure = intoSleepWindow(brain)  // 困到快撑不住（没熬过头）
    assert.equal(brain.clock.exhausted(), true, `困到撑不住 pressure=${pressure}`)
    const sleeping = brain.maybeSleep()
    assert.ok(sleeping, '该睡了')
    const r = await sleeping
    await settle()
    assert.ok(r && !r.error, `睡完并整理了：${r && r.error}`)
    assert.ok(r.offline !== undefined, '睡眠整理（回放/定型/REM/搬家）确实跑了')
    // 整理完保持睡着（睡眠债要靠「睡着的时间」偿还；原来这里入睡后立刻醒来，睡着的时间约等于 0，债永远还不掉）。
    // 什么时候醒：睡够了 / 睡满了 / 被叫醒——见 sleep-lasts.test.js；这里只验「困了会去睡」这个驱动逻辑。
    assert.equal(brain.clock.snapshot().asleep, true, '整理完还睡着，睡够了才醒')
    assert.equal(brain.status().sleeping.slept, 1)
  } finally { done() }
})

test('V3：睡完情绪退下去（≥50% 的降幅由 endSleep 保证）', async () => {
  const { brain, done } = freshBrain()
  try {
    brain.feel({ 悲: 0.25, 忧: 0.25 })
    const before = brain.emotion.snapshot().dims.悲
    assert.ok(before > 0, `睡前有情绪 ${before}`)
    intoSleepWindow(brain)
    const r = await brain.maybeSleep()
    assert.ok(r, '睡了')
    await settle()
    const after = brain.emotion.snapshot().dims.悲
    assert.ok(after < before, `睡完情绪降了 ${before} → ${after}`)
    assert.ok(after <= before * 0.5, `降幅 ≥50%：${before} → ${after}`)
  } finally { done() }
})

test('V12：太激动（唤醒度 ≥0.7）先睡不着，但最多挡 1 小时就强制睡', async () => {
  const { brain, done } = freshBrain()
  try {
    const p = intoSleepWindow(brain)                // 困到快撑不住，但没熬过头（熬过头会豁免一切）
    assert.ok(p >= 1.5 && p < 1.6, `在挡睡窗口里 pressure=${p}`)
    const arousal = arouse(brain, 3)                // 惊和恐同时升高
    brain.clock.noteSleepPressure({ arousal, ne: brain.neurochem.level('ne') })
    assert.ok(arousal >= 0.7, `唤醒度 ${arousal} 够高`)
    assert.equal(brain.clock.sleepBlocked(), true, '太激动：睡不着')
    assert.equal(await brain.maybeSleep(), null, '所以这回不睡')

    // 一直激动：挡满 1 小时后照样睡
    const snap = brain.clock.snapshot()
    brain.clock.loadState({ ...snap, blockedSince: Date.now() - 61 * 60e3 })
    assert.equal(brain.clock.sleepBlocked(), false, '挡满 1 小时：不再挡')
    assert.ok(brain.maybeSleep(), '强制睡了')
  } finally { done() }
})

test('V13：挡睡期间 pressure 照涨，不是冻住', async () => {
  const { brain, done } = freshBrain()
  try {
    intoSleepWindow(brain)
    arouse(brain, 3)
    const p0 = brain.clock.pressure()
    brain.clock.noteSleepPressure({ arousal: 0.9, ne: 0.5 })
    assert.equal(brain.clock.sleepBlocked(), true)
    // 过 10 分钟（用 tickAll 推进，不真等）
    const t0 = Date.now()
    await brain.tickAll({ at: t0 + 10 * 60e3 })
    brain.clock.noteSleepPressure({ arousal: 0.9, ne: 0.5 })
    assert.ok(brain.clock.pressure() > p0, `挡着也照涨：${p0} → ${brain.clock.pressure()}`)
  } finally { done() }
})

test('睡醒后不会立刻又睡（冷却期），也不会重入', async () => {
  const { brain, done } = freshBrain()
  try {
    intoSleepWindow(brain)
    const p = brain.maybeSleep()
    assert.ok(p)
    assert.equal(brain.maybeSleep(), null, '正在睡：不重入')
    await p
    await settle()
    assert.equal(brain.maybeSleep(), null, '刚醒：冷却期内不睡')
  } finally { done() }
})

test('deepTidyHour 到点整理，不重入，每个本地日只执行一次', async () => {
  let at = new Date(2026, 11, 10, 3, 59).getTime()
  const { brain, done } = freshBrain({ deepTidyHour: 4 }, () => at)
  try {
    assert.equal(brain.maybeDeepTidy(), null, '03:59 还没到点')
    at += 60e3
    const first = brain.maybeDeepTidy()
    assert.ok(first, '04:00 即使不困也会开始整理')
    assert.equal(brain.maybeDeepTidy(), null, '正在整理时不能再启动')
    assert.ok((await first).reappraised, '无模型时也能完成重评检查')
    assert.equal(asleep(brain), false, '兜底整理完成后醒着')
    at += 30 * 60e3
    assert.equal(brain.maybeDeepTidy(), null, '当天 04:30 不再重复')
    at = new Date(2026, 11, 11, 4, 30).getTime()
    assert.ok((await brain.maybeDeepTidy())?.offline, '次日重新允许整理')
  } finally { done() }
})

test('sleepEnabled 关掉：困死也不睡', async () => {
  const { brain, done } = freshBrain({ sleepEnabled: false })
  try {
    wakeFor(brain, 40)
    assert.equal(brain.clock.exhausted(), true, '确实很困')
    assert.equal(brain.maybeSleep(), null, '但开关关了，不睡')
    assert.equal(brain.maybeDeepTidy(), null)
  } finally { done() }
})

test('tickAll 会自己喂唤醒度和去甲给 clock 算挡睡（不用外部调用）', async () => {
  // 正午排除傍晚清醒区的独立挡睡作用。让身体时钟和感受一起推进。
  let at = new Date(2026, 11, 10, 12).getTime()
  const { brain, done } = freshBrain({}, () => at)
  try {
    intoSleepWindow(brain)
    assert.equal(brain.clock.inWakeZone(), false)
    arouse(brain, 3)
    at += 60e3
    await brain.tickAll()
    const snap = brain.clock.snapshot()
    assert.ok(arousalOf(brain) >= brain.clock.SLEEP_BLOCK.arousalAt)
    assert.equal(snap.sleepBlocked, true, `tickAll 之后自动挡睡（arousal=${arousalOf(brain)}）`)
    assert.equal(snap.asleep, false)
    at += 60e3
    await brain.tickAll()
    await settle()
    assert.ok(arousalOf(brain) < brain.clock.SLEEP_BLOCK.arousalAt)
    assert.equal(brain.clock.sleepBlocked(), false)
    assert.equal(asleep(brain), true)
  } finally { done() }
})
