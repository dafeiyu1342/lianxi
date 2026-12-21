// test/verify.mjs
// 验证脚本（不进 bundle，只用来证明代码是对的）。
//
// 做三件事：
//   1. 用真的引擎（lianxi-engine-src）起一个 brain，拿到真的 brain.status()
//   2. 用假的 webServer/ctx 跑一遍 Host 插件的 apply()，拿到插件提供的路由
//   3. 逐个调这些路由，核对返回结构和安全规则
//
// 跑法：node test/verify.mjs <引擎目录>

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { invokeJson, invokeRoute } from './mock-http.mjs'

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
    const dispose = fn()
    if (typeof dispose === 'function') effects.push({ dispose, label })
    return dispose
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

// 单独引擎释放独占锁后，面板插件才能接管同一数据目录。
instance.stop()
await apply(ctx, { engineRoot: ENGINE_ROOT, dataRoot })
const animationFiles = ['actor.js', 'rig.js', 'paint.js', 'scenery.js', 'raster.js']
check('注册了 12 条状态与操作路由以及 5 个动画模块', routes.size === 12 + animationFiles.length, `实际 ${routes.size}：${[...routes.keys()].join(', ')}`)
check('注册了 /events', routes.has('/api/lianxi/events'))
check('注册了 /status', routes.has('/api/lianxi/status'))
check('注册了 /config', routes.has('/api/lianxi/config'))
check('注册了 /secret', routes.has('/api/lianxi/secret'))
check('注册了 /portrait', routes.has('/api/lianxi/portrait'))
for (const path of ['status', 'events', 'portrait', 'interact', 'sleep', 'evolution']) {
  check(path + ' 要求宿主身份认证', routes.get('/api/lianxi/' + path)?.auth === 'required')
}
check('portrait 使用 resource 路由', typeof routes.get('/api/lianxi/portrait')?.resource === 'function')

/**
 * 调一条路由。
 * @param {string} path - 路由路径。
 * @param {RequestInit} [init] - fetch 选项。
 * @returns {Promise<{ status: number, body: any }>}
 */
const ownerPeer = { principal: { kind:'owner' } }
async function call(path, init, peer = ownerPeer) {
  const route = routes.get(path)
  if (route === undefined) throw new Error(`没有这条路由：${path}`)
  return invokeJson(route, new Request(`http://127.0.0.1${path}`, init), peer)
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
check('有 experience revision', Number.isInteger(s?.experience?.revision) && s.experience.revision >= 0)
check('experience 结构完整', s?.experience?.at === null || typeof s?.experience?.at === 'number')
check('memory 是数字', typeof s?.memory === 'number')
check('reviewPending 是数字', typeof s?.reviewPending === 'number')
check('auditCount 是数字', typeof s?.auditCount === 'number')
check('config 也在里面', s?.config?.engineEnabled !== undefined)

// 只使用认证的固定动作，不能伪造对话或任意写情绪。
const gesture = { kind: 'pat', eventId: 'pat-1' }
const post = (name, body) => call('/api/lianxi/' + name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
check('互动拒绝 GET', (await call('/api/lianxi/interact')).status === 405)
check('互动拒绝纯文本', (await call('/api/lianxi/interact', { method: 'POST', body: JSON.stringify(gesture) })).status === 415)
for (const body of [null, { kind: 'pat' }, { ...gesture, windowId: 'other' }, { ...gesture, kind: 'say' }, { ...gesture, eventId: ' ' }]) {
  check('互动严格校验可写字段 ' + JSON.stringify(body), (await post('interact', body)).status === 400)
}
check('互动拒绝大请求', (await post('interact', { ...gesture, data: 'a'.repeat(1024) })).status === 413)
const touched = await post('interact', gesture)
const afterTouch = await panelStatus()
check('动作进入真实状态，感受和表达可见', touched.status === 200 && touched.body.revision === s.experience.revision + 1
  && afterTouch.experience.source === 'interaction' && afterTouch.experience.reason && afterTouch.experience.expression)
check('动作不产生新对话记忆', afterTouch.memory === s.memory)
check('重投不重复记账', (await post('interact', gesture)).body.duplicate === true)
check('连续点击限频', (await post('interact', { kind: 'feed', eventId: 'feed-2' })).status === 429)
check('拒绝缺少睡眠状态的请求', (await post('sleep', {})).status === 400)
const asleepReply = await post('sleep', { asleep: true })
check('入睡状态如实回传', asleepReply.body.asleep === true)
check('互动不能把鲢汐叫醒', (await post('interact', { kind: 'poke', eventId: 'poke-3' })).body.reason === 'asleep')
check('醒来仍是同一个实例', (await post('sleep', { asleep: false })).body.asleep === false)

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

// 时段支持分钟、午夜和空时段，非法中间值须整单拒绝，不能吞掉邻近设置。
const configPath = join(dataRoot,'config.json')
const oldConfig = JSON.parse(readFileSync(configPath,'utf8'))
const hours = { quietStart:'23:45', quietEnd:'06:10', speakStart:'19:35', speakEnd:'01:05' }
const savedHours = await post('config', { patch:hours })
const liveHours = await panelStatus()
const diskHours = JSON.parse(readFileSync(configPath,'utf8'))
check('四个跨午夜时间经认证路由写盘并立刻生效', savedHours.status === 200 &&
  Object.entries(hours).every(([k,v])=>savedHours.body.config[k]===v && liveHours.config[k]===v && diskHours[k]===v))
check('时段修改保留其它所有配置', Object.keys(oldConfig).every(k=>k in hours || JSON.stringify(oldConfig[k])===JSON.stringify(diskHours[k])))
const beforeInvalid = readFileSync(configPath,'utf8')
for (const [i, value] of ['',null,42,{},'7:05','24:00','11:60','-1:20','08:00:00',' 09:00','10:00\n'].entries()) {
  const key = Object.keys(hours)[i % 4]
  const r = await post('config', {patch:{dailyLimit:99, [key]:value}})
  check('拒绝非法时间 '+key+' '+JSON.stringify(value), r.status===400 && r.body.reason==='invalid-values'
    && r.body.fields.some(field=>field.field===key) && readFileSync(configPath,'utf8')===beforeInvalid)
}
const sameHours = await post('config', {patch:{quietStart:'00:00',quietEnd:'00:00',speakStart:'23:59',speakEnd:'23:59'}})
check('午夜、23:59 与相等边界可保存', sameHours.status===200 && sameHours.body.config.quietEnd==='00:00'
  && sameHours.body.config.speakEnd==='23:59' && sameHours.body.config.dailyLimit===42)
check('参数建议开关只收布尔值', (await post('config',{patch:{selfEvolutionEnabled:'true'}})).status===400)

// 参数治理。身份只来自宿主的第三个参数，不从请求体或请求头取。
const route = '/api/lianxi/evolution'
const ownerWrite = body => ({ method:'POST', headers:{'content-type':'application/json','x-role':'owner'}, body:JSON.stringify(body) })
for (const peer of [null, {principal:{kind:'user'}}, {...ownerPeer,signal:{aborted:true}}]) {
  check('非所有者看不到参数', (await call(route, {}, peer)).status === 403)
  check('非所有者不能写参数', (await call(route, ownerWrite({action:'approve', actor:'owner'}), peer)).status === 403)
  check('非所有者不能开启进化', (await call('/api/lianxi/config',ownerWrite({patch:{selfEvolutionEnabled:true}}),peer)).status===403)
}
for (const key of ['reviewEnabled','auditEnabled']) {
  check('治理开关拒绝字符串 '+key, (await post('config',{patch:{[key]:'off'}})).status===400)
}
check('不能用跨域表单提交审批', (await call(route,{method:'POST',body:'{}'})).status===403)
const cross = ownerWrite({})
cross.headers['sec-fetch-site'] = 'cross-site'
check('拒绝跨站请求', (await call(route,cross)).status===403)
check('限制审批报文长度', (await call(route,ownerWrite({x:'字'.repeat(900)}))).status===413)
check('默认关闭', (await call(route)).body.state?.enabled===false)
await post('config',{patch:{selfEvolutionEnabled:true}})
const initial = (await call(route)).body.state
const draft = {action:'propose',key:'memoryLimit',value:3,revision:initial.revision}
const proposed = (await post('evolution',draft)).body.state
check('建议已进入队列，参数未变',proposed?.pending.length===1 && proposed.settings.memoryLimit===5)
check('重复提交旧版本被拒绝',(await post('evolution',draft)).status===409)
const pid = proposed.pending[0].pid
const applied = (await post('evolution',{action:'approve',pid,revision:proposed.revision})).body.state
check('批准后立即应用',applied?.settings.memoryLimit===3 && applied?.active[0].pid===pid)
check('状态订阅不含审批单',!JSON.stringify(await panelStatus()).includes(pid))
await post('config',{patch:{selfEvolutionEnabled:false}})
const disabled = (await call(route)).body.state
const rolled = (await post('evolution',{action:'rollback',pid,revision:disabled.revision})).body.state
check('关闭后可回退，参数恢复',disabled.settings.memoryLimit===5 && rolled?.active.length===0)
check('审批未改时段参数', (await panelStatus()).config.speakEnd==='23:59')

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

// ---------- 7. 立绘图片路由 ----------
console.log('\n[7] GET /portrait')
const portraitRoute = routes.get('/api/lianxi/portrait')
for (const file of animationFiles) {
  const path = '/api/lianxi/portrait/' + file
  const route = routes.get(path)
  check('动画模块仅在固定路径向登录者开放 ' + file, route?.kind === 'exact' && route?.auth === 'required')
  const res = await invokeRoute(route, new Request('http://127.0.0.1' + path + '?id=unknown'))
  check('同源 JS 模块与源文件一致 ' + file, res.status === 200 &&
    res.headers.get('content-type')?.startsWith('text/javascript') &&
    res.headers.get('cross-origin-resource-policy') === 'same-origin' &&
    res.headers.get('cache-control')?.includes('private') &&
    (await res.text()) === readFileSync(join(PANEL_ROOT, 'src', 'portrait', file), 'utf8'))
  check('只允许 GET ' + file, (await invokeRoute(route, new Request('http://127.0.0.1'+path, {method:'POST'}))).status === 405)
}
const portraitIds = ['01', '02', '03', '04', '05', '06', '07', '08', '09']
let allPortraitsMatch = true
let portraitMismatchDetail = ''
for (const id of portraitIds) {
  const res = await invokeRoute(portraitRoute, new Request(`http://127.0.0.1/api/lianxi/portrait?id=${id}`))
  const buf = Buffer.from(await res.arrayBuffer())
  const expected = readFileSync(join(PANEL_ROOT, 'art', `${id}.jpg`))
  const ct = res.headers.get('content-type') || ''
  const cc = res.headers.get('cache-control') || ''
  if (res.status !== 200 || ct !== 'image/jpeg' || !cc.includes('private') || !buf.equals(expected)) {
    allPortraitsMatch = false
    portraitMismatchDetail = `id=${id} status=${res.status} ct=${ct} cc=${cc} eq=${buf.equals(expected)}`
    break
  }
}
check('9 张立绘（01..09）均可访问，mime=image/jpeg，private 缓存，二进制与原图完全一致', allPortraitsMatch, portraitMismatchDetail)

// 非法参数与重复参数
const badPortraitQueries = [
  '',
  '?id=',
  '?id=00',
  '?id=10',
  '?id=1',
  '?id=01.jpg',
  '?id=../package.json',
  '?id=..%2fpackage.json',
  '?id=%2e%2e%2fpackage.json',
  '?id=01%2f..%2f..%2fpackage.json',
  '?id=01%00',
  '?id=01%2e%2ejpg',
  '?id=01&id=02',
  '?id=01&id=01',
]
let badParamsOk = true
let badParamsDetail = ''
for (const q of badPortraitQueries) {
  const res = await invokeRoute(portraitRoute, new Request(`http://127.0.0.1/api/lianxi/portrait${q}`))
  const text = await res.text()
  if (res.status !== 400 || text.includes(PANEL_ROOT) || text.includes('/art/') || text.includes('.jpg')) {
    badParamsOk = false
    badParamsDetail = `query=${q} status=${res.status} body=${text}`
    break
  }
}
check('缺失/无效/越权/重复参数均返回 400 且不暴露路径', badParamsOk, badParamsDetail)

// 非 GET 方法
for (const method of ['POST', 'HEAD', 'PUT']) {
  const res = await invokeRoute(portraitRoute, new Request('http://127.0.0.1/api/lianxi/portrait?id=01', { method }))
  const text = await res.text()
  check(`${method} /portrait 被拒（405）且不暴露路径`,
    res.status === 405 && !text.includes(PANEL_ROOT) && !text.includes('/art/') && !text.includes('.jpg'),
    `实际 status=${res.status} body=${text}`)
}

// package.json files 包含 art/*.jpg
const pkgJson = JSON.parse(readFileSync(join(PANEL_ROOT, 'package.json'), 'utf8'))
check('package.json files 包含 art/*.jpg', Array.isArray(pkgJson.files) && pkgJson.files.includes('art/*.jpg'))

// ---------- 8. 引擎没加载时的行为 ----------
console.log('\n[8] 引擎不可用')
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
for (const { dispose } of effects.reverse()) await dispose()
check('卸载后 /portrait 路由已注销', !routes.has('/api/lianxi/portrait') && routes.size === 0, `剩余 ${routes.size}`)
rmSync(dataRoot, { recursive: true, force: true })

console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
