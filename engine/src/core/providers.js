// 模型传输入口。上层负责提示词与预算，协议层不自动重投请求。
const reasons = {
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

function failure(error) {
  if (error instanceof ProviderError) {
    const base = failed(error.errorCode, error.status)
    if (error.truncated === true) {
      base.truncated = true
      if (error.finishReason) base.finishReason = error.finishReason
    } else if (error.finishReason) {
      base.finishReason = error.finishReason
    }
    return base
  }
  switch (error?.code ?? error?.name) {
    case 'AUTH': return failed('auth')
    case 'RATE_LIMIT': return failed('rate_limit')
    case 'QUOTA': case 'ACCOUNT_QUOTA': return failed('budget')
    case 'TIMEOUT': case 'ETIMEDOUT': case 'TimeoutError': return failed('timeout')
    case 'ABORTED': case 'AbortError': case 'ABORT_ERR': return failed('aborted')
    default: return failed('network')
  }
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
  if (status === 401 || status === 403) return failed('auth', status)
  if (status === 429) return failed('rate_limit', status)
  if (status === 408 || status === 504) return failed('timeout', status)
  return failed('network', status)
}

async function jsonRequest({ fetchFn = fetch, apiKey, headers }, url, body, signal, protect) {
  if (typeof url !== 'string' || !/^https?:\/\/[^\s]+$/i.test(url) || !URL.canParse(url)) return failed('bad_response')
  const target = new URL(url)
  if (!target.hostname || target.username || target.password || target.search || target.hash) return failed('bad_response')
  const res = await fetchFn(url, {
    method: body ? 'POST' : 'GET', signal, redirect: 'error',
    headers: { ...(body ? { 'content-type': 'application/json' } : { accept: 'application/json' }),
      ...(apiKey ? { authorization: 'Bearer ' + apiKey } : {}), ...headers },
    ...(body ? {body: JSON.stringify(body)} : {}),
  }, protect)
  if (!res?.ok) {
    void res?.body?.cancel?.().catch(() => {})
    return httpFailure(res?.status)
  }
  const raw = await res.text()
  let data
  try { data = JSON.parse(raw) }
  catch { return failed('bad_response') }
  return data?.error != null ? failed('bad_response') : { ok:true, data }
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
const isLengthEnding = (r) => typeof r === 'string' && ['length', 'max_tokens', 'max-tokens', 'max_output_tokens'].includes(r.trim().toLowerCase())
const endings = new Set(['stop','length','max-tokens','content_filter','end_turn','max_tokens','stop_sequence','max_output_tokens'])

const failedEnding = reason => typeof reason === 'string' &&
  /^(?:error|failed|failure|aborted|cancelled|canceled)$/i.test(reason.trim())

function answer(text, input, output, reason, total) {
  if (failedEnding(reason)) return failed('bad_response')
  const usage = { input:tokens(input), output:tokens(output) }
  if (total != null && (tokens(total) == null ||
      (usage.input != null && usage.output != null && usage.input + usage.output !== total))) return failed('bad_response')
  const normalizedReason = typeof reason === 'string' ? reason.trim().toLowerCase() : reason
  if (typeof text !== 'string' || !text.trim()) {
    if (isLengthEnding(reason)) {
      return { ...failed('bad_response'), finishReason: normalizedReason, truncated: true }
    }
    return failed('bad_response')
  }
  return { ok:true, text:text.trim(), usage,
    finishReason: endings.has(normalizedReason) ? normalizedReason : null }
}

async function hostText({ hostLlm, hostProvider, model, messages, maxTokens, temperature }, signal) {
  if (!hostProvider || !hostLlm?.stream) return failed('network')
  const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
  const turns = messages.filter(m => m.role !== 'system').map(m => ({
    role:m.role, content:[{ type:'text', text:m.content }],
  }))
  if (!turns.length) return failed('bad_response')
  const stream = hostLlm.stream({ provider: hostProvider, model, messages: turns, signal,
    ...(system ? { system } : {}), ...(maxTokens != null ? { maxTokens } : {}),
    ...(Number.isFinite(temperature) ? { temperature } : {}) })
  let text = '', complete = '', usage, reason
  for await (const chunk of stream) {
    if (signal.aborted) return failed('aborted')
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    if (chunk.type === 'block-end' && chunk.block?.type === 'text' && typeof chunk.block.text === 'string') complete += chunk.block.text
    if (chunk.type === 'usage') usage = chunk.usage
    if (chunk.type === 'finish') {
      reason = chunk.reason?.kind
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
  return answer(text || complete, input, usage?.outputTokens, reason, usage?.totalTokens)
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
    if (choice?.error != null || [choice?.finish_reason,stop_reason,finish_reason,res.data.status,choice?.status].some(failedEnding)) {
      return failed('bad_response')
    }
    // 同一份用量不能因字段顺序而出现两份互相矛盾的账单。
    if ((usage?.prompt_tokens != null && usage.input_tokens != null && usage.prompt_tokens !== usage.input_tokens) ||
        (usage?.completion_tokens != null && usage.output_tokens != null && usage.completion_tokens !== usage.output_tokens)) {
      return failed('bad_response')
    }
    const text = choice?.message?.content ?? choice?.text ??
      (Array.isArray(content) ? content.find(b => b?.type === 'text' || b?.type == null)?.text : null)
    if (echoedSecret(text, options) || checkFinalHeaders?.(text)) return failed('bad_response')
    const pickReason = (...vals) => vals.find((v) => typeof v === 'string' && v.trim()) ?? null
    return answer(text, usage?.prompt_tokens ?? usage?.input_tokens, usage?.completion_tokens ?? usage?.output_tokens,
      pickReason(choice?.finish_reason, finish_reason, stop_reason), usage?.total_tokens)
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

// 仅幂等的模型目录查询在明确 404 时探测 /v1。共享同一次请求的截止时间。
export function listModels(options) {
  return runProvider(options, async signal => {
    const { provider, hostLlm, hostProvider, endpoint } = options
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
