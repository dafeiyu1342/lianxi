// src/emotion/psyche.js
// 心理的“身体”与“性格” —— 逐条对齐虚穹枢 psyche.js + memory.js 的 心理 一节。
//
// 虚穹枢**没有性格维度**：以前写死的性格轴、需要、信任都被删掉了（旧值只收进 legacy 备查）。
// 它是什么样的人，是从它自己的经历里长出来的：
//   · 在乎（CARE）：为什么事动了情，用自己的话记下来；同样的事常让它动情就越来越在乎，很久碰不到就淡了；
//     越在乎，这类事带来的感受越强（乘 0.5 + 在乎）。没有预先写好的在乎清单。
//   · 习惯化与敏感化（HABIT）：同一类事接连发生，每次都习惯一点（越来越淡）；够强烈的（不分好受难受）同时在敏感化；
//     谁占上风看强度，不看好坏；次数按真实时间淡忘。
//   · 关切（CONCERN）：和“我自己”有关的事，在乎得快一点（只是倾向）。
//   · 感染（CONTAGION）：它觉得用户此刻是什么情绪，那份情绪会传过来一点，越熟传得越多（亲近度 closeness）。
//   · 习惯（HABITS）：它实际最常用的几种做法——这就是它的习惯，不评好坏。
//   · 身体：核心感受（好受/难受 × 激动/平静）+ 有没有精神；累了难受的感受来得更猛（在 emotion.js）。
//
// 这里只有规则，不规定它该有什么感受、该在乎什么、该是什么性格。

import { tokenize, similarity } from '../memory/tokens.js'
import { NATURE, AROUSAL, BODY } from './emotion.js'
import { alternateDay, dayKey, sameDay } from '../core/day.js'

export const CARE = { start: 0.5, rate: 0.3, halfDays: 30, floor: 0.05, sameAt: 0.35, max: 40, shown: 6 }
export const HABIT = {
  halfDays: 3, fade: 0.35, sensitize: 0.15, maxSense: 4, strongAt: 0.6,
  burstHalfMinutes: 8, burstWeight: 1.6, limit: 160,
}
export const CONTAGION = { rate: 0.25 }
export const CONCERN = { self: 0.5 }
export const HABITS = { shown: 4, minTimes: 3 }
// 亲近度：聊过的日子和来回越多越熟
export const VOICE = { daysToClose: 10, turnsToClose: 200 }

// 和“我自己”有关
export const ABOUT_SELF = /(?<![帮给让叫对和跟替])我(?!们)|\b(i|i'm|my|me)\b/i

// 它的做法（对齐 learning.js ACTS）：按自己说的话归类，或按用了什么工具归类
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
  { tag: 'recall', name: '先去翻记忆', tools: ['recall', 'read_source'] },
  { tag: 'web', name: '上网查', tools: ['web_search', 'deep_search', 'read_page', 'image_search', 'view_image', 'search'] },
  { tag: 'draw', name: '画画', tools: ['draw', 'paint'] },
  { tag: 'silent', name: '已读不回', tools: ['no_reply'] },
]

const round = (v) => Math.round(v * 100) / 100
const round3 = (v) => Math.round(v * 1000) / 1000
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const DAY = 24 * 3600e3

/** 亲近度 0~1：聊过的日子和来回越多越熟。 */
export function closeness(days, turns) {
  return Math.min(1, 0.5 * (1 - Math.exp(-days / VOICE.daysToClose)) + 0.5 * (1 - Math.exp(-turns / VOICE.turnsToClose)))
}

export function closenessText(c) {
  return c < 0.15 ? '刚认识' : c < 0.4 ? '有点熟了' : c < 0.7 ? '挺熟的' : '很熟'
}

const unit = (n, fallback = 0) => Number.isFinite(n) ? clamp(n, 0, 1) : fallback

// 睡眠和面板共用这份激动度。困意已由身体时钟独立计算，不能再从挡睡信号里扣一次。
export function emotionArousal(dims) {
  let quiet = 1, peak = 0
  for (const [name, weight] of Object.entries(AROUSAL)) {
    const activation = weight * unit(dims?.[name])
    peak = Math.max(peak, activation)
    quiet *= 1 - activation
  }
  const active = .7 * peak + .3 * (1 - quiet)
  return 1 - (1 - active) ** 1.6
}

// 弱感受按原强度计入，强烈的混合感受按正负占比计算，避免多一个近义维度就推向极端。
export function coreAffect({ dims = {}, mood = 0, energy = 1 } = {}) {
  energy = unit(energy, 1)
  mood = Number.isFinite(mood) ? clamp(mood, -1, 1) : 0
  let balance = 0, magnitude = 0, positive = 0, negative = 0
  for (const [name, spec] of Object.entries(NATURE)) {
    const strength = unit(dims?.[name])
    balance += spec.v * strength
    magnitude += Math.abs(spec.v) * strength
    if (spec.v < 0) negative = Math.max(negative, strength)
    if (spec.v > 0) positive = Math.max(positive, strength)
  }
  const valence = round(.35 * mood + .65 * balance / Math.max(1, magnitude))
  const arousal = round(clamp(BODY.rest + BODY.feel * emotionArousal(dims) - BODY.tiredDrag * (1 - energy), 0, 1))
  const mixed = Math.abs(valence) < .1 && Math.min(positive, negative) >= .1
  const text = mixed ? '心绪交织' : valence >= 0.1 ? (arousal >= 0.5 ? '兴奋' : '放松、满足')
    : valence <= -0.1 ? (arousal >= 0.5 ? '紧张、烦躁' : '低落、没劲')
      : arousal >= 0.5 ? '心里绷着' : energy < 0.4 ? '犯困、没精神' : '平静'
  return { valence, arousal, energy, text }
}

export function createPsyche({ now = Date.now, timezone = null } = {}) {
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null
  let cares = []          // { text, w, v, n, at }
  let habit = Object.create(null)   // 主题只作内部索引，短时重复与长期习惯分别衰减
  let used = {}           // { actTag: 次数 } 它实际用过的做法
  let chatDays = new Set()
  // 宿主已确认完成的私聊轮次。旧快照中的工具尝试次数不能当作成功回执。
  let rounds = { turns:0, chatDays:0, codeCount:0, searchCount:0, used:{} }
  let turns = 0
  let stepAt = null
  let reframeSkill = 0    // 换个角度想通的本事：越练越会（0~1）

  // ---------- 在乎 ----------

  /** 它在乎的事里，和这件事像的那一条。 */
  function careFor(about) {
    const text = String(about || '').trim()
    if (!text) return null
    const tokens = tokenize(text)
    let best = null
    let score = 0
    for (const c of cares) {
      const sim = similarity({ text: c.text }, tokens)
      if (sim > score) { score = sim; best = c }
    }
    return score >= CARE.sameAt ? best : null
  }

  /** 为这件事动了情：记进在乎的事，动得越多越在乎。felt 是这次动情的量，valence 是好受(+)还是难受(-)。 */
  function careAbout(about, felt, valence = 0) {
    const text = String(about || '').trim().slice(0, 60)
    if (!text || !(felt > 0)) return null
    let c = careFor(text)
    if (!c) {
      c = { text, w: CARE.start, v: 0, n: 0, at: now() }
      cares.push(c)
      if (cares.length > CARE.max) {
        cares.sort((x, y) => y.w - x.w)
        cares.length = CARE.max
      }
    }
    // 关切：和“我自己”有关的事，在乎得快一点
    const concern = ABOUT_SELF.test(text) ? 1 + CONCERN.self : 1
    c.w = round3(Math.min(1, c.w + CARE.rate * concern * Math.min(1, felt) * (1 - c.w)))
    c.v = round(c.v + (Math.sign(valence) - c.v) / (c.n + 2))
    c.n++
    c.at = now()
    return c
  }

  /** 它在乎的事，越在乎越靠前。 */
  function caresView(limit = CARE.shown) {
    return [...cares].sort((x, y) => y.w - x.w).slice(0, limit).map((c) => ({ text: c.text, weight: round3(c.w), valence: c.v, n: c.n }))
  }

  // ---------- 习惯化与敏感化 ----------

  // 对自己的反应和对方的情绪分别判断转折。自己仍在思考时，也能听出对方已经转悲为喜。
  function repetition(last, peak, valence, at) {
    const direction = Math.sign(valence)
    const elapsed = Number.isFinite(last?.at) ? at - last.at : Infinity
    const same = elapsed >= 0 && last?.direction === direction
    const burst = same ? (last.burst || 0) * .5 ** (elapsed / (60000 * HABIT.burstHalfMinutes)) : 0
    const novelty = peak > 0 ? clamp((peak - (last?.peak || 0)) / peak, 0, 1) : 0
    const recent = 1 / (1 + HABIT.burstWeight * burst * (1 - novelty))
    return { recent, state: { at, direction, burst: Math.min(12, burst + 1), peak } }
  }

  // 一件事只累积一次长期习惯。短时折减只作用于同向的重复，新转折立即恢复敏感度。
  function adapt(key, intensity, valence = 0, incoming = null) {
    const h = habit[key] || { n: 0, s: 0 }
    const x = clamp(Number(intensity) || 0, 0, 1)
    const k = (1 + HABIT.sensitize * Math.min(h.s || 0, HABIT.maxSense)) / (1 + HABIT.fade * h.n)
    const at = now()
    const own = repetition(h, x, valence, at)
    const other = incoming ? repetition(h.other, incoming.peak, incoming.valence, at) : null
    // 用插入顺序限制主题总量，避免大量一次性描述无限增长。
    delete habit[key]
    habit[key] = { n: h.n + Math.max(.25, 1 - x), s: (h.s || 0) + (x >= HABIT.strongAt ? 1 : 0),
      ...own.state }
    if (other || h.other) habit[key].other = other?.state ?? h.other
    if (Object.keys(habit).length > HABIT.limit) delete habit[Object.keys(habit)[0]]
    return { scale: k * own.recent, recent: own.recent, contagion: other?.recent ?? own.recent }
  }

  function habituate(key, intensity, valence) {
    return adapt(key, intensity, valence).scale
  }

  /** 按真实时间：在乎慢慢淡（有下限）、习惯化/敏感化的次数淡忘。 */
  function step(hours) {
    if (!(hours > 0)) return
    // 每秒的变化通常不到千分之一，内部保留精度，避免真实心跳把长期变化抹掉。
    const fade = 0.5 ** (hours / 24 / CARE.halfDays)
    for (const c of cares) c.w = CARE.floor + (c.w - CARE.floor) * fade
    for (const [key, h] of Object.entries(habit)) {
      const k = 0.5 ** (hours / 24 / HABIT.halfDays)
      h.n *= k
      h.s = (h.s || 0) * k
      if (h.n < 0.05 && h.s < 0.05) delete habit[key]
    }
  }

  // ---------- 习惯（最常用的做法） ----------

  /** 说了一段话：按内容归类它用了哪些做法。返回归到的做法标签。 */
  function noteReply(text) {
    const t = String(text || '')
    const tags = ACTS.filter((a) => a.test && a.test(t)).map((a) => a.tag)
    for (const tag of tags) used[tag] = (used[tag] || 0) + 1
    return tags
  }

  /** 用了一个工具：按工具归类。 */
  function noteTool(name) {
    const a = ACTS.find((x) => x.tools && x.tools.includes(name))
    if (!a) return null
    used[a.tag] = (used[a.tag] || 0) + 1
    return a.tag
  }

  function completeRound(tags, coded, searched) {
    const today = dayKey(now(), resolveTimezone())
    if (!sameDay(today, rounds.lastDay)) {
      rounds.lastDay = today
      rounds.chatDays++
    }
    rounds.turns++
    if (coded) rounds.codeCount++
    if (searched) rounds.searchCount++
    for (const tag of tags) {
      if (!Object.hasOwn(rounds.used, tag)) rounds.used[tag] = 0
      rounds.used[tag]++
    }
  }
  const interactions = () => ({ ...rounds, used:{...rounds.used} })

  /** 它最常用的做法：这就是它的习惯，不评好坏。 */
  function habits() {
    const total = Object.values(used).reduce((sum, n) => sum + n, 0)
    return ACTS.filter((a) => (used[a.tag] || 0) >= HABITS.minTimes)
      .map((a) => ({ tag: a.tag, name: a.name, times: used[a.tag], share: total ? round(used[a.tag] / total) : 0 }))
      .sort((x, y) => y.times - x.times).slice(0, HABITS.shown)
  }

  // ---------- 感染 / 亲近 ----------

  /** 和用户来了一句话：聊过的日子和来回都往上记。 */
  function meet(at = now()) {
    turns++
    const day = dayKey(at, resolveTimezone())
    if (!chatDays.has(day) && !chatDays.has(alternateDay(day))) chatDays.add(day)
  }

  function closenessNow() {
    return round(closeness(chatDays.size, turns))
  }

  /**
   * 感染：它觉得用户此刻是什么情绪（{情绪: 0~1}），那份情绪会传过来一点，越熟传得越多。
   * 返回要传过来的 { 情绪: 量 }（调用方交给 emotion 去 stir）。
   */
  function contagion(userFeels = {}, familiarity = closenessNow()) {
    const k = CONTAGION.rate * (0.3 + 0.7 * familiarity)
    const out = {}
    for (const [name, x] of Object.entries(userFeels)) {
      if (NATURE[name] && Number(x) > 0) out[name] = Number(x) * k
    }
    return out
  }

  // ---------- 状态 ----------

  /** 想通了一回：本事涨一点（传入新的本事值）。 */
  function practiceReframe(next) {
    if (Number.isFinite(next)) reframeSkill = Math.max(0, Math.min(1, next))
    return reframeSkill
  }

  function snapshot() {
    const c = closenessNow()
    return {
      reframeSkill: Math.round(reframeSkill * 1000) / 1000,
      cares: caresView(),
      habits: habits(),
      closeness: c,
      closenessText: closenessText(c),
      chatDays: chatDays.size,
      turns,
      habituated: Object.entries(habit).map(([key, h]) => ({ key, n: round3(h.n), s: round3(h.s) })).sort((a, b) => b.n - a.n).slice(0, 6),
    }
  }

  function state() {
    return { cares: cares.map((c) => ({ ...c })), habit: JSON.parse(JSON.stringify(habit)), used: { ...used }, chatDays: [...chatDays], turns, reframeSkill, rounds:interactions() }
  }

  function loadState(s) {
    if (!s) return
    if (Array.isArray(s.cares)) cares = s.cares.map((c) => ({ ...c }))
    if (s.habit && typeof s.habit === 'object') {
      habit = Object.create(null)
      for (const [key, value] of Object.entries(s.habit).slice(-HABIT.limit)) {
        if (value && Number.isFinite(value.n) && value.n >= 0) habit[key] = { ...value }
      }
    }
    if (s.used) used = { ...s.used }
    if (s.rounds) rounds = { ...s.rounds, used:{...s.rounds.used} }
    if (Array.isArray(s.chatDays)) chatDays = new Set(s.chatDays)
    if (Number.isFinite(Number(s.turns))) turns = Number(s.turns)
    if (Number.isFinite(Number(s.reframeSkill))) reframeSkill = Math.max(0, Math.min(1, Number(s.reframeSkill)))
  }

  const reframe = () => reframeSkill
  return { reframe, practiceReframe, careFor, careAbout, caresView, habituate, adapt, step, noteReply, noteTool, completeRound, interactions, habits, meet, closeness: closenessNow, contagion, snapshot, state, loadState }
}
