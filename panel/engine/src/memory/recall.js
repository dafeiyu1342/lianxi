// src/memory/recall.js
// 浮现 —— 逐段对齐虚穹枢 memory.js 的 surface / _seedFromText / _inhibit / _neGain / 情境 / 话到嘴边。
//
// 听到一句话，哪些记忆会自己浮上来？起点有三种：
//   字面     话里的词出现在哪些记忆里（按对数特异度 IDF 加权：既避免高频泛用词淹没起点，
//            也避免大脑长到上千记忆后，反复出现的人名/主题被 1/df 压死）
//   联想     它自己联想到的说法（related，同义的、相关的人和事），只算一个弱分量
//   意思     本地小模型算出的「意思相近的记忆」（meaning: id → 0~1），多一个起点，不削弱字面
// 起点的分数再乘上：心境一致性（心情好时开心的事更容易想起）、活跃度（越活跃越容易亮）、
// 当下情境（记下时的情境越像，越容易想起）、清晰度（淡了的想得起来的少）、注意力（累了点亮得少）、
// 听到别人的话还是自己的念头（cue）。
// 差一点没点亮的放进 near：有点印象，想不起来 —— 话到嘴边，过一阵会自己冒出来。
// 然后：激活沿隧道扩散 → 去甲肾上腺素选择性增益 → 竞争与抑制 → 取最亮的几件。
//
// 情境：脑子里一直有一个慢慢漂移的「当下情境」（最近兴奋过的事，越近权重越大）。
// 每件事记下时带着当时的情境；以后情境越像越容易想起。抑制也带着情境：换了情境，压得没那么住（复燃）。
//
// 竞争：只有一条规则——同一句话同时勾起几件强的、彼此是对手（贴在一团，或内容相似）的记忆，
// 最亮的压住其余的，压住的样子记成一条抑制连接，以后再一起被勾起压得更快；
// 彼此整合过的（连着又短又宽的隧道）不压，反而互相带一把。
// 消退：被指出弄错之后，补上的那件伸出一条抑制连接压住当时弄错的那件。旧的不删，只是被压着。

import { tokenize, similarity, fragmentTokens } from './tokens.js'
import { memoryMetadata } from './memory.js'
import { toneMatch } from './tone.js'
import { specificity, literalEvidence } from './evidence.js'
import { partTexts } from '../core/watchdog.js'

// 对齐 neuro.js
export const CONTEXT = { halfLifeMinutes: 30, keep: 6, boost: 0.6, renewal: 0.6, literal: 0.5, semantic: 1 }
export const CONTEST = {
  strongAt: 0.35, similar: 0.3,
  start: 0.25, perWin: 0.05, max: 0.6, halfLifeDays: 30,
  integratedWidth: 5, help: 0.15,
  suspects: 3, correctStart: 0.6, perUse: 0.05, correctMax: 0.9, correctHalfLifeDays: 20,
  quiet: 0.05,
}
export const CHEM_NE = { select: 1, overload: 0.8, overloadCost: 1.5, base: 0.5 }
// 对齐 memory.js
export const SURFACE = { seedHits: 3, minSeed: 0.2, minPass: 0.15, maxHops: 3, limit: 8, vivid: 0.5, primedKeep: 0.5, use: 0.15, selfCue: 0.6 }
export const TIP = { low: 0.08, max: 5, incubateMinutes: [3, 60], keepHours: 24 }
export const INTERFERE = { similar: 0.3, rehearse: 0.85 }
export const VIGOR_SEED = 0.3

const HOUR = 3600e3
const DAY = 24 * HOUR
const round = (v) => Math.round(v * 100) / 100
const fading = (strength, since, now, halfLifeDays) => strength * 0.5 ** (Math.max(0, now - since) / DAY / halfLifeDays)

/**
 * 依赖（都可以不传，缺省是中性）：
 *   tunnel         精神网（nodes / tunnels / edge / _use / _spread_map / vigorOf / excite / recollect）
 *   now()          当前时间
 *   focus()        注意力 0.5~1
 *   neLevel()      去甲肾上腺素「感受到的水平」
 *   feeling()      当前感受 { dims }，兼容旧的 { name, value } 或 null
 *   moodFit(tone)  心境和这段记忆的情绪合不合（emotion.moodFit）
 *   clarity(node)  清晰度 0~1（缺省按稳定度和上次想起算）
 */
export function createRecall({ tunnel, now = Date.now, focus = () => 1, neLevel = () => 0.5, feeling = () => null, moodFit = () => 1, arousal = () => 0, random = Math.random } = {}) {
  let ctx = new Map()        // 当下情境：id → 最近兴奋的时间
  let inhibitions = []       // { kind:'compete'|'correct', from, to, strength, born, used, ctx }
  // 只给竞争学习查重。实际抑制仍按原数组顺序作用，避免改变结果。
  const contests = new Map()
  function trackContest(x) {
    let targets=contests.get(x.from)
    if (!targets) {
      targets = new Map()
      contests.set(x.from,targets)
    }
    if (!targets.has(x.to)) targets.set(x.to,x)
  }
  let tips = []              // 话到嘴边：{ id, cue, at, ripe }
  let primed = new Map()     // 上一句的余温：id → 激活

  const live = () => tunnel.nodes.filter((n) => !n.copyOf && !n.shell && !n.superseded)

  // ---------- 清晰度 ----------

  /** 保持度 = e^(-距上次想起的天数 / 稳定度)；没有任何连接的神经元褪得快（ISOLATED）。 */
  function clarity(node, at = now()) {
    const linked = tunnel.linked(node.id)          // 亮着的隧道，或贴着别的
    const speed = linked ? 1 : 1.5
    const stability = node.stability || 30
    return Math.exp(-Math.max(0, at - (node.lastUsed ?? node.lastActive ?? at)) / DAY * speed / stability)
  }

  // ---------- 情境 ----------

  /** 当下情境：最近兴奋过的神经元，越近权重越大。 */
  function contextNow(at = now()) {
    const out = new Map()
    for (const [id, t] of ctx) {
      const w = 0.5 ** ((at - t) / 60e3 / CONTEXT.halfLifeMinutes)
      if (w < 0.05) ctx.delete(id)
      else out.set(id, w)
    }
    return out
  }

  /** 神经元刚兴奋过：进入当下情境。 */
  function noteExcited(id, at = now()) { ctx.set(id, at) }

  /** 记下时要带走的情境：权重最大的几个。 */
  function ctxIds(c = contextNow()) {
    return [...c].sort((a, b) => b[1] - a[1]).slice(0, CONTEXT.keep).map(([id]) => id)
  }

  /** 记下时的情境和现在像多少：0~1。 */
  function contextMatch(ids, c = contextNow()) {
    if (!ids || !ids.length || !c.size) return 0
    let sum = 0
    for (const id of ids) sum += c.get(id) || 0
    return Math.min(1, sum / Math.min(ids.length, 2))
  }

  /** 种下一件事时，给它带上此刻的情境。 */
  function stampContext(node) {
    const ids = ctxIds().filter((id) => id !== node.id)
    if (ids.length) node.ctx = ids
    return node
  }

  // ---------- 起点 ----------

  /**
   * 一句话直接点亮哪些记忆（对齐 _seedFromText）。
   * near：差一点没点亮的（话到嘴边）；返回 Map(id → 分)。
   */
  function seedFromText(probe, { near = null, cue = 1, related = null, meaning = null, direct = null } = {}) {
    const all = live()
    const tokens = new Map(all.map((n) => [n.id, fragmentTokens(n)]))
    const cues = new Map()
    // 意思相近只是多一个起点，不削弱字面
    const literal = related && related.size ? CONTEXT.literal : 1
    for (const t of probe) cues.set(t, literal)
    if (related) for (const t of related) if (!cues.has(t)) cues.set(t, CONTEXT.semantic)
    // 每个词出现在多少个神经元里：按对数特异度（IDF）加权
    const spread = new Map([...cues.keys()].map((t) => [t, 0]))
    for (const own of tokens.values()) for (const t of cues.keys()) if (own.has(t)) spread.set(t, spread.get(t) + 1)
    const specificityByTerm = new Map([...spread].map(([term, count]) => [term, specificity(count, all.length)]))
    const feel = feeling()
    const att = focus()
    const scene = contextNow()
    const at = now()
    const active = new Map()
    for (const n of all) {
      let weight = 0, evidence = 0
      for (const [t, w] of cues) {
        if (!tokens.get(n.id).has(t)) continue
        const idf = specificityByTerm.get(t)
        weight += w * idf
        // 只增强原话里有辨识力的词。半权保留一般说法，另一项强调稀有词。
        if (direct && probe.has(t)) evidence += literalEvidence(idf)
      }
      // 意思相近：和一个它自己联想到的说法一样算
      if (meaning && meaning.has(n.id)) weight += CONTEXT.semantic * meaning.get(n.id)
      if (!weight) continue
      const mood = toneMatch(n.letGo ? null : n.emotion, feel, moodFit)
      const lively = 1 - VIGOR_SEED + VIGOR_SEED * tunnel.vigorOf(n, at)           // 越活跃越容易被点亮
      const sceneBoost = 1 + CONTEXT.boost * contextMatch(n.ctx, scene)            // 情境像，容易想起
      const clear = clarity(n, at)
      const score = Math.min(1, (weight / SURFACE.seedHits) * mood * sceneBoost * (0.4 + 0.6 * clear) * att * cue * lively)
      // 直接提及的事实不必先和当前心情相符。模型扩词和向量相近只影响联想。
      if (evidence > 0) {
        const match = (evidence / (1 + evidence)) * (0.7 + 0.3 * clear)
        if (match >= SURFACE.minSeed) direct.set(n.id, match)
      }
      if (score >= SURFACE.minSeed) active.set(n.id, score)
      else if (near && score >= TIP.low) near.push({ id: n.id, score })
    }
    return active
  }

  // ---------- 去甲肾上腺素 ----------

  /** 高时强的更强、弱的更弱（选择性增益）；太高了全都变差（倒 U）。低于基线时不起作用。 */
  function neGain(active) {
    if (!active.size) return
    const level = neLevel()
    const g = Math.max(0, CHEM_NE.select * (level - CHEM_NE.base) / CHEM_NE.base)
    const over = Math.max(0, level - CHEM_NE.overload) * CHEM_NE.overloadCost
    if (!g && !over) return
    const top = Math.max(...active.values())
    for (const [id, v] of active) {
      const next = Math.min(1, v * (1 + 0.3 * g)) * (v / top) ** g * (1 - over)
      if (next < SURFACE.minPass) active.delete(id)
      else active.set(id, next)
    }
  }

  // ---------- 竞争与抑制 ----------

  /** 两件记忆算不算对手（对齐 _rivals）：先看贴在不贴在同一团（集群 / 贴合），再看内容相似。 */
  function rivals(a, b, tokMap) {
    const na = tunnel.node(a)
    const nb = tunnel.node(b)
    if (!na || !nb) return false
    // 不同说话者的原话是不同证据，不能因主题相似互当重复而压掉。
    if (na.origin && nb.origin && na.origin !== nb.origin) return false
    if (tunnel.sameGroup(a, b)) return true
    const tb = tokMap ? tokMap.get(b) : fragmentTokens(nb)
    return similarity({ text: na.text }, tb) >= CONTEST.similar
  }

  /** 情境变了，抑制就压得没那么住（复燃）：x.ctx 是学到这条抑制时的情境。 */
  function renewal(x, c = contextNow()) {
    if (!x || !x.ctx || !x.ctx.length) return 1
    return 1 - CONTEST.quiet - (CONTEXT.renewal - CONTEST.quiet) * (1 - contextMatch(x.ctx, c))
  }

  /**
   * 竞争和抑制：直接改写 active。返回这次被压住的 id。
   * learn=false（走神/随便想想）只读不学。
   */
  function inhibit(active, { learn = true } = {}) {
    const at = now()
    const c = contextNow(at)
    const before = new Map(active)
    const strong = [...before]
      .filter(([id, v]) => v >= CONTEST.strongAt && tunnel.node(id))
      .sort((a, b) => b[1] - a[1])
    const tokMap = new Map(strong.map(([id]) => [id, fragmentTokens(tunnel.node(id))]))
    const lost = new Set()
    let contextIds
    for (const [win, top] of strong) {
      if (lost.has(win)) continue
      for (const [lose, v] of strong) {
        if (lose === win || v > top || lost.has(lose) || !rivals(win, lose, tokMap)) continue
        const t = tunnel.edge(win, lose)
        if (t && !t.dormant && t.width >= CONTEST.integratedWidth) {
          // 彼此整合过的不压，反而互相带一把
          active.set(lose, Math.min(1, (active.get(lose) || v) + CONTEST.help * top))
          continue
        }
        lost.add(lose)
        if (!learn) continue
        const x = contests.get(win)?.get(lose)
        if (!x) {
          contextIds ??= ctxIds(c)
          const pair={ kind: 'compete', from: win, to: lose, strength: CONTEST.start, born: at, used: at, ctx: [...contextIds] }
          inhibitions.push(pair)
          trackContest(pair)
        } else {
          const k = fading(x.strength, x.used, at, CONTEST.halfLifeDays)
          x.strength = round(Math.min(CONTEST.max, k + CONTEST.perWin * (1 - k / CONTEST.max)))
          x.used = at
        }
      }
    }
    const fired = []
    for (const x of inhibitions) {
      if (!before.has(x.from) || !active.has(x.to)) continue
      const correct = x.kind !== 'compete'
      if (!correct) {
        const t = tunnel.edge(x.from, x.to)
        if (t && !t.dormant && t.width >= CONTEST.integratedWidth) continue
      }
      const k = fading(x.strength, x.used, at, correct ? CONTEST.correctHalfLifeDays : CONTEST.halfLifeDays) * renewal(x, c)
      if (k < CONTEST.quiet) continue
      const left = active.get(x.to) - k * before.get(x.from)
      if (left < SURFACE.minPass) active.delete(x.to)
      else active.set(x.to, left)
      fired.push(x.to)
      if (!learn || !correct) continue
      x.strength = round(Math.min(CONTEST.correctMax, k + CONTEST.perUse * (1 - k / CONTEST.correctMax)))
      x.used = at
    }
    return fired
  }

  /** 弄错的那件被纠正了：补上的那件伸出一条抑制连接压住它。和补上的事说的是同一回事（相似）才算，几乎一样的不算错。 */
  function extinguish(homeId, freshText, suspectIds) {
    const tokens = tokenize(freshText)
    const made = []
    for (const id of suspectIds) {
      const old = tunnel.node(id)
      if (!old || old.id === homeId || old.copyOf) continue
      const sim = similarity({ text: old.text }, tokens)
      if (sim < INTERFERE.similar || sim >= INTERFERE.rehearse) continue
      if (inhibitions.some((x) => x.from === homeId && x.to === id)) continue
      const at = now()
      inhibitions.push({ kind: 'correct', from: homeId, to: id, strength: CONTEST.correctStart, born: at, used: at, ctx: ctxIds() })
      made.push(id)
    }
    return made
  }

  // ---------- 话到嘴边 ----------

  /** 有点印象却想不起来。记下来，过一阵它会自己冒出来。 */
  function addTip(id, cue) {
    const at = now()
    tips = tips.filter((t) => t.id !== id)
    const [min, max] = TIP.incubateMinutes
    tips.push({ id, cue: String(cue).slice(0, 80), at, ripe: at + (min + random() * (max - min)) * 60000 })
    if (tips.length > TIP.max) tips.shift()
  }

  /** 该冒出来的那个。太久都没冒出来的，就真想不起来了；内容褪成空壳的，也不再冒出来。 */
  function ripeTip(at = now(), excluded = null) {
    tips = tips.filter((t) => tunnel.node(t.id) && !tunnel.node(t.id).shell && at - t.at < TIP.keepHours * HOUR)
    const tip = tips.find((t) => at >= t.ripe && !excluded?.has(t.id))
    if (tip) tips = tips.filter((t) => t !== tip)
    return tip || null
  }

  function resolveTip(id) { tips = tips.filter((t) => t.id !== id) }

  /**
   * 这个神经元被空壳复用了：id 没变，内容换了。按 id 记着的旧事一律清掉——
   * 话到嘴边（旧内容快冒出来了）、余温（旧内容的激活）、竞争抑制（旧内容结下的梁子）、当下情境。
   * 新内容不该继承这些：不然它会顶着旧内容的「快想起来了」冒出来，或被旧对手莫名压住。
   */
  function forget(id) {
    tips = tips.filter((t) => t.id !== id)
    primed.delete(id)
    inhibitions = inhibitions.filter((x) => x.from !== id && x.to !== id)
    contests.delete(id)
    for (const [from,targets] of contests) {
      targets.delete(id)
      if (!targets.size) contests.delete(from)
    }
    ctx.delete(id)
  }

  // ---------- 浮现 ----------

  /** 想起时的小常数：仅隐约想到的，活跃度只升一点（VIGOR.pass）。 */
  const VIGOR_PASS = 0.05

  /**
   * 起点已定：扩散 → 去甲增益 → 竞争抑制 → 取最亮的几件 → 用一用连着的隧道（听到一句话和走神共用）。
   *   learn   竞争抑制要不要「学」（听到一句话学；走神只读不学）
   *   edgeUse 用隧道的力度；kFor(id) 这一件算多强的提取（走神是弱提取，反刍那件是真的在想）
   */
  function resolve(active, { limit = SURFACE.limit, learn = true, edgeUse = SURFACE.use, direct = null, kFor = () => 1, excluded = null } = {}) {
    const { hops, via } = tunnel._spread_map(active, { excluded })
    neGain(active)
    // 限制额外竞争者，长消息不让所有弱线索互相抑制。纠错与遗忘仍有效。
    if (direct?.size) {
      const matches = [...direct].sort((a, b) => b[1] - a[1]).slice(0, 2 * limit)
      // 直接提及越具体，留给近期情绪和间接联想的额外权重越小。随后仍要通过纠错抑制。
      const weight = matches[0]?.[1] || 0
      for (const [id, score] of active) {
        const literal = direct.get(id) || 0
        active.set(id, score - weight * Math.max(0, score - literal))
      }
      for (const [id, score] of matches) if (!excluded?.has(id)) active.set(id, Math.max(active.get(id) || 0, score))
    }
    const fired = inhibit(active, { learn })
    const items = [...active]
      .filter(([id]) => {
        const n = tunnel.node(id)
        return n && !n.copyOf && !n.shell && !n.skill && !n.superseded
      })
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([id, value]) => {
        const node = tunnel.node(id)
        const meta = memoryMetadata(node)
        // 召回接口沿用可选字段，未知来源和发言时间留空，时间戳 0 有效。
        return {
          id, text: node.text, activation: round(value), hop: hops.get(id) ?? 0,
          ...meta, at: meta.at ?? undefined, origin: meta.origin ?? undefined,
          vivid: value >= SURFACE.vivid, k: kFor(id),
        }
      })
    const shown = new Set(items.map((i) => i.id))
    const edges = [...via.values()].filter((e) => shown.has(e.to) && shown.has(e.from))
    for (const e of edges) {
      const t = tunnel.edge(e.from, e.to)
      if (t) tunnel._use(t, edgeUse, arousal())
    }
    // 绕路：常常经过中间的球才读到另一头，两头之间直接长出捷径（和 tunnel.spread 共用 noteDetour）
    if (typeof tunnel.noteDetour === 'function') {
      for (const i of items) {
        const hop = hops.get(i.id) || 0
        if (hop < 2) continue
        let cur = i.id, from = null, dist = 0, narrow = Infinity
        for (let h = hop; h > 0; h--) {
          const v = via.get(cur)
          if (!v) break
          const e = tunnel.edge(v.from, v.to)
          if (e) { dist += e.length; narrow = Math.min(narrow, e.width) }
          cur = v.from
          if ((hops.get(cur) || 0) === 0) { from = cur; break }
        }
        if (from) tunnel.noteDetour(from, i.id, { distance: dist, narrowest: Number.isFinite(narrow) ? narrow : undefined })
      }
    }
    return { items, edges, fired, shown }
  }

  /**
   * 想起的效果：想得起内容的（vivid）算一次回忆——兴奋、进入当下情境、推迟遗忘（k 是提取强度，走神弱）；
   * 仅隐约想到的只升一点活跃度。返回想得起内容的那几件 [{ node, k }]，由调用方去重新唤起它们带的情绪。
   */
  function touch(items, { allowRewrite = true } = {}) {
    const at = now()
    const vivid = []
    for (const i of items) {
      const n = tunnel.node(i.id)
      if (!n || n.shell) continue      // 空壳没有内容可想起，不算一次回忆
      if (i.vivid) {
        tunnel.excite(n, at)
        tunnel.recollect(n, i.k ?? 1, at, { allowRewrite })
        noteExcited(n.id)
        vivid.push({ node: n, k: i.k ?? 1 })
      } else {
        tunnel.energize(n, VIGOR_PASS, at)
      }
    }
    return vivid
  }

  /**
   * 自动浮现：不用搜索。听到的话激活相关记忆，激活沿隧道扩散。激活强的想得起内容（算一次回忆），弱的只是隐约想到。
   * cue 小于 1：是它自己的念头勾起的联想，比听到别人的话弱一些。
   * 返回 { items, edges, tip, fired, vivid }
   */
  function surface(message, { cue = 1, related = [], meaning = null, limit = SURFACE.limit, learn = true } = {}) {
    const probe = tokenize(message)
    const near2 = tokenize((Array.isArray(related) ? related : []).join(' '))
    const active = new Map()
    // 上一句的余温：刚聊过的话题还在脑子里（内容褪成空壳的除外）
    for (const [id, value] of primed) {
      const left = value * SURFACE.primedKeep
      const n = tunnel.node(id)
      if (left >= SURFACE.minPass && n && !n.shell) active.set(id, left)
    }
    const near = []
    const direct = cue === 1 && probe.size >= SURFACE.seedHits ? new Map() : null
    for (const [id, score] of seedFromText(probe, { near, cue, related: near2, meaning, direct })) {
      if (score > (active.get(id) || 0)) active.set(id, score)
    }
    // 刚才卡在嘴边的，过了一阵自己冒出来，和现在聊什么无关
    const ripe = ripeTip()
    if (ripe) active.set(ripe.id, Math.max(active.get(ripe.id) || 0, SURFACE.vivid))
    const { items, edges, fired, shown } = resolve(active, { limit, learn, direct })
    if (ripe) {
      const popped = items.find((i) => i.id === ripe.id)
      if (popped) popped.popped = ripe.cue
    }
    for (const i of items) if (i.vivid) resolveTip(i.id)
    // 自己勾起的联想叠在原来的余温上，不把刚才听到的话挤掉
    if (cue < 1) for (const i of items) primed.set(i.id, Math.max(primed.get(i.id) || 0, i.activation))
    else primed = new Map(items.map((i) => [i.id, i.activation]))
    // 话到嘴边：有点印象，却想不起来
    let tip = null
    const stuck = near.filter((n) => !shown.has(n.id)).sort((a, b) => b.score - a.score)[0]
    if (stuck) {
      addTip(stuck.id, message)
      tip = { id: stuck.id, hint: String(tunnel.node(stuck.id).text).slice(0, 12) }
    }
    const vivid = touch(items)
    return { items, edges, tip, fired, vivid }
  }

  const snapshotFields = () => ({ ctx:[...ctx],inhibitions,tips,primed:[...primed] })
  function state() {
    return JSON.parse(JSON.stringify(snapshotFields()))
  }
  function snapshotTexts() {
    return partTexts('recaller',snapshotFields())
  }
  function loadState(s) {
    if (!s) return
    ctx = new Map(Array.isArray(s.ctx) ? s.ctx.filter((p) => Array.isArray(p) && tunnel.node(p[0])) : [])
    inhibitions = Array.isArray(s.inhibitions) ? s.inhibitions.filter((x) => x && tunnel.node(x.from) && tunnel.node(x.to)) : []
    contests.clear()
    for (const x of inhibitions) if (x.kind==='compete') trackContest(x)
    tips = Array.isArray(s.tips) ? s.tips.filter((t) => t && tunnel.node(t.id)) : []
    primed = new Map(Array.isArray(s.primed) ? s.primed.filter((p) => Array.isArray(p) && tunnel.node(p[0])) : [])
  }

  function snapshot() {
    return {
      context: contextNow().size,
      inhibitions: inhibitions.length,
      compete: inhibitions.filter((x) => x.kind === 'compete').length,
      correct: inhibitions.filter((x) => x.kind !== 'compete').length,
      tips: tips.length,
    }
  }

  return {
    seedFromText, surface, resolve, touch, neGain, inhibit, extinguish, addTip, ripeTip, resolveTip, forget,
    contextNow, noteExcited, ctxIds, contextMatch, stampContext, clarity, renewal, rivals,
    inhibitions: () => inhibitions.map((x) => ({ ...x })), tips: () => tips.map((t) => ({ ...t })),
    state, snapshotTexts, loadState, snapshot,
  }
}
