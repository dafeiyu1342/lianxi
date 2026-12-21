// src/loop/desire.js
// 欲望 —— 完整对齐虚穹枢 desire.js + memory.js 的欲望机制（触 → 受 → 爱 → 取）。
//
// 取法古籍（同虚穹枢）：
//   《礼记·乐记》“感于物而动，性之欲也”：没有事先装好的欲望，被事物触动了才生出来。
//   十二因缘“触 → 受 → 爱 → 取”：感受够深才生欲望（bornFrom），再被触动就抓得更紧（rate）。
//   荀子“欲不待可得”：刚生出来的两天里，得不到的会越来越想（求不得）。
//   得到了会满足，欲望退下去，过些时候又慢慢长回来（欲壑难填）；久求不得、不再被触动，慢慢放下。
//
// 这些都是心里的牵引，不是命令：可以顺着，也可以不理，或者自己决定放下。

import { tokenize, similarity } from '../memory/tokens.js'

const DAY = 24 * 3600e3
const round3 = (v) => Math.round(v * 1000) / 1000

export const DESIRE = {
  born: 0.6,       // 受生爱：感受多强，欲望一生出来就有它的这么多
  bornFrom: 0.25,  // 感受低于这个，不足以生出欲望
  rate: 0.3,       // 又被触动一次，欲望往 1 涨这么多（取）
  longDays: 2,     // 求不得：刚生出来的两天里，得不到会越来越想
  longPerDay: 0.12,
  halfDays: 6,     // 过了这段又没再被触动，慢慢放下：每 halfDays 天减半
  repeatHalfMs: 30 * 60e3, // 短时重复的适应每半小时减半
  satedHalfMs: 6 * 3600e3, // 刚得到的事暂时少牵动注意力
  sated: 0.2,      // 得到了，欲望退到原来的这么多；之后照样会慢慢长回来
  floor: 0.06,     // 低于这个就算放下了
  sameAt: 0.4,     // 和已有的欲望这么像，就是同一个
  max: 30,
  shown: 6,
  pull: 0.6,       // 最强的欲望让人坐不住：自己的时间来得更快
  drift: 0.7,      // 走神时被最强的欲望牵着走的机会 = 强度 × drift
  letGo: 0.5,      // 自己决定放下：一下子只能放掉这么多（剩一半），再被勾起还会回来
}

/** 强度说成人话。 */
export function wantWord(w, sign) {
  if (sign < 0) return w >= 0.6 ? '很不想再' : '不想再'
  return w >= 0.7 ? '特别想' : w >= 0.4 ? '很想' : '有点想'
}

const unit = (v, fallback = 0) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback

// 只下调自主活动的倾向。精力充足、没有压力或负向感受时沿用原概率。
export function initiative(frame = {}) {
  const energy = unit(frame.energy, 1)
  const distress = unit(-frame.valence) * (.5 + .5 * unit(frame.arousal))
  return (.5 + .5 * energy) * (1 - .4 * unit(frame.stress)) * (1 - .5 * distress)
}

function unsated(w, t) {
  if (!Number.isFinite(w?.gotAt)) return 1
  return 1 - .5 * .5 ** (Math.max(0, t - w.gotAt) / DESIRE.satedHalfMs)
}

export function createDesire({ now = Date.now, regulation = () => ({}) } = {}) {
  let wants = []          // { id, text, sign, w, born, n, got, last, gotAt, peak, letGo }
  let wantStep = null     // 上次按真实时间推进的时刻（从有了第一个欲望起开始算；null=还没开始）
  let seq = 0

  /** 已有的欲望里，和这件事像、方向也一样的那一条。 */
  function wantFor(text, sign = 1) {
    const tokens = tokenize(String(text || ''))
    if (!tokens.size) return null
    let best = null
    let score = 0
    for (const w of wants) {
      if (w.sign !== sign) continue
      const s = similarity({ text: w.text }, tokens)
      if (s > score) { score = s; best = w }
    }
    return score >= DESIRE.sameAt ? best : null
  }

  /** 已有的欲望里，有没有和这件事像、方向也一样的（不加深，只问）。 */
  function has(text, sign = 1) {
    return wantFor(text, sign) !== null
  }

  /**
   * 生出或加深一个欲望。sign 1 是想要，-1 是不想再遇到。amount 是这次被触动多深 0~1。
   * wanting：想要靠多巴胺——多巴胺高时欲望长得快（喜欢不靠它）；默认 1（基线）。
   * 兼容旧接口：strength 等价于 amount。
   */
  function want(text, { amount, strength, sign = 1, wanting = 1 } = {}, implicit = false) {
    const clean = String(text || '').trim().slice(0, 60)
    const x = Math.min(1, Number(amount ?? strength ?? 0.5) || 0)
    if (!clean || x <= 0) return null
    const t = advance()
    let wantingK = Number.isFinite(Number(wanting)) ? Math.max(0, Number(wanting)) : 1
    let w = wantFor(clean, sign)
    // 只在真实触动时结算适应。直接说出的想要仍按原强度累积。
    if (implicit) {
      if (w && Number.isFinite(w.last)) wantingK *= 1 - .5 * .5 ** (Math.max(0, t - w.last) / DESIRE.repeatHalfMs)
      if (sign > 0) wantingK *= initiative(regulation()) * unsated(w, t)
    }
    if (w) {
      w.w = round3(Math.min(1, w.w + DESIRE.rate * x * (1 - w.w) * wantingK))   // 取：一再想要，抓得更紧
      w.n++
    } else {
      w = { id: `w_${seq++}`, text: clean, sign, w: round3(Math.min(1, DESIRE.born * x * wantingK)), born: t, n: 1, got: 0 }
      wants.push(w)
      if (wants.length > DESIRE.max) {
        wants.sort((a, b) => b.w - a.w)
        wants.length = DESIRE.max
      }
    }
    w.last = t
    return w
  }

  /** 受生爱：感受够深才生出欲望；好受的想再要，难受的想避开。 */
  function feel(about, total, valence = 1, opts = {}) {
    if (!about || !(total >= DESIRE.bornFrom)) return null
    return want(about, { ...opts, amount: total, sign: valence >= 0 ? 1 : -1 }, true)
  }

  /** 自己决定放下：放不干净，一次只能松一截；不再去勾它，就会自己淡下去。 */
  function letGo(text, sign = 1) {
    const t = advance()
    const w = wantFor(text, sign) || wantFor(text, -sign)
    if (!w) return null
    w.w = round3(w.w * DESIRE.letGo)
    w.last = t - DESIRE.longDays * DAY   // 不再越想越想，直接开始淡
    w.letGo = (w.letGo || 0) + 1
    return w
  }

  /**
   * 想要的得到了：欲望退下去，但不会没有；之后会慢慢长回来。
   * 接受 id（旧接口）或文本。返回 { want, unexpected }：unexpected 是“没料到”的程度
   * （头一回得到最意外，得到过好几回就在意料之中），调用方据此给多巴胺（CHEM.daSatisfy × unexpected）。
   */
  function satisfy(idOrText) {
    const t = advance()
    const w = wants.find((x) => x.id === idOrText) || wantFor(idOrText, 1)
    if (!w) return null
    w.peak = Math.max(w.peak || 0, w.w)
    w.w = round3(w.w * DESIRE.sated)
    const unexpected = 1 / (1 + (w.got || 0))
    w.got = (w.got || 0) + 1
    w.last = t
    w.gotAt = w.last
    return { ...view(w), unexpected }
  }

  /**
   * 按真实时间：刚生出的欲望得不到会越来越想；久不被触动就慢慢放下；得到过的会慢慢长回来。
   * （按实际流逝的天数增量推进，可以任意频率调用；中间值不取整，避免小步长被舍入吃掉。）
   */
  function advance() {
    const t = Math.max(wantStep ?? -Infinity, now())
    const last = wantStep ?? t
    wantStep = t
    if (t <= last) return t
    for (const w of wants) {
      // 一拍可能跨过两天的分界。分别按实际时长计算向上趋近和向下衰减。
      const end = w.sign > 0 && w.w > 0 && Number.isFinite(w.last)
        ? Math.max(last, Math.min(t, w.last + DESIRE.longDays * DAY)) : last
      if (end > last) {
        const top = Number.isFinite(w.gotAt) ? Math.max(DESIRE.sated, w.peak || .5) : 1
        const growth = -Math.expm1(-DESIRE.longPerDay * (end - last) / DAY)
        w.w += growth * Math.max(0, top - w.w)
      }
      if (t > end) w.w *= .5 ** ((t - end) / DAY / DESIRE.halfDays)
    }
    // 刚满足时可能暂低于阈值；恢复期间不因多来一次心跳就被删掉。
    wants = wants.filter(w => w.w >= DESIRE.floor ||
      (w.sign > 0 && w.w > 0 && t < w.last + DESIRE.longDays * DAY))
    return t
  }

  function tick() { advance() }

  // 展示的是原强度。选择时优先尚未满足的正向愿望，不把临时抑制写回记忆。
  function candidate() {
    const t = Math.max(wantStep ?? -Infinity, now())
    let selected = null, weight = 0
    for (const w of wants) {
      if (w.sign <= 0) continue
      const current = w.w * unsated(w, t)
      if (current > weight) { selected = w; weight = current }
    }
    return { selected, weight }
  }

  function strongest() {
    const { selected } = candidate()
    return selected && view(selected)
  }

  function level(frame = regulation()) {
    return candidate().weight * DESIRE.pull * initiative(frame)
  }

  function pulled(random = Math.random, frame = regulation()) {
    const { selected, weight } = candidate()
    return selected && random() < weight * DESIRE.drift * initiative(frame) ? view(selected) : null
  }

  function view(w) {
    return {
      id: w.id, text: w.text, sign: w.sign,
      strength: w.w, weight: w.w, got: w.got || 0, n: w.n, word: wantWord(w.w, w.sign),
      born: w.born, last: w.last, letGo: w.letGo || 0, lastSatisfied: w.gotAt ?? w.born,
    }
  }

  /** 它现在想要的，越想要越靠前。 */
  function snapshot(limit = DESIRE.shown) {
    return [...wants].sort((a, b) => b.w - a.w).slice(0, limit).map(view)
  }

  function loadState(s) {
    if (!s) return
    if (Array.isArray(s.wants)) wants = s.wants.map((w) => ({ ...w }))
    wantStep = s.wantStep != null && Number.isFinite(Number(s.wantStep)) ? Number(s.wantStep) : null
    // 旧快照没有 seq。裁剪后编号可能不连续，不能直接用长度当作下一个 ID。
    seq = Number.isSafeInteger(s.seq) && s.seq >= 0 ? s.seq : 0
    for (const w of wants) {
      const n = Number(/^w_(\d+)$/.exec(w.id)?.[1])
      if (Number.isSafeInteger(n)) seq = Math.max(seq, n + 1)
    }
  }

  function state() {
    return { wants: wants.map((w) => ({ ...w })), wantStep, seq }
  }

  return { want, feel, letGo, satisfy, tick, strongest, level, pulled, has, snapshot, state, loadState }
}
