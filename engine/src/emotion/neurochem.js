// src/emotion/neurochem.js
// 神经化学系统 —— 4 快递质 + 2 慢激素，各自独立的动力学。
//
// 快递质（突触层，快，几小时半衰期）：
//   da 多巴胺、ne 去甲肾上腺素、ach 乙酰胆碱、ht 血清素
// 慢激素（体液层，慢，几天半衰期）：
//   cortisol 皮质醇、oxytocin 催产素
//
// 关键：递质 ≠ 激素，快慢分层，计算方式不同（用户明确要求）。
// 肾上腺素并入去甲肾上腺素（项目约定结论）。
//
// 受体适应跟随近期浓度，恢复速度独立于浓度。事件脉冲还要考虑短期的同向重复。
// 一直偏高，受体就下调——同样的浓度感受到的少了（耐受）；一直偏低则反过来变敏感。
// 所以真正起作用的是「比最近高了多少」，持续的高位慢慢就不算高了：
//   raw   浓度（按半衰期回到基线）
//   tone  受体这会儿适应到的水平（跟着浓度走，和浓度回落同速，有闭式解）
//   level 感受到的水平 = raw − (tone − base) × 适应程度；其他规则都看这个

export const TRANSMITTERS = {
  da:  { name: '多巴胺',   halfHours: 2,  base: 0.5, min: 0, max: 1 },
  ne:  { name: '去甲肾上腺素', halfHours: 1, base: 0.5, min: 0, max: 1 },
  ach: { name: '乙酰胆碱', halfHours: 12, base: 0.5, min: 0, max: 1 },
  ht:  { name: '血清素',   halfHours: 48, base: 0.5, min: 0, max: 1 },
}

export const HORMONES = {
  cortisol: { name: '皮质醇', halfHours: 12, base: 0.2, min: 0, max: 1 },
  oxytocin: { name: '催产素', halfHours: 24, base: 0.3, min: 0, max: 1 },
}

export const CHEM_NAMES = { ...TRANSMITTERS, ...HORMONES }

const MAX_DELTA = 0.25
const base0 = 0.5
// 角色模拟参数。toneHours 是受体追随的半衰期，restMinutes 是重复刺激影响减半的时间。
// dose 决定短期内同向刺激多快变弱，正负方向分别记录，转折不沿用上一方向的折扣。
const RESPONSE = {
  da:       { toneHours: 3,  restMinutes: 10, dose: .32 },
  ne:       { toneHours: 1.5, restMinutes: 15, dose: .26 },
  ach:      { toneHours: 6,  restMinutes: 30, dose: .22 },
  ht:       { toneHours: 24, restMinutes: 30, dose: .12 },
  cortisol: { toneHours: 18, restMinutes: 90, dose: .18 },
  oxytocin: { toneHours: 36, restMinutes: 55, dose: .16 },
}
const FEEL = { nePerArousal: .20, htPerThreat: .044, htPerSafe: .022, wakeNe: .35 }
const unit = (v, fallback = 0) => Number.isFinite(v) ? clamp(v, 0, 1) : fallback
const adaptation = (value, base) => unit(Math.abs(value - base) / (value > base ? 1 - base : base))
const known = name => Object.hasOwn(CHEM_NAMES, name)

// 固定负荷下浓度趋向 target，受体以另一速率追随浓度。两者一起积分，避免依赖心跳频率。
function follow(raw, current, target, hours, k, r) {
  const a = Math.exp(-k * hours)
  const b = Math.exp(-r * hours)
  const gap = Math.abs(k - r)
  const response = gap === 0 ? hours * a : Math.max(a, b) * -Math.expm1(-gap * hours) / gap
  return [unit(target + (raw - target) * a),
    unit(target + (current - target) * b + (raw - target) * r * response)]
}

export function createNeurochem() {
  let chem = Object.fromEntries(
    Object.entries(CHEM_NAMES).map(([k, v]) => [k, v.base])
  )
  // 受体水平：一开始就在基线（没有适应）
  let tone = Object.fromEntries(
    Object.entries(CHEM_NAMES).map(([k, v]) => [k, v.base])
  )
  const fatigue = { up: {}, down: {} }

  /** 某种递质此刻「感受到的」水平：浓度减去受体已经适应掉的那部分。其他规则都看这个。 */
  function level(name) {
    if (!known(name)) return base0
    const spec = CHEM_NAMES[name]
    return clamp(chem[name] - (tone[name] - spec.base) * adaptation(tone[name], spec.base), 0, 1)
  }

  /**
   * 推一下某种递质（可正可负）。受体已经往同一边适应过的，释放被压下来。
   * 往上推时返回感受到的水平冒出基线的那一截 rise（从低处回到基线不算一次迸发）；往下推时返回变了多少。
   * 这个 rise 就是「要紧事」的信号：驱动突触标记与捕获。
   */
  function bump(name, amount) {
    if (!known(name) || !amount || !Number.isFinite(amount)) return 0
    const spec = CHEM_NAMES[name]
    const t = tone[name]
    if (Math.sign(amount) === Math.sign(t - spec.base)) amount *= 1 - adaptation(t, spec.base)
    const before = level(name)
    chem[name] = clamp(chem[name] + amount, 0, 1)
    const after = level(name)
    return amount > 0 ? Math.max(0, after - Math.max(before, spec.base)) : after - before
  }

  // 运行时的事件入口。直接设置或测试仍可用 apply/bump，不消耗事件的短期响应。
  function pulse(name, amount) {
    if (!known(name) || !Number.isFinite(amount) || !amount) return 0
    const request = clamp(amount, -MAX_DELTA, MAX_DELTA)
    const side = request > 0 ? fatigue.up : fatigue.down
    const remaining = 1 - (side[name] || 0)
    const base = CHEM_NAMES[name].base
    const room = (chem[name] - base) * request > 0 ? 1 - adaptation(chem[name], base) : 1
    const dose = RESPONSE[name].dose
    const used = remaining * -Math.expm1(-Math.abs(request) / dose)
    side[name] = unit((side[name] || 0) + used)
    return bump(name, Math.sign(request) * used * dose * room)
  }

  function apply(deltas) {
    for (const [k, v] of Object.entries(deltas || {})) {
      if (!known(k) || !Number.isFinite(v)) continue
      bump(k, clamp(v, -MAX_DELTA, MAX_DELTA))
    }
    return snapshot()
  }

  // 熬夜时压力持续作用，睡着后撤去外力，按各自时间尺度恢复。
  function tick(dtMin, { asleep = false, pressure = 0 } = {}) {
    if (!Number.isFinite(dtMin) || dtMin <= 0) return snapshot()
    const factor = asleep ? .7 : 1
    const load = !asleep && Number.isFinite(pressure) ? clamp(pressure - .6, 0, 2) : 0
    for (const [k, spec] of Object.entries(CHEM_NAMES)) {
      const { toneHours, restMinutes } = RESPONSE[k]
      const target = k === 'cortisol' ? spec.base + .65 * -Math.expm1(-load) : spec.base
      const rates = [Math.LN2 / (spec.halfHours * factor), Math.LN2 / (toneHours * factor)]
      ;[chem[k], tone[k]] = follow(chem[k], tone[k], target, dtMin / 60, ...rates)
      for (const side of [fatigue.up, fatigue.down]) {
        if (!side[k]) continue
        side[k] *= .5 ** (dtMin / (restMinutes * factor))
        if (side[k] < 1e-12) delete side[k]
      }
    }
    return snapshot()
  }

  function snapshot() {
    return {
      transmitters: pick(chem, TRANSMITTERS),
      hormones: pick(chem, HORMONES),
      // 感受到的水平（浓度减去受体适应）和受体水平：面板和崩溃恢复用
      levels: Object.fromEntries(Object.keys(CHEM_NAMES).map((k) => [k, Math.round(level(k) * 1000) / 1000])),
      tones: { ...tone },
    }
  }

  // 递质下游作用：数值本身不直接做事，这些「调制信号」才是它们影响行为的方式。
  // 对齐虚穹枢 neuro.js 的四条下游：
  //   da 多巴胺 → 想要倍率 wanting（高时欲望生出来/被再触动时长得多；“想要”靠它，“喜欢”不靠它）
  //   ne 去甲肾上腺素 → 选择性增益（高时强者更强弱者更弱，太高倒U全变差）
  //   ach 乙酰胆碱 → 记新倾向（高时偏向记新的，旧联想被压）
  //   ht 血清素 → 忍/反刍（低时难受来得猛、易反刍；高时更能忍）
  // 慢激素也接进下游（只影响行为调制，不改 face.js 的 4 递质契约）：
  //   cortisol 皮质醇 → 压力 stress（长期偏高：反刍风险上升、忍耐力下降）
  //   oxytocin 催产素 → 联结 bonding（高时更容易被对方情绪感染、想要更足）
  function effects() {
    const base = 0.5
    // 其他规则都看「感受到的水平」（浓度减去受体适应），不是原始浓度
    const da = level('da')
    const ne = level('ne')
    const ach = level('ach')
    const ht = level('ht')
    const cortisol = level('cortisol')
    const oxytocin = level('oxytocin')

    // 慢激素相对各自基线的偏离：基线时 stress=0、bonding=1，不改变原有递质行为
    const stress = Math.min(1, Math.max(0, (cortisol - HORMONES.cortisol.base) / (1 - HORMONES.cortisol.base)))
    const oxytocinTone = (oxytocin - HORMONES.oxytocin.base) / (1 - HORMONES.oxytocin.base)
    const bonding = Math.max(0.5, Math.min(1.5, 1 + 0.5 * oxytocinTone))

    // 想要靠多巴胺（对齐虚穹枢 chemEffect(da, CHEM.daWant=0.5)）：高时欲望生出来、被再触动时长得多；基线是 1
    const wanting = Math.max(0, (1 + 0.5 * (da - base) / base) * (1 + 0.15 * Math.max(0, oxytocinTone)))

    // 选择性增益：ne 高时强更强弱更弱；>0.7 倒U（全面变差）
    const neTone = ne - base
    const neSelect = Math.max(-1, Math.min(Math.max(0, neTone) * 2, (.72 - ne) * 4))

    // 记新倾向：ach 高时偏向记新的
    const novelBias = 1 + Math.max(0, ach - base) * 2

    // 忍/反刍：ht 低时难受来得猛（易反刍）、忍耐力下降；高时更能忍。皮质醇高时压力把这两条再推一把
    const htTone = ht - base
    const ruminationRisk = 1 - (1 - Math.max(0, -htTone) * 2) * (1 - stress)
    const tolerance = Math.max(0.2, (1 + htTone * 2) * (1 - 0.25 * stress))   // ht 低 / 皮质醇高 → <1

    return {
      wanting,           // 想要倍率（欲望生出/加深时乘上）
      neSelect,          // 选择性增益（负=倒U过载）
      novelBias,         // 记新倾向
      ruminationRisk,    // 反刍风险
      tolerance,         // 忍耐力
      stress,            // 压力（皮质醇高出基线多少，0~1）
      bonding,           // 联结（催产素偏离基线后的倍率，基线 1）
    }
  }

  // 每个通道在一次事件中只响应一次。在同一方向加入第二个近义感受只作补充。
  function combine(signals) {
    const peak = Math.max(0, ...signals)
    const rest = signals.reduce((v, signal) => v * (1 - signal), 1)
    return .7 * peak + .3 * (1 - rest)
  }

  // gains 是按单维上限归一化的实际接纳量。克制只影响表现，不抹去身体反应。
  function fromFeelings(gains, nature, arousal, {
    familiarity = 0, trust = .5, contact = false, energy = 1,
  } = {}) {
    const alert = [], safe = [], threat = [], warm = []
    for (const [name, spec] of Object.entries(nature)) {
      const gain = unit(gains?.[name])
      if (!gain) continue
      const a = unit(arousal[name])
      // 轻柔安抚更容易平复紧张，不能和突然受惊一样累积警觉。
      alert.push(gain * a * a)
      if (spec.v < 0) threat.push(gain * Math.abs(spec.v) * (.35 + .65 * a))
      if (spec.v > 0) {
        warm.push(gain * spec.v)
        if (a < .5) safe.push(gain * (1 - a))
      }
    }
    const risk = combine(threat)
    const ease = combine(safe)
    const positive = combine(warm)
    const activation = combine(alert)
    const connection = (.75 + .5 * unit(familiarity)) * (.85 + .3 * unit(trust, .5))
    const tension = risk * (1 - .35 * ease) * (1 + .2 * (1 - unit(energy, 1)))
    const greeting = contact ? .009 * (1 - risk) ** 2 : 0
    return {
      ne: pulse('ne', FEEL.nePerArousal * activation),
      ht: pulse('ht', FEEL.htPerSafe * ease - FEEL.htPerThreat * tension),
      cortisol: pulse('cortisol', .11 * tension - .04 * ease * effects().stress),
      oxytocin: pulse('oxytocin', connection * (greeting + .095 * positive)),
    }
  }

  /** 反刍耗神，也慢慢压低血清素。 */
  function ruminate(amount) {
    pulse('ht', -amount)
    return snapshot()
  }

  /** 睡醒：多巴胺、乙酰胆碱回基线（受体也回基线）；刚醒，去甲肾上腺素从低处慢慢回来（对齐 endSleep 的 wakeNe）。 */
  function wake() {
    chem.da = TRANSMITTERS.da.base
    chem.ach = TRANSMITTERS.ach.base
    tone.da = TRANSMITTERS.da.base
    tone.ach = TRANSMITTERS.ach.base
    chem.ne = FEEL.wakeNe
    tone.ne = TRANSMITTERS.ne.base            // 受体没动：浓度从低处回来
    for (const k of ['da', 'ach', 'ne']) {
      delete fatigue.up[k]
      delete fatigue.down[k]
    }
    return snapshot()
  }

  // 使用固定通道顺序输出，恢复后再次保存时不制造虚假的增量差异。
  function state() {
    const saved = side => Object.fromEntries(Object.keys(CHEM_NAMES)
      .filter(k => side[k] > 0).map(k => [k, side[k]]))
    return { ...snapshot(), fatigue: { up: saved(fatigue.up), down: saved(fatigue.down) } }
  }

  function loadState(s) {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      for (const [k, v] of Object.entries({ ...(s.transmitters || {}), ...(s.hormones || {}) })) {
        if (known(k)) chem[k] = unit(v, CHEM_NAMES[k].base)
      }
      // 受体水平：旧快照没有就当在基线（没适应）
      for (const k of Object.keys(tone)) {
        tone[k] = unit(s.tones?.[k], CHEM_NAMES[k].base)
        for (const side of ['up', 'down']) {
          const used = unit(s.fatigue?.[side]?.[k])
          if (used) fatigue[side][k] = used
          else delete fatigue[side][k]
        }
      }
    }
    return snapshot()
  }

  return { apply, bump, pulse, tick, snapshot, state, effects, loadState, level, fromFeelings, ruminate, wake }
}

function pick(obj, keys) {
  return Object.fromEntries(Object.keys(keys).map((k) => [k, obj[k]]))
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
