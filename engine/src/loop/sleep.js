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

import { effectiveWriteGate, gateWrite } from '../governance/write-gate.js'
import { tokenize, similarity } from '../memory/tokens.js'
import { localWork, memoryMetadata } from '../memory/memory.js'
import { correctionInfo, isAppointment, linkedCorrection, superseded } from '../memory/corrections.js'
import { sourceText, validSource } from '../memory/reply.js'
import { containsExpressionCue } from '../core/expression.js'
// 别名：createSleep 里已经有一个 sqlite 版的 retell()，同名会把这里的遮住
import { retellBatch, retell as retellNode, reappraiseBatch, reappraise as reappraiseNode, closeWindows } from '../memory/reconsolidate.js'

// 对齐虚穹枢 neuro.js SLEEP / ORDER、memory.js PRACTICE
const SLEEP = { replayMax: 40, replayGapMinutes: 60, replayUse: 0.15, interleave: 6, scale: 0.95, deepAt: 0.5, remPairs: 2, remReach: 0.3 }
const ORDER = { minGapMs: 2000, rate: 0.2 }
const PRACTICE = { replay: 0.5 }
// 每份摘要只汇总少量材料，避免撤回一条就连带整晚的记录。
const GROUP_LIMIT = 4
const RETELL_CHECKED = 'retell-checked:v4'

function textOf(item) {
  const prefix = '[' + item.session + '] '
  return item.session && item.content.startsWith(prefix) ? item.content.slice(prefix.length) : item.content
}

function sameSource(a, b) {
  return !!a && !!b && a.id === b.id && a.session === b.session && a.layer === b.layer
    && a.content === b.content && a.createdAt === b.createdAt && a.sensitivity === b.sensitivity
    && a.protected === b.protected && a.verificationState === b.verificationState
    && JSON.stringify(a.tags) === JSON.stringify(b.tags)
}

export function createSleep({ memory, audit, config = {}, tunnel = null, desire = null, emotion = null, holds = () => false, now = Date.now } = {}) {
  const quietStart = config.quietStart || '22:00'
  const quietEnd = config.quietEnd || '07:00'
  let sleptAt = 0   // 上次睡醒整理的时间（对应 psyche.sleptAt）
  let manualRestUntil = 0 // 手动哄睡后的最短休息截止时间；随睡眠状态快照恢复

  const skipSummary = item => !!item && (item.archived || item.layer === 'rejected' || item.verificationState === 'rejected'
    || localWork(item) || superseded(item)
    || (item.tags?.includes('retold') && !item.tags.includes(RETELL_CHECKED))
    || containsExpressionCue(sourceText(item)) || correctionInfo(item) || linkedCorrection(item) || isAppointment(sourceText(item)))

  // 复述、沉淀和归纳只从原始情景与有效摘记取材。显式撤回、冷档及未完成约定均不消化。
  function eligible(item) {
    if (!item || item.silenced || item.layer !== 'contextual' || holds(item.id) || skipSummary(item)
        || item.protected || !['internal', 'public'].includes(item.sensitivity)
        || !['speech', 'unknown'].includes(memoryMetadata(item).recordType)
        || item.tags.some(tag => tag.startsWith('derived-from:'))) return false
    const links = item.tags.filter(tag => tag.startsWith('source-id:'))
    if (links.length === 0) return true
    if (links.length !== 1 || !item.tags.includes('jot') || !validSource(item, memory)) return false
    const original = memory.getForSessions(links[0].slice(10), [item.session])
    return !!original && original.layer === 'contextual' && !original.tags.includes('jot')
      && !original.tags.some(tag => tag.startsWith('source-id:')) && eligible(original)
  }

  function unchanged(items) {
    return items.every(before => {
      const current = memory.get(before.id)
      return sameSource(before, current) && eligible(current)
    })
  }

  // 同一保存点内写明来源、记账并标记原件。模型等待不占用事务；返回时再次检查来源。
  function publish(items, type, origin, content, marker) {
    return memory.transaction(() => {
      if (!unchanged(items)) return null
      const refs = new Set()
      for (const item of items) {
        refs.add(item.id)
        for (const tag of item.tags) if (tag.startsWith('source-id:')) refs.add(tag.slice(10))
      }
      const tags = ['record:' + type, 'origin:' + origin, ...Array.from(refs, id => 'derived-from:' + id)]
      const r = gateWrite(memory, audit, 'knowledge', content, {
        session: items[0].session, reviewers: ['reflect'], mode: effectiveWriteGate(config), createdAt: now(),
      })
      if (!r.id) return null
      const written = memory.update(r.id, { tags })
      if (!written || !tags.every(tag => written.tags.includes(tag)) || !memory.validParents(written)) {
        throw new Error('睡眠整理来源未完整写入')
      }
      for (const item of items) {
        mark(item, marker)
        if (marker === 'consolidated' && !memory.silence(item.id, marker)) throw new Error('睡眠整理未完成沉淀')
      }
      return r.id
    })
  }

  function mark(item, marker) {
    // 旧版 retold 曾覆盖过原件。本版仅追加标记，绝不为旧行补写原件证明。
    const marks = marker === 'retold' ? [marker, RETELL_CHECKED] : [marker]
    const row = memory.update(item.id, { tags: [...item.tags, ...marks] })
    if (!row || !marks.every(tag => row.tags.includes(tag))) throw new Error('睡眠整理标记未写入')
  }

  function isEligibleTunnelNode(node) {
    if (node?.recordType === 'work' || containsExpressionCue(node?.text)) return false
    const memoryId = node?.memId || node?.id
    const source = memoryId ? memory?.get?.(memoryId) : null
    return !skipSummary(source)
  }

  // 隧道里的复制节点可能沿用旧正文。按 memId 回查，先取优先级最高的一个会话。
  function modelSource(node) {
    const id = node.memId || node.id
    const source = id ? memory?.get?.(id) : null
    if (!source || source.silenced || typeof source.session !== 'string' || !source.session.trim()
      || holds(id) || skipSummary(source) || node.recordType === 'work' || containsExpressionCue(node.text)) return null
    if (source.layer && !eligible(source)) return null
    if (typeof source.content === 'string' && textOf(source) !== (node.raw || node.text)) return null
    return source
  }

  function modelBatch(nodes) {
    const group = []
    for (const node of nodes) {
      const source = modelSource(node)
      if (!source || (group.length && source.session !== group[0].source.session)) continue
      group.push({ node, source, id:node.id, text:node.text })
    }
    return group
  }

  // 同一模型请求内材料相互可见。其间任意来源被撤回、归档或换了内容，丢弃整批输出。
  function batchCurrent(group) {
    return group.every(({ node, source, id, text }) => tunnel.node(id) === node && node.text === text
      && sameSource(source, modelSource(node)))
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
    // 预算只计能提取主题的记录，避免大量寒暄和符号反复挤占名额。
    const topics = new Map()
    const fresh = memory.list({ layer: 'contextual', limit: null, filter: item => {
      if (item.tags.includes('consolidated') || item.tags.includes('jot') || !eligible(item)) return false
      const words = extractKeywords(textOf(item))
      if (!words.length) return false
      topics.set(item.id, words)
      return true
    } })
    if (fresh.length === 0) return { merged: 0, skipped: 0 }

    // 同一会话、同一来源才可合并。私聊授权日后可能解除，原始会话边界必须保留。
    const groups = new Map()
    for (const item of fresh) {
      const origin = memoryMetadata(item).origin ?? 'unknown'
      const session = item.session ?? null
      const key = JSON.stringify([session, origin])
      if (!groups.has(key)) groups.set(key, { origin, items: [] })
      groups.get(key).items.push(item)
    }

    // 只写精简主题，避免把多条原话拼成新的长文。原话留在有独立 ID 的情景记录里。
    const produced = []
    let merged = 0
    for (const { origin, items } of groups.values()) {
      for (let i = 0; i < items.length; i += GROUP_LIMIT) {
        const batch = items.slice(i, i + GROUP_LIMIT)
        const keywords = [...new Set(batch.flatMap(item => topics.get(item.id)))]
        const summary = '# 整理摘要\n提到的主题：' + keywords.join('、')
        const node = publish(batch, 'summary', origin, summary, 'consolidated')
        if (!node) continue
        produced.push({ origin, node, keywords })
        merged += batch.length
      }
    }
    return { merged, groups: produced }
  }

  // reflect：反思成自我认知（写入 self 层，tier 3 需 reflect+verify+human）
  function reflect(insight) {
    const r = gateWrite(memory, audit, 'self',
      `# 反思\n${insight}`,
      { reviewers: ['reflect', 'verify'], mode: effectiveWriteGate(config), createdAt: now() }
    )
    if (r.id) {
      const node = memory.get(r.id)
      memory.update(r.id, { tags: [...(node.tags || []), 'origin:self', 'record:reflection'] })
    }
    return r
  }

  // generalize：同类经历总结成一条常识（对齐虚穹枢 generalizeMemories）
  // 规则版：没有 LLM 时，只留下「这类事经历过好几次」的印象（不编原因、不加细节）
  async function generalize({ llm = null } = {}) {
    // 一条发言就算有多份摘记，也不能凭同一份证据推断“发生过好几次”。
    const seen = new Set()
    const jots = memory.list({ layer: 'contextual', limit: null, filter: m => {
      if (!m.tags.includes('jot') || m.tags.includes('generalized')
          || memoryMetadata(m).origin !== 'user' || !eligible(m)) return false
      const id = m.tags.find(tag => tag.startsWith('source-id:'))?.slice(10) ?? m.id
      if (seen.has(id)) return false
      seen.add(id)
      return true
    } })
    if (jots.length < 2) return { generalized: 0 }

    // 按共享关键词把「同类事」分组
    const groups = groupBySharedKeyword(jots)
    let made = 0
    const nodes = []
    for (const group of groups) {
      if (group.length < 2 || !unchanged(group)) continue
      const key = textOf(group[0]).slice(0, 8)
      let text = `和「${key}」有关的这类事，经历过好几次`
      if (llm && group[0].session?.trim()) {
        try {
          const result = await llm({ purpose: 'generalize', content: group.map(textOf) })
          const answer = typeof result === 'string' ? result : result?.text
          if (typeof answer === 'string' && answer.trim()) text = answer.trim().slice(0, 240)
        } catch { /* 模型不可用时保留本地印象 */ }
      }
      const content = '# 常识\n' + text
      const id = publish(group, 'generalization', 'self', content, 'generalized')
      if (!id) continue
      made++
      nodes.push({ id, text: content })
    }
    return { generalized: made, nodes }
  }

  // retell：复述淡化情绪（对齐虚穹枢 retellMemories）
  // 原件与同字摘记只调用一次。模型有更短的复述时另写一条无发言锚的衍生记录。
  async function retell({ llm = null } = {}) {
    const toRetell = memory.list({ layer: 'contextual', limit: llm ? 100 : null,
      filter: m => !m.tags.includes('retold') && !m.tags.some(tag => tag.startsWith('source-id:')) && eligible(m) })
    if (toRetell.length === 0) return { retold: 0, byModel: 0 }
    let retold = 0
    let byModel = 0
    for (const item of toRetell) {
      if (!unchanged([item])) continue
      const content = textOf(item).trim()
      let text = ''
      if (llm && item.session?.trim() && content) {
        try {
          const result = await llm({ purpose: 'retell', content })
          const answer = typeof result === 'string' ? result : result?.text
          if (typeof answer === 'string') text = answer.trim()
        } catch { /* 模型不可用：降级到规则版（只标记） */ }
      }
      if (text && text.length < content.length) {
        if (!publish([item], 'retelling', 'self', text, 'retold')) continue
        byModel++
      } else {
        if (!unchanged([item])) continue
        mark(item, 'retold')
      }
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
      const group = modelBatch(batch)
      if (group.length) {
        try {
          const r = await llm({ purpose: 'retell', items: group.map((n) => ({ id: n.id, text: n.text })) })
          const map = r && typeof r === 'object' && !Array.isArray(r) ? (r.items || r) : {}
          for (const [id, value] of Object.entries(map)) {
            if (group.some((n) => n.id === id) && typeof value === 'string') told.set(id, value)
          }
        } catch { /* 模型不可用：退回要旨 */ }
        if (!batchCurrent(group)) return { retold: 0, byModel: 0 }
      }
    }
    let retold = 0
    for (const n of batch) {
      if (!isEligibleTunnelNode(n) || holds(n.memId || n.id)) continue
      retellNode(n, told.get(n.id))
      retold++
    }
    return { retold, byModel: told.size }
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
    const group = modelBatch(batch)
    if (group.length) {
      try {
        const r = await reframe(group.map(({ id, text, node }) => ({
          id, text: String(text).slice(0, 160), emotion: node.emotion.name, value: node.emotion.value,
        })))
        if (r && typeof r === 'object') {
          for (const node of group) if (typeof r[node.id] === 'string') views.set(node.id, r[node.id])
        }
      } catch { /* 该会话本地保持等待，不把其他会话带进同一请求 */ }
      if (!batchCurrent(group)) return { reframed: 0, waiting: batch.length }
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
      if ((a.session ?? null) === (b.session ?? null) && shareKeyword(textOf(a), textOf(b))) {
        group.push(b)
        used.add(b.id)
        if (group.length === GROUP_LIMIT) break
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
  const tb = new Set(String(b).match(/[\u4e00-\u9fa5]/g) || [])
  return ta.some(t => tb.has(t))
}

function hhmmToMin(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim())
  if (!m) return 0
  return Number(m[1]) * 60 + Number(m[2])
}

// 只取短主题，保留连续短语，避免把截断的长句当作事实或将原话全量拼接。
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const stop = new Set(['的','了','我','你','他','她','我们','今天','一个','什么','怎么','可以','就是','还是'])
function extractKeywords(text) {
  const out = new Set()
  let phrase = ''
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    const omit = !isWordLike || stop.has(segment) || segment.length > 12
    if (omit || phrase.length + segment.length > 12) {
      if (phrase.length >= 2) out.add(phrase)
      phrase = ''
      if (out.size === 3) break
    }
    if (!omit) phrase += segment
  }
  if (phrase.length >= 2) out.add(phrase)
  return [...out]
}
