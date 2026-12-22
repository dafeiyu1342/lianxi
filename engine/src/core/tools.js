// src/core/tools.js
// 工具适配层 —— 画图 + 搜索（可接 API，空则降级）。
//
// 画图：两种协议，由 cfg.protocol 选（默认 openai）：
//   openai     OpenAI 兼容的 /images/generations（OpenAI / 硅基流动 / 智谱等多数都兼容），同步，返回 url 或 b64_json。
//   dashscope  阿里百炼的通义万相（文生图 V1 / V2，wan2.5 及以下）：**异步**——提交拿 task_id，轮询到 SUCCEEDED，取
//              output.results[].url。链接只有 24 小时有效，官方要求及时转存，所以这里立刻下载成 b64（失败才退回只存链接）。
//   API 空 → 默认不画（fail-open，静默返回 null，不报错）。
// 搜索：有 Tavily 密钥就先用 Tavily；没填、或它失败 / 没结果，就用必应，必应给不出相关的再试 360。见 web.js。

import { withTimeout, searchWeb, fetchImageBytes, TIMEOUT_MS as WEB_TIMEOUT } from './web.js'

const IMAGE_ENDPOINT_SUFFIX = '/images/generations'
export const DASHSCOPE_BASE = 'https://dashscope.aliyuncs.com'
export const IMAGE_PROTOCOLS = ['openai', 'dashscope']

/** 默认超时（毫秒）：画图慢一些，搜索快一些。API 挂住不回时放弃，不拖住调用方。 */
export const TIMEOUT_MS = { paint: 60e3, search: WEB_TIMEOUT.search, dashscopeTotal: 120e3, dashscopeStep: 15e3 }

/** 协议名规整：不认识的按 openai（旧配置没有这个字段）。 */
export function normalizeProtocol(p) {
  return IMAGE_PROTOCOLS.includes(p) ? p : 'openai'
}

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 画一张图。
 * @param {object} cfg - { baseUrl, apiKey, model, size, protocol }
 * @param {string} prompt - 描述
 * @param {object} [opts] - { fetchFn, timeoutMs, lookup, sleep, pollMs, onError(msg) }
 * @returns {Promise<{ url?: string, b64?: string, ext?: string, ephemeral?: boolean } | null>} null = 没配 API / 画不出来，不画
 */
export async function paint(cfg, prompt, opts = {}) {
  const protocol = normalizeProtocol(cfg && cfg.protocol)
  const baseUrl = cfg && (cfg.baseUrl || (protocol === 'dashscope' ? DASHSCOPE_BASE : ''))
  if (!cfg || !baseUrl || !cfg.model || !cfg.apiKey) {
    return null  // 没配 API，默认不画（fail-open）
  }
  return protocol === 'dashscope'
    ? paintDashscope({ ...cfg, baseUrl }, prompt, opts)
    : paintOpenAI({ ...cfg, baseUrl }, prompt, opts)
}

async function paintOpenAI(cfg, prompt, { fetchFn = fetch, timeoutMs = TIMEOUT_MS.paint, onError = () => {} } = {}) {
  const root = String(cfg.baseUrl).trim().replace(/\/images\/generations$/, '')
  const url = `${root}${IMAGE_ENDPOINT_SUFFIX}`
  const headers = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`
  const body = {
    model: cfg.model,
    prompt: String(prompt || '').slice(0, 4000),
    n: 1,
    size: cfg.size || '1024x1024',
  }
  try {
    const res = await withTimeout(fetchFn, url, { method: 'POST', headers, body: JSON.stringify(body) }, timeoutMs)
    if (!res.ok) { onError(`画图 API 返回 ${res.status}`); return null }  // 画图失败也静默不画
    const data = await res.json()
    const item = (data.data || data.images || [])[0]
    if (!item) return null
    // OpenAI 兼容：返回 url 或 b64_json
    if (item.url) return { url: item.url }
    if (item.b64_json) return { b64: item.b64_json, ext: 'png' }
    return null
  } catch (err) {
    onError(String(err && err.message || err).slice(0, 120))
    return null  // 网络/解析失败，静默不画
  }
}

/**
 * 通义万相（DashScope）异步文生图。请求和响应字段照官方文档（help.aliyun.com 文生图 V1 / V2 API 参考）：
 *   提交  POST {base}/api/v1/services/aigc/text2image/image-synthesis
 *         头：Authorization: Bearer <key>、X-DashScope-Async: enable（HTTP 只支持异步，缺了会报错）
 *         体：{ model, input: { prompt }, parameters: { size: "1024*1024", n: 1 } }  → output.task_id
 *   查询  GET  {base}/api/v1/tasks/{task_id}（只要 Authorization）
 *         output.task_status：PENDING / RUNNING / SUCCEEDED / FAILED / CANCELED / UNKNOWN；
 *         成功时 output.results[].url（24 小时有效）；某张失败时那一项是 { code, message }
 * 本机没有密钥，**只用假响应测过**；已确认两个路径在线上存在（无密钥返回 401 InvalidApiKey，不是 404）。
 */
async function paintDashscope(cfg, prompt, {
  fetchFn = fetch, lookup, sleep = sleepMs, pollMs = 2000, onError = () => {},
  timeoutMs = TIMEOUT_MS.dashscopeTotal, stepTimeoutMs = TIMEOUT_MS.dashscopeStep,
} = {}) {
  const root = String(cfg.baseUrl).trim().replace(/\/+$/, '')
  const auth = { authorization: `Bearer ${cfg.apiKey}` }
  const deadline = Date.now() + timeoutMs
  const fail = (msg) => { onError(msg); return null }
  try {
    const submit = await withTimeout(fetchFn, `${root}/api/v1/services/aigc/text2image/image-synthesis`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', 'X-DashScope-Async': 'enable' },
      body: JSON.stringify({
        model: cfg.model,
        input: { prompt: String(prompt || '').slice(0, 800) },     // 官方：正向提示词 ≤ 800 字符
        parameters: { size: cfg.size || '1024*1024', n: 1 },
      }),
    }, stepTimeoutMs)
    const submitted = await safeJson(submit)
    if (!submit.ok) return fail(`通义万相提交失败 ${submit.status}${submitted && submitted.code ? `：${submitted.code}` : ''}`)
    const taskId = submitted && submitted.output && submitted.output.task_id
    if (!taskId) return fail('通义万相没有返回 task_id')

    let result = null
    for (;;) {
      const q = await withTimeout(fetchFn, `${root}/api/v1/tasks/${encodeURIComponent(taskId)}`, { method: 'GET', headers: auth }, stepTimeoutMs)
      const body = await safeJson(q)
      if (!q.ok) return fail(`通义万相查询失败 ${q.status}${body && body.code ? `：${body.code}` : ''}`)
      const status = body && body.output && body.output.task_status
      if (status === 'SUCCEEDED') { result = body.output; break }
      if (status === 'FAILED' || status === 'CANCELED' || status === 'UNKNOWN') {
        const why = body.output && (body.output.message || body.output.code)
        return fail(`通义万相任务${status}${why ? `：${String(why).slice(0, 80)}` : ''}`)
      }
      if (Date.now() + pollMs >= deadline) return fail('通义万相等太久了（还没画完），放弃')
      await sleep(pollMs)                                            // PENDING / RUNNING：接着等
    }
    const first = (Array.isArray(result.results) ? result.results : []).find((r) => r && typeof r.url === 'string' && /^https?:\/\//.test(r.url))
    if (!first) return fail('通义万相任务成功了但没有图片链接')

    // 链接只有 24 小时有效：立刻下载转存。下载失败退回只存链接（标 ephemeral，让相册知道它会过期）
    try {
      const img = await fetchImageBytes(first.url, { fetchFn, lookup })
      return { b64: img.buffer.toString('base64'), ext: img.ext }
    } catch (err) {
      onError(`图片下载转存失败，只存链接（24 小时后失效）：${String(err.message).slice(0, 80)}`)
      return { url: first.url, ephemeral: true }
    }
  } catch (err) {
    return fail(String(err && err.message || err).slice(0, 120))
  }
}

async function safeJson(res) {
  try { return await res.json() } catch { return null }
}

/**
 * 搜索。
 * @param {object} cfg - { provider: 'tavily'|'free', apiKey, endpoint }
 *   provider 'tavily'（默认）：有 apiKey 就先用 Tavily，失败 / 没结果 / 没填，用必应（再不行 360）；'free'：不用 Tavily。
 * @param {string} query
 * @param {object} [opts] - { fetchFn, lookup, timeoutMs, limit }
 * @returns {Promise<{ results: Array<{title,url,snippet}>, provider: 'tavily'|'free', engine: string|null, reached: boolean, skipped?: string[], note?: string }>}
 *   reached：有没有真的连上拿到响应（连不上是环境问题，不是「搜了没搜到」）
 */
export async function search(cfg, query, { fetchFn = fetch, lookup, timeoutMs, limit, signal } = {}) {
  if (signal?.aborted) {
    return { results: [], provider: cfg?.provider === 'free' ? 'free' : 'tavily', engine: null, reached: false, aborted: true }
  }
  const q = String(query || '').trim()
  if (!q) return { results: [], provider: cfg?.provider === 'free' ? 'free' : 'tavily', engine: null, reached: false }
  return searchWeb(q, {
    tavilyKey: cfg && cfg.apiKey ? cfg.apiKey : '',
    tavilyEndpoint: cfg && cfg.endpoint ? cfg.endpoint : undefined,
    useTavily: !cfg || cfg.provider !== 'free',
    fetchFn, lookup, timeoutMs, limit, signal,
  })
}
