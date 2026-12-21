// src/loop/sleep.js
// 睡眠整理 —— consolidate / reflect / retell（S7）。
//
// 白天信息先进记忆（contextual 层），晚上睡眠窗口自动整理：
//   consolidate：把零散的情景记忆归并成知识
//   reflect：反思成自我认知/世界观/做法（写入 self/knowledge 层）
//   retell：重述淡化的情绪（把带情绪的记忆按规则弱化）
//
// 这是「记忆整理交给谁」的答案：交给「晚上那个我」——内循环的睡眠阶段。
// 走预算闸限流，受写闸 + 审计约束（整理产物是写入，不是绕过治理）。

import { gateWrite } from '../governance/write-gate.js'
import { tokenize, similarity } from '../memory/tokens.js'
import { localWork, memoryMetadata } from '../memory/memory.js'
import { correctionInfo, isAppointment, linkedCorrection, superseded } from '../memory/corrections.js'
import { sourceText } from '../memory/reply.js'
import { containsExpressionCue } from '../core/expression.js'
// 别名：createSleep 里已经有一个 sqlite 版的 retell()，同名会把这里的遮住
import { retellBatch, retell as retellNode, reappraiseBatch, reappraise as reappraiseNode, closeWindows } from '../memory/reconsolidate.js'

// 对齐虚穹枢 neuro.js SLEEP / ORDER、memory.js PRACTICE
const SLEEP = { replayMax: 40, replayGapMinutes: 60, replayUse: 0.15, interleave: 6, scale: 0.95, deepAt: 0.5, remPairs: 2, remReach: 0.3 }
const ORDER = { minGapMs: 2000, rate: 0.2 }
const PRACTICE = { replay: 0.5 }

export function createSleep({ memory, audit, config = {}, tunnel = null, desire = null, emotion = null, holds = () => false, now = Date.now } = {}) {
  const quietStart = config.quietStart || '22:00'
  const quietEnd = config.quietEnd || '07:00'
  let sleptAt = 0   // 上次睡醒整理的时间（对应 psyche.sleptAt）
  let manualRestUntil = 0 // 手动哄睡后的最短休息截止时间；随睡眠状态快照恢复

  const skipSummary = item => !!item && (item.layer === 'rejected' || localWork(item) || superseded(item)
    || containsExpressionCue(sourceText(item)) || correctionInfo(item) || linkedCorrection(item) || isAppointment(sourceText(item)))
  function isEligibleTunnelNode(node) {
    if (node?.recordType === 'work' || containsExpressionCue(node?.text)) return false
    const memoryId = node?.memId || node?.id
    const source = memoryId ? memory?.get?.(memoryId) : null
    return !skipSummary(source)
  }

  // Tunnel nodes do not retain session metadata. Resolve their source memory before
  // sending any text to a model; derived/copy nodes use memId when present.
  function ownedModelGroups(nodes) {
    const groups = new Map()
    for (const node of nodes) {
      const memoryId = node.memId || node.id
      const source = memoryId ? memory?.get?.(memoryId) : null
      if (!source || source.silenced || skipSummary(source) || node.recordType === 'work' || containsExpressionCue(node.text)
          || holds(memoryId) || typeof source.session !== 'string' || !source.session.trim()) continue
      if (!groups.has(source.session)) groups.set(source.session, [])
      groups.get(source.session).push(node)
    }
    return groups
  }

  function isQuiet(hour) {
    const s = hhmmToMin(quietStart)
    const e = hhmmToMin(quietEnd)
    const m = hour * 60
    if (s <= e) return m >= s && m < e
    return m >= s || m < e  // 跨午夜
  }

  // consolidate：把 contextual 层未归并的零散记录归并成知识，归并后标记源记录
  // 铁律：按来源(origin)分组，user 说的 和 self 想的 绝不合并——
  //       否则她自己的推测会被当成用户说过的话。
  function consolidate() {
    // 预算只计合格记录，jot 属于学习管线，不能挤占情景整理名额。
    const fresh = memory.list({ layer: 'contextual', limit: 200,
      filter: (i) => !holds(i.id) && !skipSummary(i)
        && !(i.tags || []).includes('consolidated') && !(i.tags || []).includes('jot') })
    if (fresh.length === 0) return { merged: 0, skipped: 0 }

    // 同一会话、同一来源才可合并。私聊授权日后可能解除，原始会话边界必须保留。
    const groups = new Map()
    for (const item of fresh) {
      const origin = memoryMetadata(item).origin ?? 'unknown'
      const session = item.session ?? null
      const key = JSON.stringify([session, origin])
      if (!groups.has(key)) groups.set(key, { session, origin, items: [] })
      groups.get(key).items.push(item)
    }

    // 每组单独归并，产出带来源标记
    const produced = []
    for (const { session, origin, items: groupItems } of groups.values()) {
      const prefix = '[' + session + '] '
      const texts = groupItems.map((i) => i.content.startsWith(prefix) ? i.content.slice(prefix.length) : i.content)
      const keywords = extractKeywords(texts, 5)
      const originLabel = origin === 'user' ? '用户说的' : origin === 'self' ? '我自己想的' : '来源未知'
      const summary = `# 今日沉淀（${originLabel}）\n关键词：${keywords.join(' / ')}\n${texts.join('；')}`
      const r = gateWrite(memory, audit, 'knowledge',
        summary,
        { session, reviewers: ['reflect'], mode: config.writeGate || 'warn', createdAt: now() }
      )
      // 产出标记来源（self 整理的产物，标 origin:self；user 的沉淀标 origin:user 保持可追溯）
      const producedNode = memory.get(r.id)
      if (producedNode) {
        memory.update(r.id, { tags: [...(producedNode.tags || []), `origin:${origin}`, 'record:summary'] })
      }
      produced.push({ origin, node: r.id, keywords })

      // 归并后：标记源记录（沉寂），避免下次重复归并
      for (const item of groupItems) {
        const cur = memory.get(item.id)
        if (cur) {
          memory.update(item.id, { tags: [...(cur.tags || []), 'consolidated'] })
          memory.silence(item.id)
        }
      }
    }
    return { merged: fresh.length, groups: produced }
  }

  // reflect：反思成自我认知（写入 self 层，tier 3 需 reflect+verify+human）
  function reflect(insight) {
    const r = gateWrite(memory, audit, 'self',
      `# 反思\n${insight}`,
      { reviewers: ['reflect', 'verify'], mode: config.writeGate || 'warn', createdAt: now() }
    )
    if (r.id) {
      const node = memory.get(r.id)
      memory.update(r.id, { tags: [...(node.tags || []), 'origin:self', 'record:reflection'] })
    }
    return r
  }

  // generalize：同类经历总结成一条常识（对齐虚穹枢 generalizeMemories）
  // 规则版：没有 LLM 时，只留下「这类事经历过好几次」的印象（不编原因、不加细节）
  // LLM 注入点：config.llm 提供 complete 时，用它总结真实规律
  async function generalize({ llm = null } = {}) {
    const jots = memory.list({ layer: 'contextual', limit: 200,
      filter: (m) => (m.tags || []).includes('jot') && !(m.tags || []).includes('generalized')
        && !(m.tags || []).includes('origin:self') && !skipSummary(m) })
    if (jots.length < 2) return { generalized: 0 }

    // 按共享关键词把「同类事」分组
    const groups = groupBySharedKeyword(jots)
    let made = 0
    const nodes = []
    for (const group of groups) {
      if (group.length < 2) continue  // 只经历过一次的，不够总结
      const key = group[0].content.slice(0, 8)
      const text = llm
        ? await llmGeneralize(llm, group)   // 有模型：总结真实规律
        : `和「${key}」有关的这类事，经历过好几次`  // 无模型：只留印象
      const r = gateWrite(memory, audit, 'knowledge',
        `# 常识\n${text}`,
        { session: group[0].session, reviewers: ['reflect'], mode: config.writeGate || 'warn', createdAt: now() }
      )
      if (r && r.id) {
        const node = memory.get(r.id)
        memory.update(r.id, { tags: [...(node.tags || []), 'origin:user', 'record:generalization'] })
        made++
        nodes.push({ id: r.id, text: `# 常识\n${text}` })
        // 标记碎片已泛化
        for (const item of group) {
          const cur = memory.get(item.id)
          if (cur) memory.update(item.id, { tags: [...(cur.tags || []), 'generalized'] })
        }
      }
    }
    return { generalized: made, nodes }
  }

  // retell：复述淡化情绪（对齐虚穹枢 retellMemories）
  // 规则版：没有 LLM 时，标记已复述；有 LLM 时用它「用自己的话重讲、保留大意、丢掉细节」，
  // 重讲的结果写回——但只能变短（和 retellNodes 同一条铁律：模型不能借复述往记忆里塞新东西）。
  async function retell({ llm = null } = {}) {
    const toRetell = memory.list({ layer: 'contextual', limit: 100,
      filter: (m) => !holds(m.id) && !skipSummary(m) && !(m.tags || []).includes('retold') })
    if (toRetell.length === 0) return { retold: 0, byModel: 0 }
    let retold = 0
    let byModel = 0
    for (const item of toRetell) {
      if (llm) {
        try {
          const prefix = '[' + item.session + '] '
          const content = typeof item.session === 'string' && item.content.startsWith(prefix)
            ? item.content.slice(prefix.length) : item.content
          const r = typeof item.session === 'string' && item.session.trim()
            ? await llm({ purpose: 'retell', content }) : null
          const text = r && typeof r === 'object' ? (r.text ?? null) : (typeof r === 'string' ? r : null)
          const orig = String(item.content || '')
          const trimmed = typeof text === 'string' ? text.trim() : ''
          // 只认「非空、且不比原文长」的重讲；回废话/变长了就保留原文（降级，不硬写）
          if (trimmed && trimmed.length <= orig.length) {
            memory.update(item.id, { content: trimmed })
            byModel++
          }
        } catch { /* 模型不可用：降级到规则版（只标记） */ }
      }
      const cur = memory.get(item.id)
      if (cur) memory.update(item.id, { tags: [...(cur.tags || []), 'retold'] })
      retold++
    }
    return { retold, byModel }
  }

  // ======== 离线整理：回放 → 定型 → REM（逐条对齐虚穹枢 memory.offline）========
  // 数据映射：source.excited = 精神网节点 lastActive；fragment.captured = 节点 captured；
  //          fragment.emotion = 节点 emotion；fragment.practice = 节点 practice；
  //          wants = 欲望层（desire.strongest）。

  function _arousal() {
    if (!emotion) return 0
    const dims = emotion.snapshot().dims
    return Math.max(...['喜', '怒', '恐', '惊'].map((n) => dims[n] || 0))
  }

  function _tone(node) {
    if (!node.emotion) return null
    return { name: node.emotion.name, strength: tunnel.round(Math.min(1, node.emotion.value / 1)) }
  }

  function _strongestWant() {
    if (!desire) return null
    const all = desire.snapshot().filter((d) => d.strength > 0)
    return all.reduce((a, b) => (!a || b.strength > a.strength ? b : a), null)
  }

  /** 回放：挑着放、倒着放有结果的那段、交错放存得深的旧隧道。返回被回放的隧道集合。 */
  function _replay(since) {
    const replayed = new Set()
    if (!tunnel) return replayed
    const want = _strongestWant()
    const wantTokens = want ? tokenize(want.text) : null
    const today = tunnel.nodes.filter((n) => !n.copyOf && !n.shell && n.lastActive && n.lastActive >= since)   // 沉默的旧份、空壳不回放
    const todaySet = new Set(today.map((n) => n.id))
    const captured = (n) => !!(n.captured && n.captured >= since)
    const priority = (n) => {
      const tone = _tone(n)
      return (tone ? tone.strength : 0) + (captured(n) ? 0.5 : 0)
        + (wantTokens && similarity({ text: n.text }, wantTokens) > 0 ? 0.5 : 0)
        + (n.practice ? PRACTICE.replay : 0)   // 想记住的，睡觉时优先回放
    }
    const seq = today.map((n) => ({ n, p: priority(n) }))
      .sort((a, b) => b.p - a.p || b.n.lastActive - a.n.lastActive)
      .slice(0, SLEEP.replayMax)
      .map((x) => x.n)
      .sort((a, b) => a.lastActive - b.lastActive)

    const arousal = _arousal()
    const path = []
    const links = []
    for (let i = 1; i < seq.length; i++) {
      const [a, b] = [seq[i - 1], seq[i]]
      const gap = b.lastActive - a.lastActive
      if (gap < ORDER.minGapMs || gap > SLEEP.replayGapMinutes * 60e3) continue   // 同一瞬间分不出先后
      const t = tunnel.edge(a.id, b.id)
      if (!t || t.dormant) continue
      tunnel._use(t, SLEEP.replayUse, arousal)
      tunnel._point(t, a.id, ORDER.rate)
      replayed.add(t)
      links.push(i)
      if (path[path.length - 1] !== a.id) path.push(a.id)
      path.push(b.id)
    }

    // 倒放：从有结果（被捕获）的那件往回走，把通向它的一路再走一遍
    let end = -1
    for (let i = seq.length - 1; i >= 0; i--) if (captured(seq[i])) { end = i; break }
    for (const i of links.filter((i) => i <= end).reverse()) {
      tunnel._use(tunnel.edge(seq[i - 1].id, seq[i].id), SLEEP.replayUse / 2, arousal)
    }

    // 被回放到的事，这一夜记一次（巩固：回放够了夜数，海马里的经历就在皮层长出一份）
    const ids = new Set()
    for (const t of replayed) { ids.add(t.a); ids.add(t.b) }
    const bump = () => {
      for (const id of ids) {
        const n = tunnel.node(id)
        if (n && !n.copyOf) n.replays = (n.replays || 0) + 1
      }
    }

    // 交错：夹着几条相连的、存得深的旧隧道（旧的不被新的挤掉）
    const span = tunnel.RULES.maxScale - tunnel.RULES.minScale
    let mixed = 0
    for (const n of seq) {
      if (mixed >= SLEEP.interleave) break
      const old = tunnel.tunnels.find((t) => !t.dormant && !replayed.has(t) && (t.a === n.id || t.b === n.id)
        && !todaySet.has(t.a === n.id ? t.b : t.a) && (tunnel.RULES.maxScale - t.length) / span >= SLEEP.deepAt)
      if (!old) continue
      tunnel._use(old, SLEEP.replayUse / 2, arousal)
      replayed.add(old)
      ids.add(old.a); ids.add(old.b)
      mixed++
    }
    bump()
    return replayed
  }

  /** 定型：被回放的候选深度定下来；没回放的候选掉一半，浅的收细（深的不动）。 */
  function _settleTunnels(replayed = new Set()) {
    if (!tunnel) return
    const { RULES, clamp, round } = tunnel
    const span = RULES.maxScale - RULES.minScale
    for (const t of tunnel.tunnels) {
      t.settled = true
      if (replayed.has(t)) t.labileLength = 0
      else {
        t.labileLength = round((t.labileLength || 0) / 2)
        if ((RULES.maxScale - t.length) / span < SLEEP.deepAt) {
          t.width = round(clamp(RULES.minScale + (t.width - RULES.minScale) * SLEEP.scale))
        }
      }
      tunnel._wear(t, 0, 0)
    }
  }

  /** REM：ACh 高、NE 几乎为零，联想传得远。从带情绪最重的几件出发，偶尔和离得很远的一件连上一条试探的细线。 */
  function _rem(since) {
    const out = []
    if (!tunnel) return out
    const today = tunnel.nodes
      .filter((n) => !n.copyOf && !n.shell && n.lastActive && n.lastActive >= since)
      .map((n) => ({ n, w: (_tone(n) || { strength: 0 }).strength }))
      .sort((a, b) => b.w - a.w || b.n.lastActive - a.n.lastActive)
      .slice(0, SLEEP.remPairs)
      .map((x) => x.n)
    for (const s of today) {
      const active = new Map([[s.id, 1]])
      const { hops } = tunnel._spread_map(active, { dream: true })
      const far = [...active]
        .filter(([id, v]) => id !== s.id && (hops.get(id) || 0) >= 3 && v >= SLEEP.remReach
          && tunnel.node(id) && !tunnel.node(id).copyOf && !tunnel.node(id).shell && !tunnel.edge(s.id, id) && !tunnel.touching(s.id, id))
        .sort((a, b) => b[1] - a[1])[0]
      if (!far) continue
      const t = tunnel._grow(s.id, far[0], 9, 1, 'reach')
      if (!t) continue
      t.tentative = true
      t.tagged = now()
      out.push([s.id, far[0]])
    }
    return out
  }

  /**
   * 复述：想起时打开了改写窗口的记忆，睡觉时被重新讲一遍（只能变短，不能多出东西；原文留在 raw）。
   * llm({ purpose:'retell', items:[{id,text}] }) → { id: 重讲的版本 }；没有模型就用要旨（gistOf）。
   */
  async function retellNodes({ llm = null } = {}) {
    if (!tunnel) return { retold: 0 }
    const batch = retellBatch(tunnel.nodes.filter((node) => isEligibleTunnelNode(node)
      && !holds(node.memId || node.id)))
    const told = new Map()
    if (llm && batch.length) {
      // Keep the existing one-call sleep budget. Remaining sessions use the
      // local gist path below and can be considered in a later sleep window.
      const group = ownedModelGroups(batch).values().next().value
      if (group) {
        try {
          const r = await llm({ purpose: 'retell', items: group.map((n) => ({ id: n.id, text: n.text })) })
          const map = r && typeof r === 'object' && !Array.isArray(r) ? (r.items || r) : {}
          for (const [id, value] of Object.entries(map)) {
            if (group.some((n) => n.id === id) && typeof value === 'string') told.set(id, value)
          }
        } catch { /* 模型不可用：退回要旨 */ }
      }
    }
    for (const n of batch) retellNode(n, told.get(n.id))
    return { retold: batch.length, byModel: told.size }
  }

  /**
   * 重评：睡前还让它难受、又在比当时平静的时候想起过的事，换个角度想：想通了，那段记忆的情绪轻一截，越练越会。
   * 新的看法由 reframe(items) 给出（模型写；想不通的不硬写，也不自我安慰）。没有 reframe 就不重评，
   * 返回有多少件在等——不造一句固定的「新看法」。skill/onSkill：越练越会的本事（psyche 存）。
   */
  async function reappraiseNodes({ reframe = null, nature = {}, skill = 0, onSkill = () => {} } = {}) {
    if (!tunnel) return { reframed: 0, waiting: 0 }
    const batch = reappraiseBatch(tunnel.nodes.filter((node) => isEligibleTunnelNode(node)
      && !holds(node.memId || node.id)), nature, now())
    if (!reframe || !batch.length) return { reframed: 0, waiting: batch.length }
    const views = new Map()
    // Keep the existing one-call sleep budget while containing each request to
    // the highest-priority eligible session in this phase.
    const group = ownedModelGroups(batch).values().next().value
    if (group) {
      try {
        const r = await reframe(group.map((n) => ({ id: n.id, text: String(n.text).slice(0, 160), emotion: n.emotion.name, value: n.emotion.value })))
        if (r && typeof r === 'object') {
          for (const node of group) if (typeof r[node.id] === 'string') views.set(node.id, r[node.id])
        }
      } catch { /* 该会话本地保持等待，不把其他会话带进同一请求 */ }
    }
    let reframed = 0
    let cur = skill
    for (const n of batch) {
      const r = reappraiseNode(n, views.get(n.id), { skill: cur, at: now(), nature })
      if (!r) continue
      cur = r.skill
      onSkill(cur)
      reframed++
    }
    return { reframed, waiting: batch.length - reframed }
  }

  /** 离线整理：回放、定型、远处偶尔连上。睡觉时做。 */
  function offline() {
    if (!tunnel) return { replayed: 0, rem: [], moved: [], sleptAt }
    const since = sleptAt || 0
    tunnel.clearUsed()
    const replayed = _replay(since)
    _settleTunnels(replayed)
    const rem = _rem(since)
    const closed = closeWindows(tunnel.nodes)           // 这一轮整理过去，之前打开的改写窗口都关了
    sleptAt = now()
    tunnel.clearUsed()
    // 搬家：加工出来的去加工它的地方；海马里巩固够了的在皮层长出一份，旧的那份留在原处慢慢沉默
    const moved = tunnel.relocate({ at: sleptAt })
    return { replayed: replayed.size, rem, moved, closedWindows: closed, sleptAt }
  }

  function state() { return { sleptAt, manualRestUntil } }
  function loadState(s) {
    if (s && Number.isFinite(Number(s.sleptAt))) sleptAt = Number(s.sleptAt)
    if (s && Number.isFinite(Number(s.manualRestUntil))) manualRestUntil = Number(s.manualRestUntil)
  }
  function protectManualRest(at = now()) { manualRestUntil = Number(at) + 10 * 60e3 }
  function clearManualRest() { manualRestUntil = 0 }
  function manualRestActive(at = now()) { return Number(at) < manualRestUntil }

  return { isQuiet, consolidate, reflect, generalize, retell, retellNodes, reappraiseNodes, offline, state, loadState,
    protectManualRest, clearManualRest, manualRestActive,
    _replay, _settleTunnels, _rem }
}

// 按共享关键词把「同类事」分组（粗粒度）
function groupBySharedKeyword(jots) {
  const groups = []
  const used = new Set()
  for (const a of jots) {
    if (used.has(a.id)) continue
    const group = [a]
    used.add(a.id)
    for (const b of jots) {
      if (used.has(b.id)) continue
      if ((a.session ?? null) === (b.session ?? null) && shareKeyword(a.content, b.content)) {
        group.push(b)
        used.add(b.id)
      }
    }
    groups.push(group)
  }
  return groups
}

function shareKeyword(a, b) {
  // 单字 + 2字词都参与共享判断（"鱼"这种单字也能建立关联）
  const STOP = new Set(['我', '你', '他', '她', '它', '们', '的', '了', '是', '在', '很', '就', '都', '也', '有', '和', '与', '不', '这', '那', '好'])
  const ta = (String(a).match(/[\u4e00-\u9fa5]/g) || []).filter((c) => !STOP.has(c))
  const tb = (String(b).match(/[\u4e00-\u9fa5]/g) || []).filter((c) => !STOP.has(c))
  return ta.some((t) => tb.includes(t))
}

async function llmGeneralize(llm, group) {
  const r = await llm({ purpose: 'generalize', content: group.map((g) => g.content) })
  return typeof r === 'string' ? r : (r?.text || group[0].content.slice(0, 8))
}

function hhmmToMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim())
  if (!m) return 0
  return Number(m[1]) * 60 + Number(m[2])
}

// 粗粒度中文关键词抽取：按词频取 top N（不依赖分词库）
function extractKeywords(contents, n) {
  const freq = new Map()
  const stop = new Set(['的', '了', '是', '在', '和', '就', '都', '也', '有', '不', '我', '你', '他', '她', '这', '那', '个', '们', '今天', '我们', '一个', '什么', '怎么', '可以', '就是', '还是'])
  for (const text of contents) {
    // 简单切分：连续汉字/字母数字算一个词
    const words = String(text).match(/[\u4e00-\u9fa5]{2,}|[A-Za-z0-9_-]{3,}/g) || []
    for (const w of words) {
      if (stop.has(w) || w.length < 2) continue
      freq.set(w, (freq.get(w) || 0) + 1)
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([w]) => w)
}
