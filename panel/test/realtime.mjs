// test/realtime.mjs
// 验证实时推送：变化检测 + SSE 路由。
//
// 三件事：
//   1. fingerprint()：什么算「可感知的变化」，什么不算
//   2. StatusWatcher：变了才推，没变不推；总线事件立刻推
//   3. /events 路由：真的开出一条 SSE 流，变化时写出帧
//
// 跑法：node test/realtime.mjs <引擎目录>

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mock } from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { invokeJson, TEST_OWNER } from './mock-http.mjs'
import { EngineHost } from '../src/engine.js'

const ENGINE_ROOT = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0

/**
 * 断言。
 * @param {string} name - 用例名。
 * @param {boolean} condition - 是否通过。
 * @param {string} [detail] - 失败时打印的细节。
 */
function check(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ok   ${name}`)
  } else {
    failed++
    console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

const { hasPerceptibleChange, StatusWatcher, sseFrame } = await import(
  pathToFileURL(join(PANEL_ROOT, 'src/watch.js')).href
)

// ---------- 1. 变化检测 ----------
console.log('\n[1] 变化检测：什么算「变了」')

/** 造一帧状态。 */
function makeStatus(overrides = {}) {
  const base = {
    config: { engineEnabled: true, dailyLimit: 30, museEnabled: true },
    emotion: {
      dims: { 喜: 0, 怒: 0, 忧: 0, 思: 0, 悲: 0, 恐: 0, 惊: 0, 羞愧: 0, 内疚: 0, 自豪: 0, 感激: 0, 孤单: 0, 无聊: 0 },
      freshWindowOpen: false,
    },
    clock: { hour: 14, circadian: 0.9, tired: 0.2, fatigue: 0.1, awakeHours: 3, gapHours: 5.2 },
    loop: { resting: false, nextWake: 0, urge: 0.35, restless: 0.35, promised: 0 },
    experience: { revision: 0, at: null, source: null, reason: '', expression: '', processing: false },
    memory: 123,
    reviewPending: 5,
    auditCount: 456,
    llm: { used: 3, day: '2026-12-05', limit: 30, remaining: 27 },
  }
  return { ...base, ...overrides }
}

/** 上一帧 → 这一帧，有没有可感知的变化。 */
function changed(mutate) {
  const a = makeStatus()
  const b = makeStatus()
  mutate(b)
  return hasPerceptibleChange(a, b)
}

check('完全相同 → 没变', !hasPerceptibleChange(makeStatus(), makeStatus()))
check('第一次（上一帧是 null）→ 算变', hasPerceptibleChange(null, makeStatus()))
check('null 当前帧 → 没变', !hasPerceptibleChange(makeStatus(), null))

// 情绪：差值要 > 0.005
check('情绪 0 → 0.18 → 变了', changed((s) => { s.emotion.dims.喜 = 0.18 }))
check('情绪 0 → 0.004 → 没变（差值不到显示精度）', !changed((s) => { s.emotion.dims.喜 = 0.004 }),
  '这是桶边界 bug 的回归点：0.004/0.005 四舍五入会跨桶')
check('情绪 0 → 0.005 → 没变（正好等于容差，不算超过）', !changed((s) => { s.emotion.dims.喜 = 0.005 }))
check('情绪 0 → 0.006 → 变了', changed((s) => { s.emotion.dims.喜 = 0.006 }))
check('情绪 0.18 → 0.181 → 没变', !changed((s) => {
  const a = makeStatus(); a.emotion.dims.喜 = 0.18
  const b = makeStatus(); b.emotion.dims.喜 = 0.181
  return hasPerceptibleChange(a, b)
}))

// gapHours：一直涨，容差 0.01 小时
check('gapHours 5.20 → 5.21 → 没变（36 秒内）', !changed((s) => { s.clock.gapHours = 5.21 }))
check('gapHours 5.20 → 5.25 → 变了', changed((s) => { s.clock.gapHours = 5.25 }))

// 整数：差 1 才算变
check('记忆数 123 → 124 → 变了', changed((s) => { s.memory = 124 }))
check('待裁决 5 → 6 → 变了', changed((s) => { s.reviewPending = 6 }))
check('审计数 456 → 457 → 变了', changed((s) => { s.auditCount = 457 }))
check('感受 revision 0 → 1 → 变了', changed((s) => { s.experience.revision = 1 }))
check('LLM 已用 3 → 4 → 变了', changed((s) => { s.llm.used = 4 }))

// 内循环
check('进入休息 → 变了', changed((s) => { s.loop.resting = true; s.loop.nextWake = 1 }))
check('冲动 0.35 → 0.40 → 变了', changed((s) => { s.loop.urge = 0.40 }))
check('冲动 0.35 → 0.351 → 没变', !changed((s) => { s.loop.urge = 0.351 }))

// 身体时钟
check('小时 14 → 15 → 变了', changed((s) => { s.clock.hour = 15 }))
check('困意 0.20 → 0.25 → 变了', changed((s) => { s.clock.tired = 0.25 }))
check('疲劳 0.10 → 0.15 → 变了', changed((s) => { s.clock.fatigue = 0.15 }))

// 配置：设置面板要跟着它走
check('配置 dailyLimit 30 → 50 → 变了', changed((s) => { s.config.dailyLimit = 50 }))
check('配置 museEnabled true → false → 变了', changed((s) => { s.config.museEnabled = false }))
check('配置没变 → 没变', !changed(() => {}))

// ---------- 2. StatusWatcher ----------
console.log('\n[2] StatusWatcher：变了才推')

/** 可控的状态源。 */
let current = makeStatus()
const pushed = []
const watcher = new StatusWatcher({ read: () => current, intervalMs: 100000 })

const unsubscribe = watcher.subscribe((status, reason) => {
  pushed.push({ reason, memory: status.memory })
})

// start() 记下当前指纹，第一次采样不该推「初始状态」
watcher.start()
check('start() 不推初始状态', pushed.length === 0, `推了 ${pushed.length} 帧`)

// 没变：采样不该推
watcher.sampleNow('tick')
check('没变 → 不推', pushed.length === 0, `推了 ${pushed.length} 帧`)

// 变了：推一帧
current = makeStatus({ memory: 124 })
watcher.sampleNow('tick')
check('变了 → 推一帧', pushed.length === 1, `推了 ${pushed.length} 帧`)
check('推送带原因', pushed[0]?.reason === 'tick')

// 同样的值再采一次：不推
watcher.sampleNow('tick')
check('同样的值 → 不重复推', pushed.length === 1, `推了 ${pushed.length} 帧`)

// 再变
current = makeStatus({ memory: 125 })
watcher.sampleNow('tick')
check('又变了 → 再推一帧', pushed.length === 2, `推了 ${pushed.length} 帧`)

// 退订后不再收到
unsubscribe()
current = makeStatus({ memory: 126 })
watcher.sampleNow('tick')
check('退订后不推', pushed.length === 2, `推了 ${pushed.length} 帧`)

// ---------- 3. 总线事件立刻推 ----------
console.log('\n[3] 引擎事件立刻推')
current = makeStatus()
const pushed2 = []
const bus = {
  handlers: new Map(),
  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set())
    this.handlers.get(type).add(fn)
    return () => this.handlers.get(type)?.delete(fn)
  },
  emit(type, payload) {
    for (const fn of this.handlers.get(type) ?? []) fn(payload)
  },
}
const watcher2 = new StatusWatcher({ read: () => current, intervalMs: 100000 })
watcher2.subscribe((status, reason) => pushed2.push(reason))
watcher2.start(bus)
check('接了总线但没事件 → 不推', pushed2.length === 0)

// 新感受提交：revision 变化时立即推送
current = makeStatus({ experience: { revision: 1, at: 1764892800000, source: 'human', reason: 'test reason', expression: 'test expression', processing: true } })
bus.emit('experience:committed', { revision: 1 })
check('experience:committed 立刻推', pushed2.length === 1, `推了 ${pushed2.length} 帧`)
check('推送原因标了总线事件', pushed2[0] === 'bus:experience:committed', pushed2[0])

// 有人说话：但状态没变 → 不推（变化驱动，不是事件驱动）
bus.emit('window:message', { windowId: 'qq' })
check('事件但状态没变 → 不推', pushed2.length === 1, `推了 ${pushed2.length} 帧`)

for (const processing of [false, true, false]) {
  current = { ...current, experience: { ...current.experience, processing } }
  bus.emit('experience:processing', { processing })
}
check('开始及结束倾听均同步推送，不依赖感受版本变化',
  pushed2.length === 4 && pushed2.slice(1).every((reason) => reason === 'bus:experience:processing'))
watcher2.stop()
check('状态订阅者停用后解除所有监听', [...bus.handlers.values()].every((group) => !group.size))

// ---------- 4. 真引擎 + SSE 路由 ----------
console.log('\n[4] /events 路由（真引擎）')
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-sse-'))
writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({ modelEnabled: false, embedMode: 'off', backupEnabled: false }))

const { apply } = await import(pathToFileURL(join(PANEL_ROOT, 'src/index.js')).href)
const routes = new Map()
const hooks = new Map()
const ctx = {
  logger: { warn: () => {} },
  effect: (fn) => fn(),
  on: (name, listener) => { hooks.set(name, listener); return () => hooks.delete(name) },
  webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
}
// 只记录 start 的接收者，用路由实际持有的 brain 注入合成评价。
const start = mock.method(EngineHost.prototype, 'start')
try { await apply(ctx, { engineRoot: ENGINE_ROOT, dataRoot }) }
finally { start.mock.restore() }
const host = start.mock.calls[0].this
const { brain } = host

check('注册了 /events', routes.has('/api/lianxi/events'))
const eventsRoute = routes.get('/api/lianxi/events')
check('用 handler（能持有长连接）', typeof eventsRoute.handler === 'function')
const privateText = 'SYNTHETIC_PRIVATE_BODY_3a91'
const privateWindow = 'SYNTHETIC_PRIVATE_WINDOW_8b27'
const beforeStep = hooks.get('agent/pre-step')
await beforeStep({ agent: { session: { id: privateWindow } } }, async () => ({
  kind: 'enter',
  messages: [{ id: 'synthetic-message-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: privateText }] }],
}))
// 没给 about 时，习惯化和愿望可能用原话作索引。短哨兵也能发现被截断的原话。
const canary = 'LXQ7B'
const feel = (id) => brain.receive({
  windowId: privateWindow, eventId: id, payload: canary + id,
  judged: { feelings: { 喜: 0.9, 感激: 0.9, 悲: 0.45 } },
})
await feel('initial')
brain.recall(canary + 'query')
const internal = brain.view()
check('真实评价触发习惯化、愿望和知晓记录', internal.psyche.habituated.length > 0 &&
  internal.loop.desires.length > 0 && internal.self.know.n > 0)
const legacy = new EngineHost({ engineRoot: ENGINE_ROOT })
legacy.brain = { status: () => brain.status() }
check('完整状态回退也只输出节点数', typeof legacy.status().tunnel.nodes === 'number' && !JSON.stringify(legacy.status()).includes(canary))
const statusRoute = routes.get('/api/lianxi/status')
const statusResponse = await statusRoute.resource(new Request('http://x/api/lianxi/status'))
const statusBody = await statusResponse.json()
check('/status 保留指标但不含合成私聊正文或窗口 ID', statusBody.status?.experience?.revision > 0 && !JSON.stringify(statusBody).includes(privateText) && !JSON.stringify(statusBody).includes(privateWindow))
check('/status 与宿主快照不输出感受原话或索引', !JSON.stringify([host.status(), statusBody]).includes(canary))
check('保留混合感受、核心感受和知晓计数', statusBody.status.emotion.blends.length > 0 &&
  statusBody.status.psyche.coreAffect.text === internal.psyche.coreAffect.text && statusBody.status.self.know.n === internal.self.know.n)

/** 假的 res：收集写出来的数据。 */
function fakeResponse() {
  const chunks = []
  const emitters = new EventEmitter()
  return {
    chunks,
    headers: null,
    status: null,
    ended: false,
    writeHead(status, headers) { this.status = status; this.headers = headers },
    write(text) { chunks.push(text); return true },
    end(text) { if (text !== undefined) chunks.push(text); this.ended = true; emitters.emit('end') },
    on(event, fn) { emitters.on(event, fn); return this },
    text() { return chunks.join('') },
  }
}

/** 假的 req。 */
function fakeRequest(method = 'GET') {
  const emitters = new EventEmitter()
  return {
    method,
    on(event, fn) { emitters.on(event, fn); return this },
    emit(event) { emitters.emit(event) },
  }
}

// 非 GET 被拒
const badRes = fakeResponse()
eventsRoute.handler(fakeRequest('POST'), badRes)
check('POST /events 被拒（405）', badRes.status === 405, `实际 ${badRes.status}`)
check('405 带 Allow 头', badRes.headers?.allow === 'GET')

// GET：开出流
const req = fakeRequest('GET')
const res = fakeResponse()
eventsRoute.handler(req, res)
check('SSE 返回 200', res.status === 200, `实际 ${res.status}`)
check('content-type 是 text/event-stream',
  res.headers?.['content-type'] === 'text/event-stream', res.headers?.['content-type'])
check('no-cache', res.headers?.['cache-control'] === 'no-cache')
check('keep-alive', res.headers?.connection === 'keep-alive')

const initial = res.text()
check('先写一行连接注释', initial.startsWith(': connected\n\n'), JSON.stringify(initial.slice(0, 40)))
check('连上立刻给一帧完整状态', initial.includes('data: {'), JSON.stringify(initial.slice(0, 120)))

const firstData = initial.split('\n').find((line) => line.startsWith('data: '))
const firstFrame = firstData === undefined ? null : JSON.parse(firstData.slice(6))
check('首帧 type 是 status', firstFrame?.type === 'status')
check('首帧带完整状态', firstFrame?.status?.emotion?.dims !== undefined)
check('首帧带 13 维情绪', Object.keys(firstFrame?.status?.emotion?.dims ?? {}).length === 13)
check('首帧带配置', firstFrame?.status?.config !== undefined)
check('SSE 初始帧不含合成私聊正文或窗口 ID', !JSON.stringify(firstFrame).includes(privateText) && !JSON.stringify(firstFrame).includes(privateWindow))
check('SSE 首帧不含感受原话', !initial.includes(canary))
await feel('update')
await brain.receive({ source: 'automation', payload: canary + 'auto' })
brain.config.workModeEnabled = true
brain.noteWork(canary + 'work', { windowId: privateWindow, eventId: 'work-1' })
brain.config.workModeEnabled = false

// 路由返回时就应有新帧，不能等下一秒心跳。
for (const asleep of [true, false]) {
  const before = res.chunks.length
  const { body } = await invokeJson(routes.get('/api/lianxi/sleep'), new Request('http://x/api/lianxi/sleep', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ asleep }),
  }))
  const lines = res.chunks.slice(before).join('').split('\n').filter((line) => line.startsWith('data: '))
  const state = lines.length ? JSON.parse(lines.at(-1).slice(6)).status : null
  check(asleep ? '手动入睡立即可见' : '手动叫醒立即可见', body.ok && body.asleep === asleep && state?.clock?.asleep === asleep)
}

// 让插件那个 brain 的状态真的变：通过它自己的 /config 路由写配置。
// 配置在指纹里，所以这一定会触发一帧推送。
const before = res.chunks.length
const configRoute = routes.get('/api/lianxi/config')
const writeBody = (await invokeJson(configRoute, new Request('http://x/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ patch: { dailyLimit: 77 } }),
}), TEST_OWNER)).body
check('配置写进去了', writeBody.config?.dailyLimit === 77, JSON.stringify(writeBody).slice(0, 120))
check('写入配置不必等待心跳', res.chunks.length > before)
const privateTextUpdate = 'SYNTHETIC_PRIVATE_BODY_UPDATE_4c02'
await beforeStep({ agent: { session: { id: privateWindow } } }, async () => ({
  kind: 'enter',
  messages: [{ id: 'synthetic-message-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: privateTextUpdate }] }],
}))

// 采样是 1 秒一次，等一拍。
await new Promise((resolve) => setTimeout(resolve, 1400))
const after = res.chunks.length
check('配置变了 → 推了新帧', after > before, `之前 ${before} 块，之后 ${after} 块`)

const all = res.text()
const frames = all.split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
const lastFrame = frames[frames.length - 1]
check('新帧带上了新配置', lastFrame?.status?.config?.dailyLimit === 77,
  `dailyLimit = ${lastFrame?.status?.config?.dailyLimit}`)
check('新帧标了推送原因', typeof lastFrame?.reason === 'string', lastFrame?.reason)
check('SSE 更新帧不含合成私聊原文或窗口 ID', !all.includes(privateTextUpdate) && !JSON.stringify(lastFrame).includes(privateWindow))
check('SSE 全部帧不含感受和工作原话', !all.includes(canary))
check('SSE 保留自动化计数和工作感受模板', frames.some(({ status }) =>
  status.experience.source === 'work' && status.experience.automation === 1 && status.experience.reason && status.experience.expression))

// 关掉连接 → 退订
req.emit('close')
const countAtClose = res.chunks.length
const configRoute2 = routes.get('/api/lianxi/config')
await invokeJson(configRoute2, new Request('http://x/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ patch: { dailyLimit: 88 } }),
}), TEST_OWNER)
await new Promise((resolve) => setTimeout(resolve, 1400))
check('连接关掉后不再推', res.chunks.length === countAtClose,
  `关闭时 ${countAtClose} 块，现在 ${res.chunks.length} 块`)

// ---------- 5. SSE 帧格式 ----------
console.log('\n[5] SSE 帧格式')
const line = sseFrame({ type: 'status', status: { memory: 1 } })
check('data: 开头', line.startsWith('data: '))
check('以两个换行结尾', line.endsWith('\n\n'))
check('能解析回来', JSON.parse(line.slice(6)).status.memory === 1)

// ---------- 收尾 ----------
host.stop()
rmSync(dataRoot, { recursive: true, force: true })
console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
