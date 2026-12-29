// src/memory/consequence.js
// 后果学习（规格 2.3，对齐虚穹枢 learning.js 的 ACTS / OUTCOMES / LESSON / SURPRISE）。
//
// 之前「习惯」只统计**用了哪些做法**，不评判好坏——它不知道哪种做法让用户高兴过、哪种惹烦过。
// 这里补上「后果」这一层：
//
//   做法（ACTS）：从这一句的样子（长短/反问/分条/贴代码/道歉/共情…）认出它是怎么做的
//   预期（expect）：每种做法有一个「预期后果」，从以前的实际后果学出来（初值 0 = 说不准）
//   后果（_consequence）：用户紧接着的反应就是上一句的后果（好受为正、难受为负）
//   修正：预期按 (实际 − 预期) 的差值挪，差得越多改得越多（LESSON.rate）
//   意外：差值够大就是意外（SURPRISE.at），越意外越惊讶，那一来一回记得越牢
//   心得（lesson）：预期够明确、试过够多次、分在好几天，才算长成一条心得
//
// 好坏不是规定的：同一个做法，在乎的事不同，后果就不同——它自己从用户的反应里学。

import { dayKey, sameDay } from '../core/day.js'

const HOUR = 3600e3
const MAX_PENDING_SCOPES = 100

/** 它这一句是怎么做的（对齐虚穹枢 ACTS）。规则很粗，会看错——看错也算真的看错。 */
export const ACTS = [
  { tag: 'short', name: '简短地回答', test: (t) => t.length > 0 && t.length < 80 },
  { tag: 'medium', name: '不长不短地回答', test: (t) => t.length >= 80 && t.length <= 400 },
  { tag: 'long', name: '长篇详细地回答', test: (t) => t.length > 400 },
  { tag: 'ask', name: '反问用户', test: (t) => /[？?]/.test(t.slice(-40)) },
  { tag: 'list', name: '分条列点', test: (t) => /^\s*(\d+[.、)]|[-•*])\s/m.test(t) },
  { tag: 'code', name: '贴代码', test: (t) => t.includes('```') },
  { tag: 'sorry', name: '道歉', test: (t) => /抱歉|对不起|不好意思/.test(t) },
  { tag: 'joke', name: '开玩笑、语气轻松', test: (t) => /哈哈|嘿嘿|嘻嘻|😄|😂/.test(t) },
  { tag: 'empathy', name: '先共情安慰', test: (t) => /抱抱|摸摸|辛苦了|别难过|理解你|换我也|确实委屈|太不容易|心疼/.test(t) },
  { tag: 'advise', name: '给建议、讲道理', test: (t) => /建议|你可以|不如|其实应该|试试看|第一步|关键在于|按理说/.test(t) },
  { tag: 'tease', name: '打趣、接梗', test: (t) => /笑死|离谱|懂了懂了|好家伙|绷不住|真有你的|不愧是你/.test(t) },
  { tag: 'feelings', name: '说出自己的感受', test: (t) => /我(?:有点|好|很|挺|也)?(?:开心|高兴|难过|生气|害怕|想你|委屈|孤单|感动|不安)/.test(t) },
  { tag: 'unsure', name: '承认自己记不清、不确定', test: (t) => /记不清|不太确定|不确定|不记得|想不起来|不知道/.test(t) },
]

/** 后果的量程（对齐 OUTCOMES.scale）：用户的反应让它好受多少、难受多少。 */
export const OUTCOMES = { scale: 2 }

/** 心得（对齐 LESSON）：预期够了才叫心得。 */
export const LESSON = {
  rate: 0.3,        // 每次修正，预期往实际挪多少
  at: 0.5,          // 预期绝对值到这个量才算「有点明确」
  uses: 3,          // 至少试过几回
  days: 2,          // 至少分在几天（一天里的变化不算数）
  fadeAt: 0.25,     // 预期回到模糊，心得就不灵了
  windowHours: 6,   // 用户反应要在这个窗口内才算后果
  listed: 12,
  halfLifeDays: 60, // 很久没再试过的做法，预期每过这么多天淡一半（只加不减会把一次经历焊死成南墙）
}

/** 意外（对齐 SURPRISE）：差值够大就越惊讶。 */
export const SURPRISE = { at: 0.3, 惊: 0.3 }

export function createConsequence({ now = Date.now, onSurprise = () => {}, onShift = () => {}, timezone = null } = {}) {
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null
  /** 每种做法：v = 预期后果（-1~1，0 = 说不准）；n = 试过几回；days = 分在哪些天；lesson = 已长成的心得。 */
  const acts = {}
  const pendingActs = new Map()   // scope → { tags, at, expected }；null 是旧接口
  let fadedAt = null   // 上次按时间淡化的时刻（进快照，重启后接着算，不白送一段不衰减的时间）

  const round = (v) => Math.round(v * 100) / 100
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  const dayOf = (ts) => dayKey(ts, resolveTimezone())   // 「哪一天」走统一日界，不悄悄跟机器时区

  /** 从这一句认出它是怎么做的（可能好几个 tag 同时成立）。 */
  function tagsOf(text) {
    const clean = String(text || '')
    if (!clean) return []
    return ACTS.filter((a) => a.test(clean)).map((a) => a.tag)
  }

  /** 这种做法的预期后果（几种做法并存时取平均）；没试过 = 0（说不准）。 */
  function expect(tags = []) {
    const known = tags.map((t) => acts[t]).filter((st) => st && st.n)
    if (!known.length) return 0
    return round(known.reduce((sum, st) => sum + st.v, 0) / known.length)
  }

  /**
   * 记下「这一句是怎么做的」，等用户的反应来定后果。
   * @param {string} text 它说的这一句
   * @param {string|null} scope 不透明会话标识；缺省只写入旧接口的 null scope
   * @returns {{ tags: string[], expected: number } | null} 认不出做法就返回 null
   */
  function act(text, scope = null) {
    const tags = tagsOf(text)
    if (!tags.length) return null
    const key = typeof scope === 'string' && scope ? scope : null
    const pending = { tags, at: now(), expected: expect(tags) }
    pendingActs.delete(key)
    pendingActs.set(key, pending)
    if (pendingActs.size > MAX_PENDING_SCOPES) pendingActs.delete(pendingActs.keys().next().value)
    // 习惯：每种做法用了多少次
    for (const tag of tags) {
      const st = acts[tag] || (acts[tag] = { v: 0, n: 0, days: [], lesson: null })
      st.used = (st.used || 0) + 1
    }
    return { tags, expected: pending.expected }
  }

  /**
   * 用户的反应就是上一句的后果。按「实际 − 预期」修正每种做法的预期；差得多就是意外。
   * @param {number} felt 用户反应带来的好坏（正 = 好受，负 = 难受；-1~1）
   * @param {string|null} scope 只结算这个会话的待回应动作
   * @returns {{ result: number, expected: number, surprise: number, tags: string[] } | null}
   *   没有可结算的上一次做法、或时间过了窗口，返回 null（不硬算）
   */
  function consequence(felt, scope = null) {
    const key = typeof scope === 'string' && scope ? scope : null
    const rec = pendingActs.get(key)
    pendingActs.delete(key)   // 只有这个会话紧接着的反应算后果
    if (!rec || !rec.tags.length) return null
    const at = now()
    if (at - rec.at > LESSON.windowHours * HOUR) return null   // 太久了，不算这次的反应
    const raw = Number(felt)
    if (!Number.isFinite(raw)) return null
    const result = round(clamp(OUTCOMES.scale * raw, -1, 1))
    const expected = rec.expected
    const surprise = round(Math.abs(result - expected) / 2)
    const day = dayOf(at)
    for (const tag of rec.tags) {
      const st = acts[tag] || (acts[tag] = { v: 0, n: 0, days: [], lesson: null })
      st.v = round(clamp(st.v + LESSON.rate * (result - st.v), -1, 1))
      st.n += 1
      if (!st.days.some(saved=>sameDay(day,saved))) st.days = [...st.days, day].slice(-30)
      reviseLesson(tag, st)
    }
    if (surprise >= SURPRISE.at) {
      // 意外：惊讶，而且这一来一回值得记住
      onSurprise(SURPRISE['惊'] * surprise)
      onShift({ tag: rec.tags[0], result, expected, surprise })
    }
    return { result, expected, surprise, tags: rec.tags }
  }

  /**
   * 紧接着的那句反应不带好坏（中性、或好坏抵消）：没有后果可学，但这次做法也不能挂着——
   * 否则几小时后一句不相干的情绪会被记到它头上。只放掉，不算一次试过。
   * @returns {boolean} 有没有放掉东西
   */
  function drop(scope = null) {
    const key = typeof scope === 'string' && scope ? scope : null
    const had = pendingActs.has(key)
    pendingActs.delete(key)
    return had
  }

  /** 有没有一次做法在等后果。 */
  function pending() { return pendingActs.size > 0 }

  /** 这个 scope 最近一次待回应动作的时刻。 */
  function pendingAt(scope = null) {
    const key = typeof scope === 'string' && scope ? scope : null
    return pendingActs.get(key)?.at ?? null
  }

  /**
   * 按真实时间淡化：每种做法的预期向 0（说不准）回落，半衰期 LESSON.halfLifeDays。
   * 新的反应照样能把预期推回去——淡化只对「很久没再印证」的结论起作用。
   * 第一次调用只记下起点；时钟倒退不动；落到 fadeAt 以下的心得随之失效。
   * @returns {{ days: number, faded: number }} 这次过了几天、动了几种做法
   */
  function fade() {
    const at = now()
    if (fadedAt === null || !Number.isFinite(fadedAt)) { fadedAt = at; return { days: 0, faded: 0 } }
    const days = (at - fadedAt) / (24 * HOUR)
    if (!(days > 0)) return { days: 0, faded: 0 }
    fadedAt = at
    const keep = Math.pow(0.5, days / LESSON.halfLifeDays)
    let faded = 0
    for (const st of Object.values(acts)) {
      if (!st.n || !st.v) continue
      // 保留不足一分的变化，否则逐日淡化可能永远停在同一个值。
      const v = st.v * keep
      if (v !== st.v) { st.v = v; faded++ }
      // 不动 n 和 days：「试过几回、分在几天」是事实，不会因为时间过去而变；只有预期会淡
    }
    for (const [tag, st] of Object.entries(acts)) reviseLesson(tag, st)
    return { days: round(days), faded }
  }

  /** 预期回到模糊了，已有的心得就不灵了。 */
  function reviseLesson(tag, st) {
    if (!st.lesson) return
    const conf = round(Math.abs(st.v))
    if (conf < LESSON.fadeAt) {
      st.lesson = null
    }
  }

  /** 长成心得的做法：预期够明确、试过够多次、分在好几天。 */
  function lessons() {
    const out = []
    for (const [tag, st] of Object.entries(acts)) {
      if (st.n < LESSON.uses || st.days.length < LESSON.days) continue
      if (Math.abs(st.v) < LESSON.at) continue
      const spec = ACTS.find((a) => a.tag === tag)
      out.push({
        tag,
        name: spec ? spec.name : tag,
        sign: Math.sign(st.v),
        value: round(st.v),
        times: st.n,
        days: st.days.length,
        text: `${spec ? spec.name : tag}${st.v > 0 ? '多半让人满意' : '多半惹人不快'}（试过 ${st.n} 回，${st.days.length} 天）`,
      })
    }
    return out.sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, LESSON.listed)
  }

  /** 习惯清单：用过哪些做法、各多少次（对齐「习惯」的统计口径）。 */
  function habits() {
    return Object.entries(acts)
      .filter(([, st]) => st.used)
      .map(([tag, st]) => {
        const spec = ACTS.find((a) => a.tag === tag)
        return { tag, name: spec ? spec.name : tag, used: st.used, expect: st.n ? round(st.v) : null }
      })
      .sort((a, b) => b.used - a.used)
  }

  function state() {
    return JSON.parse(JSON.stringify({ acts, pendingActs: [...pendingActs], fadedAt }))
  }

  function loadState(s) {
    if (!s || typeof s !== 'object') return
    if (s.acts && typeof s.acts === 'object') {
      for (const k of Object.keys(acts)) delete acts[k]
      Object.assign(acts, s.acts)
    }
    pendingActs.clear()
    if (Array.isArray(s.pendingActs)) {
      for (const pair of s.pendingActs) {
        if (!Array.isArray(pair) || pair.length !== 2) continue
        const [rawScope, rec] = pair
        if (!rec || !Array.isArray(rec.tags) || !Number.isFinite(rec.at) || !Number.isFinite(rec.expected)) continue
        const scope = typeof rawScope === 'string' && rawScope ? rawScope : null
        pendingActs.delete(scope)
        pendingActs.set(scope, { tags: [...rec.tags], at: rec.at, expected: rec.expected })
      }
    }
    // 旧快照只有 lastAct。没有归属时只能由无会话的旧接口处理。
    if (!pendingActs.has(null) && s.lastAct && Array.isArray(s.lastAct.tags)
        && Number.isFinite(s.lastAct.at) && Number.isFinite(s.lastAct.expected)) {
      pendingActs.set(null, { tags: [...s.lastAct.tags], at: s.lastAct.at, expected: s.lastAct.expected })
    }
    while (pendingActs.size > MAX_PENDING_SCOPES) pendingActs.delete(pendingActs.keys().next().value)
    fadedAt = Number.isFinite(Number(s.fadedAt)) && s.fadedAt !== null ? Number(s.fadedAt) : null
  }

  function snapshot() {
    return { habits: habits(), lessons: lessons() }
  }

  return { act, consequence, drop, pending, pendingAt, fade, expect, tagsOf, lessons, habits, snapshot, state, loadState }
}
