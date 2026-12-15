// test/verify.mjs
// 验证脚本（不进 bundle，只用来证明代码是对的）。
//
// 做三件事：
//   1. 用真的引擎（lianxi-engine-src）起一个 brain，拿到真的 brain.status()
//   2. 用假的 webServer/ctx 跑一遍 Host 插件的 apply()，拿到真的三条路由
//   3. 逐个调这些路由，核对返回结构和安全规则
//
// 跑法：node test/verify.mjs <引擎目录>

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { invokeJson } from './mock-http.mjs'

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

// ---------- 1. 真引擎 ----------
console.log('\n[1] 引擎')
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-verify-'))
const engineUrl = pathToFileURL(join(ENGINE_ROOT, 'src/index.js')).href
const engine = await import(engineUrl)
check('引擎导出 boot()', typeof engine.boot === 'function')
const instance = engine.boot({ dataRoot })
const brain = instance.brain
check('boot() 返回 brain', brain !== undefined && brain !== null)

const status = brain.status()
console.log('      status() 顶层键:', Object.keys(status).join(', '))

// ---------- 2. 真插件 + 假宿主 ----------
console.log('\n[2] Host 插件')
const { apply } = await import(pathToFileURL(join(PANEL_ROOT, 'src/index.js')).href)

/** 假的 webServer：收下路由，能按 path 调。 */
const routes = new Map()
const effects = []
const ctx = {
  logger: { warn: (message) => console.log('      warn:', message) },
  effect: (fn, label) => {
    effects.push({ fn, label })
    return fn()
  },
  on: (evt, fn) => () => {},     // 神经接线：注册 session/event 监听，返回注销函数
  agents: { list: () => [] },    // 传出路由：没有 agent（本测试只验面板路由注册）
  webServer: {
    register: (route) => {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
}

await apply(ctx, { engineRoot: ENGINE_ROOT, dataRoot })
check('注册了 9 条路由（状态 / 推送 / 配置 / 模型四条 / 密钥 / 入睡）', routes.size === 9, `实际 ${routes.size}：${[...routes.keys()].join(', ')}`)
check('注册了 /events', routes.has('/api/lianxi/events'))
check('注册了 /status', routes.has('/api/lianxi/status'))
check('注册了 /config', routes.has('/api/lianxi/config'))
check('注册了 /secret', routes.has('/api/lianxi/secret'))

/**
 * 调一条路由。
 * @param {string} path - 路由路径。
 * @param {RequestInit} [init] - fetch 选项。
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(path, init) {
  const route = routes.get(path)
  if (route === undefined) throw new Error(`没有这条路由：${path}`)
  return invokeJson(route, new Request(`http://127.0.0.1${path}`, init))
}

/**
 * 面板看到的状态：走 /status 路由再读一遍。
 * 面板读的就是这条路由，所以「面板看到的值」= 这个函数的返回值。
 * @returns {Promise<any>}
 */
async function panelStatus() {
  const reply = await call('/api/lianxi/status')
  return reply.body.status
}

// ---------- 3. 状态路由 ----------
console.log('\n[3] GET /status')
const statusReply = await call('/api/lianxi/status')
check('返回 200', statusReply.status === 200)
check('ok 为 true', statusReply.body.ok === true)
const s = statusReply.body.status
check('有 emotion.dims', s?.emotion?.dims !== undefined)
check('13 维情绪键齐全', (() => {
  const dims = s?.emotion?.dims ?? {}
  const expected = ['喜', '怒', '忧', '思', '悲', '恐', '惊', '羞愧', '内疚', '自豪', '感激', '孤单', '无聊']
  return expected.every((key) => key in dims)
})(), JSON.stringify(Object.keys(s?.emotion?.dims ?? {})))
check('有 clock', s?.clock?.hour !== undefined)
check('有 loop', s?.loop?.urge !== undefined)
check('有 stage', s?.stage?.pending !== undefined)
check('memory 是数字', typeof s?.memory === 'number')
check('reviewPending 是数字', typeof s?.reviewPending === 'number')
check('auditCount 是数字', typeof s?.auditCount === 'number')
check('config 也在里面', s?.config?.engineEnabled !== undefined)

// ---------- 4. 配置路由：读 ----------
console.log('\n[4] GET /config')
const configReply = await call('/api/lianxi/config')
check('返回 200', configReply.status === 200)
check('带 config', configReply.body.config?.engineEnabled !== undefined)
check('带 secret 状态', configReply.body.secret !== undefined)
check('密钥默认未配置', configReply.body.secret?.configured === false)
check('密钥没有明文字段', !('value' in (configReply.body.secret ?? {})))

// ---------- 5. 配置路由：写 ----------
console.log('\n[5] POST /config')
const writeReply = await call('/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ patch: { dailyLimit: 42, selfEvolutionEnabled: false } }),
})
check('返回 200', writeReply.status === 200)
check('写进去了', writeReply.body.config?.dailyLimit === 42, `实际 ${writeReply.body.config?.dailyLimit}`)
// 面板读的是 /status 路由，所以核对「面板看到的值」，以及磁盘上确实落盘了
// （不是只改了内存）。
const afterWrite = await panelStatus()
check('面板立刻看到新值', afterWrite.config.dailyLimit === 42, `实际 ${afterWrite.config.dailyLimit}`)
check('落盘了', JSON.parse(readFileSync(join(dataRoot, 'config.json'), 'utf8')).dailyLimit === 42)

// 白名单：未知字段必须被拒
const badReply = await call('/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ patch: { totallyBogusField: 1 } }),
})
check('未知字段被拒（400）', badReply.status === 400, `实际 ${badReply.status}`)
check('拒绝原因标了字段名', Array.isArray(badReply.body.fields) && badReply.body.fields.includes('totallyBogusField'))

// 坏 JSON
const brokenReply = await call('/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{not json',
})
check('坏 JSON 被拒（400）', brokenReply.status === 400, `实际 ${brokenReply.status}`)

// 精确合并：没写的字段不能丢
const mergeReply = await call('/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ patch: { museEnabled: false } }),
})
check('精确合并：dailyLimit 还在', mergeReply.body.config?.dailyLimit === 42)
check('精确合并：新值生效', mergeReply.body.config?.museEnabled === false)
check('精确合并：其它字段没丢', mergeReply.body.config?.quietStart === '22:00')

// ---------- 6. 密钥路由 ----------
console.log('\n[6] POST /secret')
const secretReply = await call('/api/lianxi/secret', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ value: 'sk-test-abcdef123456' }),
})
check('返回 200', secretReply.status === 200)
check('变成已配置', secretReply.body.secret?.configured === true)
check('只回掩码', typeof secretReply.body.secret?.masked === 'string')
check('掩码不是明文', secretReply.body.secret?.masked !== 'sk-test-abcdef123456')
check('掩码不含原文', !secretReply.body.secret?.masked?.includes('abcdef123456'))

// 再读一次配置，密钥状态应该是已配置，掩码一致
const configAgain = await call('/api/lianxi/config')
check('再读：已配置', configAgain.body.secret?.configured === true)
check('再读：掩码稳定', configAgain.body.secret?.masked === secretReply.body.secret?.masked)

// 空值被拒
const emptySecret = await call('/api/lianxi/secret', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ value: '   ' }),
})
check('空密钥被拒（400）', emptySecret.status === 400, `实际 ${emptySecret.status}`)

// GET 不该被 secret 路由接受
const secretGet = await call('/api/lianxi/secret')
check('GET /secret 被拒（405）', secretGet.status === 405, `实际 ${secretGet.status}`)

// ---------- 7. 引擎没加载时的行为 ----------
console.log('\n[7] 引擎不可用')
const routes2 = new Map()
const ctx2 = {
  logger: { warn: (message) => console.log('      warn:', message) },
  effect: (fn) => fn(),
  webServer: { register: (route) => { routes2.set(route.path, route); return () => {} } },
}
await apply(ctx2, { engineRoot: '/definitely/not/here', dataRoot })
const missing = await routes2.get('/api/lianxi/status').resource(new Request('http://x/api/lianxi/status'))
const missingBody = await missing.json()
check('引擎缺失返回 503', missing.status === 503, `实际 ${missing.status}`)
check('给出原因', missingBody.reason === 'engine-unavailable')

// ---------- 收尾 ----------
instance.stop()
rmSync(dataRoot, { recursive: true, force: true })

console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
