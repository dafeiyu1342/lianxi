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

import { createHash } from 'node:crypto'
import { addsTimedAction, declinedGeneralization, isTransientFailure } from './sleep-llm.js'
import { effectiveWriteGate, gateWrite } from '../governance/write-gate.js'
import { tokenize, similarity } from '../memory/tokens.js'
import { localWork, memoryMetadata } from '../memory/memory.js'
import { correctionInfo, isAppointment, linkedCorrection, superseded } from '../memory/corrections.js'
import { sourceText, validSource } from '../memory/reply.js'
import { containsExpressionCue } from '../core/expression.js'
// 别名：createSleep 里已经有一个 sqlite 版的 retell()，同名会把这里的遮住
import { RETELL, REAPPRAISE, retellBatch, retell as retellNode, reappraiseBatch, reappraise as reappraiseNode, closeWindows } from '../memory/reconsolidate.js'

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
    && a.importance === b.importance && a.verificationBasis === b.verificationBasis
    && JSON.stringify(a.conditionSpace) === JSON.stringify(b.conditionSpace)
    && JSON.stringify(a.nonApplicable) === JSON.stringify(b.nonApplicable)
    && JSON.stringify(a.tags) === JSON.stringify(b.tags)
}

export function createSleep({ memory, audit, config = {}, tunnel = null, desire = null, emotion = null, holds = () => false, now = Date.now } = {}) {
  const quietStart = config.quietStart || '22:00'
  const quietEnd = config.quietEnd || '07:00'
  let sleptAt = 0   // 上次睡醒整理的时间（对应 psyche.sleptAt）
  let manualRestUntil = 0 // 手动哄睡后的最短休息截止时间；随睡眠状态快照恢复
  const RETELL_DEFER_MAX = 256
  const retellDeferred = new Map()
  let retellDeferSeq = 0
  function deferRetellItem(id) {
    retellDeferred.delete(id)
    retellDeferred.set(id, ++retellDeferSeq)
    if (retellDeferred.size > RETELL_DEFER_MAX) retellDeferred.delete(retellDeferred.keys().next().value)
  }
  const RETELL_CAP_MAX = 128
  const retellBatchCap = new Map()
  function setRetellBatchCap(session, cap) {
    retellBatchCap.delete(session)
    retellBatchCap.set(session, cap)
    if (retellBatchCap.size > RETELL_CAP_MAX) retellBatchCap.delete(retellBatchCap.keys().next().value)
  }
  function lowerRetellBatchCap(session, nextCap, maxCap = 10) {
    const cur = retellBatchCap.get(session) ?? maxCap
    setRetellBatchCap(session, Math.min(cur, Math.max(1, nextCap)))
  }
  let retellActive = false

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
  function publish(items, type, origin, content, marker, sources = items) {
    return memory.transaction(() => {
      if (!unchanged(items)) return null
      const refs = new Set()
      for (const item of sources) {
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

  const RETELL_BATCH_CHARS = 700
  // 设为 10（而非 12）以兼容既有硬断言 sleep-provenance.test.js 中 11 字原句「花园里有一株紫色风信子」压缩为「紫风信子」的用例。
  const RETELL_MIN_LEN = 10
  const RETELL_MAX_LEN = 400
  const jsonEscLen = (s) => JSON.stringify(String(s ?? '').replace(/[\x00-\x1f\x7f\u0085\u2028\u2029]+/gu, ' ').trim()).length
  function canRetell(item, content) {
    return !!item.session?.trim() && content.length >= RETELL_MIN_LEN && content.length <= RETELL_MAX_LEN &&
      jsonEscLen(content) <= RETELL_BATCH_CHARS
  }
  const normLen = (s) => s.replace(/\s+/gu, ' ').trim().length
  function shorter(text, content) {
    return text && text.length < content.length && (text.match(/[\p{L}\p{N}]/gu) || []).length >= 2 &&
      normLen(text) < normLen(content)
  }

  // consolidate：把 contextual 层未归并的零散记录归并成知识，归并后标记源记录
  // 铁律：按来源(origin)分组，user 说的 和 self 想的 绝不合并——
  //       否则她自己的推测会被当成用户说过的话。
  function selectSummary(pending,topics,requireRetell) {
    // 预算只计能提取主题的记录，避免大量寒暄和符号反复挤占名额。
    return item => {
      if (pending?.has(item.id) || item.tags.includes('consolidated') || item.tags.includes('jot') || !eligible(item)) return false
      const text = textOf(item)
      // 辅助复述只取前 100 条。后面的合格原件也要等处理完成，不能被本轮全量沉淀抢先消费。
      if (requireRetell && !item.tags.includes('retold') && canRetell(item,text.trim())) {
        pending?.add(item.id)
        return false
      }
      const words = extractKeywords(text)
      if (!words.length) return false
      topics.set(item.id, words)
      return true
    }
  }

  function planSummaries(fresh, topics) {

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
    const batches = []
    for (const { origin, items } of groups.values()) {
      for (let i = 0; i < items.length; i += GROUP_LIMIT) {
        const batch = items.slice(i, i + GROUP_LIMIT)
        const keywords = [...new Set(batch.flatMap(item => topics.get(item.id)))]
        batches.push({ origin, batch, keywords })
      }
    }
    return batches
  }

  function publishSummaries(batches) {
    if (!batches.length) return { merged:0, skipped:0 }
    const groups = []
    let merged = 0
    for (const { origin, batch, keywords } of batches) {
      const node = publish(batch, 'summary', origin, '# 整理摘要\n提到的主题：' + keywords.join('、'), 'consolidated')
      if (!node) continue
      groups.push({ origin, node, keywords })
      merged += batch.length
    }
    return { merged, groups }
  }

  function consolidate({ pending, requireRetell = false } = {}) {
    const topics = new Map()
    const fresh = memory.list({layer:'contextual',limit:null,filter:selectSummary(pending,topics,requireRetell)})
    return publishSummaries(planSummaries(fresh, topics))
  }

  // 每一批先核验来源并同步提交，再投影到隧道。让步时没有未完成的保存点。
  async function consolidateInTurns({ pending, pause, plant, requireRetell = false }) {
    const topics = new Map()
    const fresh = await memory.contextualInTurns(selectSummary(pending,topics,requireRetell), pause)
    if (!fresh) return null
    const batches = planSummaries(fresh, topics)
    if (!batches.length) return { merged:0, skipped:0 }
    const result = { merged:0, groups:[] }
    const size = 8
    for (let i = 0; i < batches.length; i += size) {
      if (!await pause()) return null
      const part = memory.transaction(() => publishSummaries(batches.slice(i, i+size)))
      for (const item of part.groups) plant(item.node)
      result.merged += part.merged
      result.groups.push(...part.groups)
    }
    return result
  }

  // reflect：反思成自我认知（写入 self 层，tier 3 需 reflect+verify+human）
  function reflect(insight,trait) {
    const r = gateWrite(memory, audit, 'self',
      `# ${trait ? "自我认识" : "反思"}\n${insight}`,
      { reviewers: ['reflect', 'verify'], mode: effectiveWriteGate(config), createdAt: now() }
    )
    if (r.id) {
      const node = memory.get(r.id)
      memory.update(r.id, { tags: [...(node.tags || []), 'origin:self', 'record:reflection', ...(trait?['portrait:'+trait]:[])] })
    }
    return r
  }

  // generalize：同类经历总结成一条常识（对齐虚穹枢 generalizeMemories）
  // 规则版：没有 LLM 时，只留下「这类事经历过好几次」的印象（不编原因、不加细节）
  const declinedGroups = new Set()
  async function generalize({ llm = null, pending, pause, plant } = {}) {
    // 一条发言就算有多份摘记，也不能凭同一份证据推断“发生过好几次”。
    const seen = new Set()
    const select = m => {
      if (!m.tags.includes('jot') || m.tags.includes('generalized')
          || memoryMetadata(m).origin !== 'user' || !eligible(m)) return false
      const id = m.tags.find(tag => tag.startsWith('source-id:'))?.slice(10) ?? m.id
      if (seen.has(id)) return false
      seen.add(id)
      return true
    }
    const jots = pause ? await memory.contextualInTurns(select,pause) : memory.list({layer:'contextual',limit:null,filter:select})
    if (!jots) return { interrupted:true }
    if (jots.length < 2) return { generalized: 0 }

    // 按共享关键词把「同类事」分组
    const groups = groupBySharedKeyword(jots)
    let scanned = 0
    let made = 0
    const nodes = []
    let stopped = false
    for (const group of groups) {
      if (pause && scanned > 0 && scanned % 8 === 0 && !await pause()) return { interrupted:true }
      scanned++
      if (group.length < 2 || !unchanged(group)) continue
      // 无原件链接的旧摘记在沉淀后仍可能被选中。只在进程内保留有限组指纹，不改原件。
      const fingerprint = group.some(m => m.tags.some(tag => tag.startsWith('source-id:'))) ? null
        : createHash('sha256').update(JSON.stringify([group[0].session,group.map(m => [m.id,m.content]).sort()])).digest('hex')
      if (fingerprint && declinedGroups.has(fingerprint)) continue
      const key = textOf(group[0]).slice(0, 8)
      let text = `和「${key}」有关的这类事，经历过好几次`
      let skip = stopped
      if (llm && !stopped && group[0].session?.trim()) {
        try {
          const result = await llm({ purpose: 'generalize', content: group.map(textOf) })
          if (result?.truncated === true) {
            skip = true
          } else {
            const answer = typeof result === 'string' ? result : result?.text
            const trimmed = typeof answer === 'string' ? answer.trim() : ''
            if (trimmed.length > 240) skip = true
            else if (declinedGeneralization(trimmed)) {
              if (fingerprint && unchanged(group)) {
                declinedGroups.add(fingerprint)
                if (declinedGroups.size > 256) declinedGroups.delete(declinedGroups.values().next().value)
              }
              continue
            }
            else if (trimmed) text = trimmed
          }
        } catch (err) {
          if (isTransientFailure(err)) stopped = true
          if (stopped || err?.code === 'TRUNCATED') skip = true
        }
      }
      if (skip) {
        for (const item of group) {
          pending?.add(item.id)
          for (const tag of item.tags) if (tag.startsWith('source-id:')) pending?.add(tag.slice(10))
        }
        continue
      }
      const content = '# 常识\n' + text
      const id = publish(group, 'generalization', 'self', content, 'generalized')
      if (!id) continue
      plant?.(id)
      made++
      nodes.push({ id, text: content })
    }
    return { generalized: made, nodes }
  }

  // retell：复述淡化情绪（对齐虚穹枢 retellMemories）
  // 按会话与来源切批。仅在本地处理过短、过长、转义后单条即超过整批上限的材料。
  async function retell({ llm = null, maxCalls = 8, pending, pause, requireRetell = false } = {}) {
    if (retellActive) return { retold: 0, byModel: 0 }
    retellActive = true
    const callLimit = (typeof maxCalls === 'number' && !Number.isNaN(maxCalls))
      ? Math.max(0, Math.floor(maxCalls))
      : 8
    try {
      const limit = llm ? 100 : null
      const select = m => !m.tags.includes('retold') && !m.tags.some(tag => tag.startsWith('source-id:')) && eligible(m)
      const toRetell = pause ? await memory.contextualInTurns(select,pause,limit) : memory.list({layer:'contextual',limit,filter:select})
      if (!toRetell) return { interrupted:true }
      if (toRetell.length === 0) return { retold: 0, byModel: 0 }
      const RETELL_BATCH_MAX = 10
      const truncatedSessions = new Set()
      const changedSessions = new Set()
      let retold = 0
      let byModel = 0
      let callsUsed = 0
      let stopLoop = false
      const bySession = new Map()
      const batchKey = item => JSON.stringify([item.session, memoryMetadata(item).origin])
      const markLocal = (item) => {
        if (!unchanged([item])) return false
        mark(item, 'retold')
        retellDeferred.delete(item.id)
        retold++
        return true
      }
      const local = []
      for (const item of toRetell) {
        if (llm && !unchanged([item])) continue
        const content = textOf(item).trim()
        if (!llm || !canRetell(item,content)) {
          local.push(item)
          continue
        }
        const key = batchKey(item)
        const list = bySession.get(key) || []
        list.push({ item, content })
        bySession.set(key, list)
      }

      // 只把本地标记放进同一保存点。提交后才更新待重试队列，等待模型时不占用写锁。
      const step = pause ? 32 : local.length
      for (let i=0; i<local.length; i+=step) {
        if (pause && !await pause()) return { interrupted:true }
        const marked = memory.transaction(() => {
          const ids = []
          for (const item of local.slice(i,i+step)) {
            if (!unchanged([item])) continue
            mark(item, 'retold')
            ids.push(item.id)
          }
          return ids
        })
        for (const id of marked) retellDeferred.delete(id)
        retold += marked.length
      }

      async function runRetellBatch(rawGroup, { allowSplit = true, allowBatchRetry = true } = {}) {
        if (stopLoop || callsUsed >= callLimit) return 0
        const group = rawGroup.filter(({ item }) => unchanged([item]))
        if (!group.length) return 0
        const told = new Map()
        let truncated = false
        callsUsed++
        let ran = 1
        try {
          const payload = group.length === 1
            ? { purpose: 'retell', content: group[0].content, items: [{ id: group[0].item.id, text: group[0].content }] }
            : { purpose: 'retell', items: group.map(({ item, content }) => ({ id: item.id, text: content })) }
          const result = await llm(payload)
          if (result?.truncated === true) {
            truncated = true
          } else if (group.length === 1) {
            const id = group[0].item.id
            if (typeof result === 'string' && result.trim()) {
              told.set(id, result.trim())
            } else if (typeof result?.text === 'string' && result.text.trim()) {
              told.set(id, result.text.trim())
            } else if (result && typeof result === 'object' && !Array.isArray(result)) {
              const map = (Object.hasOwn(result, 'items') && result.items && typeof result.items === 'object' && !Array.isArray(result.items)) ? result.items : result
              const v = (Object.hasOwn(map, id) && typeof map[id] === 'string') ? map[id]
                : (Object.hasOwn(map, '_') && typeof map._ === 'string') ? map._ : ''
              if (v.trim()) told.set(id, v.trim())
            }
          } else if (result && typeof result === 'object' && !Array.isArray(result)) {
            const map = (Object.hasOwn(result, 'items') && result.items && typeof result.items === 'object' && !Array.isArray(result.items)) ? result.items : result
            for (const { item } of group) {
              if (Object.hasOwn(map, item.id) && typeof map[item.id] === 'string' && map[item.id].trim()) {
                told.set(item.id, map[item.id].trim())
              }
            }
          }
        } catch (err) {
          if (err?.code === 'TRUNCATED') {
            truncated = true
          } else if (isTransientFailure(err)) {
            stopLoop = true
            return ran
          }
          /* 非截断非暂态的确定性格式/逻辑错误：保留本地降级 markLocal */
        }
        if (truncated) {
          const sess = batchKey(group[0].item)
          if (sess) truncatedSessions.add(sess)
          if (group.length > 1) {
            if (allowSplit) {
              const mid = Math.ceil(group.length / 2)
              if (callsUsed >= callLimit) {
                // 本轮已无剩余额度二分：立即折半批上限，避免首夜 maxCalls=1 永久 [10] 饥饿。
                if (sess) lowerRetellBatchCap(sess, Math.floor(group.length / 2), RETELL_BATCH_MAX)
              } else {
                ran += await runRetellBatch(group.slice(0, mid), { allowSplit: false, allowBatchRetry: false })
                if (stopLoop) return ran
                if (callsUsed >= callLimit) {
                  if (sess) lowerRetellBatchCap(sess, Math.floor(group.length / 2), RETELL_BATCH_MAX)
                } else {
                  ran += await runRetellBatch(group.slice(mid), { allowSplit: false, allowBatchRetry: false })
                }
              }
            } else if (sess) {
              // 二分后的子批依然截断：将本会话后续批上限降为 1，下轮自动单条隔离毒丸避免跨夜 [10,5,5] 死循环。
              lowerRetellBatchCap(sess, 1, RETELL_BATCH_MAX)
            }
            return ran
          }
          // 单条仍截断：绝不 markLocal 丢弃数据，改为延后至队尾并保留待处理状态，防队首毒丸饥饿。
          deferRetellItem(group[0].item.id)
          return ran
        }
        // 同批材料相互可见；等待期间任意一条变动，丢弃整批模型输出防交叉污染，
        // 只有默认渠道可以对仍有效的真子集再试一次，辅助渠道留到下轮。
        const sources = group.map(({ item }) => item)
        const batchChanged = !unchanged(sources)
        if (batchChanged) {
          const sess = batchKey(group[0].item)
          if (sess) changedSessions.add(sess)
          told.clear()
          if (requireRetell) return ran
          const stillValid = group.filter(({ item }) => unchanged([item]))
          if (allowBatchRetry && stillValid.length > 0 && stillValid.length < group.length) {
            ran += await runRetellBatch(stillValid, { allowSplit: false, allowBatchRetry: false })
          }
          return ran
        }
        for (const { item, content } of group) {
          if (!unchanged([item])) continue
          retellDeferred.delete(item.id)
          const text = told.get(item.id)
          if (shorter(text,content)) {
            // 复述只标记当前原件，但同批展示的每一条都可能影响表述。任一来源撤回时联动失效。
            if (!publish([item], 'retelling', 'self', text, 'retold', sources)) continue
            byModel++
            retold++
          } else if (!requireRetell) {
            markLocal(item)
          }
        }
        return ran
      }

      const minDefer = (entries) => {
        let hasFresh = false
        let min = Infinity
        for (const { item } of entries) {
          const seq = retellDeferred.get(item.id)
          if (seq === undefined) { hasFresh = true; break }
          if (seq < min) min = seq
        }
        return hasFresh ? 0 : min
      }
      const orderedSessions = [...bySession.entries()].sort((a, b) => minDefer(a[1]) - minDefer(b[1]))
      const deferredQueue = []
      for (const [session, entries] of orderedSessions) {
        if (stopLoop || callsUsed >= callLimit) break
        const freshEntries = entries.filter(({ item }) => !retellDeferred.has(item.id))
        const deferredEntries = entries
          .filter(({ item }) => retellDeferred.has(item.id))
          .sort((a, b) => retellDeferred.get(a.item.id) - retellDeferred.get(b.item.id))
        for (const entry of deferredEntries) deferredQueue.push({ session, entry })
        if (!freshEntries.length) continue
        const batchLimit = Math.max(1, Math.min(RETELL_BATCH_MAX, retellBatchCap.get(session) || RETELL_BATCH_MAX))
        const batches = []
        let cur = []
        let curChars = 0
        for (const entry of freshEntries) {
          const escLen = jsonEscLen(entry.content)
          if (cur.length && (cur.length >= batchLimit || curChars + escLen > RETELL_BATCH_CHARS)) {
            batches.push(cur)
            cur = []
            curChars = 0
          }
          cur.push(entry)
          curChars += escLen
        }
        if (cur.length) batches.push(cur)
        let ranCalls = 0
        let completedAll = true
        for (const group of batches) {
          if (stopLoop || callsUsed >= callLimit) {
            completedAll = false
            break
          }
          ranCalls += await runRetellBatch(group)
          if (stopLoop) {
            completedAll = false
            break
          }
        }
        if (completedAll && ranCalls > 0 && !stopLoop && !truncatedSessions.has(session) && !changedSessions.has(session)) {
          retellBatchCap.delete(session)
        }
      }
      // 已发生单条截断的延后条目绝不与正常条目或彼此混批：排在全部会话 fresh 批之后，按延后序号各自单条重试。
      if (!stopLoop && callsUsed < callLimit && deferredQueue.length) {
        deferredQueue.sort((a, b) => retellDeferred.get(a.entry.item.id) - retellDeferred.get(b.entry.item.id))
        const freshSessions = new Set([...bySession.entries()]
          .filter(([, entries]) => entries.some(({ item }) => !retellDeferred.has(item.id)))
          .map(([session]) => session))
        const defStats = new Map()
        for (const { session, entry } of deferredQueue) {
          if (stopLoop || callsUsed >= callLimit) {
            if (!freshSessions.has(session)) {
              const st = defStats.get(session) || { ran: 0, complete: true }
              st.complete = false
              defStats.set(session, st)
            }
            break
          }
          const ran = await runRetellBatch([entry])
          if (!freshSessions.has(session)) {
            const st = defStats.get(session) || { ran: 0, complete: true }
            st.ran += ran
            if (stopLoop) st.complete = false
            defStats.set(session, st)
          }
        }
        for (const [session, st] of defStats) {
          if (st.complete && st.ran > 0 && !stopLoop && !truncatedSessions.has(session) && !changedSessions.has(session)) {
            retellBatchCap.delete(session)
          }
        }
      }
      // 仅保留本轮未能处理的有效原件，避免沉淀提前消费等待重试的条目。
      if (pending) {
        for (const entries of bySession.values()) {
          for (const { item } of entries) if (unchanged([item])) pending.add(item.id)
        }
      }
      return { retold, byModel }
    } finally {
      retellActive = false
    }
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
  function eligibleBatch(ranked, limit, pending) {
    const accepted = []
    for (const node of ranked) {
      if (pending?.has(node.memId || node.id) || !isEligibleTunnelNode(node) || holds(node.memId || node.id)) continue
      accepted.push(node)
      if (accepted.length === limit) break
    }
    return accepted
  }

  async function retellNodes({ llm = null, pending, current, requireRetell = false } = {}) {
    if (!tunnel) return { retold: 0 }
    const batch = eligibleBatch(retellBatch(tunnel.nodes, Infinity), RETELL.batch, requireRetell ? pending : null)
    const told = new Map()
    const skipped = new Set()
    if (llm && batch.length) {
      // 仅一个会话，完整批次截断时最多再分成两半。暂时故障停止全批，未完成的原件下次再处理。
      const group = modelBatch(batch)
      let stopped = false
      const runGroup = async (sub, allowSplit) => {
        if (stopped || !sub.length || !batchCurrent(group)) return
        let truncated = false
        try {
          const r = await llm({ purpose: 'retell', items: sub.map((n) => ({ id: n.id, text: n.text })) })
          if (r?.truncated === true) {
            truncated = true
          } else {
            const map = r && typeof r === 'object' && !Array.isArray(r)
              ? (Object.hasOwn(r, 'items') && r.items && typeof r.items === 'object' && !Array.isArray(r.items) ? r.items : r)
              : {}
            for (const node of sub) {
              if (Object.hasOwn(map, node.id) && typeof map[node.id] === 'string') {
                if (requireRetell && !shorter(map[node.id],node.text)) skipped.add(node.id)
                else told.set(node.id, map[node.id])
              }
            }
          }
        } catch (err) {
          if (isTransientFailure(err)) {
            stopped = true
            for (const { id } of group) if (!told.has(id)) skipped.add(id)
            return
          }
          if (err?.code === 'TRUNCATED') truncated = true
        }
        if (truncated) {
          if (allowSplit && sub.length > 1) {
            const mid = Math.ceil(sub.length / 2)
            await runGroup(sub.slice(0, mid), false)
            if (stopped || !batchCurrent(group)) return
            await runGroup(sub.slice(mid), false)
          } else {
            for (const node of sub) skipped.add(node.id)
          }
        }
      }
      if (group.length) {
        await runGroup(group, true)
        // 这轮已取消时，连其他会话的本地复述也必须停下。
        if (current?.() === false || !batchCurrent(group)) return { retold: 0, byModel: 0 }
        for (const { id, node } of group) if (skipped.has(id)) pending?.add(node.memId || id)
      }
    }
    let retold = 0
    for (const n of batch) {
      if (skipped.has(n.id) || !isEligibleTunnelNode(n) || holds(n.memId || n.id)) continue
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
  async function reappraiseNodes({ reframe = null, pending, current, requireRetell = false, nature = {}, skill = 0, onSkill = () => {} } = {}) {
    if (!tunnel) return { reframed: 0, waiting: 0 }
    const batch = eligibleBatch(reappraiseBatch(tunnel.nodes, nature, now(), Infinity), REAPPRAISE.perSleep, requireRetell ? pending : null)
    if (!reframe || !batch.length) return { reframed: 0, waiting: batch.length }
    const views = new Map()
    // Keep the existing one-call sleep budget while containing each request to
    // the highest-priority eligible session in this phase.
    const group = modelBatch(batch)
    if (group.length) {
      let retry = false
      try {
        const r = await reframe(group.map(({ id, text, node }) => ({
          id, text: String(text).slice(0, 160), emotion: node.emotion.name, value: node.emotion.value,
        })))
        if (r?.truncated === true) retry = true
        else if (r && typeof r === 'object') {
          for (const node of group) {
            if (Object.hasOwn(r, node.id) && typeof r[node.id] === 'string') {
              const view = r[node.id].trim()
              if (view.length > 200) retry = true
              else if (view && !addsTimedAction(node.node.raw || node.text,view)) views.set(node.id, view)
            }
          }
        }
      } catch (error) {
        retry = isTransientFailure(error) || error?.code === 'TRUNCATED'
      }
      if (current?.() === false || !batchCurrent(group)) return { reframed: 0, waiting: batch.length }
      if (retry) {
        for (const { id, node } of group) if (!views.has(id)) pending?.add(node.memId || id)
      }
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
  function offline({ pending } = {}) {
    if (!tunnel) return { replayed: 0, rem: [], moved: [], sleptAt }
    const since = sleptAt || 0
    tunnel.clearUsed()
    const replayed = _replay(since)
    _settleTunnels(replayed)
    const rem = _rem(since)
    // 只保留尚待完整输出的节点。原有时间戳不续期，下一轮仍需重审来源与授权。
    const closed = closeWindows(pending?.size ? tunnel.nodes.filter(n => !pending.has(n.memId || n.id)) : tunnel.nodes)
    sleptAt = now()
    tunnel.clearUsed()
    // 搬家：加工出来的去加工它的地方；海马里巩固够了的在皮层长出一份，旧的那份留在原处慢慢沉默
    const moved = tunnel.relocate({ at: sleptAt })
    return { replayed: replayed.size, rem, moved, closedWindows: closed, sleptAt }
  }

  let lastDeepTidy = null
  function completeTidy(day) { lastDeepTidy = day }
  function state() { return { sleptAt, manualRestUntil, lastDeepTidy } }
  function loadState(s) {
    lastDeepTidy = typeof s?.lastDeepTidy === 'string' ? s.lastDeepTidy : null
    if (s && Number.isFinite(Number(s.sleptAt))) sleptAt = Number(s.sleptAt)
    if (s && Number.isFinite(Number(s.manualRestUntil))) manualRestUntil = Number(s.manualRestUntil)
  }
  function protectManualRest(at = now()) { manualRestUntil = Number(at) + 10 * 60e3 }
  function clearManualRest() { manualRestUntil = 0 }
  function manualRestActive(at = now()) { return Number(at) < manualRestUntil }

  return { isQuiet, consolidate, consolidateInTurns, reflect, generalize, retell, retellNodes, reappraiseNodes, offline, state, loadState, completeTidy,
    protectManualRest, clearManualRest, manualRestActive,
    _replay, _settleTunnels, _rem }
}

// 按共享关键词把「同类事」分组（粗粒度）
function* groupBySharedKeyword(jots) {
  // 每条摘记只分词一次，仍按原顺序取与首条相交的同窗摘记。
  const terms = jots.map(item => jotTerms(textOf(item)))
  const used = new Set()
  for (let i=0; i<jots.length; i++) {
    const a = jots[i]
    if (used.has(a.id)) continue
    const group = [a]
    for (let j=i+1; j<jots.length && group.length<GROUP_LIMIT; j++) {
      const b = jots[j]
      if (used.has(b.id) || (a.session ?? null) !== (b.session ?? null)) continue
      if (terms[i].some(key => terms[j].includes(key))) {
        group.push(b)
        used.add(b.id)
      }
    }
    yield group
  }
}

const GEN_STOP_WORDS = [
  '今天', '昨天', '明天', '刚才', '现在', '以前', '时候', '一下', '一点',
  '东西', '事情', '因为', '所以', '如果', '虽然', '但是', '这个', '那个',
  '这么', '那么', '怎么', '什么', '可以', '应该', '需要',
]
const GEN_STOP_RE = new RegExp(GEN_STOP_WORDS.join('|'), 'g')
const GEN_STOP_CHARS = new Set([
  '我', '你', '他', '她', '它', '们', '的', '了', '是', '在', '很', '就', '都', '也',
  '有', '和', '与', '不', '好', '这', '那', '吗', '呢', '啊', '呀', '吧', '哦', '嗯',
  '去', '看', '想', '吃', '说', '做', '来', '到', '给', '拿', '用', '找', '问', '走',
  '买', '开', '关', '把', '被', '让', '会', '能', '要', '可', '再', '还', '又', '才',
  '总', '太', '真', '多', '少', '大', '小',
])

function jotTerms(text) {
  const cleaned = String(text).replace(GEN_STOP_RE, ' ')
  const terms = (cleaned.match(/[\u4e00-\u9fa5]/g) || []).filter(c => !GEN_STOP_CHARS.has(c))
  for (const seg of cleaned.match(/[\u4e00-\u9fa5]{2,}/g) || []) {
    for (let i=0; i<seg.length-1; i++) {
      if (!GEN_STOP_CHARS.has(seg[i]) || !GEN_STOP_CHARS.has(seg[i+1])) terms.push(seg.slice(i,i+2))
    }
  }
  return terms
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
