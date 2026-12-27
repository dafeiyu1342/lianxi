// src/core/chat.js
// 真实模型接入 —— OpenAI 兼容的 /chat/completions 客户端。
//
// 为什么是「OpenAI 兼容」而不是绑某一家：这台机器上换过好几次供应商（codekey / opencode / 百炼 / 自建网关），
// 它们都认 `/chat/completions` + `Authorization: Bearer`。绑死一家，下次换人就得改代码。
//
// 三条规矩（和 tools.js 里画图 / 搜索一致）：
//   1. **不连网地失败**：配不齐（开关关 / 没密钥 / 没模型名）就返回 null，上层退回哑巴实现，
//      绝不「假装接了模型」——`status().model.connected` 是拿真实调用数说话，不是拿配置说话。
//   2. **超时必须真的断开**：从发出请求到读完响应都受时限约束，不靠供应商自己守时。
//   3. **不流式**：流式在中间链路上会被掐（会话里那次 50 万 token 的 idle timeout 就是这么断的）。
//      这里一次要一小段文本，等完整响应更稳。
//
// 密钥只从凭据库来（secret:main），不进 config.json、不进日志、不进状态帧。

import { generateText, ProviderError, providerReason } from './providers.js'

/** 默认端点：留空时用它。换供应商改配置，不改代码。 */
export const DEFAULT_CHAT_ENDPOINT = 'https://api.modelgo.ai/v1'

/** 取值边界（超出就夹回来，不报错——配置面板传什么都不该把引擎弄坏）。 */
export const MODEL_BOUNDS = {
  timeoutMs: { default: 60_000, min: 1_000, max: 600_000 },
  maxTokens: { default: 800, min: 16, max: 32_000 },
  temperature: { default: null, min: 0, max: 2 },   // null = 不发，交给模型默认
}

/** 模型配置项（DEFAULT_CONFIG 里也登记一份；这里给校验用）。 */
export const MODEL_KEYS = ['modelEnabled', 'chatApiEndpoint', 'chatModel', 'modelTimeoutMs', 'modelMaxTokens', 'modelTemperature']

function intIn(value, { default: d, min, max }) {
  const n = Number(value)
  // 不是数字 / 负数 / Infinity 一律回默认（负数不是一个「太小的超时」，是坏值）
  if (!Number.isFinite(n) || n < 0) return d
  return Math.min(max, Math.max(min, Math.round(n)))
}

function boolOr(value, d) {
  return typeof value === 'boolean' ? value : d
}

function endpointOk(value) {
  if (value === '' || value === undefined || value === null) return true        // 留空 = 用默认
  if (typeof value !== 'string' || value.length > 300) return false
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return false
  return true
}

/**
 * 把一份配置里的模型项收拾干净：缺的补默认、坏的夹回边界、不认识的键丢掉。
 * 只返回模型相关的键，不动别的配置。
 */
export function normalizeModelConfig(raw = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  // 端点：合法的收下（去空白），不合法的**原样留着**——不偷偷换成默认。
  // 偷偷换掉的话，面板上填了个 ftp:// 的地址，状态会说「已接上」，而请求其实打到了别处。
  const endpoint = typeof src.chatApiEndpoint === 'string' ? src.chatApiEndpoint.trim() : (src.chatApiEndpoint === undefined || src.chatApiEndpoint === null ? '' : String(src.chatApiEndpoint))
  const model = typeof src.chatModel === 'string' ? src.chatModel.trim().slice(0, 100).replace(/[\r\n]/g, '') : ''
  return {
    modelEnabled: boolOr(src.modelEnabled, true),
    chatApiEndpoint: endpoint,
    chatChannel: src.chatChannel === 'host' ? 'host' : 'custom',
    chatHostProvider: typeof src.chatHostProvider === 'string' ? src.chatHostProvider.trim() : '',
    chatModel: model,
    modelTimeoutMs: intIn(src.modelTimeoutMs, MODEL_BOUNDS.timeoutMs),
    modelMaxTokens: intIn(src.modelMaxTokens, MODEL_BOUNDS.maxTokens),
    modelTemperature: (() => {
      // null / undefined / 空串 = 不发 temperature（交给模型默认）。
      // 为什么默认不发：claude-sonnet-5.5 这类新模型把 temperature 弃用了，发了直接 400。
      if (src.modelTemperature === null || src.modelTemperature === undefined || src.modelTemperature === '') return null
      const n = Number(src.modelTemperature)
      if (!Number.isFinite(n)) return null
      return Math.min(MODEL_BOUNDS.temperature.max, Math.max(MODEL_BOUNDS.temperature.min, Math.round(n * 100) / 100))
    })(),
  }
}

/** 端点 + /chat/completions（尾部斜杠不拼成双斜杠）。 */
export function chatUrl(endpoint) {
  const base = String(endpoint || DEFAULT_CHAT_ENDPOINT).trim() || DEFAULT_CHAT_ENDPOINT
  return `${base.replace(/\/+$/, '')}/chat/completions`
}

/**
 * 配好了吗：开关开着、端点合法、有模型名、有密钥。缺一样都不算。
 * @param {{ config?: object, apiKey?: string|null }} input
 */
export function isModelReady({ config = {}, apiKey = null } = {}) {
  const c = normalizeModelConfig(config)
  if (!c.modelEnabled) return false
  if (!c.chatModel) return false
  if (c.chatChannel === 'host') return !!c.chatHostProvider
  if (!endpointOk(c.chatApiEndpoint)) return false
  return typeof apiKey === 'string' && apiKey.length > 0
}

// 仅逐条显式登记原厂/权重侧已核实为纯非思考的不可变固定日期快照精确 ID（区分大小写、零笛卡尔积）；
// 第三方托管如出现路由变更或截断，由 createChatProvider 单实例自愈回退至完整 modelMaxTokens。
const NON_REASONING_SNAPSHOTS = new Set([
  // Qwen 官方 2507 纯非思考固定快照（API 与 HuggingFace 精确 ID）
  'qwen3-4b-instruct-2507',
  'qwen3-30b-a3b-instruct-2507',
  'qwen3-235b-a22b-instruct-2507',
  'Qwen/Qwen3-4B-Instruct-2507',
  'Qwen/Qwen3-30B-A3B-Instruct-2507',
  'Qwen/Qwen3-235B-A22B-Instruct-2507',
  // 智谱官方固定日期非思考快照
  'glm-4-flash-250414',
  'glm-4-air-250414',
  // DeepSeek-V3-0324 官方 HF 与 OpenRouter 精确快照 ID
  'deepseek-ai/DeepSeek-V3-0324',
  'deepseek/deepseek-chat-v3-0324',
])

const isKnownNonReasoningModel = (m) => typeof m === 'string' && NON_REASONING_SNAPSHOTS.has(m)

// 保持字符串调用接口。系统提示及用户文本由业务方提供，原样交给协议层。
export async function chatComplete(cfg, prompt, { fetchFn = fetch, hostLlm, signal, timeoutMs, purpose, responseFormat, maxTokens } = {}) {
  const c = normalizeModelConfig(cfg)
  if (c.chatChannel !== 'host' && !endpointOk(c.chatApiEndpoint)) {
    return { ok:false, errorCode:'bad_response', reason:'端点必须是合法的 http(s) 地址' }
  }
  if (!c.chatModel) return { ok:false, errorCode:'bad_response', reason:'没填模型名' }
  const messages = []
  if (typeof cfg.system === 'string' && cfg.system.trim()) messages.push({role:'system', content:cfg.system})
  messages.push({role:'user', content:String(prompt)})
  const rawModel = typeof cfg?.chatModel === 'string' ? cfg.chatModel.trim() : ''
  const effectiveMaxTokens = (rawModel === c.chatModel && isKnownNonReasoningModel(rawModel) && Number.isFinite(maxTokens) && maxTokens > 0)
    ? Math.min(c.modelMaxTokens, Math.max(16, Math.round(maxTokens)))
    : c.modelMaxTokens
  const result = await generateText({
    provider: c.chatChannel === 'host' ? 'host' : 'openai-compatible', hostLlm, hostProvider: c.chatHostProvider,
    endpoint: c.chatApiEndpoint || DEFAULT_CHAT_ENDPOINT, apiKey: cfg.apiKey, model: c.chatModel, messages,
    maxTokens: effectiveMaxTokens, temperature: c.modelTemperature, fetchFn, signal, purpose, responseFormat,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(c.modelTimeoutMs, timeoutMs) : c.modelTimeoutMs,
  })
  return result.ok
    ? { ok:true, text:result.text, finishReason:result.finishReason ?? null }
    : { ...result, reason:providerReason(result) }
}

/**
 * 造一个 provider 交给 createLLM().useProvider()。
 * 没配好返回 null（调用方据此**不挂**，保持哑巴实现——不假装接了模型）。
 *
 * provider 调不通时抛出仅含短码和 HTTP 状态的异常，供 llm.call 转换。
 *
 * @param {{ config?: object, apiKey?: string|null, fetchFn?: Function, hostLlm?: object }} input
 * @returns {null | ((prompt: string, opts?: object) => Promise<string | { text: string, finishReason: string|null }>)}
 */
export function createChatProvider({ config = {}, apiKey = null, fetchFn = fetch, hostLlm } = {}) {
  if (!isModelReady({ config, apiKey })) return null
  const cfg = normalizeModelConfig(config)
  const rawModelUnchanged = typeof config?.chatModel === 'string' && config.chatModel.trim() === cfg.chatModel
  const base = { ...cfg, apiKey }
  let capDisabled = false
  let truncStreak = 0
  return async function provider(prompt, opts = {}) {
    const { system, purpose, signal, timeoutMs, responseFormat, maxTokens, includeMeta } = opts
    const canCap = rawModelUnchanged && !capDisabled
    const effectiveOpt = canCap ? maxTokens : undefined
    const wasCapped = canCap && isKnownNonReasoningModel(cfg.chatModel) && Number.isFinite(maxTokens) && maxTokens > 0 && Math.max(16, Math.round(maxTokens)) < cfg.modelMaxTokens
    const r = await chatComplete({ ...base, system }, prompt, { fetchFn, hostLlm, purpose, signal, timeoutMs, responseFormat, maxTokens: effectiveOpt })
    if (wasCapped) {
      const fr = typeof r.finishReason === 'string' ? r.finishReason.trim().toLowerCase() : ''
      const lenHit = r.truncated === true || fr === 'length' || fr === 'max_tokens' || fr === 'max-tokens' || fr === 'max_output_tokens'
      if (!r.ok && r.truncated === true) {
        capDisabled = true
      } else if (r.ok && lenHit) {
        if (++truncStreak >= 2) capDisabled = true
      } else if (r.ok) {
        truncStreak = 0
      }
    }
    if (!r.ok) throw new ProviderError(r)
    return includeMeta === true ? { text: r.text, finishReason: r.finishReason ?? null } : r.text
  }
}
