// src/governance/write-gate.js
// 写闸分层 —— 对齐灵枢 LAYER_TIERS / REQUIRED_REVIEWERS。
//
// 知识层及以上需要复核单元；warn/enforce/off 三档。
// 这是「治理型记忆」的入口闸。

import { LAYER_TIER } from '../memory/schema.js'

export const REQUIRED_REVIEWERS = {
  0: [],
  1: ['reflect'],
  2: ['reflect', 'verify', 'human'],
  3: ['reflect', 'verify', 'human'],
}

export function effectiveWriteGate(config, fallback = 'warn') {
  if (config && config.reviewEnabled === false) return 'off'
  const mode = config && typeof config.writeGate === 'string' ? config.writeGate : fallback
  return mode || fallback
}

export function checkWrite(layer, reviewers = [], mode = 'warn') {
  const tier = LAYER_TIER[layer] ?? 2  // 未知层保守按 2 处理
  if (mode === 'off' || tier === 0) {
    return { allow: true, tier, mode, missing: [] }
  }
  const need = REQUIRED_REVIEWERS[tier]
  const have = new Set((reviewers || []).map((r) => String(r).toLowerCase()))
  const missing = need.filter((u) => !have.has(u))

  if (missing.length && mode === 'enforce') {
    // 缺的复核里有 human：不是「永久拒绝」，是「待人工裁决」
    const needHuman = missing.includes('human')
    return {
      allow: false,
      tier, mode, missing,
      deferHuman: needHuman,
      reason: needHuman ? '需人工裁决' : `缺 ${missing.join('/')} 复核`,
    }
  }
  // warn：放行但告警
  return { allow: true, tier, mode, missing, warn: missing.length > 0 }
}

// 写入入口：记忆写入前过这道闸
// 若 enforce 下缺 human 复核 → 不 throw，而是返回 deferHuman，由调用方转 review 队列
export function gateWrite(memory, audit, layer, content, { reviewers = [], mode = 'warn', session = null, createdAt = Date.now() } = {}) {
  const verdict = checkWrite(layer, reviewers, mode)
  if (!verdict.allow && !verdict.deferHuman) {
    throw new Error(`写入被拒：${verdict.reason}`)
  }
  if (!verdict.allow && verdict.deferHuman) {
    // 待人工裁决：不落库，返回 deferHuman 让调用方出单进 review
    return { deferred: true, verdict, layer, content }
  }
  const r = memory.add({ layer, content, session, createdAt })
  audit.record('write', { nodeId: r.id, payload: { layer, verdict } })
  return { ...r, verdict }
}
