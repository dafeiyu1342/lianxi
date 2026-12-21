// src/emotion/emotion.js
// 情绪系统 —— 忠实采用虚穹枢的 NATURE + DAMPEN + 项目约定四条回落机制。
//
// 设计（对齐虚穹枢 emotion.js 语义）：
//   - 13 维情绪，每维 0~1（有上限，在范围内涨落）
//   - NATURE：每种情绪来得快慢(onset)、退得快慢(half)、好受还是难受(v) 都不同
//     —— 这就是「关联但计算方式不一样」：不是统一公式，而是每维自己的天性
//   - DAMPEN：不对称互压表——喜冲淡悲 0.5、悲冲淡喜 0.4、怒冲淡恐 0.3……
//     一种情绪升起时冲淡另一种，只冲一部分（最多 DAMPEN_MAX_SHARE），所以能共存
//   - 项目约定四条回落：基线半衰期 tauH=4h / 新鲜窗口≤10min 不续命 / 互压 / 封顶±0.25

export const BASIC = ['喜', '怒', '忧', '思', '悲', '恐', '惊']
export const SOCIAL = ['羞愧', '内疚', '自豪', '感激', '孤单', '无聊']
export const EMOTIONS = [...BASIC, ...SOCIAL]

// v：好受(+)/难受(-)；onset：一次变化真正起效多少；half：多少小时减半
// keep：聊完一轮留多少（惊例外，一闪而过）
export const NATURE = {
  喜: { v: 1, onset: 0.9 },
  怒: { v: -0.7, onset: 0.9 },
  忧: { v: -0.6, onset: 0.6 },
  思: { v: 0, onset: 0.7 },
  悲: { v: -1, onset: 0.6 },
  恐: { v: -0.8, onset: 0.9 },
  惊: { v: 0, onset: 1, keep: 0.3, half: 0.5 },
  羞愧: { v: -0.6, onset: 0.9 },
  内疚: { v: -0.7, onset: 0.6 },
  自豪: { v: 0.8, onset: 0.8 },
  感激: { v: 0.8, onset: 0.7 },
  孤单: { v: -0.6, onset: 0.5 },
  无聊: { v: -0.3, onset: 0.6 },
}
const FADE = { keep: 0.7, half: 4 }
for (const n of Object.keys(NATURE)) {
  NATURE[n] = { keep: FADE.keep, half: FADE.half, ...NATURE[n] }
}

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
const TAU_H = 4                 // 基线半衰期（小时）
const FRESH_WINDOW_MIN = 10     // 新鲜窗口（分钟），窗口内不因新事件续命
export const MAX_DELTA = 0.25   // 每维单次变化上限（项目约定回落规则）

// ---- 以下逐条对齐虚穹枢 emotion.js / psyche.js ----
// 共同的退去速度；要紧的事退得慢：half × (1 + 在乎 × slowByCare)
export const FADE_EMOTION = { slowByCare: 3 }
// 两种感受同时都在 BLEND_AT 以上：就是“又……又……”。混成什么细腻的感受由它自己说，不查表
export const BLEND_AT = 0.2
// 记忆里带的情绪会自己淡：难受的比好受的淡得快（褪色情感偏差），按真实时间
export const AFFECT = { posHalfDays: 60, negHalfDays: 25, drop: 0.03 }
// 心境：情绪留下的慢底色，-1 到 1。每次情绪起伏推它一点，自己慢慢回到平和，睡一觉缓和一些
export const MOOD = { impulse: 0.15, halfLifeHours: 36, sleepEase: 0.7, congruence: 0.5 }
// 压着的情绪：它决定不流露的难受，积在心里，慢慢才散；多了会漏出来
export const PENT = { negative: ['怒', '悲', '忧', '恐', '羞愧', '内疚', '孤单'], maxHold: 0.7, halfLifeHours: 72, leakAt: 0.4, leakChance: 0.3, leakShare: 0.6 }
// 反刍：忧和悲加起来到这个程度，空闲时会一遍遍想同一件难受的事；听到别的话题有一半机会被打断。
// 血清素低时门槛更低。反刍耗神，也慢慢压低血清素
export const RUMINATE = { from: 0.3, breakChance: 0.5, strain: 0.04, ht: 0.02 }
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

export function createEmotion({ now: readTime = Date.now } = {}) {
  let dims = Object.fromEntries(EMOTIONS.map((e) => [e, 0]))
  let freshWindowOpenedAt = -Infinity
  let mood = 0                 // 心境 -1~1
  let drift = 0                // 长期心境（底色跟着它极慢地挪）
  let pent = {}                // 压着没流露的情绪
  let stake = {}               // 为要紧的事起的情绪：退得慢
  let rumination = null        // 正在反复想的那件难受的事（记忆节点 id）

  const e = (name) => dims[name] || 0

  /** 心境的底色：这段日子过得怎么样。 */
  function moodBase() {
    return round3(Math.max(-SETPOINT.max, Math.min(SETPOINT.max, SETPOINT.drift * drift)))
  }

  /**
   * 一种感受起来了（对齐 _stir）。来得慢的打折扣；心境好时好受的更容易起来，低落时难受的更容易；
   * 累了难受的来得更猛；血清素高难受的来得慢。hold 是决定不流露的比例，难受的那部分压进心里。
   * 它会冲淡相克的感受，也推着心境走一点。返回实际起来了多少。
   */
  function stir(name, amount, { hold = 0, energy = 1, ht = 0.5, max = null, recalled = false } = {}) {
    const nature = NATURE[name]
    if (!nature || !(amount > 0)) return 0
    const bias = Math.max(0.3, 1 + MOOD.congruence * mood * Math.sign(nature.v))
    const tired = nature.v < 0 ? 1 + BODY.irritable * (1 - energy) : 1
    // 血清素高，难受的来得慢一点；低，来得猛一点（chemEffect(ht) = 1 + (ht-0.5)/0.5）
    const calm = nature.v < 0 ? Math.max(0.2, 2 - (1 + (ht - 0.5) / 0.5)) : 1
    let gain = Math.min(1, Math.min(1, amount) * nature.onset * bias * tired * calm)
    // max：这次最多把这一维推到多高（重新唤起用）。已经在上面了就不再推
    if (max !== null) gain = Math.min(gain, Math.max(0, max - e(name)))
    if (!(gain > 0)) return 0
    const held = PENT.negative.includes(name) ? gain * Math.min(PENT.maxHold, hold) : 0
    dims[name] = clamp(round2(e(name) + gain - held), 0, 1)
    if (held) pent[name] = round2(Math.min(1, (pent[name] || 0) + held))
    for (const [from, to, share] of DAMPEN) {
      // 只冲淡一部分：悲喜可以同时在
      if (from === name && e(to)) dims[to] = round2(Math.max(0, e(to) - Math.min(gain * share, e(to) * DAMPEN_MAX_SHARE)))
    }
    // 心境已经偏到这一边了，同样的事再推它推得少（习惯了）；往回推的照常
    const room = 1 - Math.max(0, mood * Math.sign(nature.v))
    // 想起旧事会再次激起感受。长期心境已经在原经历发生时结算过，不重复累加。
    if (!recalled) mood = Math.max(-1, Math.min(1, mood + MOOD.impulse * nature.v * gain * room))
    return gain
  }

  // 一次情绪事件：delta = { 情绪名: 变化量 }，变化量可正可负
  // ctx：{ hold 不流露的比例, energy 精神 0~1, ht 血清素水平 }；缺省为中性，行为与旧版一致
  function apply(delta, { now = readTime(), hold = 0, energy = 1, ht = 0.5 } = {}) {
    const gains = {}
    for (const [dim, raw] of Object.entries(delta)) {
      if (!(dim in dims)) continue
      const amount = clamp(raw, -MAX_DELTA, MAX_DELTA)
      if (amount > 0) {
        const g = stir(dim, amount, { hold, energy, ht, max: e(dim) + MAX_DELTA })
        if (g > 0) gains[dim] = g
      } else if (amount < 0) {
        dims[dim] = clamp(round2(e(dim) + amount * (NATURE[dim]?.onset ?? 0.8)), 0, 1)
      }
    }

    // 新鲜窗口：开启后 ≤10min 内不因新事件重置（不续命）
    if (now - freshWindowOpenedAt >= FRESH_WINDOW_MIN * 60e3) {
      freshWindowOpenedAt = now
    }
    return { ...snapshot(), gains }
  }

  /** 为要紧的事起的情绪退得慢：记下这种情绪背后的在乎程度。 */
  function care(name, weight) {
    if (!(name in dims) || !(weight > 0)) return
    stake[name] = round2(Math.max(stake[name] || 0, weight))
  }

  /**
   * 想起一段带情绪的记忆，那份情绪被重新唤起一点（REEVOKE）。k 是调用方给的折扣（提取强度，走神弱）；
   * scale 是习惯化的倍数（同一条记忆被反复想起越来越淡，调用方算）。
   * 刹车：只能唤起到「记忆里的强度 × k」，不叠加到超过它——想起一件事，不会比当时更强烈。
   */
  function reevoke(name, value, k = 1, ctx = {}, scale = 1) {
    if (!NATURE[name]) return 0
    const v = Number(value) || 0
    const s = Number.isFinite(Number(scale)) ? Math.max(0, Number(scale)) : 1
    return stir(name, v * REEVOKE * k * s, { ...ctx, max: v * k, recalled: true })
  }

  // 随时间回落：每维按自己的 half 半衰期退到 0（平静）；为要紧的事起的退得慢
  function tick(dtMin, { asleep = false, load = 0.5 } = {}) {
    let tauFactor = 1
    if (asleep) tauFactor *= 0.5
    if (load > 0.8) tauFactor *= 0.5
    const hours = dtMin / 60
    for (const dim of EMOTIONS) {
      const half = NATURE[dim]?.half ?? 4
      const slow = dim === '惊' ? 1 : 1 + FADE_EMOTION.slowByCare * (stake[dim] || 0)
      const tau = TAU_H * tauFactor * (half / 4) * slow  // 各维半衰期不同（天性）
      const k = 1 - Math.pow(0.5, hours / tau)
      const next = dims[dim] - dims[dim] * k
      dims[dim] = next < 0.02 ? 0 : clamp(next, 0, 1)
      if (!dims[dim] && stake[dim]) delete stake[dim]
    }
    // 压着的慢慢散
    for (const name of Object.keys(pent)) {
      const next = pent[name] * 0.5 ** (hours / PENT.halfLifeHours)
      if (next < 0.02) delete pent[name]
      else pent[name] = next
    }
    // 底色跟着长期的心境极慢地挪；心境回到底色
    drift = drift + (mood - drift) * (1 - 0.5 ** (hours / 24 / SETPOINT.driftDays))
    const base = moodBase()
    mood = base + (mood - base) * 0.5 ** (hours / MOOD.halfLifeHours)
    return snapshot()
  }

  /** 睡一觉：情绪退到三成，心境缓和，反刍的事放下。 */
  function endSleep() {
    for (const name of EMOTIONS) dims[name] = round2(e(name) * 0.3)
    const base = moodBase()
    mood = round2(base + (mood - base) * MOOD.sleepEase)
    rumination = null
    return snapshot()
  }

  /** 压着的情绪积多了，会在不相干的时候漏出来。返回漏出来的那种，或 null。 */
  function leak(random = Math.random) {
    const total = Object.values(pent).reduce((a, b) => a + b, 0)
    if (total < PENT.leakAt || random() >= PENT.leakChance * total) return null
    const [name, value] = Object.entries(pent).sort((a, b) => b[1] - a[1])[0]
    const amount = round2(value * PENT.leakShare)
    pent[name] = round2(value - amount)
    dims[name] = round2(Math.min(1, e(name) + amount))
    return { name, amount }
  }

  /** 同时在的几种感受：“又……又……”。混成什么由它自己体会，不查表。 */
  function blends() {
    const on = EMOTIONS.filter((n) => e(n) >= BLEND_AT).sort((a, b) => e(b) - e(a))
    const out = []
    for (let i = 0; i < on.length; i++) {
      for (let j = i + 1; j < on.length; j++) out.push({ name: `又${on[i]}又${on[j]}`, value: round2(Math.min(e(on[i]), e(on[j]))) })
    }
    return out.sort((a, b) => b.value - a.value).slice(0, 3)
  }

  function moodText() {
    const m = mood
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

  /**
   * 空闲时又想起那件事吗？门槛以下、或那件事已不存在（exists(id) 为 false）就放下；
   * 否则以 min(0.9, 忧+悲) 的机会返回要反刍的记忆 id。调用方负责耗神与压低血清素（RUMINATE.strain / RUMINATE.ht）。
   */
  function ruminate({ random = Math.random, ht = 0.5, exists = () => true } = {}) {
    if (heavy() < ruminateFrom(ht) || (rumination && !exists(rumination))) rumination = null
    if (rumination && random() < Math.min(0.9, heavy())) return rumination
    return null
  }

  /** 心里不沉了、或那件事已不存在：放下（不管这次有没有在空闲里想）。 */
  function releaseIfLight({ ht = 0.5, exists = () => true } = {}) {
    if (heavy() < ruminateFrom(ht) || (rumination && !exists(rumination))) rumination = null
    return rumination
  }

  /** 想到一件难受的事，又正心里沉：陷进去（反复想）。调用方已确认它带的是难受的情绪、且没放下过。 */
  function fixate(id, { ht = 0.5 } = {}) {
    if (heavy() >= ruminateFrom(ht)) { rumination = id; return true }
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
    return {
      dims: { ...dims },
      freshWindowOpen: readTime() - freshWindowOpenedAt < FRESH_WINDOW_MIN * 60e3,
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

  function loadState(s) {
    if (!s || typeof s !== 'object') return snapshot()   // 坏数据（数字/字符串/空）：不动现有状态
    if (s && s.dims) {
      for (const [k, v] of Object.entries(s.dims)) {
        if (k in dims) dims[k] = clamp(Number(v) || 0, 0, 1)
      }
    }
    if (s && 'freshWindowOpenedAt' in s) freshWindowOpenedAt = Number.isFinite(s.freshWindowOpenedAt) ? s.freshWindowOpenedAt : -Infinity
    if (s && Number.isFinite(Number(s.mood))) mood = clamp(Number(s.mood), -1, 1)
    if (s && Number.isFinite(Number(s.drift))) drift = clamp(Number(s.drift), -1, 1)
    if (s && s.pent) pent = Object.fromEntries(Object.entries(s.pent).filter(([k]) => k in dims).map(([k, v]) => [k, clamp(Number(v) || 0, 0, 1)]))
    if (s && s.stake) stake = Object.fromEntries(Object.entries(s.stake).filter(([k]) => k in dims).map(([k, v]) => [k, clamp(Number(v) || 0, 0, 1)]))
    if (s && 'rumination' in s) rumination = s.rumination || null
    return snapshot()
  }

  return {
    apply, tick, snapshot, loadState, NATURE, DAMPEN,
    stir, care, reevoke, endSleep, leak, blends, moodText, moodFit, moodBase,
    ruminate, fixate, interrupt, forget, releaseIfLight, ruminateFrom, retarget, pullMood,
  }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
