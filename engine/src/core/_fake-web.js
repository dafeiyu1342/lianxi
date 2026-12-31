// src/core/_fake-web.js
// 测试用的假网络（不是测试文件：文件名不以 .test.js 结尾，node --test 不会把它当测试跑）。
// 所有涉及搜索 / 下载 / 画图的测试都应该用它，**不许真的连网**。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createBrain } from './brain.js'

/** 一个「公网」的假 DNS：所有域名都解析到一个公网地址（example.com 的官方示例 IP，测试夹具，非真实服务）。 */
export const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }] // sensitive-ok

export const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

// 只测原稿与外部协议，关闭与这组测试无关的本地补画。双通道另测真实画笔。
export function fakeStudio(dataRoot) {
  let service
  const brain=createBrain({dataRoot,paintLookup:publicLookup,paintFetch:(...args)=>service(...args)})
  Object.assign(brain.config,{modelEnabled:false,embedMode:'off',localDrawingEnabled:false})
  const run=(action,body)=>brain.studio.run({action,...body})
  async function approve(text,fetchFn) {
    const windowId='studio-fixture'
    await brain.receive({windowId,payload:'想画一幅画'})
    assert.equal(brain.jotIdea(windowId,{kind:'draft',text}),'saved')
    brain.endTurn(windowId)
    const {id}=run('drafts.list').items[0]
    const {draft,configToken}=run('drafts.get',{id})
    const requestId=randomUUID()
    service=fetchFn
    const result=run('paint.start',{requestId,draftId:id,expectedVersion:draft.version,configToken,confirmed:true})
    if (!result.ok) {
      assert.ok(['not-configured','disabled'].includes(result.reason),result.reason)
      return null
    }
    for (let i=0;i<100;i++) {
      const {job}=run('paint.status',{requestId})
      if (job.state!=='running') return job.paintingId ? brain.paintings.get(job.paintingId) : null
      await new Promise(resolve=>setImmediate(resolve))
    }
    throw Error('模拟画图未结束')
  }
  return {brain,approve}
}

/** 必应结果页（只含 b_algo 条目，够 parseBing 用）。 */
export function bingPage(items) {
  return `<html><body><ol id="b_results">${items.map((r) => `<li class="b_algo" data-id><h2><a target="_blank" href="${r.url}">${r.title}</a></h2><div class="b_caption"><p>${r.snippet || ''}</p></div></li>`).join('')}</ol></body></html>`
}

/** 360 结果页（genericResults 用：指向别的网站的 <a>，标题 ≥ 6 个字）。 */
export function so360Page(items) {
  return `<html><body>${items.map((r) => `<div class="res"><a href="https://m.so.com/jump?u=${encodeURIComponent(r.url)}">${r.title}</a> <span>${r.snippet || ''}</span></div>`).join('')}</body></html>`
}

/** 一个像样的 Response 假对象。 */
export function resp({ status = 200, body = '', json = undefined, headers = {}, bytes = null } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  const buf = bytes || Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => h[String(k).toLowerCase()] ?? null },
    json: async () => (json !== undefined ? json : JSON.parse(buf.toString('utf8'))),
    text: async () => buf.toString('utf8'),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  }
}

/**
 * 按网址分发的假 fetch。routes：[[匹配（字符串包含 / 正则）, (url, init) => Response | Error]]。
 * 没有路由匹配的请求会抛错（防止测试悄悄连网或漏了一条路由）。记录所有请求在 calls 里。
 */
export function router(routes) {
  const calls = []
  const fetchFn = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    for (const [m, handler] of routes) {
      if (typeof m === 'string' ? String(url).includes(m) : m.test(String(url))) {
        const r = await handler(String(url), init)
        if (r instanceof Error) throw r
        return r
      }
    }
    throw new Error(`假网络没有这条路由：${url}`)
  }
  fetchFn.calls = calls
  return fetchFn
}
