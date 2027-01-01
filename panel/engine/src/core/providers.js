// 模型传输入口。上层负责提示词与预算，协议层不自动重投请求。
import { randomUUID } from 'node:crypto'

const reasons = {
  missing_credential: '渠道缺少凭据', unavailable: '渠道或模型不可用',
  invalid_request: '模型请求参数无效', empty_response: '模型没有返回正文',
  timeout: '模型请求超时', aborted: '模型请求已取消', auth: '模型鉴权失败',
  rate_limit: '模型限流', budget: '模型额度不足', bad_response: '模型响应格式无效', network: '模型连接失败',
}
const failed = (errorCode, status) => ({ ok: false, errorCode: Object.hasOwn(reasons, errorCode) ? errorCode : 'network',
  ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}) })

export function providerReason({ errorCode, status }) {
  const label = reasons[errorCode]
  return status ? 'HTTP ' + status + ' ' + label : label
}

// 兼容此前向调用者抛异常的字符串 provider 和 cloudEmbed。不挂载原始错误。
export class ProviderError extends Error {
  constructor(result) {
    super(providerReason(result))
    this.errorCode = result.errorCode
    this.status = result.status
    this.finishReason = result.finishReason ?? null
    this.truncated = result.truncated === true
  }
}

function failure(error, fallback = 'network') {
  if (error instanceof ProviderError) {
    const base = failed(error.errorCode, error.status)
    if (base.errorCode === 'bad_response' && base.status === undefined && error.truncated === true) {
      const info = finishInfo(error.finishReason)
      if (info?.truncated) Object.assign(base, info)
    }
    return base
  }
  // 兼容网关可能用 200 包装错误。只识别确定的机器码，不检查或回显 message。
  const raw = error?.code ?? error?.type ?? error?.name
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : raw
  switch (code) {
    case 'MISSING_CREDENTIAL': return failed('missing_credential')
    case 'NO_ADAPTER': case 'UNKNOWN_MODEL': return failed('unavailable')
    case 'INVALID_CONFIG': case 'INVALID_REQUEST': case 'UNSUPPORTED_OPTION':
    case 'UNSUPPORTED_CONTENT': return failed('invalid_request')
    case 'EMPTY_RESPONSE': return failed('empty_response')
    case 'AUTH': case 'INVALID_CREDENTIAL': case 'INVALID_API_KEY':
    case 'ACCOUNT_TOKEN_INVALID': case 'ACCOUNT_SIGN_IN_REQUIRED': return failed('auth')
    case 'RATE_LIMIT': case 'RATE_LIMIT_EXCEEDED': case 'RATE_LIMIT_ERROR': return failed('rate_limit')
    case 'BUDGET': case 'QUOTA': case 'ACCOUNT_QUOTA': case 'INSUFFICIENT_QUOTA': return failed('budget')
    case 'TIMEOUT': case 'ETIMEDOUT': case 'TIMEOUTERROR': return failed('timeout')
    case 'ABORTED': case 'ABORTERROR': case 'ABORT_ERR': return failed('aborted')
    case 'CONTENT_REFUSED': case 'MALFORMED_RESPONSE': return failed('bad_response')
  }
  for (const value of [error?.status, code]) {
    if (typeof value !== 'string' && typeof value !== 'number') continue
    const status = /^(?:HTTP_)?(401|402|403|408|429|504)$/.exec(value)
    if (status) return httpFailure(Number(status[1]))
  }
  return failed(fallback)
}

// 同一时限覆盖首包、读响应、宿主流或本地推理。忽略 signal 的实现也不能卡住调用者。
export async function runProvider({ signal, timeoutMs = 60_000 }, request) {
  if (signal?.aborted) return failed('aborted')
  const controller = new AbortController()
  let stop
  const cancelled = new Promise(resolve => { stop = resolve })
  function abort() {
    stop(failed('aborted'))
    controller.abort()
  }
  signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => {
    stop(failed('timeout'))
    controller.abort()
  }, timeoutMs)
  try {
    return await Promise.race([request(controller.signal), cancelled])
  } catch (error) {
    return failure(error)
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

function httpFailure(status) {
  if (status === 400 || status === 422) return failed('invalid_request', status)
  if (status === 401 || status === 403) return failed('auth', status)
  if (status === 402) return failed('budget', status)
  if (status === 429) return failed('rate_limit', status)
  if (status === 408 || status === 504) return failed('timeout', status)
  return failed('network', status)
}

async function jsonRequest({ fetchFn = fetch, apiKey, headers }, url, body, signal, protect, query) {
  if (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(url) || !URL.canParse(url)) return failed('bad_response')
  const target = new URL(url)
  if (!target.hostname || target.username || target.password || target.search || target.hash) return failed('bad_response')
  if (query) url += '?' + new URLSearchParams(query)
  const res = await fetchFn(url, {
    method: body ? 'POST' : 'GET', signal, redirect: 'error',
    headers: { ...(body ? { 'content-type': 'application/json' } : { accept: 'application/json' }),
      ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}), ...headers },
    ...(body ? {body: JSON.stringify(body)} : {}),
  }, protect)
  if (!res?.ok || res.redirected || res.status >= 300) {
    void res?.body?.cancel?.().catch(() => {})
    return httpFailure(res?.status)
  }
  const raw = await res.text()
  let data
  try { data = JSON.parse(raw) }
  catch { return failed('bad_response') }
  return data?.error != null ? failure(data.error,'bad_response') : { ok:true, data }
}

// 只检查将要交给调用者的字段，服务把认证值回显为普通文本也不能穿过边界。
export function echoedSecret(text, { apiKey, headers }) {
  if (typeof text !== 'string') return false
  if (apiKey && text.includes(apiKey)) return true
  return Object.entries(headers ?? {}).some(([name, value]) => {
    if (typeof value !== 'string' || /^(content-type|accept)$/i.test(name)) return false
    const key = value.replace(/^(?:Bearer|Basic|Token)\s+/i, '').trim()
    if (!key || !text.includes(key)) return false
    // 非标准名称也可能承载凭据。只豁免短版本号作为正文子串的情况。
    const version = /^(?:x-)?(?:api-)?(?:revision|version)$/i.test(name) && /^v?[0-9.]{1,7}$/i.test(key)
    return !version || text.trim() === key
  })
}

const tokens = n => Number.isSafeInteger(n) && n >= 0 ? n : null
// DSH 推理用量已计入输出，不能重复加总，明确超出也不能按正常截断再发一次。
const validReasoning = (value,output) => value === undefined || (tokens(value)!==null && (output==null || value<=output))

// DSH 的 inputTokens、cacheReadTokens 和 cacheWriteTokens 互斥。未报告读取量不等于零命中。
export function hostInputUsage(usage) {
  if (!usage || typeof usage !== 'object' || !Object.hasOwn(usage,'cacheReadTokens')) return null
  const {inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalTokens,reasoningTokens} = usage
  if ([inputTokens,outputTokens,cacheReadTokens].some(n=>tokens(n)===null)) return null
  if ([cacheWriteTokens,totalTokens].some(n=>n!==undefined && tokens(n)===null) || !validReasoning(reasoningTokens,outputTokens)) return null
  const known = inputTokens + cacheReadTokens
  // 未给写入数时只认可精确总数减输出，不把缺失的写入桶填成 0。
  if (cacheWriteTokens === undefined && totalTokens === undefined) return null
  const input = cacheWriteTokens === undefined ? totalTokens - outputTokens : known + cacheWriteTokens
  if (input <= 0 || input < known || !Number.isSafeInteger(input + outputTokens)) return null
  if (totalTokens !== undefined && input + outputTokens !== totalTokens) return null
  return {input,cached:cacheReadTokens}
}

const lengthEndings = new Set(['length','max_tokens','max-tokens','max_output_tokens'])
const normalEndings = new Set(['stop','end_turn','stop_sequence'])
const failedEnding = reason => typeof reason === 'string' &&
  /^(?:error|failed|failure|aborted|cancelled|canceled|incomplete|content[_-]filter|refusal|refused|tool[_-]calls|tool_use|function_call)$/i.test(reason.trim())

export function responseFailure(value) {
  if (value?.error != null) return failure(value.error,'bad_response')
  if (value?.ok === false || value?.errorCode != null) {
    return failure({code:value.errorCode ?? value.code,status:value.status},'bad_response')
  }
  if (value?.refusal || failedEnding(value?.status)) return failed('bad_response')
}

// 纯文本业务不能消费拒绝或工具调用前的片段。矛盾的结束标记不能触发付费重试。
export function finishInfo(...values) {
  let finishReason = null
  for (const value of values) {
    if (value == null) continue
    if (typeof value !== 'string' || failedEnding(value)) return null
    const reason = value.trim().toLowerCase()
    if (!normalEndings.has(reason) && !lengthEndings.has(reason)) continue
    if (finishReason && lengthEndings.has(reason) !== lengthEndings.has(finishReason)) return null
    finishReason ??= reason
  }
  return { finishReason, truncated:lengthEndings.has(finishReason) }
}

function answer(text, input, output, total, ...endings) {
  const info = finishInfo(...endings)
  if (!info || [input,output,total].some(n=>n!=null && tokens(n)===null)) return failed('bad_response')
  const usage = { input:tokens(input), output:tokens(output) }
  if (total != null && (input > total || output > total ||
      (usage.input != null && usage.output != null && usage.input + usage.output !== total))) return failed('bad_response')
  if (text != null && typeof text !== 'string') return failed('bad_response')
  if (!text?.trim()) {
    return info.truncated ? { ...failed('bad_response'), ...info } : failed('bad_response')
  }
  return { ok:true, text:text.trim(), usage, finishReason:info.finishReason }
}

async function hostText({ hostLlm, hostProvider, model, messages, maxTokens, temperature, captureInputUsage }, signal) {
  if (!hostProvider || !hostLlm?.stream) return failed('network')
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
  const turns = []
  for (const m of messages) {
    if (m.role==='system') continue
    const turn={role:m.role,content:[{type:'text',text:m.content}]}
    if (m.role==='assistant') {
      // DSH 用原来的渠道和型号识别历史答复。只传来源，不复制适配器专用重放数据。
      const source=m.source
      if (source?.kind!=='model' || ![source.provider,source.model].every(v=>typeof v==='string' && v.trim())) {
        return failed('invalid_request')
      }
      turn.source={kind:'model',provider:source.provider,model:source.model}
    }
    turns.push(turn)
  }
  if (!turns.length) return failed('bad_response')
  // 独立探针与后台任务各用一次性会话。由 DSH 适配器处理路由，不传真人窗口号。
  const stream = hostLlm.stream({ provider: hostProvider, model, messages: turns, signal, sessionId:randomUUID(),
    ...(system ? { system } : {}), ...(maxTokens != null ? { maxTokens } : {}),
    ...(Number.isFinite(temperature) ? { temperature } : {}) })
  const blocks = new Map()
  let next = 0, usage, reason
  for await (const chunk of stream) {
    if (signal.aborted) return failed('aborted')
    if (reason !== undefined) return failed('bad_response')
    // 与 DSH BlockAssembler 对齐：按首次出现顺序收集，闭合块优先于增量。
    if (chunk.type === 'text-delta' || (chunk.type === 'block-start' && chunk.blockType === 'text') ||
        (chunk.type === 'block-end' && chunk.block?.type === 'text')) {
      const index = chunk.index ?? next
      if (!blocks.has(index)) blocks.set(index,{text:'',closed:false})
      const block = blocks.get(index)
      if (block.closed) continue
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') block.text += chunk.text
      if (chunk.type === 'block-end') {
        if (typeof chunk.block.text !== 'string') return failed('bad_response')
        block.text = chunk.block.text
        block.closed = true
        if (chunk.index === undefined) next++
      }
    }
    if (chunk.type === 'usage') usage = chunk.usage
    if (chunk.type === 'finish') {
      reason = typeof chunk.reason === 'string' ? chunk.reason : chunk.reason?.kind
      if (typeof reason !== 'string' || !reason.trim()) return failed('bad_response')
      if (reason === 'aborted') return failed('aborted')
      if (reason === 'error') return failure(chunk.reason.failure)
    }
  }
  // DSH TokenUsage 的 inputTokens 仅计未缓存输入；HTTP 的 prompt_tokens 已含缓存。
  let input = usage?.inputTokens
  for (const cached of [usage?.cacheReadTokens, usage?.cacheWriteTokens]) {
    if (cached === undefined) continue
    if (tokens(input) === null || tokens(cached) === null || !Number.isSafeInteger(input + cached)) {
      return failed('bad_response')
    }
    input += cached
  }
  // 输出缺报时，合计减已知输入只是上界，不能拿来填补缺失的统计。
  const ceiling = usage?.outputTokens ?? (input!=null && usage?.totalTokens!=null ? usage.totalTokens-input : usage?.totalTokens)
  if (!validReasoning(usage?.reasoningTokens,ceiling)) return failed('bad_response')
  const text = Array.from(blocks.values(),block=>block.text).join('')
  const sample = hostInputUsage(usage)
  const result = answer(text, sample ? sample.input : input, usage?.outputTokens, usage?.totalTokens, reason)
  if (result.ok) captureInputUsage?.(sample)
  return result
}

export function generateText(options) {
  return runProvider(options, async signal => {
    const { provider = 'openai-compatible', model, messages, maxTokens, temperature } = options
    if (!model || !Array.isArray(messages) || !messages.length) return failed('bad_response')
    if (provider === 'host') return hostText(options, signal)
    if (provider !== 'openai-compatible' || typeof options.endpoint !== 'string') return failed('bad_response')
    const url = options.endpoint.replace(/\/+$/, '').replace(/\/(models|chat\/completions)$/i, '') + '/chat/completions'
    // 面板在最底层合并自定义头。只接收检查函数，不把凭据写进响应对象。
    let checkFinalHeaders
    const res = await jsonRequest(options, url, { model, messages, max_tokens:maxTokens,
      ...(options.responseFormat && {response_format:options.responseFormat}),
      ...(Number.isFinite(temperature) ? { temperature } : {}) }, signal, check => { checkFinalHeaders = check })
    if (!res.ok) return res
    if (!res.data || typeof res.data !== 'object') return failed('bad_response')
    const { choices, usage, content, stop_reason, finish_reason } = res.data
    const choice = Array.isArray(choices) ? choices[0] : null
    const error = responseFailure(res.data) || responseFailure(choice) || responseFailure(choice?.message)
    if (error) return error
    if (Array.isArray(content) && content.some(block=>failedEnding(block?.type))) return failed('bad_response')
    // 同一份用量不能因字段顺序而出现两份互相矛盾的账单。
    if ((usage?.prompt_tokens != null && usage.input_tokens != null && usage.prompt_tokens !== usage.input_tokens) ||
        (usage?.completion_tokens != null && usage.output_tokens != null && usage.completion_tokens !== usage.output_tokens)) {
      return failed('bad_response')
    }
    const input = usage?.prompt_tokens ?? usage?.input_tokens
    const output = usage?.completion_tokens ?? usage?.output_tokens
    const reasoning = usage?.completion_tokens_details?.reasoning_tokens
    const detail = usage?.prompt_tokens_details?.cached_tokens
    const hit = usage?.prompt_cache_hit_tokens ?? detail
    const miss = usage?.prompt_cache_miss_tokens
    if (detail != null && detail !== hit) return failed('bad_response')
    if (reasoning != null && (tokens(reasoning) === null || (output != null && reasoning > output))) return failed('bad_response')
    const parts = [hit,miss].filter(n => n != null)
    if (parts.some(n => tokens(n) === null)) return failed('bad_response')
    const accounted = parts.reduce((sum,n) => sum + n, 0)
    if (input != null && (accounted > input || (parts.length === 2 && accounted !== input))) return failed('bad_response')
    // 缺少某些合计时，已知分项仍是下限。只用来排除矛盾，不把缺失的用量补成零。
    const minimum = [input ?? accounted, output ?? reasoning].filter(n => n != null).reduce((sum,n) => sum + n, 0)
    if (usage?.total_tokens != null && minimum > usage.total_tokens) return failed('bad_response')
    const text = choice?.message?.content ?? choice?.text ??
      (Array.isArray(content) ? content.find(b => b?.type === 'text' || b?.type == null)?.text : null)
    if (echoedSecret(text, options) || checkFinalHeaders?.(text)) return failed('bad_response')
    const result = answer(text, input, output, usage?.total_tokens, choice?.finish_reason, finish_reason, stop_reason)
    // HTTP 总输入已含命中；没有明确 prompt_tokens 或命中数时不能以总数或未命中数反推。
    if (result.ok && options.captureInputUsage && usage?.prompt_tokens > 0 && hit != null) {
      options.captureInputUsage({input:usage.prompt_tokens,cached:hit})
    }
    return result
  })
}

export function embed(options) {
  return runProvider(options, async signal => {
    const { provider = 'openai-compatible', input, model, dimensions, encode } = options
    if (!Array.isArray(input) || !input.length) return failed('bad_response')
    let vectors
    if (provider === 'local') vectors = await encode(input, signal)
    else {
      if (provider !== 'openai-compatible' || !model) return failed('bad_response')
      if (!options.apiKey) return failed('auth')
      const url = options.endpoint.replace(/\/+$/, '').replace(/\/embeddings$/i,'') + '/embeddings'
      const res = await jsonRequest(options, url, { model, input, ...(dimensions == null ? {} : { dimensions }) }, signal)
      if (!res.ok) return res
      const data = res.data?.data
      if (!Array.isArray(data) || data.length !== input.length) return failed('bad_response')
      vectors = Array.from({ length: input.length })
      for (const [pos, item] of data.entries()) {
        const i = item?.index === undefined ? pos : item.index
        if (!Number.isInteger(i) || i < 0 || i >= data.length || vectors[i]) return failed('bad_response')
        vectors[i] = item?.embedding
      }
    }
    if (!Array.isArray(vectors) || vectors.length !== input.length ||
      !vectors.every(v => Array.isArray(v) && v.length > 0 && v.length === vectors[0].length && v.every(Number.isFinite))) {
      return failed('bad_response')
    }
    return { ok:true, vectors }
  })
}

function modelDirectory(list, endpoint, options) {
  if (!Array.isArray(list)) return failed('bad_response')
  const models = new Map()
  for (const item of list) {
    const raw = typeof item === 'string' ? item : item?.id ?? item?.name ?? item?.model
    if (typeof raw !== 'string' || !raw.trim()) continue
    const id = raw.trim()
    const label = item?.display_name ?? item?.displayName ?? item?.name
    const name = typeof label === 'string' && label.trim() ? label.trim() : id
    if (echoedSecret(id, options) || echoedSecret(name, options)) return failed('bad_response')
    if (!models.has(id)) models.set(id, { id, name })
  }
  return models.size ? { ok:true, models:[...models.values()], endpoint } : failed('bad_response')
}

// 百炼按能力筛图像生成模型。只向原地址翻页，响应里的地址与其他元数据不进入下一次请求。
async function imageDirectory(options, signal) {
  const rows = []
  for (let page = 1; page <= 10; page++) {
    signal.throwIfAborted()
    const result = await jsonRequest(options, options.endpoint + '/api/v1/models', null, signal, undefined,
      { capabilities:'IG', page_size:'100', page_no:String(page) })
    if (!result.ok) return result
    const output = result.data?.output
    if (result.data?.code || !Array.isArray(output?.models) || !output.models.length ||
        (output.page_no != null && output.page_no !== page)) return failed('bad_response')
    for (const item of output.models) {
      if (typeof item?.model !== 'string' || !item.model.trim()) return failed('bad_response')
      rows.push({id:item.model, name:item.name})
    }
    if (!Number.isSafeInteger(output.total) || output.total <= rows.length) break
  }
  return modelDirectory(rows, options.endpoint, options)
}

// 仅幂等的模型目录查询在明确 404 时探测 /v1。共享同一次请求的截止时间。
export function listModels(options) {
  return runProvider(options, async signal => {
    const { provider, hostLlm, hostProvider, endpoint } = options
    if (provider === 'dashscope-image') return imageDirectory(options, signal)
    if (provider === 'host') {
      if (!hostProvider || !hostLlm?.listModels) return failed('network')
      const models = await hostLlm.listModels(hostProvider)
      return modelDirectory(models, 'host:' + hostProvider, options)
    }
    if (provider && provider !== 'openai-compatible') return failed('bad_response')
    let base = endpoint
    let res = await jsonRequest(options, base + '/models', null, signal)
    if (res.status === 404 && !/\/v\d+$/i.test(base) && !signal.aborted) {
      base += '/v1'
      res = await jsonRequest(options, base + '/models', null, signal)
    }
    if (!res.ok) return res
    const models = res.data?.data ?? res.data?.models ?? res.data
    return modelDirectory(models, base, options)
  })
}
