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
import { runProvider, providerReason, finishInfo, responseFailure } from './providers.js'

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
  routing = null,
  onInputUsage,          // 成功的后台调用只上报 {input,cached} 或 null，不改变预算与业务返回。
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
  const auxUsed = {judge:0,sleep:0}
  // 仅在读用量时核对其他连接是否提交。同一写者正常扣额已更新内存，无需重扫各桶。
  const changes=store && routing ? store.prepare('PRAGMA data_version') : null
  let observed
  let day = localDayKey(now(), resolveTimezone())

  function localDayKey(ts, tz = resolveTimezone()) {
    const d = new Date(ts)
    if (tz) {
      const { year, month, day } = ymdIn(ts, tz)
      return `${year}-${month}-${day}`
    }
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`
  }

  const metaKey = (gate, d) => `llm:${gate}:${d}`

  // 缺行才是当天尚未使用。不可读或损坏的计数显示为未知，并禁止使用这份额度。
  function readRow(key) {
    if (!store) return 0
    let row
    try { row = store.prepare('SELECT value FROM meta WHERE key = ?').get(key) }
    catch { return null }
    if (!row) return 0
    const count = Number(row.value)
    return /^\d+$/.test(row.value) && Number.isSafeInteger(count) && count < Number.MAX_SAFE_INTEGER ? count : null
  }

  // 旧版系统时区不补零，显式时区补零。两种写法曾独立扣额，同一天要合计。
  function readCount(key) {
    const current = readRow(key)
    const legacy = key.replaceAll('-0', '-')
    if (legacy === key || current === null) return current
    const prior = readRow(legacy)
    return prior === null || current + prior >= Number.MAX_SAFE_INTEGER ? null : current + prior
  }

  function loadDay(today) {
    day = today
    if (routing) for (const kind of Object.keys(auxUsed)) auxUsed[kind] = readCount(metaKey('aux:'+kind, day))
    for (const g of LLM_GATES) used[g] = readCount(metaKey(g, day))
    for (const b of LLM_BUCKETS) bucketUsed[b] = readCount(metaKey('bucket:' + b, day))
  }

  function rollDay(reading=false) {
    const today = localDayKey(now())
    if (reading && changes && store.isOpen!==false && !store.isTransaction) {
      const version=changes.get().data_version
      if (version!==observed) {
        observed=version
        loadDay(today)
        return
      }
    }
    if (today !== day) loadDay(today)
  }

  function hydrate() {
    loadDay(localDayKey(now()))
    return usage()
  }

  function checkBudget(gate = 'daily', purpose, minimumCalls = 1) {
    rollDay()
    if (!LLM_GATES.includes(gate)) throw new Error(`未知的预算闸：${gate}（可选：${LLM_GATES.join(' / ')}）`)
    const bucket = bucketOf(purpose)
    if (store) {
      used[gate] = readCount(metaKey(gate, day))
      if (bucket) bucketUsed[bucket] = readCount(metaKey('bucket:' + bucket, day))
    }
    return !shortfall(gate, bucket, minimumCalls)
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
    // 0.7 × 90 在二进制浮点下略小于 63。只在反算份额严格相同时补回这一格。
    const count = Math.floor(s * cap.daily)
    return Math.max(1, (count + 1) / cap.daily === s ? count + 1 : count)
  }
  // 多步任务只核对余量，不预扣尚未发出的步骤。每次调用仍要在同一写事务内重查。
  function shortfall(gate, bucket, minimumCalls) {
    if (!Number.isSafeInteger(minimumCalls) || minimumCalls < 1) throw new RangeError('invalid minimumCalls')
    const limit = currentCaps()[gate]
    const sublimit = gate === 'daily' ? bucketLimit(bucket) : null
    if (used[gate] === null || (bucket && bucketUsed[bucket] === null)) return 'budget_unavailable'
    if (limit && limit - used[gate] < minimumCalls) return 'budget_exceeded'
    if (sublimit !== null && sublimit - bucketUsed[bucket] < minimumCalls) return 'bucket_exceeded'
  }
  // 先在同一写事务内重读并预扣，提交之后才允许调用模型。多个面板共享数据库时也只发一次。
  function reserve(gate, bucket, minimumCalls, aux) {
    rollDay()
    if (!LLM_GATES.includes(gate)) throw new Error('未知的预算闸：' + gate)
    const key = metaKey(gate, day)
    const subkey = bucket && metaKey('bucket:' + bucket, day)
    const auxKey = aux && metaKey('aux:'+aux.kind,day)
    let started = false
    try {
      if (store) {
        store.exec('BEGIN IMMEDIATE')
        started = true
        used[gate] = readCount(key)
        if (bucket) bucketUsed[bucket] = readCount(subkey)
      }
      if (aux) {
        if (store) auxUsed[aux.kind]=readCount(auxKey)
        if (auxUsed[aux.kind]===null) return 'budget_unavailable'
        if (aux.limit-auxUsed[aux.kind]<minimumCalls) return 'aux_budget_exceeded'
      }
      const reason = shortfall(gate, bucket, minimumCalls)
      if (reason) return reason
      if (store) {
        // 只在规范键原值上加一，不能写回合计再与保留的旧账相加。
        const put = store.prepare("INSERT INTO meta (key, value) VALUES (?, '1') ON CONFLICT(key) DO UPDATE SET value = CAST(meta.value AS INTEGER) + 1")
        if (put.run(key).changes !== 1 ||
            (bucket && put.run(subkey).changes !== 1) || (aux && put.run(auxKey).changes !== 1)) return 'budget_unavailable'
        store.exec('COMMIT')
        started = false
      }
      used[gate]++
      if (aux) auxUsed[aux.kind]++
      if (bucket) bucketUsed[bucket]++
    } catch {
      return 'budget_unavailable'
    } finally {
      if (started && store.isTransaction !== false) store.exec('ROLLBACK')
    }
  }

  /**
   * 调一次模型。闸满了就**不调**，返回 ok:false（fail-closed）。
   * @param {string} prompt
   * @param {{ purpose?: string, gate?: 'daily'|'sleep', minimumCalls?: number }} [options]
   */
  async function call(prompt, { purpose = 'chat', gate = bucketOf(purpose) === 'sleep' ? 'sleep' : 'daily',
    signal, timeoutMs, system, responseFormat, includeMeta, minimumCalls = 1 } = {}) {
    if (signal?.aborted) return { ok:false, errorCode:'aborted', reason:'请求已取消', gate, purpose }
    const bucket = bucketOf(purpose)
    const aux = routing?.forPurpose(purpose)
    if (aux) {
      if (!aux.invoke || !aux.connected() || gate !== (aux.kind === 'sleep' ? 'sleep' : 'daily')) {
        return { ok:false, errorCode:'unavailable', reason:'辅助渠道不可用', gate, purpose }
      }
      signal = signal ? AbortSignal.any([signal,aux.signal]) : aux.signal
    }
    const send = aux ? aux.invoke : modelProvider
    const reason = reserve(gate, bucket, minimumCalls, aux)
    if (reason) return { ok:false, errorCode:'budget', reason, gate, purpose, ...(reason==='bucket_exceeded' ? {bucket} : {}) }
    const wantMeta = includeMeta === true
    if (!send) {
      // 哑巴实现：不真调，返回占位（留接口）
      return wantMeta
        ? { ok: true, text: `[LLM占位] ${purpose}`, purpose, gate, finishReason: null, truncated: false }
        : { ok: true, text: `[LLM占位] ${purpose}`, purpose, gate }
    }
    const finish = routing?.begin(purpose,aux)
    const observe = wantMeta && typeof onInputUsage === 'function'
    let sample = null
    // 每次调用单独收集。即使下层忽略取消并迟到返回，也不能直接触发外部计数。
    function captureInputUsage(value) {
      const input = value?.input, cached = value?.cached
      if (Number.isSafeInteger(input) && input>0 && Number.isSafeInteger(cached) && cached>=0 && cached<=input) {
        sample = {input,cached}
      }
    }
    const result = await runProvider({ signal, timeoutMs: timeoutMs ?? 600_000 }, async requestSignal => {
      const raw = await send(prompt, { purpose, gate, system, timeoutMs, signal: requestSignal,
        ...(wantMeta ? { includeMeta: true } : {}),
        ...(observe ? { captureInputUsage } : {}),
        ...(responseFormat && {responseFormat}) })
      const object = raw && typeof raw === 'object'
      const invalid = { ok:false, errorCode:'bad_response' }
      if (object && (!wantMeta || Array.isArray(raw))) return invalid
      const error = object && responseFailure(raw)
      if (error) return error
      const info = object ? finishInfo(raw.finishReason,raw.finish_reason,raw.stop_reason) : finishInfo()
      if (!info || (object && raw.truncated!==undefined && raw.truncated!==info.truncated)) return invalid
      const text = object ? raw.text : raw
      if (text != null && typeof text !== 'string') return invalid
      if (!text?.trim()) {
        return info.truncated ? { ...invalid, ...info } : invalid
      }
      return wantMeta ? { ok:true, text, ...info } : { ok:true, text }
    })
    finish?.(result, result.ok && !signal?.aborted ? sample : null, signal)
    if (aux && (!aux.connected() || signal?.aborted)) return {ok:false, errorCode:'aborted', reason:'请求已取消', gate, purpose}
    if (!result.ok) {
      const clean = wantMeta
        ? result
        : { ok: result.ok, errorCode: result.errorCode, ...(result.status !== undefined ? { status: result.status } : {}) }
      return { ...clean, reason:providerReason(clean), gate, purpose }
    }
    if (observe && !signal?.aborted) {
      try { Promise.resolve(onInputUsage(sample)).catch(()=>{}) } catch { /* 诊断失败不干扰正常回复 */ }
    }
    return { ...result, purpose, gate }
  }

  /** 注入真实模型（null = 退回哑巴实现）。 */
  function useProvider(fn) {
    routing?.clearMain()
    modelProvider = typeof fn === 'function' ? fn : null
    return modelProvider !== null
  }

  function usage() {
    rollDay(true)
    const cap = currentCaps()
    const shares = currentShares()
    const gates = Object.fromEntries(LLM_GATES.map((g) => [g, {
      used: used[g],
      limit: cap[g],
      unlimited: cap[g] === 0,
      remaining: cap[g] === 0 || used[g] === null ? null : Math.max(0, cap[g] - used[g]),
    }]))
    const limited = LLM_GATES.filter((g) => cap[g] > 0)
    return {
      day,
      // 旧字段（面板和历史测试在用）：日常闸的口径
      used: used.daily,
      limit: cap.daily,
      remaining: gates.daily.remaining,
      gates,
      // 分桶用量（bucketShares）：muse/speak 按份额限流，feel/sleep 只计数
      buckets: Object.fromEntries(LLM_BUCKETS.map((b) => [b, {
        used: bucketUsed[b],
        limit: bucketLimit(b),
        capped: CAPPED_BUCKETS.includes(b),
        share: Number(shares[b]) || 0,
      }])),
      // 两个闸里最紧的那个还剩多少（不限的闸不参与）
      tightest: limited.length === 0 || limited.some(g => used[g] === null) ? null : Math.min(...limited.map(g => gates[g].remaining)),
      persisted: store !== null && ![...Object.values(used), ...Object.values(bucketUsed)].includes(null),
    }
  }

  return {
    call, checkBudget, usage, hydrate, useProvider,
    auxUsage() { rollDay(true); return routing?.usage(day,auxUsed) },
    gates: LLM_GATES,
    get limits() { return currentCaps() },
    buckets: LLM_BUCKETS,
    get shares() { return currentShares() },
  }
}
