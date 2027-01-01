// src/core/tools.js
// 工具适配层 —— 画图 + 搜索（可接 API，空则降级）。
//
// 画图：两种协议，由 cfg.protocol 选（默认 openai）：
//   openai     OpenAI 兼容的 /images/generations（OpenAI / 硅基流动 / 智谱等多数都兼容），同步，返回 url 或 b64_json。
//   dashscope  阿里百炼的通义万相（文生图 V1 / V2，wan2.5 及以下）：**异步**——提交拿 task_id，轮询到 SUCCEEDED，取
//              output.results[].url。链接只有 24 小时有效，官方要求及时转存，所以这里立刻下载成 b64（失败才退回只存链接）。
//   API 空 → 默认不画（fail-open，静默返回 null，不报错）。
// 搜索：有 Tavily 密钥就先用 Tavily；没填、或它失败 / 没结果，就用必应，必应给不出相关的再试 360。见 web.js。

import { setTimeout as wait } from 'node:timers/promises'
import { searchWeb, TIMEOUT_MS as WEB_TIMEOUT } from './web.js'
import { IMAGE_BYTES, IMAGE_MIME, decodeBase64, imageFormat } from './painting-image.js'
import { PaintError, bounded, paintJson, paintRefused, paintIssue, paintRejection, resultUrl, downloadPainting } from './painting-network.js'

const IMAGE_ENDPOINT_SUFFIX = '/images/generations'
export const DASHSCOPE_BASE = 'https://dashscope.aliyuncs.com'
export const IMAGE_PROTOCOLS = ['openai', 'dashscope']

// 提交、查询和取图共用总时限。单次查询和下载另有限时，不能借轮询续期。
const PAINT_MS=5*60_000
export const TIMEOUT_MS = { paint: PAINT_MS, search: WEB_TIMEOUT.search, dashscopeTotal: PAINT_MS,
  dashscopeStep: 60_000, imageDownload: 90_000 }

/** 协议名规整：不认识的按 openai（旧配置没有这个字段）。 */
export function normalizeProtocol(p) {
  return IMAGE_PROTOCOLS.includes(p) ? p : 'openai'
}

const delay = (ms, max) => Number.isFinite(ms) && ms>0 ? Math.min(ms,max) : max
const badImage = (noFallback,issue='bad_response') => new PaintError('画图服务未返回有效图片','image-unavailable',noFallback,issue)
const unsuccessful = code => code!=null && ![0,200,'0','200','success','OK'].includes(code)
const submitPath = '/api/v1/services/aigc/text2image/image-synthesis'

function sizeOf(size, dash) {
  if (size==null || size==='') return dash ? '1024*1024' : '1024x1024'
  if (!dash && size==='auto') return size
  const match=typeof size==='string' && /^([1-9]\d{1,3})[x*]([1-9]\d{1,3})$/u.exec(size)
  if (!match || match.slice(1).some(side=>+side<64 || +side>4096)) throw new PaintError('画图尺寸无效')
  return match[1]+(dash?'*':'x')+match[2]
}

// 目录与绘图共用同一服务根路径。百炼也接受带 /api/v1 的地址，避免重复拼接。
export function imageServiceBase(raw,protocol) {
  const dash=protocol==='dashscope'
  const address=dash && raw==='' ? DASHSCOPE_BASE : raw
  if (typeof address!=='string' || !/^https?:\/\/[^\s\\?#]+$/iu.test(address)) return null
  const url=URL.parse(address)
  if (!url || url.username || url.password) return null
  const root=url.pathname.replace(/\/+$/u,'')
  // 目录、聊天和另一套生成接口不是绘图根地址，不能在它们后面再拼付费路径。
  if (/\/(?:v\d+\/models|chat\/completions|responses)$/iu.test(root) ||
      /\/api\/v1\/services\/aigc\/(?:multimodal-generation|image-generation)\/generation$/iu.test(root) ||
      (dash ? root.endsWith('/compatible-mode/v1') || root.endsWith(IMAGE_ENDPOINT_SUFFIX) : root.endsWith(submitPath))) return null
  const suffix=dash ? submitPath : IMAGE_ENDPOINT_SUFFIX
  const base=root.endsWith(suffix) ? root.slice(0,-suffix.length) : dash ? root.replace(/\/api\/v1$/u,'') : root
  return url.origin+base
}

async function resultImage(value, cfg, opts, signal) {
  const url=resultUrl(value,cfg.apiKey)
  if (!cfg.dash && !opts.download) return {url:url.href}
  const result=await bounded(signal,TIMEOUT_MS.imageDownload,sub=>downloadPainting(url,cfg.apiKey,opts,sub))
  signal.throwIfAborted()
  if (result) return result
  // 仅公网已核验且下载暂时不可用时才保留链接。格式伪造、超限、取消、私网等均直接拒绝。
  return {url:url.href,ephemeral:true}
}

// 上游已受理。查询或取图中断不代表绘制失败，重提之前必须先核对计费记录。
function uncertain(error) {
  if (error instanceof PaintError && error.code!=='failed') throw error
  throw new PaintError(error instanceof PaintError ? error.message : '无法核实绘图结果','unknown',error?.noFallback,error?.issue)
}

// 成功响应可附政策说明。仅提及政策不算拒绝，明确错误、审核终态和拒绝文案仍优先。
function imageRefused(row) {
  if (typeof row?.message!=='string' || row.error || unsuccessful(row.code)) return paintRefused(row)
  const notice=/^(?:(?:please )?(?:check|see|read) (?:our |the )?content policy|content policy (?:check )?(?:passed|approved))[.!]?$/iu
  return notice.test(row.message.trim()) ? paintRefused({type:row.type,finish_reason:row.finish_reason}) : paintRefused(row)
}

async function paintOpenAI(cfg,prompt,opts,signal) {
  const data=await cfg.request(cfg.baseUrl+IMAGE_ENDPOINT_SUFFIX,{
    method:'POST',
    headers:{'content-type':'application/json',authorization:'Bearer '+cfg.apiKey},
    body:JSON.stringify({model:cfg.model,prompt,n:1,size:cfg.size}),
  },signal,'画图 API 返回',Math.ceil(IMAGE_BYTES/3)*4+128*1024)
  const items=data.data ?? data.images
  const item=Array.isArray(items) && items[0]
  const raw=item?.b64_json ?? item?.b64 ?? item?.base64 ?? (typeof item?.url==='string' && item.url.startsWith('data:') ? item.url : null)
  // 明确拒绝与成品同时出现时不取图、不补画，保留计费未明的保护。
  const hasImage=raw!=null || item?.url!=null
  const refused=[data,data.output,item].find(hasImage ? imageRefused : paintRefused)
  if (refused && hasImage) throw badImage(true,paintIssue(refused))
  const failure=refused || (data.error || unsuccessful(data.code) || !item ? data : item)
  if (refused || failure.error || (!hasImage && paintIssue(failure))) {
    throw paintRejection('画图服务返回异常',failure)
  }
  if (!item || typeof item!=='object' || unsuccessful(data.code) || unsuccessful(item.code)) throw badImage(false,paintIssue(failure))
  if (raw!=null) {
    if (typeof raw!=='string') throw badImage()
    const prefix=/^data:(image\/(?:png|jpe?g|gif|webp));base64,/iu.exec(raw)
    const bytes=decodeBase64(prefix ? raw.slice(prefix[0].length) : raw)
    const ext=imageFormat(bytes)
    if (!ext || (prefix && IMAGE_MIME[ext]!==prefix[1].toLowerCase().replace('image/jpg','image/jpeg'))) throw badImage()
    return {b64:bytes.toString('base64'),ext}
  }
  if (typeof item.url!=='string') throw badImage()
  return resultImage(item.url,cfg,opts,signal).catch(uncertain)
}

function taskStatus(data,id) {
  const {output}=data
  if (id && output?.task_id!=null && output.task_id!==id) {
    throw new PaintError('通义万相任务信息无效','unknown',paintRefused(data),paintIssue(data))
  }
  const status=output?.task_status
  // 有些服务同时返回顶层错误码和任务终态，取消和明确拒绝不能变成允许补画的普通失败。
  if (status==='CANCELED' || status==='CANCELLED') throw new PaintError('通义万相任务 CANCELED','cancelled')
  if (status==='FAILED') {
    const reason=paintRefused(data) || !paintIssue(output) ? data : output
    throw paintRejection('通义万相任务 FAILED',reason)
  }
  if (status==='SUCCEEDED') {
    const refused=[data,output].find(imageRefused)
    if (refused) throw badImage(true,paintIssue(refused))
  }
  if (data.error || unsuccessful(data.code) || output?.error) {
    const error=paintRejection(id?'通义万相查询失败':'通义万相提交失败',output?.error && !paintRefused(data) ? output : data)
    if (id) uncertain(error)
    throw error
  }
  if (!id && status==null) return
  if (!['SUCCEEDED','RUNNING','PENDING'].includes(status)) throw new PaintError('通义万相任务 UNKNOWN','unknown')
  return status
}

async function paintDashscope(cfg,prompt,opts,signal) {
  const step=(url,init,label)=>{
    const limit=init.method==='POST' ? TIMEOUT_MS.dashscopeTotal : TIMEOUT_MS.dashscopeStep
    return bounded(signal,delay(opts.stepTimeoutMs,limit),sub=>cfg.request(url,init,sub,label))
  }
  const auth={authorization:'Bearer '+cfg.apiKey}
  const submit=cfg.baseUrl+submitPath
  const data=await step(submit,{
    method:'POST',headers:{...auth,'content-type':'application/json','X-DashScope-Async':'enable'},
    body:JSON.stringify({model:cfg.model,input:{prompt},parameters:{size:cfg.size,n:1}}),
  },'通义万相提交失败')
  const id=data.output?.task_id
  taskStatus(data)
  if (typeof id!=='string' || !/^[A-Za-z0-9_-]{1,128}$/u.test(id)) throw new PaintError('通义万相没有返回 task_id','unknown')
  const poll=new URL(submit)
  poll.pathname=poll.pathname.slice(0,-submitPath.length)+'/api/v1/tasks/'+id
  const pause=opts.pollMs===0 ? 1 : delay(opts.pollMs ?? 2000,30_000)
  const sleep=()=>opts.sleep ? opts.sleep(pause,signal) : wait(pause,undefined,{signal})
  let retried=false
  for (let i=0;i<300;i++) {
    signal.throwIfAborted()
    let body
    try {
      body=await step(poll.href,{method:'GET',headers:auth},'通义万相查询失败')
    } catch (error) {
      // 已有任务号才允许补查一次。和原轮询共用截止时间，不重投绘制。
      if (!error.retryPoll || retried) uncertain(error)
      retried=true
      await sleep()
      continue
    }
    const status=taskStatus(body,id)
    if (status==='SUCCEEDED') {
      const output=body.output
      const first=Array.isArray(output.results) && output.results.find(item=>item && !unsuccessful(item.code) && !item.error && !imageRefused(item) &&
        typeof item.url==='string' && /^https?:\/\//iu.test(item.url))
      if (!first) {
        const refused=Array.isArray(output.results) && output.results.find(imageRefused)
        if (refused) throw badImage(true,paintIssue(refused))
        throw new PaintError('通义万相任务成功了但没有图片链接','image-unavailable')
      }
      return resultImage(first.url,cfg,opts,signal).catch(uncertain)
    }
    await sleep()
  }
  throw new PaintError('通义万相等太久了','timeout')
}

/** 未配置时静默返回 null。真实请求限时、可取消，错误只交付本地固定文案和错误码。 */
export async function paint(cfg,prompt,opts={}) {
  const dash=normalizeProtocol(cfg?.protocol)==='dashscope'
  const baseUrl=imageServiceBase(cfg?.baseUrl ?? '',cfg?.protocol)
  if (![cfg?.model,cfg?.apiKey].every(v=>typeof v==='string' && v.trim()) || (!baseUrl && !cfg.baseUrl)) return null
  const progress={}
  const request=(url,init,signal,label,limit)=>paintJson(opts.fetchFn ?? fetch,url,init,signal,label,limit,progress)
  function report(error) {
    if (error.code==='timeout' && progress.pendingRefusal) error=new PaintError(error.message,'timeout',true,progress.pendingRefusal)
    try { opts.onError?.(error.message,error.code,error.noFallback,error.issue) } catch { /* 诊断失败不能触发重投 */ }
  }
  try {
    if (!baseUrl) throw new PaintError('画图服务地址无效','failed',true,'endpoint')
    if (typeof prompt!=='string' || !prompt.trim() || prompt.includes('\0') ||
        !prompt.isWellFormed()) throw new PaintError('画图提示词无效','failed',true)
    const options={...cfg,baseUrl,dash,request,size:sizeOf(opts.size ?? cfg.size,dash)}
    const limit=dash ? TIMEOUT_MS.dashscopeTotal : TIMEOUT_MS.paint
    const text=prompt.slice(0,dash?800:4000).replace(/[\ud800-\udbff]$/u,'')
    const result=await bounded(opts.signal,delay(opts.timeoutMs,limit),signal=>
      (dash ? paintDashscope : paintOpenAI)(options,text,opts,signal),dash?'通义万相等太久了':'画图请求超时')
    if (opts.signal?.aborted) throw new PaintError('已取消画图','cancelled')
    if (result.ephemeral) report(new PaintError(dash
      ? '图片下载转存失败，只存链接（24 小时后失效）' : '图片下载转存失败，只保留临时链接','image-unavailable'))
    return result
  } catch (error) {
    report(error instanceof PaintError ? error : new PaintError('无法取得画图结果，请检查服务配置与网络'))
    return null
  }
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
