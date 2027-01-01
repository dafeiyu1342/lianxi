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
import { invokeJson, invokeRoute, TEST_OWNER as ownerPeer } from './mock-http.mjs'
import { EngineHost } from '../src/engine.js'
import { CLIPS, clipName } from '../src/portrait/clips.js'
import { EventEmitter } from 'node:events'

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

// 旧素材用随包立绘，模拟服务另返回绘图存储测试的 1×1 PNG，避免串图而不自知。
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const oldBytes = readFileSync(join(PANEL_ROOT,'art','03.jpg'))
const material = brain.paintings.add({prompt:'旧素材 PRIVATE_MATERIAL',b64:oldBytes.toString('base64'),ext:'jpg',imported:true})
check('旧素材已经写入隔离数据目录',material.persisted && material.imported)

// ---------- 2. 真插件 + 假宿主 ----------
console.log('\n[2] Host 插件')
const { apply } = await import(pathToFileURL(join(PANEL_ROOT, 'src/index.js')).href)

/** 假的 webServer：收下路由，能按 path 调。 */
const routes = new Map()
const effects = []
const exposed = new Map()
let duplicateTool = false
const ctx = {
  tools: {register(tool) {
    if (exposed.has(tool.name)) {
      duplicateTool = true
      throw Error('duplicate tool')
    }
    exposed.set(tool.name,tool)
    return ()=>exposed.delete(tool.name)
  }},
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
const animationFiles = ['actor.js', 'rig.js', 'paint.js', 'scenery.js', 'raster.js', 'clips.js']
const endpoints = ['status','events','portrait','custom-portraits','custom-portraits/upload','custom-portraits/media','interact','sleep','evolution','skill-evolution','profiles','memory-vault','config','model-connect',
  'models','model-models','image-models','model-test','embed-test','secret','studio','painting','portable','ops','ops/diagnostics']
check('只注册固定操作路由、动画模块和已审核短片', routes.size === endpoints.length + animationFiles.length + Object.keys(CLIPS).length)
check('不注册旧图片上传入口',!routes.has('/api/lianxi/painting-import'))
check('注册了 /events', routes.has('/api/lianxi/events'))
check('注册了 /status', routes.has('/api/lianxi/status'))
check('注册了 /config', routes.has('/api/lianxi/config'))
check('注册了 /secret', routes.has('/api/lianxi/secret'))
check('注册了 /portrait', routes.has('/api/lianxi/portrait'))
for (const path of endpoints) {
  check(path + ' 要求宿主身份认证', routes.get('/api/lianxi/' + path)?.auth === 'required')
}
check('portrait 使用 resource 路由', typeof routes.get('/api/lianxi/portrait')?.resource === 'function')

/**
 * 调一条路由。
 * @param {string} path - 路由路径。
 * @param {RequestInit} [init] - fetch 选项。
 * @returns {Promise<{ status: number, body: any }>}
 */
async function call(path, init, peer) {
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
const post = (name, body) => call('/api/lianxi/' + name, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, ownerPeer)
check('模型能按需查询自身感受',exposed.has('lianxi_state'))
check('模型能按需调用联网搜索',exposed.has('lianxi_search'))
const searchTool = exposed.get('lianxi_search')
check('关闭感受工具保留原搜索工具与两项创作能力',
  (await post('config',{patch:{selfSenseEnabled:false}})).status===200 && !exposed.has('lianxi_state') &&
  exposed.get('lianxi_search')===searchTool && exposed.has('lianxi_jot') && exposed.has('lianxi_draw'))
check('重新开启会恢复感受工具',
  (await post('config',{patch:{selfSenseEnabled:true}})).status===200 && exposed.has('lianxi_state'))
const toolNames = ['lianxi_state','lianxi_search','lianxi_jot','lianxi_draw']
check('只注册感受、搜索、手记和本地画笔四个工具',exposed.size===4 && toolNames.every(name=>exposed.has(name)))
check('关闭引擎总开关会注销全部工具',
  (await post('config',{patch:{engineEnabled:false}})).status===200 && exposed.size===0)
check('重新开启引擎总开关会恢复全部工具',
  (await post('config',{patch:{engineEnabled:true}})).status===200 && exposed.size===4 && toolNames.every(name=>exposed.has(name)))
check('停用手记仍可感受、搜索和本地绘画',
  (await post('config',{patch:{creativeNotesEnabled:false}})).status===200 &&
  !exposed.has('lianxi_jot') && exposed.has('lianxi_state') && exposed.has('lianxi_search') && exposed.has('lianxi_draw'))
check('停用画笔和外部图片服务仍可记下画稿',
  (await post('config',{patch:{creativeNotesEnabled:true,localDrawingEnabled:false,imageEnabled:false}})).status===200 &&
  exposed.has('lianxi_jot') && !exposed.has('lianxi_draw'))
check('本地绘画无需打开外部图片服务',
  (await post('config',{patch:{localDrawingEnabled:true}})).status===200 &&
  exposed.has('lianxi_draw') && !(await panelStatus()).config.imageEnabled)
await post('config',{patch:{imageEnabled:true}})
check('互动拒绝 GET', (await call('/api/lianxi/interact')).status === 405)
check('互动拒绝纯文本', (await call('/api/lianxi/interact', { method: 'POST', body: JSON.stringify(gesture) })).status === 415)
for (const body of [null, { kind: 'pat' }, { ...gesture, windowId: 'other' }, { ...gesture, kind: 'say' }, { ...gesture, eventId: ' ' }]) {
  check('互动严格校验可写字段 ' + JSON.stringify(body), (await post('interact', body)).status === 400)
}
check('互动拒绝大请求', (await post('interact', { ...gesture, data: 'a'.repeat(1024) })).status === 413)
for (const [path, body] of [['interact', gesture], ['sleep', { asleep: true }]]) {
  const simulate = (extra, signal) => call('/api/lianxi/' + path, {
    method: 'POST', headers: { 'content-type':'application/json', ...extra }, body: JSON.stringify(body),
  }, { ...ownerPeer, signal })
  check(path + ' 拒绝跨站动作', (await simulate({origin:'https://example.invalid'})).status === 403)
  check(path + ' 不接受已经取消的动作', (await simulate({}, AbortSignal.abort())).status === 403)
  check(path + ' 只接收 JSON', (await simulate({'content-type':'text/plain'})).status === 415)
}
check('睡眠只接收一个布尔字段', (await post('sleep', { asleep:true, extra:'ignored' })).status === 400)
check('睡眠拒绝超长请求', (await post('sleep', { asleep:true, extra:'a'.repeat(1024) })).status === 413)
const rejected = await panelStatus()
check('拒绝的动作没有写入感受或改变睡眠', rejected.experience.revision === s.experience.revision &&
  rejected.clock.asleep === s.clock.asleep)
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
const configReply = await call('/api/lianxi/config', {}, ownerPeer)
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
}, ownerPeer)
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
}, ownerPeer)
check('未知字段被拒（400）', badReply.status === 400, `实际 ${badReply.status}`)
check('拒绝原因标了字段名', Array.isArray(badReply.body.fields) && badReply.body.fields.includes('totallyBogusField'))

// 坏 JSON
const brokenReply = await call('/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{not json',
}, ownerPeer)
check('坏 JSON 被拒（400）', brokenReply.status === 400, `实际 ${brokenReply.status}`)

// 精确合并：没写的字段不能丢
const mergeReply = await call('/api/lianxi/config', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ patch: { museEnabled: false } }),
}, ownerPeer)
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

// 所有公开字段逐项检查。混合补丁中的一项不合法，整单都不能落盘。
const switches = ['perspectiveHintEnabled','engineEnabled','museEnabled','speakEnabled','sleepEnabled','feelEnabled','stateInjectEnabled',
  'selfEvolutionEnabled','reviewEnabled','auditEnabled','encryptionEnabled','retentionEnabled',
  'imageEnabled','modelEnabled','chatAutoConnect','workModeEnabled','archiveEnabled','archiveRecallEnabled','selfSenseEnabled','creativeNotesEnabled','localDrawingEnabled']
const invalidFields = {
  ...Object.fromEntries(switches.map(k => [k,'false'])),
  quietStart:'-1:30', quietEnd:'24:00', speakStart:'8:00', speakEnd:'00:60',
  deepTidyHour:24, dailyLimit:0, bucketShares:{muse:.9}, timezone:'No/Such_Zone', writeGate:'disabled',
  retentionDays:{audit:-1}, archiveAfterDays:0, embedMode:'unknown', embedFloor:1, imageProvider:'unknown', imageProtocol:'unknown', imageModel:12,
  imageApiEndpoint:'http://:', searchProvider:'unknown', searchApiEndpoint:'https://a b', chatChannel:42,
  chatChannelName:{}, chatHostProvider:'x\n', chatApiEndpoint:'not-a-url', chatModel:[], chatHeaders:{bad:null},
  chatChannels:[{ id:'a',name:'ok',extra:true }], chatDiscoveredModels:[{id:'ok',secret:'PRIVATE'}],
  modelTimeoutMs:999, modelMaxTokens:32001, modelTemperature:'1',
}
const beforeBad = readFileSync(configPath,'utf8')
for (const [key, value] of Object.entries(invalidFields)) {
  const r = await post('config', { patch: { engineEnabled:false, [key]:value } })
  check('字段校验 '+key, r.status===400 && r.body.reason==='invalid-values' && r.body.fields.some(f=>f.field===key))
}
for (const [key, values] of Object.entries({
  timezone:['',' UTC','Asia/Shanghai ','+08:00',1,[],{}],
  deepTidyHour:[-1, 1.5, '12', null], dailyLimit:[-1,1000,1.5,'30',null],
  bucketShares:[null, {}, [], {other:.1}, {muse:1.1}, {sleep:-.1}, {feel:'0.1'}, {speak:null},
    {muse:.400001}, {muse:0,speak:0,feel:1,sleep:.1}],
  writeGate:['WARN',false,null], modelTemperature:[false,[],3],
})) {
  for (const value of values) {
    const r = await post('config', {patch:{[key]:value}})
    check('拒绝越界或类型错误 '+key, r.status===400 && r.body.reason==='invalid-values')
  }
}
check('坏值不触发部分落盘', readFileSync(configPath,'utf8')===beforeBad)
for (const patch of [
  { dailyLimit:1, deepTidyHour:0, timezone:'UTC', writeGate:'enforce' },
  { dailyLimit:999, deepTidyHour:23, timezone:'America/New_York', writeGate:'off' },
  { dailyLimit:42, deepTidyHour:4, timezone:'Asia/Shanghai', writeGate:'warn' },
  { timezone:null, modelTemperature:null },
]) {
  const r = await post('config',{patch})
  check('允许合法边界、IANA 时区及系统时区', r.status===200 && Object.entries(patch).every(([k,v])=>r.body.config[k]===v))
}
const shares = { muse:.25,speak:.25,sleep:.15,feel:.20 }
check('分桶可保留未分配的额度', (await post('config',{patch:{bucketShares:shares}})).status===200)
const adjusted = (await post('config',{patch:{bucketShares:{sleep:.3000000001}}})).body.config?.bucketShares
check('部分调节保留其他桶且允许浮点误差', adjusted?.sleep===.3000000001 && adjusted?.muse===.25 && adjusted?.speak===.25 && adjusted?.feel===.20)
check('按合并后的份额拒绝超支', (await post('config',{patch:{bucketShares:{speak:.26}}})).status===400)
await post('config',{patch:{bucketShares:oldConfig.bucketShares}})

// 参数治理。身份只来自宿主的第三个参数，不从请求体或请求头取。
const route = '/api/lianxi/evolution'
const ownerWrite = body => ({ method:'POST', headers:{'content-type':'application/json','x-role':'owner'}, body:JSON.stringify(body) })
const member = { principal:{kind:'member'}, signal:new AbortController().signal }
const memberSnapshot = (await call('/api/lianxi/status',{},member)).body.status
const opsPath='/api/lianxi/ops'
check('运维状态只开放给同源所有者',!('opsHealth' in memberSnapshot) &&
  (await call(opsPath,{},member)).status===403 &&
  (await call(opsPath,{headers:{'sec-fetch-site':'cross-site'}},ownerPeer)).status===403 &&
  (await call(opsPath,{method:'POST'},ownerPeer)).status===405)
const ops=await call(opsPath,{},ownerPeer)
check('运维只读摘要不披露目录或审计明细',ops.status===200 && ops.body.audit.ok &&
  Array.isArray(ops.body.backup.slots) && !JSON.stringify(ops.body).includes(dataRoot) &&
  !/payload|record_hash|prev_hash/.test(JSON.stringify(ops.body)) &&
  (await call('/api/lianxi/status',{},ownerPeer)).body.status.opsHealth.audit.checkedAt===ops.body.audit.checkedAt)
check('普通账号不读取原窗事项和分层统计', memberSnapshot && !('affairs' in memberSnapshot) && !('memoryTiers' in memberSnapshot))
const modelPath = '/api/lianxi/model-connect'
const configRoute = '/api/lianxi/config'
const protectedFields = {
  creativeNotesEnabled:false,localDrawingEnabled:false,imageProtocol:'dashscope',
  archiveEnabled:false, archiveRecallEnabled:false, archiveAfterDays:7,selfSenseEnabled:false,
  selfEvolutionEnabled:true,reviewEnabled:false,auditEnabled:false,encryptionEnabled:false,
  writeGate:'off',retentionEnabled:false,retentionDays:{events:1},dailyLimit:555,bucketShares:{muse:.2},timezone:'UTC',
}
const snapshotBeforeDenied = readFileSync(configPath,'utf8')
for (const [key,value] of Object.entries(protectedFields)) {
  const patch = { modelEnabled:false, [key]:value }
  const r = await call(configRoute,ownerWrite({patch}),member)
  const denied = await call(modelPath,ownerWrite({patch}),member)
  const scoped = await call(modelPath,ownerWrite({patch, apiKey:'PRIVATE_SENTINEL'}),ownerPeer)
  check('普通账号不得调整 '+key, r.status===403 && denied.status===403)
  check('模型连接只接受模型字段 '+key, scoped.status===400 && scoped.body.reason==='unknown-fields')
}
for (const patch of [null,{},[],false,{engineEnabled:false},{quietStart:'00:00'},{modelEnabled:false,chatAutoConnect:1},
    {modelEnabled:false,chatHeaders:{'X-Trace':'bad\nvalue'}},{modelEnabled:false,chatChannels:[{id:'x',name:'x',apiKey:'PRIVATE'}]}]) {
  const r = await post('model-connect',{patch,apiKey:'PRIVATE_SENTINEL'})
  check('非法连接补丁无副作用且不回显', r.status===400 && !JSON.stringify(r.body).includes('PRIVATE'))
}
check('越权写不改配置及密钥', readFileSync(configPath,'utf8')===snapshotBeforeDenied && !(await call(configRoute, {}, ownerPeer)).body.secret.configured)
for (const peer of [undefined, null, {}, member, {...ownerPeer,signal:AbortSignal.abort()}]) {
  check('非所有者不能保存模型连接', (await call(modelPath,ownerWrite({patch:{modelEnabled:false}}),peer)).status===403)
  check('非所有者看不到参数', (await call(route, {}, peer)).status === 403)
  check('非所有者不能写参数', (await call(route, ownerWrite({action:'approve', actor:'owner'}), peer)).status === 403)
  check('非所有者不能开启进化', (await call('/api/lianxi/config',ownerWrite({patch:{selfEvolutionEnabled:true}}),peer)).status===403)
}
for (const key of ['reviewEnabled','auditEnabled']) {
  check('治理开关拒绝字符串 '+key, (await post('config',{patch:{[key]:'off'}})).status===400)
}
check('审批仅接收 JSON', (await call(route,{method:'POST',body:'{}'},ownerPeer)).status===415)
const cross = ownerWrite({})
cross.headers['sec-fetch-site'] = 'cross-site'
check('拒绝跨站请求', (await call(route,cross,ownerPeer)).status===403)
check('限制审批报文长度', (await call(route,ownerWrite({x:'字'.repeat(900)}),ownerPeer)).status===413)
check('同源非 JSON 415', (await call(route,{method:'POST',headers:{'content-type':'application/jsonp'},body:'{}'},ownerPeer)).status===415)
check('JSON 语法错误 400', (await call(route,{...ownerWrite({}),body:'{'},ownerPeer)).status===400)
for (const headers of [
  {'sec-fetch-site':'same-site'}, {'sec-fetch-site':'cross-site'}, {origin:'null'}, {origin:'https://other.invalid'},
  {origin:'http://127.0.0.1:3000'}, {origin:'https://other.invalid','sec-fetch-site':'same-origin'},
]) {
  const request = ownerWrite({patch:{modelEnabled:false}})
  Object.assign(request.headers,headers)
  const results = await Promise.all([route,configRoute,modelPath].map(path=>call(path,request,ownerPeer)))
  check('拒绝异源写入且不可伪造身份', results.every(r=>r.status===403 && r.body.reason==='forbidden')
    && (await call(route,{headers},ownerPeer)).status===403)
}
check('正常同源读取可用', (await call(route,{headers:{origin:'http://127.0.0.1','sec-fetch-site':'same-origin'}},ownerPeer)).status===200)

// 仅替换本测试中的内存方法，校验宿主身份传递、失败枚举和异常脱敏，无模型调用。
const originalSave = EngineHost.prototype.saveConfig
const restoreMethods = []
try {
  let host
  const actors = []
  EngineHost.prototype.saveConfig = function(patch, options) {
    actors.push(options?.actor)
    host=this
    return originalSave.call(this,patch,options)
  }
  const ordinary = ownerWrite({patch:{museEnabled:false}})
  check('普通成员可写非治理项', (await call(configRoute,ordinary,member)).status===200)
  check('所有者可配置预算', (await post('config',{patch:{dailyLimit:42}})).status===200)
  const disconnect = await post('model-connect',{patch:{modelEnabled:false,chatModel:'fixture',modelMaxTokens:16}})
  check('模型专用字段可保存并关闭连接', disconnect.status===200 && disconnect.body.config.chatAutoConnect===false)
  check('审计角色只来自第三参', actors.join(',')==='authenticated,owner,owner')
  const originalInteract = host.brain.interact
  try {
    host.brain.interact = async () => ({ok:false,reason:'tidying'})
    const r = await post('interact',{kind:'pat',eventId:'busy-tidy'})
    check('等待整理时分别报告忙碌和睡眠', r.status===409 && r.body.reason==='tidying')
  } finally { host.brain.interact = originalInteract }
  // 同一份配置经读取、普通设置回执、状态轮询、睡眠回执和实时更新返回时都不能越权。
  const privateValue = 'private-channel-sentinel'
  const details = {
    modelEnabled:false, chatChannel:privateValue, chatChannelName:privateValue, chatHostProvider:privateValue,
    chatApiEndpoint:'https://'+privateValue+'.invalid', chatModel:privateValue, chatHeaders:{'X-Test':privateValue},
    chatChannels:[{id:privateValue,name:privateValue,headers:{'X-Test':privateValue}}],
    chatDiscoveredModels:[{id:privateValue}], chatAutoConnect:false,
    modelTimeoutMs:60000, modelMaxTokens:900, modelTemperature:.5,
    imageEnabled:false, imageProvider:'custom', imageApiEndpoint:'https://'+privateValue+'.invalid', imageModel:privateValue,
    searchProvider:'free', searchApiEndpoint:'https://'+privateValue+'.invalid', embedMode:'off', embedFloor:.6,
  }
  check('所有者可保存模型与网络字段',(await post('config',{patch:details})).status===200)
  const beforeNetwork = readFileSync(configPath,'utf8')
  const noDetails = body => !JSON.stringify(body).includes(privateValue)
  for (const key of Object.keys(details)) {
    const r = await call(configRoute, ownerWrite({patch:{ engineEnabled:false, [key]:details[key] }}), member)
    check('非所有者不可写入 '+key,r.status===403 && r.body.reason==='forbidden' && noDetails(r.body))
  }
  check('夹带网络项的普通更新整单不写',readFileSync(configPath,'utf8')===beforeNetwork)
  for (const peer of [undefined,member]) {
    for (const method of ['GET','HEAD']) {
      const response = await call(configRoute,{method,headers:{'x-role':'owner'}},peer)
      check(method+' 成员只读公开配置', response.status===200 && noDetails(response.body)
        && !('secret' in response.body) && !('secrets' in response.body)
        && JSON.stringify(response.body.config)===JSON.stringify((await panelStatus()).config))
    }
    const frame = (await call('/api/lianxi/status',{},peer)).body.status
    check('成员状态只保留运行标志和计数',noDetails(frame) && 'connected' in frame.model &&
      'configured' in frame.tools.image && !('provider' in frame.tools.image))
  }
  const ownerState=(await call('/api/lianxi/status',{},ownerPeer)).body.status
  check('所有者保留原有模型和画图状态',ownerState.model.model===privateValue && ownerState.tools.image.provider==='custom')
  const stream = peer => {
    const req=Object.assign(new EventEmitter(),{method:'GET'})
    const frames=[]
    const res=Object.assign(new EventEmitter(),{
      writeHead(){},
      write(chunk){if(chunk.startsWith('data: '))frames.push(JSON.parse(chunk.slice(6)).status)},
    })
    routes.get('/api/lianxi/events').handler(req,res,peer)
    return {frames,close:()=>req.emit('close')}
  }
  const publicStream=stream(member), ownerStream=stream(ownerPeer)
  try {
    const changed = await call(configRoute,ownerWrite({patch:{museEnabled:true}}),member)
    check('成员可修改一般设置，成功回执不带渠道细节', changed.status===200 && changed.body.config.museEnabled
      && noDetails(changed.body) && JSON.stringify(changed.body.config)===JSON.stringify((await panelStatus()).config))
    check('相同 SSE 初始帧和后续帧按各自身份返回',publicStream.frames.length>=2 && noDetails(publicStream.frames)
      && ownerStream.frames.length>=2 && ownerStream.frames.every(frame=>frame.model.model===privateValue))
  } finally { publicStream.close(); ownerStream.close() }
  const sleepResponse = await call('/api/lianxi/sleep',ownerWrite({asleep:false}),member)
  check('睡眠回执不携带模型详情',sleepResponse.body.ok && noDetails(sleepResponse.body))
  const ownerRead=(await call(configRoute,{},ownerPeer)).body
  check('所有者渠道和自定义头仍然完好',ownerRead.config.chatHeaders['X-Test']===privateValue
    && ownerRead.config.chatChannels[0].id===privateValue && ownerRead.config.chatApiEndpoint===details.chatApiEndpoint)

  // 测试端替代图片服务，只接收本用例的合成请求。持久化、审批和图片路由仍走真引擎。
  const studio = body => post('studio',body)
  const studioPath = '/api/lianxi/studio'
  const picture = (query,peer,init) => invokeRoute(routes.get('/api/lianxi/painting'),
    new Request('http://127.0.0.1/api/lianxi/painting?'+query,init),peer)
  const oldImage = 'id='+material.id+'&legacy=1'
  for (const peer of [member,{}, {...ownerPeer,signal:AbortSignal.abort()}]) {
    const denied = await Promise.all(['notes.list','drafts.list','paintings.list','materials.list']
      .map(action=>call(studioPath,ownerWrite({action}),peer)))
    check('工作室目录与图片都要求有效所有者',denied.every(r=>r.status===403) && (await picture(oldImage,peer)).status===403)
  }
  check('工作室拒绝跨站提交和非 JSON', (await call(studioPath,cross,ownerPeer)).status===403 &&
    (await call(studioPath,{method:'POST',body:'{}'},ownerPeer)).status===415)
  check('工作室不接受图片上传或手填画稿',
    (await studio({action:'paintings.import',b64:pixel})).status===400 &&
    (await studio({action:'notes.create',kind:'draft',text:'冒名画稿',requestId:'panel-fake-draft-001'})).status===400)
  const materials = (await studio({action:'materials.list'})).body.items
  check('历史素材单列，不计入鲢汐作品',materials.length===1 && materials[0].id===material.id &&
    !('source' in materials[0]) && (await studio({action:'paintings.list'})).body.total===0 &&
    (await studio({action:'paintings.get',id:material.id})).status===404)
  const previousImage = await picture(oldImage,ownerPeer)
  check('素材只能在所有者的素材入口读取',previousImage.status===200 &&
    previousImage.headers.get('content-type')==='image/jpeg' && Buffer.from(await previousImage.arrayBuffer()).equals(oldBytes) &&
    (await picture('id='+material.id,ownerPeer)).status===404)
  check('素材拒绝跨站读取和歧义参数',
    (await picture(oldImage,ownerPeer,{headers:{'sec-fetch-site':'cross-site'}})).status===403 &&
    (await picture(oldImage+'&legacy=1',ownerPeer)).status===400 &&
    (await picture(oldImage+'&id=p2',ownerPeer)).status===400)

  const session = {id:'web:panel-artist'}
  const first = {kind:'draft',title:'雨后',text:'雨后玻璃窗 PRIVATE_STUDIO_A',size:'1536x1024'}
  const second = {kind:'draft',title:'水面',text:'水面落花 PRIVATE_STUDIO_B',size:'1024x1536'}
  for (const plan of [first,second]) {
    await host.brain.receive({windowId:session.id,source:'human',eventId:plan.title,payload:'窗外的风很轻。'})
    const receipt = await exposed.get('lianxi_jot').execute(plan,{agent:{session},signal:new AbortController().signal})
    host.brain.endTurn(session.id)
    check('原生手记工具只留画稿不提交',receipt==='Local draft saved in the studio. No image request was sent.')
  }
  const queue = (await studio({action:'drafts.list'})).body
  check('两份画稿分别待确认，列表不含提交凭据',queue.total===2 && !('configToken' in queue) &&
    queue.items.every(p=>p.state==='pending' && !('text' in p)))
  check('公共状态只含数量，不带画稿或素材正文',!JSON.stringify(await panelStatus()).includes('PRIVATE_'))
  const requests = []
  const originalFetch = globalThis.fetch
  const result = Promise.withResolvers()
  globalThis.fetch = async (url,options) => {
    if (url!==details.imageApiEndpoint+'/images/generations' || options.method!=='POST') throw Error('禁止外部请求')
    requests.push(JSON.parse(options.body))
    return result.promise
  }
  try {
    await post('secret',{name:'image',value:'synthetic-image-fixture'})
    await post('config',{patch:{imageEnabled:true,imageProtocol:'openai'}})
    const [a,b] = await Promise.all([first,second].map(plan=>studio({action:'drafts.get',
      id:queue.items.find(p=>p.title===plan.title).id})))
    const page = a.body.draft
    check('确认页绑定具体画稿、版本和画幅',a.status===200 && b.status===200 &&
      page.text===first.text && page.size===first.size && a.body.configToken!==b.body.configToken)
    const run = {action:'paint.start',draftId:page.id,expectedVersion:page.version,
      requestId:'panel-approval-0001',confirmed:true,configToken:a.body.configToken}
    check('普通成员不能确认绘制',(await call(studioPath,ownerWrite(run),member)).status===403)
    check('替换画稿正文和收藏的组合操作整笔拒绝',
      (await studio({action:'notes.update',id:page.id,expectedVersion:page.version,patch:{text:'改稿',favorite:true}})).body.reason==='read-only')
    for (const invalid of [{confirmed:false},{prompt:'手填的提示词'},{size:'1024x1024'}]) {
      check('禁止绕过逐稿确认或更换原稿参数',(await studio({...run,...invalid})).status===400)
    }
    check('拒绝跨稿使用确认凭据和过期版本',
      (await studio({...run,configToken:b.body.configToken})).body.reason==='config-changed' &&
      (await studio({...run,expectedVersion:page.version+1})).body.reason==='draft-changed' && requests.length===0)
    for (const imageModel of ['alternate-image',a.body.model]) {
      const saved=await post('config',{patch:{imageModel}})
      const current=await call('/api/lianxi/config',{},ownerPeer)
      check('画图模型保存、读取和推送的修订号一致',saved.status===200 &&
        saved.body.configRevision===current.body.configRevision && current.body.configRevision===(await panelStatus()).configRevision)
    }
    check('模型切回原值不恢复旧确认',(await studio(run)).body.reason==='config-changed' && requests.length===0)
    run.configToken=(await studio({action:'drafts.get',id:page.id})).body.configToken
    const revision=(await panelStatus()).configRevision
    for (const value of ['rotated-synthetic-image','synthetic-image-fixture']) {
      check('成功保存画图密钥',(await post('secret',{name:'image',value})).status===200)
    }
    check('密钥切回原值不恢复旧确认，并推送配置修订号',
      (await panelStatus()).configRevision>revision && (await studio(run)).body.reason==='config-changed' && requests.length===0)
    run.configToken=(await studio({action:'drafts.get',id:page.id})).body.configToken
    const submitted = await studio(run)
    const repeated = await studio(run)
    const active = (await studio({action:'drafts.get',id:page.id})).body
    const other = (await studio({action:'drafts.get',id:b.body.draft.id})).body
    check('在画任务标注原稿，另一份草稿不继承该稿的最近结果',
      active.active.draftId===page.id && active.latest.draftId===page.id &&
      other.active.draftId===page.id && other.latest===null)
    result.resolve(Response.json({data:[{b64_json:pixel}]}))
    const status = {action:'paint.status',requestId:run.requestId}
    let job = (await studio(status)).body.job
    for (let i=0;i<50 && job.state==='running';i++) {
      await new Promise(resolve=>setImmediate(resolve))
      job = (await studio(status)).body.job
    }
    check('同一确认重投只模拟一次，提交内容和尺寸来自获准画稿',submitted.status===200 && repeated.status===200 &&
      job.state==='succeeded' && job.draftId===page.id && requests.length===1 && requests[0].n===1 &&
      requests[0].prompt===first.text && requests[0].size===first.size)
    const left = (await studio({action:'drafts.list'})).body.items
    check('批准第一稿不批准第二稿，已成图原稿不可再次提交',
      left.length===1 && left[0].id===b.body.draft.id &&
      (await studio({...run,requestId:'panel-approval-0002'})).body.reason==='already-drawn' && requests.length===1)
    const art = (await studio({action:'paintings.list'})).body.items
    const image = await picture('id='+job.paintingId+'&download=1',ownerPeer)
    check('画册只列鲢汐原创，成图不可从素材入口读取',art.length===1 &&
      art[0].id===job.paintingId && art[0].source==='lianxi' && art[0].medium==='service' &&
      (await picture('id='+job.paintingId+'&legacy=1',ownerPeer)).status===404 &&
      (await studio({action:'materials.get',id:job.paintingId})).status===404)
    check('作品下载受保护且不缓存',image.status===200 && image.headers.get('content-type')==='image/png' &&
      image.headers.get('cache-control').includes('no-store') && image.headers.get('content-disposition').startsWith('attachment') &&
      Buffer.from(await image.arrayBuffer()).equals(Buffer.from(pixel,'base64')))
    const summary = (await call('/api/lianxi/status',{},ownerPeer)).body.status.paintings
    check('状态帧分开计数成图、素材和待确认稿，不写入私人原文',summary.count===1 &&
      summary.legacy===1 && summary.drafts===1 && !JSON.stringify(summary).includes('PRIVATE_'))
  } finally {
    globalThis.fetch = originalFetch
    await post('config',{patch:{imageEnabled:false}})
  }

  // 敏感操作使用假服务。拒绝路径不应读取、写入密钥或调用模型。
  let touched=0
  const modelMethods=['writeNamedSecret','fetchModelsFromEndpoint','testModelCall','testEmbedCall','connectModel']
  const previousMethods=modelMethods.map(k=>host[k])
  const synthetic = 'SYNTHETIC_NOT_FOR_RESPONSES'
  const probes={
    secret:{name:'main',value:synthetic},'model-models':{endpoint:details.chatApiEndpoint},
    'model-test':{model:privateValue},'embed-test':{endpoint:details.chatApiEndpoint,model:privateValue},
    'model-connect':{patch:{modelEnabled:false},apiKey:synthetic},
  }
  const provider = '/api/lianxi/models'
  try {
    for(const k of modelMethods) host[k]=()=>{touched++;throw Error(synthetic)}
    ctx.llm = {
      listProviders:()=>{touched++;return [{id:privateValue}]},
      listModels:async()=>[{id:privateValue}],
      listConfigurableProviders:()=>[{id:privateValue,defaultBaseURL:details.chatApiEndpoint}],
    }
    for(const peer of [undefined,member,{...ownerPeer,signal:AbortSignal.abort()}]){
      const response=await call(provider,{},peer)
      check('普通成员及无效身份不得枚举宿主模型',response.status===403&&noDetails(response.body))
    }
    check('所有者也不能跨域读取宿主模型',(await call(provider,{headers:{origin:'https://invalid.test'}},ownerPeer)).status===403)
    check('模型列表禁止 POST',(await call(provider,ownerWrite({}),ownerPeer)).status===405)
    const beforeProbes=readFileSync(configPath,'utf8')
    for (const [name,body] of Object.entries(probes)){
      const path='/api/lianxi/'+name
      const request=ownerWrite(body)
      for(const peer of [undefined,member,{...ownerPeer,signal:AbortSignal.abort()}]) {
        const denied=await call(path,request,peer)
        check(name+' 缺少所有者身份被拒绝',denied.status===403&&denied.body.reason==='forbidden')
      }
      for(const headers of [{'sec-fetch-site':'cross-site'},{origin:'https://invalid.test'}]) {
        const denied=await call(path,{...request,headers:{...request.headers,...headers}},ownerPeer)
        check(name+' 跨站被拒绝',denied.status===403&&denied.body.reason==='forbidden')
      }
      check(name+' 必须使用 JSON',(await call(path,{...request,headers:{'content-type':'text/plain'}},ownerPeer)).status===415)
      check(name+' 仅接受 POST',(await call(path,{},ownerPeer)).status===405)
    }
    check('被拒绝的操作没有触发敏感服务或写盘',!touched && readFileSync(configPath,'utf8')===beforeProbes)
    const known=await call(provider,{},ownerPeer)
    check('同源所有者按 GET 枚举宿主模型',known.body.providers?.[0].baseURL===details.chatApiEndpoint)
    for(const name of ['model-test','embed-test','model-models','secret']) {
      const r=await post(name,probes[name])
      check(name+' 上游异常只返回固定短码',r.status===500 && !JSON.stringify(r.body).includes(synthetic))
    }
    for (const [failure,expected] of [
      [{errorCode:'auth'},'auth'],[{errorCode:'bad_response',truncated:true},'truncated'],
      [{errorCode:synthetic},undefined],[{errorCode:'__proto__'},undefined],
    ]) {
      host.testModelCall=()=>({ok:false,reason:synthetic,message:synthetic,...failure})
      const r=await post('model-test',probes['model-test'])
      check('测试调用仅返回受控分类 '+expected, r.status===200 && r.body.ok===false
        && r.body.reason==='test-call-failed' && r.body.errorCode===expected
        && !('saved' in r.body) && !JSON.stringify(r.body).includes(synthetic))
    }
    let attempts=0
    host.testModelCall=()=>{attempts++;return {ok:false}}
    for (const maxTokens of [0,15,32001,1.5,null,'64']) {
      const r=await post('model-test',{...probes['model-test'],maxTokens})
      check('无效测试上限不能触发请求 '+String(maxTokens),r.status===400
        && r.body.errorCode==='invalid_request' && attempts===0)
    }
  } finally {
    delete ctx.llm
    modelMethods.forEach((k,i)=>{host[k]=previousMethods[i]})
  }
  const tuning=host.brain.evolution
  const act=tuning.act
  restoreMethods.push(() => { tuning.act=act })
  for (const [reason,code,publicReason] of [['expired',409,'expired'],['PRIVATE_SENTINEL',500,'verification-failed'],
      ['__proto__',500,'verification-failed'],['forbidden',403,'forbidden'],['limit',429,'limit']]) {
    tuning.act=()=>({ok:false,reason,detail:'PRIVATE_SENTINEL'})
    const r=await post('evolution',{})
    check('审批返回受控错误 '+publicReason, r.status===code && r.body.reason===publicReason
      && Object.keys(r.body).length===2 && !JSON.stringify(r.body).includes('PRIVATE_SENTINEL'))
  }
  const connect = host.connectModel
  restoreMethods.push(() => { host.connectModel=connect })
  const modelInput = {patch:{modelEnabled:true, chatHeaders:{ 'X-Test':'PRIVATE_SENTINEL' }}}
  host.connectModel=async()=>({ok:false,reason:synthetic,errorCode:'rate_limit',modelStatus:{lastError:synthetic}})
  const limited=await post('model-connect',modelInput)
  check('配置已保存但真正的连接失败时，仅返回安全分类',limited.status===200 && limited.body.saved===true
    && limited.body.errorCode==='rate_limit' && !limited.body.connected && !('config' in limited.body)
    && !JSON.stringify(limited.body).includes(synthetic))
  for (const simulated of [
    async () => ({ ok:false, reason:'PRIVATE_SENTINEL',errorCode:'PRIVATE_SENTINEL' }),
    async () => { throw Error('PRIVATE_SENTINEL') },
  ]) {
    host.connectModel = simulated
    const r = await post('model-connect',modelInput)
    check('模拟连接失败，仅返回固定短码', !r.body.ok && r.body.reason==='connect-failed'
      && r.body.saved===true && !('errorCode' in r.body)
      && !('config' in r.body) && !JSON.stringify(r.body).includes('PRIVATE_SENTINEL'))
  }
  await post('model-connect',{patch:{modelEnabled:false,chatHeaders:{}}})
  EngineHost.prototype.saveConfig=()=>{throw Error('PRIVATE_SENTINEL')}
  for (const name of ['config','model-connect']) {
    const r=await post(name,{patch:{modelEnabled:false}})
    check('持久化失败不回显错误详情 '+name, r.status===500 && r.body.reason==='config-save-failed'
      && !JSON.stringify(r.body).includes('PRIVATE_SENTINEL'))
  }
} finally {
  EngineHost.prototype.saveConfig=originalSave
  for (const restore of restoreMethods) restore()
}
check('默认关闭', (await call(route, {}, ownerPeer)).body.state?.enabled===false)
await post('config',{patch:{selfEvolutionEnabled:true}})
const initial = (await call(route, {}, ownerPeer)).body.state
const draft = {action:'propose',key:'memoryLimit',value:3,revision:initial.revision}
const proposed = (await post('evolution',draft)).body.state
check('建议已进入队列，参数未变',proposed?.pending.length===1 && proposed.settings.memoryLimit===5)
check('重复提交旧版本被拒绝',(await post('evolution',draft)).status===409)
const pid = proposed.pending[0].pid
const applied = (await post('evolution',{action:'approve',pid,revision:proposed.revision})).body.state
check('批准后立即应用',applied?.settings.memoryLimit===3 && applied?.active[0].pid===pid)
check('状态订阅不含审批单',!JSON.stringify(await panelStatus()).includes(pid))
await post('config',{patch:{selfEvolutionEnabled:false}})
const disabled = (await call(route, {}, ownerPeer)).body.state
const rolled = (await post('evolution',{action:'rollback',pid,revision:disabled.revision})).body.state
check('关闭后可回退，参数恢复',disabled.settings.memoryLimit===5 && rolled?.active.length===0)
check('审批未改时段参数', (await panelStatus()).config.speakEnd==='23:59')

// ---------- 6. 密钥路由 ----------
console.log('\n[6] POST /secret')
const secretReply = await call('/api/lianxi/secret', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ value: 'sk-test-abcdef123456' }),
}, ownerPeer)
check('返回 200', secretReply.status === 200)
check('变成已配置', secretReply.body.secret?.configured === true)
check('只回掩码', typeof secretReply.body.secret?.masked === 'string')
check('掩码不是明文', secretReply.body.secret?.masked !== 'sk-test-abcdef123456')
check('掩码不含原文', !secretReply.body.secret?.masked?.includes('abcdef123456'))

// 再读一次配置，密钥状态应该是已配置，掩码一致
const configAgain = await call('/api/lianxi/config', {}, ownerPeer)
check('再读：已配置', configAgain.body.secret?.configured === true)
check('再读：掩码稳定', configAgain.body.secret?.masked === secretReply.body.secret?.masked)
const afterSecret = await call(configRoute, {}, member)
check('配置密钥后成员也看不到凭据掩码', afterSecret.status===200 && !('secret' in afterSecret.body)
  && !('secrets' in afterSecret.body) && !JSON.stringify(afterSecret.body).includes(configAgain.body.secret.masked))

// 空值被拒
const emptySecret = await call('/api/lianxi/secret', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ value: '   ' }),
}, ownerPeer)
check('空密钥被拒（400）', emptySecret.status === 400, `实际 ${emptySecret.status}`)

// GET 不该被 secret 路由接受
const secretGet = await call('/api/lianxi/secret')
check('GET /secret 被拒（405）', secretGet.status === 405, `实际 ${secretGet.status}`)

// ---------- 7. 立绘图片路由 ----------
console.log('\n[7] GET /portrait')
const portraitRoute = routes.get('/api/lianxi/portrait')
check('已移除和未知编号没有短片地址', ['00','3','04','12','../03','constructor','__proto__'].every(id => clipName(id) === null))
check('已移除场景未登记短片路由', !Object.hasOwn(CLIPS, '04') && ![...routes.keys()].some(path => path.startsWith('/api/lianxi/portrait/04.')))
for (const id of Object.keys(CLIPS)) {
  const file = clipName(id)
  const path = '/api/lianxi/portrait/' + file
  const route = routes.get(path)
  check('短片只在固定路径向登录者开放 ' + id, !!file && route?.kind === 'exact' && route?.auth === 'required')
  const res = await invokeRoute(route, new Request('http://127.0.0.1' + path, { headers: { range: 'bytes=0-1' } }))
  check('短片按范围返回已审核文件 ' + id, res.status === 206 &&
    Buffer.from(await res.arrayBuffer()).equals(readFileSync(join(PANEL_ROOT, 'art', 'clips', id + '.mp4')).subarray(0,2)))
}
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
const portraitIds = ['01', '02', '03', '05', '06', '07', '08', '09', '10', '11']
let allPortraitsMatch = true
let portraitMismatchDetail = ''
for (const id of portraitIds) {
  const res = await invokeRoute(portraitRoute, new Request(`http://127.0.0.1/api/lianxi/portrait?id=${id}`))
  const buf = Buffer.from(await res.arrayBuffer())
  const expected = readFileSync(join(PANEL_ROOT, 'art', `${id}.jpg`))
  const ct = res.headers.get('content-type') || ''
  const cc = res.headers.get('cache-control') || ''
  if (res.status !== 200 || ct !== 'image/jpeg' || !cc.includes('private') || !buf.equals(expected) || buf[0] !== 0xff || buf[1] !== 0xd8) {
    allPortraitsMatch = false
    portraitMismatchDetail = `id=${id} status=${res.status} ct=${ct} cc=${cc} eq=${buf.equals(expected)}`
    break
  }
}
check('10 张立绘（沿用原编号，跳过 04）均可访问，mime=image/jpeg，private 缓存，二进制与原图完全一致', allPortraitsMatch, portraitMismatchDetail)

// 非法参数与重复参数
const badPortraitQueries = [
  '',
  '?id=',
  '?id=00',
  '?id=04',
  '?id=%30%34',
  '?id=12',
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
check('各工具无重复注册，卸载时全部注销',!duplicateTool && exposed.size===0)
rmSync(dataRoot, { recursive: true, force: true })

console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
