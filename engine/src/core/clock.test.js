// src/core/clock.test.js
// 身体时钟测试：完整对齐虚穹枢 InnerClock（昼夜 24 点插值 + 睡着状态机 + 急债/慢债双尺度 + 脑力疲劳）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createClock } from './clock.js'

// 用可变时间源，advance 每次步进 1 分钟（≤ MAX_STEP，不算缺席），驱动 clock 累积真实时间
function make(initial = 0) {
  const time = { t: initial }
  const c = createClock({ now: () => time.t })
  function advance(to) {
    while (time.t < to) {
      time.t = Math.min(time.t + 60e3, to)
      c.tick()
    }
    return time.t
  }
  return { time, c, advance }
}

// 时间常量一律写成带 Z 的 UTC 瞬间。
// 不带时区后缀的 `new Date('2026-12-05T02:00:00')` 会被解析成**运行机器的本地时间**：
// 本机是 UTC+8 时刚好等于下面配置的 Asia/Shanghai，测试就假过了；换台 UTC 的机器就全错。
const SHANGHAI = 'Asia/Shanghai'
const at = (utc) => new Date(utc).getTime()

test('身体时钟：昼夜 24 点插值——凌晨最困（正值），傍晚维持清醒区（负值）', () => {
  let t = at('2026-12-04T18:00:00Z')          // = 上海 12-05 02:00
  const night = createClock({ now: () => t, timezone: SHANGHAI })
  assert.ok(night.circadian() > 0, '凌晨 2 点应偏困（正值）')

  t = at('2026-12-05T10:00:00Z')              // = 上海 12-05 18:00
  const evening = createClock({ now: () => t, timezone: SHANGHAI })
  assert.ok(evening.circadian() < 0, '傍晚 18 点应偏清醒（负值，维持清醒区）')
  assert.ok(evening.inWakeZone(), '傍晚应处于难入睡的维持清醒区')
})

test('身体时钟：hour 返回真实几点（带时区，0~24 含分钟）', () => {
  const t = at('2026-12-05T06:30:00Z')        // = 上海 12-05 14:30
  const c = createClock({ now: () => t, timezone: SHANGHAI })
  assert.equal(c.hour(), 14.5, '14:30 应返回 14.5')
  assert.equal(c.hourOf(), 14, 'hourOf 应取整数小时')

  // 换个时区，同一瞬间就是别的钟点：证明 hour() 用的是配置的时区，不是机器时区
  const ny = createClock({ now: () => t, timezone: 'America/New_York' })
  assert.equal(ny.hour(), 1.5, '同一瞬间在纽约是 01:30（UTC-5）')
  const utc = createClock({ now: () => t, timezone: 'UTC' })
  assert.equal(utc.hour(), 6.5, '同一瞬间在 UTC 是 06:30')
})

test('身体时钟：醒着的时间按真实时间累积，长时间没 tick 记缺席（不在场）', () => {
  const { time, c, advance } = make(0)
  advance(60 * 60e3)                    // 在场 1 小时（每分钟一跳）
  assert.equal(c.snapshot().awakeHours, 1, '在场 1 小时应累计 awake=1h')

  time.t += 2 * 3600e3                  // 2 小时没 tick（远超 MAX_STEP 2 分钟）→ 不在场
  c.tick()
  assert.equal(c.snapshot().awakeHours, 1, '缺席的 2 小时不应计入醒着')
  assert.ok(c.snapshot().absentMin > 60, '缺席应累计超过 1 小时')
})

test('身体时钟：醒超过 16 小时就困（tired），困意=压力 pressure', () => {
  const { c, advance } = make(0)
  assert.equal(c.snapshot().tired, false, '刚醒不困')
  advance(20 * 3600e3)                  // 醒 20 小时（> TIRED_AFTER 16h）
  assert.equal(c.tired(), true, '醒 20 小时应困')
  assert.ok(c.pressure() >= 1, '压力应达到困阈值')
})

test('身体时钟：睡着状态机——入睡把熬过头记成急债，睡中慢慢还', () => {
  const { time, c, advance } = make(0)
  advance(20 * 3600e3)                  // 醒 20 小时 → 熬过头 4 小时
  c.fallAsleep()
  const atSleep = c.snapshot()
  assert.equal(atSleep.asleep, true, '入睡后 asleep=true')
  assert.ok(atSleep.debtHours > 0, '熬过头应记成急债')
  assert.ok(atSleep.debtHours <= 48, '急债有上限')

  // 睡 8 小时：先把"正常的醒着时长"还掉（16h×2 恢复），急债还没轮到
  advance(28 * 3600e3)
  assert.equal(c.snapshot().awakeHours, 0, '睡 8 小时应还清醒着攒的困')
  assert.equal(c.snapshot().debtHours, atSleep.debtHours, '熬过头急债要额外睡眠，8 小时不够还')

  // 再睡满 maxHours（12 小时）：熬过头的急债这一觉补回来
  advance(32 * 3600e3)
  assert.ok(c.snapshot().debtHours < atSleep.debtHours, '睡满一觉应还掉急债')

  c.wakeUp()
  assert.equal(c.snapshot().asleep, false, '醒来后 asleep=false')
  assert.equal(time.t, 32 * 3600e3)
})

test('疲劳按真实时间消退，秒级与分钟心跳一致，中途读档保留小量', () => {
  for (const seconds of [1, 60, 120]) {
    const { time, c } = make()
    c.exert(.600125)
    for (let i = 0; i < 1200; i += seconds) {
      time.t += seconds * 1000
      c.tick()
      if (i === 600) c.loadState(JSON.parse(JSON.stringify(c.state())))
    }
    assert.ok(Math.abs(c.state().strain - .3000625) < 1e-10)
    assert.equal(c.snapshot().strain, .3)
    assert.equal(c.snapshot().fatigue, .3)
  }
})

test('身体时钟：脑力疲劳——费脑子攒，歇着退，睡着退得快', () => {
  const { c, advance } = make(0)
  c.exert(0.3)
  c.exert(0.3)
  assert.ok(c.snapshot().strain > 0.5, '费脑子应累积疲劳')

  advance(40 * 60e3)                    // 歇 40 分钟（两个 restHalfMinutes）
  const rested = c.snapshot().strain
  assert.ok(rested < 0.5, `歇 40 分钟疲劳应下降，实际 ${rested}`)

  c.exert(0.5)                          // 再攒点
  const beforeSleep = c.snapshot().strain
  c.fallAsleep()
  advance(40 * 60e3 + 10 * 60e3)        // 睡 10 分钟
  assert.ok(c.snapshot().strain < beforeSleep, '睡着时疲劳退得更快')
})

test('身体时钟：慢债——急债久拖沉成慢债，慢慢还（几晚才退）', () => {
  const { c, advance } = make(0)
  let cursor = 0
  for (let day = 0; day < 4; day++) {
    cursor += 20 * 3600e3
    advance(cursor)                     // 熬到 20 小时
    c.fallAsleep()
    cursor += 8 * 3600e3
    advance(cursor)                     // 睡 8 小时（不够还，急债拖着）
    c.wakeUp()
  }
  assert.ok(c.snapshot().slowHours > 0, '连续缺觉应累积慢债')
})

test('身体时钟：快照含完整时间感知字段（hour/circadian/tired/gapHours/…）', () => {
  const { c } = make(0)
  c.meet()
  const s = c.snapshot()
  for (const k of ['hour', 'circadian', 'tired', 'gapHours', 'debt', 'slow', 'strain', 'absentMin', 'asleep', 'pressure', 'load']) {
    assert.ok(k in s, `快照应含 ${k}`)
  }
})

test('身体时钟：gap 感知——长时间没见 gapHours 变大，见面后归零', () => {
  const { time, c } = make(0)
  c.meet()
  assert.equal(c.gapHours(), 0, '刚见面 gap=0')
  time.t = 5 * 3600e3
  assert.ok(Math.abs(c.gapHours() - 5) < 0.01, `gap 应约 5 小时，实际 ${c.gapHours()}`)
  c.meet()
  assert.equal(c.gapHours(), 0, '再见面 gap 归零')
})

test('身体时钟：loadState 崩溃恢复——awake/debt/slow/strain/asleep 都能写回', () => {
  const { c, advance } = make(0)
  advance(10 * 3600e3)
  c.exert(0.4)
  const saved = c.snapshot()

  const c2 = createClock({ now: () => 0 })
  c2.loadState(saved)
  const s = c2.snapshot()
  assert.equal(s.awakeHours, saved.awakeHours, 'awake 应写回')
  assert.equal(s.debtHours, saved.debtHours, 'debt 应写回')
  assert.equal(s.slowHours, saved.slowHours, 'slow 应写回')
  assert.equal(s.strain, saved.strain, 'strain 应写回')
})

// ---- 挡睡（规格 v1.3 §3.1）：困了却睡不着，最多挡 1 小时 ----

/** 造一个已醒 awakeHours 小时的 clock，时间定在 utc 那一刻。 */
function clockAsleepReady(utc, awakeHours) {
  const t = at(utc)
  const c = createClock({ now: () => t, timezone: SHANGHAI })
  c.loadState({ awakeMs: awakeHours * 3600e3 })
  return c
}

test('挡睡：还没困到程度就不谈挡不挡', () => {
  const c = clockAsleepReady('2026-12-05T10:00:00Z', 2)   // 上海 18:00，才醒 2 小时
  assert.ok(c.pressure() < 1.5, `pressure=${c.pressure()}`)
  assert.equal(c.sleepyEnough(), false)
  c.noteSleepPressure({ arousal: 0.99, ne: 0.99 })        // 就算很激动也不挡：还不困
  assert.equal(c.sleepBlocked(), false)
  assert.equal(c.exhausted(), false, '没困到不算撑不住')
  assert.equal(c.blockedMinutes(), 0)
})

test('挡睡：困了但没有挡的理由 → 能睡（exhausted）', () => {
  const c = clockAsleepReady('2026-12-05T04:00:00Z', 26)  // 上海 12:00，醒 26 小时
  assert.ok(c.pressure() >= 1.5 && c.pressure() < 1.6, `pressure=${c.pressure()}`)
  assert.equal(c.inWakeZone(), false, '中午不在维持清醒区')
  c.noteSleepPressure({ arousal: 0.2, ne: 0.4 })
  assert.equal(c.sleepBlocked(), false)
  assert.equal(c.exhausted(), true, '困了、不激动、不在清醒区：能睡')
})

test('挡睡：太激动（唤醒度 ≥0.7）睡不着', () => {
  const c = clockAsleepReady('2026-12-05T04:00:00Z', 26)
  c.noteSleepPressure({ arousal: 0.7, ne: 0.4 })
  assert.equal(c.sleepBlocked(), true)
  assert.equal(c.exhausted(), false, '困但不能睡')
  assert.equal(c.blockedMinutes(), 0, '刚开始挡')
})

test('挡睡：去甲肾上腺素 ≥0.8 也睡不着（和虚穹枢 CHEM.neOverload 一致）', () => {
  const c = clockAsleepReady('2026-12-05T04:00:00Z', 26)
  c.noteSleepPressure({ arousal: 0.2, ne: 0.8 })
  assert.equal(c.sleepBlocked(), true)
  c.noteSleepPressure({ arousal: 0.2, ne: 0.79 })
  assert.equal(c.sleepBlocked(), false, '差一点就不挡')
})

test('挡睡：傍晚最清醒那段，困意没到很高就睡不着（wakeZone）', () => {
  const c = clockAsleepReady('2026-12-05T10:00:00Z', 28)  // 上海 18:00，醒 28 小时
  assert.ok(c.inWakeZone(), '18 点在维持清醒区')
  assert.ok(c.pressure() >= 1.5 && c.pressure() < 1.6, `pressure=${c.pressure()}`)
  c.noteSleepPressure({ arousal: 0.1, ne: 0.3 })          // 一点都不激动
  assert.equal(c.sleepBlocked(), true, '但就是清醒区，睡不着')
})

test('挡睡限时 1 小时：挡满就强制睡，不和它耗（V12）', () => {
  const t = at('2026-12-05T04:00:00Z')           // 上海 12:00，circadian=-0.08
  const c = createClock({ now: () => t, timezone: SHANGHAI })
  c.loadState({ awakeMs: 26 * 3600e3 })          // pressure≈1.545，在 [1.5,1.6) 挡睡窗口
  c.noteSleepPressure({ arousal: 0.9, ne: 0.5 })
  assert.equal(c.sleepBlocked(), true, '刚开始：挡着')

  // 直接改 blockedSince 到「挡了 59 分钟」——不靠 tick 推进，因为 tick 会涨 awake，
  // 59 分钟就够把 pressure 从 1.545 推到 1.6 以上，误触发「熬过头豁免」，测不到限时。
  c.loadState({ ...c.snapshot(), blockedSince: t - 59 * 60e3 })
  assert.equal(c.sleepBlocked(), true, '59 分钟：还在挡')
  assert.ok(c.blockedMinutes() >= 59, `挡了 ${c.blockedMinutes()} 分钟`)

  // 挡了 61 分钟：超过 1 小时，强制睡
  c.loadState({ ...c.snapshot(), blockedSince: t - 61 * 60e3 })
  assert.equal(c.sleepBlocked(), false, '挡满 1 小时：不再挡，强制睡')
  assert.equal(c.exhausted(), true, '撑不住了')
  assert.ok(c.pressure() < 1.6, `pressure=${c.pressure()} 还没熬过头，确实是「限时」起的作用，不是熬过头豁免`)
})

test('挡睡：困过头（pressure ≥1.6）什么都不挡（熬过头豁免）', () => {
  const c = clockAsleepReady('2026-12-04T18:00:00Z', 28)  // 上海 02:00，凌晨最困
  assert.ok(c.pressure() >= 1.6, `pressure=${c.pressure()}`)
  c.noteSleepPressure({ arousal: 0.99, ne: 0.99 })        // 再激动也没用
  assert.equal(c.sleepBlocked(), false)
  assert.equal(c.exhausted(), true, '熬到这个程度：照样睡')
})

test('挡睡期间压力照涨（不是冻住）——越熬越困，挡不住', () => {
  const time = { t: at('2026-12-05T04:00:00Z') }
  const c = createClock({ now: () => time.t, timezone: SHANGHAI })
  c.loadState({ awakeMs: 26 * 3600e3 })
  const p0 = c.pressure()
  for (let i = 0; i < 6; i++) { time.t += 10 * 60e3; c.tick(); c.noteSleepPressure({ arousal: 0.9, ne: 0.5 }) }
  assert.ok(c.pressure() > p0, `压力从 ${p0} 涨到 ${c.pressure()}`)
})

test('挡睡：睡着了就不记；醒了重新算；挡的理由消失也清空', () => {
  const c = clockAsleepReady('2026-12-05T04:00:00Z', 26)
  c.noteSleepPressure({ arousal: 0.9 })
  assert.ok(c.snapshot().blockedSince !== null)
  c.noteSleepPressure({ arousal: 0.1 })                   // 不激动了
  assert.equal(c.snapshot().blockedSince, null, '理由没了就清空')
  c.noteSleepPressure({ arousal: 0.9 })
  c.fallAsleep()
  c.noteSleepPressure({ arousal: 0.9 })
  assert.equal(c.snapshot().blockedSince, null, '睡着了不算挡')
  assert.equal(c.sleepBlocked(), false)
})

test('挡睡状态进快照、能恢复（崩溃后接着算，不重新开始熬）', () => {
  const time = { t: at('2026-12-05T04:00:00Z') }
  const c = createClock({ now: () => time.t, timezone: SHANGHAI })
  c.loadState({ awakeMs: 26 * 3600e3 })
  c.noteSleepPressure({ arousal: 0.9 })
  time.t += 30 * 60e3
  c.tick()
  c.noteSleepPressure({ arousal: 0.9 })
  const snap = c.snapshot()
  assert.equal(snap.sleepBlocked, true)
  assert.ok(snap.blockedMinutes >= 30, `快照里记着挡住了 ${snap.blockedMinutes} 分钟`)

  const time2 = { t: time.t }
  const restored = createClock({ now: () => time2.t, timezone: SHANGHAI })
  restored.loadState(JSON.parse(JSON.stringify(snap)))
  assert.equal(restored.snapshot().sleepBlocked, true, '恢复后还在挡')
  assert.ok(restored.blockedMinutes() >= 30, '接着算，不是从零开始')
  time2.t += 31 * 60e3                                    // 累计超过 1 小时
  restored.tick()
  assert.equal(restored.sleepBlocked(), false, '过了 1 小时照样强制睡')
})

test('挡睡：tireless（免困模式）什么都不挡', () => {
  const t = at('2026-12-05T04:00:00Z')
  const c = createClock({ now: () => t, timezone: SHANGHAI, tireless: true })
  c.loadState({ awakeMs: 40 * 3600e3 })
  c.noteSleepPressure({ arousal: 0.99, ne: 0.99 })
  assert.equal(c.sleepyEnough(), false)
  assert.equal(c.sleepBlocked(), false)
  assert.equal(c.exhausted(), false)
})

test('挡睡：恢复快照时 blockedSince 为 null 不能被当成 0（否则会永远挡满）', () => {
  const c = clockAsleepReady('2026-12-05T04:00:00Z', 26)
  const snap = c.snapshot()
  assert.equal(snap.blockedSince, null, '本来没挡')
  const restored = createClock({ now: () => at('2026-12-05T04:00:00Z'), timezone: SHANGHAI })
  restored.loadState(JSON.parse(JSON.stringify(snap)))   // snapshot 里 blockedSince 是 null
  assert.equal(restored.snapshot().blockedSince, null, '恢复后仍是 null，不是 0')
  assert.equal(restored.blockedMinutes(), 0, '不是三千万分钟')
  restored.noteSleepPressure({ arousal: 0.9 })
  assert.equal(restored.sleepBlocked(), true, '现在开始挡，而且是正常的 1 小时内')
})

test('身体时钟：入睡清空醒着时长，睡醒从 0 重新计算，困意曲线不变', () => {
  const time = { t: at('2026-12-05T04:00:00Z') }           // 上海 12:00
  const c = createClock({ now: () => time.t, timezone: SHANGHAI })
  const advance = (to) => {
    while (time.t < to) {
      time.t = Math.min(time.t + 60e3, to)
      c.tick()
    }
  }
  const t0 = time.t
  advance(t0 + 16 * 3600e3)                                // 清醒 16 小时
  assert.equal(c.snapshot().awakeHours, 16)
  const pBefore = c.pressure()

  c.fallAsleep()
  const atSleep = c.snapshot()
  assert.equal(atSleep.asleep, true)
  assert.equal(atSleep.awakeHours, 0, '入睡后醒着时长应立即清零')
  assert.equal(atSleep.awakeMs, 0)
  assert.equal(c.awakeHours(), 0)
  assert.ok(Math.abs(c.pressure() - pBefore) < 1e-9, `入睡瞬间困意不应变化：${pBefore} → ${c.pressure()}`)

  // 睡 2 小时：醒着时长保持 0，但困意按 SLEEP.recovery=2 消掉 4 小时清醒压力
  advance(t0 + 18 * 3600e3)
  assert.equal(c.snapshot().awakeHours, 0, '睡着期间醒着时长保持 0')
  assert.ok(c.pressure() < pBefore, `睡 2 小时困意应下降：${pBefore} → ${c.pressure()}`)
  assert.equal(c.restedEnough(), false, '只睡 2 小时远未睡够')

  const pAtWake = c.pressure()
  const dAtWake = pAtWake - c.circadian()
  c.wakeUp()
  assert.equal(c.snapshot().asleep, false)
  assert.equal(c.snapshot().awakeHours, 0, '刚睡醒时醒着时长应为 0')
  assert.equal(c.snapshot().awakeMs, 0)
  assert.ok(Math.abs(c.pressure() - pAtWake) < 1e-9, `叫醒瞬间困意保留：${pAtWake} → ${c.pressure()}`)

  // 醒来后再清醒 1.5 小时：醒着时长从 0 累计到 1.5，去除昼夜偏移（06:00→07:30 退困）后的清醒压力精确增加 1.5/16
  advance(t0 + 19.5 * 3600e3)
  assert.equal(c.snapshot().awakeHours, 1.5, '睡醒后 1.5 小时 awakeHours 应为 1.5')
  assert.equal(c.awakeHours(), 1.5)
  const dAfter = c.pressure() - c.circadian()
  assert.ok(Math.abs(dAfter - (dAtWake + 1.5 / 16)) < 1e-6, `醒后清醒压力增量应保持原算法：${dAtWake} → ${dAfter}`)
})

test('身体时钟：state/loadState 分别恢复 awake 与 sleepDrive，兼容旧版睡着快照', () => {
  const time = { t: at('2026-12-05T04:00:00Z') }           // 上海 12:00
  const c = createClock({ now: () => time.t, timezone: SHANGHAI })
  const advance = (to) => {
    while (time.t < to) {
      time.t = Math.min(time.t + 60e3, to)
      c.tick()
    }
  }
  const t0 = time.t
  advance(t0 + 16 * 3600e3)
  c.fallAsleep()
  advance(t0 + 18 * 3600e3)                                // 睡 2 小时

  // 睡着中途保存并恢复
  const sleepingSaved = JSON.parse(JSON.stringify(c.state()))
  const cSleeping = createClock({ now: () => time.t, timezone: SHANGHAI })
  cSleeping.loadState(sleepingSaved)
  assert.equal(cSleeping.snapshot().asleep, true)
  assert.equal(cSleeping.snapshot().awakeHours, 0)
  assert.ok(Math.abs(cSleeping.pressure() - c.pressure()) < 1e-9, '睡着恢复后困意应与原时钟一致')

  // 叫醒后再醒 1 小时保存并恢复：不能把 sleepDrive 误重置成 1 小时
  c.wakeUp()
  advance(t0 + 19 * 3600e3)
  const awakeSaved = JSON.parse(JSON.stringify(c.state()))
  const cAwake = createClock({ now: () => time.t, timezone: SHANGHAI })
  cAwake.loadState(awakeSaved)
  assert.equal(cAwake.snapshot().asleep, false)
  assert.equal(cAwake.snapshot().awakeHours, 1)
  assert.ok(Math.abs(cAwake.pressure() - c.pressure()) < 1e-9, '醒后恢复不应丢掉未还完的困意压力')

  // 兼容旧版睡着快照（无 sleepDriveMs）
  const legacy = createClock({ now: () => time.t, timezone: SHANGHAI })
  legacy.loadState({ asleep: true, awakeMs: 12 * 3600e3, debtMs: 0, slowMs: 0 })
  assert.equal(legacy.snapshot().asleep, true)
  assert.equal(legacy.snapshot().awakeHours, 0, '旧版睡着快照恢复后醒着时长也应为 0')
  assert.equal(legacy.snapshot().awakeMs, 0)
  assert.equal(legacy.restedEnough(), false, '旧版睡着快照里的 12h 压力仍应保留在困意里')
})
