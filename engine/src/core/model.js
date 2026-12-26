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
  /** 探针的结果（真调通过一次之后才为 true）。 */
  let probed = false
  /** 当前挂着的 provider（没接就是 null）。名字不叫 provider：会遮住 createChatProvider 那个概念，也容易和参数撞。 */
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

  /** 真的接上了吗：本模块挂上了 provider，并且它真调通过一次。 */
  function connected() {
    return active !== null && probed
  }

  /** 接通失败后的重试间隔：密钥错了 / 线路抖了，别每条消息都真调一次探针。 */
  const RETRY_MS = 30_000

  /** 造 provider；配不齐返回 null。 */
  function createProvider() {
    const config = cfg()
    return createChatProvider({ config, hostLlm, fetchFn, apiKey: config.chatChannel === 'host' ? null : apiKey() })
  }

  /**
   * 试接通：造 provider → 真调一次探针 → 通了才挂上。
   * 永不抛错；失败时把 provider 摘掉（宁可不接，也不留一个每句都掉 catch 的假连接）。
   * @returns {Promise<boolean>}
   */
  async function connect({ signal, timeoutMs } = {}) {
    if (signal?.aborted) return false
    probe?.abort()
    const attempt = new AbortController()
    probe = attempt
    if (!configured()) {
      active = null
      probed = false
      llm.useProvider(null)
      const config = cfg()
      const reason = !config.modelEnabled ? '模型开关关着' : !config.chatModel ? '没填模型名'
        : config.chatChannel === 'host' ? '未指定宿主渠道' : !apiKey() ? '没有密钥' : '端点不合法'
      last = { ok:false, reason, at:Date.now() }
      return false
    }
    const p = createProvider()
    if (p === null) {
      active = null
      probed = false
      llm.useProvider(null)
      last = { ok: false, reason: '构造 provider 失败', at: Date.now() }
      return false
    }
    // 探针走 provider 本身（直连），不走 llm.call —— 这样它不会计进任何一本账，
    // 也不会把「接通」这件事记成一次对话。
    let text = null
    try {
      text = await p(PROBE_PROMPT, { timeoutMs, signal: signal ? AbortSignal.any([signal, attempt.signal]) : attempt.signal })
      if (attempt.signal.aborted || signal?.aborted) return false
    } catch (cause) {
      if (attempt.signal.aborted || signal?.aborted) return false
      active = null
      probed = false
      llm.useProvider(null)
      last = { ok: false, reason: String(cause?.message ?? cause).slice(0, 200), at: Date.now() }
      return false
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      active = null
      probed = false
      llm.useProvider(null)
      last = { ok: false, reason: '模型连上了但回了空话', at: Date.now() }
      return false
    }
    active = p
    probed = true
    llm.useProvider(p)
    last = { ok: true, reason: null, at: Date.now() }
    return true
  }

  /** 摘掉（回到规则版）。返回「原来是不是接着的」。 */
  function disconnect() {
    probe?.abort()
    probe = null
    const was = active !== null
    active = null
    probed = false
    llm.useProvider(null)
    last = { ok: null, reason: null, at: Date.now() }
    return was
  }

  /**
   * 惰性接通：已经通了就直接 true；没通就试一次，但失败后 RETRY_MS 内不再试。
   * 这是真实运行时的入口——配好模型后，第一条消息进来由这里自动接通，不用谁手动调 connect()。
   * @returns {Promise<boolean>}
   */
  async function ensureConnected(options) {
    if (connected()) return true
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
      lastAttemptAt: last.at,
    }
  }

  return { configured, connected, connect, disconnect, ensureConnected, status }
}
