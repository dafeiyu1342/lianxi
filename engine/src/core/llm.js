// src/core/llm.js
// LLM 接入层 —— 主对话/反思/整理的可注入适配器。
//
// 默认是「哑巴」实现（不真调云端 API，返回占位），注入真实 provider 后才真正调用。
//
// 预算（规格 v1.3 Q2）：**两个互相独立的闸**，各自计数、各自封顶：
//   daily      日常对话 / 反思 / 整理
//   sleep      睡眠整理（夜里那几次贵调用）
// 规则：
//   - **fail-closed**：闸满了就不调 provider，直接返回 ok:false。上层必须尊重这个结果，
//     不许「忽略失败继续调」——以前注释写 fail-open、让上层自己降级，那是自欺。
//   - **落库，重启不清零**：计数写进 meta 表（llm:<闸>:<日>），进程重启后接着用当天额度。
//     以前 used 只在内存里，一重启就白送一整份额度。
//   - 只卡真正的模型调用（stream / followup），不卡纯计算（情绪、记忆、走神都不经过这里）。
//   - 闸的数值 0 = 不限。
//
// 模型分工（对齐 v2.2）：
//   主对话 → 云端 LLM（大档）
//   反思/整理 → 云端 LLM（可配轻量档）
//   嵌入 → 本地 bge（不经过这里）
//   重排 → 规则融合（不经过这里）

import { ymdIn } from './tz.js'
import { runProvider, providerReason } from './providers.js'

const isLengthEnding = (r) => typeof r === 'string' && ['length', 'max_tokens', 'max-tokens', 'max_output_tokens'].includes(r.trim().toLowerCase())

/** 两个独立的闸（规格 v1.3 Q2）。 */
export const LLM_GATES = ['daily', 'sleep']

/** 每个闸的默认上限（调用次数/天）。0 = 不限。 */
export const DEFAULT_LIMITS = { daily: 30, sleep: 10 }

/** 日常闸里的分桶（设置 bucketShares）：各类主动调用占日常额度的比例。
 *  feel（读情绪）是被动的、每条消息都要，只计数不限流；sleep 有自己的独立闸；
 *  真正按份额限流的是 muse（自主走神想事）和 speak（主动开口）——防止主动行为把日常额度烧干。 */
export const LLM_BUCKETS = ['muse', 'speak', 'sleep', 'feel']
export const DEFAULT_SHARES = { muse: 0.4, speak: 0.2, sleep: 0.2, feel: 0.2 }
const PURPOSE_BUCKET = {
  judge: 'feel', related: 'feel', meaning: 'feel',
  spontaneous: 'speak', speak: 'speak',
  muse: 'muse', drift: 'muse',
  retell: 'sleep', reframe: 'sleep', generalize: 'sleep', reflect: 'sleep',
}
/** 按份额限流的桶（主动行为）；feel/sleep 只计数。 */
const CAPPED_BUCKETS = ['muse', 'speak']

export function createLLM({
  limits = DEFAULT_LIMITS,
  dailyLimit = null,     // 旧参数，等价于 limits.daily（保留兼容）
  provider = null,       // 旧的注入方式，等价于 useProvider()
  store = null,          // meta 表所在（node:sqlite）；不给就退回内存（测试可用，但重启会清零）
  timezone = null,
  now = Date.now,
  bucketShares = DEFAULT_SHARES,   // 日常闸分桶比例（设置 bucketShares）
} = {}) {
  let modelProvider = typeof provider === 'function' ? provider : null
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null

  function currentCaps() {
    const rawLimits = typeof limits === 'function' ? limits() : limits
    const rawDaily = typeof dailyLimit === 'function' ? dailyLimit() : dailyLimit
    const cap = {}
    for (const g of LLM_GATES) {
      const v = Number(rawLimits?.[g])
      cap[g] = Number.isFinite(v) && v >= 0 ? Math.floor(v) : DEFAULT_LIMITS[g]
    }
    // 注意：不能直接 Number(dailyLimit)——Number(null) === 0，会把「没传」当成「0 = 不限」，日常闸静默失效
    if (rawDaily !== null && rawDaily !== undefined && Number.isFinite(Number(rawDaily)) && Number(rawDaily) >= 0) {
      cap.daily = Math.floor(Number(rawDaily))
    }
    return cap
  }

  function currentShares() {
    const raw = typeof bucketShares === 'function' ? bucketShares() : bucketShares
    return { ...DEFAULT_SHARES, ...(raw && typeof raw === 'object' ? raw : {}) }
  }

  // 内存里只做当天缓存；真正的数在 meta 表里
  const used = Object.fromEntries(LLM_GATES.map((g) => [g, 0]))
  const bucketUsed = Object.fromEntries(LLM_BUCKETS.map((b) => [b, 0]))
  let day = localDayKey(now(), resolveTimezone())

  function localDayKey(ts, tz = resolveTimezone()) {
    const d = new Date(ts)
    if (tz) {
      const { year, month, day } = ymdIn(ts, tz)
      return `${year}-${month}-${day}`
    }
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
  }

  const metaKey = (gate, d) => `llm:${gate}:${d}`

  function getMeta(key) {
    if (!store) return null
    try {
      const row = store.prepare('SELECT value FROM meta WHERE key = ?').get(key)
      return row ? row.value : null
    } catch {
      return null
    }
  }

  function setMeta(key, value) {
    if (!store) return
    try {
      store.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(key, String(value))
    } catch {
      // 落不了库不阻断调用（已经在内存里记着了），但不能假装落成功
    }
  }

  /** 跨天：把内存里的计数换成新一天的（旧一天的留在库里，不删）。 */
  function rollDay() {
    const today = localDayKey(now())
    if (today === day) return
    day = today
    for (const g of LLM_GATES) {
      const stored = Number(getMeta(metaKey(g, day)))
      used[g] = Number.isFinite(stored) && stored > 0 ? stored : 0
    }
    for (const b of LLM_BUCKETS) {
      const stored = Number(getMeta(`llm:bucket:${b}:${day}`))
      bucketUsed[b] = Number.isFinite(stored) && stored > 0 ? stored : 0
    }
  }

  /** 从库里读回当天的用量（启动时调一次，重启不清零）。 */
  function hydrate() {
    day = localDayKey(now())
    for (const g of LLM_GATES) {
      const stored = Number(getMeta(metaKey(g, day)))
      used[g] = Number.isFinite(stored) && stored > 0 ? stored : 0
    }
    for (const b of LLM_BUCKETS) {
      const stored = Number(getMeta(`llm:bucket:${b}:${day}`))
      bucketUsed[b] = Number.isFinite(stored) && stored > 0 ? stored : 0
    }
    return usage()
  }

  /** 这个闸还能不能调？0 = 不限。 */
  function checkBudget(gate = 'daily') {
    rollDay()
    if (!LLM_GATES.includes(gate)) throw new Error(`未知的预算闸：${gate}（可选：${LLM_GATES.join(' / ')}）`)
    const cap = currentCaps()
    if (cap[gate] === 0) return true
    return used[gate] < cap[gate]
  }

  /** 记一次调用（落库）。 */
  function spend(gate) {
    used[gate] += 1
    setMeta(metaKey(gate, day), used[gate])
    return used[gate]
  }

  // ---- 分桶（bucketShares）：按用途归类计数；主动行为（muse/speak）按份额限流 ----
  const bucketOf = (purpose) => PURPOSE_BUCKET[purpose] || null
  /** 这个桶在日常闸里的份额上限；日常闸不限（0）时桶也不限。feel/sleep 不限流（返回 null）。 */
  function bucketLimit(b) {
    if (!CAPPED_BUCKETS.includes(b)) return null
    const cap = currentCaps()
    if (cap.daily === 0) return null
    const s = Number(currentShares()[b])
    if (!Number.isFinite(s) || s <= 0) return 0
    return Math.max(1, Math.floor(s * cap.daily))
  }
  function checkBucket(b) {
    const lim = bucketLimit(b)
    if (lim === null) return true
    return bucketUsed[b] < lim
  }
  function spendBucket(b) {
    if (!b) return
    bucketUsed[b] += 1
    setMeta(`llm:bucket:${b}:${day}`, bucketUsed[b])
  }

  /**
   * 调一次模型。闸满了就**不调**，返回 ok:false（fail-closed）。
   * @param {string} prompt
   * @param {{ purpose?: string, gate?: 'daily'|'sleep' }} [options]
   */
  async function call(prompt, { purpose = 'chat', gate = bucketOf(purpose) === 'sleep' ? 'sleep' : 'daily',
    signal, timeoutMs, system, responseFormat, includeMeta } = {}) {
    if (signal?.aborted) return { ok:false, errorCode:'aborted', reason:'请求已取消', gate, purpose }
    if (!checkBudget(gate)) {
      // fail-closed：不调 provider，也不消耗额度
      return { ok: false, errorCode: 'budget', reason: 'budget_exceeded', gate, purpose }
    }
    const bucket = bucketOf(purpose)
    // 分桶限流只卡日常闸里的主动行为（muse/speak）；feel 是被动的、sleep 有自己的闸
    if (gate === 'daily' && !checkBucket(bucket)) {
      return { ok: false, errorCode: 'budget', reason: 'bucket_exceeded', gate, purpose, bucket }
    }
    spend(gate)
    spendBucket(bucket)
    const wantMeta = includeMeta === true
    if (!modelProvider) {
      // 哑巴实现：不真调，返回占位（留接口）
      return wantMeta
        ? { ok: true, text: `[LLM占位] ${purpose}`, purpose, gate, finishReason: null, truncated: false }
        : { ok: true, text: `[LLM占位] ${purpose}`, purpose, gate }
    }
    const result = await runProvider({ signal, timeoutMs: timeoutMs ?? 600_000 }, async requestSignal => {
      const raw = await modelProvider(prompt, { purpose, gate, system, timeoutMs, signal: requestSignal,
        ...(wantMeta ? { includeMeta: true } : {}),
        ...(responseFormat && {responseFormat}) })
      const text = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? raw.text : null)
      const finishReason = raw && typeof raw === 'object' && typeof raw.finishReason === 'string'
        ? raw.finishReason.trim().toLowerCase() : null
      if (typeof text !== 'string' || !text.trim()) {
        if (wantMeta && isLengthEnding(finishReason)) {
          return { ok:false, errorCode:'bad_response', finishReason, truncated:true }
        }
        return { ok:false, errorCode:'bad_response' }
      }
      if (!wantMeta) return { ok:true, text }
      return { ok:true, text, finishReason, truncated:isLengthEnding(finishReason) }
    })
    if (!result.ok) {
      const clean = wantMeta
        ? result
        : { ok: result.ok, errorCode: result.errorCode, ...(result.status !== undefined ? { status: result.status } : {}) }
      return { ...clean, reason:providerReason(clean), gate, purpose }
    }
    return { ...result, purpose, gate }
  }

  /** 注入真实模型（null = 退回哑巴实现）。 */
  function useProvider(fn) {
    modelProvider = typeof fn === 'function' ? fn : null
    return modelProvider !== null
  }

  function usage() {
    rollDay()
    const cap = currentCaps()
    const shares = currentShares()
    const gates = Object.fromEntries(LLM_GATES.map((g) => [g, {
      used: used[g],
      limit: cap[g],
      unlimited: cap[g] === 0,
      remaining: cap[g] === 0 ? null : Math.max(0, cap[g] - used[g]),
    }]))
    const limited = LLM_GATES.filter((g) => cap[g] > 0)
    return {
      day,
      // 旧字段（面板和历史测试在用）：日常闸的口径
      used: used.daily,
      limit: cap.daily,
      remaining: cap.daily === 0 ? null : Math.max(0, cap.daily - used.daily),
      gates,
      // 分桶用量（bucketShares）：muse/speak 按份额限流，feel/sleep 只计数
      buckets: Object.fromEntries(LLM_BUCKETS.map((b) => [b, {
        used: bucketUsed[b],
        limit: bucketLimit(b),
        capped: CAPPED_BUCKETS.includes(b),
        share: Number(shares[b]) || 0,
      }])),
      // 两个闸里最紧的那个还剩多少（不限的闸不参与）
      tightest: limited.length === 0 ? null : Math.min(...limited.map((g) => Math.max(0, cap[g] - used[g]))),
      persisted: store !== null,
    }
  }

  return {
    call, checkBudget, usage, hydrate, useProvider, gates: LLM_GATES,
    get limits() { return currentCaps() },
    buckets: LLM_BUCKETS,
    get shares() { return currentShares() },
  }
}
