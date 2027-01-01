// 入队许可、限时判读和原窗短期上下文。不写经历，结果只由收件队列依次提交。
import { isDeepStrictEqual } from 'node:util'
import { visibleSessions, groupSession } from './experience.js'
import { contactWindow } from './outreach.js'
import { diagnosticFailure } from './diagnostics.js'
import { archiveDays } from '../memory/archive.js'
import { appraiseText, isQuotedReport } from '../emotion/appraise.js'
import { createJudge } from '../emotion/judge.js'
import { LINGERING_MS } from '../emotion/mood-anchor.js'
import { companionNameOf } from './companion-name.js'

export function createInputReader({
  store, config, now, model, judgeModel, llm, experience, memory, clock, bounded, activeTurns, queuedInputs,
}) {
  // 情绪来源的模型版（规格 2.5）：接上模型就让它读这句话的言外之意（反话、试探、阴阳），
  // 读不出来（没接 / 超时 / 回废话）就返回 null，reactTo 退回规则版。它只递判定，不直接动情绪。
  let judgeConnection
  const judge = createJudge({
    now,
    name: () => companionNameOf(config),
    ask: async (prompt, { signal, timeoutMs, onFailure }) => {
      // 走日常闸：这是「读一句话」的正经用途，和对话、反思共用同一本账
      const r = await llm.call(prompt, { purpose: 'judge', gate: 'daily', signal, timeoutMs, includeMeta: true })
      if (!r.ok || r.truncated) {
        onFailure(r.truncated ? 'truncated' : r.errorCode)
        return null
      }
      return r.text
    },
  })

  // 只向判定模型提供当前私聊范围内的上下文。原文缓存有界，进程退出后清空。
  const turns = new Map()
  // 只给内存中的许可、回合和既有片段关联授权范围，重启不恢复，不复制正文。
  const judgeHistory = new WeakMap()
  function intersectJudge(a,b) {
    if (!a || !b || a.signal!==b.signal || a.signal.aborted || a.connection?.aborted || b.connection?.aborted) return null
    return {...a,windows:a.windows.filter(id=>b.windows.includes(id))}
  }

  let readingInput = null
  let judgePermit
  let parallelPermit
  function interruptJudge() {
    judgePermit?.abort()
    judgePermit=null
    judge.clear()
  }
  function interruptParallelJudge() {
    parallelPermit?.abort()
    parallelPermit=null
  }
  // 入件时只带本进程的许可身份，不携带正文或渠道配置。
  const judgeDisabled=()=>config.engineEnabled===false || config.modelEnabled===false ||
    config.feelEnabled===false || config.modelJudgeEnabled===false
  function judgeInputPermit(windowId) {
    if (judgeDisabled()) return null
    const target=judgeModel()
    if (target !== model && !target.connected()) return null
    const permit={judge:(judgePermit ??= new AbortController()).signal,
      parallel:config.parallelJudgeEnabled===true ? (parallelPermit ??= new AbortController()).signal : null}
    if (windowId!==undefined) judgeHistory.set(permit,{signal:permit.judge,connection:target.signal,
      windows:windowId===null?[null]:visibleSessions(config,windowId)})
    return permit
  }

  const cancelled = input => store.isOpen === false || config.engineEnabled === false || input.signal?.aborted || input.turnSignal?.aborted

  function admit(input,opts) {
    const current=input.mediaOnly ? null : judgeInputPermit(input.windowId)
    const seen=Object.hasOwn(opts,'judgeAtEnqueue') ? opts.judgeAtEnqueue : current
    input.judgeSignal=current && seen?.judge===current.judge ? current.judge : null
    if (!input.judgeSignal) input.judgeBlock=current ? 'cancelled' : judgeDisabled() ? 'disabled' : 'unavailable'
    if (input.judgeSignal) judgeHistory.set(input,intersectJudge(judgeHistory.get(current),judgeHistory.get(seen)))
    input.parallelSignal=input.judgeSignal && seen.parallel===current.parallel ? current.parallel : null
    input.ahead=null
  }

  function bindTurn(input,turn,previous) {
    const grant=judgeHistory.get(input)
    judgeHistory.set(turn,previous ? intersectJudge(grant,judgeHistory.get(previous)) : grant)
  }

  function detach(ids,affectedWindows,mappedIds) {
    for (const [windowId,rows] of turns) {
      const kept = rows.filter(t => {
        let hit = false
        // 对话原件撤回后，回复仍留给本地理解，但不能再作为判读模型的历史引文。
        if (judgeHistory.get(t)?.parents?.some(id=>ids.has(id))) judgeHistory.delete(t)
        if (ids.has(t.memoryId)) { mappedIds.add(t.memoryId); hit = true }
        if (Array.isArray(t.sources)) {
          for (const srcId of t.sources) {
            if (ids.has(srcId)) { mappedIds.add(srcId); hit = true }
          }
        }
        return !hit
      })
      if (kept.length !== rows.length) affectedWindows.add(windowId)
      if (kept.length) turns.set(windowId,kept)
      else turns.delete(windowId)
    }
    for (const id of ids) {
      const session = memory.get(id)?.session
      if (session !== undefined) {
        affectedWindows.add(session)
        mappedIds.add(id)
      }
    }
    if (affectedWindows.size > 0 && mappedIds.size === ids.size) {
      const cleared = new Set()
      for (const w of affectedWindows) {
        const targets = w == null ? [w] : visibleSessions(config, w)
        for (const s of (targets.length ? targets : [w])) {
          if (!cleared.has(s)) {
            cleared.add(s)
            judge.clear(s)
          }
        }
      }
    } else {
      judge.clear()
    }
  }

  function recentTurns(windowId, localOnly = false, forJudge = false) {
    const ids = windowId == null ? [null] : localOnly ? [windowId] : visibleSessions(config, windowId)
    const cutoff = now() - archiveDays(config.archiveAfterDays)*86400e3
    const recent=ids.flatMap(id=>(turns.get(id) || []).filter(t=>t.at>cutoff && (id===windowId || !t.workLocal)))
      .sort((a, b) => a.at - b.at).slice(forJudge ? -4 : -8)
    // 先取原有的最近四句再过滤，不能从更早的历史补位。
    return (forJudge ? recent.filter(t=>{
      const grant=judgeHistory.get(t)
      return grant && grant.signal===judgePermit?.signal && !grant.signal.aborted &&
        grant.connection===judgeModel().signal && !grant.connection?.aborted && grant.windows.includes(windowId)
    }) : recent).map(({ who, text }) => ({ who, text }))
  }
  function rememberTurn(windowId, who, text, memoryId, workLocal, origin, sources, companion) {
    const s = String(text ?? '').trim()
    if (!s) return
    const ring = turns.get(windowId) || []
    const row={ who, text: s.slice(0, 200), at: now(), memoryId, workLocal, sources, companion }
    const grant=judgeHistory.get(origin)
    const connection=judgeModel().signal
    if (grant && connection && !grant.connection?.aborted && !grant.signal.aborted) {
      judgeHistory.set(row,{...grant,connection,parents:origin.wrote})
    }
    ring.push(row)
    turns.delete(windowId)
    turns.set(windowId, ring.slice(-8))
    if (turns.size > 100) turns.delete(turns.keys().next().value)
  }

  // 写入新经历时才会清理过期项。读上一轮余韵要先复核窗口、时效和工作模式。
  function activeLingering(windowId, work = config.workModeEnabled) {
    if (!windowId || work || groupSession(windowId) || config.feelEnabled === false) return null
    const row = experience.view(windowId).lingering
    if (!row || row.soothed || row.turnsLeft <= 0 || row.level <= 0) return null
    const age = now() - row.at
    return age >= 0 && age < LINGERING_MS ? { kind: row.kind, level: row.level } : null
  }

  function hasRuleEmotionClue(r) {
    if (!r) return false
    return Object.keys(r.feelings || {}).length > 0
      || Object.keys(r.userFeels || {}).length > 0
      || (Array.isArray(r.nuances) && r.nuances.length > 0)
      || !!r.apology || !!r.soothing || !!r.corrected || !!r.hold
  }
  function isPureArchiveInput(text) {
    const s = String(text ?? '').trim()
    return /^(?:查(?:看|一下)?|看看|打开|列出)(?:我的)?(?:个人)?档案[。？?]?$/u.test(s)
  }
  function readingContext(windowId, work) {
    return {context:recentTurns(windowId,false,true), closeness:experience.relationship(windowId).closeness,
      lingering:activeLingering(windowId,work)}
  }

  async function readFeeling(text, windowId, outer, work, ahead=false) {
    const target=judgeModel()
    const skip=reason=>({value:null,reason})
    if (config.feelEnabled === false || config.modelJudgeEnabled === false) return skip('disabled')
    if (!target.configured()) return skip('unavailable')
    if (!target.connected() && !llm.checkBudget('daily')) return skip('budget')
    const effectiveWork = work || config.workModeEnabled
    const basis = readingContext(windowId,effectiveWork)
    const {context,closeness,lingering} = basis
    // 有限闭集确定性短路：无活跃余韵且规则版无任何情绪/道歉/哄劝/更正线索时，仅跳过固定字面纯查档指令（零自由文本槽位）。
    // 严禁跳过任何自然语言短话或工作模式代码/日志/URL 输入，避免任何情绪/反话/指令漏判。
    if (!lingering && isPureArchiveInput(text) && !hasRuleEmotionClue(appraiseText(text))) return skip('archive')
    const limit = Math.min(5000, Math.max(50, Number(config.judgeWaitMs) || 2500))
    const expires = Date.now() + limit
    const outcome=await bounded(async signal => {
      const sameContext=()=>isDeepStrictEqual(basis,readingContext(windowId,effectiveWork))
      if (!target.connected()) {
        await target.ensureConnected({ signal, timeoutMs: limit })
        if (signal.aborted || !sameContext()) return skip('cancelled')
      }
      if (Date.now() >= expires) return skip('timeout')
      if (signal.aborted) return skip('cancelled')
      if (!target.connected()) return skip('unavailable')
      const connection = target.signal
      if (connection !== judgeConnection) {
        judge.clear()
        judgeConnection = connection
      }
      // 判读可能早于语义准备或前一窗完成。按原顺序提交时复查，不向新连接重发。
      const permitted=()=>!outer?.aborted && !connection.aborted && target.signal===connection && target.connected() &&
        config.feelEnabled!==false && config.modelJudgeEnabled!==false && (work || config.workModeEnabled)===effectiveWork &&
        (!ahead || (config.parallelJudgeEnabled===true && visibleSessions(config,windowId).length===1))
      let publish, eligible, failure
      const result = await judge(text, { context, closeness, lingering, scope: windowId, signal, timeoutMs: Math.max(1, expires - Date.now()),
        onFailure:code=>{failure=diagnosticFailure(code)},
        onNeutral:()=>{failure='neutral'},
        deferCache: (save,valid) => { publish=save; eligible=valid },
        valid: () => {
          if (signal.aborted || Date.now()>=expires || !permitted()) return false
          if (!lingering) return true
          const current = activeLingering(windowId)
          return current?.kind === lingering.kind && current.level === lingering.level
        } })
      // 明确声明只是在转述带引号的话时，按引号外的本人表达判断。转折、纠正和未消的余韵仍交给模型。
      if (!result) return skip(failure ?? (Date.now()>=expires ? 'timeout' : !permitted() ? 'cancelled' : 'invalid'))
      if (!result.corrected && !lingering && isQuotedReport(text) && !hasRuleEmotionClue(appraiseText(text))) return skip('context')
      // 模型有时复制示例中唯一的「吃醋」。只过滤无关系线索的孤立标签，不动纠正和主情绪。
      if (result && !lingering && result.nuances.length === 1 && result.nuances[0] === 'jealous') {
        const cue = /醋|嫉妒|占有|冷落|在乎|偏心|被取代|撒娇|喜欢|爱|陪|恋|前任|别人|另一个|其他人|她|他|jealous|possessive/iu
        if (!cue.test(text) && !context.slice(-4).some(turn => cue.test(turn.text))) result.nuances = []
      }
      return {value:result,reason:publish===null?'cached':'model',valid:()=>permitted() && eligible() && sameContext(),publish}
    }, limit, outer)
    return outcome ?? skip(outer?.aborted ? 'cancelled' : Date.now()>=expires ? 'timeout' : 'failed')
  }

  // 只有队首和紧邻的独立私聊能同时等判读。依赖前文的同窗、绑定、群聊和冷连接仍按原顺序开始。
  function prepareNextFeeling() {
    if (config.parallelJudgeEnabled!==true || !readingInput || !queuedInputs.size || !contactWindow(readingInput.windowId)) return
    const next=queuedInputs.values().next().value
    if (!next.parallelSignal || next.parallelSignal.aborted || next.ahead || next.judged!=null || !contactWindow(next.windowId) || next.windowId===readingInput.windowId) return
    // 异步错误留到该条消息自己的位置处理，不能让后一条影响先到的收件。
    next.ahead=Promise.allSettled([readAhead(next)])
  }

  async function readAhead(input) {
    const {windowId,payload,inputKey}=input
    const target=judgeModel()
    if (cancelled(input) || store.isTransaction || activeTurns.has(windowId) || clock.snapshot().asleep ||
        !target.signal || !target.connected() || target.autoPaused || config.feelEnabled===false || config.modelJudgeEnabled===false ||
        visibleSessions(config,windowId).length!==1 || experience.seen(inputKey)) return null
    const signal=AbortSignal.any([input.judgeSignal,input.parallelSignal,input.signal,input.turnSignal].filter(Boolean))
    return readFeeling(payload,windowId,signal,input.work,true)
  }

  async function assessmentFor(input,signal) {
    if (input.ahead) {
      const [result]=await input.ahead
      if (result.status==='rejected') throw result.reason
      if (result.value) return result.value
      if (cancelled(input)) return {value:null}
    }
    // 必须等当前条真正取得判读资格后再放行下一条，避免后窗抢走最后一次额度。
    const permitted=input.judgeSignal && !input.judgeSignal.aborted
    const pending=input.judged ?? (permitted ? readFeeling(input.payload,input.windowId,
      signal ? AbortSignal.any([signal,input.judgeSignal]) : input.judgeSignal,input.work) : null)
    readingInput=input
    prepareNextFeeling()
    return input.judged!=null ? {value:await pending,reason:'supplied'} : await pending ??
      {value:null,reason:input.judgeSignal?.aborted ? 'cancelled' : input.judgeBlock}
  }

  return {
    interruptJudge, interruptParallelJudge, judgeInputPermit, admit, bindTurn, cancelled, detach,
    recentTurns, rememberTurn, activeLingering, assessmentFor, clear:judge.clear,
    lastCompanion:windowId=>turns.get(windowId)?.findLast(m=>m.who==='对方')?.companion,
    get reading() { return readingInput!==null },
    queued() { if (readingInput && queuedInputs.size===1) queueMicrotask(prepareNextFeeling) },
    finish() { readingInput=null },
  }
}
