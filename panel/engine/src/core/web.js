// src/core/web.js
// 上网：搜索、下载图片。移植自虚穹枢 web.js 的相关部分（Bing 解析、跳转链接、相关性、Tavily、不能访问本机和内网的防护），
// 改成 ESM，并按用户的取舍简化成：**有 Tavily 密钥就先用 Tavily，没填（或它失败 / 没结果）就用必应**。
//
// 与原版不同的地方（有依据）：
//   · 相关性（terms）先把疑问词 / 虚词（怎么、如何、什么、吗、的……）当成断点去掉，再取词。原版把「怎么」也当搜索词，
//     实测必应对「鱼汤怎么做」会返回剪映、TIM 之类完全无关的页面（每次还不一样；对「北京天气」「python asyncio」却正常），
//     其中的标题含「怎么」，在原版的判据下会被当成「沾边」放过去。
//   · 单个汉字不当搜索词（除非整句话只有它）：太泛，几乎任何标题里都有。
//   · 搜索结果带 reached（有没有真的连上、拿到响应）：连不上是环境问题，不是「她搜了没搜到」，调用方据此决定记不记「没成」。
//   · 原版还有夸克、360、DuckDuckGo 和并行合并；这里没做（用户要的是「Tavily 优先，没填就用必应」）。
//     实测：本机连得上必应、百度、搜狗，连不上 DuckDuckGo / Wikipedia；百度和搜狗对脚本请求直接给验证码，不能用。

import dns from 'node:dns/promises'
import net from 'node:net'
import { blockedAddress } from './ip-guard.js'

// 只拦有值的凭据、认证头和带口令的网址，保留“如何修改密码”等公开问题。
export function containsSearchCredential(query) {
  const text = query.normalize('NFKC')
  // 验证码常直接跟在名称后，也可能由空格或连字符分成两组。
  if (/(?:验证码|校验码|动态码|短信码|门禁码|\b(?:otp|pin|verification code)\b)["']?\s*(?:[:=]|是|为|is\b)?\s*["']?(?:\p{Nd}[ -]?){4,}/iu.test(text)) return true
  // 同一组名称用于字段赋值、JSON 和自然语言，避免不同分隔符产生不同权限。
  const fields=/(?:密码|口令|密钥|私钥|验证码|校验码|动态码|短信码|门禁码|助记词|令牌|password|passcode|passwd|secret|token|(?:api|access)[ _-]?key|authorization|\b(?:otp|pin|verification code)\b)["']?\s*([:=是为]|\b(?:is|equals)\b)\s*(?=(\S+))/giu
  for (const [,op,value] of text.matchAll(fields)) {
    if ((op==='是'||op==='为') && /^(?:什么|啥|哪|如何|怎么|怎样|干什么|干嘛|否|几位|何)/u.test(value)) continue
    if (/^is$/iu.test(op) && /^(?:too|not|secure|strong|weak|valid|invalid|expired|missing|required|safe)[.?!]?$/iu.test(value)) continue
    return true
  }
  for (const basic of text.matchAll(/\bbasic\s+([a-z0-9+/]{4,}={0,2})/giu)) {
    if (Buffer.from(basic[1],'base64').includes(58)) return true
  }
  return /\bbearer\s+[\w.+/=-]{6,}|\bsk-[\w-]{16,}|https?:\/\/[^\s/?#@]*:[^\s/?#@]+@/iu.test(text)
}

const MAX_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_HOPS = 5
const MAX_RESULTS = 8
export const TIMEOUT_MS = { search: 15e3, tavily: 15e3, image: 30e3 }

// 搜索引擎认浏览器式的 UA：写明是自己，不冒充具体的浏览器（实测必应认）
const SEARCH_HEADERS = {
  'user-agent': 'Mozilla/5.0 (compatible; Lianxi/1.0)',
  accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

// ---------- 超时 ----------

/**
 * 给一次请求加超时：到点就放弃（抛错，由调用方按失败降级）。
 * 同时传 AbortSignal 让真 fetch 真正断开；注入的 fetchFn 不理 signal 也没关系，靠 race 兜底。
 */
async function timed(outer, ms, run) {
  if (outer?.aborted) throw new Error('请求已取消')
  const ac = new AbortController()
  let timer
  let onAbort
  const timeout = new Promise((_, reject) => {
    const stop = error => { reject(error); ac.abort(error) }
    timer = setTimeout(() => stop(new Error(`请求超时（${ms}ms）`)), ms)
    if (outer && typeof outer.addEventListener === 'function') {
      onAbort = () => stop(new Error('请求已取消'))
      outer.addEventListener('abort', onAbort, { once: true })
    }
  })
  try {
    return await Promise.race([run(ac.signal), timeout])
  } finally {
    clearTimeout(timer)
    if (outer && onAbort && typeof outer.removeEventListener === 'function') {
      outer.removeEventListener('abort', onAbort)
    }
  }
}

// 有些流的取消本身也会挂起，不能让清理拖住调用方。
function discard(stream) {
  try { Promise.resolve(stream?.cancel?.()).catch(() => {}) } catch { /* 已断开 */ }
}

async function request(fetchFn, url, init, signal) {
  const res = await fetchFn(url, { ...init, signal })
  if (signal.aborted) { discard(res?.body); signal.throwIfAborted() }
  return res
}

export function withTimeout(fetchFn, url, init, ms, consume) {
  return timed(init?.signal, ms, async signal => {
    const res = await request(fetchFn, url, init, signal)
    return consume ? consume(res, signal) : res
  })
}

// ---------- 不能访问本机和内网 ----------

function isPrivateAddress(address) {
  const ip = String(address || '').toLowerCase()
  return blockedAddress(ip) || net.isIP(ip.replace(/^\[|\]$/g, '').split('%')[0]) === 0   // 不是 IP 的一律当不能去
}

/** 每一跳都检查，防止跳转到本机服务（那里存着 API Key）或内网设备。 */
export async function assertPublic(href, lookup = dns.lookup) {
  const url = new URL(href)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('只能打开 http 或 https 网址')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = net.isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address)
  if (!addresses.length || addresses.some(isPrivateAddress)) throw new Error('不能访问本机或内网地址')
}

/** GET，手动跟跳转（最多 MAX_HOPS 跳），每一跳先过 assertPublic。 */
export function guardedGet(href, { fetchFn = fetch, lookup = dns.lookup, headers = SEARCH_HEADERS, timeoutMs = TIMEOUT_MS.search, signal } = {}, consume) {
  // 同一家服务从首跳解析到读完正文共用一个期限，回退时下一家仍有独立期限。
  return timed(signal, timeoutMs, inner => follow(href, fetchFn, lookup, headers, inner, consume))
}

async function follow(href, fetchFn, lookup, headers, signal, consume) {
  let current = href
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (signal?.aborted) throw new Error('请求已取消')
    await assertPublic(current, lookup)
    signal.throwIfAborted()
    const res = await request(fetchFn, current, { method: 'GET', redirect: 'manual', headers }, signal)
    const location = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : null
    if (res.status >= 300 && res.status < 400 && location) {
      discard(res.body)
      current = new URL(location, current).href
      continue
    }
    if (!res.ok) { discard(res.body); throw new Error(`网站返回 ${res.status}`) }
    return consume ? consume(res, signal, current) : { res, url: current }
  }
  throw new Error('跳转次数太多')
}

/** 读响应体，最多 limit 字节（真 fetch 边读边数；假响应用 arrayBuffer）。 */
export async function readBody(res, limit = MAX_BYTES, signal) {
  signal?.throwIfAborted()
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader()
    const chunks = []
    let size = 0
    const stop = () => discard(reader)
    signal?.addEventListener('abort', stop, {once:true})
    try {
      for (;;) {
        const { done, value } = await reader.read()
        signal?.throwIfAborted()
        if (done) break
        chunks.push(Buffer.from(value))
        size += value.length
        if (size >= limit) { stop(); break }
      }
    } finally {
      signal?.removeEventListener('abort', stop)
      reader.releaseLock?.()
    }
    return Buffer.concat(chunks).subarray(0, limit)
  }
  if (typeof res.arrayBuffer === 'function') return Buffer.from(await res.arrayBuffer()).subarray(0, limit)
  if (typeof res.text === 'function') return Buffer.from(await res.text()).subarray(0, limit)
  return Buffer.alloc(0)
}

function decode(buffer, contentType) {
  const head = buffer.subarray(0, 2048).toString('latin1')
  const name = (/charset=["']?([\w-]+)/i.exec(contentType || '') || /charset=["']?([\w-]+)/i.exec(head) || [])[1] || 'utf-8'
  try { return new TextDecoder(name).decode(buffer) } catch { return new TextDecoder().decode(buffer) }
}

// ---------- 解析 ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·' }
export function decodeEntities(text) {
  return String(text).replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (whole, code) => {
    if (code[0] !== '#') return ENTITIES[code.toLowerCase()] ?? whole
    const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole
  })
}

export const stripTags = (html) => decodeEntities(String(html).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim()

/** 必应结果页的链接可能是跳转地址，真实网址在 u 参数里（a1 + base64url）。 */
export function unwrapBing(href) {
  try {
    const url = new URL(href)
    const u = url.searchParams.get('u')
    if (url.hostname.endsWith('bing.com') && u && u.startsWith('a1')) return Buffer.from(u.slice(2), 'base64url').toString()
  } catch { /* 原样返回 */ }
  return href
}

export function parseBing(html) {
  const out = []
  for (const part of String(html).split(/<li[^>]*class="[^"]*\bb_algo\b[^"]*"/).slice(1)) {
    const link = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(part)
    if (!link) continue
    const snippet = /<p\b[^>]*>([\s\S]*?)<\/p>/.exec(part)
    out.push({ url: unwrapBing(decodeEntities(link[1])), title: stripTags(link[2]), snippet: snippet ? stripTags(snippet[1]) : '' })
  }
  return out
}

/**
 * 通用的结果页解析（原版）：不靠每家的页面结构，只找「指向别的网站、标题像样」的链接，
 * 跳转包装（?u= / ?url= / uddg=）拆开拿真地址，链接后面那段字当摘要。搜索引擎自己的页面（相关搜索、翻页）不要。
 */
export function genericResults(html, base, own) {
  const out = []
  const seen = new Set()
  const re = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi
  let m
  while ((m = re.exec(html)) && out.length < 20) {
    let url
    try { url = new URL(decodeEntities(m[1]), base) } catch { continue }
    for (const k of ['u', 'url', 'uddg', 'target']) {
      const inner = url.searchParams.get(k)
      if (inner && /^https?:\/\//i.test(inner)) { try { url = new URL(inner) } catch { /* 原样 */ } break }
    }
    if (!['http:', 'https:'].includes(url.protocol) || own.test(url.hostname)) continue
    const title = stripTags(m[2])
    if (title.length < 6 || title.length > 120 || /^(https?:|www\.)/i.test(title)) continue
    const key = url.href.replace(/#.*$/, '').replace(/\/$/, '')
    if (seen.has(key)) continue
    seen.add(key)
    const after = html.slice(re.lastIndex, re.lastIndex + 1500).split(/<a\b[^>]*href=["']https?:/i)[0]
    out.push({ url: url.href, title, snippet: stripTags(after).slice(0, 160) })
  }
  return out
}

// ---------- 相关性 ----------

// 疑问词 / 虚词：先当成断点去掉再取词（它们几乎出现在任何标题里，不能当「沾边」的证据）
const FUNCTION_WORDS = /怎么样|怎么办|怎么|怎样|如何|为什么|为啥|什么|哪里|哪个|哪些|多少|是不是|有没有|能不能|可以|请问|一下|有哪些|是什么|吗|呢|吧|啊|的|了|是|有|和|在|我|你|他|她|它|要|想|能|会/g
// 英文同理：how / to / the 不是「沾边」的证据（实测「how to make fish soup」曾因为标题里有 how 把一个 AI 软件页面当成了沾边）
const ENGLISH_STOP = new Set(['how', 'to', 'the', 'a', 'an', 'of', 'in', 'on', 'for', 'and', 'or', 'is', 'are', 'was', 'be', 'do', 'does', 'can', 'what', 'why', 'when', 'where', 'which', 'who', 'my', 'me', 'you', 'your', 'with', 'from', 'at', 'by', 'it', 'this', 'that', 'i'])

/**
 * 搜索词拆成用来比对的词：英文按词，中文按相邻两个字（「牛肉面」→「牛肉」「肉面」）。
 * 疑问词 / 虚词先去掉（当断点）；单个汉字不当词（太泛），除非整句话只剩它。
 */
export function terms(query) {
  const out = new Set()
  const singles = new Set()
  const cleaned = String(query).toLowerCase().replace(/\bsite:\S+/g, ' ').replace(FUNCTION_WORDS, ' ')
  for (const w of cleaned.split(/[\s\p{P}\p{S}]+/u)) {
    if (!w) continue
    for (const seg of w.split(/([㐀-鿿]+)/)) {
      if (!seg) continue
      if (/^[㐀-鿿]+$/.test(seg)) {
        if (seg.length === 1) singles.add(seg)
        for (let i = 0; i + 1 < seg.length; i++) out.add(seg.slice(i, i + 2))
      } else if ((seg.length >= 2 && !ENGLISH_STOP.has(seg)) || /\d/.test(seg)) out.add(seg)
    }
  }
  if (!out.size) for (const s of singles) out.add(s)
  return [...out]
}

/** 一条结果算不算沾边：搜索词至少有一半出现在标题 / 摘要 / 网址里（只有一个词就必须出现）。 */
export const MIN_RELEVANCE = 0.5

/** 和搜索词沾边的程度 0~1：标题、摘要里出现了几成搜索词。没有可比的词就当沾边（不凭空丢结果）。 */
export function relevance(words, text) {
  if (!words.length) return 1
  const t = String(text).toLowerCase()
  return words.filter((w) => t.includes(w)).length / words.length
}

// ---------- Tavily ----------

const TAVILY_WHY = { 401: 'API Key 不对', 403: 'API Key 没有权限', 429: '用量超了或请求太快', 432: '这个月的额度用完了', 433: '超出了套餐限制' }

/** 调 Tavily 搜一次。返回 [{url, title, snippet, published?}]；出错抛带原因的错误。 */
export const TAVILY_ENDPOINT = 'https://api.tavily.com/search'
export async function tavilySearch(query, { key, endpoint = TAVILY_ENDPOINT, max = MAX_RESULTS, fetchFn = fetch, timeoutMs = TIMEOUT_MS.tavily, signal } = {}) {
  if (signal?.aborted) throw new Error('请求已取消')
  if (!key) throw new Error('没有填 Tavily 的 API Key')
  const {res, body} = await withTimeout(fetchFn, endpoint, {
    method: 'POST', redirect:'error', credentials:'omit',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ query: String(query).slice(0, 400), search_depth: 'basic', max_results: max }),
    ...(signal ? { signal } : {}),
  }, timeoutMs, async (res, inner) => {
    let body = {}
    try {
      body = res.body?.getReader
        ? JSON.parse(new TextDecoder().decode(await readBody(res, Infinity, inner)))
        : await res.json()
    } catch { /* 下面按状态码说 */ }
    inner.throwIfAborted()
    return {res, body}
  })
  if (!res.ok) {
    const detail = body && body.detail && body.detail.error ? `：${String(body.detail.error).slice(0, 80)}` : ''
    throw new Error(`Tavily ${TAVILY_WHY[res.status] || `出错（${res.status}）`}${detail}`)
  }
  return (Array.isArray(body.results) ? body.results : []).filter((r) => r && r.url).map((r) => ({
    url: String(r.url),
    title: String(r.title || r.url).slice(0, 200),
    snippet: String(r.content || r.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    ...(r.published_date ? { published: String(r.published_date) } : {}),
  }))
}

// ---------- 搜索 ----------

// 免费搜索的引擎，按顺序试：必应；它给不出相关的东西（实测对中文做菜类查询经常这样）再试 360。
const ENGINES = [
  { name: '必应', url: (q) => `https://cn.bing.com/search?q=${encodeURIComponent(q)}`, parse: parseBing },
  {
    name: '360',
    url: (q) => `https://m.so.com/s?q=${encodeURIComponent(q)}`,
    parse: (html) => genericResults(html, 'https://m.so.com/', /(^|\.)(m\.so\.com|www\.so\.com|so\.com\.cn|360\.cn|qhimg\.com|qhres\.com|360kuai\.com)$/i),
  },
]

/** 必应给的结果沾不沾边：先逐条过滤；大半不沾边，这家整个不算（它有时给机器塞不相干的页面）。 */
function relevantOnly(results, words) {
  const scored = results.map((r) => ({ ...r, rel: relevance(words, `${r.title} ${r.snippet} ${r.url}`) }))
  const near = scored.filter((r) => r.rel >= MIN_RELEVANCE)
  if (!near.length || near.length < Math.max(1, scored.length * 0.4)) return null
  return near.sort((a, b) => b.rel - a.rel)   // 稳定排序：同样沾边程度的保持必应给的先后
}

/**
 * 搜索：有 Tavily 密钥就先用 Tavily；没填、或它失败 / 没结果，就用必应。
 * @param {string} query
 * @param {{ tavilyKey?: string, tavilyEndpoint?: string, useTavily?: boolean, limit?: number, fetchFn?: Function, lookup?: Function, timeoutMs?: number }} [opts]
 * @returns {Promise<{ provider: 'tavily'|'free', engine: string|null, reached: boolean, results: Array, skipped?: string[], note?: string }>}
 *   reached：有没有真的连上、拿到响应（连不上是环境问题，不是「搜了没搜到」）
 */
export async function searchWeb(query, opts = {}) {
  const { signal } = opts
  const abortedResult = () => ({ provider: 'free', engine: null, reached: false, results: [], aborted: true })
  if (signal?.aborted) return abortedResult()
  const q = String(query || '').trim().slice(0, 400)
  const limit = Math.max(1, Math.min(15, Number(opts.limit) || MAX_RESULTS))
  const fetchFn = opts.fetchFn || fetch
  const skipped = []
  let reached = false
  if (!q || containsSearchCredential(q)) return { provider: 'free', engine: null, reached: false, results: [] }

  if (opts.tavilyKey && opts.useTavily !== false) {
    try {
      const results = await tavilySearch(q, { key: opts.tavilyKey, endpoint: opts.tavilyEndpoint || undefined, max: limit, fetchFn, timeoutMs: opts.timeoutMs, signal })
      if (signal?.aborted) return abortedResult()
      reached = true
      if (results.length) return { provider: 'tavily', engine: 'Tavily', reached: true, results: results.slice(0, limit), ...(skipped.length ? { skipped } : {}) }
      skipped.push('Tavily没有结果')
    } catch (err) {
      if (signal?.aborted) return abortedResult()
      // 401/403/429/432/433 是连上了但被拒；其余（超时、断网）是没连上
      if (/^Tavily (API Key|用量|这个月|超出|出错)/.test(err.message)) reached = true
      const msg = String(err.message).slice(0, 80)
      skipped.push(/^Tavily/.test(msg) ? msg : `Tavily：${msg}`)     // 断网 / 超时的错误不带名字，补上，看得出是谁没成
    }
  }

  const words = terms(q)
  for (const engine of ENGINES) {
    if (signal?.aborted) return abortedResult()
    try {
      const html = await guardedGet(engine.url(q), { fetchFn, lookup: opts.lookup, headers: SEARCH_HEADERS, timeoutMs: opts.timeoutMs || TIMEOUT_MS.search, signal },
        async (res, inner) => decode(await readBody(res, MAX_BYTES, inner), res.headers?.get?.('content-type')))
      if (signal?.aborted) return abortedResult()
      reached = true
      const all = engine.parse(html).filter((r) => /^https?:/.test(r.url))
      if (!all.length) { skipped.push(`${engine.name}没有结果`); continue }
      const near = relevantOnly(all, words)
      if (!near) { skipped.push(`${engine.name}给的结果不沾边（已丢弃）`); continue }
      return { provider: 'free', engine: engine.name, reached: true, results: near.slice(0, limit).map(({ url, title, snippet }) => ({ url, title, snippet })), ...(skipped.length ? { skipped } : {}) }
    } catch (err) {
      if (signal?.aborted) return abortedResult()
      skipped.push(`${engine.name}：${String(err.message).slice(0, 80)}`)
    }
  }

  return {
    provider: 'free', engine: null, reached, results: [], skipped,
    note: reached ? `没有找到相关结果（${skipped.join('；')}）` : `连不上搜索（${skipped.join('；')}）`,
  }
}

// ---------- 下载图片 ----------

const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }

/**
 * 下载一张网上的图片（不能访问本机和内网、最多 8MB、只认 jpg/png/webp/gif）。
 * @returns {Promise<{ url: string, ext: string, buffer: Buffer }>} 出错抛错
 */
export async function fetchImageBytes(href, { fetchFn = fetch, lookup, timeoutMs = TIMEOUT_MS.image, maxBytes = MAX_IMAGE_BYTES } = {}) {
  const { res, url } = await guardedGet(href, { fetchFn, lookup, headers: { 'user-agent': SEARCH_HEADERS['user-agent'], accept: 'image/*' }, timeoutMs })
  const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase()
  const ext = IMAGE_TYPES[type]
  if (!ext) throw new Error(`不是支持的图片（${type || '未知类型'}）`)
  const buffer = await readBody(res, maxBytes)
  if (buffer.length >= maxBytes) throw new Error(`图片太大（超过 ${Math.round(maxBytes / 1048576)}MB）`)
  return { url, ext, buffer }
}
