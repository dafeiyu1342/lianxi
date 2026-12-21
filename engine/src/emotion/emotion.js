// src/emotion/emotion.js
// 同一次经历的全部维度共享事前状态。即时反应退得快，余韵、心境和长期底色各有时间尺度。
// 数值用于角色行为模拟，使用小时与分钟作为时间单位。

export const BASIC = ['喜', '怒', '忧', '思', '悲', '恐', '惊']
export const SOCIAL = ['羞愧', '内疚', '自豪', '感激', '孤单', '无聊']
export const EMOTIONS = [...BASIC, ...SOCIAL]

// v 为感受方向，onset 为反应强度，half 为余韵半衰期（小时）。
// quick 是即时反应占比，minutes 是它的半衰期。keep 为旧调用方保留。
export const NATURE = {
  喜:   { v: 1,    onset: .9, half: 3,   quick: .44, minutes: 14 },
  怒:   { v: -.7,  onset: .9, half: 2,   quick: .60, minutes: 10 },
  忧:   { v: -.6,  onset: .6, half: 4,   quick: .35, minutes: 22 },
  思:   { v: 0,    onset: .7, half: 1.5, quick: .56, minutes: 12 },
  悲:   { v: -1,   onset: .6, half: 4,   quick: .34, minutes: 18 },
  恐:   { v: -.8,  onset: .9, half: 1.5, quick: .65, minutes: 6 },
  惊:   { v: 0,    onset: 1,  half: .5,  quick: .85, minutes: 2, keep: .3 },
  羞愧: { v: -.6,  onset: .9, half: 3,   quick: .50, minutes: 12 },
  内疚: { v: -.7,  onset: .6, half: 5,   quick: .30, minutes: 20 },
  自豪: { v: .8,   onset: .8, half: 3,   quick: .42, minutes: 16 },
  感激: { v: .8,   onset: .7, half: 5,   quick: .32, minutes: 24 },
  孤单: { v: -.6,  onset: .5, half: 6,   quick: .25, minutes: 25 },
  无聊: { v: -.3,  onset: .6, half: 1,   quick: .60, minutes: 10 },
}
for (const spec of Object.values(NATURE)) spec.keep ??= .7

// 不对称互压表：[升起方, 被冲淡方, 冲淡比例]
// 只冲淡一部分（最多 DAMPEN_MAX_SHARE），悲喜可以同时在
export const DAMPEN = [
  ['喜', '悲', 0.5], ['喜', '忧', 0.5], ['喜', '孤单', 0.6],
  ['悲', '喜', 0.4], ['忧', '喜', 0.3],
  ['恐', '思', 0.5], ['恐', '喜', 0.3], ['怒', '恐', 0.3],
  ['感激', '怒', 0.5], ['惊', '无聊', 0.8], ['思', '无聊', 0.5],
  ['自豪', '羞愧', 0.4], ['羞愧', '自豪', 0.4],
]
export const DAMPEN_MAX_SHARE = 0.5

// 项目约定回落参数
export const EVENT_LIMIT = 0.55  // 一次经历多维合计上限
const FRESH_WINDOW_MIN = 10     // 新鲜窗口（分钟），窗口内不因新事件续命
export const MAX_DELTA = 0.25   // 每维单次变化上限（项目约定回落规则）

// ---- 以下逐条对齐虚穹枢 emotion.js / psyche.js ----
// 共同的退去速度；要紧的事退得慢：half × (1 + 在乎 × slowByCare)
export const FADE_EMOTION = { slowByCare: 3 }
// 正负并存时，较轻的一侧也有表达价值。
export const BLEND_AT = 0.2
const MIXED_AT = 0.1
// 记忆里带的情绪会自己淡：难受的比好受的淡得快（褪色情感偏差），按真实时间
export const AFFECT = { posHalfDays: 60, negHalfDays: 25, drop: 0.03 }
// 心境：情绪留下的慢底色，-1 到 1。每次情绪起伏推它一点，自己慢慢回到平和，睡一觉缓和一些
export const MOOD = { impulse: 0.15, halfLifeHours: 36, sleepEase: 0.7, congruence: 0.5 }
// 压着的情绪：它决定不流露的难受，积在心里，慢慢才散；多了会漏出来
export const PENT = { negative: ['怒', '悲', '忧', '恐', '羞愧', '内疚', '孤单'], maxHold: 0.7, halfLifeHours: 72, leakAt: 0.4, leakChance: 0.3, leakShare: 0.6 }
// 反刍：忧和悲加起来到这个程度，空闲时会一遍遍想同一件难受的事；听到别的话题有一半机会被打断。
// 血清素低时门槛更低。反刍耗神，也慢慢压低血清素
export const RUMINATE = { from: 0.3, breakChance: 0.5, strain: 0.04, ht: 0.02, restHalfMin: 12, pauseAt: .55 }
// 想起一段带情绪的记忆，那份情绪被重新唤起这个比例
export const REEVOKE = 0.1
// 重新唤起的刹车（校准，原版没有；浸泡测试里发现走神 → 重新唤起 → 心绪乱 → 更常走神的正反馈会把一种情绪顶到 1.0 再也下不来）：
//   ceiling：想起一件事，只能把当下的感受唤起到「记忆里那份强度 × 提取强度 k」，不会叠加到超过它（走神是弱提取，k=0.5，最多唤起到一半）
//   habitHours：同一条记忆被反复想起，每次唤起的量按 1/(1+近期次数) 递减，近期次数按这个半衰期（小时）淡掉
export const REEVOKE_BRAKE = { habitHours: 2 }
// 每种情绪的唤醒度（激动 vs 平静）：激动的推高去甲肾上腺素、压低血清素
export const AROUSAL = { 喜: 0.6, 怒: 0.9, 忧: 0.5, 思: 0.4, 悲: 0.2, 恐: 0.9, 惊: 1, 羞愧: 0.6, 内疚: 0.4, 自豪: 0.6, 感激: 0.3, 孤单: 0.2, 无聊: 0.1 }
// 心境底色跟着长期心境极慢地挪（SETPOINT）；决定不流露时压进心里的比例（HOLD）
// 身体（对齐 psyche.js BODY）：irritable 累了难受来得更猛；rest/feel/tiredDrag 算激动度；
// fullUntil/emptyAt：困意（load）到 fullUntil 以下精神饱满，到 emptyAt 就困到不行
export const BODY = { irritable: 0.5, rest: 0.3, feel: 0.7, tiredDrag: 0.3, fullUntil: 0.5, emptyAt: 1.5 }
export const SETPOINT = { drift: 0.5, driftDays: 60, max: 0.5 }
export const HOLD = 0.7

const round2 = (v) => Math.round(v * 100) / 100
const round3 = (v) => Math.round(v * 1000) / 1000

const numeric = (value, fallback = 0) => {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : NaN
  return Number.isFinite(number) ? number : fallback
}
const unit = (value, fallback = 0) => clamp(numeric(value, fallback), 0, 1)
const emptyDims = () => Object.fromEntries(EMOTIONS.map(dim => [dim, 0]))

// 纯函数，评价器和实际提交共用。所有增量都读同一份事前状态，互压只消耗旧的感受。
// gains 是真正接纳的总量，held 是其中没有流露的部分。一次经历只推动一次心境。
export function resolveImpulse(before, delta, {
  mood = 0, pent = {}, energy = 1, ht = .5, hold = 0, ceiling = 1, nature = NATURE, direct = false, recalled = false,
} = {}) {
  const gains = {}, held = {}, losses = {}, dims = emptyDims()
  const bias = clamp(numeric(mood), -1, 1) * MOOD.congruence
  const fatigue = 1 + BODY.irritable * (1 - unit(energy, 1))
  const calm = clamp(1 + (.5 - unit(ht, .5)) * 1.4, .3, 1.7)
  let total = 0
  for (const name of EMOTIONS) {
    const v = dims[name] = unit(before?.[name])
    const x = numeric(delta?.[name])
    const spec = nature[name]
    if (!x || !spec) continue
    if (x < 0) {
      losses[name] = Math.min(v, MAX_DELTA, -x * spec.onset)
      continue
    }
    // 较强的判断仍能彼此区分。已接近饱和时逐渐收敛，不把被截掉的量算作新感受。
    const start = Math.min(x, MAX_DELTA) * spec.onset
    const extra = Math.max(0, Math.min(1, x) - MAX_DELTA)
    // stir 供内部直接唤起和身体信号使用，保留其原始强度。消息仍经过每次事件限幅。
    const strength = direct ? unit(x) * spec.onset : start + (MAX_DELTA - start) * -Math.expm1(-extra / .35)
    const gain = strength * (1 + bias * Math.sign(spec.v)) * (spec.v < 0 ? fatigue * calm : 1)
    const bound = typeof ceiling === 'object' ? ceiling?.[name] : ceiling
    const accepted = Math.min(Math.max(0, unit(bound, 1) - v), direct ? 1 : MAX_DELTA, gain * (1 - v ** 3))
    if (accepted > 0) {
      gains[name] = accepted
      total += accepted
    }
  }
  const scale = !direct && total > EVENT_LIMIT ? EVENT_LIMIT / total : 1
  let valence = 0
  const pressure = {}
  for (const [name, amount] of Object.entries(gains)) {
    const gain = gains[name] = amount * scale
    valence += nature[name].v * gain
    const fraction = typeof hold === 'object' ? hold?.[name] : hold
    const reserved = PENT.negative.includes(name) ? Math.min(PENT.maxHold, unit(fraction)) : 0
    const hidden = Math.min(gain * reserved, 1 - unit(pent[name]))
    if (hidden > 0) held[name] = hidden
  }
  for (const [from, to, share] of DAMPEN) {
    if (!gains[from]) continue
    // 同一批回忆里共存的正负感受，只有超过对侧的部分才会冲淡原有余韵。
    const overlap = recalled && nature[from].v * nature[to].v < 0 ? (gains[to] || 0) : 0
    pressure[to] = (pressure[to] || 0) + Math.max(0, gains[from] - overlap) * share
  }
  for (const name of EMOTIONS) {
    const old = dims[name]
    const damp = Math.min(pressure[name] || 0, old * DAMPEN_MAX_SHARE)
    const loss = Math.min(old, MAX_DELTA, damp + (losses[name] || 0))
    if (loss) losses[name] = loss
    dims[name] = clamp(old - loss + (gains[name] || 0) - (held[name] || 0), 0, 1)
  }
  return { dims, gains, held, losses, valence }
}

// 心境 m 靠近 drift × 底色系数，慢变量 d 追随 m，两者在同一段时间内一起演化。
// 对这对线性方程取闭式解，避免先改 d 再改 m 导致长短心跳给出不同的结果。
const km = Math.LN2 / MOOD.halfLifeHours
const kd = Math.LN2 / (24 * SETPOINT.driftDays)
const gap = Math.sqrt((km - kd) ** 2 + 4 * km * kd * SETPOINT.drift)
const slowRate = (km + kd - gap) / 2
const fastRate = (km + kd + gap) / 2
function settleMood(m, d, hours) {
  const a = Math.exp(-slowRate * hours)
  const step = a * -Math.expm1(-gap * hours) / gap
  return [
    a * m + step * (slowRate * m + km * (SETPOINT.drift * d - m)),
    a * d + step * (slowRate * d + kd * (m - d)),
  ]
}

export function createEmotion({ now: readTime = Date.now } = {}) {
  let dims = emptyDims()
  let fast = emptyDims()      // 每维总量中很快会退去的部分，只写入内部检查点
  let freshWindowOpenedAt = -Infinity
  let mood = 0                 // 心境 -1~1
  let drift = 0                // 长期心境（底色跟着它极慢地挪）
  let pent = {}                // 压着没流露的情绪
  let stake = {}               // 为要紧的事起的情绪：退得慢
  let rumination = null        // 正在反复想的那件难受的事（记忆节点 id）
  let ruminationLoad = 0       // 连续反刍产生的负荷，独立于记忆 ID

  const e = (name) => dims[name] || 0

  /** 心境的底色：这段日子过得怎么样。 */
  function moodBase() {
    return round3(Math.max(-SETPOINT.max, Math.min(SETPOINT.max, SETPOINT.drift * drift)))
  }

  function commit(delta, options = {}) {
    const change = resolveImpulse(dims, delta, { ...options, mood, pent })
    const { gains, held, losses, valence } = change
    for (const name of EMOTIONS) {
      const retained = dims[name] > 0 ? 1 - (losses[name] || 0) / dims[name] : 0
      const shown = (gains[name] || 0) - (held[name] || 0)
      fast[name] = Math.min(change.dims[name], fast[name] * retained + shown * NATURE[name].quick)
      if (held[name]) pent[name] = Math.min(1, (pent[name] || 0) + held[name])
    }
    dims = change.dims
    if (!options.recalled && valence) {
      const room = 1 - Math.max(0, mood * Math.sign(valence))
      mood = clamp(mood + MOOD.impulse * valence * room, -1, 1)
    }
    return gains
  }

  function stir(name, amount, { max = null, ...options } = {}) {
    if (!Object.hasOwn(NATURE, name) || !(numeric(amount) > 0)) return 0
    return commit({ [name]: amount }, { ...options, ceiling: max ?? 1, direct: true })[name] || 0
  }

  function apply(delta, { now = readTime(), hold = 0, energy = 1, ht = .5 } = {}) {
    const gains = commit(delta, { hold, energy, ht })
    if (Object.keys(gains).length && Number.isFinite(now)
        && (now < freshWindowOpenedAt || now - freshWindowOpenedAt >= FRESH_WINDOW_MIN * 60e3)) {
      freshWindowOpenedAt = now
    }
    return { ...snapshot(), gains }
  }

  /** 为要紧的事起的情绪退得慢：记下这种情绪背后的在乎程度。 */
  function care(name, weight) {
    if (!Object.hasOwn(dims, name) || !(unit(weight) > 0)) return
    stake[name] = Math.max(stake[name] || 0, unit(weight))
  }

  /**
   * 想起一段带情绪的记忆，那份情绪被重新唤起一点（REEVOKE）。k 是调用方给的折扣（提取强度，走神弱）；
   * scale 是习惯化的倍数（同一条记忆被反复想起越来越淡，调用方算）。
   * 刹车：只能唤起到「记忆里的强度 × k」，不叠加到超过它——想起一件事，不会比当时更强烈。
   */
  function reevoke(name, value, k = 1, ctx = {}, scale = 1) {
    if (!Object.hasOwn(NATURE, name)) return 0
    return reevokeMany([{ name, value, k, scale }], ctx)[name] || 0
  }

  // 一次回忆中的各条线索在同一时刻结算。每维取最强有效线索，多份相似记录不重复叠加。
  function reevokeMany(traces, ctx = {}) {
    const delta = {}, ceiling = {}
    for (const { name, value, k = 1, scale = 1 } of traces) {
      if (!Object.hasOwn(NATURE, name)) continue
      const limit = unit(value) * unit(k)
      const amount = limit * REEVOKE * unit(scale, 1)
      if (!amount) continue
      delta[name] = Math.max(delta[name] || 0, amount)
      ceiling[name] = Math.max(ceiling[name] || 0, limit)
    }
    // 所有维度共享一次提取的强度上限，稳定顺序求和。
    const total = EMOTIONS.reduce((sum, name) => sum + (delta[name] || 0), 0)
    if (!total) return {}
    if (total > .2) for (const name of Object.keys(delta)) delta[name] *= .2 / total
    return commit(delta, { ...ctx, ceiling, recalled: true, direct: true })
  }

  function tick(dtMin, { asleep = false, load = .5 } = {}) {
    if (!Number.isFinite(dtMin) || dtMin <= 0) return snapshot()
    // 从轻负荷到很累连续过渡，避免负荷在阈值附近时恢复速度突然翻倍。
    const elapsed = dtMin * (asleep ? 2 : 1) * (1 + unit((numeric(load, .5) - .5) / .8))
    for (const dim of EMOTIONS) {
      const spec = NATURE[dim]
      const slow = dim === '惊' ? 1 : 1 + FADE_EMOTION.slowByCare * (stake[dim] || 0)
      const tail = (dims[dim] - fast[dim]) * .5 ** (elapsed / (60 * spec.half * slow))
      fast[dim] *= .5 ** (elapsed / spec.minutes)
      dims[dim] = fast[dim] + tail
      if (dims[dim] < .000001) dims[dim] = fast[dim] = 0
      if (!dims[dim]) delete stake[dim]
    }
    for (const name of Object.keys(pent)) {
      pent[name] *= .5 ** (dtMin / (60 * PENT.halfLifeHours))
      if (pent[name] < .000001) delete pent[name]
    }
    ruminationLoad *= .5 ** (dtMin * (asleep ? 2 : 1) / RUMINATE.restHalfMin)
    ;[mood, drift] = settleMood(mood, drift, dtMin / 60)
    return snapshot()
  }

  function endSleep() {
    for (const name of EMOTIONS) {
      dims[name] *= .3
      fast[name] *= .3
    }
    const base = SETPOINT.drift * drift
    mood = base + (mood - base) * MOOD.sleepEase
    rumination = null
    ruminationLoad = 0
    return snapshot()
  }

  function leak(random = Math.random) {
    const total = Object.values(pent).reduce((a, b) => a + b, 0)
    if (total < PENT.leakAt || random() >= PENT.leakChance * total) return null
    // 负面情绪并列时按固定维序选，重启不改变选择。已饱和的维度让给仍能流露的一项。
    const name = PENT.negative.filter(k => pent[k] > 0 && e(k) < 1).sort((a, b) => pent[b] - pent[a])[0]
    if (!name) return null
    const value = pent[name]
    const amount = Math.min(1 - e(name), MAX_DELTA, value * PENT.leakShare)
    if (!(amount > 0)) return null
    pent[name] -= amount
    dims[name] += amount
    fast[name] += amount * NATURE[name].quick
    return { name, amount }
  }

  /** 同时在的几种感受：“又……又……”。混成什么由它自己体会，不查表。 */
  function blends() {
    const out = []
    // 名称按固定维度顺序生成，细微的强弱波动不再改变名称。
    for (let i = 0; i < EMOTIONS.length; i++) {
      const a = EMOTIONS[i]
      if (e(a) < MIXED_AT) continue
      for (const b of EMOTIONS.slice(i + 1)) {
        const both = Math.min(e(a), e(b))
        const opposite = NATURE[a].v * NATURE[b].v < 0
        if (both >= (opposite ? MIXED_AT : BLEND_AT)) out.push({ name: '又' + a + '又' + b, value: round2(both) })
      }
    }
    return out.sort((a, b) => b.value - a.value).slice(0, 3)
  }

  function moodText() {
    const m = round3(mood)
    return m >= 0.5 ? '很好' : m >= 0.15 ? '不错' : m > -0.15 ? '平和' : m > -0.5 ? '有点低落' : '很低落'
  }

  /** 心境和这段记忆的情绪合不合：心情好时开心的事更容易想起，低落时难受的更容易。 */
  function moodFit(tone) {
    if (!tone || !NATURE[tone.name] || !mood) return 1
    return Math.max(0.3, 1 + MOOD.congruence * mood * NATURE[tone.name].v * tone.strength)
  }

  // ---- 反刍：空闲时一遍遍想同一件难受的事 ----
  const heavy = () => e('忧') + e('悲')
  /** 反刍门槛：血清素低时更低，更容易陷进去（chemEffect(ht, k=1)）。 */
  const ruminateFrom = (ht = 0.5) => RUMINATE.from * Math.max(0.3, 1 + (ht - 0.5) / 0.5)

  // 连续反刍会消耗精力。即使反复命中同一随机值，积累到上限也会暂停一段时间。
  const resting = () => !rumination && ruminationLoad >= RUMINATE.pauseAt
  function ruminate({ random = Math.random, ht = .5, energy = 1, risk = 0, exists = () => true } = {}) {
    if (!releaseIfLight({ ht, exists })) return null
    const chance = Math.min(.9, heavy() * (1 + .35 * unit(risk))) * (1 - .7 * ruminationLoad)
    if (!(random() < chance)) return null
    const id = rumination
    ruminationLoad = Math.min(1, ruminationLoad + .36 + .18 * (1 - unit(energy, 1)))
    if (ruminationLoad >= 1) rumination = null
    return id
  }

  /** 心里不沉了、或那件事已不存在：放下（不管这次有没有在空闲里想）。 */
  function releaseIfLight({ ht = 0.5, exists = () => true } = {}) {
    if (heavy() < ruminateFrom(ht) || (rumination && !exists(rumination))) rumination = null
    return rumination
  }

  /** 想到一件难受的事，又正心里沉：陷进去（反复想）。调用方已确认它带的是难受的情绪、且没放下过。 */
  function fixate(id, { ht = 0.5 } = {}) {
    if (!resting() && heavy() >= ruminateFrom(ht)) { rumination = id; return true }
    return false
  }

  /** 听到别的话题：有一半机会被打断。 */
  function interrupt(random = Math.random) {
    if (rumination && random() < RUMINATE.breakChance) { rumination = null; return true }
    return false
  }

  /** 那件记忆已经不是那件事了（神经元被空壳复用）：反刍的若是它，放下——别拿旧怨继续想新内容。 */
  function forget(id) {
    if (rumination === id) { rumination = null; return true }
    return false
  }

  /** 需要未满足时，心境受一点影响（self.js）。 */
  function pullMood(amount) {
    mood = Math.max(-1, mood - Math.abs(Number(amount) || 0))
  }

  /** 反刍的那件事搬了家（在新脑区长出新的一份）：接着想新的那份。 */
  function retarget(from, to) {
    if (rumination === from) rumination = to
  }

  function snapshot() {
    const age = readTime() - freshWindowOpenedAt
    return {
      dims: { ...dims },
      freshWindowOpen: age >= 0 && age < FRESH_WINDOW_MIN * 60e3,
      freshWindowOpenedAt,
      mood: round3(mood),
      moodText: moodText(),
      moodBase: moodBase(),
      drift: round3(drift),
      pent: Object.fromEntries(Object.entries(pent).filter(([, v]) => v >= 0.01).map(([k, v]) => [k, round2(v)])),
      stake: { ...stake },
      blends: blends(),
      rumination,
    }
  }

  // 回滚和恢复用原精度。旧快照没有 fast，全部作为余韵接回，不重放事件。
  function state() {
    return { dims: { ...dims }, fast: { ...fast }, mood, drift, pent: { ...pent }, stake: { ...stake },
      freshWindowOpenedAt: Number.isFinite(freshWindowOpenedAt) ? freshWindowOpenedAt : null, rumination, ruminationLoad }
  }

  function loadState(s) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return snapshot()
    for (const dim of EMOTIONS) {
      if (!s.dims || !Object.hasOwn(s.dims, dim)) continue
      dims[dim] = unit(s.dims[dim])
      fast[dim] = Math.min(dims[dim], unit(s.fast?.[dim]))
    }
    if ('freshWindowOpenedAt' in s) freshWindowOpenedAt = Number.isFinite(s.freshWindowOpenedAt) ? s.freshWindowOpenedAt : -Infinity
    mood = clamp(numeric(s.mood, mood), -1, 1)
    drift = clamp(numeric(s.drift, drift), -1, 1)
    const restore = obj => Object.fromEntries(EMOTIONS.filter(k => Object.hasOwn(obj, k)).map(k => [k, unit(obj[k])]))
    if (s.pent && typeof s.pent === 'object') pent = restore(s.pent)
    if (s.stake && typeof s.stake === 'object') stake = restore(s.stake)
    if ('rumination' in s) {
      rumination = s.rumination || null
      ruminationLoad = unit(s.ruminationLoad)
    }
    return snapshot()
  }

  return {
    apply, tick, snapshot, state, loadState, NATURE, DAMPEN,
    stir, care, reevoke, reevokeMany, endSleep, leak, blends, moodText, moodFit, moodBase, resting,
    ruminate, fixate, interrupt, forget, releaseIfLight, ruminateFrom, retarget, pullMood,
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
