// src/memory/embed.js
// 语义嵌入 —— 支持本地 1024 维模型（默认 Xenova/bge-large-zh-v1.5，int8）与云端 OpenAI 兼容 /embeddings 并存切换。
//
// 关键设计（对齐「先规则后模型，模型超时回退规则」）：
//   - transformers 没装 / 本地模型没下载 / 云端未配齐或失败 → 静默降级，返回 null
//   - 调用方（recall）拿到 null 就退回字面 + 关键词检索，绝不崩
//
// 复用虚穹枢的 int8 量化：向量除以最大绝对值×127 取整 + 记比例 s，
// 体积是 float32 的 1/4，余弦相似度差不到千分之几。

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { embed as requestEmbeddings, ProviderError, runProvider } from '../core/providers.js'

export const MEANING = {
  model: 'Xenova/bge-large-zh-v1.5',
  localDim: 1024,
  localPresets: ['Xenova/bge-large-zh-v1.5', 'Xenova/bge-base-zh-v1.5', 'Xenova/bge-small-zh-v1.5'],
  localLoadTimeoutMs: 90_000,
  cloudTimeoutMs: 15_000,
  // 余弦相似度低于这个算意思不沾边。实测（30 条语料）：相关 top 最低 0.507、无关 top 最高
  // 0.589，两边有重叠——纯余弦分不开「说的是这件事」和「提到过这件事」，所以门槛定在
  // 中位偏松（0.55），宁可多亮两件，也不让真正相关的那件被漏掉。可用 options.floor 调。
  floor: 0.55,
  top: 6,       // 一句话最多从几件意思相近的记忆开始亮
  batch: 16,
  chars: 400,
  // 查询前缀。**故意留空**：bge-*-zh-v1.5 公开模型卡不要求强制加指令前缀。留这个字段是为了将来换模型时能一次改掉。
  query: '',
}

const LOCAL_MODEL_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/

/** 校验本地模型标识是否安全（防路径穿越）。 */
export function isValidLocalModel(name) {
  return typeof name === 'string' && name.length >= 1 && name.length <= 120
    && !name.includes('..') && LOCAL_MODEL_RE.test(name)
}

/** 规范化本地模型名：空或非法回退默认 1024 维模型。 */
export function validLocalModel(name) {
  const s = typeof name === 'string' ? name.trim() : ''
  return isValidLocalModel(s) ? s : MEANING.model
}

/** 已知本地模型的输出维度（仅用于未加载前展示与初始化）。 */
export function knownLocalDim(model) {
  const s = String(model || '')
  if (/bge-large|bge-m3/i.test(s)) return 1024
  if (/bge-base/i.test(s)) return 768
  if (/bge-small/i.test(s)) return 512
  return null
}

/** 校验云端嵌入端点（必须是无空白、无登录信息的 http(s):// 地址）。 */
export function validCloudEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint.trim() || endpoint.length > 300) return false
  if (!/^https?:\/\/[^\s]+$/i.test(endpoint.trim())) return false
  try {
    const u = new URL(endpoint.trim())
    return !!u.hostname && !u.username && !u.password
  } catch {
    return false
  }
}

/** 拼接 OpenAI 兼容 /embeddings URL。 */
export function embedUrl(endpoint) {
  const base = String(endpoint || '').trim().replace(/\/+$/, '')
  return /\/embeddings$/i.test(base) ? base : `${base}/embeddings`
}

/** 校验并 L2 归一化单条向量。 */
export function normalizeVector(vec) {
  if (!Array.isArray(vec) || vec.length === 0) throw new Error('云端嵌入返回了空向量')
  let sum = 0
  for (let i = 0; i < vec.length; i++) {
    const v = Number(vec[i])
    if (!Number.isFinite(v)) throw new Error('云端嵌入返回了非数值向量')
    sum += v * v
  }
  const norm = Math.sqrt(sum)
  if (norm === 0) return vec.map(() => 0)
  return vec.map((v) => Number(v) / norm)
}

/**
 * 调用 OpenAI 兼容 /embeddings 接口。
 * @returns {Promise<number[][]>} 已按 index 排序并 L2 归一化的向量列表
 */
export async function cloudEmbed(texts, { endpoint, model, apiKey, dimensions = null, fetchFn = fetch, timeoutMs = MEANING.cloudTimeoutMs, signal } = {}) {
  if (!validCloudEndpoint(endpoint)) throw new Error('云端嵌入 API 地址必须是有效的 http(s):// 地址')
  const modelName = String(model || '').trim()
  if (!modelName) throw new Error('未填写云端嵌入模型名')
  const key = String(apiKey || '').trim()
  if (!key) throw new Error('未配置云端嵌入密钥')
  const result = await requestEmbeddings({ endpoint, input: texts, model: modelName, apiKey: key, fetchFn, timeoutMs, signal,
    ...(Number.isInteger(dimensions) && dimensions >= 64 && dimensions <= 4096 ? { dimensions } : {}),
  })
  if (!result.ok) throw new ProviderError(result)
  return result.vectors.map(normalizeVector)
}

const hashOf = (text) => createHash('sha1').update(text).digest('hex').slice(0, 16)

// 一套向量的「编码指纹」：换了模型、维度或查询/文档模板，指纹就变，旧向量按指纹作废重建。
// 不这么做的话，新旧两套坐标混在一张表里点积，算出来的分数没有意义，而且不会报错。
const localTemplateOf = (localModel) => `${localModel}|q=${MEANING.query}|d=${MEANING.query}|c=${MEANING.chars}`
const cloudTemplateOf = (cloudModel, dimensions) => `cloud|${cloudModel}|dim=${dimensions ?? 'auto'}|c=${MEANING.chars}`

function quantize(arr) {
  let max = 0
  for (const x of arr) max = Math.max(max, Math.abs(x))
  const s = max / 127 || 1
  const q = Int8Array.from(arr, (x) => Math.round(x / s))
  return { q, s }
}

function toRow(h, { q, s }) {
  return { h, q: Buffer.from(q.buffer, q.byteOffset, q.length).toString('base64'), s }
}

function fromRow(row) {
  if (!row || typeof row.h !== 'string') return null
  if (typeof row.q === 'string') {
    const buf = Buffer.from(row.q, 'base64')
    return { h: row.h, q: new Int8Array(buf.buffer, buf.byteOffset, buf.length), s: Number(row.s) || 0 }
  }
  return null
}

// 只比较当前型号的 int8 权重。空目录或另一型号不能遮住同级已安装的同一型号。
export function localWeights(root, model) {
  if (!root || !isValidLocalModel(model)) return null
  for (const dir of [root + '/models', root + '.models']) {
    if (existsSync(dir + '/' + model + '/onnx/model_int8.onnx')) return dir
  }
  return null
}

/**
 * 模型从哪儿找：只在数据目录下，不联网。
 *
 * 之前只设了 `cacheDir`，`localModelPath` 还是包内的 `models/`（默认值），
 * 于是模型放在 `<root>/models` 也找不到，会报「allowRemoteModels=false 但本地没有」。
 * 而且本来就 `<path>` 那套数据目录，升级不丢、备份只备一个目录。
 *
 * @param {string} root 引擎数据目录
 * @returns {{ cacheDir: string, localModelPath: string, allowRemoteModels: boolean }}
 */
export function modelEnv(root, model) {
  // 数据盘的独立权重不随个人数据滚动备份。保留已有实例的库内目录优先级。
  const original = `${root}/models`
  const dir = localWeights(root, model) ?? (!existsSync(original) && existsSync(root + '.models') ? root + '.models' : original)
  return { cacheDir: dir, localModelPath: dir, allowRemoteModels: false }
}

/**
 * @param {object} options
 * @param {string} options.root - 数据目录；模型放 `<root>/models/`
 * @param {() => Promise<any>} [options.load] - 自定义加载器（测试注入）；缺省动态 import transformers
 * @param {Record<string, any>} [options.vectors] - 已存的向量
 * @param {(id, row) => Promise<void>} [options.saveVector] - 存向量回调
 * @param {number|(() => number)} [options.floor] - 语义召回门槛（0~1），缺省用 {@link MEANING.floor}；
 *   传函数则每次召回现取（配置改了不用重建嵌入器）。坏值退回缺省门槛，不崩。
 * @param {string} [options.mode='local'] - 'local' | 'cloud'
 * @param {string|null} [options.model=null] - 本地或云端模型名
 * @param {string} [options.endpoint=''] - 云端 /embeddings 地址（仅 cloud）
 * @param {(() => string|null)|null} [options.getApiKey=null] - 云端密钥读取函数（仅 cloud）
 * @param {number|null} [options.dimensions=null] - 云端输出维度（可选，64~4096）
 * @param {Function} [options.fetchFn=fetch] - 自定义 fetch（测试注入）
 * @param {number} [options.timeoutMs] - 显式指定时，时限覆盖加载和推理（ms）。
 */
export function createEmbedder({
  root,
  mode = 'local',
  model = null,
  endpoint = '',
  getApiKey = null,
  dimensions = null,
  fetchFn = fetch,
  timeoutMs,
  load = null,
  vectors = {},
  saveVector = null,
  floor = MEANING.floor,
  canIndex = null,
} = {}) {
  const activeMode = mode === 'cloud' ? 'cloud' : 'local'
  const localModel = validLocalModel(model)
  const cloudModel = String(model || '').trim().slice(0, 100)
  const cloudEndpoint = String(endpoint || '').trim()
  const validDim = (Number.isInteger(dimensions) && dimensions >= 64 && dimensions <= 4096) ? dimensions : null
  const activeModel = activeMode === 'cloud' ? cloudModel : localModel
  const template = activeMode === 'cloud'
    ? cloudTemplateOf(cloudModel, validDim)
    : localTemplateOf(localModel)

  let operations = new AbortController()
  let extractor = null
  let loading = null
  let cloudReady = false
  let broken = null
  let dim = activeMode === 'cloud' ? validDim : knownLocalDim(localModel)
  const fixedDim = activeMode==='local' && !load && MEANING.localPresets.includes(localModel) ? dim : null
  const store = { vectors: {} }
  for (const [id, row] of Object.entries(vectors || {})) {
    const v = fromRow(row)
    if (v && row.t === template && (fixedDim === null || v.q.length === fixedDim)) {
      store.vectors[id] = v
      if (dim === null && v.q.length > 0) dim = v.q.length
    }
  }

  function readKey() {
    if (typeof getApiKey !== 'function') return null
    try {
      const k = getApiKey()
      return typeof k === 'string' && k.trim() ? k.trim() : null
    } catch {
      return null
    }
  }

  function isCloudConfigured() {
    return validCloudEndpoint(cloudEndpoint) && cloudModel.length > 0 && readKey() !== null
  }

  function cloudReadyFor(apiKey) {
    if (!validCloudEndpoint(cloudEndpoint)) { broken = new Error('未填写有效的云端嵌入 API 地址'); return null }
    if (!cloudModel) { broken = new Error('未填写云端嵌入模型名'); return null }
    if (!apiKey) { broken = new Error('未配置云端嵌入密钥'); return null }
    return true
  }

  async function loadLocal() {
    try {
      if (load) extractor = await load()
      else {
        const lib = await import('@huggingface/transformers')
        Object.assign(lib.env, modelEnv(root, localModel))
        extractor = await lib.pipeline('feature-extraction', localModel, { dtype:'int8', local_files_only:true })
      }
      if (typeof extractor !== 'function') throw new Error('missing-extractor')
      broken = null
      return extractor
    } catch {
      extractor = null
      broken = new Error('本地嵌入模型不可用')
      return null
    }
  }

  // 一个模型只启动一次加载。取消或超时只结束当前等待，迟到的成功仍能供下一次查询使用。
  async function ready({signal, retry=false} = {}) {
    if (signal?.aborted) return null
    if (activeMode === 'cloud') return cloudReadyFor(readKey())
    if (extractor) return extractor
    if (!loading) {
      if (broken && !retry) return null
      loading = loadLocal().finally(() => { loading = null })
    }
    const limit = timeoutMs === undefined ? MEANING.localLoadTimeoutMs : Math.min(timeoutMs, MEANING.localLoadTimeoutMs)
    const waiting = signal ? AbortSignal.any([signal,operations.signal]) : operations.signal
    const result = await runProvider({ signal:waiting, timeoutMs:limit }, async () => ({ ok:true, model:await loading }))
    if (result.ok) return result.model
    if (!extractor && result.errorCode === 'timeout') broken = new ProviderError(result)
    return null
  }

  async function encodeLocal(texts, signal) {
    const fe = extractor || await ready({signal})
    if (!fe || signal.aborted) return null
    const out = await fe(texts, { pooling:'cls', normalize:true })
    return out.tolist()
  }

  function embed(texts, { signal } = {}) {
    return encode(texts,signal,activeMode==='cloud'?readKey():null)
  }

  async function encode(texts,signal,apiKey) {
    signal = signal ? AbortSignal.any([signal, operations.signal]) : operations.signal
    if (signal.aborted) return null
    if (activeMode === 'cloud' && !cloudReadyFor(apiKey)) return null
    // 只有默认本地调用独立等待冷启动。显式时限仍从调用开始计算。
    if (activeMode === 'local' && timeoutMs === undefined && !extractor && !await ready({signal})) return null
    const result = await requestEmbeddings({
      input: texts, signal, timeoutMs:timeoutMs ?? MEANING.cloudTimeoutMs,
      ...(activeMode === 'local' ? { provider:'local', encode:encodeLocal }
        : { endpoint:cloudEndpoint, model:cloudModel, apiKey, dimensions:validDim, fetchFn }),
    })
    if (signal.aborted) return null
    if (!result.ok) {
      if (result.errorCode !== 'aborted' && (activeMode === 'cloud' || extractor || !broken)) broken = new ProviderError(result)
      return null
    }
    if (fixedDim !== null && result.vectors.some(vector => vector.length !== fixedDim)) {
      broken = new ProviderError({errorCode:'bad_response'})
      return null
    }
    if (activeMode === 'cloud') cloudReady = true
    broken = null
    dim = result.vectors[0].length
    return activeMode === 'cloud' ? result.vectors.map(normalizeVector) : result.vectors
  }

  // 给一批记忆建向量（内容变了会重算）
  async function index(items, { signal } = {}) {
    signal = signal ? AbortSignal.any([signal, operations.signal]) : operations.signal
    if (signal.aborted) return 0
    const todo = items
      .map((x) => ({ id: x.id, text: String(x.content || '').slice(0, MEANING.chars), h: hashOf(String(x.content || '')) }))
      .filter((x) => (!store.vectors[x.id] || store.vectors[x.id].h !== x.h)
        && (!canIndex || canIndex(x.id,x.h)))
    let saved = 0
    for (let i = 0; i < todo.length; i += MEANING.batch) {
      if (signal?.aborted) break
      let part = todo.slice(i, i + MEANING.batch)
      // 首批刚验过。等待前一批时，排队中的正文可能已撤回或改写，发送前再次核对。
      if (i && canIndex) part = part.filter(x => canIndex(x.id, x.h))
      if (!part.length) continue
      const key = activeMode === 'cloud' ? readKey() : null
      const vecs = await encode(part.map(x => x.text), signal, key)
      if (!vecs || signal?.aborted || (activeMode === 'cloud' && readKey() !== key)) break
      for (let k = 0; k < part.length && !signal.aborted; k++) {
        const x = part[k]
        // 编码是异步的，排队期间可能发生撤回、归档或改写。
        if (canIndex && !canIndex(x.id,x.h)) continue
        const qv = quantize(vecs[k])
        store.vectors[x.id] = { h: x.h, ...qv }
        if (saveVector) await saveVector(x.id, { ...toRow(x.h, qv), t: template })
        saved++
      }
      await new Promise((r) => setImmediate(r))
    }
    return saved
  }

  // 门槛现取：配置改了立刻生效；拿不到好值就用缺省门槛
  function cut() {
    let f = floor
    if (typeof f === 'function') {
      try {
        f = f()
      } catch {
        return MEANING.floor
      }
    }
    // >1 是有意义的：意味着「什么都不亮」（测试和「这一阵先别联想」都用得上）
    return typeof f === 'number' && Number.isFinite(f) && f > 0 ? f : MEANING.floor
  }

  // 语义召回：从【全库向量】里算相似度，返回 top N（Map(id → 0~1)）。模型不在返回 null。
  //
  // 关键：这里**不收候选参数**。向量覆盖全库（index 建全库），召回才限制条数。
  // 之前 near(items, text) 拿 items 当候选池，等于把「建库范围」和「召回范围」绑在一起，
  // 结果向量永远只有最近 200 条。现在分离：index 建全库，near 从全库召回 top N。
  // 收件和回复预取持有同一枚一次性票据。只复用成功的查询向量，两个阶段独立筛选和排序。
  let prepared=new WeakMap()
  let recentQuery
  function clearQuery() {
    if (recentQuery) clearTimeout(recentQuery.timer)
    recentQuery=undefined
  }
  function localQuery(input, signal) {
    // 收件联想和回复预取紧挨着查询同一句。只短暂复用本地计算，不缓存候选或可见性。
    const key=createHash('sha256').update(input).digest('hex')
    if (recentQuery?.key===key && (recentQuery.done || recentQuery.signal===signal)) return recentQuery.promise
    clearQuery()
    const promise=embed([input], { signal })
    recentQuery={key,promise,signal,timer:setTimeout(clearQuery,2000).unref()}
    const invalidate=()=>{if (recentQuery?.promise===promise) clearQuery()}
    promise.then(result=>{
      if (!result) invalidate()
      else if (recentQuery?.promise===promise) recentQuery.done=true
    },invalidate)
    return promise
  }
  async function inputVector(input, signal, prepare, reuse, reuseOnly) {
    // 请求与指纹使用同一次读取。凭据轮换不能把上一次的向量归入另一份授权。
    const apiKey=activeMode==='cloud'?readKey():null
    const key=(prepare || reuse) && createHash('sha256').update(JSON.stringify([input,apiKey])).digest('hex')
    if (reuse) {
      const old=prepared.get(reuse)
      prepared.delete(reuse)
      if (old?.key===key) return old.vectors
    }
    // 事项筛选只消费已有票据。过期、换源或已用完时不为排序另发一次请求。
    if (reuseOnly) return null
    const pending=prepared
    const vectors=activeMode==='cloud' ? await encode([input],signal,apiKey) : await localQuery(input,signal)
    if (prepare && vectors && !signal?.aborted) pending.set(prepare,{key,vectors})
    return vectors
  }
  async function near(text, { limit = MEANING.top, eligible, signal, prepare, reuse, reuseOnly=false } = {}) {
    const q = String(text || '').trim()
    if (!q || signal?.aborted) return null
    const source = operations
    const got = await inputVector(MEANING.query + q.slice(0, MEANING.chars), signal, prepare, reuse, reuseOnly)
    if (!got || signal?.aborted || source !== operations) return null
    const qv = got[0]  // 查询向量（float，已归一化）
    const scored = []
    const threshold = cut()
    if (threshold > 1 || limit <= 0) return new Map()
    for (const [id, row] of Object.entries(store.vectors)) {
      if (row.q.length !== qv.length) continue
      // 还原 int8 → float，再和查询向量点积（量纲一致）
      let dot = 0
      for (let i = 0; i < row.q.length; i++) {
        dot += (row.q[i] * row.s) * qv[i]
      }
      if (dot >= threshold) scored.push([id, threshold === 1 ? 1 : Math.min(1, (dot - threshold) / (1 - threshold))])
    }
    scored.sort((a, b) => b[1] - a[1])
    if (!eligible) return new Map(scored.slice(0, limit))
    // 只在取结果时限量。失效、不可见或重复的向量不占已授权的名额。
    const result = new Map()
    for (const [id, score] of scored) {
      if (!eligible(id, store.vectors[id].h)) continue
      result.set(id, score)
      if (result.size >= limit) break
    }
    return result
  }

  // 删掉已经不存在的记忆的向量（记忆被删除/沉寂后，向量表里留着的就该清掉）。
  function prune(validIds) {
    const valid = new Set(validIds)
    let removed = 0
    for (const id of Object.keys(store.vectors)) {
      if (!valid.has(id)) { delete store.vectors[id]; removed++ }
    }
    if (removed) { prepared=new WeakMap(); clearQuery() }
    return removed
  }

  function status() {
    return {
      mode: activeMode,
      model: activeModel,
      ready: activeMode === 'cloud' ? cloudReady : !!extractor,
      configured: activeMode === 'cloud' ? isCloudConfigured() : true,
      broken: broken ? broken.message : null,
      errorCode: broken ? (broken.errorCode ?? 'bad_response') : null,
      vectors: Object.keys(store.vectors).length,
      dim,
    }
  }

  function forget(ids) {
    prepared=new WeakMap()
    clearQuery()
    for (const id of ids) delete store.vectors[id]
  }
  function interrupt() {
    operations.abort()
    operations = new AbortController()
    prepared = new WeakMap()
    clearQuery()
  }
  return { ready, index, near, embed, prune, forget, status, interrupt }
}

export { quantize, fromRow, toRow, hashOf }
