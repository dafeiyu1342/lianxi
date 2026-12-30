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

import { createHash } from 'node:crypto'
import { createChatProvider, isModelReady, normalizeModelConfig, endpointOk } from './chat.js'
import { ProviderError, runProvider } from './providers.js'
import { getMeta, setMeta } from './store.js'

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
export function createModel({ getConfig, getApiKey, canOmitKey = () => false, llm, fetchFn = fetch, hostLlm, store, now = Date.now } = {}) {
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
    return isModelReady({ config, apiKey: config.chatChannel === 'host' ? null : apiKey(),
      allowKeyless: config.chatChannel !== 'host' && canOmitKey() })
  }

  function current(attempt) {
    if (!attempt || attempt.controller.signal.aborted) return false
    const live = cfg()
    return Object.keys(live).every(key => live[key] === attempt.config[key]) &&
      (live.chatChannel === 'host' || attempt.key === apiKey())
  }

  function connected() { return current(active) }

  const RETRY_MS = 30_000
  const AUTO_PROBE = 'model:auto-probe'
  let lastAuto = null
  let deferred = null
  // 持久化只记墙钟。同一进程回拨时让单调时钟继续走完原来的等待，不重启计时。
  const stamp = () => ({at:now(),steady:performance.now()})
  const cooling = (start,at) => at-start.at < RETRY_MS && performance.now()-start.steady < RETRY_MS

  async function probeChannel(attempt, { signal, timeoutMs }) {
    const { config, key, controller } = attempt
    const p = createChatProvider({ config, apiKey:key, hostLlm, fetchFn,
      allowKeyless: config.chatChannel !== 'host' && canOmitKey() })
    if (!p) {
      const reason = !config.modelEnabled ? '模型开关关着' : !config.chatModel ? '没填模型名'
        : config.chatChannel === 'host' ? '未指定宿主渠道' : !endpointOk(config.chatApiEndpoint) ? '端点不合法' : '没有密钥'
      const code = !config.chatModel ? 'missing_model' : config.chatChannel === 'host' ? 'unavailable'
        : !endpointOk(config.chatApiEndpoint) ? 'invalid_request' : 'missing_credential'
      last = { ok:false, reason, code, ...stamp() }
      return false
    }
    // 探针不占业务预算。旧配置、取消或迟到的探针都不能改变现行状态。
    const pending = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      await p(PROBE_PROMPT, { timeoutMs, signal:pending })
    } catch (error) {
      if (!pending.aborted && current(attempt)) {
        const code = error instanceof ProviderError ? (error.truncated ? 'truncated' : error.errorCode) : 'network'
        last = { ok:false, reason:error instanceof ProviderError ? error.message : '模型连接失败', code, ...stamp() }
      }
      return false
    }
    if (pending.aborted || !current(attempt)) return false
    active = attempt
    // 一条连接上可以并行请求。仅最近发起的有效成功或鉴权失败能更新健康状态。
    let issued=0, settled=0
    llm.useProvider(async (prompt, options = {}) => {
      if (!current(attempt)) throw new ProviderError({errorCode:'aborted'})
      const signal = options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal
      const order=++issued
      const mayUpdate=()=>order>settled && !signal.aborted && active===attempt && current(attempt)
      // 只暂停这条连接的自主消耗。保留用户发起的正常调用，让成功回执能恢复连接状态。
      try {
        const reply = await p(prompt, { ...options, signal })
        if (mayUpdate()) {
          settled=order
          if (last.code === 'auth') last = {ok:true, reason:null, at:now()}
        }
        return reply
      } catch (error) {
        if (error instanceof ProviderError && error.errorCode === 'auth' && mayUpdate()) {
          settled=order
          last = {ok:false, code:'auth', reason:error.message, ...stamp()}
        }
        throw error
      }
    })
    last = {ok:true, reason:null, at:now()}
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

  function disconnect({defer=false}={}) {
    const was = active !== null
    // 引擎宿主提交事务前只能预备断开。撤回配置时，原信号仍然可用。
    if (defer) return disconnect
    deferred = null
    probe?.controller.abort()
    active?.controller.abort()
    active = probe = null
    llm.useProvider(null)
    last = {ok:null, reason:null, at:now(), released:was && last.ok === true}
    return was
  }

  async function ensureConnected(options = {}) {
    if (options.signal?.aborted) return false
    if (connected()) return true
    if (options.startup) {
      const config = getConfig()
      if (!config?.chatAutoConnect || config.engineEnabled === false || config.workModeEnabled || !llm.checkBudget('daily')) return false
    }
    if (probe?.promise && current(probe)) {
      const task = probe.promise
      const result = await runProvider(options, async () => ({ ok:await task }))
      return result.ok
    }
    if (!configured()) return false
    const at = now()
    if (last.ok === false && cooling(last,at)) return false
    // 探针不占业务额度。只在本数据根记最近一次自动尝试，先记再发，超时或中止也退避。
    const c = cfg()
    const route = createHash('sha256').update(JSON.stringify([c.chatChannel, c.chatHostProvider, c.chatApiEndpoint, c.chatModel])).digest('hex')
    const previous = store ? getMeta(store, AUTO_PROBE) : lastAuto?.mark
    // 主人明确断开一次成功的连接后，仍允许本实例立即重连。取消未完成的探针不获豁免。
    if (!last.released && previous?.startsWith(route + ':')) {
      if (lastAuto?.mark !== previous) {
        // 重启保留已经过去的部分。若旧时间在未来，至多等待一个完整窗口。
        const sent = Number(previous.slice(route.length + 1))
        lastAuto = {mark:previous,at:sent,steady:performance.now()-Math.max(0,at-sent)}
      }
      if (cooling(lastAuto,at)) {
        if (options.startup) deferred = lastAuto
        return false
      }
    }
    const mark = route + ':' + at
    if (store) setMeta(store, AUTO_PROBE, mark)
    lastAuto = {mark,at,steady:performance.now()}
    return connect(options)
  }

  // 快速重启不能继承“已连接”。由现有心跳补一次启动探测，不循环重连。
  function resumeAutoConnect() {
    if (!deferred || cooling(deferred,now())) return
    deferred = null
    void ensureConnected({ startup:true }).catch(() => {})
  }

  /** 面板看的：配置够不够、真接上没有、为什么没接上。**不含密钥**。 */
  function status() {
    const c = cfg()
    const ready = configured()
    const up = connected() && last.code !== 'auth'
    return {
      // enabled：配置允许；connected：真调通过；provider：现在实际在用哪个
      enabled: c.modelEnabled,
      configured: ready,
      connected: up,
      ...(active && last.code === 'auth' ? { autoPaused:true } : {}),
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

  return { configured, connected, connect, disconnect, ensureConnected, resumeAutoConnect, status,
    get autoPaused() { return active !== null && last.code === 'auth' },
    get signal() { return active?.controller.signal } }
}
