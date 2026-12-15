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
// 受体适应（对齐虚穹枢 neuro.js）：受体跟着最近这段的水平调（快慢和这种递质本身一样）。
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
// 对齐虚穹枢 neuro.js CHEM：情绪对递质的反馈 + 睡醒后去甲从低处回来
const FEEL = { nePerArousal: 0.3, htPerThreat: 0.06, htPerSafe: 0.02, wakeNe: 0.35 }

/** 适应了多少：受体水平离基线越远越多，0~1。 */
const adaptation = (tone, base) => Math.min(1, Math.abs(tone - base) / base)

export function createNeurochem() {
  let chem = Object.fromEntries(
    Object.entries(CHEM_NAMES).map(([k, v]) => [k, v.base])
  )
  // 受体水平：一开始就在基线（没有适应）
  let tone = Object.fromEntries(
    Object.entries(CHEM_NAMES).map(([k, v]) => [k, v.base])
  )

  /** 某种递质此刻「感受到的」水平：浓度减去受体已经适应掉的那部分。其他规则都看这个。 */
  function level(name) {
    const spec = CHEM_NAMES[name]
    if (!spec) return base0
    return clamp(chem[name] - (tone[name] - spec.base) * adaptation(tone[name], spec.base), 0, 1)
  }

  /**
   * 推一下某种递质（可正可负）。受体已经往同一边适应过的，释放被压下来。
   * 往上推时返回感受到的水平冒出基线的那一截 rise（从低处回到基线不算一次迸发）；往下推时返回变了多少。
   * 这个 rise 就是「要紧事」的信号：驱动突触标记与捕获。
   */
  function bump(name, amount) {
    const spec = CHEM_NAMES[name]
    if (!spec || !amount || !Number.isFinite(amount)) return 0
    const t = tone[name]
    if (Math.sign(amount) === Math.sign(t - spec.base)) amount *= 1 - adaptation(t, spec.base)
    const before = level(name)
    chem[name] = clamp(chem[name] + amount, 0, 1)
    const after = level(name)
    return amount > 0 ? Math.max(0, after - Math.max(before, spec.base)) : after - before
  }

  // 一次事件：bump = { da: +0.1, oxytocin: -0.2 ... }（单次变化封顶 ±0.25）
  function apply(deltas, { now = Date.now() } = {}) {
    for (const [k, v] of Object.entries(deltas)) {
      if (!(k in chem)) continue
      bump(k, Math.max(-MAX_DELTA, Math.min(MAX_DELTA, v)))
    }
    return snapshot()
  }

  // 各自独立回落：每类按自己的半衰期退向 baseline；受体跟着浓度走（同速，闭式解）
  function tick(dtMin, { asleep = false } = {}) {
    let factor = 1
    if (asleep) factor *= 0.7  // 睡眠加快回落
    for (const [k, spec] of Object.entries(CHEM_NAMES)) {
      const lambda = Math.LN2 / (spec.halfHours * factor)       // 每小时
      const t = dtMin / 60
      const e = Math.exp(-lambda * t)
      const rv = chem[k] - spec.base                            // 浓度偏离基线
      const tv = tone[k] - spec.base                            // 受体偏离基线
      chem[k] = spec.base + rv * e
      // d(tv)/dt = λ(rv − tv)：受体慢慢追上浓度；精确解，任意步长都对
      tone[k] = spec.base + e * (tv + rv * lambda * t)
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
    const neSelect = ne > 0.7 ? -(ne - 0.7) * 5 : Math.max(0, neTone) * 2

    // 记新倾向：ach 高时偏向记新的
    const novelBias = 1 + Math.max(0, ach - base) * 2

    // 忍/反刍：ht 低时难受来得猛（易反刍）、忍耐力下降；高时更能忍。皮质醇高时压力把这两条再推一把
    const htTone = ht - base
    const ruminationRisk = Math.max(0, -htTone) * 2 + stress   // ht 低 / 皮质醇高 → 反刍风险高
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

  /**
   * 情绪起来时对递质的反馈（对齐虚穹枢 _stir 里的 chemBump）：
   *   激动的情绪推高去甲肾上腺素（nePerArousal × 唤醒度 × 起来的量）；
   *   血清素跟着“安不安全”走：难受的（受威胁/受挫）压低它（htPerThreat），平静的好受慢慢推高（htPerSafe）。
   * gains：{情绪名: 实际起来的量}；nature：{情绪名:{v}}；arousal：{情绪名: 唤醒度}。
   */
  function fromFeelings(gains, nature, arousal) {
    const deltas = {}
    for (const [name, gain] of Object.entries(gains || {})) {
      const a = arousal[name] || 0
      const v = nature[name] ? nature[name].v : 0
      deltas.ne = (deltas.ne || 0) + FEEL.nePerArousal * a * gain
      if (v < 0) deltas.ht = (deltas.ht || 0) - FEEL.htPerThreat * gain * a
      else if (v > 0 && a < 0.5) deltas.ht = (deltas.ht || 0) + FEEL.htPerSafe * gain
    }
    // 返回每种递质这次「感受到的水平冒出基线」的那一截 rise：去甲/多巴胺的 rise 就是「要紧事」的信号（驱动捕获）
    const rises = {}
    for (const [k, v] of Object.entries(deltas)) rises[k] = bump(k, Math.max(-MAX_DELTA, Math.min(MAX_DELTA, v)))
    return rises
  }

  /** 反刍耗神，也慢慢压低血清素。 */
  function ruminate(amount) {
    return apply({ ht: -amount })
  }

  /** 睡醒：多巴胺、乙酰胆碱回基线（受体也回基线）；刚醒，去甲肾上腺素从低处慢慢回来（对齐 endSleep 的 wakeNe）。 */
  function wake() {
    chem.da = TRANSMITTERS.da.base
    chem.ach = TRANSMITTERS.ach.base
    tone.da = TRANSMITTERS.da.base
    tone.ach = TRANSMITTERS.ach.base
    chem.ne = FEEL.wakeNe
    tone.ne = TRANSMITTERS.ne.base            // 受体没动：浓度从低处回来
    return snapshot()
  }

  function loadState(s) {
    if (s) {
      for (const [k, v] of Object.entries({ ...(s.transmitters || {}), ...(s.hormones || {}) })) {
        if (k in chem) chem[k] = clamp(Number(v) || 0, 0, 1)
      }
      // 受体水平：旧快照没有就当在基线（没适应）
      for (const k of Object.keys(tone)) {
        const v = s.tones && Number(s.tones[k])
        tone[k] = Number.isFinite(v) ? clamp(v, 0, 1) : CHEM_NAMES[k].base
      }
    }
    return snapshot()
  }

  return { apply, bump, tick, snapshot, effects, loadState, level, fromFeelings, ruminate, wake }
}

function pick(obj, keys) {
  return Object.fromEntries(Object.keys(keys).map((k) => [k, obj[k]]))
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
