// src/cognition.js
// 静态使用规则只注册一次。动态参考由宿主在 agent/pre-step 之后同步读取。
// 已验证的原版宿主和独立副本只向当前请求提供动态参考。
import { isolateRequests } from './request-isolation.js'

/** 这一段在提示词里的位置：排在人格之后、其余段落之前（persona 的 order 小于 100）。 */
export const SECTION_ORDER = 950

/** 段落名。全局唯一，重复注册会抛。 */
export const SECTION_NAME = 'lianxi:cognition'
export const RULES_NAME = 'lianxi:cognition-rules'

export function renderPerspectiveHint({enabled=false,workMode=false}={}) {
  if (enabled!==true) return ''
  return workMode
    ? '先给结论；没验证可用、完成或恢复时，首句须说“还不能确认”并给核实一步；回退先查备份。'
    : '只回应所说处境；倾诉先听勿擅给建议；明确提问直接答，不揣测动机。'
}

/**
 * @param {object} options
 * @param {object|null} options.cognition - 引擎侧的 createCognition()；没有就整块不注册
 * @param {object} [options.logger]
 * @param {object} [options.config]
 * @param {(windowId:string, onOffer?:Function)=>string} [options.skillHint]
 */
export function createSection({ cognition = null, logger = null, config, skillHint, profileHint, companionHint, continuityHint, creationQuery, creationHint } = {}) {
  const said = new Map()
  const brief = typeof cognition?.renderBrief === 'function'
  const activeRegistrations = []
  // DSH 为每轮提供独立的 AbortSignal。扩展须在本会话预检和最终请求两处均存在。
  const transientTurns = new WeakMap()
  const canUseArchive = (sid, signal) => !!signal && !signal.aborted && transientTurns.get(signal) === sid
  const idOf = (carrier) => typeof carrier === 'string' ? carrier : carrier?.id
  function note(sessionId, text, excludeId) {
    const sid = idOf(sessionId)
    const s = String(text ?? '').trim().slice(0, 4000)
    if (!sid || !s) return
    said.delete(sid)
    const profile = cognition?.isProfileRequest?.(s) === true
    const creation = !!creationQuery?.(s)
    const archive = creation || profile || cognition?.isArchiveRequest?.(s, sid) === true
    said.set(sid, { message: s, excludeId, archive, profile, creation, at: Date.now() })
    if (said.size > 100) said.delete(said.keys().next().value)
    return s
  }

  async function prime(sessionId, text, excludeId, signal, lifetime) {
    const sid = idOf(sessionId)
    const s = note(sessionId, text, excludeId)
    if (!cognition || !s) return
    try {
      // 普通快照会被后续请求和压缩重放。该路径连档案正文都不预取。
      if (said.get(sid)?.archive && !canUseArchive(sid, signal)) {
        said.delete(sid)
        cognition.forgetEvidence?.(sid)
        return
      }
      const input=said.get(sid)
      // 临时参考仍有 30 秒时限，不能像普通工具续步一样延长。
      if (input.archive) {
        if (signal instanceof AbortSignal) input.frame = signal
        if (lifetime instanceof AbortSignal) input.lifetime = lifetime
      }
      if (input.profile || input.creation) {
        cognition.forgetEvidence?.(sid)
        return
      }
      // 只有真实收件的普通回合可跟随工具续步。临时查档仍按原来的短时授权。
      if (excludeId && !input.archive && signal instanceof AbortSignal && lifetime instanceof AbortSignal) {
        input.frame=signal
        input.turnSignal=AbortSignal.any([signal,lifetime])
      }
      await cognition.prime(s, { windowId: sid, excludeId, ...(input.turnSignal?{turnSignal:input.turnSignal}:{}) })
    } catch { logger?.warn?.('[lianxi-panel] 记忆预取失败，跳过本轮预取') }
  }

  function render(sessionId, signal, onOffer, frame=signal, useStaticMood, currentRequest=false) {
    if (!cognition) return ''
    const windowId = idOf(sessionId) ?? null
    const last = said.get(windowId)
    const at = Date.now()
    if (last && (last.at > at || last.turnSignal?.aborted || last.lifetime?.aborted || (!last.turnSignal && at-last.at>=30_000))) said.delete(windowId)
    if (last?.turnSignal && at-last.at>=30_000 && frame!==last.frame) return ''
    try {
      const currentEntry = said.get(windowId)
      const { message = '', excludeId, archive, profile } = currentEntry ?? {}
      if (archive && (!canUseArchive(windowId, signal) || (currentEntry.frame && currentEntry.frame !== frame))) return ''
      if (currentEntry?.creation) return creationHint ? creationHint(windowId,message,signal) : ''
      if (profile) return profileHint ? profileHint(windowId,message,signal) : ''
      if (brief) {
        if (!windowId || !message) return ''
        const memoryText = cognition.renderBrief({ windowId, message, excludeId }, onOffer ?? (()=>{}))
        const reading=cognition.prepareMood?.(windowId)
        const sig = reading ? reading.sig : cognition.moodKey?.(windowId)
        const staticTail = useStaticMood === undefined ? Boolean(activeRegistrations.at(-1)?.staticMood) : !!useStaticMood
        const freezeMood = !!(sig && currentEntry?.turnSignal && !currentEntry.turnSignal.aborted && frame && frame === currentEntry.frame)
        let moodText
        if (freezeMood && currentEntry.moodCache && currentEntry.moodCache.frame === frame && currentEntry.moodCache.sig === sig && currentEntry.moodCache.staticTail === staticTail) {
          moodText = currentEntry.moodCache.text
        } else {
          moodText = reading ? reading.render(!staticTail) : typeof cognition.renderMood === 'function'
            ? cognition.renderMood({ windowId, ...(staticTail ? { includeTail: false } : {}) })
            : ''
          if (freezeMood) currentEntry.moodCache = { frame, sig, staticTail, text: moodText }
          else if (reading && !sig && currentEntry) delete currentEntry.moodCache
        }
        const mem = typeof memoryText === 'string' ? memoryText.trim() : ''
        const mood = typeof moodText === 'string' ? moodText.trim() : ''
        const sections=[]
        if (mem) sections.push('Memory\n' + mem)
        if (mood) sections.push('Mood\n' + mood)
        if (currentRequest && !archive && currentEntry.turnSignal && currentEntry.frame===frame) {
          const name=companionHint?.(windowId,excludeId)
          if (name) sections.push(name)
          const hint=continuityHint?.(windowId,excludeId,onOffer)
          if (hint) sections.push(hint)
        }
        if (!archive && config?.selfEvolutionEnabled===true && skillHint) {
          const hint=skillHint(windowId,onOffer)
          if (hint) sections.push('Reply style (latest context only)\n' + hint)
        }
        return sections.join('\n\n')
      }
      // 保持对尚无短摘要接口的旧引擎的兼容。
      return cognition.render({ windowId, message, excludeId })
    } catch {
      logger?.warn?.('[lianxi-panel] 认知段落渲染失败')
      return ''
    }
  }

  // 未提供可信会话时不提供记忆。
  function sessionIdOf(context) {
    return idOf(context?.session) ?? idOf(context?.agent?.session) ?? idOf(context?.agent) ?? idOf(context?.scope) ?? null
  }

  /** 注册到宿主。宿主没有 systemPrompt（老版本 / 测试假 ctx）就跳过，不当错误。 */
  function register(ctx) {
    if (!cognition) return null
    const service = ctx?.systemPrompt
    const method = typeof service?.context === 'function' && typeof service?.refreshContext === 'function'
      ? 'context' : 'section'
    if (typeof service?.[method] !== 'function') {
      logger?.warn?.('[lianxi-panel] 宿主没有 systemPrompt.section，鲢汐此刻不进提示词')
      return null
    }
    const rules = brief && typeof cognition.briefRules === 'string' ? cognition.briefRules.trim() : ''
    const moodRules = brief && typeof cognition.moodRules === 'string' ? cognition.moodRules.trim() : ''
    const fixedText = rules && moodRules ? rules + '\n' + moodRules : rules
    const hasSection = typeof service.section === 'function'
    const registeredFixed = !!(fixedText && hasSection)
    const fixed = registeredFixed ? service.section({
      name: RULES_NAME, order: SECTION_ORDER - 1, interpolate: false, text: fixedText,
    }) : null
    let myStaticMood = typeof fixed === 'function' && !!(moodRules && rules)
    const regEntry = { staticMood: myStaticMood }
    activeRegistrations.push(regEntry)
    const dropReg = () => {
      myStaticMood = false
      const idx = activeRegistrations.indexOf(regEntry)
      if (idx !== -1) activeRegistrations.splice(idx, 1)
    }
    let hint, isolation
    try {
      if (method === 'context') isolation = isolateRequests(ctx, logger)
      // DSH 只发送非空段。读取实时配置，关闭时不输出文字，开关不必重建宿主。
      if (brief && hasSection && typeof config?.perspectiveHintEnabled==='boolean') {
        hint=service.section({
          name:'lianxi:perspective', order:SECTION_ORDER - 2, interpolate:false,
          text:()=>renderPerspectiveHint({
            enabled:config.engineEnabled===true && config.perspectiveHintEnabled,
            workMode:config.workModeEnabled,
          }),
        })
      }
      const dispose = service[method]({
        name: SECTION_NAME,
        order: SECTION_ORDER,
        interpolate: false,
        text(context) {
          if (ctx.fiber?.uid === null) return ''
          const sid = sessionIdOf(context)
          const slot = method === 'context' ? context?.lianxiRequest ?? isolation?.slot(context ?? {}) : undefined
          if (slot === false) return ''
          // 预检阶段不能把记忆交给候选快照。只有通过宿主准入后才提供当前值。
          if (slot?.version === 1 && slot.phase === 'prepare') {
            if (sid && context.signal && typeof context.signal === 'object') transientTurns.set(context.signal, sid)
            return ''
          }
          const single = slot?.version === 1 && slot.phase === 'request'
          const entry = single && said.get(sid)
          if (entry?.creation && slot.revalidate !== true) return ''
          const frame = context?.signal
          const confirmations=[]
          const offer=confirm=>confirmations.push(confirm)
          const value = render(sid, single ? frame : undefined, offer,frame, myStaticMood, single && slot.revalidate===true)
          const delivered=confirmations.length ? ()=>{ for (const confirm of confirmations) confirm() } : undefined
          const text = value && rules && !hasSection ? rules + '\n' + value : value
          if (single) {
            try {
              if (text && slot.revalidate === true) {
                // 其他贡献者或同批追加事件可以在刷新后结束本轮。只准发出同一份仍有效的参考。
                const current = () => entry && ctx.fiber?.uid !== null && said.get(sid) === entry && activeRegistrations.includes(regEntry)
                  && !frame?.aborted && !entry.turnSignal?.aborted && !entry.lifetime?.aborted
                  && (!entry.frame || entry.frame === frame) && config?.engineEnabled !== false
                slot.accept(sid, text, delivered, signal => {
                  // 只确认临发复核时实际选中的引文及技能，预览不算送达。
                  confirmations.length=0
                  if ((!signal || !frame || signal === frame) && current()
                      && render(sid, frame, offer, frame, myStaticMood, true) === value && current()) return true
                  if (said.get(sid) === entry) cognition.forgetEvidence?.(sid)
                  return false
                })
              } else if (delivered) slot.accept(sid,text,delivered)
              else slot.accept(sid,text)
            } catch {
              cognition.forgetEvidence?.(sid)
              logger?.warn?.('[lianxi-panel] 本次请求无法接收参考，跳过注入')
            }
            return ''
          }
          const turn=said.get(sid)
          if (turn) turn.offer=delivered ? {text,delivered} : null
          return text
        },
      })
      return async () => {
        if (!activeRegistrations.includes(regEntry)) return
        dropReg()
        said.clear()
        try {
          await Promise.all([isolation?.dispose(), typeof dispose === 'function' ? dispose() : undefined])
        } finally {
          try { if (typeof hint === 'function') await hint() } finally {
            if (typeof fixed === 'function') await fixed()
          }
        }
      }
    } catch (error) {
      dropReg()
      isolation?.dispose()
      try {
        if (typeof hint === 'function') Promise.resolve(hint()).catch(() => {})
      } catch {} finally {
        try {
          if (typeof fixed === 'function') Promise.resolve(fixed()).catch(() => {})
        } catch {}
      }
      throw error
    }
  }

  // 旧宿主只把已准入的快照写进当前会话。按来源和完整文本核对，不能凭用户引用确认。
  function admitted(sessionId,source) {
    if (source?.kind!=='runtime-context'||source.form!=='snapshot'||!Array.isArray(source.sections)) return
    const turn=said.get(sessionId)
    if (!turn?.offer || !source.sections.some(s=>s.name===SECTION_NAME && s.text===turn.offer.text)) return
    turn.offer.delivered()
    turn.offer=null
  }
  return { register, prime, render, note, said, sessionIdOf, admitted }
}
