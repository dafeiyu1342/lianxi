// src/core/clock.js
// 身体时钟 —— 完整对齐虚穹枢 InnerClock（clock.js 的语义逐条移植）。
//
// 和用户活在同一个时间里：几点就是真实的几点，一小时就是真实的一小时。
// 程序关着的那段，它不在场：不算醒着，也不算睡着。
//
// 移植的机制（对应虚穹枢 clock.js 常量/方法）：
//   - MAX_STEP：两次心跳隔得比这久 = 程序关了/电脑睡了，这段不在场（running=0，不攒醒着时长）
//   - CIRCADIAN.byHour：每个整点的「困意偏移」24 点插值（正值=更困）；wakeZone 维持清醒区（难入睡）
//   - SLEEP.recovery：睡一小时消两小时醒着攒的困；pressure 退到 wakeAt 以下自然醒，最多 maxHours
//   - DEBT：急债（熬过头部分，睡一整觉能还）+ 慢债（急债久拖沉下，几晚才退）；补一觉补不回连着几天的缺觉
//   - STRAIN：脑力疲劳 0~1，费脑子攒，歇/睡慢慢退；让人累，不让人困
//   - pressure()/load()/tired()/restedEnough()/inWakeZone() 全套
//
// 与虚穹枢的差异（接口层，非机制层）：
//   - tick() 用注入的 now() 绝对时间戳驱动（等价原版 tick(now)），dtMin 参数保留但不用于 awake 累积
//   - 额外暴露 meet()/gapHours()/hourOf()/awakeHours()/snapshot()/loadState()（Lianxi 时间感知 + 崩溃恢复）
//   - awake（对外展示的醒着时长）与 sleepDrive（困意里的清醒压力）分离：入睡即清零 awake，睡醒从 0 重计，困意算法不变

import { focusOf } from '../self/self.js'
import { hourIn } from './tz.js'

const MINUTE = 60e3
const HOUR = 3600e3
const MAX_STEP = 2 * MINUTE        // 两次心跳隔得比这久，说明程序关了，这段不在场
const TIRED_AFTER = 16 * HOUR      // 醒着这么久就困了

// 昼夜（过程 C）：凌晨四五点最困；午饭后小低谷；傍晚到睡前两三个小时最清醒（维持清醒区）。
// 每个整点的困意偏移，单位和睡意相同，中间按分钟插值。
const CIRCADIAN = {
  byHour: [0.1, 0.15, 0.2, 0.24, 0.25, 0.25, 0.2, 0.1, 0, -0.08, -0.12, -0.12, -0.08, -0.02, 0.02, -0.02, -0.1, -0.16, -0.2, -0.25, -0.25, -0.2, -0.08, 0.02],
  wakeZone: -0.18, // 比这还清醒的时段，困意没到很高就睡不着
}

// 睡觉：睡一小时消掉两小时醒着攒的困（16 小时要睡 8 小时）；困意退到 wakeAt 以下自然醒，最多睡 maxHours
const SLEEP = { recovery: 2, wakeAt: 0.15, maxHours: 12 }

// 欠的觉两个时间尺度：熬过头先记急债，睡一整觉能还上；急债久拖沉成慢债（几天积，几晚退）
const DEBT = { payRate: 1, max: 2 * TIRED_AFTER, slowBuildDays: 3, slowRepayDays: 2, slowWeight: 0.5 }

// 脑力疲劳 0~1：费脑子攒，歇着慢慢退，睡着退得快。让人累，不让人困
const STRAIN = { restHalfMinutes: 20, asleepHalfMinutes: 5, weight: 0.6 }

// 挡睡（规格 v1.3 §3.1）：困到 worst 之后，
//   太激动（唤醒度）或去甲太高，或正处在傍晚最清醒那段 → 一时睡不着；
//   但熬过头（pressure ≥ overTired）什么都不挡；而且最多挡 maxBlockedHours，到点强制睡。
//   注：companion-core 用 worst+0.3=1.8 被判「豁免太高」（失眠病根），鲢汐用 worst+0.1。
//   挡睡期间 pressure 照涨（这本来就是它的作用：越熬越困）。
const SLEEP_BLOCK = { worst: 1.5, overTired: 1.6, arousalAt: 0.7, neAt: 0.8, maxBlockedHours: 1 }

export function createClock({ now = Date.now, timezone = null, tireless = false } = {}) {
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null
  const started = now()
  let lived = 0     // 实际在场了多久（ms）
  let awake = 0     // 本次睡醒后，连续醒着过了多久（ms）；入睡即清空为 0，睡醒从 0 重新计时
  let sleepDrive = 0 // 困意里的清醒压力累积（ms）；完全沿用原 awake 的困意与睡眠债算法
  let debt = 0      // 欠的觉·急债（ms）
  let slow = 0      // 欠的觉·慢债（ms）
  let strain = 0    // 脑力疲劳 0~1
  let last = now()  // 上次心跳的真实时间
  let lastMono = Math.trunc(performance.now())
  let seenMono = lastMono
  let asleep = false
  let blockedSince = null // 困了却被挡着睡的起点（毫秒）；没被挡就是 null（规格 v1.3 §3.1，进快照）
  let lastSeen = now()  // 上次和用户对话的时间（gap 时间感知，Lianxi 扩展）
  let absentMin = 0     // 累计不在场（分钟，Lianxi 扩展）

  // 同一拍内反复读取只换算一次。按原始毫秒和当前时区匹配，不推算下一分钟或夏令时。
  let lastHour
  /** 现在几点（0~24，带分钟）：真实的几点。 */
  function hour() {
    const tz = resolveTimezone()
    const at = now()
    if (tz) {
      if (lastHour && lastHour.at === at && lastHour.zone === tz) return lastHour.value
      const value = hourIn(at, tz)
      lastHour = { at, zone: tz, value }
      return value
    }
    const d = new Date(at)
    return d.getHours() + d.getMinutes() / 60
  }

  /** 整数小时（0~23），brain 深度整理时刻判定用。 */
  function hourOf() {
    return Math.floor(hour()) % 24
  }

  /** 昼夜带来的困意偏移（正值=更困）。 */
  function circadian() {
    const h = hour()
    const i = Math.floor(h) % 24
    const k = h - Math.floor(h)
    return CIRCADIAN.byHour[i] * (1 - k) + CIRCADIAN.byHour[(i + 1) % 24] * k
  }

  /** 正处在傍晚那段最清醒、难入睡的时候。 */
  function inWakeZone() {
    return circadian() <= CIRCADIAN.wakeZone
  }

  /** 睡意：醒了多久 + 欠的觉（急债 + 一部分慢债）/ 该困的时长，再加昼夜。1 就是困了。 */
  function pressure() {
    if (tireless) return 0
    return Math.max(0, (sleepDrive + debt + DEBT.slowWeight * slow) / TIRED_AFTER + circadian())
  }

  function tired() {
    return pressure() >= 1
  }

  /** 累：困意加上脑力疲劳。决定注意力和精神，不决定什么时候睡。 */
  function load() {
    if (tireless) return 0
    return pressure() + STRAIN.weight * strain
  }

  /** 睡够了：困意退下去，自己会醒。 */
  function restedEnough() {
    return pressure() < SLEEP.wakeAt
  }

  /**
   * 此刻困了没有（到该睡的程度）。够困才有资格谈「被挡住」。
   * @returns {boolean}
   */
  function sleepyEnough() {
    return !tireless && pressure() >= SLEEP_BLOCK.worst
  }

  /**
   * 此刻是不是「困了却睡不着」（规格 v1.3 §3.1）。纯读，不改状态：挡睡的计时由 tick 维护。
   * 挡的四条：太激动、去甲太高、正在傍晚最清醒那段、以及困过头之后不再挡（豁免）。
   * 挡住超过 maxBlockedHours 也返回 false —— 到点强制睡，不许一直熬。
   * @returns {boolean}
   */
  function sleepBlocked() {
    if (!sleepyEnough()) return false
    if (pressure() >= SLEEP_BLOCK.overTired) return false   // 熬过头：什么都不挡
    if (blockedSince === null) return false                 // 现在没有挡的理由
    return now() - blockedSince < SLEEP_BLOCK.maxBlockedHours * HOUR
  }

  /** 困到该睡了、而且没被挡住：这就是「撑不住了，可以睡」。 */
  function exhausted() {
    return sleepyEnough() && !sleepBlocked()
  }

  /** 被挡着睡了多久（分钟）。没被挡是 0。 */
  function blockedMinutes() {
    return blockedSince === null ? 0 : Math.max(0, (now() - blockedSince) / MINUTE)
  }

  /**
   * 每跳一次更新挡睡计时（由 brain 在 tick 后传入此刻的唤醒度和去甲水平；clock 自己算不出来）。
   * 状态机很简单：还困着、又有挡的理由 → 记下起点；否则清空。
   * 挡满 maxBlockedHours 之后仍然记着起点（好让 blockedMinutes 能报告「挡了多久」），但 sleepBlocked() 不再挡。
   * @param {{ arousal?: number, ne?: number }} [state] 唤醒度 0~1、去甲 0~1
   */
  function noteSleepPressure({ arousal = null, ne = null } = {}) {
    if (asleep || tireless) { blockedSince = null; return }
    if (!sleepyEnough()) { blockedSince = null; return }
    if (pressure() >= SLEEP_BLOCK.overTired) { blockedSince = null; return }   // 熬过头：豁免
    const aroused = (arousal !== null && Number(arousal) >= SLEEP_BLOCK.arousalAt)
      || (ne !== null && Number(ne) >= SLEEP_BLOCK.neAt)
    if (!aroused && !inWakeZone()) { blockedSince = null; return }
    if (blockedSince === null) blockedSince = now()
  }

  /** 注意力（前额叶）：累了最先不灵——困意 + 脑力疲劳到一半开始掉，最差时只剩一半。 */
  function focus() {
    return focusOf(load())
  }

  /** 醒了多久（小时）。 */
  function awakeHours() {
    return awake / HOUR
  }

  /** 距离上次见面多久（小时）。 */
  function gapHours() {
    const elapsed = now === Date.now ? Math.trunc(performance.now()) - seenMono : 0
    return Math.max(elapsed, now() - lastSeen) / HOUR
  }

  /** 见面了：重置 gap 感知。 */
  function meet() {
    lastSeen = now()
    seenMono = Math.trunc(performance.now())
  }

  function tick() {
    const t = now()
    const mono = Math.trunc(performance.now())
    // 不重复计入已走过的区间。默认时钟倒拨时以进程单调时间继续累计。
    const step = t >= last ? t - last : now === Date.now ? mono - lastMono : 0
    last += step
    lastMono = mono
    // 超过 MAX_STEP 的部分不在场：不算醒着，也不算睡着（程序关了/电脑睡了）
    const running = step > 0 && step <= MAX_STEP ? step : 0
    if (step > MAX_STEP) absentMin += (step - MAX_STEP) / MINUTE
    lived += running

    if (tireless) {
      // 没开精力与困意：不攒困、不累
    } else if (!asleep) {
      awake += running
      sleepDrive += running
    } else {
      // 睡着：醒着时长保持 0；先消醒着攒的困（sleepDrive），消完了再慢慢还欠的觉
      let pay = running * SLEEP.recovery
      const fromDrive = Math.min(sleepDrive, pay)
      sleepDrive -= fromDrive
      pay -= fromDrive
      if (pay > 0) debt = Math.max(0, debt - (pay / SLEEP.recovery) * DEBT.payRate)
    }

    // 慢债慢慢跟着急债走：急债高时积起来，急债还清后慢慢退
    if (running && !tireless) {
      const target = debt + Math.max(0, sleepDrive - TIRED_AFTER)
      const days = target > slow ? DEBT.slowBuildDays : DEBT.slowRepayDays
      slow = Math.max(0, slow + (target - slow) * (1 - Math.exp(-running / (days * 24 * HOUR))))
    }

    // 脑力疲劳慢慢退，睡着时退得快
    if (running && strain) {
      const half = (asleep ? STRAIN.asleepHalfMinutes : STRAIN.restHalfMinutes) * MINUTE
      // 秒级心跳的单步变化可能小于 0.0005。舍入只用于展示，否则疲劳会一直卡住。
      strain *= 0.5 ** (running / half)
    }
    return snapshot()
  }

  /** 费了一点脑子。 */
  function exert(amount) {
    if (amount > 0 && !tireless) strain = Math.min(1, strain + amount)
  }

  /** 睡着了：熬过头的那部分记成急债，醒着的时长直接清空。 */
  function fallAsleep() {
    tick()
    const overtime = Math.max(0, sleepDrive - TIRED_AFTER)
    debt = Math.min(DEBT.max, debt + overtime)
    sleepDrive -= overtime
    awake = 0
    asleep = true
  }

  /** 睡醒了：从这一刻起，醒着的时长从 0 重新开始计算。 */
  function wakeUp() {
    tick()
    asleep = false
    awake = 0
  }

  function snapshot() {
    return {
      hour: round3(hour()),
      circadian: round3(circadian()),
      tired: tired(),
      sleepiness: round3(pressure()),
      pressure: round3(pressure()),
      load: round3(load()),
      focus: focus(),            // 注意力（前额叶）：累了最先不灵
      strain: round3(strain),
      fatigue: round3(strain),   // 旧名，保留兼容
      debt: round1(debt / HOUR),          // 急债（小时）
      debtHours: round1(debt / HOUR),
      debtMs: Math.round(debt),
      slow: round1(slow / HOUR),          // 慢债（小时）
      slowHours: round1(slow / HOUR),
      slowMs: Math.round(slow),
      absentMin,
      awakeHours: round1(awake / HOUR),
      awakeMs: Math.round(awake),
      gapHours: round1(gapHours()),
      asleep,
      livedHours: round1(lived / HOUR),
      livedMs: Math.round(lived),
      inWakeZone: inWakeZone(),
      restedEnough: restedEnough(),
      sleepBlocked: sleepBlocked(),        // 困了却睡不着（挡睡中）
      blockedSince,                        // 挡睡的起点（毫秒）；进快照，崩溃恢复后接着算
      blockedMinutes: round1(blockedMinutes()),
    }
  }

  function state() {
    // 回滚或恢复后无聊和投入程度仍以最近一次成功来往为准。
    // sleepDriveMs 保存困意里的清醒压力分量，与入睡即清零的 awakeMs 分开落盘。
    return { ...snapshot(), strain, fatigue: strain, lastSeen, sleepDriveMs: sleepDrive, awakeMs: awake }
  }

  function loadState(s) {
    if (!s) return snapshot()
    asleep = !!s.asleep
    const loadedAwakeMs = finiteNumber(s.awakeMs)
    const loadedAwakeHours = finiteNumber(s.awakeHours)
    const loadedAwake = loadedAwakeMs !== null
      ? Math.max(0, loadedAwakeMs)
      : (loadedAwakeHours !== null ? Math.max(0, loadedAwakeHours) * HOUR : null)
    const loadedDriveMs = finiteNumber(s.sleepDriveMs)
    if (loadedDriveMs !== null) {
      sleepDrive = Math.max(0, loadedDriveMs)
      if (asleep) awake = 0
      else if (loadedAwake !== null) awake = loadedAwake
    } else if (loadedAwake !== null) {
      // 兼容旧版快照与只通过 awakeMs/awakeHours 设定困意的测试
      sleepDrive = loadedAwake
      awake = asleep ? 0 : loadedAwake
    } else if (asleep) {
      awake = 0
    }
    const loadedDebtMs = finiteNumber(s.debtMs)
    const loadedDebtHours = finiteNumber(s.debtHours)
    if (loadedDebtMs !== null) debt = Math.max(0, loadedDebtMs)
    else if (loadedDebtHours !== null) debt = Math.max(0, loadedDebtHours) * HOUR
    const loadedSlowMs = finiteNumber(s.slowMs)
    const loadedSlowHours = finiteNumber(s.slowHours)
    if (loadedSlowMs !== null) slow = Math.max(0, loadedSlowMs)
    else if (loadedSlowHours !== null) slow = Math.max(0, loadedSlowHours) * HOUR
    const loadedLivedMs = finiteNumber(s.livedMs)
    const loadedLivedHours = finiteNumber(s.livedHours)
    if (loadedLivedMs !== null) lived = Math.max(0, loadedLivedMs)
    else if (loadedLivedHours !== null) lived = Math.max(0, loadedLivedHours) * HOUR
    strain = clamp(Number(s.strain ?? s.fatigue) || 0, 0, 1)
    absentMin = Math.max(0, Number(s.absentMin) || 0)
    // 注意 null 不能走 Number()：Number(null) === 0，会被当成「1970 年就开始挡」，从此永远挡满
    const loadedBlocked = finiteNumber(s.blockedSince)
    blockedSince = loadedBlocked !== null ? loadedBlocked : null
    const loadedLastSeen = finiteNumber(s.lastSeen)
    if (loadedLastSeen !== null && loadedLastSeen !== lastSeen) {
      lastSeen = loadedLastSeen
      seenMono = Math.trunc(performance.now())
    }
    const loadedLast = finiteNumber(s.last)
    if (loadedLast !== null) last = loadedLast
    return snapshot()
  }

  return {
    hour, hourOf, circadian, inWakeZone, pressure, tired, load, focus, restedEnough,
    sleepyEnough, sleepBlocked, exhausted, blockedMinutes, noteSleepPressure,
    awakeHours, gapHours, meet, tick, exert, fallAsleep, wakeUp, snapshot, state, loadState,
    SLEEP_BLOCK, SLEEP,
  }
}

function finiteNumber(v) {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
function round1(v) {
  return Math.round(v * 10) / 10
}
function round3(v) {
  return Math.round(v * 1000) / 1000
}
