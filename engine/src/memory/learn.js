// src/memory/learn.js
// 记忆学习层 —— Hindsight 式 retain / recall / reflect，全本地。
//
// retain：从对话抽「值得记的碎片」进 jot 层（不治理，像海马体）
// recall：字面 + 关键词融合召回（语义嵌入后续接入）
// reflect：夜间把碎片升华成「心智模型」，产物必过治理闸
//
// 与治理层（governance/）分工：这里管「学什么」，治理层管「学进去的受不受审」。

import { effectiveWriteGate, gateWrite } from '../governance/write-gate.js'
import { localWork, memoryMetadata, shareable } from './memory.js'
import { cutWords } from './tokens.js'
import { replyRecall, sourceText, validSource } from './reply.js'
import { containsExpressionCue } from '../core/expression.js'
import { isAppointment, linkedCorrection, superseded } from './corrections.js'

/**
 * 判断一条话值不值得记，以及多值得记。
 *
 * 为什么不用关键词表：以前是「命中这几个词就记」，结果是
 * 「我喜欢吃鱼」记、「我妈下周三做手术」不记（没有词表里的词），
 * 反过来「我记得你说的」这种纯应答也会被记。关键词不是重要度。
 *
 * 这里按几条**可解释的信号**打分（每条都写进 reasons，能说清为什么），
 * 分数决定去处：够高 → 写；不高不低 → 挂起等人看；太低 → 不记。
 *
 * 信号（乘性叠加，最后夹到 0~1）：
 *   base      0.20  起点
 *   self      讲自己的事（我/我的/我这儿）       +0.18
 *   body      身体 / 忌口 / 过敏 / 药（忘了会出事） +0.20
 *   prefer    偏好 / 讨厌 / 别给我                +0.16
 *   commit    约定 / 答应 / 别忘了 / 截止          +0.22
 *   when      有具体时间（周几、几点、几号）        +0.12
 *   relation  家人 / 朋友 / 同事这种关系           +0.09
 *   long      说得长（≥15 字，信息量够）           +0.10
 *   question  纯问句（多半是问我，不是讲他）        ×0.45
 *   filler    寒暄 / 语气词 / 纯应答               ×0.25
 */
export const IMPORTANCE = { write: 0.42, defer: 0.30 }

const SIGNALS = [
  { key: 'self', re: /(?:^|[，。！？\s])(?:我|咱|俺)(?:的|家|们)?/, add: 0.18, why: '讲的是他自己' },
  { key: 'body', re: /(?:胃|头疼|头昏|失眠|睡不着|过敏|忌口|吃药|手术|医院|复查|怀孕|病|疼|血压|血糖|打针)/, add: 0.20, why: '身体 / 健康（忘了会出事）' },
  { key: 'prefer', re: /(?:喜欢|爱吃|爱喝|讨厌|不喜欢|受不了|别给我|不要|最怕|离不开)/, add: 0.16, why: '偏好 / 忌讳' },
  { key: 'commit', re: /(?:答应|约定|说好|别忘了|记得|截止|deadline|交给我|我来|下周|明天要)/, add: 0.22, why: '约定过的事' },
  { key: 'when', re: /(?:周[一二三四五六日天]|\d+\s*月\s*\d+|\d+\s*[点号]|今早|今晚|明早|明晚|下周|下个月|月底|生日|纪念日)/, add: 0.12, why: '带具体时间' },
  { key: 'relation', re: /(?:我妈|我爸|我妈|老婆|老公|孩子|女儿|儿子|同事|朋友|老板|上司|室友)/, add: 0.09, why: '牵涉到身边的人' },
  { key: 'work', re: /(?:改了个文件|写了个文件|跑了个命令|动了插件|加了定时任务|删了)/, add: 0.25, why: '干活留下的痕迹（改了哪个文件、装了哪个插件）' },
]

const FILLER = /^(?:嗯+|哦+|啊+|哈+|嘿+|好|好的|好吧|行|可以|收到|在吗|在不在|谢谢|谢了|没事|有趣|哈哈+|笑死|😄|👍|[?？!！。,.\s]){1,6}$/
const QUESTION_ONLY = /[?？]\s*$/
const RECALL_COARSE_STOP = new Set([
  '之前', '回想', '我们', '你们', '告诉', '回答', '地点', '什么', '如何', '时候', '事情', '内容',
  '需要', '请问', '是否', '有没有', '还是', '然后', '关于', '那个', '这个', '以及', '应该', '可以',
])

const clip = (s, n) => (s.length > n ? s.slice(0, n) : s)

export function createLearn({ memory, audit, config = null, writeGate = 'warn', now = Date.now, embedder: initial = null,
  getEmbedder = () => initial, signal, replySignal } = {}) {
  const gateMode = () => config ? effectiveWriteGate(config, writeGate) : writeGate
  // ---- 判断：这条话值不值得记 ----
  /**
   * @param {string} text
   * @returns {{ importance: number, reasons: string[] }}
   */
  function judge(text) {
    const s = String(text || '').trim()
    const reasons = []
    if (s.length < 2) return { importance: 0, reasons: ['太短'] }

    let score = 0.20
    for (const sig of SIGNALS) {
      if (sig.re.test(s)) {
        score += sig.add
        reasons.push(sig.why)
      }
    }
    if (s.length >= 15) {
      score += 0.10
      reasons.push('说得够长（信息量够）')
    }
    // 重复自己刚刚说过的话 / 一句里的纯问句：不是讲事，压下来
    if (QUESTION_ONLY.test(s)) {
      score *= 0.45
      reasons.push('是问句（多半在问我，不是在讲事）')
    }
    if (FILLER.test(s)) {
      score *= 0.25
      reasons.push('寒暄 / 语气词')
    }
    // 往返夹 0~1
    score = Math.max(0, Math.min(1, score))
    return { importance: Math.round(score * 100) / 100, reasons }
  }

  /** 已经有一模一样的记忆了吗（同一件事不记两遍）。 */
  function duplicate(s, origin, recordType, session) {
    try {
      const rows = memory.list({
        limit: null,
        sessions: [session],
        containsAny: s.length >= 2 ? [s] : [],
        filter: (r) => (r.session ?? null) === session,
      }) || []
      return rows.find((r) => String(r.content || '').trim() === s
        && ((r.tags || []).includes('origin:self') ? 'self' : 'user') === origin
        && (memoryMetadata(r).recordType === 'unknown' ? 'speech' : memoryMetadata(r).recordType) === recordType) || null
    } catch {
      return null
    }
  }

  // ---- retain：抽碎片 ----
  /**
   * @param {string} text
   * @param {{ windowId?: string|null, origin?: 'user'|'self' }} [opts]
   * @returns {object|null} 记下了返回节点；不值得记 / 重复了返回 null
   */
  function retain(text, { windowId = null, origin = 'user', at = now(), recordType = 'speech', sourceId = null, workLocal = false, evidence = [] } = {}) {
    const s = String(text || '').trim()
    if (s.length < 2) return null

    if (recordType === 'work') origin = 'self'
    const v = judge(s)
    // 适配器已经按成功结果筛过的工作事实不依赖某一种自然语言模板。
    if (recordType === 'work') {
      v.importance = Math.max(v.importance, IMPORTANCE.write)
      v.reasons.push('已完成的工作')
    }
    if (origin === 'self' && recordType === 'speech' && isAppointment(s)) {
      v.importance = Math.max(v.importance, IMPORTANCE.write)
      v.reasons.push('有具体时间的约定')
    }
    if (v.importance < IMPORTANCE.defer) return null
    origin = origin === 'self' ? 'self' : 'user'
    if (duplicate(s, origin, recordType, windowId ?? null)) return null

    // 碎片进 contextual 层（jot）。它属于第 0 层（不治理），
    // 真正升层是 reflect 干的活——那里过治理闸。
    // 门槛：重要度够才记。jot 是海马体（第 0 层，不治理），
    // 真正受审的是 nightly reflect 升知识层那一步（gateWrite）。
    // 不够重要的当场不记，宁可少记，也不让碎片在没人看得见的地方堆起来。
    if (v.importance < IMPORTANCE.write) return null

    const createdAt = at
    const node = memory.add({
      layer: 'contextual',
      content: s,
      session: windowId,
      createdAt,
      importance: v.importance,
      tags: ['jot', `origin:${origin}`, `record:${recordType}`,
        ...(sourceId ? ['source-id:' + sourceId] : []), ...(workLocal ? ['scope:work'] : []),
        ...evidence.map(id => 'derived-from:' + id),
        ...v.reasons.map((r) => `why:${r}`)],
    })
    audit.record('retain', { nodeId: node.id, payload: { importance: v.importance, reasons: v.reasons } })
    return { ...node, createdAt, importance: v.importance, reasons: v.reasons }
  }

  // ---- recall：召回（字面 200 候选 + 语义全库，两者融合） ----
  //
  // 关键区分（用户纠正过）：**建向量覆盖全库，召回才限制条数**。
  //   - 字面/关键词：候选池限 200（这是「召回」的粗筛，快、兜底）。
  //   - 语义：near() 从【全库向量】召回，不受 200 限制；不在字面候选里的，用 memory.get 取回来。
  //   - 建向量不在这里做——retain 后增量建、睡眠整理时全量建（见 brain.buildIndex）。
  // 未指定 sessions 时为内部全库检索。面向对话的调用必须走带会话校验的 cognition.recall。
  async function recall(query, { limit = 5, sessions, excludeId = null, workSession, reply } = {}) {
    const q = String(query || '').trim()
    if (!q) return []
    const scoped = sessions !== undefined
    const allowed = new Set(Array.isArray(sessions) ? sessions.filter((s) => typeof s === 'string') : [])
    if (scoped && allowed.size === 0) return []
    const embedder = getEmbedder()
    if (reply || (scoped && workSession !== undefined)) return replyRecall({ memory, embedder, now }, q, {
      ...reply, sessions: [...allowed], excludeId, workSession, limit, signal:replySignal?.(workSession,excludeId),
    })
    const accessible = (m) => {
      if (!m || m.silenced || m.layer === 'archive' || m.layer === 'rejected' || m.verificationState === 'rejected'
        || superseded(m) || (memory.validParents && !memory.validParents(m))
        || m.id === excludeId || (scoped && (typeof m.session !== 'string' || !allowed.has(m.session)))) return false
      if (workSession === undefined || m.session === workSession) return true
      return shareable(m)
    }
    const literal = memory.list({ limit: 200, sessions: scoped ? [...allowed] : undefined, filter: accessible }) || []
    const maxResults = Math.max(0, Math.floor(Number(limit) || 0))
    const terms = q.match(/[一-鿿]{2,}|[A-Za-z0-9_-]{3,}/g) || []
    // Drop common prompt words and cap bound terms; short generic words otherwise make a
    // fallback match nearly every row in a large session. Chinese pairs and longer Latin terms remain.
    const grams = [...cutWords(q)]
      .filter((term) => term.length >= 2 && !RECALL_COARSE_STOP.has(term))
      .slice(0, 32)
    const scored = new Map()  // id -> { memory, score }
    const scoreMemory = (m) => {
      const prefix = '[' + m.session + '] '
      const content = m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content
      let score = content.includes(q) ? 3 : 0
      for (const term of terms) if (content.includes(term)) score++
      // 长问句常把关键词嵌在句中。至少两个词片命中才作为弱线索，完整原句仍优先。
      if (score === 0 && grams.length >= 2) {
        const hits = grams.filter((g) => content.includes(g)).length
        if (hits >= 2) score = hits / grams.length
      }
      const ageDays = (now() - (m.createdAt || 0)) / 86400e3
      const recency = Math.max(0, 1 - ageDays / 90)
      return score * (0.5 + 0.5 * recency)
    }
    const isExactMatch = (m) => {
      const prefix = '[' + m.session + '] '
      const content = m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content
      return content.includes(q) || (terms.length > 0 && terms.every((term) => content.includes(term)))
    }
    let strongHits = 0
    for (const m of literal) {
      const score = scoreMemory(m)
      scored.set(m.id, { memory: m, score })
      if (score > 0 && isExactMatch(m)) strongHits++
    }

    // Recover older context when the recent 200-row window is saturated and lacks enough exact
    // matches, including unscoped calls and queries where recent rows only have weak hits.
    const lookupTerms = [...new Set([...(q.length >= 2 ? [q] : []), ...terms, ...grams])]
      .filter((term) => term.length >= 2)
      .slice(0, 32)
    if (maxResults > 0 && literal.length === 200 && strongHits < maxResults && lookupTerms.length) {
      const older = memory.list({
        limit: 1000,
        sessions: scoped ? [...allowed] : undefined,
        filter: accessible,
        containsAny: lookupTerms,
      }) || []
      for (const m of older) {
        if (!scored.has(m.id)) scored.set(m.id, { memory: m, score: scoreMemory(m) })
      }
    }

    // 语义：从全库向量召回，融合（不影响字面分兜底）
    if (embedder) {
      try {
        const semantic = await embedder.near(q)      // Map(id → 0~1)，全库
        if (semantic && semantic.size > 0) {
          for (const [id, semScore] of semantic) {
            if (scored.has(id)) {
              scored.get(id).score += semScore * 2   // 语义分权重
            } else {
              // 语义召回了字面候选之外的历史记忆，取出来补上
              const m = memory.get(id)
              if (accessible(m) && !m.silenced) scored.set(id, { memory: m, score: semScore * 2 })
            }
          }
        }
      } catch {
        // 语义失败静默降级到字面（fail-open）
      }
    }

    return [...scored.values()]
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults)
      .map((x) => {
        const meta = memoryMetadata(x.memory)
        const session = x.memory.session
        let content = String(x.memory.content || '')
        if (typeof session === 'string') {
          const escaped = session.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
          content = content.replace(new RegExp(`^\\[${escaped}\\]\\s*`), '')
        }
        return { id: x.memory.id, content, score: x.score, ...meta, at: x.memory.createdAt }
      })
  }

  /** 给一批（或全库）记忆建向量。供 retain 增量 / 睡眠全量调用；单条失败不连累整批。 */
  async function buildIndex(items, jobSignal=signal) {
    if (signal?.aborted || jobSignal?.aborted) return 0
    const embedder = getEmbedder()
    if (!embedder) return 0
    try {
      return await embedder.index(items, { signal:jobSignal })
    } catch {
      return 0
    }
  }

  // ---- reflect：碎片 → 心智模型（过治理闸） ----
  // 规则版：从多条 jot 碎片里找「反复出现的对象 + 稳定的述谓」，
  // 归纳成一条「对某人的认识/一条约定」。LLM 接上后换成真归纳。
  function selectJot(pending) {
    return m => !pending?.has(m.id) && !superseded(m) && !linkedCorrection(m) && (m.tags || []).includes('jot') && !(m.tags || []).includes('origin:self')
        && !memory.held?.(m.id) && !localWork(m) && validSource(m, memory) && !containsExpressionCue(sourceText(m))
  }

  function reflect({ pending, plant } = {}) {
    const work = reflectJots(memory.list({layer:'contextual',limit:null,filter:selectJot(pending)}),plant)
    let step = work.next()
    while (!step.done) step = work.next()
    return step.value
  }

  async function reflectInTurns({ pending, pause, plant }) {
    const jots = await memory.contextualInTurns(selectJot(pending),pause)
    if (!jots) return { interrupted:true }
    const work = reflectJots(jots, plant)
    let step = work.next()
    while (!step.done) {
      if (!await pause()) return { interrupted:true }
      step = work.next()
    }
    return step.value
  }

  function* reflectJots(jots, plant) {
    if (jots.length < 2) return { reflected: 0 }

    // 各窗口分开归纳：不同窗口的原话不合成同一个心智模型。
    const groups = new Map()
    for (const jot of jots) {
      const session = jot.session ?? null
      if (!groups.has(session)) groups.set(session, [])
      groups.get(session).push(jot)
    }
    const nodes = []
    const allPatterns = []
    let reflected = 0
    for (const group of groups.values()) {
      if (group.length < 2) continue
      const patterns = extractPatterns(group.map((m) => m.content))
      if (patterns.length === 0) continue

      const model = patterns.map((p) => `· ${p.subject}${p.predicate}`).join('\n')
      // 心智模型是写入，必须过治理闸（self 层，需要 reflect+verify+human）
      const write = () => {
        const r = gateWrite(memory, audit, 'self',
          `# 心智模型\n${model}`,
          { reviewers: ['reflect', 'verify'], mode: gateMode(), session: group[0].session ?? null, createdAt: now() }
        )
        if (!r.id) return r // 进入人工裁决的模型不消化原始碎片
        const tags = new Set(memory.get(r.id)?.tags || [])
        tags.add('origin:self')
        tags.add('record:reflection')
        for (const j of group) {
          tags.add('derived-from:' + j.id)
          for (const tag of j.tags) if (tag.startsWith('source-id:')) tags.add('derived-from:' + tag.slice(10))
        }
        memory.update(r.id, { tags: [...tags] })
        for (const j of group) {
          memory.update(j.id, { tags: [...j.tags, 'reflected'] })
          memory.silence(j.id, 'reflected')
        }
        return r
      }
      const r = memory.transaction ? memory.transaction(write) : write()
      if (!r.id) continue
      reflected += group.length
      plant?.(r.id)
      nodes.push(r.id)
      allPatterns.push(...patterns)
      yield   // 仅在本窗已提交并完成关联后才能处理其他事件
    }
    return reflected ? { reflected, node: nodes[0], nodes, patterns: allPatterns } : { reflected: 0 }
  }

  return { retain, recall, reflect, reflectInTurns, buildIndex, judge, IMPORTANCE }
}

// 粗模式抽取：中文主体 + 述谓（不依赖分词库）
function extractPatterns(contents) {
  const freq = new Map()
  // 述谓可以是：喜欢/讨厌/想要这类动词，也可以是「不好/过敏/怕」这类形容词/否定
  const seg = /(?:我|你|她|他|爸|妈|女儿|自己)(.{0,8}?)(?:喜欢|讨厌|不想|想要|总是|从不|一直|觉得|怕|不好|不|过敏|忌口|爱|想|要)/g
  for (const text of contents) {
    const m = String(text).match(seg)
    if (!m) continue
    for (const s of m) {
      const key = s.slice(0, 12)
      freq.set(key, (freq.get(key) || 0) + 1)
    }
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([seg]) => ({ subject: seg.slice(0, 1), predicate: seg.slice(1) }))
}
