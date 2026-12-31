// src/self/self.js
// 我：能动感、利害、知不知道、统一的自我模型 —— 逐条对齐虚穹枢 self.js + systems.js（扣带回）。
// 都是规则，不预设它能做什么、在乎什么、是什么样。
//
// 一、能动感（比对器，Frith / Wolpert）：每次动手之前，它对“这么做能不能成”有一个预期（就是以前这么做成过几回）；
//    做完按实际比对，差得多就是意外。对上了是“我做到了”，没对上是“这不由我”。久了它知道自己能影响什么、不能影响什么。
//    主动找对方说话，要等对方回应才知道成没成：一小时内对方说话了算成，没有算没成。
// 二、利害（稳态 / 异稳态，Damasio、Seth、Sterling）：几个量一直在变：和人说话的多少、碰到新东西的多少、说的话被接住的多少。
//    每个量都有一个“习惯了的水平”（设定点），它不是预设的，是这个量自己过去几天的平均：过得多热闹就习惯热闹，过得冷清就习惯冷清。
//    低于设定点会难受，缺得越多越难受。聊天、被理解或发现新东西能帮它恢复。
// 三、知不知道（元认知，Koriat 的线索熟悉度）：一句话碰到时，先凭线索熟不熟有一个“我好像知道 / 不知道”的感觉，
//    然后看实际想不想得起来。猜错了就修正这个感觉的偏差。
// 四、统一的自我模型：上面这些、它对自己的认识，都放在同一处（me），各处都读它、写它，睡前认识自己时，也从这里拿材料。
// 五、扣带回（察觉冲突）：想起的事互相对不上、预料落空、做了却没成、以为知道却想不起来、对方的反应出乎意料，
//    都发出一个“不对劲”，不存内容。

import { tokenize, similarity } from '../memory/tokens.js'

const MIN = 60e3
const HOUR = 60 * MIN

export const AGENCY = {
  rate: 0.25,       // 每次比对，预期往实际挪多少（再乘可塑性）
  surpriseAt: 0.5,  // 实际和预期差这么多算意外
  replyHours: 1,    // 主动说话后，这么久内对方回了才算被回应
  shown: 4,
  keep: 30,
}

export const NEED = {
  // 每个量：太少和太多时怎么说
  names: {
    contact: { low: '和人说话比你习惯的少', high: '和人说话比你习惯的多' },
    novelty: { low: '碰到的新东西比你习惯的少', high: '新东西多得比你习惯的多' },
    understood: { low: '你说的话被接住的比你习惯的少', high: '你说的话被接住的比你习惯的多' },
  },
  contactHalfHours: 12,   // 和人说话的“量”这么久减半
  contactGain: 0.15,      // 对方每说一句话，往满了推这么多
  understoodGain: 0.2,    // 每次对方的反应，被接住的程度往这次的结果挪多少
  setpointHalfDays: 3,    // 设定点是过去几天的平均：这么多天前的只算一半
  mood: 0.05,             // 低于设定点时，每小时把心境往下拉 缺口×这么多
  feltAt: 0.15,           // 偏离这么多，它才察觉得到
}

// 预料自己（预测加工 / 高阶理论）：
//   它对自己下一个判断——过几小时会不会困、某种感受还在不在、还会不会想要某件事、会不会去做某件事；
//   到时候按实际状态核对，对了强化自我认识，错了不但记一笔，还会吃惊（意外量 × 把握）。
export const FORESEE = {
  kinds: { tired: '会困', feel: '还会有这种感受', want: '还会想要', do: '会去做' },
  maxOpen: 8,      // 同时挂着的预料最多几条（超了就丢掉最早那条）
  feelAt: 0.2,     // 情绪到这个量才算「有」
  wantAt: 0.15,    // 想要到这个量才算「还想要」
  sameAt: 0.25,    // 「做没做」：经历里有一件和它这么像的事就算做了
  surprise: 0.5,   // 猜错时吃惊的量 × 把握
  keep: 40,
}

export const KNOW = {
  rate: 0.15,   // 每次核对，偏差往实际挪多少
  feelAt: 0.5,  // 感觉“知道”的门槛
}

// 新奇感：一下子来了很多和什么都不像的新东西，会短暂升高，慢慢回落。它不会变老（对齐 learning.js PLASTICITY）
export const PLASTICITY = { noveltyPerSprout: 0.05, noveltyHalfLifeHours: 12, noveltyMax: 0.5 }

// 注意力（前额叶）：醒着的时间到一半困意开始影响注意力，到 1.5 倍最差；最差时只剩一半
export const FATIGUE = { from: 0.5, worst: 1.5, focusFloor: 0.5 }

const round = (v) => Math.round(v * 100) / 100

/** 注意力：把注意力拉住、把情绪压住都靠它，累了最先不灵。load 是累（困意 + 脑力疲劳）。 */
export function focusOf(load) {
  const t = Math.min(1, Math.max(0, (load - FATIGUE.from) / (FATIGUE.worst - FATIGUE.from)))
  return round(1 - (1 - FATIGUE.focusFloor) * t)
}

/**
 * hooks：
 *   onSurprise(amount)       意外：让它一惊（情绪层）
 *   onOutcome({error, surprise}) 每次比对的结果：比预期好多少（多巴胺只跟着「比预期好多少」走）；意外多大（去甲）
 *   onConflict({label,pull}) 扣带回发出“不对劲”
 *   pullMood(amount)         需要得不到满足时把心境往下拉（情绪层）
 *   seedScore(text)          一句话碰到时，凭线索熟不熟的程度 0~1（精神网里最像的那件）
 *   selves()                 它对自己的认识 [{text, confidence}]（self 层）
 */
export function createSelf({ now = Date.now, onSurprise = () => {}, onOutcome = () => {}, onConflict = () => {}, pullMood = () => {}, seedScore = () => 0, selves = () => [] } = {}) {
  const me = {
    agency: {}, agencyLog: [], pending: [], needs: {}, setpoints: {}, needsAt: null, lastNeeds: {},
    know: { bias: 0, n: 0, right: 0, last: null },
    novelty: { v: 0, at: null },
    // 预料自己：foresee 是挂着的判断，calib 是「猜对几回/猜过几回」的准头
    foresee: [], nextForesee: 0, calib: {},
  }
  let conflicts = []   // 扣带回：最近的“不对劲”

  // ---------- 五、扣带回 ----------

  /** 发出一个“不对劲”：越不对劲越拉人。不存内容。 */
  function conflict(label, amount) {
    const pull = Math.max(0, Math.min(1, Number(amount) || 0))
    if (!pull) return null
    const at = now()
    const conflictLabel = `不对劲：${label}`
    const previous = conflicts.find((x) => x.label === conflictLabel)
    if (previous) decayConflict(previous, at)
    const c = {
      label: conflictLabel, pull: round(pull), at, advancedAt: at, reflected: false,
      ...(Number.isFinite(previous?.lastReflectedAt) ? { lastReflectedAt: previous.lastReflectedAt } : {}),
    }
    conflicts = [...conflicts.filter((x) => x.label !== c.label), c].slice(-8)
    onConflict(c)
    return c
  }

  function decayConflict(c, at) {
    const previousAt = Number.isFinite(c.advancedAt) ? c.advancedAt : c.at
    const elapsed = Math.max(0, at - (Number.isFinite(previousAt) ? previousAt : at))
    if (elapsed > 0) c.pull = (Number(c.pull) || 0) * Math.pow(0.5, elapsed / (10 * MIN))
    c.advancedAt = Math.max(Number.isFinite(previousAt) ? previousAt : at, at)
    return c.pull
  }

  /** 按时间淡化现有冲突；醒着且新鲜的冲突在满一分钟后最多反思一次。 */
  function advanceConflicts(at = now(), { reflect = true } = {}) {
    const t = Number.isFinite(Number(at)) ? Number(at) : now()
    const reports = []
    for (let i = conflicts.length - 1; i >= 0; i--) {
      const c = conflicts[i]
      decayConflict(c, t)
      if (c.pull < 0.05) {
        conflicts.splice(i, 1)
        continue
      }
      const cooled = Number.isFinite(c.lastReflectedAt) && t - c.lastReflectedAt < 10 * MIN
      if (!reflect || c.reflected || cooled || t - c.at < MIN || c.pull < 0.1) continue
      c.pull *= 0.5
      c.reflected = true
      c.lastReflectedAt = t
      c.settled = (c.settled || 0) + 1
      reports.unshift({ ...c })
      if (c.pull < 0.05) conflicts.splice(i, 1)
    }
    return reports
  }

  /**
   * 「不对劲」被注意到了：这股劲消解一部分（想过了，不会再那么挂着）。消到几乎没有就清掉。
   * @param {string} label conflict() 发出的那个 label
   * @param {number} [factor] 留下多少（默认一半）
   * @returns {number} 还剩多少拉力；没有这件返回 0
   */
  function settleConflict(label, factor = 0.5) {
    const i = conflicts.findIndex((c) => c.label === label)
    if (i < 0) return 0
    const at = now()
    decayConflict(conflicts[i], at)
    const k = Math.max(0, Math.min(1, Number.isFinite(Number(factor)) ? Number(factor) : 0.5))
    const pull = conflicts[i].pull * k
    if (pull < 0.05) { conflicts.splice(i, 1); return 0 }
    conflicts[i] = { ...conflicts[i], pull, settled: (conflicts[i].settled || 0) + 1 }
    return pull
  }

  // ---------- 一、能动感 ----------

  /** 动手之前：以前这么做成过几回，就是这次的预期。没做过就是一半一半。 */
  function expectAct(name) {
    const a = me.agency[name]
    return a ? a.exp : 0.5
  }

  /** 做完了：按实际比对。ok 是成没成（0~1）。返回 { exp, ok, error }。 */
  function noteAgency(name, ok, { label = null, fallback=false } = {}) {
    const a = me.agency[name] || (me.agency[name] = { exp: 0.5, n: 0, hit: 0, label: label || name })
    const exp = a.exp
    const got = Math.max(0, Math.min(1, Number(ok) || 0))
    const error = got - exp
    a.exp = round(exp + AGENCY.rate * error)
    a.n++
    if (got >= 0.5) a.hit++
    if (label) a.label = label
    onOutcome({ error, surprise: Math.abs(error) >= AGENCY.surpriseAt ? Math.abs(error) : 0 })
    if (Math.abs(error) >= AGENCY.surpriseAt) {
      const text = got >= 0.5 ? `本以为「${a.label}」不太做得到，结果做到了` : `本以为「${a.label}」做得到，结果没成`
      me.agencyLog = [...me.agencyLog, {text,at:now(),action:name,ordinal:a.n,expected:exp,success:got>=0.5,
        ...(fallback && name==='paint' && got>=0.5 ? {fallback:true} : {})}].slice(-AGENCY.keep)
      onSurprise(Math.abs(error) / 2)
      // 扣带回：做了却没成 / 和预想不一样
      conflict(`「${a.label}」和预想的不一样`, Math.abs(error))
    }
    return { exp, ok: got, error }
  }

  /** 主动找对方说话：成没成要看对方回不回；scope 是宿主提供的非明文会话标识。 */
  function reachOut(scope = null, contactId = null) {
    const pending = { name: 'reach', at: now() }
    if (typeof scope === 'string' && scope) pending.scope = scope
    if (typeof contactId === 'string' && contactId) pending.contactId = contactId
    me.pending.push(pending)
  }

  // 传输失败或明确谢绝联系都不该作为“对方是否愿意回应”的训练样本。
  function cancelReach(scope, contactId = null) {
    if (!scope) return
    me.pending = me.pending.filter(p => p.scope !== scope || (contactId !== null && p.contactId !== contactId))
  }

  /** 只有同一 scope 的回复算回应；不同 scope 的旧请求仍按原超时规则结算。 */
  function resolvePending(replied, scope = null) {
    const t = now()
    const replyScope = typeof scope === 'string' && scope ? scope : null
    const keep = []
    for (const p of me.pending) {
      if (replied && (p.scope ?? null) === replyScope) noteAgency(p.name, 1, { label: '主动找对方说话，对方回应' })
      else if (t - p.at >= AGENCY.replyHours * HOUR) noteAgency(p.name, 0, { label: '主动找对方说话，对方回应' })
      else keep.push(p)
    }
    me.pending = keep
  }

  // ---------- 二、利害 ----------

  /** 来了一件和什么都不像的新事：新奇感往上推一点。 */
  function novelty(t = now()) {
    const n = me.novelty
    if (!n.v) return 0
    return n.v * Math.pow(0.5, Math.max(0, t - (n.at ?? t)) / HOUR / PLASTICITY.noveltyHalfLifeHours)
  }

  function noteNovel() {
    const t = now()
    me.novelty = { v: Math.min(PLASTICITY.noveltyMax, novelty(t) + PLASTICITY.noveltyPerSprout), at: t }
  }

  /** 每个量此刻的水平（0~1）。 */
  function needLevels() {
    const t = now()
    const c = me.needs.contact || { v: 0, at: t }
    return {
      contact: c.v * 0.5 ** ((t - c.at) / HOUR / NEED.contactHalfHours),
      novelty: Math.min(1, novelty(t) / PLASTICITY.noveltyMax),
      understood: me.needs.understood ? me.needs.understood.v : null,
    }
  }

  /** 对方说了一句话：和人说话的量往上推一点。 */
  function needContact() {
    const v = needLevels().contact
    me.needs.contact = { v: round(v + NEED.contactGain * (1 - v)), at: now() }
  }

  /** 对方对你那句话的反应（-1~1）：被接住的程度往这次挪。 */
  function needUnderstood(result) {
    const target = (Math.max(-1, Math.min(1, result)) + 1) / 2
    const u = me.needs.understood || { v: target }
    me.needs.understood = { v: round(u.v + NEED.understoodGain * (target - u.v)) }
  }

  /**
   * 设定点慢慢跟上过去几天的水平。清醒时，持续的缺口才会拉低心境。
   * 返回每个量的 { level, set, off }。
   */
  function needsStep({ asleep = false } = {}) {
    const t = now()
    const hours = Math.min(6, Math.max(0, (t - (me.needsAt ?? t)) / HOUR))
    me.needsAt = t
    // 睡着也推进基准时间，避免睡醒后把整夜算成未满足需要。
    if (asleep) return me.lastNeeds
    const out = {}
    for (const [k, level] of Object.entries(needLevels())) {
      if (level == null) continue
      const sp = me.setpoints[k]
      // 头一回：习惯的就是现在这样，谈不上缺
      const set = sp == null ? level : sp + (level - sp) * (1 - 0.5 ** (hours / 24 / NEED.setpointHalfDays))
      me.setpoints[k] = set
      const off = level - set
      out[k] = { level: round(level), set: round(set), off: round(off) }
      // 聊天增加、被理解和新鲜感高于平时也会被察觉，只有缺失才形成持续的低落。
      if (off <= -NEED.feltAt && hours > 0) pullMood(NEED.mood * -off * hours)
    }
    me.lastNeeds = out
    return out
  }

  /** 偏离设定点够多、察觉得到的那几个。 */
  function needCandidates() {
    const out = []
    for (const [k, n] of Object.entries(me.lastNeeds || {})) {
      if (Math.abs(n.off) < NEED.feltAt) continue
      out.push({ kind: 'need', key: `need:${k}`, label: NEED.names[k][n.off < 0 ? 'low' : 'high'], pull: Math.min(1, Math.abs(n.off)) })
    }
    return out
  }

  // ---------- 三、知不知道 ----------

  /** 一句话碰到时，凭线索熟不熟先有个感觉：0~1。只看字面直接碰到的，不等联想。 */
  function feelingOfKnowing(text) {
    const raw = Math.max(0, Math.min(1, Number(seedScore(text)) || 0))
    return Math.max(0, Math.min(1, raw + me.know.bias))
  }

  /** 想起来没有：got 是实际想起来了没（0/1）。猜错了就修正这个感觉的偏差。 */
  function noteKnowing(text, fok, got) {
    const k = me.know
    const g = got ? 1 : 0
    k.bias = round(Math.max(-1, Math.min(1, k.bias + KNOW.rate * (g - fok))))
    k.n++
    const felt = fok >= KNOW.feelAt
    if (felt === !!g) k.right++
    k.last = { text: String(text).slice(0, 40), fok: round(fok), got: g, at: now() }
    // 扣带回：以为知道却想不起来
    if (felt && !g) conflict(`觉得知道「${k.last.text}」，却想不起来`, fok)
    return k.last
  }

  // ---------- 四、统一的自我模型 ----------

  /** 它看到的“我”：能做到什么、缺什么、知不知道自己知道、它怎么看自己。 */
  function selfPrompt() {
    const lines = ['我：']
    const acts = Object.values(me.agency).filter((a) => a.n >= 2).sort((a, b) => b.n - a.n)
    // 预期过半就是“多半做得到”，不过半就是“多半不由你”
    const can = acts.filter((a) => a.exp >= 0.5).slice(0, AGENCY.shown)
    const cannot = acts.filter((a) => a.exp < 0.5).slice(0, AGENCY.shown)
    if (can.length) lines.push(`- 做得到的：${can.map((a) => `${a.label}（${a.hit}/${a.n}）`).join('、')}`)
    if (cannot.length) lines.push(`- 不太由你的：${cannot.map((a) => `${a.label}（${a.hit}/${a.n}）`).join('、')}`)
    const felt = Object.entries(me.lastNeeds || {}).filter(([, n]) => Math.abs(n.off) >= NEED.feltAt)
    if (felt.length) lines.push(`- 心里缺着、或满得难受的：${felt.map(([k, n]) => NEED.names[k][n.off < 0 ? 'low' : 'high']).join('；')}`)
    const k = me.know
    if (k.n >= 3) lines.push(`- 你觉得自己知道的时候，${k.right}/${k.n} 回是对的${k.bias > 0.1 ? '（你常低估自己记得的）' : k.bias < -0.1 ? '（你常以为自己记得，其实想不起来）' : ''}`)
    const mine = (selves() || []).slice(0, 3)
    if (mine.length) lines.push(`- 你觉得自己是：${mine.map((f) => `${f.text}（${f.confidence >= 0.7 ? '挺确定' : f.confidence >= 0.4 ? '大概' : '不太确定'}）`).join('；')}`)
    if (lines.length === 1) lines.push('- 对自己还没什么了解，日子过下去就知道了')
    return lines.join('\n')
  }

  /** 睡前认识自己的材料：以为做得到 / 做不到却相反的那几回。 */
  function agencyEvidence(since = 0) {
    return me.agencyLog.filter((x) => x.at >= since).map((x) => x.text).slice(-6)
  }

  // ---------- 六、预料自己 ----------

  // 自动预测只用同种、同方向、已经核对的经历校正把握。单个波动或一次集中补记
  // 不足以形成长期判断，旧快照没有 signal 的预测也不冒充可比较的观测。
  function calibratedConfidence(kind, emotion, yes, signal, at) {
    const day = 24 * HOUR
    const prior = (me.foresee || []).filter(p => p.kind === kind && p.yes === yes
      && (kind !== 'feel' || p.emotion === emotion) && Number.isFinite(p.signal)
      && (p.done === 'right' || p.done === 'wrong') && p.checkedAt >= p.due
      && at >= p.checkedAt && at - p.checkedAt < 90 * day).slice(-12)
    if (prior.length < 3 || prior.at(-1).checkedAt - prior[0].checkedAt < day) return signal
    let error = 0, weight = 0
    for (const p of prior) {
      const mass = .5 ** ((at - p.checkedAt) / (30 * day))
      error += (Number(p.done === 'right') - p.signal) * mass
      weight += mass
    }
    // 以未经校正的历史强度为基准，四份保守先验与单次二成的上限防止过拟合。
    const adjustment = Math.max(-.2, Math.min(.2, error / (4 + weight)))
    return round(Math.max(0, Math.min(.9, signal + adjustment)))
  }

  /**
   * 对自己下一个判断。kind：tired / feel / want / do；hours 后核对；sure 是把握（0~1）。
   * @param {{ kind: string, text?: string, emotion?: string, hours?: number, sure?: number, yes?: boolean, calibrate?: boolean }} p
   * @param {{ tired?: () => boolean, feelLevel?: (name: string) => number, wants?: () => Array, did?: (text: string, since: number) => boolean }} probes
   *   probes 提供「到时候怎么算发生了」——self 自己不知道身体和欲望，由 brain 注入
   */
  function foresee({ kind, text = '', emotion = null, hours = 1, sure = 0.5, yes = true, calibrate = false } = {}) {
    if (!Object.hasOwn(FORESEE.kinds, kind)) throw new Error(`预料的种类只能是：${Object.keys(FORESEE.kinds).join('、')}`)
    if (kind === 'feel' && !emotion) throw new Error('预料感受要写是哪一种（如 喜/忧/怒）')
    if ((kind === 'want' || kind === 'do') && !String(text).trim()) throw new Error('要写清楚是什么事')
    const h = Math.max(0.1, Math.min(72, Number(hours) || 1))
    const at = now()
    const t = String(text).trim().slice(0, 40)
    const what = kind === 'tired' ? (yes ? '会困' : '不会困')
      : kind === 'feel' ? (yes ? `还会感到${emotion}` : `不会再感到${emotion}`)
        : kind === 'want' ? (yes ? `还会想要${t}` : `不会再想要${t}`)
          : (yes ? `会去做${t}` : `不会去做${t}`)
    const say = `${h} 小时后我${what}`
    const confidence = Number.isFinite(sure) ? Math.max(0, Math.min(1, sure)) : .5
    const signal = Math.min(.9, confidence)
    me.nextForesee = (me.nextForesee || 0) + 1
    const p = {
      id: `f${me.nextForesee}`, kind, text: String(text).slice(0, 80), emotion,
      yes: !!yes, sure: calibrate ? calibratedConfidence(kind, emotion, !!yes, signal, at) : confidence,
      ...(calibrate ? { signal } : {}),
      at, due: at + h * HOUR, say,
    }
    me.foresee = [...(me.foresee || []), p]
    const open = me.foresee.filter((x) => !x.done)
    if (open.length > FORESEE.maxOpen) open[0].done = 'dropped'
    me.foresee = me.foresee.slice(-FORESEE.keep)
    return p
  }

  /**
   * 到点核对：把到期的预料按实际状态判对错，更新准头。猜错会吃惊（意外 × 把握）。
   * @param {{ tired?: () => boolean, feelLevel?: (name: string) => number, wants?: () => Array, did?: (text: string, since: number) => boolean }} [probes]
   * @returns {Array} 这次核对过的
   */
  function checkForesee(probes = {}) {
    const at = now()
    const out = []
    for (const p of me.foresee || []) {
      if (p.done || at < p.due) continue
      let happened
      if (p.kind === 'tired') happened = probes.tired?.()
      else if (p.kind === 'feel') {
        const value = probes.feelLevel?.(p.emotion)
        if (!Number.isFinite(value)) continue
        happened = value >= FORESEE.feelAt
      }
      else if (p.kind === 'want') {
        const wants = probes.wants?.()
        if (!Array.isArray(wants)) continue
        const tokens = tokenize(p.text)
        // 还想要「那件事」才算：不光要有够强的欲望，还得和预料说的是同一件事（对齐原版 similarity ≥ sameAt）
        happened = wants.some((w) => Number(w.strength ?? w.w ?? 0) >= FORESEE.wantAt
          && similarity({ text: String(w.text || '') }, tokens) >= FORESEE.sameAt)
      } else {
        happened = probes.did?.(p.text, p.at)
      }
      if (typeof happened !== 'boolean') continue
      const right = happened === p.yes
      p.done = right ? 'right' : 'wrong'
      p.checkedAt = at
      const c = (me.calib[p.kind] = me.calib[p.kind] || { n: 0, hit: 0 })
      c.n += 1
      if (right) c.hit += 1
      // 猜错：吃惊的量 × 把握（越笃定错得越吓一跳）
      if (!right && p.sure > 0) onSurprise(FORESEE.surprise * p.sure)
      out.push(p)
    }
    return out
  }

  /** 睡前认识自己的材料：预料自己时猜错的那几回。 */
  function foreseeEvidence(since = 0) {
    return (me.foresee || []).filter((p) => p.done === 'wrong' && p.checkedAt > since).map((p) => `以为「${p.say}」，结果不是`).slice(-6)
  }

  /** 还没到点的预料（面板/自我描述用）。 */
  function openForesee() {
    return (me.foresee || []).filter((p) => !p.done).map((p) => ({ id: p.id, say: p.say, due: p.due, kind: p.kind }))
  }

  /** 准头：「猜对几回/猜过几回」，按种类。 */
  function calibration() {
    return Object.entries(me.calib || {}).map(([kind, c]) => ({ kind, n: c.n, hit: c.hit, rate: c.n ? round(c.hit / c.n) : null }))
  }

  // ---------- 状态 ----------

  function snapshot() {
    return {
      agency: Object.entries(me.agency).map(([name, a]) => ({ name, label: a.label, exp: a.exp, n: a.n, hit: a.hit })).sort((a, b) => b.n - a.n),
      needs: Object.entries(me.lastNeeds || {}).map(([key, n]) => ({
        key, ...n, felt: Math.abs(n.off) >= NEED.feltAt, text: Math.abs(n.off) >= NEED.feltAt ? NEED.names[key][n.off < 0 ? 'low' : 'high'] : null,
      })),
      know: { ...me.know },
      novelty: round(novelty()),
      pending: me.pending.length,
      conflicts: conflicts.map((c) => ({ ...c })),
      evidence: agencyEvidence(0),
      foresee: openForesee(),
      calib: calibration(),
      prompt: selfPrompt(),
    }
  }

  function state() { return JSON.parse(JSON.stringify({ me, conflicts })) }

  function loadState(s) {
    if (!s) return
    if (s.me) {
      for (const k of Object.keys(me)) if (s.me[k] !== undefined) me[k] = s.me[k]
    }
    if (Array.isArray(s.conflicts)) conflicts = s.conflicts
  }

  return {
    conflict, settleConflict, advanceConflicts, expectAct, noteAgency, reachOut, cancelReach, resolvePending,
    needLevels, needContact, needUnderstood, needsStep, needCandidates, noteNovel, novelty,
    feelingOfKnowing, noteKnowing, selfPrompt, agencyEvidence,
    foresee, checkForesee, foreseeEvidence, openForesee, calibration,
    conflicts: () => conflicts.map((c) => ({ ...c })),
    snapshot, state, loadState,
  }
}
