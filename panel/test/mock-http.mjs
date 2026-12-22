// test/mock-http.mjs
// 统一的「像浏览器一样调用一条路由」的辅助：resource 和 handler 都支持。
//
// 为什么需要它：panel 的 /config、/secret 是 handler（POST 动作，resource 只应 GET），
// 而 /status 是 resource。测试要能对两者用同一种「发一个 Request、拿一个 Response」的写法。
// 这里把 handler 需要的 Node 风格 req/res 最小面补齐，喂给 handler，再收成 Response。

import { EventEmitter } from 'node:events'

// 模拟宿主鉴权后的第三个实参。调用方必须显式传入，省略时仍然没有身份。
export const TEST_OWNER = Object.freeze({ principal: Object.freeze({ kind: 'owner' }), signal: new AbortController().signal })

/** 把 route（resource 或 handler）当 HTTP 调用，返回 Response。 */
export async function invokeRoute(route, request, peer) {
  if (typeof route?.resource === 'function') return await route.resource(request, peer)
  if (typeof route?.handler === 'function') return await invokeHandler(route.handler, request, peer)
  throw new Error(`路由没有 resource 也没有 handler：${route?.path}`)
}

async function invokeHandler(handler, request, peer) {
  const method = request.method || 'GET'
  const headers = {}
  request.headers.forEach((v, k) => { headers[String(k).toLowerCase()] = v })
  const url = new URL(request.url)
  headers.host ??= url.host
  const bodyBuf = Buffer.from(await request.arrayBuffer())

  // fake req：Node IncomingMessage 的最小面（method / headers / 读 body 的 data·end·error 流）
  const reqEmitter = new EventEmitter()
  const req = {
    method,
    url: url.pathname + url.search,
    headers,
    socket: { encrypted: url.protocol === 'https:' },
    on(ev, fn) { reqEmitter.on(ev, fn); return this },
    once(ev, fn) { reqEmitter.once(ev, fn); return this },
    destroy() {},
  }

  // fake res：收集 status / headers / body，模拟 writeHead·write·end
  const resEmitter = new EventEmitter()
  const resHeaders = {}
  const chunks = []
  const res = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(status, hdrs) { this.statusCode = status; Object.assign(resHeaders, hdrs); this.headersSent = true },
    write(chunk) { if (chunk !== undefined && chunk !== null) chunks.push(Buffer.from(chunk)); return true },
    end(chunk) { if (chunk !== undefined && chunk !== null) chunks.push(Buffer.from(chunk)); this.writableEnded = true; resEmitter.emit('end') },
    on(ev, fn) { resEmitter.on(ev, fn); return this },
  }

  // 先调 handler：它同步执行到 await readJsonBody(req) 时已注册好 data/end 监听，然后才喂 body
  const result = handler(req, res, peer)
  reqEmitter.emit('data', bodyBuf)
  reqEmitter.emit('end')
  await result

  const buf = Buffer.concat(chunks)
  return new Response(buf, {
    status: res.statusCode,
    headers: { 'content-type': resHeaders['content-type'] || 'application/json; charset=utf-8' },
  })
}

/** 收集一个 resource 或 handler 路由返回的 { status, body }（body 已 JSON.parse）。 */
export async function invokeJson(route, request, peer) {
  const response = await invokeRoute(route, request, peer)
  let body = null
  try { body = await response.json() } catch { body = null }
  return { status: response.status, body }
}
