// src/cognition.js
// 面板这边：把引擎的「鲢汐此刻」接到 DSH 的系统提示词上。
//
// 新宿主会在 agent/pre-step 后重新读取动态上下文。提示词只能同步渲染，
// 预取尚未完成时先给当下感受。旧宿主兼容普通 section，最多晚一轮更新。

/** 这一段在提示词里的位置：排在人格之后、其余段落之前（persona 的 order 小于 100）。 */
export const SECTION_ORDER = 950

/** 段落名。全局唯一，重复注册会抛。 */
export const SECTION_NAME = 'lianxi:cognition'

/**
 * @param {object} options
 * @param {object|null} options.cognition - 引擎侧的 createCognition()；没有就整块不注册
 * @param {object} [options.logger]
 */
export function createSection({ cognition = null, logger = null } = {}) {
  const said = new Map()
  const idOf = (carrier) => typeof carrier === 'string' ? carrier : carrier?.id
  function note(sessionId, text, excludeId) {
    const sid = idOf(sessionId)
    const s = String(text ?? '').trim().slice(0, 4000)
    if (!sid || !s) return
    said.delete(sid)
    said.set(sid, { message: s, excludeId, at: Date.now() })
    if (said.size > 100) said.delete(said.keys().next().value)
    return s
  }

  async function prime(sessionId, text, excludeId) {
    const s = note(sessionId, text, excludeId)
    if (!cognition || !s) return
    try {
      await cognition.prime(s, { windowId: idOf(sessionId), excludeId })
    } catch { logger?.warn?.('[lianxi-panel] 认知预取失败，本轮只提供状态') }
  }

  function render(sessionId) {
    if (!cognition) return ''
    const windowId = idOf(sessionId) ?? null
    const last = said.get(windowId)
    if (last && Date.now() - last.at >= 30_000) said.delete(windowId)
    try {
      const { message = '', excludeId } = said.get(windowId) ?? {}
      return cognition.render({ windowId, message, excludeId })
    } catch {
      logger?.warn?.('[lianxi-panel] 认知段落渲染失败')
      return ''
    }
  }

  // 未提供会话时，只能读取不带个人信息的状态。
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
    const dispose = service[method]({
      name: SECTION_NAME,
      order: SECTION_ORDER,
      // 组装上下文带 agent（= 那个会话），按它的 id 取「当下那句话」；
      // 缺少会话时不回退到任何其他窗口。
      text: (context) => render(sessionIdOf(context)),
      // 她的状态里有大括号也只是普通文字，别当模板变量去插值
      interpolate: false,
    })
    return dispose
  }

  return { register, prime, render, note, said, sessionIdOf }
}
