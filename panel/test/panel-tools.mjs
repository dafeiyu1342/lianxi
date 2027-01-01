// test/panel-tools.mjs
// 画图 / 搜索设置 + 本子 / 画册 展示：
//   · Host：具名密钥（image / search）、取值校验、白名单、明文绝不外泄
//   · 前端：设置页「画图」「搜索」组真的写对 patch、密钥保存后徽标立刻更新
//   · 状态页：本子和画册只发布数量，目录与预览走所有者专用接口
//
// 前端的 fetch 直接转给真 Host 路由，Host 背后是真引擎：整条链路端到端走通。
// 跑法：node test/panel-tools.mjs [引擎目录]

import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as MiniReact from './mini-react.mjs'
import { invokeJson, TEST_OWNER } from './mock-http.mjs'
import { EngineHost } from '../src/engine.js'

const ENGINE_ROOT = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const settle = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms))
async function awaitUiAction(node, label, timeoutMs = 5000) {
  if (typeof node?.props?.onClick !== 'function') throw new Error(`${label}: 找不到可等待的点击处理器`)
  let timeout
  try {
    return await Promise.race([
      Promise.resolve().then(() => node.props.onClick()),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`${label}: ${timeoutMs}ms 内未完成`)), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

// ---------- 真 Host + 真引擎 ----------
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-tools-panel-'))
const PRIVATE_GROUP_SENTINEL = 'offline-admin-group-sentinel'
writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({ privateSessionGroups: [PRIVATE_GROUP_SENTINEL] }))
const { apply } = await import(pathToFileURL(join(PANEL_ROOT, 'src/index.js')).href)
const routes = new Map()
await apply({
  logger: { warn: () => {} },
  effect: (fn) => fn(),
  webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
}, { engineRoot: ENGINE_ROOT, dataRoot })
check('所有管理路由都明确要求 owner 鉴权', [
  'status', 'events', 'config', 'models', 'model-models', 'image-models', 'model-test', 'embed-test', 'model-connect', 'secret', 'sleep',
].every((name) => routes.get(`/api/lianxi/${name}`)?.auth === 'required'))

async function call(path, init) {
  const route = routes.get(path)
  if (route === undefined) return { status: 404, body: { ok: false, reason: 'no-route' } }
  return invokeJson(route, new Request(`http://127.0.0.1${path}`, init), TEST_OWNER)
}
const post = (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

// 引擎实例：从 /events 路由里拿不到，直接再 import 同一个宿主模块太绕；用 status 看就行。
// 这里需要往引擎里塞数据（本子/画册），借 EngineHost 的同一个 brain：boot 时它挂在 apply 里，
// 所以另起一个宿主指向同一个数据目录不行（sqlite 单写）。改用 globalThis 钩子：看 brain 暴露没有。
const live = await import(pathToFileURL(join(ENGINE_ROOT, 'src/index.js')).href)
void live

// ============ [1] Host：具名密钥 ============
console.log('\n[1] Host：具名密钥 + 取值校验')
const PLAINTEXT_IMAGE = 'sk-image-PLAINTEXT-1234567890abcdef'
const PLAINTEXT_SEARCH = 'tvly-search-PLAINTEXT-0987654321zyx'
const PLAINTEXT_MAIN = 'main-key-PLAINTEXT-abcdefghijklmn'
const leaks = []
const watchLeak = (label, value) => {
  const text = JSON.stringify(value)
  for (const p of [PLAINTEXT_IMAGE, PLAINTEXT_SEARCH, PLAINTEXT_MAIN, 'PLAINTEXT']) if (text.includes(p)) leaks.push(`${label}含明文 ${p}`)
}

let cfg = await call('/api/lianxi/config')
check('GET /config 不回传离线私聊授权分组', !Object.hasOwn(cfg.body.config ?? {}, 'privateSessionGroups') && !JSON.stringify(cfg.body).includes(PRIVATE_GROUP_SENTINEL))
const privateGroupPatch = await post('/api/lianxi/config', { patch: { privateSessionGroups: ['injected-group'] } })
check('面板配置拒绝注入 privateSessionGroups', privateGroupPatch.status === 400 && privateGroupPatch.body.reason === 'unknown-fields')
check('拒绝响应不泄露离线分组', !JSON.stringify(privateGroupPatch.body).includes(PRIVATE_GROUP_SENTINEL))
const directGuard = Object.create(EngineHost.prototype)
directGuard.brain = { config: { privateSessionGroups: [PRIVATE_GROUP_SENTINEL] } }
check('EngineHost 也拒绝直接注入 privateSessionGroups', (() => {
  try { directGuard.saveConfig({ privateSessionGroups: ['injected-group'] }); return false } catch { return true }
})())
const statusGuard = Object.create(EngineHost.prototype)
const STATUS_SENTINEL = 'synthetic-private-status-sentinel'
const WINDOW_SENTINEL = 'synthetic-private-window-id'
const FILE_SENTINEL = 'file:///tmp/synthetic-user-file-path'
const PROFILE_SENTINEL = 'synthetic-profile-header-secret'
statusGuard.brain = {
  config: {
    workModeEnabled: false, privateSessionGroups: [[WINDOW_SENTINEL]], chatHeaders: { authorization: PROFILE_SENTINEL },
    chatChannels: [{ name: STATUS_SENTINEL, headers: { authorization: PROFILE_SENTINEL } }],
    chatChannelName: STATUS_SENTINEL, chatApiEndpoint: FILE_SENTINEL, profileNote: STATUS_SENTINEL,
  },
  view: () => ({
    config: statusGuard.brain.config,
    experience: { revision: 7, at: 123, source: 'human', reason: '心里有些难受和低落', expression: '语气偏轻偏慢，不硬撑着装没事', processing: false, automation: 4, invalidSource: 2, legacyPending: 1, owner: WINDOW_SENTINEL, untrustedReason: STATUS_SENTINEL },
    emotion: { rumination: STATUS_SENTINEL, dims: { 喜: 0.5 } },
    self: { prompt: STATUS_SENTINEL, agency: [{ name: WINDOW_SENTINEL, label: STATUS_SENTINEL, exp: 0.5, n: 2, hit: 1 }], needs: [{ key: 'contact', text: STATUS_SENTINEL }], conflicts: [{ label: STATUS_SENTINEL }], evidence: [STATUS_SENTINEL], foresee: [{ say: STATUS_SENTINEL }] },
    psyche: { cares: [{ text: STATUS_SENTINEL, weight: 0.5, valence: -0.2 }], habits: [{ tag: STATUS_SENTINEL, name: STATUS_SENTINEL, times: 3 }] },
    voice: { prompt: STATUS_SENTINEL, style: 'fixed category', turns: 2 },
    loop: { desires: [{ id: WINDOW_SENTINEL, text: STATUS_SENTINEL, word: STATUS_SENTINEL, strength: 0.4, sign: 1 }] },
    tunnel: { nodes: 1, hot: [{ id: WINDOW_SENTINEL, text: STATUS_SENTINEL, region: 'hippocampus', vigor: 0.8 }] },
    notebook: { count: 1, recent: [{ id: WINDOW_SENTINEL, title: STATUS_SENTINEL, preview: STATUS_SENTINEL }] },
    paintings: { count: 1, recent: [{ id: WINDOW_SENTINEL, prompt: STATUS_SENTINEL, url: FILE_SENTINEL }] },
    tools: { image: { lastError: FILE_SENTINEL } }, embed: { broken: FILE_SENTINEL }, model: { endpoint: FILE_SENTINEL, lastError: STATUS_SENTINEL },
    cause: { evidence: [STATUS_SENTINEL] }, consequence: { lessons: [STATUS_SENTINEL] },
  }),
}
const safeStatus = statusGuard.status()
const safeStatusText = JSON.stringify(safeStatus)
check('状态快照不含私聊正文、窗口 ID、路径或 profile 凭据', ![STATUS_SENTINEL, WINDOW_SENTINEL, FILE_SENTINEL, PROFILE_SENTINEL, PRIVATE_GROUP_SENTINEL].some((value) => safeStatusText.includes(value)))
check('状态快照仍保留感受 revision、情绪与活跃度指标', safeStatus.experience.revision === 7 && safeStatus.emotion.dims.喜 === 0.5 && safeStatus.tunnel.hot[0].vigor === 0.8)
check('状态快照保留受控感受模板和来源计数', safeStatus.experience.reason === '心里有些难受和低落' && safeStatus.experience.expression === '语气偏轻偏慢，不硬撑着装没事' && safeStatus.experience.automation === 4 && safeStatus.experience.invalidSource === 2 && safeStatus.experience.legacyPending === 1)
check('专用 ownerConfig 保留 profile headers 与端点，但不返 privateSessionGroups', statusGuard.ownerConfig().chatHeaders.authorization === PROFILE_SENTINEL && statusGuard.ownerConfig().chatApiEndpoint === FILE_SENTINEL && !('privateSessionGroups' in statusGuard.ownerConfig()))
check('GET /config 带三把密钥的状态', ['main', 'image', 'search'].every((k) => cfg.body.secrets?.[k] !== undefined), JSON.stringify(cfg.body.secrets))
check('默认全部未配置', ['main', 'image', 'search'].every((k) => cfg.body.secrets[k].configured === false))
check('旧的 secret 字段仍在（兼容）', cfg.body.secret?.configured === false)
check('默认配置带画图/搜索字段', cfg.body.config.imageEnabled === true && cfg.body.config.searchProvider === 'tavily' && cfg.body.config.imageApiEndpoint === '')

let r = await post('/api/lianxi/secret', { name: 'image', value: PLAINTEXT_IMAGE })
check('写画图密钥 → 200', r.status === 200 && r.body.ok === true, JSON.stringify(r.body))
check('响应带名字', r.body.name === 'image')
check('响应只有掩码', r.body.secret.configured === true && /^sk-\*{8}ef$/.test(r.body.secret.masked), r.body.secret.masked)
watchLeak('POST /secret(image)', r.body)
cfg = await call('/api/lianxi/config')
watchLeak('GET /config', cfg.body)
check('GET /config：image 已配置，search/main 没受影响', cfg.body.secrets.image.configured && !cfg.body.secrets.search.configured && !cfg.body.secrets.main.configured)

r = await post('/api/lianxi/secret', { name: 'search', value: PLAINTEXT_SEARCH })
check('写搜索密钥 → 200', r.status === 200 && r.body.secret.configured === true)
watchLeak('POST /secret(search)', r.body)
r = await post('/api/lianxi/secret', { value: PLAINTEXT_MAIN })
check('不带 name 仍是主密钥（行为不变）', r.status === 200 && r.body.name === 'main' && r.body.secret.configured === true, JSON.stringify(r.body))
watchLeak('POST /secret(main)', r.body)
cfg = await call('/api/lianxi/config')
check('三把密钥互相独立', ['main', 'image', 'search'].every((k) => cfg.body.secrets[k].configured === true))

r = await post('/api/lianxi/secret', { name: 'audit_secret', value: 'x'.repeat(20) })
check('未知密钥名 → 400（挡掉去写审计密钥之类）', r.status === 400 && r.body.reason === 'unknown-secret', JSON.stringify(r.body))
r = await post('/api/lianxi/secret', { name: '../etc', value: 'x'.repeat(20) })
check('路径穿越式的名字 → 400', r.status === 400)
r = await post('/api/lianxi/secret', { name: 'image', value: '   ' })
check('空值 → 400', r.status === 400 && r.body.reason === 'empty-value')

// 取值校验
const okPatch = await post('/api/lianxi/config', { patch: { imageApiEndpoint: 'https://api.example.com/v1', imageModel: 'dall-e-3', imageProvider: 'custom', searchProvider: 'free', searchApiEndpoint: '', imageEnabled: false } })
check('合法的画图/搜索配置 → 200 并写进去', okPatch.status === 200 && okPatch.body.config.imageApiEndpoint === 'https://api.example.com/v1' && okPatch.body.config.imageProvider === 'custom' && okPatch.body.config.imageEnabled === false, JSON.stringify(okPatch.body).slice(0, 200))
for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com', 'http://a b.com', 'data:text/html,x', 'https://', 'x'.repeat(301)]) {
  const reply = await post('/api/lianxi/config', { patch: { imageApiEndpoint: bad } })
  check(`端点 ${JSON.stringify(bad.slice(0, 28))} → 400`, reply.status === 400 && reply.body.reason === 'invalid-values', `${reply.status} ${JSON.stringify(reply.body).slice(0, 100)}`)
}
check('空端点合法（用默认）', (await post('/api/lianxi/config', { patch: { searchApiEndpoint: '' } })).status === 200)
check('画图服务只能是 openai/custom', (await post('/api/lianxi/config', { patch: { imageProvider: 'evil' } })).status === 400)
check('搜索服务只能是 tavily/free', (await post('/api/lianxi/config', { patch: { searchProvider: 'bing' } })).status === 400)
check('模型名不能换行', (await post('/api/lianxi/config', { patch: { imageModel: 'a\nb' } })).status === 400)
check('模型名不能太长', (await post('/api/lianxi/config', { patch: { imageModel: 'm'.repeat(101) } })).status === 400)
check('开关必须是布尔', (await post('/api/lianxi/config', { patch: { imageEnabled: 'yes' } })).status === 400)
check('白名单仍然拦未知字段', (await post('/api/lianxi/config', { patch: { imageApiKey: 'leak' } })).body.reason === 'unknown-fields')
check('密钥字段不能走 /config 写（imageApiKey/searchApiKey 不在白名单）', (await post('/api/lianxi/config', { patch: { searchApiKey: 'leak' } })).status === 400)
const before = (await call('/api/lianxi/config')).body.config.imageModel
const mixed = await post('/api/lianxi/config', { patch: { dailyLimit: 77, imageProvider: 'evil' } })
check('一个非法值 → 整个 patch 都不写（不半写）', mixed.status === 400 && (await call('/api/lianxi/config')).body.config.dailyLimit !== 77 && (await call('/api/lianxi/config')).body.config.imageModel === before)

// 真实模型（规格 2.5 / 2.6）：白名单 + 取值校验
const okModel = await post('/api/lianxi/config', { patch: { modelEnabled: true, chatApiEndpoint: 'https://api.example.com/v1', chatModel: 'claude-sonnet-5.5', modelTimeoutMs: 60000, modelMaxTokens: 800, modelTemperature: 0.7 } })
check('合法的模型配置 → 200 并写进去', okModel.status === 200 && okModel.body.config.chatModel === 'claude-sonnet-5.5' && okModel.body.config.modelTemperature === 0.7, JSON.stringify(okModel.body).slice(0, 200))
for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com', 'http://a b.com']) {
  const reply = await post('/api/lianxi/config', { patch: { chatApiEndpoint: bad } })
  check(`模型端点 ${JSON.stringify(bad.slice(0, 24))} → 400`, reply.status === 400 && reply.body.reason === 'invalid-values', `${reply.status} ${JSON.stringify(reply.body).slice(0, 100)}`)
}
check('模型端点留空合法（用默认）', (await post('/api/lianxi/config', { patch: { chatApiEndpoint: '' } })).status === 200)
check('模型名不能换行', (await post('/api/lianxi/config', { patch: { chatModel: 'a\nb' } })).status === 400)
check('模型名不能太长', (await post('/api/lianxi/config', { patch: { chatModel: 'm'.repeat(101) } })).status === 400)
check('模型开关必须是布尔', (await post('/api/lianxi/config', { patch: { modelEnabled: 'yes' } })).status === 400)
check('模型超时必须是 1000~600000 的整数', (await post('/api/lianxi/config', { patch: { modelTimeoutMs: 50 } })).status === 400 && (await post('/api/lianxi/config', { patch: { modelTimeoutMs: 1.5 } })).status === 400)
check('模型最大输出必须是 16~32000 的整数', (await post('/api/lianxi/config', { patch: { modelMaxTokens: 4 } })).status === 400)
check('模型温度必须是 0~2 的数', (await post('/api/lianxi/config', { patch: { modelTemperature: 9 } })).status === 400 && (await post('/api/lianxi/config', { patch: { modelTemperature: 'hot' } })).status === 400)
check('密钥字段不能走 /config 写（chatApiKey 不在白名单）', (await post('/api/lianxi/config', { patch: { chatApiKey: 'leak' } })).body.reason === 'unknown-fields')
// 嵌入：local / cloud / off 三选一，门槛 0.2~0.95
check('嵌入方式只能是 local/cloud/off', (await post('/api/lianxi/config', { patch: { embedMode: 'banana' } })).status === 400)
for (const mode of ['local', 'cloud', 'off']) {
  check(`嵌入方式 ${mode} → 200`, (await post('/api/lianxi/config', { patch: { embedMode: mode } })).status === 200)
}
check('召回门槛越界 → 400', (await post('/api/lianxi/config', { patch: { embedFloor: 1.5 } })).status === 400 && (await post('/api/lianxi/config', { patch: { embedFloor: -0.1 } })).status === 400 && (await post('/api/lianxi/config', { patch: { embedFloor: 'loose' } })).status === 400)
check('召回门槛 0.7 → 200 并写进去', (await post('/api/lianxi/config', { patch: { embedFloor: 0.7 } })).body.config.embedFloor === 0.7)
// 情绪与脾气配置校验
check('情绪表达档位非法值 → 400', (await post('/api/lianxi/config', { patch: { emotionExpression: 'angry-max' } })).status === 400)
for (const expr of ['restrained', 'natural', 'vivid']) {
  check(`情绪表达档位 ${expr} → 200`, (await post('/api/lianxi/config', { patch: { emotionExpression: expr } })).body.config.emotionExpression === expr)
}
check('情绪灵敏度越界 → 400', (await post('/api/lianxi/config', { patch: { emotionSensitivity: 0.2 } })).status === 400 && (await post('/api/lianxi/config', { patch: { emotionSensitivity: 2.5 } })).status === 400 && (await post('/api/lianxi/config', { patch: { emotionSensitivity: 'high' } })).status === 400)
check('情绪灵敏度 1.6 → 200', (await post('/api/lianxi/config', { patch: { emotionSensitivity: 1.6 } })).body.config.emotionSensitivity === 1.6)
check('实时心境与模型判读开关校验', (await post('/api/lianxi/config', { patch: { liveMoodEnabled: 'yes' } })).status === 400 && (await post('/api/lianxi/config', { patch: { modelJudgeEnabled: 1 } })).status === 400)
check('合法更新实时心境与模型判读开关 → 200', (await post('/api/lianxi/config', { patch: { liveMoodEnabled: false, modelJudgeEnabled: false } })).status === 200)
await post('/api/lianxi/config', { patch: { liveMoodEnabled: true, modelJudgeEnabled: true, emotionExpression: 'vivid', emotionSensitivity: 1.35 } })
check('status 带嵌入状态（调用/log 能看到 ready/mode/floor）', (await call('/api/lianxi/status')).body.status.embed?.mode !== undefined, JSON.stringify((await call('/api/lianxi/status')).body.status.embed).slice(0, 200))

const secretCfg = await call('/api/lianxi/config')
check('模型密钥就是主密钥（main），和画图/搜索分开', ['main', 'image', 'search'].every((k) => secretCfg.body.secrets[k].configured === true))

const status = (await call('/api/lianxi/status')).body.status
watchLeak('GET /status', status)
check('GET /status 不回传离线私聊授权分组', !Object.hasOwn(status.config ?? {}, 'privateSessionGroups') && !JSON.stringify(status).includes(PRIVATE_GROUP_SENTINEL))
check('status 带 tools 状态', status.tools?.image !== undefined && status.tools?.search !== undefined)
check('status 带 model 状态（配置 + 没接模型）', status.model !== undefined && status.model.connected === false && status.model.configured === true, JSON.stringify(status.model).slice(0, 200))

// 手动入睡 / 叫醒（POST /api/lianxi/sleep）
const initialSleep = (await call('/api/lianxi/status')).body.status.clock.asleep
for (const invalid of [{}, { asleep: 'false' }, { asleep: null }, { asleep: 0 }]) {
  const reply = await post('/api/lianxi/sleep', invalid)
  check('缺失或非布尔的睡眠状态不可更改当前状态 ' + JSON.stringify(invalid),
    reply.status === 400 && reply.body.reason === 'bad-sleep-state'
    && (await call('/api/lianxi/status')).body.status.clock.asleep === initialSleep)
}
check('明确传入 asleep:true 才手动入睡', (await post('/api/lianxi/sleep', { asleep: true })).body.asleep === true)
check('入睡后 status.sleeping.asleep = true', (await call('/api/lianxi/status')).body.status.sleeping.asleep === true)
check('POST /sleep {asleep:false} → 叫醒', (await post('/api/lianxi/sleep', { asleep: false })).body.ok === true)
check('叫醒后 status.sleeping.asleep = false', (await call('/api/lianxi/status')).body.status.sleeping.asleep === false)
check('非 POST 方法 → 405', (await call('/api/lianxi/sleep')).status === 405)

// 工作模式只调节打扰，不强制入睡或叫醒；手动睡眠状态应保留。
check('工作模式开启 → 配置成功', (await post('/api/lianxi/config', { patch: { workModeEnabled: true } })).status === 200)
check('开启工作模式不会强制入睡', (await call('/api/lianxi/status')).body.status.sleeping.asleep === false)
check('工作模式仍可调用后台配置工具', (await post('/api/lianxi/config', { patch: { dailyLimit: 31 } })).status === 200)
await post('/api/lianxi/sleep', { asleep: true })
check('工作模式中手动入睡仍有效', (await call('/api/lianxi/status')).body.status.sleeping.asleep === true)
check('工作模式关闭 → 配置成功', (await post('/api/lianxi/config', { patch: { workModeEnabled: false } })).status === 200)
check('关闭工作模式不唤醒原本睡着的她', (await call('/api/lianxi/status')).body.status.sleeping.asleep === true)
await post('/api/lianxi/sleep', { asleep: false })
check('可手动恢复清醒', (await call('/api/lianxi/status')).body.status.sleeping.asleep === false)


check('画图：关着开关 → 未就绪', status.tools.image.configured === false && status.tools.image.enabled === false)
check('搜索：切到 free 但密钥在 → configured 仍反映密钥', status.tools.search.configured === true && status.tools.search.provider === 'free')
const configFile = readFileSync(join(dataRoot, 'config.json'), 'utf8')
check('远程配置修改保留管理员离线分组', configFile.includes(PRIVATE_GROUP_SENTINEL))
check('config.json 里没有任何明文密钥', !/PLAINTEXT/.test(configFile))
check('整条链路上没有泄漏明文', leaks.length === 0, leaks.join('；'))

// ============ [2] 前端 ↔ Host ↔ 引擎 ============
console.log('\n[2] 前端：设置页画图/搜索组')
let factory = null
const doc = { head: { appendChild: () => {} }, createElement: (tag) => ({ tag, dataset: {}, textContent: '' }), querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} }
new Function('window', 'document', readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (d) => { factory = d.factory } } }, doc)
const exportsClient = factory(() => ({ createElement: MiniReact.createElement, useState: MiniReact.useState, useEffect: MiniReact.useEffect, useCallback: MiniReact.useCallback, useRef: MiniReact.useRef }))
let dicts = {}
const slots = []
const ctx = {
  locale: {
    bind: () => (key, args) => { let text = dicts.zh?.[key] ?? key; if (args !== undefined) for (const [n, v] of Object.entries(args)) text = text.replace(`{${n}}`, String(v)); return text },
    register: (ns, d) => { dicts = d },
  },
  effect: (fn) => fn(),
  sidebarRightTabs: { register: () => () => {} },
  slots: { inject: (name, register) => register(), register: (options, component) => { slots.push({ options, component }); return () => {} } },
}
exportsClient.apply(ctx)
const t = ctx.locale.bind('lianxiPanel')
const StatusBody = slots.find((s) => s.options.key.endsWith('#status')).component
const SettingsBody = slots.find((s) => s.options.key.endsWith('#settings')).component

// 前端的 fetch（相对路径 /api/lianxi/*）直接转给真 Host 路由；后端引擎访问 http(s):// 上游网关走真实 fetch
const realFetch = globalThis.fetch
globalThis.fetch = async (url, init) => {
  const path = String(url)
  if (/^https?:\/\//i.test(path)) return realFetch(url, init)
  const route = routes.get(path)
  if (route === undefined) return { json: async () => ({ ok: false, reason: 'no-route' }) }
  const { body } = await invokeJson(route, new Request(`http://127.0.0.1${path}`, init), TEST_OWNER)
  return { json: async () => body }
}
class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.handlers = new Map(); this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn) }
  fire(type, payload) { for (const fn of this.handlers.get(type) ?? []) fn(payload) }
  close() { this.closed = true }
}
globalThis.EventSource = FakeEventSource

function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) { for (const c of node) { const f = findNode(c, predicate); if (f !== null) return f } return null }
  if (predicate(node)) return node
  for (const c of node.children ?? []) { const f = findNode(c, predicate); if (f !== null) return f }
  return null
}
async function settingsTree() {
  for (let i = 0; i < 40; i++) {
    const html = MiniReact.renderToMarkup(SettingsBody, { t })
    if (!html.includes('loading')) return MiniReact.renderToTree(SettingsBody, { t })
    await settle(5)
  }
  return MiniReact.renderToTree(SettingsBody, { t })
}
const group = (tree, name) => findNode(tree, (n) => n.props?.['data-lianxi-group'] === name)
const textInput = (tree, label) => findNode(tree, (n) => n.type === 'input' && n.props?.type === 'text' && n.props?.['aria-label'] === label)

MiniReact.resetInstances()
FakeEventSource.instances = []
let tree = await settingsTree()
check('设置页有「画图」组', group(tree, 'image') !== null)
check('设置页有「搜索」组', group(tree, 'search') !== null)
check('设置页有画图密钥块和搜索密钥块', group(tree, 'secret-image') !== null && group(tree, 'secret-search') !== null)
check('主密钥块仍在', group(tree, 'secret') !== null)
check('画图组有 4 项：开关/服务/地址/模型', findNode(group(tree, 'image'), (n) => n.props?.role === 'switch') !== null && findNode(group(tree, 'image'), (n) => n.type === 'select') !== null && textInput(group(tree, 'image'), 'API 地址') !== null && textInput(group(tree, 'image'), '模型') !== null)
check('搜索组有 2 项：服务/地址', findNode(group(tree, 'search'), (n) => n.type === 'select') !== null && textInput(group(tree, 'search'), 'API 地址（留空用默认）') !== null)
check('画图开关反映引擎里的值（关着）', findNode(group(tree, 'image'), (n) => n.props?.role === 'switch').props['aria-checked'] === false)
check('地址输入框显示引擎里的值', textInput(group(tree, 'image'), 'API 地址').props.value === 'https://api.example.com/v1')
const imageProtocol = findNode(group(tree,'image'),n=>n.type==='select'&&n.props['aria-label']==='接口协议')
check('图像路由由协议决定，旧版服务标签不再作为新设置',imageProtocol?.props.value==='openai' &&
  !findNode(group(tree,'image'),n=>n.props?.['aria-label']==='服务'))
imageProtocol.props.onChange({target:{value:'dashscope'}})
await settle(40)
const selectedProtocol=(await call('/api/lianxi/config')).body.config
check('实际保存异步协议，保留旧版标签值',selectedProtocol.imageProtocol==='dashscope' && selectedProtocol.imageProvider==='custom')
tree=await settingsTree()
findNode(group(tree,'image'),n=>n.type==='select'&&n.props['aria-label']==='接口协议').props.onChange({target:{value:'openai'}})
await settle(40)
check('切回同步协议后端配置同步', (await call('/api/lianxi/config')).body.config.imageProtocol==='openai')
tree=await settingsTree()

// 改模型：onChange 改草稿 → onBlur 提交 → Host → 引擎
const modelInput = textInput(group(tree, 'image'), '模型')
modelInput.props.onChange({ target: { value: '  gpt-image-1  ' } })
tree = MiniReact.renderToTree(SettingsBody, { t })
textInput(group(tree, 'image'), '模型').props.onBlur()
await settle(40)
check('改模型 → 引擎里变了（已去掉首尾空白）', (await call('/api/lianxi/config')).body.config.imageModel === 'gpt-image-1')
tree = await settingsTree()
check('提示「已保存」', MiniReact.renderToMarkup(SettingsBody, { t }).includes('已保存'))

// 没改就不写
const writesBefore = JSON.stringify((await call('/api/lianxi/config')).body.config)
textInput(group(tree, 'image'), '模型').props.onBlur()
await settle(30)
check('没改动就不发写请求', JSON.stringify((await call('/api/lianxi/config')).body.config) === writesBefore)

// 改成非法端点：Host 拒绝，面板显示原因，引擎里没变
tree = MiniReact.renderToTree(SettingsBody, { t })
textInput(group(tree, 'image'), 'API 地址').props.onChange({ target: { value: 'javascript:alert(1)' } })
tree = MiniReact.renderToTree(SettingsBody, { t })
textInput(group(tree, 'image'), 'API 地址').props.onBlur()
await settle(40)
const html = MiniReact.renderToMarkup(SettingsBody, { t })
check('非法端点：面板显示原因', html.includes('data-lianxi-notice="error"') && html.includes('端点必须是 http(s)://'), html.match(/data-lianxi-notice[^<]{0,120}/)?.[0])
check('非法端点：引擎里没变', (await call('/api/lianxi/config')).body.config.imageApiEndpoint === 'https://api.example.com/v1')
tree = await settingsTree()
check('地址未保存时不显示原密钥，也不允许单独保存', !html.includes('sk-********ef') &&
  findNode(group(tree,'secret-image'), n=>n.props?.['data-lianxi-secret-submit']).props.disabled)
textInput(group(tree,'image'),'API 地址').props.onChange({target:{value:'https://api.example.com/v1'}})

// 开关、下拉
tree = await settingsTree()
findNode(group(tree, 'image'), (n) => n.props?.role === 'switch').props.onClick()
await settle(40)
check('开关打开 → 引擎里 imageEnabled=true', (await call('/api/lianxi/config')).body.config.imageEnabled === true)
tree = await settingsTree()
findNode(group(tree, 'search'), (n) => n.type === 'select').props.onChange({ target: { value: 'tavily' } })
await settle(40)
check('搜索服务切到 tavily', (await call('/api/lianxi/config')).body.config.searchProvider === 'tavily')

// 密钥：保存后徽标立刻变（修的 bug：以前要刷新才变）
tree = await settingsTree()
const imageSecretBefore = MiniReact.renderToMarkup(SettingsBody, { t })
check('画图密钥块显示「已配置」（上面 Host 测试里已存过）', /data-lianxi-group="secret-image".{0,400}data-lianxi-secret-state="configured"/.test(imageSecretBefore))
check('画图密钥块显示掩码', imageSecretBefore.includes('sk-********ef'))
check('页面里没有任何明文密钥', !/PLAINTEXT/.test(imageSecretBefore))

// 保存后徽标立刻变：必须从「未配置」开始，否则断言什么也证明不了。
// 换一个全新的 Host + 引擎（新数据目录），路由表里的路由被新实例顶替。
const freshRoot = mkdtempSync(join(tmpdir(), 'lianxi-tools-panel2-'))
await apply({
  logger: { warn: () => {} },
  effect: (fn) => fn(),
  webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
}, { engineRoot: ENGINE_ROOT, dataRoot: freshRoot })
MiniReact.resetInstances()
tree = await settingsTree()
const virgin = MiniReact.renderToMarkup(SettingsBody, { t })
check('新引擎：搜索密钥一开始是「未配置」', /data-lianxi-group="secret-search".{0,400}data-lianxi-secret-state="missing"/.test(virgin))
check('新引擎：画图密钥也是「未配置」', /data-lianxi-group="secret-image".{0,400}data-lianxi-secret-state="missing"/.test(virgin))
check('新引擎：没有掩码可显示', !/\*{8}/.test(virgin))

const newKey = 'tvly-FROM-PANEL-1234567890abcdef'
const input = findNode(group(tree, 'secret-search'), (n) => n.props?.['data-lianxi-secret-input'] === true)
input.props.onChange({ target: { value: newKey } })
tree = MiniReact.renderToTree(SettingsBody, { t })
findNode(group(tree, 'secret-search'), (n) => n.props?.['data-lianxi-secret-submit'] === true).props.onClick()
await settle(60)
const afterHtml = MiniReact.renderToMarkup(SettingsBody, { t })
check('保存搜索密钥 → 徽标立刻变成「已配置」（不用刷新）', /data-lianxi-group="secret-search".{0,400}data-lianxi-secret-state="configured"/.test(afterHtml))
check('保存后显示掩码 tvl********ef', afterHtml.includes('tvl********ef'), afterHtml.match(/tvl[*]+\w+/)?.[0])
check('画图密钥块不受影响，仍是「未配置」', /data-lianxi-group="secret-image".{0,400}data-lianxi-secret-state="missing"/.test(afterHtml))
check('保存后输入框清空，明文不在页面里', !afterHtml.includes('FROM-PANEL'))
check('引擎的凭据库里确实存了', (await call('/api/lianxi/config')).body.secrets.search.configured === true)
check('另一把密钥在引擎里也没被动', (await call('/api/lianxi/config')).body.secrets.image.configured === false)

// 主密钥：保存后徽标同样立刻变（原来的 bug：要刷新才变）
const mainInput = findNode(group(MiniReact.renderToTree(SettingsBody, { t }), 'secret'), (n) => n.props?.['data-lianxi-secret-input'] === true)
mainInput.props.onChange({ target: { value: 'main-FROM-PANEL-abcdefghijklmnop' } })
findNode(group(MiniReact.renderToTree(SettingsBody, { t }), 'secret'), (n) => n.props?.['data-lianxi-secret-submit'] === true).props.onClick()
await settle(60)
const mainHtml = MiniReact.renderToMarkup(SettingsBody, { t })
check('主密钥：保存后徽标立刻变成「已配置」', /data-lianxi-group="secret".{0,400}data-lianxi-secret-state="configured"/.test(mainHtml))
check('主密钥：页面里没有明文', !mainHtml.includes('FROM-PANEL'))

// 模型接口工作台：自定义请求地址 + 自定义请求头 + SSE 推送不丢草稿 + 渠道切换/删除无残留 + 本地假网关端到端
{
  let tModel = MiniReact.renderToTree(SettingsBody, { t })
  const modelGrp = group(tModel, 'model')
  check('模型组含自定义请求地址输入框', textInput(modelGrp, '自定义请求地址（API 地址）') !== null)
  textInput(modelGrp, '自定义请求地址（API 地址）').props.onChange({ target: { value: 'https://custom-gateway.example/v1' } })
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  textInput(group(tModel, 'model'), '自定义请求地址（API 地址）').props.onBlur()
  await settle(40)
  check('自定义请求地址失焦即写入引擎 config.chatApiEndpoint', (await call('/api/lianxi/config')).body.config.chatApiEndpoint === 'https://custom-gateway.example/v1')

  tModel = MiniReact.renderToTree(SettingsBody, { t })
  const addHdrBtn = findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-add'] === true)
  check('模型组含「+ 添加请求头」按钮', addHdrBtn !== null)
  addHdrBtn.props.onClick()
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-key'] === 0).props.onChange({ target: { value: 'X-Custom-Token' } })
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onChange({ target: { value: 'hdr-secret-val' } })
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onBlur()
  await settle(40)
  check('自定义请求头失焦即写入引擎 config.chatHeaders', (await call('/api/lianxi/config')).body.config.chatHeaders?.['X-Custom-Token'] === 'hdr-secret-val')

  // 回归 1：用户正在编辑已有请求头的值（或新增行），尚未失焦提交时，SSE 推来同值但新对象引用的 config，草稿绝不丢失
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onChange({ target: { value: 'draft-editing-not-blurred-yet' } })
  const latestStatus = (await call('/api/lianxi/status')).body.status
  check('全局状态不包含 profile 自定义请求头或密钥值', !JSON.stringify(latestStatus).includes('hdr-secret-val') && !('chatHeaders' in latestStatus.config) && !('chatApiEndpoint' in latestStatus.config))
  // 模拟 SSE 推送一帧 JSON.parse 后的新对象引用（敏感字段来自专用 /config 读取，草稿不丢）
  for (const es of FakeEventSource.instances) {
    es.fire('message', { data: JSON.stringify({ type: 'status', status: JSON.parse(JSON.stringify(latestStatus)) }) })
  }
  await settle(25)
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  const currentDraftVal = findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0)?.props?.value
  check('SSE 推送同值新引用 config 不会覆盖正在编辑的自定义请求头草稿', currentDraftVal === 'draft-editing-not-blurred-yet', String(currentDraftVal))
  // 失焦提交新草稿值
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onBlur()
  await settle(40)
  check('编辑后的请求头失焦正常提交', (await call('/api/lianxi/config')).body.config.chatHeaders?.['X-Custom-Token'] === 'draft-editing-not-blurred-yet')

  // 回归 2：自定义渠道保存、切换回 custom 与删除已保存渠道不留状态残留
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-name'] === true).props.onChange({ target: { value: '测试渠道A' } })
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-add'] === true).props.onClick()
  await settle(50)
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  const chSelect = findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-select'] === true)
  check('存为新渠道后自动选中 saved:ch_*', String(chSelect?.props?.value || '').startsWith('saved:'))
  // 切回 custom，channelName 应清空不残留
  chSelect.props.onChange({ target: { value: 'custom' } })
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  check('切回 custom 渠道时清空渠道名不残留', findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-name'] === true)?.props?.value === '')
  // 切回刚存的 saved 渠道再点删除，应完整清空残留配置
  const savedOpt = (await call('/api/lianxi/config')).body.config.chatChannels?.[0]?.id
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-select'] === true).props.onChange({ target: { value: 'saved:' + savedOpt } })
  tModel = MiniReact.renderToTree(SettingsBody, { t })
  findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-delete'] === true).props.onClick()
  await settle(50)
  const cfgAfterDel = (await call('/api/lianxi/config')).body.config
  check('删除自定义渠道后配置与草稿彻底重置无残留',
    cfgAfterDel.chatChannel === 'custom'
    && cfgAfterDel.chatChannelName === ''
    && cfgAfterDel.chatApiEndpoint === ''
    && Object.keys(cfgAfterDel.chatHeaders || {}).length === 0)

  // 回归 2b：两个 headers 不同的已保存渠道 A/B，从 A 切换到 B 后发生无关 config 字段真实变化（SSE 推帧或点任意开关），B 的 headers 绝不被静默覆盖回 A
  {
    const chA = { id: 'ch_a', name: '渠道A', endpoint: 'https://a.example/v1', model: 'model-a', headers: { 'X-A': 'a' } }
    const chB = { id: 'ch_b', name: '渠道B', endpoint: 'https://b.example/v1', model: 'model-b', headers: { 'X-B': 'b' } }
    await post('/api/lianxi/config', {
      patch: {
        chatChannels: [chA, chB],
        chatChannel: 'ch_a',
        chatChannelName: '渠道A',
        chatApiEndpoint: chA.endpoint,
        chatModel: chA.model,
        chatHeaders: chA.headers,
      },
    })
    const st0 = (await call('/api/lianxi/status')).body.status
    for (const es of FakeEventSource.instances) es.fire('message', { data: JSON.stringify({ type: 'status', status: JSON.parse(JSON.stringify(st0)) }) })
    await settle(25)
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    // 在 UI 上把渠道从 saved:ch_a 切换到 saved:ch_b
    const modelInput = key => findNode(group(tModel, 'model'), n => n.props?.['data-lianxi-' + key] === true)
    modelInput('model-key-input').props.onChange({target:{value:'UNSAVED_A'}})
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    check('输入的密钥仍在 A 的表单里', modelInput('model-key-input').props.value === 'UNSAVED_A')
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-select'] === true).props.onChange({ target: { value: 'saved:ch_b' } })
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    check('切到 B 时不把 A 的密钥草稿带到新地址', modelInput('model-key-input').props.value === '')
    check('切换到已保存渠道 B 后，表单显示 B 的请求头 X-B',
      findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-key'] === 0)?.props?.value === 'X-B'
      && findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0)?.props?.value === 'b')
    // 模拟一次无关 config 字段的真实变化（dailyLimit 改变并通过 SSE 推帧）
    const st1 = JSON.parse(JSON.stringify(st0))
    st1.config.dailyLimit = (st1.config.dailyLimit ?? 30) + 1
    for (const es of FakeEventSource.instances) es.fire('message', { data: JSON.stringify({ type: 'status', status: st1 }) })
    await settle(25)
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    check('切换到已保存渠道 B 后遇到无关 config 变化（SSE 推帧），请求头与渠道仍保持为 B 的 X-B，不被覆盖回 A',
      findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-select'] === true)?.props?.value === 'saved:ch_b'
      && findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-key'] === 0)?.props?.value === 'X-B'
      && findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0)?.props?.value === 'b')
    const field = id => findNode(group(tModel,'model'),n=>n.props?.['aria-label']===t('settings.model.'+id))
    field('name').props.onKeyDown({key:'Enter'})
    field('name').props.onBlur()
    field('endpoint').props.onBlur()
    findNode(group(tModel,'model'),n=>n.props?.['data-lianxi-header-val']===0).props.onBlur()
    await settle(30)
    const active = (await call('/api/lianxi/config')).body.config
    check('渠道 B 尚未提交时，失焦和回车不能将 B 的模型、端点或请求头写到 A',
      active.chatChannel===chA.id && active.chatModel===chA.model &&
      active.chatApiEndpoint===chA.endpoint && active.chatHeaders['X-A']==='a' && !active.chatHeaders['X-B'])
    modelInput('model-key-input').props.onChange({target:{value:'UNSAVED_B'}})
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel, 'model'), n => n.props?.['aria-label'] === t('settings.model.endpoint'))
      .props.onChange({target:{value:chA.endpoint}})
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    check('直接修改地址也清空密钥草稿', modelInput('model-key-input').props.value === '')
    check('切换到其他来源时不保留旧渠道的请求头', !findNode(group(tModel,'model'), n=>n.props?.['data-lianxi-header-key']===0))
    // 清理测试渠道 A/B，通过删除按钮重置回 custom
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-channel-delete'] === true).props.onClick()
    await settle(40)
    await post('/api/lianxi/config', {
      patch: { chatChannels: [], chatChannel: 'custom', chatChannelName: '', chatApiEndpoint: '', chatModel: '', chatHeaders: {} },
    })
  }

  // 回归 3：本地假网关端到端测试（/model-models、/model-test、/model-connect + 自定义请求头透传 + 未填草稿密钥回落已存 main 密钥）
  const receivedHeaders = []
  const gatewayKey = 'main-FROM-PANEL-local-gateway-op'
  const gateway = createServer((req, res) => {
    receivedHeaders.push({ url: req.url, auth: req.headers['authorization'], custom: req.headers['x-gateway-token'] })
    const authOk = req.headers['authorization'] === 'Bearer '+gatewayKey
    const hdrOk = req.headers['x-gateway-token'] === 'gw-pass-999'
    if (!authOk || !hdrOk) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'missing or wrong custom header / auth' } }))
      return
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'custom-model-1', name: 'Custom Model 1' }, { id: 'custom-model-2', name: 'Custom Model 2' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '连接正常' } }] }))
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise((resolve) => gateway.listen(0, '127.0.0.1', resolve))
  const gwPort = gateway.address().port
  const gwBase = `http://127.0.0.1:${gwPort}/v1`

  try {
    // 已保存的主密钥仍属于默认服务。改用本机网关前后均不可用，先提交目标再单独保存对应密钥。
    const previous = (await call('/api/lianxi/config')).body
    check('原服务确有主密钥，网关地址与其不同', previous.secret?.configured === true && !previous.config.chatApiEndpoint)
    const foreign = await post('/api/lianxi/model-models',{channel:'custom',endpoint:gwBase,headers:{'X-Gateway-Token':'gw-pass-999'}})
    check('试查其他来源的模型清单，网关收不到原服务凭据', !foreign.body.ok && receivedHeaders.every(row=>!row.auth))
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    textInput(group(tModel, 'model'), '自定义请求地址（API 地址）').props.onChange({ target: { value: gwBase } })
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    textInput(group(tModel, 'model'), '自定义请求地址（API 地址）').props.onBlur()
    await settle(40)
    const changed = (await call('/api/lianxi/config')).body
    check('改址后旧密钥仍未配对，只有失配提示',
      changed.config.chatApiEndpoint === gwBase && changed.secret?.mismatch === true &&
      !changed.secret.configured && changed.secret.masked === null)
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel,'model'), n=>n.props?.['data-lianxi-model-key-input']).props.onChange({target:{value:gatewayKey}})
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    await awaitUiAction(findNode(group(tModel,'model'), n=>n.props?.['data-lianxi-secret-submit']), '为已保存地址配置网关密钥')
    await settle()
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-add'] === true).props.onClick()
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-key'] === 0).props.onChange({ target: { value: 'X-Gateway-Token' } })
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onChange({ target: { value: 'gw-pass-999' } })

    // 1) 点击「↻ 获取模型列表」按钮 → 走 /api/lianxi/model-models → 透传自定义请求头 + 回落已保存 main 密钥
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    await awaitUiAction(findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-fetch-models'] === true), '获取模型列表')
    const afterFetchHtml = MiniReact.renderToMarkup(SettingsBody, { t })
    check('端到端获取模型列表：透传自定义请求头与已存密钥，成功拉回 2 个模型并渲染到下拉列表',
      afterFetchHtml.includes('已获取 2 个模型') && afterFetchHtml.includes('custom-model-1') && afterFetchHtml.includes('custom-model-2'))

    // 2) 请求头不对时测试调用失败（证明真实校验而非空转）
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onChange({ target: { value: 'wrong-token' } })
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    await awaitUiAction(findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-model-test'] === true), '错误请求头测试调用')
    check('端到端测试调用：错误自定义请求头被上游 401 拒绝并反馈错误',
      MiniReact.renderToMarkup(SettingsBody, { t }).includes('data-lianxi-model-test-result="error"'))

    // 3) 恢复正确自定义请求头，点击「⚡ 测试调用」→ 走 /api/lianxi/model-test → 调通上游
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-header-val'] === 0).props.onChange({ target: { value: 'gw-pass-999' } })
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    await awaitUiAction(findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-model-test'] === true), '正确请求头测试调用')
    const afterTestHtml = MiniReact.renderToMarkup(SettingsBody, { t })
    check('端到端测试调用：正确自定义请求头调通上游并显示回复「连接正常」',
      afterTestHtml.includes('data-lianxi-model-test-result="ok"') && afterTestHtml.includes('连接正常'))

    // 4) 点击「✓ 保存并立即连接」→ 走 /api/lianxi/model-connect → 写配置 + 引擎 brain.model.connect() 經 chatFetch 带自定义请求头真调通探针
    tModel = MiniReact.renderToTree(SettingsBody, { t })
    await awaitUiAction(findNode(group(tModel, 'model'), (n) => n.props?.['data-lianxi-model-connect'] === true), '保存并连接模型')
    const afterConnHtml = MiniReact.renderToMarkup(SettingsBody, { t })
    const liveStatusAfterConn = (await call('/api/lianxi/status')).body.status
    const liveCfgAfterConn = (await call('/api/lianxi/config')).body
    check('端到端保存并连接：UI 显示已接通且连接成功横幅',
      afterConnHtml.includes('data-lianxi-model-conn="online"') && afterConnHtml.includes('模型已真实接通并保存'))
    check('端到端保存并连接：引擎 status.model.connected 为 true（探针经 chatFetch 带自定义请求头真调通）',
      liveStatusAfterConn.model?.connected === true && liveStatusAfterConn.model?.model === 'custom-model-1')
    check('端到端保存并连接：上游网关确实收到了自定义请求头 x-gateway-token',
      receivedHeaders.some((h) => h.url === '/v1/chat/completions' && h.custom === 'gw-pass-999'))
    check('端到端保存并连接：密钥只回掩码绝不回明文，config.json 无明文密钥',
      liveCfgAfterConn.secret?.configured === true
      && liveCfgAfterConn.secret?.masked === 'mai********op'
      && !JSON.stringify(liveCfgAfterConn).includes('FROM-PANEL')
      && !readFileSync(join(freshRoot, 'config.json'), 'utf8').includes('FROM-PANEL'))
  } finally {
    await new Promise((resolve) => gateway.close(resolve))
  }
}

// ============ [3] 状态页：本子 / 画册 / 工具 ============
console.log('\n[3] 状态页：本子、画册、工具')
const { createBrain } = await import(pathToFileURL(join(ENGINE_ROOT, 'src/core/brain.js')).href)
const demo = createBrain({ dataRoot: mkdtempSync(join(tmpdir(), 'lianxi-tools-demo-')) })
function renderFrame(status) {
  MiniReact.resetInstances()
  FakeEventSource.instances = []
  MiniReact.renderToMarkup(StatusBody, { t })
  FakeEventSource.instances[0].fire('message', { data: JSON.stringify({ type: 'status', status }) })
  return MiniReact.renderToMarkup(StatusBody, { t })
}
let page = renderFrame(JSON.parse(JSON.stringify(demo.view())))
check('空本子：显示「还没写过」', page.includes('data-lianxi-notebook-empty') && page.includes('（还没写过）'))
check('空画册：显示「还没画过」', page.includes('data-lianxi-paintings-empty') && page.includes('（还没画过）'))
check('外部绘图未配置不等于本地画笔停用', page.includes('data-lianxi-tool-image="off"') && page.includes('配置不完整')
  && page.includes('data-lianxi-tool-local="on"') && !page.includes('默认不画'))
check('工具状态：搜索免费（必应 / 360）', page.includes('data-lianxi-tool-search="free"') && page.includes('免费（必应 / 360）'))

demo.notebook.write('今天画了一幅海边的画，天很蓝。' + '字'.repeat(300), { title: '海边' })
demo.notebook.write('想起答应过他的事', { title: '待办' })
demo.paintings.add({ prompt: '海边', url: 'https://img.example.com/sea.png' })
demo.paintings.add({ prompt: '花园（只有 b64）', b64: 'QUJD'.repeat(100000) })
demo.paintings.add({ prompt: '恶意链接', url: 'javascript:alert(1)' })
demo.paintings.add({ prompt: '内联数据', url: 'data:image/svg+xml,<svg onload=alert(1)>' })
demo.config.imageApiEndpoint = 'https://api.example.com/v1'
demo.config.imageModel = 'dall-e'
demo.saveSecret('image', 'sk-demo-key-1234567890')
demo.saveSecret('search', 'tvly-demo-key-1234567890')
demo.config.searchProvider = 'tavily'
const frame = JSON.parse(JSON.stringify(demo.view()))
page = renderFrame(frame)
check('无所有者标志不能从旧状态帧打开本子', !page.includes('data-lianxi-studio-tab=') && !page.includes('海边'))
check('旧状态帧内的私有开头和全文不渲染', !page.includes('今天画了一幅海边的画') && !page.includes('字'.repeat(100)))
check('本子：仅显示私有篇数', page.includes('有 2 篇'))
check('本子：折叠区头部显示篇数', /data-lianxi-fold="notebook"[^>]*><summary[^>]*><span>本子<\/span><span[^>]*>2<\/span>/.test(page))
check('画册：旧状态帧里的 https 链接不能触发外部请求', !page.includes('https://img.example.com/sea.png'))
check('画册：未打开不能请求原图', !page.includes('/api/lianxi/painting?id='))
check('画册：javascript: 链接不渲染成图', !page.includes('javascript:'))
check('画册：data: 链接不渲染成图', !page.includes('data:image/svg'))
check('画册：不显示旧帧里的提示词或图片数据', !page.includes('花园（只有 b64）') && !page.includes('QUJDQUJD'))
check('推送帧里没有图片 b64 数据', !JSON.stringify(frame).includes('QUJDQUJD'))
check('推送帧里没有任何明文密钥', !JSON.stringify(frame).includes('demo-key'))
check('推送帧很小（本子全文/b64 不进帧）', JSON.stringify(frame).length < 25000, String(JSON.stringify(frame).length))
check('工具状态只说明配置完整，不冒充连通实测', page.includes('data-lianxi-tool-image="ready"') && page.includes('已配置'))
check('工具状态：搜索走 Tavily', page.includes('data-lianxi-tool-search="ready"') && page.includes('Tavily'))
page = renderFrame({ ...frame, tools: { image: { enabled: false, configured: true }, search: { provider: 'tavily', configured: false } } })
check('外部服务即使凭据完整，关闭后也不显示已就绪', page.includes('data-lianxi-tool-image="off"') && page.includes('已关闭'))
check('Tavily 没密钥：显示免费（必应 / 360）', page.includes('免费（必应 / 360）'))

// ============ [4] 新增配置项、嵌入双通道、embed 密钥与已睡时长 ============
console.log('\n[4] 语义嵌入双通道、新增配置项与已睡时长')
const embedSecretRes = await post('/api/lianxi/secret', { name: 'embed', value: 'sk-embed-PANEL-1234567890abcdef' })
check('POST /secret 支持 embed 密钥 → 200', embedSecretRes.status === 200 && embedSecretRes.body.name === 'embed' && embedSecretRes.body.secret.configured === true)
check('GET /config 返回四把密钥（含 embed）', (await call('/api/lianxi/config')).body.secrets?.embed?.configured === true)
check('embedLocalModel 拒绝路径穿越 ../', (await post('/api/lianxi/config', { patch: { embedLocalModel: '../evil/model' } })).status === 400)
check('embedLocalModel 接受合法 1024 维模型名', (await post('/api/lianxi/config', { patch: { embedLocalModel: 'Xenova/bge-large-zh-v1.5' } })).status === 200)
check('embedApiEndpoint 拒绝非 http 协议', (await post('/api/lianxi/config', { patch: { embedApiEndpoint: 'ftp://example.com' } })).status === 400)
check('embedDimensions 接受 1024 与 null，拒绝越界 32',
  (await post('/api/lianxi/config', { patch: { embedDimensions: 1024 } })).status === 200
  && (await post('/api/lianxi/config', { patch: { embedDimensions: null } })).status === 200
  && (await post('/api/lianxi/config', { patch: { embedDimensions: 32 } })).status === 400)
check('imageProtocol 接受 openai / dashscope，拒绝其他',
  (await post('/api/lianxi/config', { patch: { imageProtocol: 'dashscope' } })).status === 200
  && (await post('/api/lianxi/config', { patch: { imageProtocol: 'invalid' } })).status === 400)
check('willpowerLimit / llmLimits / backup* 校验生效',
  (await post('/api/lianxi/config', { patch: { willpowerLimit: 5, llmLimits: { sleep: 0 }, backupEnabled: true, backupIntervalHours: 6, backupSlots: 4 } })).status === 200
  && (await post('/api/lianxi/config', { patch: { willpowerLimit: -1 } })).status === 400
  && (await post('/api/lianxi/config', { patch: { llmLimits: { sleep: 1000 } } })).status === 400
  && (await post('/api/lianxi/config', { patch: { llmLimits: { other: 1 } } })).status === 400
  && (await post('/api/lianxi/config', { patch: { backupIntervalHours: 0 } })).status === 400
  && (await post('/api/lianxi/config', { patch: { backupSlots: 20 } })).status === 400)

// 公开状态不泄露云端嵌入端点与模型名
const pubSt = (await call('/api/lianxi/status')).body.status
await post('/api/lianxi/config', { patch: { embedApiEndpoint: 'https://secret-embed.invalid/v1', embedModel: 'PRIVATE-EMBED-MODEL' } })
const pubStAfter = (await call('/api/lianxi/status')).body.status
check('公开状态不含 embedApiEndpoint 与 embedModel',
  !JSON.stringify(pubStAfter).includes('secret-embed.invalid') && !JSON.stringify(pubStAfter).includes('PRIVATE-EMBED-MODEL'))
check('status().embed 暴露 local 与 cloud 双槽位状态',
  pubSt.embed?.local !== undefined && pubSt.embed?.cloud !== undefined)

// 状态页：睡着且有 sinceMs 时显示「已睡」，醒着时不显示
const sleepingPage = renderFrame({ ...frame, clock: { ...frame.clock, asleep: true, awakeHours: 0 }, sleeping: { ...frame.sleeping, asleep: true, sinceMs: Date.now() - 90 * 60e3 } })
check('状态页睡着时渲染 data-lianxi-slept-for（已睡）', sleepingPage.includes('data-lianxi-slept-for="true"') && sleepingPage.includes('已睡'))
const awakePage = renderFrame({ ...frame, clock: { ...frame.clock, asleep: false, awakeHours: 2 }, sleeping: { ...frame.sleeping, asleep: false, sinceMs: null } })
check('状态页醒着时不渲染已睡时长', !awakePage.includes('data-lianxi-slept-for'))

// 状态页：语义嵌入卡片并列展示本地与云端双通道
const dualEmbedPage = renderFrame({
  ...frame,
  embed: {
    mode: 'cloud', ready: true, vectors: 12, dim: 1024, floor: 0.55, broken: null,
    local: { ready: true, broken: null, vectors: 8, dim: 1024 },
    cloud: { configured: true, ready: true, broken: null, vectors: 12, dim: 1024 },
  },
})
check('状态页语义嵌入卡片同时渲染本地通道与云端通道',
  dualEmbedPage.includes('data-lianxi-embed-local="true"')
  && dualEmbedPage.includes('data-lianxi-embed-cloud="true"')
  && dualEmbedPage.includes('data-lianxi-embed-dim="true"'))

// /api/lianxi/embed-test 端到端测试（本地假 /v1/embeddings 网关）
{
  const http = await import('node:http')
  let failEmbed = false
  let seenEmbedAuth = ''
  const embedServer = http.createServer((req, res) => {
    seenEmbedAuth = String(req.headers.authorization || '')
    res.setHeader('content-type', 'application/json')
    if (failEmbed) {
      res.writeHead(502)
      res.end(JSON.stringify({ error: { message: 'UPSTREAM-EMBED-SECRET-ERR' } }))
      return
    }
    res.writeHead(200)
    res.end(JSON.stringify({ data: [{ index: 0, embedding: Array(1024).fill(0.01) }] }))
  })
  await new Promise((resolve) => embedServer.listen(0, '127.0.0.1', resolve))
  const embedPort = embedServer.address().port
  const embedUrl = `http://127.0.0.1:${embedPort}/v1`
  try {
    await post('/api/lianxi/config', { patch: { embedApiEndpoint: embedUrl, embedModel: 'test-embed-1024', embedDimensions: 1024 } })
    const embedCfg = (await call('/api/lianxi/config')).body
    await post('/api/lianxi/embed-test', {})
    check('原嵌入密钥已在首个服务配对，不会随地址迁移',
      embedCfg.secrets.embed?.mismatch === true && !embedCfg.secrets.embed.configured && !seenEmbedAuth)
    const localKey = 'fixture-embed-panel-local-only'
    const rebound = await post('/api/lianxi/secret', {name:'embed',value:localKey,endpoint:embedUrl,
      configRevision:embedCfg.configRevision})
    check('为当前嵌入地址单独保存密钥',rebound.body.ok && rebound.body.secret?.configured)
    const okRes = await post('/api/lianxi/embed-test', {})
    check('POST /embed-test 成功返回 1024 维且携带已存 embed 密钥',
      okRes.status === 200 && okRes.body.ok === true && okRes.body.dim === 1024
      && seenEmbedAuth === 'Bearer '+localKey, JSON.stringify(okRes.body))
    failEmbed = true
    const errRes = await post('/api/lianxi/embed-test', {})
    check('POST /embed-test 上游失败只返回固定短码且不泄露上游详情或密钥',
      errRes.status === 200 && errRes.body.ok === false && errRes.body.reason === 'embed-test-failed'
      && !JSON.stringify(errRes.body).includes('UPSTREAM-EMBED-SECRET-ERR')
      && !JSON.stringify(errRes.body).includes(localKey) && !JSON.stringify(errRes.body).includes('sk-embed-PANEL'))
    check('POST /embed-test 拒绝非 http 端点',
      (await post('/api/lianxi/embed-test', { endpoint: 'ftp://bad.example' })).status === 400)
  } finally {
    await new Promise((resolve) => embedServer.close(resolve))
  }
}

// ---------- 收尾 ----------
MiniReact.unmountAll()
rmSync(dataRoot, { recursive: true, force: true })
console.log(`\n结果：${passed} 通过，${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
