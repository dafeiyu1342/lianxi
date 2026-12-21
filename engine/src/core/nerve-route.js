// src/core/nerve-route.js
// 神经分流 + 传出路由的纯逻辑（规格 v1.3 G3 / G5）。
//
// 纯函数、零 DSH 依赖：DSH 接线层（panel 的 nerve.js）调用这些函数做「薄转发」——
// 神经层本身不判断、不感受，只按路由表把消息送到该去的地方（G1 神经守门）。
//
//   G5 传入分流：source.kind=user / user-rpc → receive（进脑）；其余来源一律丢弃。
//   G3 传出路由：lastActiveAt 优先 + 过滤 disposed + fallback 链；不做 presence。

/** G5 传入分流路由表：source.kind → 动作。 */
export { detectBedtime } from './bedtime.js'
export { groupSession } from './experience.js'

export const INCOMING_ROUTES = {
  user: 'receive',
  'user-rpc': 'receive',
}

/**
 * 把一条消息的 source.kind 路由成动作。
 * @param {string|null} sourceKind DSH 消息的 source.kind
 * @returns {'receive'|'drop'}
 *   receive  = 进脑（brain.receive）
 *   drop     = 丢弃（不认识的来源，一律不进脑）
 */
export function routeIncoming(sourceKind) {
  return typeof sourceKind === 'string' && Object.hasOwn(INCOMING_ROUTES, sourceKind)
    ? INCOMING_ROUTES[sourceKind] : 'drop'
}

/** 取 agent 的顶层深度（缺省 0 = 顶层）。 */
function depthOf(a) {
  const d = Math.max(
    Number.isSafeInteger(a?.session?.header?.delegationDepth) ? a.session.header.delegationDepth : 0,
    Number.isSafeInteger(a?.options?.subagentDepth) ? a.options.subagentDepth : 0,
  )
  return d
}

/** 取 agent 的「最近活跃」时刻（规格 G3：lastActiveAt 优先；没有就退回 createdAt / 0）。 */
function lastActiveOf(a) {
  if (Number.isFinite(Number(a?.lastActiveAt))) return Number(a.lastActiveAt)
  if (Number.isFinite(Number(a?.session?.header?.lastActiveAt))) return Number(a.session.header.lastActiveAt)
  if (Number.isFinite(Number(a?.session?.header?.createdAt))) return Number(a.session.header.createdAt)
  return 0
}

/**
 * G3 传出路由：从一群 agent 里挑一个「该把话说给它」的目标。
 * @param {Array<object>} agents DSH `ctx.agents.list()` 的返回（每个至少含 id；可选 status/disposed/lastActiveAt/followup/session）
 * @param {{ topDepth?: number }} [options]
 * @returns {object|null} 选中的 agent；没有可用目标返回 null
 *
 * 规则（对齐 companion-core 的 speak.pickTarget + 规格 G3 的 lastActiveAt 优先）：
 *   1. 过滤掉已销毁的（disposed）——V8 disposed fallback 的第一层。
 *   2. 只要顶层会话（delegationDepth = 0），没有顶层则等待。
 *   3. lastActiveAt 越近越优先；都没有就按 createdAt。
 *   4. fallback 链：最近活跃里 idle 的先，否则最近活跃的第一个。
 */
export function pickOutgoing(agents, { topDepth = 0 } = {}) {
  if (!Array.isArray(agents)) return null
  const alive = agents.filter((a) => a && a.disposed !== true)
  if (!alive.length) return null
  const tops = alive.filter((a) => depthOf(a) === topDepth)
  const pool = tops.filter(a => typeof a.followup === 'function')
  if (!pool.length) return null
  const sorted = [...pool].sort((a, b) => lastActiveOf(b) - lastActiveOf(a))
  const active = sorted.find((a) => a.status === 'idle') || sorted[0]
  return typeof active?.followup === 'function' ? active : null
}
