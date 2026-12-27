// src/core/model.js
// 把真实模型接进大脑 —— 一个薄薄的开关层，夹在 createLLM（哑巴层）和 chat.js（HTTP 客户端）之间。
//
// 为什么要单独一层，而不是在 brain.js 里塞几行：
//   1. **「接上了」这件事必须拿真调通说话**。写死一句 connected:true 是最容易犯的自欺：
//      面板亮着绿灯，实际每一句都掉进 catch。所以 connect() 自己先真调一次，通了才挂上 provider。
//   2. 挂上 / 摘掉要能随手做（面板点一下、配置一改），不该牵扯引擎其余部分。
//   3. 失败要留下**最后一次的原因**，并且不抛：模型连不上是可以接受的常态（线路抖、密钥过期），
//      它不该让整颗脑子停下来——规则版永远在下面兜着。
//
// 密钥只从凭据库来（`secret:main`）：不进 config.json、不进状态帧、不进日志。

import { createChatProvider, isModelReady, normalizeModelConfig } from './chat.js'
import { ProviderError, runProvider } from './providers.js'

/** 接通时探针发的那句话（很短，省额度，也让它答得出来）。 */
const PROBE_PROMPT = '在吗？回一个字就行。'

/**
 * @param {object} input
 * @param {() => object} input.getConfig - 取当前配置（实时读，改了配置下一次就生效，不用重建）
 * @param {() => string|null} input.getApiKey - 读密钥明文（只在这里用，绝不出这个模块）
 * @param {any} input.llm - createLLM() 的实例（有 useProvider / call / usage）
 * @param {Function} [input.fetchFn] - 测试注入的假网络
 * @param {object} [input.hostLlm] - 宿主的流式模型接口
 */
export function createModel({ getConfig, getApiKey, llm, fetchFn = fetch, hostLlm } = {}) {
  /** 最近一次接通的尝试：成功与否、原因、什么时候。 */
  let last = { ok: null, reason: null, at: null }
  // 只有原配置的探针成功后才能挂载，切换过程中停用旧通道。
  let active = null
  let probe = null

  function cfg() {
    try {
      return normalizeModelConfig(getConfig() || {})
    } catch {
      return normalizeModelConfig({})
    }
  }

  function apiKey() {
    try {
      const k = getApiKey()
      return typeof k === 'string' && k.length > 0 ? k : null
    } catch {
      return null
    }
  }

  /** 配置层面够不够：开关、端点、模型名、密钥。 */
  function configured() {
    const config = cfg()
    return isModelReady({ config, apiKey: config.chatChannel === 'host' ? null : apiKey() })
  }

  function current(attempt) {
    if (!attempt || attempt.controller.signal.aborted) return false
    const live = cfg()
    return Object.keys(live).every(key => live[key] === attempt.config[key]) &&
      (live.chatChannel === 'host' || attempt.key === apiKey())
  }

  function connected() { return current(active) }

  const RETRY_MS = 30_000

  async function probeChannel(attempt, { signal, timeoutMs }) {
    const { config, key, controller } = attempt
    const p = createChatProvider({ config, apiKey:key, hostLlm, fetchFn })
    if (!p) {
      const reason = !config.modelEnabled ? '模型开关关着' : !config.chatModel ? '没填模型名'
        : config.chatChannel === 'host' ? '未指定宿主渠道' : !key ? '没有密钥' : '端点不合法'
      const code = !config.chatModel ? 'missing_model' : config.chatChannel === 'host' ? 'unavailable'
        : !key ? 'missing_credential' : 'invalid_request'
      last = { ok:false, reason, code, at:Date.now() }
      return false
    }
    // 探针不占业务预算。旧配置、取消或迟到的探针都不能改变现行状态。
    const pending = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      await p(PROBE_PROMPT, { timeoutMs, signal:pending })
    } catch (error) {
      if (!pending.aborted && current(attempt)) {
        const code = error instanceof ProviderError ? (error.truncated ? 'truncated' : error.errorCode) : 'network'
        last = { ok:false, reason:error instanceof ProviderError ? error.message : '模型连接失败', code, at:Date.now() }
      }
      return false
    }
    if (pending.aborted || !current(attempt)) return false
    active = attempt
    llm.useProvider((prompt, options = {}) => {
      if (!current(attempt)) throw new ProviderError({errorCode:'aborted'})
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
      return p(prompt, { ...options, signal })
    })
    last = {ok:true, reason:null, at:Date.now()}
    return true
  }

  async function connect(options = {}) {
    disconnect()
    if (options.signal?.aborted) return false
    const config = cfg()
    const attempt = { config, key:config.chatChannel === 'host' ? null : apiKey(), controller:new AbortController() }
    probe = attempt
    try {
      attempt.promise = probeChannel(attempt, options)
      return await attempt.promise
    } finally {
      if (probe === attempt) probe = null
    }
  }

  function disconnect() {
    const was = active !== null
    probe?.controller.abort()
    active?.controller.abort()
    active = probe = null
    llm.useProvider(null)
    last = {ok:null, reason:null, at:Date.now()}
    return was
  }

  async function ensureConnected(options = {}) {
    if (options.signal?.aborted) return false
    if (connected()) return true
    if (probe?.promise && current(probe)) {
      const task = probe.promise
      const result = await runProvider(options, async () => ({ ok:await task }))
      return result.ok
    }
    if (!configured()) return false
    if (last.ok === false && last.at !== null && Date.now() - last.at < RETRY_MS) return false
    return connect(options)
  }

  /** 面板看的：配置够不够、真接上没有、为什么没接上。**不含密钥**。 */
  function status() {
    const c = cfg()
    const ready = configured()
    const up = connected()
    return {
      // enabled：配置允许；connected：真调通过；provider：现在实际在用哪个
      enabled: c.modelEnabled,
      configured: ready,
      connected: up,
      provider: up ? 'model' : 'rules',
      endpoint: c.chatApiEndpoint || '（默认）',
      model: c.chatModel || null,
      timeoutMs: c.modelTimeoutMs,
      maxTokens: c.modelMaxTokens,
      temperature: c.modelTemperature,
      lastError: last.ok === false ? last.reason : null,
      ...(last.ok === false ? { lastErrorCode:last.code } : {}),
      lastAttemptAt: last.at,
    }
  }

  return { configured, connected, connect, disconnect, ensureConnected, status, get signal() { return active?.controller.signal } }
}
