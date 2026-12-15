// src/index.js
// Host 半边 —— 鲢汐面板的服务端。
//
// 职责：
//   1. 拉起鲢汐（在 DSH 进程里，成为一个插件）
//   2. 注册三条 HTTP 路由，把引擎能力以窄接口暴露给浏览器面板
//   3. 插件卸载时停掉引擎
//
// 为什么不走 Typert Remote：那条路要生成 typert.host.js / typert.remote-client.js
// （需要 dsh-typert-generator），对「不装东西、代码拿走就能用」这个诉求太重。
// webServer 的 resource 路由是普通 Fetch 语义，浏览器同源 fetch 直接调，
// 零构建、零代码生成。
//
// 路由（都挂在 /api/lianxi 前缀下）：
//   GET  /api/lianxi/status   → 引擎状态快照（只读）
//   GET  /api/lianxi/config   → 当前配置 + 密钥状态（密钥只有掩码）
//   POST /api/lianxi/config   → 精确字段合并写配置
//   POST /api/lianxi/secret   → 写密钥明文（响应只回掩码）；body 可带 name：main（默认）| image | search

import { EngineHost } from './engine.js'
import { StatusWatcher, sseFrame } from './watch.js'
import { createNerve } from './nerve.js'
import { createSection, SECTION_NAME } from './cognition.js'
import { createWorkNote } from './work-note.js'

export { SECTION_NAME }

// 神经接线需要 agents（传出路由 + followup）；webServer 面板已经在用，这里一并显式声明。
export const inject = ['agents', 'webServer', 'llm', 'systemPrompt']

/** 路由前缀。改动这里要同步改 client 里的 API_BASE。 */
export const API_BASE = '/api/lianxi'

/** 具名密钥：画图 / 搜索各一把，和主密钥分开存。 */
const NAMED_SECRETS = ['image', 'search']

/**
 * 配置字段的取值校验。白名单只管「哪些字段能改」，这里管「改成什么算合法」。
 * 返回错误文案；合法返回 null。
 */
const FIELD_RULES = {
  imageProvider: (v) => (['openai', 'custom'].includes(v) ? null : '画图服务只能是 openai / custom'),
  searchProvider: (v) => (['tavily', 'free'].includes(v) ? null : '搜索服务只能是 tavily / free'),
  imageApiEndpoint: (v) => endpointError(v),
  searchApiEndpoint: (v) => endpointError(v),
  imageModel: (v) => (typeof v === 'string' && v.length <= 100 && !/[\r\n]/.test(v) ? null : '模型名最长 100 个字符，不能换行'),
  imageEnabled: (v) => (typeof v === 'boolean' ? null : '开关只能是 true / false'),
  retentionEnabled: (v) => (typeof v === 'boolean' ? null : '开关只能是 true / false'),
  retentionDays: (v) => retentionDaysError(v),
  // 真实模型（规格 2.5 / 2.6）：接一个 OpenAI 兼容的 /chat/completions
  modelEnabled: (v) => (typeof v === 'boolean' ? null : '开关只能是 true / false'),
  chatChannel: (v) => (typeof v === 'string' && v.length <= 64 && !/[\r\n]/.test(v) ? null : '渠道标识最长 64 个字符，不能换行'),
  chatChannelName: (v) => (typeof v === 'string' && v.length <= 80 && !/[\r\n]/.test(v) ? null : '渠道名称最长 80 个字符，不能换行'),
  chatHostProvider: (v) => (typeof v === 'string' && v.length <= 80 && !/[\r\n]/.test(v) ? null : '宿主渠道名最长 80 个字符，不能换行'),
  chatApiEndpoint: (v) => endpointError(v),
  chatModel: (v) => (typeof v === 'string' && v.length <= 100 && !/[\r\n]/.test(v) ? null : '模型名最长 100 个字符，不能换行'),
  chatHeaders: (v) => chatHeadersError(v),
  chatChannels: (v) => chatChannelsError(v),
  chatDiscoveredModels: (v) => chatDiscoveredModelsError(v),
  chatAutoConnect: (v) => (typeof v === 'boolean' ? null : '开关只能是 true / false'),
  modelTimeoutMs: (v) => (Number.isInteger(v) && v >= 1000 && v <= 600000 ? null : '超时必须是 1000~600000 的整数（毫秒）'),
  modelMaxTokens: (v) => (Number.isInteger(v) && v >= 16 && v <= 32000 ? null : '最大字数必须是 16~32000 的整数'),
  modelTemperature: (v) => (v === null || v === undefined || v === '' ? null : (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 2 ? null : '温度必须是 0~2 的数')),
  workModeEnabled: (v) => (typeof v === 'boolean' ? null : '开关只能是 true / false'),
  // 嵌入：local / cloud（目前同一个本地模型）/ off（只用字面检索）
  embedMode: (v) => (['local', 'cloud', 'off'].includes(v) ? null : '嵌入方式只能是 local / cloud / off'),
  // 语义召回门槛：0.4~0.9 都好用；给个宽区间挡住 -1、2 这种明显不对的
  embedFloor: (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0.2 && v <= 0.95 ? null : '门槛必须是 0.2~0.95 的数'),
}

/** 自定义请求头校验：{ HeaderName: HeaderValue }，最多 20 项，键名符合 HTTP header token，值不含换行。 */
function chatHeadersError(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return '自定义请求头必须是键值对象'
  const entries = Object.entries(value)
  if (entries.length > 20) return '自定义请求头最多 20 项'
  for (const [k, v] of entries) {
    if (typeof k !== 'string' || k.trim().length === 0 || k.length > 100) return '请求头名称必须是 1~100 个字符'
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(k.trim())) return `非法请求头名称：${k}`
    if (typeof v !== 'string' || v.length > 1000 || /[\r\n]/.test(v)) return `请求头 ${k} 的值必须是文本（≤1000 字符且不含换行）`
  }
  return null
}

/** 已保存的自定义渠道预设列表校验：最多 20 个渠道，绝不含 apiKey 明文字段。 */
function chatChannelsError(value) {
  if (!Array.isArray(value)) return '自定义渠道列表必须是数组'
  if (value.length > 20) return '自定义渠道最多保存 20 个'
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return '每个渠道项必须是对象'
    if ('apiKey' in item || 'secret' in item || 'key' in item) return '渠道配置中禁止直接存放明文密钥'
    if (typeof item.id !== 'string' || item.id.trim().length === 0 || item.id.length > 64 || /[\r\n]/.test(item.id)) return '渠道 id 必须是 1~64 个字符'
    if (typeof item.name !== 'string' || item.name.trim().length === 0 || item.name.length > 80 || /[\r\n]/.test(item.name)) return '渠道名称必须是 1~80 个字符'
    if (item.endpoint !== undefined && endpointError(item.endpoint)) return endpointError(item.endpoint)
    if (item.model !== undefined && (typeof item.model !== 'string' || item.model.length > 100 || /[\r\n]/.test(item.model))) return '渠道默认模型名不合法'
    if (item.hostProvider !== undefined && (typeof item.hostProvider !== 'string' || item.hostProvider.length > 80 || /[\r\n]/.test(item.hostProvider))) return '渠道宿主 provider 名不合法'
    if (item.headers !== undefined) {
      const hErr = chatHeadersError(item.headers)
      if (hErr) return hErr
    }
    if (item.models !== undefined) {
      const mErr = chatDiscoveredModelsError(item.models)
      if (mErr) return mErr
    }
  }
  return null
}

/** 已拉取/缓存的模型列表校验：最多 200 个模型。 */
function chatDiscoveredModelsError(value) {
  if (!Array.isArray(value)) return '已获取模型列表必须是数组'
  if (value.length > 200) return '已获取模型列表最多保存 200 个'
  for (const m of value) {
    if (typeof m === 'string') {
      if (m.length === 0 || m.length > 120 || /[\r\n]/.test(m)) return '模型 ID 不合法'
    } else if (m && typeof m === 'object' && !Array.isArray(m)) {
      if (typeof m.id !== 'string' || m.id.length === 0 || m.id.length > 120 || /[\r\n]/.test(m.id)) return '模型 ID 不合法'
      if (m.name !== undefined && (typeof m.name !== 'string' || m.name.length > 160 || /[\r\n]/.test(m.name))) return '模型显示名称不合法'
    } else {
      return '模型项必须是字符串或 { id, name } 对象'
    }
  }
  return null
}

/** 日志清理的保留天数：{ 类别: 0~3650 的整数 }，类别只能是约定的几类；0 = 这一类永不清理。 */
const RETENTION_KINDS = ['events', 'evidence', 'review', 'audit', 'contextual']
function retentionDaysError(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return '保留天数必须是对象，如 { events: 30 }'
  for (const [kind, days] of Object.entries(value)) {
    if (!RETENTION_KINDS.includes(kind)) return `不认识的清理类别：${kind}（可选：${RETENTION_KINDS.join(' / ')}）`
    if (!Number.isInteger(days) || days < 0 || days > 3650) return `${kind} 的保留天数必须是 0~3650 的整数（0 = 永不清理）`
  }
  return null
}

/** 端点：空（用默认）或 http(s) 地址。挡掉 javascript:、file:、带空白的值。 */
function endpointError(value) {
  if (value === '') return null
  if (typeof value !== 'string' || value.length > 300) return '端点太长或不是文本'
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return '端点必须是 http(s):// 开头、不含空白的地址（留空表示用默认）'
  return null
}

/** SSE 心跳周期（毫秒）。只发注释行，不触发浏览器的 message 事件。 */
const KEEPALIVE_MS = 15000

/**
 * 插件配置。
 *
 * engineRoot 指向鲢汐源码目录（里面有 src/index.js）。
 * dataRoot 指向引擎的数据目录（config.json / sqlite / 密钥都在这儿）。
 */
/**
 * 插件配置的 schema。
 *
 * **必须是 Schema 而不是普通的默认值对象**：cordis 启动插件时会调
 * `plugin.Config["~standard"].validate(config)` 把用户配置补上默认值并校验；
 * 导出普通对象的话 `Config["~standard"]` 是 undefined，插件启动就抛
 * `Cannot read properties of undefined (reading 'validate')`，整个面板一个字都加载不出来。
 * DSH 用的标准 schema 实现是 schemastery（loader 里按 `vendor === 'schemastery'` 认）。
 *
 * schemastery 由宿主提供（profiles/web/node_modules 里有），不写进本包的依赖：
 * 这个包是「拷进去就能用」的本地 bundle，不该带一份自己的 schema 库。
 */
async function loadSchema() {
  // 本包是 link 进 profile 的（自己没有 node_modules），schemastery 由宿主提供。
  // ESM 的 import 只从本文件往上找，从 link 过去的位置找不到；用 createRequire 从 profile 目录解析。
  const { createRequire } = await import('node:module')
  const { dirname: dirOf, join: joinPath } = await import('node:path')
  const here = dirOf(new URL(import.meta.url).pathname)
  // 按可能性排序：显式给的 profile 目录 → 本包被 link 进的那个 profile（从本包的路径反推不到，
  // 所以认 DSH 自己的环境变量 / 默认位置）→ 当前工作目录
  const dshHome = process.env.DSH_HOME || joinPath(process.env.HOME || '/root', '.dsh')
  const candidates = [
    process.env.DSH_PROFILE_ROOT,
    process.env.DSH_PROFILE,
    process.env.LIANXI_PROFILE_ROOT,
    joinPath(dshHome, 'profiles', 'web'),
    dshHome,
    joinPath(here, '..'),
    process.cwd(),
  ].filter((x) => typeof x === 'string' && x.length > 0).map((dir) => joinPath(dir, 'package.json'))
  for (const base of candidates) {
    try {
      const req = createRequire(base)
      const m = req('schemastery')
      return m.default ?? m
    } catch { /* 换下一个 */ }
  }
  // 找不到就用内置极简替身。真环境（DSH profile）一定有 schemastery，走上面的 return；
  // 只有无宿主的测试/CI 环境会落到这里——那些环境里 apply() 从不调用 Config.validate，
  // 替身只需满足「导出的是 Schema 而非普通对象」这一条，cordis 启动时才用真 schema。
  // 链式 API（.default / .description）照 schemastery 的形态给最小实现。
  const metaOf = (type, meta = {}) => ({ type, meta, default: (d) => metaOf(type, { ...meta, default: d }), description: (s) => metaOf(type, { ...meta, description: s }) })
  return {
    string: () => metaOf('string'),
    object: (shape) => ({
      type: 'object',
      meta: { shape },
      default: (d) => ({ type: 'object', meta: { shape, default: d } }),
      description: (s) => ({ type: 'object', meta: { shape, description: s } }),
      '~standard': {
        version: 1, vendor: 'schemastery',
        validate: (value) => {
          const out = { ...(value || {}) }
          for (const [k, v] of Object.entries(shape || {})) {
            if (out[k] === undefined && v?.meta?.default !== undefined) out[k] = v.meta.default
          }
          return out
        },
      },
    }),
  }
}
const Schema = await loadSchema()

export const Config = Schema.object({
  engineRoot: Schema.string().default('').description('鲢汐源码目录（含 src/index.js）'),
  dataRoot: Schema.string().default('').description('引擎数据目录（config.json / 记忆库 / 密钥）'),
})

/** 把任意值变成 JSON 安全的结构（丢掉 undefined、循环引用、函数）。 */
function jsonSafe(value) {
  return JSON.parse(JSON.stringify(value ?? null))
}

/** 统一的 JSON 响应。 */
function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

/**
 * 读 Node IncomingMessage 的 body（限长 1 MiB），解析成 JSON。
 * handler 拿不到 Fetch Request（没有 .json()），得自己读流。
 * 空 body → null；不是 JSON → 抛 'bad-json'；超长 → 抛 'too-large'。
 */
function readJsonBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let done = false
    const finish = (err, value) => { if (!done) { done = true; err ? reject(err) : resolve(value) } }
    req.on('data', (c) => {
      size += c.length
      if (size > limit) return finish(new Error('too-large'))
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw.trim()) return finish(null, null)
      try { finish(null, JSON.parse(raw)) } catch { finish(new Error('bad-json')) }
    })
    req.on('error', (e) => finish(e instanceof Error ? e : new Error(String(e))))
  })
}

/** 往 Node ServerResponse 写 JSON（handler 用；content-length 按字节算，中文不截断）。 */
function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8')
  if (!res.headersSent && typeof res.writeHead === 'function') {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length })
  }
  res.end(buf)
}

/**
 * 宿主插件主体。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 宿主上下文。
 * @param {any} config - 插件配置。
 */
export async function apply(ctx, config) {
  const engine = new EngineHost({
    engineRoot: config.engineRoot || undefined,
    dataRoot: config.dataRoot || undefined,
    hostLlm: ctx.llm || null,
  })

  // 引擎加载失败不是致命错误：面板照常打开，只是每块都显示「引擎未加载」。
  await engine.start()
  if (engine.error !== null) {
    ctx.logger?.warn?.(`[lianxi-panel] 引擎未加载：${engine.error.message}`)
  }

  // 「鲢汐此刻」接进系统提示词：模型还是宿主那个模型、循环还是那个循环，
  // 但每轮喂给它的那段话由她自己的情绪、亲近度、惦记的事和记忆决定。
  // 引擎没加载 / 老引擎没有 cognition 时跳过（提示词里就没有这一段，其余照常）。
  if (engine.brain?.cognition) {
    try {
      const section = createSection({ cognition: engine.brain.cognition, logger: ctx.logger })
      const dispose = section.register(ctx)
      if (dispose) ctx.effect(() => dispose, 'lianxi-panel: 鲢汐此刻')
      // 消息进来先预取记忆（section 的组装是同步的，异步召回只能提前算）
      ctx.on('session/event', (sessionId, event) => {
        if (event?.type !== 'user/message') return
        // 只收「用户真说的话」：和 brain.receive 同一张分流表（source.kind = user / user-rpc）。
        // time-context / runtime-context / agent-instructions / skill-catalog 这类注入消息
        // 不是人话，不该当成「当下这句话」。
        if (engine.nerveRoute?.routeIncoming?.(event.data?.source?.kind) !== 'receive') return
        const text = (event.data?.content ?? [])
          .filter((p) => p?.type === 'text')
          .map((p) => p.text)
          .join('')
        if (text) {
          // DSH 传的是 Session 对象；取 id 字符串，跟神经接线一个套路
          const sid = typeof sessionId === 'string' ? sessionId : (sessionId?.id ?? null)
          void section.prime(sid, text)
        }
      })
      // 干活的事实进她的记忆：改了哪个文件、装了哪个插件，她自己判据记。
      const workNote = createWorkNote({ brain: engine.brain, logger: ctx.logger })
      ctx.on('session/event', (sessionId, event) => {
        try {
          workNote.onEvent(event)
        } catch (cause) {
          ctx.logger?.warn?.(`[lianxi-panel] 记录干活痕迹失败：${cause?.message ?? cause}`)
        }
      })
    } catch (cause) {
      ctx.logger?.warn?.(`[lianxi-panel] 鲢汐此刻没接进提示词（其余照常）：${cause?.message ?? cause}`)
    }
  }

  // 神经接线（规格 v1.3 G1/G3/G5）：引擎加载成功 + 有神经路由模块时，接 DSH 消息流。
  // 薄转发：session/event 分流进 brain.receive，speakQueue 经否决闸后 followup。
  // 引擎没加载 / 旧引擎没有 nerve-route 时跳过（面板照常，只是不接消息）。
  if (engine.brain !== null && engine.nerveRoute !== null) {
    // 神经接线失败不能连累插件（更不能连累宿主）：接不上就跳过，面板照常看数据。
    try {
      const nerve = createNerve({ ctx, brain: engine.brain, route: engine.nerveRoute, log: ctx.logger })
      nerve.start()
      ctx.effect(() => () => nerve.stop(), 'lianxi-panel: 神经接线')
    } catch (cause) {
      ctx.logger?.warn?.(`[lianxi-panel] 神经接线失败（面板照常）：${cause?.message ?? cause}`)
    }
  }

  // 变化检测：按引擎心跳采样，但只在可感知的变化出现时才推。
  // 没有连接时它也照常采样——指纹只有一份，谁连上来都从当前状态接上。
  const watcher = new StatusWatcher({
    read: () => engine.status(),
    intervalMs: 1000,
  })
  watcher.start(engine.brain?.bus)
  // 插件卸载时停掉采样器。
  ctx.effect(() => () => watcher.stop(), 'lianxi-panel: 状态观察者')

  // 状态路由：只读。给面板首屏用，也给 SSE 断线时兜底用。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/status`,
    resource: async () => {
      const status = engine.status()
      if (status === null) {
        return json({
          ok: false,
          reason: 'engine-unavailable',
          message: engine.error?.message ?? '引擎未加载',
        }, 503)
      }
      return json({ ok: true, status: jsonSafe(status) })
    },
  }), 'lianxi-panel: 状态路由')

  // 实时推送：SSE 长连接。数据一变就推一帧，不变就不推。
  //
  // 用 handler 而不是 resource：resource 只能回一次性 Response，
  // handler 独占整个响应生命周期，可以一直挂着往外写。
  // 宿主的 gzip 中间件明确放行 text/event-stream，不会把流缓冲住。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/events`,
    handler: (req, res) => {
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' })
        res.end()
        return
      }
      if (engine.brain === null) {
        res.writeHead(503, { 'content-type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ ok: false, reason: 'engine-unavailable' }))
        return
      }

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        // 本地回环部署时不需要；留着让中间代理别缓存。
        'x-accel-buffering': 'no',
      })
      // 安全写：连接已断 / 已结束就什么都不写。
      // 往死连接写会抛（ERR_STREAM_DESTROYED / WRITE_AFTER_END），而这条路径跑在事件回调
      // 和定时器里——抛出去就是未捕获异常，会把整个 DSH 进程带走。面板只是看客，不能有这种权力。
      let closed = false
      const send = (chunk) => {
        if (closed) return false
        try {
          if (res.writableEnded || res.destroyed) { closed = true; return false }
          res.write(chunk)
          return true
        } catch {
          closed = true
          return false
        }
      }

      // 注释行：告诉浏览器「连上了」，同时让首字节立刻出去。
      send(': connected\n\n')

      // 连上先给一帧完整状态，面板不用再单独拉一次 /status。
      const current = engine.status()
      if (current !== null) {
        send(sseFrame({ type: 'status', status: jsonSafe(current) }))
      }

      // 之后只在变化时推。推不动就退订，异常不外抛。
      const unsubscribe = watcher.subscribe((status, reason) => {
        try {
          if (!send(sseFrame({ type: 'status', reason, status: jsonSafe(status) }))) unsubscribe()
        } catch {
          closed = true
          unsubscribe()
        }
      })

      // 心跳注释行：让中间代理知道连接还活着。
      // 只发注释，不发 data，所以不会触发浏览器的 message 事件。
      const keepAlive = setInterval(() => {
        if (!send(': ping\n\n')) clearInterval(keepAlive)
      }, KEEPALIVE_MS)
      if (typeof keepAlive.unref === 'function') keepAlive.unref()

      const cleanup = () => {
        closed = true
        clearInterval(keepAlive)
        unsubscribe()
      }
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)
    },
  }), 'lianxi-panel: 实时推送路由')

  // 配置读写：GET 读（返回完整配置 + 密钥状态，只给掩码），POST 写（白名单 + 取值校验）。
  // 用 handler 而不是 resource：resource 只响应 HTTP GET/HEAD，POST 会被 webServer 直接 405；
  // 执行动作（写配置）必须走 handler。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/config`,
    handler: async (req, res) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        const status = engine.status()
        if (status === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
        return sendJson(res, 200, {
          ok: true,
          config: jsonSafe(status.config),
          // 兼容字段：以前「主密钥」单独存 secret.key。现在统一走凭据库（和画图/搜索一样），
          // 因为模型密钥（secret:main）就是从那里读的——两条路分叉会让面板存的密钥模型读不到。
          secret: jsonSafe(engine.namedSecretState('main')),
          // 三把密钥（主对话 / 画图 / 搜索）的状态：只有「配没配」和掩码
          secrets: {
            main: jsonSafe(engine.namedSecretState('main')),
            image: jsonSafe(engine.namedSecretState('image')),
            search: jsonSafe(engine.namedSecretState('search')),
          },
        })
      }
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (cause) {
        return sendJson(res, 400, { ok: false, reason: cause?.message === 'too-large' ? 'too-large' : 'bad-json' })
      }
      const { status, body: respBody } = writeConfigFromBody(engine, body)
      return sendJson(res, status, respBody)
    },
  }), 'lianxi-panel: 配置路由')

  // 模型列表（只读）：拉取 DSH 里已配置的模型，给面板的模型选择器用。
  // 数据从 ctx.llm 来：listProviders() 拿 provider（id/name），listModels() 拿模型，
  // listConfigurableProviders() 拿 baseURL（好自动填端点）。和网页版模型选择器同源。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/models`,
    handler: async (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (typeof ctx.llm?.listProviders !== 'function') {
        return sendJson(res, 200, { ok: true, providers: [] })
      }
      try {
        const providers = ctx.llm.listProviders() ?? []
        const configurable = (typeof ctx.llm.listConfigurableProviders === 'function' ? ctx.llm.listConfigurableProviders() : []) ?? []
        const baseUrlByProvider = new Map()
        for (const p of configurable) {
          const pid = p?.provider ?? p?.id
          if (pid && p?.defaultBaseURL) baseUrlByProvider.set(pid, p.defaultBaseURL)
        }
        const out = []
        for (const p of providers) {
          const pid = p?.id
          if (!pid) continue
          let models = []
          try { models = (await ctx.llm.listModels(pid)) ?? [] } catch { models = [] }
          out.push({
            provider: pid,
            displayName: p?.name ?? pid,
            baseURL: baseUrlByProvider.get(pid) ?? '',
            models: models.map((m) => ({ id: m?.id, name: m?.name ?? m?.id })).filter((m) => m.id),
          })
        }
        return sendJson(res, 200, { ok: true, providers: out })
      } catch (cause) {
        return sendJson(res, 500, { ok: false, reason: 'models-failed', message: String(cause) })
      }
    },
  }), 'lianxi-panel: 模型列表路由')

  // 实时从指定渠道/端点获取模型列表（支持自定义渠道、自定义请求头、未保存的草稿密钥或已保存密钥）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/model-models`,
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (engine.brain === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (cause) {
        return sendJson(res, 400, { ok: false, reason: cause?.message === 'too-large' ? 'too-large' : 'bad-json' })
      }
      if (body?.headers !== undefined && body?.headers !== null) {
        const hErr = chatHeadersError(body.headers)
        if (hErr) return sendJson(res, 400, { ok: false, reason: 'invalid-headers', message: hErr })
      }
      try {
        const r = await engine.fetchModelsFromEndpoint({
          channel: typeof body?.channel === 'string' ? body.channel : 'custom',
          hostProvider: typeof body?.hostProvider === 'string' ? body.hostProvider : '',
          endpoint: typeof body?.endpoint === 'string' ? body.endpoint : '',
          apiKey: typeof body?.apiKey === 'string' ? body.apiKey : '',
          headers: body?.headers && typeof body.headers === 'object' ? body.headers : {},
          timeoutMs: Number(body?.timeoutMs) || 15000,
        })
        if (!r.ok) return sendJson(res, 200, { ok: false, reason: 'fetch-models-failed', message: r.reason })
        return sendJson(res, 200, { ok: true, models: jsonSafe(r.models), count: r.models.length, endpoint: r.endpoint })
      } catch (cause) {
        return sendJson(res, 500, { ok: false, reason: 'fetch-models-failed', message: String(cause?.message ?? cause) })
      }
    },
  }), 'lianxi-panel: 远端获取模型路由')

  // 真实测试调用模型（在保存前或保存时验证端点、密钥、自定义请求头与模型确实可以调通）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/model-test`,
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (engine.brain === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (cause) {
        return sendJson(res, 400, { ok: false, reason: cause?.message === 'too-large' ? 'too-large' : 'bad-json' })
      }
      if (body?.headers !== undefined && body?.headers !== null) {
        const hErr = chatHeadersError(body.headers)
        if (hErr) return sendJson(res, 400, { ok: false, reason: 'invalid-headers', message: hErr })
      }
      try {
        const r = await engine.testModelCall({
          channel: typeof body?.channel === 'string' ? body.channel : 'custom',
          hostProvider: typeof body?.hostProvider === 'string' ? body.hostProvider : '',
          endpoint: typeof body?.endpoint === 'string' ? body.endpoint : '',
          model: typeof body?.model === 'string' ? body.model : '',
          apiKey: typeof body?.apiKey === 'string' ? body.apiKey : '',
          headers: body?.headers && typeof body.headers === 'object' ? body.headers : {},
          timeoutMs: Number(body?.timeoutMs) || 30000,
          maxTokens: Number(body?.maxTokens) || 64,
          temperature: body?.temperature === null || body?.temperature === undefined || body?.temperature === '' ? null : Number(body.temperature),
          prompt: typeof body?.prompt === 'string' && body.prompt.trim() ? body.prompt.trim().slice(0, 200) : undefined,
        })
        if (!r.ok) {
          return sendJson(res, 200, { ok: false, reason: 'test-call-failed', message: r.reason, latencyMs: r.latencyMs ?? 0 })
        }
        return sendJson(res, 200, {
          ok: true,
          reply: r.reply,
          latencyMs: r.latencyMs,
          model: r.model,
          endpoint: r.endpoint,
        })
      } catch (cause) {
        return sendJson(res, 500, { ok: false, reason: 'test-call-failed', message: String(cause?.message ?? cause) })
      }
    },
  }), 'lianxi-panel: 模型测试调用路由')

  // 保存模型 API 配置（含可选新密钥）并立即让引擎真正接通模型（connectModel）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/model-connect`,
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (engine.brain === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (cause) {
        return sendJson(res, 400, { ok: false, reason: cause?.message === 'too-large' ? 'too-large' : 'bad-json' })
      }
      const rawPatch = body?.patch && typeof body.patch === 'object' && !Array.isArray(body.patch)
        ? { ...body.patch, chatAutoConnect: body.patch.modelEnabled !== false }
        : { chatAutoConnect: true }
      const { status, body: cfgResp } = writeConfigFromBody(engine, { patch: rawPatch })
      if (status !== 200) {
        return sendJson(res, status, cfgResp)
      }
      const rawKey = typeof body?.apiKey === 'string' ? body.apiKey.trim() : ''
      let secretState = engine.namedSecretState('main')
      if (rawKey.length > 0) {
        try {
          secretState = engine.writeNamedSecret('main', rawKey)
        } catch (cause) {
          return sendJson(res, 500, { ok: false, reason: 'write-secret-failed', message: String(cause) })
        }
      }
      if (rawPatch.modelEnabled === false) {
        engine.disconnectModel()
        const snap = engine.status()
        return sendJson(res, 200, {
          ok: true,
          connected: false,
          config: cfgResp.config,
          secret: jsonSafe(secretState),
          model: jsonSafe(snap?.model ?? null),
        })
      }
      try {
        const conn = await engine.connectModel()
        const snap = engine.status()
        return sendJson(res, 200, {
          ok: conn.ok,
          connected: conn.connected,
          reason: conn.reason,
          latencyMs: conn.latencyMs,
          config: cfgResp.config,
          secret: jsonSafe(engine.namedSecretState('main')),
          model: jsonSafe(snap?.model ?? conn.modelStatus),
        })
      } catch (cause) {
        return sendJson(res, 500, { ok: false, reason: 'connect-failed', message: String(cause?.message ?? cause) })
      }
    },
  }), 'lianxi-panel: 模型保存并连接路由')

  // 密钥写入：明文只往里走，出来的是掩码。用 handler（POST 动作，resource 只应 GET）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/secret`,
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (engine.brain === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (cause) {
        return sendJson(res, 400, { ok: false, reason: cause?.message === 'too-large' ? 'too-large' : 'bad-json' })
      }
      const name = body?.name === undefined ? 'main' : body.name
      if (name !== 'main' && !NAMED_SECRETS.includes(name)) {
        return sendJson(res, 400, { ok: false, reason: 'unknown-secret', message: `密钥名只能是 main / ${NAMED_SECRETS.join(' / ')}` })
      }
      const value = typeof body?.value === 'string' ? body.value.trim() : ''
      if (value.length === 0) {
        return sendJson(res, 400, { ok: false, reason: 'empty-value' })
      }
      try {
        // 三把都走凭据库（main / image / search 同一个 setSecret）；模型密钥读的就是 secret:main。
        const secret = engine.writeNamedSecret(name, value)
        return sendJson(res, 200, { ok: true, name, secret: jsonSafe(secret) })
      } catch (cause) {
        return sendJson(res, 500, { ok: false, reason: 'write-failed', message: String(cause) })
      }
    },
  }), 'lianxi-panel: 密钥路由')

  // 手动入睡 / 叫醒：POST body { asleep: true|false }。用户道晚安自动睡走的是神经接线（bedtime 检测），
  // 这个接口是给面板 / 手动用的兜底。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/sleep`,
    handler: async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (engine.brain === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
      let body
      try {
        body = await readJsonBody(req)
      } catch (cause) {
        return sendJson(res, 400, { ok: false, reason: cause?.message === 'too-large' ? 'too-large' : 'bad-json' })
      }
      const asleep = body?.asleep !== false
      try {
        const status = await engine.sleep(asleep)
        return sendJson(res, 200, { ok: true, asleep: status?.sleeping?.asleep ?? null, status: jsonSafe(status) })
      } catch (cause) {
        return sendJson(res, 500, { ok: false, reason: 'sleep-failed', message: String(cause) })
      }
    },
  }), 'lianxi-panel: 入睡/叫醒路由')

  // 引擎跟着插件一起活：插件卸载时停掉它自己那颗心跳。
  ctx.effect(() => () => engine.stop(), 'lianxi-panel: 引擎生命周期')
}

/**
 * 写配置：只接受白名单字段，精确合并，绝不整段重写。
 * @param {EngineHost} engine - 引擎宿主。
 * @param {any} body - 已解析的请求体，形如 `{ patch: {...} }`。
 * @returns {{ status: number, body: object }} 状态码 + JSON 响应体。
 */
function writeConfigFromBody(engine, body) {
  if (engine.brain === null) {
    return { status: 503, body: { ok: false, reason: 'engine-unavailable' } }
  }
  const patch = body?.patch
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return { status: 400, body: { ok: false, reason: 'bad-patch' } }
  }

  // 白名单：只有这些字段能从面板改。挡掉拼错的键和越权写入。
  const allowed = new Set([
    'engineEnabled', 'museEnabled', 'speakEnabled', 'sleepEnabled',
    'feelEnabled', 'stateInjectEnabled', 'selfEvolutionEnabled',
    'quietStart', 'quietEnd', 'speakStart', 'speakEnd', 'deepTidyHour',
    'dailyLimit', 'bucketShares', 'embedMode', 'embedFloor', 'timezone',
    'writeGate', 'reviewEnabled', 'auditEnabled', 'encryptionEnabled',
    'imageEnabled', 'imageProvider', 'imageApiEndpoint', 'imageModel',
    'searchProvider', 'searchApiEndpoint',
    'retentionEnabled', 'retentionDays',
    'modelEnabled', 'chatChannel', 'chatChannelName', 'chatHostProvider',
    'chatApiEndpoint', 'chatModel', 'chatHeaders', 'chatChannels',
    'chatDiscoveredModels', 'chatAutoConnect',
    'modelTimeoutMs', 'modelMaxTokens', 'modelTemperature',
    'workModeEnabled',
  ])
  const clean = {}
  const rejected = []
  for (const [key, value] of Object.entries(patch)) {
    if (!allowed.has(key)) {
      rejected.push(key)
      continue
    }
    clean[key] = value
  }
  if (rejected.length > 0) {
    return { status: 400, body: { ok: false, reason: 'unknown-fields', fields: rejected } }
  }
  // 取值校验：白名单字段也不能随便写什么都行
  const invalid = []
  for (const [key, value] of Object.entries(clean)) {
    const message = FIELD_RULES[key]?.(value)
    if (message) invalid.push({ field: key, message })
  }
  if (invalid.length > 0) {
    return { status: 400, body: { ok: false, reason: 'invalid-values', fields: invalid, message: invalid.map((i) => i.message).join('；') } }
  }

  try {
    const next = engine.saveConfig(clean)
    return { status: 200, body: { ok: true, config: jsonSafe(next) } }
  } catch (cause) {
    return { status: 500, body: { ok: false, reason: 'save-failed', message: String(cause) } }
  }
}
