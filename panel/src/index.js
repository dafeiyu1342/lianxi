// src/index.js
// Host 半边 —— 鲢汐面板的服务端。
//
// 职责：
//   1. 拉起鲢汐（在 DSH 进程里，成为一个插件）
//   2. 注册鉴权路由，把引擎能力以窄接口暴露给浏览器面板
//   3. 插件卸载时停掉引擎
//
// 为什么不走 Typert Remote：那条路要生成 typert.host.js / typert.remote-client.js
// （需要 dsh-typert-generator），对「不装东西、代码拿走就能用」这个诉求太重。
// webServer 的 resource 路由是普通 Fetch 语义，浏览器同源 fetch 直接调，
// 零构建、零代码生成。
//
// 路由（都挂在 /api/lianxi 前缀下）：
//   GET  /api/lianxi/status   → 引擎状态快照（只读）
//   GET  /api/lianxi/portrait → 包内形象图
//   GET  /api/lianxi/portrait/*.js → 固定的角色动画模块
//   GET/HEAD /api/lianxi/portrait/*.mp4 → 已审核的包内短片，支持分段播放
//   POST /api/lianxi/interact → 摸头、戳脸或投喂，按事件 ID 去重
//   GET  /api/lianxi/config   → 公开配置；只有所有者可见渠道详情和密钥掩码
//   POST /api/lianxi/config   → 精确字段合并写配置
//   GET/POST /api/lianxi/evolution → 仅宿主所有者可读写回复参数审批
//   GET/POST /api/lianxi/skill-evolution → 仅同源所有者可审阅技能草案
//   POST /api/lianxi/portable → 同源所有者按条目导出留念或离线迁移包
//   POST /api/lianxi/secret   → 写密钥明文（响应只回掩码）；body 可带 name：main（默认）| image | search

import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { EngineHost, modelFailureCode, userSkillRoot } from './engine.js'
import { StatusWatcher, sseFrame } from './watch.js'
import { createNerve } from './nerve.js'
import { groupSessionFallback } from './onebot.js'
import { createSection, SECTION_NAME } from './cognition.js'
import { createWorkNote } from './work-note.js'
import { registerSelfState } from './self-state.js'
import { registerWebSearch } from './web-search.js'
import { registerMemoryVault } from './memory-vault.js'
import { registerProfiles } from './profiles.js'
import { registerSkillEvolution, watchSkillPublication } from './skill-evolution.js'
import { registerJot } from './jot.js'
import { registerDraw } from './draw.js'
import { registerPaint } from './paint.js'
import { studioAction, paintingResource } from './studio.js'
import { CLIPS, clipName } from './portrait/clips.js'
import { portraitPoster, portraitVideo } from './portrait-video.js'
import { MAX_POSTER_BYTES, MAX_VIDEO_BYTES } from './custom-portrait.js'

export { SECTION_NAME }
export { registerOneBotTransport } from './nerve-delivery.js'
export { oneBotInput } from './onebot.js'
export { oneBotMediaSource } from './media.js'

// 神经接线需要 agents（传出路由 + followup）；webServer 面板已经在用，这里一并显式声明。
export const inject = ['agents', 'webServer', 'llm', 'systemPrompt']

/** 路由前缀。改动这里要同步改 client 里的 API_BASE。 */
export const API_BASE = '/api/lianxi'

/** 具名密钥：画图 / 搜索各一把，和主密钥分开存。 */
const NAMED_SECRETS = ['image', 'search', 'embed']

/** 立绘原图白名单：仅允许固定 ID 映射到包内 art/ 下的对应文件。 */
const PORTRAIT_DIR = new URL('../art/', import.meta.url)
const PORTRAIT_FILES = new Map([
  ['01', '01.jpg'],
  ['02', '02.jpg'],
  ['03', '03.jpg'],
  ['05', '05.jpg'],
  ['06', '06.jpg'],
  ['07', '07.jpg'],
  ['08', '08.jpg'],
  ['09', '09.jpg'],
  ['10', '10.jpg'],
  ['11', '11.jpg'],
])

/**
 * 配置字段的取值校验。白名单只管「哪些字段能改」，这里管「改成什么算合法」。
 * 返回错误文案；合法返回 null。
 */
const timeError = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
  ? null : '请输入 00:00 至 23:59 之间的时间（HH:MM）'
const booleanError = value => typeof value === 'boolean' ? null : '开关只能是 true / false'
const integerRange = (min, max) => value =>
  Number.isInteger(value) && value >= min && value <= max ? null : `必须是 ${min}~${max} 的整数`
const textLimit = max => value =>
  typeof value === 'string' && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? null : `文本最长 ${max} 个字符，不能含控制字符`
function companionNameError(value, config, engine) {
  return engine.companionNames?.validCompanionName(value) ? null : '名称最多 24 个字，不能含指令、网址、密钥或特殊符号'
}

function timezoneError(value) {
  if (value === null) return null // 跟随系统时区
  if (typeof value === 'string' && value.length <= 100 && /^[A-Za-z][\w.+/-]*$/.test(value)) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value })
      return null
    } catch { /* 当前运行时不认识的时区不能写入 */ }
  }
  return '请使用有效的 IANA 时区或 null'
}

// 与引擎 LLM 的默认分桶一致。先补全未编辑项，再检查总份额，允许剩余额度不分配。
const DEFAULT_SHARES = { muse: .4, speak: .2, sleep: .2, feel: .2 }
function mergedShares(value, previous) {
  const merged = { ...DEFAULT_SHARES }
  for (const k of Object.keys(merged)) if (previous && Object.hasOwn(previous, k)) merged[k] = previous[k]
  return { ...merged, ...value }
}
function sharesError(value, config) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length ||
      Object.keys(value).some(k => !Object.hasOwn(DEFAULT_SHARES, k))) return '分桶只允许 muse、speak、sleep、feel'
  const parts = Object.values(mergedShares(value, config.bucketShares))
  return parts.every(n => Number.isFinite(n) && n >= 0 && n <= 1) && parts.reduce((sum,n) => sum+n, 0) <= 1 + 1e-9
    ? null : '每个分桶的份额须在 0 到 1 之间，合计不能超过 1'
}

// 路由只认有明确取值规则的字段。模型连接另用窄表，不能借它写普通设置。
const MODEL_RULES = {
  modelEnabled: booleanError,
  chatChannel: textLimit(64),
  chatChannelName: textLimit(80),
  chatHostProvider: textLimit(80),
  chatApiEndpoint: endpointError,
  chatModel: textLimit(100),
  chatHeaders: chatHeadersError,
  chatChannels: chatChannelsError,
  chatDiscoveredModels: chatDiscoveredModelsError,
  chatAutoConnect: booleanError,
  modelTimeoutMs: integerRange(1000, 600000),
  modelMaxTokens: integerRange(16, 32000),
  modelTemperature: v => v === null || (Number.isFinite(v) && v >= 0 && v <= 2) ? null : '温度必须是 0~2 的数或 null',
}
function localModelError(value) {
  if (value === '') return null
  if (typeof value !== 'string' || value.length > 120 || value.includes('..') || !/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?$/.test(value)) {
    return '本地模型名必须是安全的仓库标识（如 Xenova/bge-large-zh-v1.5），或留空使用默认 1024 维模型'
  }
  return null
}
function llmLimitsError(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.keys(value).length) {
    return '独立预算必须是包含 sleep 的对象'
  }
  if (Object.keys(value).some(k => k !== 'sleep')) return '独立预算只允许 sleep'
  const n = value.sleep
  if (!Number.isInteger(n) || n < 0 || n > 999) return '睡眠独立预算必须是 0~999 的整数（0 = 不限）'
  return null
}

const BUDGET_RULES = {
  dailyLimit: integerRange(1, 999),
  willpowerLimit: integerRange(0, 100),
  llmLimits: llmLimitsError,
  bucketShares: sharesError,
}

const AUX_RULES = {
  auxHostProvider: textLimit(80),
  auxModel: textLimit(100),
  auxMaxTokens: integerRange(16, 32000),
  auxJudgeEnabled: booleanError,
  auxSleepEnabled: booleanError,
  auxJudgeLimit: integerRange(1, 999),
  auxSleepLimit: integerRange(1, 999),
}

const OWNER_RULES = {
  ...AUX_RULES,
  ...MODEL_RULES,
  companionName: companionNameError,
  modelJudgeEnabled: booleanError,
  parallelJudgeEnabled: booleanError,
  perspectiveHintEnabled: booleanError,
  selfEvolutionEnabled: booleanError,
  skillAutoAdoptEnabled: booleanError,
  skillModelReviewEnabled: booleanError,
  skillDailyLimit: integerRange(0, 300),
  reviewEnabled: booleanError,
  auditEnabled: booleanError,
  encryptionEnabled: booleanError,
  retentionEnabled: booleanError,
  retentionDays: retentionDaysError,
  archiveEnabled: booleanError,
  selfSenseEnabled: booleanError,
  creativeNotesEnabled: booleanError,
  autoEssayEnabled: booleanError,
  autoEssayDailyLimit: integerRange(0, 999),
  localDrawingEnabled: booleanError,
  archiveAfterDays: integerRange(1, 3650),
  archiveRecallEnabled: booleanError,
  writeGate: v => ['warn', 'enforce', 'off'].includes(v) ? null : '写闸只能是 warn / enforce / off',
  ...BUDGET_RULES,
  backupEnabled: booleanError,
  backupIntervalHours: integerRange(1, 168),
  backupSlots: integerRange(1, 10),
  timezone: timezoneError,
  imageEnabled: booleanError,
  imageProvider: v => ['openai', 'custom'].includes(v) ? null : '画图服务只能是 openai / custom',
  imageProtocol: v => ['openai', 'dashscope'].includes(v) ? null : '画图协议只能是 openai / dashscope',
  searchProvider: v => ['tavily', 'free'].includes(v) ? null : '搜索服务只能是 tavily / free',
  imageApiEndpoint: value => endpointError(value) || (/[\\?#]/u.test(value) ? '绘图地址不能带查询参数、锚点或反斜线' : null),
  searchApiEndpoint: endpointError,
  imageModel: textLimit(100),
  embedMode: v => ['local', 'cloud', 'off'].includes(v) ? null : '嵌入方式只能是 local / cloud / off',
  embedFloor: v => Number.isFinite(v) && v >= .2 && v <= .95 ? null : '门槛必须是 0.2~0.95 的数',
  embedLocalModel: localModelError,
  embedApiEndpoint: endpointError,
  embedModel: textLimit(100),
  embedDimensions: v => v === null || (Number.isInteger(v) && v >= 64 && v <= 4096) ? null : '向量维度必须是 64~4096 的整数或 null',
}
const FIELD_RULES = {
  ...OWNER_RULES,
  engineEnabled: booleanError,
  museEnabled: booleanError,
  speakEnabled: booleanError,
  sleepEnabled: booleanError,
  feelEnabled: booleanError,
  liveMoodEnabled: booleanError,
  emotionExpression: v => ['restrained', 'natural', 'vivid'].includes(v) ? null : '情绪表达档位只能是 restrained / natural / vivid',
  emotionSensitivity: v => Number.isFinite(v) && v >= 0.5 && v <= 2.0 ? null : '情绪灵敏度必须是 0.5~2.0 的数',
  stateInjectEnabled: booleanError,
  workModeEnabled: booleanError,
  quietStart: timeError,
  quietEnd: timeError,
  speakStart: timeError,
  speakEnd: timeError,
  deepTidyHour: integerRange(0, 23),
}

/** 自定义请求头校验：{ HeaderName: HeaderValue }，最多 20 项，键名符合 HTTP header token，值不含换行。 */
function chatHeadersError(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return '自定义请求头必须是键值对象'
  const entries = Object.entries(value)
  if (entries.length > 20) return '自定义请求头最多 20 项'
  for (const [k, v] of entries) {
    if (typeof k !== 'string' || k.trim().length === 0 || k.length > 100) return '请求头名称必须是 1~100 个字符'
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(k) || k === '__proto__') return '非法请求头名称'
    if (typeof v !== 'string' || v.length > 1000 || /[\u0000-\u0008\u000a-\u001f\u007f]/.test(v)) return '请求头的值必须是文本（≤1000 字符且不含换行）'
  }
  return null
}

/** 已保存的自定义渠道预设列表校验：最多 20 个渠道，绝不含 apiKey 明文字段。 */
function chatChannelsError(value) {
  if (!Array.isArray(value)) return '自定义渠道列表必须是数组'
  if (value.length > 20) return '自定义渠道最多保存 20 个'
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return '每个渠道项必须是对象'
    if (Object.keys(item).some(k => !['id','name','endpoint','model','hostProvider','headers','models'].includes(k))) {
      return '渠道配置包含不支持的字段'
    }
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
      if (Object.keys(m).some(k => !['id', 'name'].includes(k))) return '模型项只允许 id 和 name'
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
    if (!RETENTION_KINDS.includes(kind)) return `清理类别只能是 ${RETENTION_KINDS.join(' / ')}`
    if (!Number.isInteger(days) || days < 0 || days > 3650) return `${kind} 的保留天数必须是 0~3650 的整数（0 = 永不清理）`
  }
  return null
}

/** 端点：空（用默认）或 http(s) 地址。挡掉 javascript:、file:、带空白的值。 */
function endpointError(value) {
  if (value === '') return null
  if (typeof value !== 'string' || value.length > 300) return '端点太长或不是文本'
  if (!/^https?:\/\/[^\s]+$/i.test(value)) return '端点必须是 http(s):// 开头、不含空白的地址（留空表示用默认）'
  try {
    const url = new URL(value)
    if (!url.hostname || url.username || url.password) return '端点必须包含主机名且不能包含登录信息'
  } catch { return '端点地址无效' }
  return null
}

/** SSE 心跳周期（毫秒）。只发注释行，不触发浏览器的 message 事件。 */
const KEEPALIVE_MS = 15000

// 配置由 Cordis 在启动插件前校验。优先使用宿主的 Schemastery，独立安装时也要
// 遵守 Standard Schema 的返回约定，Cordis 只把成功结果中的 value 交给 apply。
async function configSchema() {
  const { createRequire } = await import('node:module')
  const { isAbsolute, join } = await import('node:path')
  const { realpathSync } = await import('node:fs')
  const anchors = [import.meta.url]
  // 打包和目录链接部署的模块解析起点不同。启动器通常通过 dsh 符号链接运行。
  if (process.argv[1] && isAbsolute(process.argv[1])) {
    try { anchors.push(realpathSync(process.argv[1])) } catch { /* 启动器可能没有入口文件 */ }
  }
  const home = process.env.DSH_HOME || (process.env.HOME && join(process.env.HOME, '.dsh'))
  for (const dir of [process.env.DSH_PROFILE_ROOT, process.env.LIANXI_PROFILE_ROOT,
    process.env.DSH_PROFILE, home && join(home, 'profiles', 'web'), home]) {
    if (dir && isAbsolute(dir)) anchors.push(join(dir, 'package.json'))
  }
  for (const name of ['@deepseek-ai/schemastery', 'schemastery']) {
    for (const anchor of new Set(anchors)) {
      try {
        const module = createRequire(anchor)(name)
        const Schema = module.default ?? module
        const config = Schema.object({
          engineRoot: Schema.string().default('').description('鲢汐源码目录（含 src/index.js）'),
          dataRoot: Schema.string().default('').description('引擎数据目录（config.json / 记忆库 / 密钥）'),
        })
        if (config['~standard']?.validate({})?.value?.engineRoot === '') return config
      } catch { /* 未安装，或旧版模块不支持 Standard Schema */ }
    }
  }

  // 独立包没有外部依赖。使用同样的默认路径并拒绝错误的路径类型。
  return {
    '~standard': {
      version: 1,
      vendor: 'lianxi',
      validate(input) {
        if (input != null && (typeof input !== 'object' || Array.isArray(input))) {
          return { issues: [{ message: '插件配置必须是对象' }] }
        }
        const value = { ...input }
        for (const key of ['engineRoot', 'dataRoot']) {
          value[key] ??= ''
          if (typeof value[key] !== 'string') return { issues: [{ path: [key], message: '目录必须是字符串' }] }
        }
        return { value }
      },
    },
  }
}
export const Config = await configSchema()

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
      if (done) return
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

// 已知长度的文件只分配一份缓冲，分块上传按需扩容。拒绝请求时立即释放已读字节。
function readRawBody(req, limit, signal) {
  return new Promise((resolve, reject) => {
    const header = req.headers['content-length']
    const expected = header === undefined ? null : Number(header)
    if (expected > limit) return reject(new Error('too-large'))
    if (expected !== null && (!Number.isSafeInteger(expected) || expected < 0)) return reject(new Error('invalid-length'))
    let data = Buffer.alloc(0), size = 0
    const abort = () => finish(new Error('aborted'))
    function finish(error) {
      if (!data) return
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(data.subarray(0, size))
      data = null
    }
    signal?.addEventListener('abort', abort, { once: true })
    req.on('aborted', abort)
    req.on('error', finish)
    req.on('data', chunk => {
      if (!data) return
      const end = size + chunk.length
      if (end > limit) return finish(new Error('too-large'))
      if (expected !== null && end > expected) return finish(new Error('invalid-length'))
      if (end > data.length) {
        const capacity = expected === null ? Math.min(limit, Math.max(end, data.length * 2, 65536)) : expected
        const next = Buffer.alloc(capacity)
        data.copy(next, 0, 0, size)
        data = next
      }
      data.set(chunk, size)
      size = end
    })
    req.on('end', () => finish(expected !== null && size !== expected ? new Error('invalid-length') : null))
  })
}

/** 往 Node ServerResponse 写 JSON（handler 用；content-length 按字节算，中文不截断）。 */
function sendJson(res, status, body) {
  const buf = Buffer.from(JSON.stringify(body), 'utf8')
  if (!res.headersSent && typeof res.writeHead === 'function') {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': buf.length, 'cache-control': 'no-store' })
  }
  res.end(buf)
}

// 只接受 DSH 鉴权后交给 handler 的身份。消息正文、请求头和前端开关均不能声明所有者。
function owner(peer) {
  return peer?.principal?.kind === 'owner' && !peer.signal?.aborted
}
function sameOrigin(req) {
  // 宿主把资源请求的 URL 解析到占位域名，实际主机只保留在 Host 头中。
  const headers = req.headers instanceof Headers ? Object.fromEntries(req.headers) : req.headers
  const site = headers?.['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false
  const origin = headers?.origin
  if (origin === undefined) return true // 命令行客户端及部分同源 GET 不发送 Origin。
  const host = headers?.host
  if (typeof origin !== 'string' || typeof host !== 'string' || !host) return false
  try {
    const url = new URL(origin)
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) return false
    // 保留经 TLS 反代的同源浏览器。绝不从可伪造的转发头读取所有者或目标域名。
    const protocol = req.socket?.encrypted || (site === 'same-origin' && url.protocol === 'https:') ? 'https:' : 'http:'
    return url.origin === new URL(protocol + '//' + host).origin
  } catch { return false }
}
function jsonAction(req) {
  const type = req.headers?.['content-type']
  return typeof type === 'string' && /^application\/json(?:\s*;[^,\r\n]*)?$/i.test(type.trim())
}
// status.config 已由宿主过滤。模型和画图状态中还可能包含渠道细节，按收件人投影，不能改动共用快照。
function statusForPeer(status, peer, req) {
  if (!status || (owner(peer) && sameOrigin(req))) return status
  const out = { ...status }
  delete out.memoryTiers
  delete out.affairs
  delete out.studio
  delete out.selfProfileSetup
  delete out.customPortraits
  delete out.skillRevision
  delete out.modelCatalogRevision
  delete out.opsHealth
  delete out.cacheUsage
  delete out.auxUsage
  if (status.paintings) out.paintings={count:status.paintings.count,recent:[]}
  if (status.model) {
    const { enabled, configured, connected, rules, judge, related, meaning, retell, reframe } = status.model
    out.model = { enabled, configured, connected, rules, judge, related, meaning, retell, reframe }
  }
  if (status.tools) {
    const { image, search } = status.tools
    out.tools = {
      image: image && { enabled: image.enabled, configured: image.configured },
      search: search && { configured: search.configured, provider: search.provider === 'tavily' ? 'tavily' : 'free' },
    }
  }
  return out
}

// 使用凭据或可能产生上游调用的路由必须先鉴别身份、来源和格式，读完请求体再核对一次身份。
function ownerPost(engine, handle) {
  return async (req, res, peer) => {
    const fail = (code, reason) => sendJson(res, code, { ok:false, reason })
    if (req.method !== 'POST') return fail(405, 'method-not-allowed')
    if (!owner(peer) || !sameOrigin(req)) return fail(403, 'forbidden')
    if (!jsonAction(req)) return fail(415, 'json-required')
    if (engine.brain === null) return fail(503, 'engine-unavailable')
    let body
    try { body = await readJsonBody(req) }
    catch (error) { return error?.message === 'too-large' ? fail(413, 'too-large') : fail(400, 'bad-json') }
    if (!owner(peer)) return fail(403, 'forbidden')
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'bad-request')
    return handle(req, res, peer, body)
  }
}

const EVOLUTION_CODES = {
  'bad-request':400, 'invalid-value':400, forbidden:403, stale:409, expired:409, pending:409,
  disabled:409, limit:429, 'verification-failed':500,
}

/**
 * 宿主插件主体。
 * @param {import('@deepseek-ai/cordis').Context} ctx - 宿主上下文。
 * @param {any} config - 插件配置。
 */
export async function apply(ctx, config) {
  const engine = new EngineHost({
    engineRoot: config.engineRoot || undefined,
    hostSkillRoot:userSkillRoot(),
    dataRoot: config.dataRoot || undefined,
    hostLlm: ctx.llm || null,
  })

  // 引擎加载失败不是致命错误：面板照常打开，只是每块都显示「引擎未加载」。
  await engine.start(ctx.get?.('appReady'))
  // 后续路由或工具登记可能中断，须先把写锁和心跳的清理交给宿主。
  try {
    ctx.effect(() => () => engine.stop(), 'lianxi-panel: 引擎生命周期')
  } catch (error) {
    engine.stop()
    throw error
  }
  if (engine.error !== null) {
    ctx.logger?.warn?.(`[lianxi-panel] 引擎未加载：${engine.error.message}`)
  }

  // 独立的可选依赖。宿主没有工具注册表时，面板、记忆和身体状态仍可工作。
  const stateTools = new Set()
  const drawingTools = {imageEnabled:new Set(),localDrawingEnabled:new Set()}
  function attachTool(scope,setting,register) {
    if (!engine.brain) return
    let dispose = null
    const refresh = () => {
      try {
        if (engine.brain?.config?.engineEnabled && engine.brain.config[setting] &&
            (setting!=='imageEnabled' || engine.brain.imageReady?.()===true)) {
          dispose ??= register(scope,engine.brain)
          if (typeof dispose==='function') drawingTools[setting]?.add(refresh)
        } else {
          drawingTools[setting]?.delete(refresh)
          dispose?.()
          dispose = null
        }
      } catch { ctx.logger?.warn?.('[lianxi-panel] 可选工具不可用，保留本地功能') }
    }
    scope.effect(() => {
      stateTools.add(refresh)
      refresh()
      return () => { stateTools.delete(refresh); drawingTools[setting]?.delete(refresh); dispose?.() }
    },'lianxi-panel: '+setting)
  }
  function attachState(scope) {
    attachTool(scope,'selfSenseEnabled',registerSelfState)
    attachTool(scope,'engineEnabled',registerWebSearch)
    attachTool(scope,'creativeNotesEnabled',registerJot)
    attachTool(scope,'localDrawingEnabled',registerDraw)
    attachTool(scope,'imageEnabled',registerPaint)
  }
  if (typeof ctx.inject === 'function') ctx.inject(['tools'],attachState)
  else attachState(ctx)
  watchSkillPublication(ctx,engine.brain?.skillEvolution)

  // 群聊只展示搜索工具。限制属于具体 agent 实例，面板卸载时该实例可能仍在运行。
  if (engine.brain !== null && typeof ctx.on === 'function') {
    try {
      const isGroup = (id) => engine.nerveRoute?.groupSession?.(id) ?? groupSessionFallback(id)
      const sessionIdOf = (agent) => (typeof agent?.session?.id === 'string' && agent.session.id.trim())
        ? agent.session.id : (typeof agent?.id === 'string' ? agent.id : '')
      const restrictions = new Map()
      let stopped = false
      const restrictGroupAgent = (agent) => {
        if (stopped || restrictions.has(agent)) return
        const id = sessionIdOf(agent)
        if (!id || !isGroup(id) || typeof agent?.ctx?.tools?.restrict !== 'function') return
        try {
          const release = agent.ctx.tools.restrict({ deny: ['lianxi_state', 'lianxi_jot', 'lianxi_draw', 'lianxi_paint'] })
          restrictions.set(agent, release)
        } catch {
          ctx.logger?.warn?.('[lianxi-panel] 群聊工具过滤失败，由引擎层继续拦截')
        }
      }
      const releaseGroupAgent = async (agent) => {
        const release = restrictions.get(agent)
        restrictions.delete(agent)
        if (typeof release !== 'function') return
        try { await release() }
        catch { ctx.logger?.warn?.('[lianxi-panel] 群聊工具限制释放失败') }
      }
      const offCreated = ctx.on('agent/created', ev => restrictGroupAgent(ev?.agent))
      let offDisposed
      ctx.effect(() => async () => {
        stopped = true
        await Promise.all([...restrictions.keys()].map(releaseGroupAgent))
        try { if (typeof offCreated === 'function') await offCreated() }
        finally { if (typeof offDisposed === 'function') await offDisposed() }
      }, 'lianxi-panel: 群聊工具过滤')
      try { offDisposed = ctx.on('agent/disposed', ev => releaseGroupAgent(ev?.agent)) }
      catch { ctx.logger?.warn?.('[lianxi-panel] 宿主不支持 agent/disposed，改为卸载时释放群聊限制') }
      try {
        for (const agent of ctx.agents?.list?.() ?? []) restrictGroupAgent(agent)
      } catch {
        ctx.logger?.warn?.('[lianxi-panel] 群聊工具过滤失败，由引擎层继续拦截')
      }
    } catch {
      ctx.logger?.warn?.('[lianxi-panel] 宿主不支持 agent/created，跳过群聊工具过滤')
    }
  }

  // 动态上下文由神经接线在获准进入本轮后刷新。仅注册一个消息入口，避免重复预取和写入。
  let section = null
  if (engine.brain?.cognition) {
    try {
      section = createSection({ cognition: engine.brain.cognition, logger: ctx.logger,
        config: engine.brain.config, skillHint:engine.brain.skillHint, profileHint:engine.brain.profileHint,
        companionHint:engine.brain.companionHint, continuityHint:engine.brain.continuityHint,
        creationQuery:engine.brain.creationQuery, creationHint:engine.brain.creationHint })
      const dispose = section.register(ctx)
      if (dispose) ctx.effect(() => dispose, 'lianxi-panel: 鲢汐此刻')
    } catch {
      ctx.logger?.warn?.('[lianxi-panel] 无法注册鲢汐此刻，面板继续运行')
    }
  }

  // 神经接线（规格 v1.3 G1/G3/G5）：引擎加载成功 + 有神经路由模块时，接 DSH 消息流。
  // 薄转发：session/event 分流进 brain.receive，speakQueue 经否决闸后 followup。
  // 引擎没加载 / 旧引擎没有 nerve-route 时跳过（面板照常，只是不接消息）。
  if (engine.brain !== null && engine.nerveRoute !== null) {
    // 神经接线失败不能连累插件（更不能连累宿主）：接不上就跳过，面板照常看数据。
    try {
      const workNote = createWorkNote({ brain: engine.brain, logger: ctx.logger })
      const nerve = createNerve({ ctx, brain: engine.brain, route: engine.nerveRoute, section, workNote, log: ctx.logger })
      nerve.start()
      ctx.effect(() => () => nerve.stop(), 'lianxi-panel: 神经接线')
    } catch (cause) {
      ctx.logger?.warn?.(`[lianxi-panel] 神经接线失败（面板照常）：${cause?.message ?? cause}`)
    }
  }

  // 变化检测：按引擎心跳采样，但只在可感知的变化出现时才推。
  // 同时在线的窗口共用一次采样，最后一个窗口断开后释放。
  let modelCatalogRevision = 0
  const catalogs = new Set()
  function readStatus() {
    const status = engine.status()
    if (status?.tools?.image) {
      status.tools.image.registered=drawingTools.imageEnabled.size>0
      status.tools.image.localRegistered=drawingTools.localDrawingEnabled.size>0
    }
    return status && { ...status, modelCatalogRevision }
  }
  const watcher = new StatusWatcher({
    read: readStatus,
    intervalMs: 1000,
    coalesce: true,
  })
  const streams = new Set()
  let catalogTimer
  ctx.effect(() => () => {
    clearTimeout(catalogTimer)
    for (const finish of catalogs) finish('cancelled')
    for (const finish of streams) finish()
    watcher.stop()
  }, 'lianxi-panel: 状态观察者')
  watcher.start(engine.brain?.bus)
  let imageCatalog
  // 写入已成功，推送故障不能让浏览器误以为写失败并重试。
  function publishChange(reason) {
    if (reason === 'config') imageCatalog?.abort()
    if (reason === 'config') for (const refresh of stateTools) refresh()
    try { watcher.sampleNow(reason) }
    catch { ctx.logger?.warn?.('[lianxi-panel] 即时状态读取失败，等待下次采样') }
  }
  // 目录变化只通知版本，禁止在宿主事件里发起模型发现。
  if (typeof ctx.on === 'function') {
    const changed = provider => {
      modelCatalogRevision++
      engine.brain?.auxCatalogChanged?.(provider)
      for (const finish of catalogs) finish('stale')
      clearTimeout(catalogTimer)
      catalogTimer = setTimeout(() => publishChange('models'), 80)
      catalogTimer.unref?.()
    }
    for (const event of ['llm/adapters-updated','llm/models-updated']) {
      ctx.effect(() => ctx.on(event,changed), 'lianxi-panel: 宿主模型目录')
    }
  }

  ctx.effect(()=>ctx.webServer.register({
    kind:'exact',path:API_BASE+'/studio',auth:'required',
    handler:ownerPost(engine,studioAction(engine,sendJson)),
  }),'lianxi-panel: 本子和画室')
  // 宿主会在定位引擎之前先读取插件入口。只有主人真正打开清单才加载随包格式校验。
  let portable
  ctx.effect(()=>ctx.webServer.register({
    kind:'exact',path:API_BASE+'/portable',auth:'required',
    handler:ownerPost(engine,async (req,res,peer,body)=>{
      if (!portable) {
        try {
          const {portableAction}=await import('./portable.js')
          portable ??= portableAction(engine,owner,sendJson)
        } catch { return sendJson(res,503,{ok:false,reason:'unavailable'}) }
        if (!owner(peer)) return sendJson(res,403,{ok:false,reason:'forbidden'})
      }
      return portable(req,res,peer,body)
    }),
  }),'lianxi-panel: 留念与迁移')
  ctx.effect(()=>ctx.webServer.register({
    kind:'exact',path:API_BASE+'/painting',auth:'required',
    resource:paintingResource(engine,owner),
  }),'lianxi-panel: 私有画作')

  ctx.effect(()=>ctx.webServer.register({
    kind:'exact', path:API_BASE+'/ops', auth:'required',
    handler(req,res,peer) {
      if (!owner(peer) || !sameOrigin(req)) return sendJson(res,403,{ok:false,reason:'forbidden'})
      if (req.method!=='GET') return sendJson(res,405,{ok:false,reason:'method-not-allowed'})
      if (typeof engine.brain?.ops!=='function') return sendJson(res,503,{ok:false,reason:'unsupported'})
      let health
      try { health=engine.brain.ops() }
      catch { return sendJson(res,500,{ok:false,reason:'verification-failed'}) }
      return sendJson(res,200,{ok:true,...health})
    },
  }),'lianxi-panel: 所有者审计与备份检查')

  // 打开诊断不重新计算整条审计链，也不向普通状态流发布计数。
  function showDiagnostics(res,clear=false) {
    const brain=engine.brain
    if (typeof brain?.readDiagnostics!=='function') return sendJson(res,503,{ok:false,reason:'unsupported'})
    let diagnostics
    try {
      if (clear) brain.clearDiagnostics()
      diagnostics=brain.readDiagnostics()
    } catch { return sendJson(res,500,{ok:false,reason:'diagnostics-unavailable'}) }
    return sendJson(res,200,{ok:true,diagnostics})
  }
  const clearDiagnostics=ownerPost(engine,(_req,res,_peer,body)=>{
    if (body.action!=='clear' || Object.keys(body).length!==1) return sendJson(res,400,{ok:false,reason:'bad-request'})
    return showDiagnostics(res,true)
  })
  ctx.effect(()=>ctx.webServer.register({
    kind:'exact', path:API_BASE+'/ops/diagnostics', auth:'required',
    handler(req,res,peer) {
      if (!owner(peer) || !sameOrigin(req)) return sendJson(res,403,{ok:false,reason:'forbidden'})
      if (req.method==='GET') return showDiagnostics(res)
      return clearDiagnostics(req,res,peer)
    },
  }),'lianxi-panel: 所有者运行诊断')

  // 状态路由：只读。给面板首屏用，也给 SSE 断线时兜底用。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/status`,
    auth: 'required',
    resource: async (request, peer) => {
      const status = statusForPeer(readStatus(), peer, request)
      if (status === null) {
        return json({ ok:false, reason:'engine-unavailable' }, 503)
      }
      const response = json({ ok: true, status: jsonSafe(status) })
      response.headers.set('cache-control', 'private, no-store')
      return response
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
    auth: 'required',
    handler: (req, res, peer) => {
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

      if (peer?.signal?.aborted) return sendJson(res,403,{ok:false,reason:'forbidden'})
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
        // 本地回环部署时不需要；留着让中间代理别缓存。
        'x-accel-buffering': 'no',
      })
      let closed = false, keepAlive, unsubscribe
      function cleanup() {
        if (closed) return
        closed = true
        clearInterval(keepAlive)
        unsubscribe?.()
        streams.delete(finish)
        req.off?.('close', cleanup)
        res.off?.('close', cleanup)
        res.off?.('error', cleanup)
        peer?.signal?.removeEventListener('abort',finish)
      }
      function finish() {
        if (closed) return
        cleanup()
        if (res.writableEnded || res.destroyed) return
        try { res.end() } catch { /* 客户端已断开 */ }
      }
      function send(chunk) {
        if (closed) return false
        if (res.writableEnded || res.destroyed) { cleanup(); return false }
        try { res.write(chunk); return !closed }
        catch { finish(); return false }
      }
      streams.add(finish)
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)
      peer?.signal?.addEventListener('abort',finish,{once:true})
      if (!send(': connected\n\n')) return

      // 首帧和后续帧都按接收者权限投影，采样器只比较未投影的状态。
      try {
        const current = readStatus()
        if (current !== null && !send(sseFrame({ type:'status', status:jsonSafe(statusForPeer(current,peer,req)) }))) return
        unsubscribe = watcher.subscribe((status, reason) => {
          if ((reason==='profiles' || reason==='models') && !owner(peer)) return
          if (reason === 'custom-portraits' && (!owner(peer) || !sameOrigin(req))) return
          try { send(sseFrame({type:'status',reason,status:jsonSafe(statusForPeer(status,peer,req))})) }
          catch { finish() }
        }, current)
      } catch {
        finish()
        return
      }
      keepAlive = setInterval(() => send(': ping\n\n'), KEEPALIVE_MS)
      keepAlive.unref?.()
    },
  }), 'lianxi-panel: 实时推送路由')

  // 成员只能读状态流公开的配置；原始请求头、渠道和密钥掩码仅对所有者可见。
  // 用 handler 而不是 resource：resource 只响应 HTTP GET/HEAD，POST 会被 webServer 直接 405；
  // 执行动作（写配置）必须走 handler。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/config`,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!sameOrigin(req) || peer?.signal?.aborted) return sendJson(res, 403, { ok:false, reason:'forbidden' })
        const status = engine.status()
        if (status === null) return sendJson(res, 503, { ok: false, reason: 'engine-unavailable' })
        if (!owner(peer)) return sendJson(res, 200, { ok:true, config:jsonSafe(status.config), configRevision:status.configRevision })
        return sendJson(res, 200, {
          ok: true,
          configRevision: status.configRevision,
          config: jsonSafe(engine.ownerConfig()),
          // 兼容字段：以前「主密钥」单独存 secret.key。现在统一走凭据库（和画图/搜索一样），
          // 因为模型密钥（secret:main）就是从那里读的——两条路分叉会让面板存的密钥模型读不到。
          secret: jsonSafe(engine.namedSecretState('main')),
          // 四把密钥（主对话 / 画图 / 搜索 / 云端嵌入）的状态：只有「配没配」和掩码
          secrets: {
            main: jsonSafe(engine.namedSecretState('main')),
            image: jsonSafe(engine.namedSecretState('image')),
            search: jsonSafe(engine.namedSecretState('search')),
            embed: jsonSafe(engine.namedSecretState('embed')),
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
      const { status, body: respBody } = writeConfigFromBody(engine, body, req, peer)
      if (status === 200) publishChange('config')
      return sendJson(res, status, respBody)
    },
  }), 'lianxi-panel: 配置路由')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/evolution`,
    auth: 'required',
    handler: async (req, res, peer) => {
      const fail = (status, reason) => sendJson(res, status, { ok: false, reason })
      if (!owner(peer) || !sameOrigin(req)) return fail(403, 'forbidden')
      const tuning = engine.brain?.evolution
      if (!tuning?.overview || !tuning?.act) return fail(503, 'unsupported')
      if (!['GET','POST'].includes(req.method)) return fail(405, 'method-not-allowed')
      let body
      if (req.method === 'POST') {
        if (!jsonAction(req)) return fail(415, 'json-required')
        try { body = await readJsonBody(req, 2048) }
        catch (error) { return error?.message === 'too-large' ? fail(413, 'too-large') : fail(400, 'bad-json') }
      }
      try {
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, state: tuning.overview() })
        if (!owner(peer)) return fail(403, 'forbidden')
        const result = tuning.act(body, peer)
        if (result?.ok !== true) {
          const reason = typeof result?.reason === 'string' && Object.hasOwn(EVOLUTION_CODES, result.reason)
            ? result.reason : 'verification-failed'
          return fail(EVOLUTION_CODES[reason], reason)
        }
        publishChange('config')
        return sendJson(res, 200, { ok:true, state:result.state })
      } catch { return fail(500, 'verification-failed') }
    },
  }), 'lianxi-panel: 回复参数审批')

  ctx.effect(() => registerSkillEvolution(ctx, {
    engine, apiBase: API_BASE, owner, sameOrigin, jsonAction, readJsonBody, sendJson,
  }), 'lianxi-panel: 技能草案审批')

  ctx.effect(() => registerProfiles(ctx, {
    engine, apiBase: API_BASE, owner, sameOrigin, jsonAction, readJsonBody, sendJson, publishChange,
  }), 'lianxi-panel: 私有档案册')

  ctx.effect(() => registerMemoryVault(ctx, {
    engine, apiBase: API_BASE, owner, sameOrigin, jsonAction, readJsonBody, sendJson, publishChange,
  }), 'lianxi-panel: 五层记忆管理')

  async function modelOptions(id) {
    try {
      const models = await ctx.llm.listModels(id)
      return Array.isArray(models) ? models.map(m=>({id:m?.id,name:m?.name ?? m?.id})).filter(m=>m.id) : null
    } catch { return null }
  }

  // 单次 GET，先交付本地渠道。只允许四个并发查询，不额外试探或重发。
  function streamModels(req,res,peer,providers,revision) {
    const active = () => owner(peer) && !req.aborted && !res.destroyed && !res.writableEnded &&
      !ctx.fiber?.signal?.aborted && modelCatalogRevision === revision
    // 只调整查询顺序。首帧与下拉框仍按宿主顺序展示，优先给已选宿主一个名额。
    const queue = providers.slice()
    const config = engine.brain?.config
    if (config?.chatChannel === 'host') {
      const first = queue.findIndex(item => item.provider === config.chatHostProvider)
      if (first > 0) queue.unshift(...queue.splice(first,1))
    }
    let closed = false, next = 0, running = 0
    // 宿主查询不支持中止。断开后收回本次等待，不让悬挂的渠道长期持有连接和所有者。
    const stopped = Promise.withResolvers()
    const cancel = () => finish('cancelled')
    function finish(reason) {
      if (closed) return
      closed = true
      stopped.resolve()
      clearTimeout(timer)
      catalogs.delete(finish)
      peer.signal?.removeEventListener('abort', cancel)
      res.off?.('close',cancel)
      res.off?.('error',cancel)
      res.off?.('drain',pump)
      if (res.destroyed || res.writableEnded) return
      try { res.end(owner(peer) ? sseFrame({type:'end',reason}) : undefined) }
      catch { res.destroy?.() }
    }
    function write(frame) {
      if (closed) return false
      if (!active()) { cancel(); return false }
      try { res.write(sseFrame(frame)); return true }
      catch { cancel(); return false }
    }
    function pump() {
      if (closed) return
      if (!active()) return cancel()
      while (!closed && !res.writableNeedDrain && running<4 && next<queue.length) {
        if (!active()) return cancel()
        const {provider} = queue[next++]
        running++
        Promise.race([modelOptions(provider),stopped.promise]).then(models=>{
          if (closed) return
          running--
          if (write({type:'models',provider,models})) pump()
        })
      }
      if (!running && next===queue.length) finish('complete')
    }
    res.writeHead(200,{'content-type':'text/event-stream; charset=utf-8','cache-control':'no-store, no-transform',
      'x-accel-buffering':'no',vary:'Accept'})
    // listModels 不支持中断。超时后仍可手填和按需读取，迟到结果无法再写回。
    const timer = setTimeout(()=>finish('partial'),15_000)
    timer.unref?.()
    catalogs.add(finish)
    res.on('close',cancel)
    res.on('error',cancel)
    res.on('drain',pump)
    peer.signal?.addEventListener('abort',cancel,{once:true})
    if (write({type:'providers',providers,modelCatalogRevision:revision})) pump()
  }

  // 模型列表（只读）：拉取 DSH 里已配置的模型，给面板的模型选择器用。
  // 数据从 ctx.llm 来：listProviders() 拿 provider（id/name），listModels() 拿模型，
  // listConfigurableProviders() 拿 baseURL（好自动填端点）。和网页版模型选择器同源。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/models`,
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method !== 'GET') return sendJson(res, 405, { ok: false, reason: 'method-not-allowed' })
      if (!owner(peer) || !sameOrigin(req)) return sendJson(res, 403, { ok:false, reason:'forbidden' })
      if (typeof ctx.llm?.listProviders !== 'function') {
        return sendJson(res, 200, { ok: true, providers: [] })
      }
      try {
        const providers = ctx.llm.listProviders() ?? []
        const revision = modelCatalogRevision
        const names = providers.filter(p=>p?.id).map(p=>({provider:p.id,displayName:p.name ?? p.id}))
        if (new URL(req.url,'http://localhost').searchParams.get('providers') === '1') {
          return sendJson(res, 200, { ok:true, modelCatalogRevision, providers:names })
        }
        if (req.headers?.accept === 'text/event-stream') return streamModels(req,res,peer,names,revision)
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
          const models = await modelOptions(pid)
          if (res.destroyed || res.writableEnded || req.aborted || ctx.fiber?.signal?.aborted) return
          if (!owner(peer)) return sendJson(res, 403, { ok:false, reason:'forbidden' })
          if (revision !== modelCatalogRevision) return sendJson(res, 409, { ok:false, reason:'stale' })
          out.push({
            provider: pid,
            displayName: p?.name ?? pid,
            baseURL: baseUrlByProvider.get(pid) ?? '',
            models,
          })
        }
        return sendJson(res, 200, { ok: true, modelCatalogRevision, providers: out })
      } catch {
        return sendJson(res, 500, { ok:false, reason:'models-failed' })
      }
    },
  }), 'lianxi-panel: 模型列表路由')

  // 每个入口只拒绝相同且仍在途的提交。不同目标能立即重试，完成后不留凭据或结果缓存。
  function singleRequest(handle) {
    const active = new Set()
    return ownerPost(engine, async (req,res,peer,body) => {
      const {configRevision,...input} = body
      if (configRevision !== undefined && configRevision !== engine.configRevision) {
        return sendJson(res,409,{ok:false,reason:'stale'})
      }
      for (const other of active) {
        if (isDeepStrictEqual(input,other)) return sendJson(res,409,{ok:false,reason:'busy'})
      }
      active.add(input)
      try { return await handle(req,res,peer,body,engine.configRevision) }
      finally { active.delete(input) }
    })
  }

  // 只读探针随本次授权、客户端和插件的生命期取消；已确认的保存操作不走这里。
  const probes = new AbortController()
  const hostSignal = ctx.fiber?.signal
  ctx.effect(() => () => probes.abort(), 'lianxi-panel: 取消未完成的探针')
  async function probe(res, peer, reason, invoke, respond) {
    const configRevision = engine.configRevision
    const client = new AbortController()
    const close = () => client.abort()
    const signal = AbortSignal.any([probes.signal, hostSignal, peer.signal, client.signal].filter(Boolean))
    let started = false
    function finished(cancelled = false) {
      if (res.destroyed || res.writableEnded || client.signal.aborted) return true
      if (!owner(peer)) {
        sendJson(res, 403, { ok:false, reason:'forbidden' })
        return true
      }
      if (!signal.aborted && !cancelled) return false
      // 已交给引擎不表示网关收到了请求。不要自动重发，也不承诺本次没有计费。
      sendJson(res, 200, { ok:false, configRevision, reason, errorCode:'aborted', dispatch:started?'unconfirmed':'not-started' })
      return true
    }
    res.once?.('close', close)
    try {
      if (finished()) return
      started = true
      const result = await invoke(signal)
      if (!finished(result?.errorCode==='aborted')) return respond(result)
    } catch {
      if (!finished()) return sendJson(res, 500, { ok:false, configRevision, reason })
    } finally {
      res.off?.('close', close)
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind:'exact', path:API_BASE+'/image-models', auth:'required',
    handler:singleRequest(async (req,res,peer,body,configRevision)=>{
      if (!Number.isSafeInteger(body.configRevision) || Object.keys(body).length!==1) {
        return sendJson(res,400,{ok:false,reason:'invalid-request'})
      }
      const catalog=imageCatalog=new AbortController()
      try {
        return await probe(res,peer,'fetch-models-failed',signal=>
          engine.fetchImageModels({signal:AbortSignal.any([signal,catalog.signal])}),result=>{
          if (engine.configRevision!==configRevision) return sendJson(res,409,{ok:false,reason:'stale'})
          if (!result.ok) return sendJson(res,200,{ok:false,configRevision,reason:'fetch-models-failed',errorCode:modelFailureCode(result)})
          return sendJson(res,200,{ok:true,configRevision,models:result.models,count:result.models.length,
            ...(result.useV1 ? {useV1:true} : {})})
        })
      } finally { if (imageCatalog===catalog) imageCatalog=null }
    }),
  }), 'lianxi-panel: 绘图模型目录')

  // 实时从指定渠道/端点获取模型列表（支持自定义渠道、自定义请求头、未保存的草稿密钥或已保存密钥）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/model-models`,
    auth: 'required',
    handler: singleRequest(async (req, res, peer, body, configRevision) => {
      if (body?.headers !== undefined && body?.headers !== null) {
        const hErr = chatHeadersError(body.headers)
        if (hErr) return sendJson(res, 400, { ok: false, reason: 'invalid-headers', message: hErr })
      }
      return probe(res, peer, 'fetch-models-failed', signal => engine.fetchModelsFromEndpoint({
        signal,
        channel: typeof body?.channel === 'string' ? body.channel : 'custom',
        hostProvider: typeof body?.hostProvider === 'string' ? body.hostProvider : '',
        endpoint: typeof body?.endpoint === 'string' ? body.endpoint : '',
        apiKey: typeof body?.apiKey === 'string' ? body.apiKey : '',
        headers: body?.headers && typeof body.headers === 'object' ? body.headers : {},
        timeoutMs: Number(body?.timeoutMs) || 15000,
      }), r => {
        if (!r.ok) return sendJson(res, 200, { configRevision, ok:false, reason:'fetch-models-failed', errorCode:modelFailureCode(r) })
        return sendJson(res, 200, { configRevision, ok: true, models: jsonSafe(r.models), count: r.models.length, endpoint: r.endpoint })
      })
    }),
  }), 'lianxi-panel: 远端获取模型路由')

  // 真实测试调用模型（在保存前或保存时验证端点、密钥、自定义请求头与模型确实可以调通）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/model-test`,
    auth: 'required',
    handler: singleRequest(async (req, res, peer, body, configRevision) => {
      if (body?.headers !== undefined && body?.headers !== null) {
        const hErr = chatHeadersError(body.headers)
        if (hErr) return sendJson(res, 400, { ok: false, reason: 'invalid-headers', message: hErr })
      }
      if (body.maxTokens !== undefined && MODEL_RULES.modelMaxTokens(body.maxTokens)) {
        return sendJson(res, 400, { ok:false, reason:'test-call-failed', errorCode:'invalid_request' })
      }
      return probe(res, peer, 'test-call-failed', signal => engine.testModelCall({
        signal,
        channel: typeof body?.channel === 'string' ? body.channel : 'custom',
        hostProvider: typeof body?.hostProvider === 'string' ? body.hostProvider : '',
        endpoint: typeof body?.endpoint === 'string' ? body.endpoint : '',
        model: typeof body?.model === 'string' ? body.model : '',
        apiKey: typeof body?.apiKey === 'string' ? body.apiKey : '',
        headers: body?.headers && typeof body.headers === 'object' ? body.headers : {},
        timeoutMs: Number(body?.timeoutMs) || 30000,
        maxTokens: body.maxTokens,
        temperature: body?.temperature === null || body?.temperature === undefined || body?.temperature === '' ? null : Number(body.temperature),
        prompt: typeof body?.prompt === 'string' && body.prompt.trim() ? body.prompt.trim().slice(0, 200) : undefined,
      }), r => {
        if (!r.ok) {
          return sendJson(res, 200, { configRevision, ok:false, reason:'test-call-failed', errorCode:modelFailureCode(r) })
        }
        return sendJson(res, 200, {
          configRevision,
          ok: true,
          reply: r.reply,
          latencyMs: r.latencyMs,
          model: r.model,
          endpoint: r.endpoint,
        })
      })
    }),
  }), 'lianxi-panel: 模型测试调用路由')

  // 测试云端嵌入端点（使用草稿或已保存的 embed 配置与密钥，不回显上游报错明文或密钥）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/embed-test`,
    auth: 'required',
    handler: singleRequest(async (req, res, peer, body, configRevision) => {
      const cfg = engine.brain?.config || {}
      const endpoint = body?.endpoint !== undefined && body?.endpoint !== ''
        ? body.endpoint
        : (cfg.embedApiEndpoint ?? '')
      const model = body?.model !== undefined && body?.model !== ''
        ? body.model
        : (cfg.embedModel ?? '')
      const dimensions = body?.dimensions !== undefined
        ? body.dimensions
        : (cfg.embedDimensions ?? null)
      const epErr = endpointError(endpoint)
      if (epErr) return sendJson(res, 400, { ok: false, reason: 'invalid-endpoint', message: epErr })
      const modelErr = textLimit(100)(model)
      if (modelErr) return sendJson(res, 400, { ok: false, reason: 'invalid-model', message: modelErr })
      if (!(dimensions === null || (Number.isInteger(dimensions) && dimensions >= 64 && dimensions <= 4096))) {
        return sendJson(res, 400, { ok: false, reason: 'invalid-dimensions', message: '向量维度必须是 64~4096 的整数或 null' })
      }
      if (body?.apiKey !== undefined && (typeof body.apiKey !== 'string' || /[\r\n\0]/.test(body.apiKey))) {
        return sendJson(res, 400, { ok: false, reason: 'invalid-key' })
      }
      return probe(res, peer, 'embed-test-failed', signal => engine.testEmbedCall({
        signal,
        endpoint,
        model,
        apiKey: typeof body?.apiKey === 'string' ? body.apiKey : '',
        dimensions,
        timeoutMs: Number(body?.timeoutMs) || 15000,
      }), r => {
        if (!r.ok) return sendJson(res, 200, { configRevision, ok: false, reason: 'embed-test-failed' })
        return sendJson(res, 200, {
          configRevision,
          ok: true,
          dim: r.dim,
          latencyMs: r.latencyMs,
          model: r.model,
          endpoint: r.endpoint,
        })
      })
    }),
  }), 'lianxi-panel: 云端嵌入测试路由')

  // 保存模型 API 配置（含可选新密钥）并立即让引擎真正接通模型（connectModel）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/model-connect`,
    auth: 'required',
    handler: singleRequest(async (req, res, peer, body) => {
      const { status, body: cfgResp } = writeConfigFromBody(engine, body, req, peer, true)
      if (status !== 200) {
        return sendJson(res, status, cfgResp)
      }
      publishChange('config')
      const {configRevision} = cfgResp
      try {
        if (body.patch.modelEnabled === false) {
          engine.disconnectModel()
          return sendJson(res, 200, {
            ok: true,
            connected: false,
            configRevision,
            config: cfgResp.config,
            secret: jsonSafe(engine.namedSecretState('main')),
            model: jsonSafe(engine.status()?.model ?? null),
          })
        }
        const conn = await engine.connectModel()
        if (!owner(peer)) return sendJson(res, 403, { ok:false, reason:'forbidden' })
        if (configRevision !== engine.configRevision) return sendJson(res,409,{
          ok:false, saved:true, configRevision, reason:'stale', connected:conn.connected,
          ...(!conn.connected && {errorCode:'aborted'}),
        })
        if (conn.ok !== true) return sendJson(res, 200, {
          configRevision,
          ok:false, saved:true, connected:false, reason:'connect-failed', errorCode:modelFailureCode(conn),
        })
        const snap = engine.status()
        return sendJson(res, 200, {
          ok: conn.ok,
          configRevision,
          connected: conn.connected,
          latencyMs: conn.latencyMs,
          config: cfgResp.config,
          secret: jsonSafe(engine.namedSecretState('main')),
          model: jsonSafe(snap?.model ?? null),
        })
      } catch {
        if (!owner(peer)) return sendJson(res, 403, { ok:false, reason:'forbidden' })
        return sendJson(res, 500, { ok:false, saved:true, configRevision, connected:false, reason:'connect-failed' })
      }
    }),
  }), 'lianxi-panel: 模型保存并连接路由')

  // 密钥写入：明文只往里走，出来的是掩码。用 handler（POST 动作，resource 只应 GET）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/secret`,
    auth: 'required',
    handler: ownerPost(engine, async (req, res, peer, body) => {
      const name = body?.name === undefined ? 'main' : body.name
      if (name !== 'main' && !NAMED_SECRETS.includes(name)) {
        return sendJson(res, 400, { ok: false, reason: 'unknown-secret', message: `密钥名只能是 main / ${NAMED_SECRETS.join(' / ')}` })
      }
      const addressKey = name === 'main' ? 'chatApiEndpoint' : name + 'ApiEndpoint'
      const config = engine.brain.config
      if ((body.configRevision !== undefined && body.configRevision !== engine.configRevision) ||
          (body.endpoint !== undefined && body.endpoint !== config[addressKey]) ||
          (body.imageProtocol !== undefined && (name !== 'image' || body.imageProtocol !== config.imageProtocol))) {
        return sendJson(res,409,{ok:false,reason:'stale'})
      }
      const value = typeof body?.value === 'string' ? body.value.trim() : ''
      if (value.length === 0) {
        return sendJson(res, 400, { ok: false, reason: 'empty-value' })
      }
      try {
        // 四把都走凭据库（main / image / search / embed 同一个 setSecret）；模型密钥读的就是 secret:main。
        const secret = engine.writeNamedSecret(name, value)
        publishChange('config')
        return sendJson(res, 200, { ok: true, configRevision:engine.configRevision, name, secret: jsonSafe(secret) })
      } catch {
        return sendJson(res, 500, { ok:false, reason:'write-failed' })
      }
    }),
  }), 'lianxi-panel: 密钥路由')

  // 固定互动，不允许借面板代写聊天内容、指定第三方会话或调整情绪数值。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/interact`,
    auth: 'required',
    handler: async (req, res, peer) => {
      const reject = (code, reason) => sendJson(res, code, { ok: false, reason })
      if (req.method !== 'POST') return reject(405, 'method-not-allowed')
      if (!sameOrigin(req) || peer?.signal?.aborted) return reject(403, 'forbidden')
      if (!jsonAction(req)) return reject(415, 'json-required')
      if (typeof engine.brain?.interact !== 'function') return reject(503, 'engine-unavailable')
      let data
      try { data = await readJsonBody(req, 1024) }
      catch (e) { return e.message === 'too-large' ? reject(413, 'too-large') : reject(400, 'bad-json') }
      if (!['pat', 'poke', 'feed'].includes(data?.kind) || Object.keys(data).length !== 2 ||
          typeof data.eventId !== 'string' || !/^[A-Za-z0-9_-]{1,96}$/.test(data.eventId)) {
        return reject(400, 'bad-interaction')
      }
      if (peer?.signal?.aborted) return reject(403, 'forbidden')
      try {
        const result = await engine.brain.interact(data.kind, { eventId: data.eventId })
        if (result.ok) return sendJson(res, 200, { ok: true, revision: result.revision, duplicate: !!result.duplicate })
        if (result.reason === 'cooldown') return reject(429, 'cooldown')
        if (['asleep', 'tidying', 'engine-disabled', 'feeling-disabled'].includes(result.reason)) return reject(409, result.reason)
        return reject(500, 'failed')
      } catch { return reject(500, 'failed') }
    },
  }), 'lianxi-panel: 固定互动')

  // 手动入睡 / 叫醒：POST body { asleep: true|false }。用户道晚安自动睡走的是神经接线（bedtime 检测），
  // 这个接口是给面板 / 手动用的兜底。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/sleep`,
    auth: 'required',
    handler: async (req, res, peer) => {
      const reject = (code, reason) => sendJson(res, code, { ok: false, reason })
      if (req.method !== 'POST') return reject(405, 'method-not-allowed')
      if (!sameOrigin(req) || peer?.signal?.aborted) return reject(403, 'forbidden')
      if (!jsonAction(req)) return reject(415, 'json-required')
      if (engine.brain === null) return reject(503, 'engine-unavailable')
      let body
      try { body = await readJsonBody(req, 1024) }
      catch (cause) { return cause?.message === 'too-large' ? reject(413, 'too-large') : reject(400, 'bad-json') }
      if (typeof body?.asleep !== 'boolean' || Object.keys(body).length !== 1) return reject(400, 'bad-sleep-state')
      if (peer?.signal?.aborted) return reject(403, 'forbidden')
      const asleep = body.asleep
      try {
        const status = await engine.sleep(asleep)
        publishChange(asleep ? 'sleep' : 'wake')
        return sendJson(res, 200, { ok: true, asleep: status?.clock?.asleep ?? null, status: jsonSafe(statusForPeer(status, peer, req)) })
      } catch { return reject(500, 'sleep-failed') }
    },
  }), 'lianxi-panel: 入睡/叫醒路由')

  // 浏览器只在打开立绘后请求动画。逐一注册固定文件，路径不取自请求参数。
  for (const file of ['actor.js', 'rig.js', 'raster.js', 'paint.js', 'scenery.js', 'clips.js']) {
    const asset = new URL('./portrait/' + file, import.meta.url)
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: API_BASE + '/portrait/' + file,
      auth: 'required',
      resource: async request => {
        if (request?.method && request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } })
        try {
          return new Response(await readFile(asset), { headers: {
            'content-type': 'text/javascript; charset=utf-8',
            'cache-control': 'private, no-cache',
            'x-content-type-options': 'nosniff',
            'cross-origin-resource-policy': 'same-origin',
          } })
        } catch { return json({ ok: false, reason: 'animation-unavailable' }, 404) }
      },
    }), 'lianxi-panel: 动画模块 ' + file)
  }

  // 与浏览器共用审核清单。每个地址单独注册，不从请求路径解析文件名。
  for (const id of Object.keys(CLIPS)) {
    const file = clipName(id)
    if (!file || !PORTRAIT_FILES.has(id)) continue
    ctx.effect(() => ctx.webServer.register({
      kind: 'exact',
      path: API_BASE + '/portrait/' + file,
      auth: 'required',
      resource: request => portraitVideo(request, id, CLIPS[id]),
    }), 'lianxi-panel: 立绘短片 ' + id)
  }

  // 自定义素材跟随宿主所有者。读完请求体后再核对权限和版本，检查与落盘间不让出执行权。
  function changePortrait(req, res, peer, revision, change) {
    const fail = (status, reason) => sendJson(res, status, { ok: false, reason })
    if (!owner(peer) || !sameOrigin(req) || req.aborted) return fail(403, 'forbidden')
    const store = engine.customPortraits
    if (!store) return fail(503, 'unsupported')
    const current = store.revision
    if (!current) return fail(500, 'storage-error')
    if (revision !== undefined) {
      if (!Number.isSafeInteger(revision) || revision < 1) return fail(400, 'invalid-input')
      if (revision !== current) return fail(409, 'stale')
    }
    let result
    try { result = change(store) }
    catch { return fail(500, 'storage-error') }
    if (!result.ok) {
      const code = result.reason === 'too-large' ? 413 : result.reason === 'unsupported-media' ? 415
        : result.reason === 'limit' || result.reason === 'stale' ? 409 : result.reason === 'not-found' ? 404 : 400
      return sendJson(res, code, result)
    }
    if (store.revision !== current) publishChange('custom-portraits')
    return sendJson(res, 200, result)
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/custom-portraits`,
    auth: 'required',
    handler: async (req, res, peer) => {
      const fail = (status, reason) => sendJson(res, status, { ok: false, reason })
      if (!owner(peer) || !sameOrigin(req)) return fail(403, 'forbidden')
      if (req.method === 'GET') {
        const result = engine.customPortraits?.list()
        if (!result) return fail(503, 'unsupported')
        return sendJson(res, result.ok ? 200 : 500, result)
      }
      if (req.method !== 'POST') return fail(405, 'method-not-allowed')
      if (!jsonAction(req)) return fail(415, 'json-required')
      let body
      try { body = await readJsonBody(req, 8192) }
      catch (err) { return fail(err?.message === 'too-large' ? 413 : 400, 'invalid-input') }
      if (!body || !Object.hasOwn(body, 'id')) return fail(400, 'invalid-input')
      const { action, id, revision } = body
      const keys = ['action', 'id', 'revision']
      if (action === 'bind') keys.push('slot')
      if (action === 'rename') keys.push('name')
      if (action === 'delete') keys.push('confirmed')
      if (Object.keys(body).some(key => !keys.includes(key))) return fail(400, 'invalid-input')
      return changePortrait(req, res, peer, revision, store => {
        if (action === 'select') return store.select(id)
        if (action === 'bind') return store.bind(body.slot, id)
        if (action === 'avatar') return store.setAvatar(id)
        if (action === 'rename') return store.rename(id, body.name)
        if (action === 'delete' && body.confirmed === true) return store.remove(id)
        return { ok: false, reason: 'invalid-input' }
      })
    },
  }), 'lianxi-panel: 自定义形象管理路由')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/custom-portraits/upload`,
    auth: 'required',
    handler: async (req, res, peer) => {
      const fail = (status, reason) => sendJson(res, status, { ok: false, reason })
      if (req.method !== 'POST') return fail(405, 'method-not-allowed')
      if (!owner(peer) || !sameOrigin(req)) return fail(403, 'forbidden')
      let params
      try { params = new URL(req.url, 'http://127.0.0.1').searchParams }
      catch { return fail(400, 'invalid-input') }
      const poster = params.get('role') === 'poster'
      const keys = poster ? ['role', 'id', 'revision'] : ['name', 'slot', 'activate', 'avatar', 'revision']
      if (params.size > keys.length || [...params.keys()].some(key => !keys.includes(key) || params.getAll(key).length !== 1) ||
          ['activate', 'avatar'].some(key => params.has(key) && !/^[01]$/.test(params.get(key))) ||
          (params.has('revision') && !/^[1-9]\d*$/.test(params.get('revision')))) return fail(400, 'invalid-input')
      const revision = params.has('revision') ? Number(params.get('revision')) : undefined
      const limit = poster ? MAX_POSTER_BYTES : MAX_VIDEO_BYTES
      let bytes
      try { bytes = await readRawBody(req, limit, peer.signal) }
      catch (err) {
        if (!owner(peer)) return fail(403, 'forbidden')
        return err.message === 'too-large' ? fail(413, 'too-large') : fail(400, 'invalid-input')
      }
      return changePortrait(req, res, peer, revision, store => poster
        ? store.setPoster(params.get('id'), bytes)
        : store.upload({
          bytes, name: params.has('name') ? params.get('name') : undefined, bindSlot: params.get('slot'),
          activate: params.get('activate') === '1', setAvatar: params.get('avatar') === '1',
        }))
    },
  }), 'lianxi-panel: 自定义形象上传路由')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/custom-portraits/media`,
    auth: 'required',
    resource: async (request, peer) => {
      const allowed = () => owner(peer) && sameOrigin(request) && !request.signal?.aborted
      if (!allowed()) return json({ ok: false, reason: 'forbidden' }, 403)
      const store = engine.customPortraits
      if (!store) return json({ ok: false, reason: 'unsupported' }, 503)
      let params
      try { params = new URL(request.url, 'http://127.0.0.1').searchParams }
      catch { return json({ ok: false, reason: 'invalid-id' }, 400) }
      if (params.getAll('id').length !== 1) return json({ ok: false, reason: 'invalid-id' }, 400)
      if (params.getAll('poster').length > 1 || (params.has('poster') && params.get('poster') !== '1')) {
        return json({ ok: false, reason: 'invalid-poster' }, 400)
      }
      const response = await store.serveMedia(request, params.get('id'), params.has('poster'))
      return allowed() ? response : json({ ok: false, reason: 'forbidden' }, 403)
    },
  }), 'lianxi-panel: 自定义形象媒体路由')

  // 立绘原图（只读）：同源鉴权，按稳定的白名单编号读取包内原图。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${API_BASE}/portrait`,
    auth: 'required',
    resource: async (request) => {
      if (request?.method && request.method !== 'GET') {
        return new Response(JSON.stringify({ ok: false, reason: 'method-not-allowed' }), {
          status: 405,
          headers: {
            'content-type': 'application/json; charset=utf-8',
            allow: 'GET',
          },
        })
      }
      let ids, posters
      try {
        const url = new URL(request?.url ?? '', 'http://127.0.0.1')
        ids = url.searchParams.getAll('id')
        posters = url.searchParams.getAll('poster')
      } catch {
        return json({ ok: false, reason: 'invalid-portrait-id' }, 400)
      }
      if (ids.length !== 1) {
        return json({ ok: false, reason: 'invalid-portrait-id' }, 400)
      }
      const fileName = PORTRAIT_FILES.get(ids[0])
      if (!fileName) {
        return json({ ok: false, reason: 'invalid-portrait-id' }, 400)
      }
      if (posters.length) {
        if (posters.length !== 1 || posters[0] !== 'first') return json({ok:false,reason:'invalid-poster'},400)
        return portraitPoster(request, ids[0], CLIPS[ids[0]])
      }
      try {
        const data = await readFile(new URL(fileName, PORTRAIT_DIR))
        return new Response(data, {
          status: 200,
          headers: {
            'content-type': 'image/jpeg',
            'cache-control': 'private, max-age=3600',
          },
        })
      } catch {
        return json({ ok: false, reason: 'portrait-unavailable' }, 404)
      }
    },
  }), 'lianxi-panel: 立绘图片路由')
}

// 配置和保存模型共用唯一写入口。只有字段、取值和宿主身份全部通过后才触碰磁盘。
function writeConfigFromBody(engine, body, req, peer, modelOnly = false) {
  const fail = (status, reason, extra) => ({ status, body: { ok:false, reason, ...extra } })
  if (!sameOrigin(req) || peer?.signal?.aborted || (modelOnly && !owner(peer))) return fail(403, 'forbidden')
  if (!jsonAction(req)) return fail(415, 'json-required')
  if (engine.brain === null) return fail(503, 'engine-unavailable')
  const patch = body?.patch
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return fail(400, 'bad-patch')
  const keys = Object.keys(patch)
  if (!owner(peer) && keys.some(key => Object.hasOwn(OWNER_RULES, key))) return fail(403, 'forbidden')
  if (!keys.length || Object.keys(body).some(k => k !== 'patch' && k !== 'configRevision' && !(modelOnly && k === 'apiKey'))) {
    return fail(400, 'bad-patch')
  }
  const auxiliary = keys.some(key=>Object.hasOwn(AUX_RULES,key))
  if (auxiliary && (!keys.every(key=>Object.hasOwn(AUX_RULES,key)) || modelOnly)) return fail(400,'bad-patch')
  if ((auxiliary || Object.hasOwn(body,'configRevision')) && !modelOnly) {
    const drawing=keys.every(key=>['imageModel','imageApiEndpoint','imageProtocol'].includes(key))
    if (!auxiliary && !drawing && !keys.every(key=>Object.hasOwn(BUDGET_RULES,key))) return fail(400,'bad-patch')
    if (body.configRevision!==engine.configRevision) return fail(409,'stale',{configRevision:engine.configRevision})
  }
  const rules = modelOnly ? MODEL_RULES : FIELD_RULES
  const rejected = keys.filter(key => !Object.hasOwn(rules, key))
  if (rejected.length) return fail(400, 'unknown-fields', modelOnly ? undefined : { fields: rejected })
  if (modelOnly && body.apiKey !== undefined && (typeof body.apiKey !== 'string' || /[\r\n\0]/.test(body.apiKey))) {
    return fail(400, 'invalid-key')
  }
  const clean = {}
  const invalid = []
  for (const key of keys) {
    const value = patch[key]
    const message = rules[key](value, engine.brain.config, engine)
    if (message) invalid.push({ field: key, message })
    else clean[key] = key === 'bucketShares' ? mergedShares(value, engine.brain.config.bucketShares) : value
  }
  if (invalid.length) return fail(400, 'invalid-values', { fields: invalid, message: invalid.map(i => i.message).join('；') })
  if (modelOnly) clean.chatAutoConnect = clean.modelEnabled !== false
  try {
    const next = engine.saveConfig(clean, { actor: owner(peer) ? 'owner' : 'authenticated',
      ...(modelOnly && body.apiKey?.trim() ? {apiKey:body.apiKey.trim()} : {}) })
    const visible = owner(peer) ? next : engine.status()?.config
    return { status: 200, body: { ok: true, config: jsonSafe(visible), configRevision:engine.configRevision } }
  } catch (error) {
    if (error.message==='invalid-aux') return fail(400,'invalid-values',{message:'请选择已配置的宿主渠道和有效模型'})
    return fail(500, error.message === 'write-secret-failed' ? error.message : 'config-save-failed')
  }
}
