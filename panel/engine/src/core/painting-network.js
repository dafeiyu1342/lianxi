// 画图服务端点由所有者配置，结果链接来自模型。两类请求不共享头、认证或重定向规则。
import { lookup as dnsLookup } from 'node:dns/promises'
import { get as httpGet } from 'node:http'
import { get as httpsGet } from 'node:https'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { blockedAddress } from './ip-guard.js'
import { IMAGE_BYTES, IMAGE_MIME, imageFormat } from './painting-image.js'

export class PaintError extends Error {
  constructor(message, code='failed', noFallback=false, issue) {
    super(message)
    this.code=code
    this.noFallback=noFallback
    this.issue=issue
  }
}

// 总时限覆盖 DNS、等待轮询和读完响应体。注入的 fetch 或 sleep 不响应取消时仍能按时退出。
export async function bounded(parent, ms, run, message='画图请求超时') {
  const controller=new AbortController()
  const signal=controller.signal
  const abort=() => controller.abort(new PaintError('已取消画图','cancelled'))
  if (parent?.aborted) throw new PaintError('已取消画图','cancelled')
  const stopped=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))
  parent?.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(()=>controller.abort(new PaintError(message,'timeout')),ms)
  try {
    return await Promise.race([run(signal),stopped])
  } finally {
    clearTimeout(timer)
    parent?.removeEventListener('abort',abort)
  }
}

const header = (res,key) => res?.headers?.get?.(key)
const cancel = stream => {
  try { stream?.cancel?.().catch(()=>{}) } catch {}
}

async function limitedBytes(res, limit, signal) {
  signal.throwIfAborted()
  if (Number(header(res,'content-length'))>limit) {
    cancel(res.body)
    throw new PaintError('画图响应过大')
  }
  if (!res.body?.getReader) {
    const bytes=Buffer.from(await res.arrayBuffer())
    if (bytes.length>limit) throw new PaintError('画图响应过大')
    return bytes
  }
  const reader=res.body.getReader()
  const abort=()=>cancel(reader)
  signal.addEventListener('abort',abort,{once:true})
  // 小块传输也按字节约束内存，不能为每个字节各保留一个 Buffer。
  let bytes=Buffer.alloc(0), size=0, empty=0
  try {
    for (;;) {
      const {done,value}=await reader.read()
      signal.throwIfAborted()
      if (done) return bytes.subarray(0,size)
      if (!(value instanceof Uint8Array)) throw new PaintError('图片响应格式无效')
      empty=value.length ? 0 : empty+1
      if (empty>64) throw new PaintError('画图服务返回空数据')
      const next=size+value.length
      if (next>limit) throw new PaintError('画图响应过大')
      if (next>bytes.length) {
        const larger=Buffer.alloc(Math.min(limit,Math.max(4096,next,bytes.length*2)))
        bytes.copy(larger,0,0,size)
        bytes=larger
      }
      bytes.set(value,size)
      size=next
    }
  } catch (error) {
    cancel(reader)
    throw error
  } finally {
    signal.removeEventListener('abort',abort)
    reader.releaseLock()
  }
}

// 只返回已知分类。内容和权限拒绝优先于同时出现的额度说明，原文不进入回执或画笔。
const blockedIssues=new Set(['policy','auth','access','invalid_request','size'])
const uncertainStatus=status=>[408,502,504,520,522,524].includes(status)
function serviceStatus(data) {
  const code=data?.error?.code ?? data?.code
  if ((typeof code==='string' || typeof code==='number') && /^[45]\d\d$/u.test(code)) return Number(code)
  if ([code,data?.error?.type,data?.type].some(value=>typeof value==='string' && /^(?:gateway|upstream)[ _-]?timeout$/iu.test(value))) return 504
}
export function paintIssue(data,status=serviceStatus(data),detail) {
  const text=[data,data?.error,detail].flatMap(v=>[v,v?.code,v?.type,v?.message,v?.finish_reason])
    .filter(v=>typeof v==='string').map(v=>v.slice(0,16384)).join('|').replace(/[\s_-]/gu,'').toLowerCase()
  if (status===451 || /contentpolicy|contentfilter|safety(?:violation|block)|moderation(?:block|reject)|datainspectionfailed|inappropriatecontent|内容(?:违规|审核未通过|不合规)/u.test(text)) return 'policy'
  if (status===401 || /unauthorized|invalidapikey|authenticationerror|incorrectapikey|invalidaccesskey/u.test(text)) return 'auth'
  if (/permissiondenied|accessdenied|forbidden|权限不足|无权访问/u.test(text)) return 'access'
  if (/invalidsize|unsupportedsize|invalidresolution|尺寸不支持/u.test(text)) return 'size'
  if (/invalid(?:parameter|argument|prompt)|参数错误/u.test(text)) return 'invalid_request'
  if (/insufficient(?:quota|balance)|quota(?:exceeded|exhausted)|arrearage|(?:余额|额度)(?:不足|已用完|已耗尽)/u.test(text)) return 'quota'
  if (status===403) return 'access'
  if (/modelnotfound|modelnotexist|invalidmodel|unsupportedmodel|模型不存在/u.test(text)) return 'model'
  if (status===402) return 'quota'
  if ([data,data?.error].some(v=>v?.type==='invalid_request_error' || v?.code==='invalid_request_error')) {
    return (data?.error?.param ?? data?.param)==='size' ? 'size' : 'invalid_request'
  }
  if (status===429 || /ratelimit|throttling/u.test(text)) return 'rate_limit'
  if (status===404 || status===405 || (status>=300 && status<400)) return 'endpoint'
  if (status===408 || status===504 || status===524) return 'timeout'
  if (status===400 || status===422) return 'invalid_request'
  if (status>=500) return 'upstream'
}

export const paintRefused=data=>blockedIssues.has(paintIssue(data))
export function paintRejection(message,data,httpStatus,detail,blocked=false) {
  const status=serviceStatus(data)
  let issue=paintIssue(data,httpStatus,detail)
  if (httpStatus && status && !blockedIssues.has(issue) && issue!=='quota') issue=paintIssue(data,status,detail)
  const denied=blocked || blockedIssues.has(issue)
  // 网关有时用普通 500 包住下游的 504。明确拒绝和额度不足仍按各自的规则处理。
  const uncertain=!denied && issue!=='quota' && (uncertainStatus(status) || uncertainStatus(httpStatus))
  return new PaintError(message,uncertain?'unknown':'failed',denied,issue)
}

export async function paintJson(fetchFn, url, init, signal, label, limit=512*1024, progress={}) {
  signal.throwIfAborted()
  let res
  try {
    res=await fetchFn(url,{...init,signal,redirect:'manual',credentials:'omit'})
  } catch {
    // 已交给传输层但没收到响应头，无法从本机判断服务是否接受了任务。
    signal.throwIfAborted()
    throw new PaintError('无法取得画图结果，请核对服务记录','unknown',false,'network')
  }
  signal.throwIfAborted()
  if (!res?.ok || res.redirected || res.status>=300) {
    const status=Number.isInteger(res?.status) && res.status>=100 && res.status<=599 ? ' '+res.status : ''
    const blocked=res?.redirected || [401,451].includes(res?.status) || (res?.status>=300 && res.status<400)
    let detail,data
    if (!blocked && res?.body?.getReader && res.status>=400) {
      // 正文可以澄清额度不足。读完前若被总时限或查询时限截断，仍遵守已收到的拒绝状态。
      const issue=paintIssue(null,res.status)
      if (blockedIssues.has(issue)) progress.pendingRefusal=issue
      try {
        detail=new TextDecoder().decode(await limitedBytes(res,16384,signal))
        if (detail.trimStart().startsWith('{')) data=JSON.parse(detail)
      }
      catch { signal.throwIfAborted() }
      delete progress.pendingRefusal
    } else cancel(res?.body)
    const error=paintRejection(label+status,data,res?.status,detail,blocked)
    error.retryPoll=init.method==='GET' && !error.noFallback && error.issue!=='quota' &&
      ([429,502,504].includes(res?.status) || [502,504].includes(serviceStatus(data))) && !header(res,'retry-after')
    throw error
  }
  if (Number(header(res,'content-length'))>limit) {
    cancel(res.body)
    throw new PaintError('画图响应过大','unknown')
  }
  let data
  try {
    if (res.body?.getReader || typeof res.json!=='function') {
      const raw=await limitedBytes(res,limit,signal)
      data=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(raw))
    } else {
      // 兼容只提供 json() 的旧宿主测试适配器。
      data=await res.json()
      if (Buffer.byteLength(JSON.stringify(data))>limit) throw new PaintError('画图响应过大')
    }
  } catch (err) {
    // 成功响应的正文可能在途丢失。保留取消和超时，不把断流当成服务拒绝。
    signal.throwIfAborted()
    throw new PaintError(err instanceof PaintError ? err.message : '画图服务没有返回有效的 JSON','unknown')
  }
  signal.throwIfAborted()
  if (!data || typeof data!=='object' || Array.isArray(data)) throw new PaintError('画图服务返回异常','unknown')
  return data
}

const unsafe = () => new PaintError('不能访问本机、内网或不安全的图片地址','image-unavailable',true)
const hostname = url => url.hostname.replace(/^\[|\]$/gu,'').replace(/\.$/u,'')
export function resultUrl(value, secret, base) {
  if (typeof value!=='string' || !value || value.length>8192 || /[\s\\\p{Cc}]/u.test(value)
      || (!base && !/^https?:\/\//iu.test(value))) throw unsafe()
  let url
  try {
    url=new URL(value,base)
    const decoded=decodeURIComponent(url.href)
    if ((secret.length>=4 && (decoded.includes(secret) || url.href.includes(secret)
        || url.hostname.includes(secret.toLowerCase())))
        || [...url.searchParams.values()].includes(secret)) throw unsafe()
  } catch { throw unsafe() }
  if (!['https:','http:'].includes(url.protocol) || url.username || url.password
      || (base?.protocol==='https:' && url.protocol!=='https:')) throw unsafe()
  const host=hostname(url)
  if (isIP(host) ? blockedAddress(host) : !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|localdomain|home\.arpa)$/iu.test(host)) throw unsafe()
  url.hash=''
  return url
}

// 默认网络路径沿用 URL 的 Host 和 TLS 证书校验，但建连时只使用本次已经检查过的地址。
// 不让 HTTP 客户端第二次解析主机名，也不复用已有代理或认证连接。
function pinnedGet(url, signal, headers, addresses) {
  return new Promise((resolve,reject)=>{
    const get=url.protocol==='https:' ? httpsGet : httpGet
    const req=get(url,{
      signal,headers,agent:false,
      lookup(_host,options,done) {
        if (options.all) done(null,addresses)
        else done(null,addresses[0].address,addresses[0].family)
      },
    }, res=>{
      const status=res.statusCode
      resolve({status,ok:status>=200 && status<300,headers:{get:key=>res.headers[key]},body:Readable.toWeb(res)})
    })
    req.on('error',reject)
  })
}

export async function downloadPainting(start, secret, {fetchFn=fetch,lookup=dnsLookup}, signal) {
  const headers={accept:'image/png,image/jpeg,image/webp,image/gif','accept-encoding':'identity'}
  let url=start
  for (let hop=0;hop<=5;hop++) {
    signal.throwIfAborted()
    const host=hostname(url)
    const answers=isIP(host) ? [{address:host}] : await lookup(host,{all:true})
    signal.throwIfAborted()
    if (!Array.isArray(answers) || !answers.length || answers.some(a=>!isIP(a?.address) || blockedAddress(a.address))) throw unsafe()
    const addresses=answers.map(({address})=>({address,family:isIP(address)}))
    let res
    try {
      res=await (fetchFn===fetch ? pinnedGet(url,signal,headers,addresses)
        : fetchFn(url.href,{method:'GET',headers,signal,redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer'}))
    } catch {
      signal.throwIfAborted()
      return null
    }
    signal.throwIfAborted()
    if (res?.redirected) { cancel(res.body); throw unsafe() }
    if ([301,302,303,307,308].includes(res?.status)) {
      cancel(res.body)
      url=resultUrl(header(res,'location'),secret,url)
      continue
    }
    if (!res?.ok || res.status>=300) {
      cancel(res?.body)
      if (res?.status>=400 && res.status<600) return null
      throw unsafe()
    }
    const bytes=await limitedBytes(res,IMAGE_BYTES,signal)
    const ext=imageFormat(bytes)
    const type=String(header(res,'content-type') || '').split(';')[0].trim().toLowerCase()
    if (!ext || (type && type!=='application/octet-stream' && type!==IMAGE_MIME[ext] && !(type==='image/jpg' && ext==='jpg'))) {
      throw new PaintError('下载结果不是支持的图片','image-unavailable')
    }
    return {b64:bytes.toString('base64'),ext}
  }
  throw unsafe()
}
