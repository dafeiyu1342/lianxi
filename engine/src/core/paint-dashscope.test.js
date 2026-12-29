// src/core/paint-dashscope.test.js
// 画图：协议分流 + 通义万相（DashScope）异步文生图。
//
// 注意：通义万相**只用假响应测**（本机没有密钥）。请求 / 响应字段照官方文档
// （help.aliyun.com 文生图 V1 / V2 API 参考），并已确认两个路径在线上存在（无密钥返回 401 InvalidApiKey，不是 404）。
// 这里要证明的是：我们按文档发请求、按文档解响应；轮询 / 失败 / 超时 / 下载转存都处理对。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { paint, normalizeProtocol, DASHSCOPE_BASE, IMAGE_PROTOCOLS } from './tools.js'
import { createBrain } from './brain.js'
import { router, resp, publicLookup, fakeStudio } from './_fake-web.js'

// 完整的 1×1 PNG。仅有文件头、缺少图像数据的响应不能当作已画成。
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const CFG = { baseUrl: '', model: 'wanx-v1', apiKey: 'sk-test', protocol: 'dashscope' }
const noSleep = async () => {}

/** 一台假的百炼：提交 → 轮询若干次 → 成功；图片地址在另一个域名上。statuses 是每次轮询依次返回的状态。 */
function bailian({ statuses = ['PENDING', 'RUNNING', 'SUCCEEDED'], results = [{ url: 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a1.png' }], image = () => resp({ headers: { 'content-type': 'image/png' }, bytes: PNG }), submit = null, failure = null } = {}) {
  let polls = 0
  const f = router([
    [/aliyuncs\.com\/a1\.png$/, image],
    [/\/api\/v1\/tasks\//, () => {
      const status = statuses[Math.min(polls++, statuses.length - 1)]
      return resp({ json: { request_id: 'r', output: { task_id: 'T1', task_status: status, ...(status === 'SUCCEEDED' ? { results } : {}), ...(failure && status === 'FAILED' ? failure : {}) } } })
    }],
    [/image-synthesis$/, submit || (() => resp({ json: { request_id: 'r', output: { task_id: 'T1', task_status: 'PENDING' } } }))],
  ])
  f.polls = () => polls
  return f
}
const run = (cfg, fetchFn, extra = {}) => { const errors = []; return paint(cfg, '一只猫', { fetchFn, lookup: publicLookup, sleep: noSleep, pollMs: 1, onError: (m) => errors.push(m), ...extra }).then((r) => ({ r, errors })) }

test('协议：默认 openai；不认识的按 openai；通义万相的端点留空用官方默认', () => {
  assert.deepEqual(IMAGE_PROTOCOLS, ['openai', 'dashscope'])
  for (const p of [undefined, null, '', 'bogus', 7, 'DashScope', {}]) assert.equal(normalizeProtocol(p), 'openai', String(p))
  assert.equal(normalizeProtocol('dashscope'), 'dashscope')
  assert.equal(DASHSCOPE_BASE, 'https://dashscope.aliyuncs.com')
})

test('通义万相：提交 → 轮询 → 成功 → 下载转存成 b64；请求头 / 请求体 / 路径照官方文档', async () => {
  const f = bailian()
  const { r, errors } = await run(CFG, f)
  assert.deepEqual(r, { b64: PNG.toString('base64'), ext: 'png' }, '图下载下来了，不只是存一个 24 小时就失效的链接')
  assert.deepEqual(errors, [])
  const [submit, ...rest] = f.calls
  assert.equal(submit.url, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis', '端点留空用官方默认')
  assert.equal(submit.init.method, 'POST')
  assert.equal(submit.init.headers.authorization, 'Bearer sk-test')
  assert.equal(submit.init.headers['X-DashScope-Async'], 'enable', 'HTTP 只支持异步，缺了会报错')
  assert.equal(submit.init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(submit.init.body), { model: 'wanx-v1', input: { prompt: '一只猫' }, parameters: { size: '1024*1024', n: 1 } }, '尺寸是 1024*1024（星号，不是 x）')
  const polls = rest.filter((c) => c.url.includes('/api/v1/tasks/'))
  assert.equal(polls.length, 3, 'PENDING → RUNNING → SUCCEEDED')
  assert.equal(polls[0].url, 'https://dashscope.aliyuncs.com/api/v1/tasks/T1')
  assert.equal(polls[0].init.method, 'GET')
  assert.equal(polls[0].init.headers.authorization, 'Bearer sk-test', '查询只需要 Authorization')
  assert.ok(!('X-DashScope-Async' in polls[0].init.headers))
  const dl = rest[rest.length - 1]
  assert.match(dl.url, /a1\.png$/)
  assert.ok(!('authorization' in dl.init.headers), '下载图片不把密钥发给图片服务器')
})

test('自己的端点（国际站 / 业务空间）：尾部斜杠不影响；传了 size 就用', async () => {
  const f = bailian()
  await run({ ...CFG, baseUrl: 'https://dashscope-intl.aliyuncs.com/', size: '768*768' }, f)
  assert.equal(f.calls[0].url, 'https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/text2image/image-synthesis')
  assert.equal(JSON.parse(f.calls[0].init.body).parameters.size, '768*768')
})

test('提示词最多 800 字符（官方上限）', async () => {
  const f = bailian()
  await paint(CFG, '字'.repeat(2000), { fetchFn: f, lookup: publicLookup, sleep: noSleep, pollMs: 1 })
  assert.equal(JSON.parse(f.calls[0].init.body).input.prompt.length, 800)
})

test('任务失败 / 取消 / 状态未知：返回 null，原因给 onError；不再继续轮询', async () => {
  for (const [status, failure, why] of [['FAILED', { code: 'DataInspectionFailed', message: '内容审核未通过' }, /FAILED/], ['CANCELED', null, /CANCELED/], ['UNKNOWN', null, /UNKNOWN/]]) {
    const f = bailian({ statuses: ['RUNNING', status], failure })
    const { r, errors } = await run(CFG, f)
    assert.equal(r, null, status)
    assert.match(errors[0], why)
    assert.doesNotMatch(errors[0], /内容审核未通过|DataInspectionFailed/)
    assert.equal(f.polls(), 2, '遇到终态就停')
  }
})

test('提交就失败：401 InvalidApiKey / 没返回 task_id / 网络抛错 / 返回不是 JSON，都静默返回 null', async () => {
  const cases = [
    [() => resp({ status: 401, json: { code: 'InvalidApiKey', message: 'Invalid API-key provided.' } }), /提交失败 401/],
    [() => resp({ json: { output: {} } }), /没有返回 task_id/],
    [() => new Error('ECONNRESET'), /无法取得画图结果/],
    [() => resp({ status: 200, body: '不是 JSON' }), /有效的 JSON/],
  ]
  for (const [submit, why] of cases) {
    const { r, errors } = await run(CFG, bailian({ submit }))
    assert.equal(r, null)
    assert.match(errors[0], why)
    assert.doesNotMatch(errors[0], /InvalidApiKey|ECONNRESET/)
  }
})

test('轮询时查询接口出错（非 200）：放弃，不无限重试', async () => {
  const f = router([[/image-synthesis$/, () => resp({ json: { output: { task_id: 'T1', task_status: 'PENDING' } } })], [/tasks/, () => resp({ status: 500, json: { code: 'InternalError' } })]])
  const { r, errors } = await run(CFG, f)
  assert.equal(r, null)
  assert.match(errors[0], /查询失败 500/)
  assert.doesNotMatch(errors[0], /InternalError/)
})

test('一直没画完：超过总时限就放弃（不会无限等）', async () => {
  const f = bailian({ statuses: ['RUNNING'] })
  const t0 = Date.now()
  const { r, errors } = await paint(CFG, '猫', { fetchFn: f, lookup: publicLookup, pollMs: 5, timeoutMs: 80, onError: () => {} }).then((x) => ({ r: x, errors: [] }))
  assert.equal(r, null)
  assert.ok(Date.now() - t0 < 2000)
  const e2 = []
  await paint(CFG, '猫', { fetchFn: bailian({ statuses: ['RUNNING'] }), lookup: publicLookup, pollMs: 5, timeoutMs: 80, onError: (m) => e2.push(m) })
  assert.match(e2[0], /等太久了/)
  assert.ok(errors.length === 0)
})

test('请求挂住不回：每一步都有超时，不拖住调用方', async () => {
  const t0 = Date.now()
  const e = []
  const r = await paint(CFG, '猫', { fetchFn: () => new Promise(() => {}), lookup: publicLookup, stepTimeoutMs: 30, onError: (m) => e.push(m) })
  assert.equal(r, null)
  assert.match(e[0], /请求超时/)
  assert.ok(Date.now() - t0 < 2000)
})

test('结果里有的项失败了（{code, message}）：取第一个带 url 的；一个都没有就放弃', async () => {
  const mixed = [{ code: 'DataInspectionFailed', message: 'x' }, { url: 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a1.png' }]
  const { r } = await run(CFG, bailian({ results: mixed }))
  assert.equal(r.ext, 'png')
  for (const results of [[], [{ code: 'x', message: 'y' }], [{ url: 'javascript:alert(1)' }], [{ url: 7 }], null]) {
    const { r: r2, errors } = await run(CFG, bailian({ results }))
    assert.equal(r2, null, JSON.stringify(results))
    assert.match(errors[0], /没有图片链接/)
  }
})

test('下载转存失败：退回只存链接，标 ephemeral（24 小时后失效），原因给 onError；不是整张图都没了', async () => {
  const url = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/a1.png'
  for (const image of [
    () => resp({ status: 404 }),
    () => new Error('ECONNRESET'),
  ]) {
    const { r, errors } = await run(CFG, bailian({ image }))
    assert.deepEqual(r, { url, ephemeral: true })
    assert.match(errors[0], /下载转存失败/)
    assert.doesNotMatch(errors[0], /ECONNRESET/)
    assert.match(errors[0], /24 小时后失效/)
  }
  const html=await run(CFG,bailian({image:()=>resp({headers:{'content-type':'text/html'},body:'<html>'})}))
  assert.equal(html.r,null)
  assert.match(html.errors[0],/不是支持的图片/)
})

test('SSRF：API 返回的图片地址或重定向指向内网，既不下载也不留链接', async () => {
  const internal = bailian({ results: [{ url: 'http://169.254.169.254/latest/meta-data/' }] }) // sensitive-ok
  const { r, errors } = await run(CFG, internal)
  assert.equal(r,null)
  assert.match(errors[0], /不能访问本机/)
  assert.ok(!internal.calls.some((c) => c.url.includes('169.254')), '一次请求都没发')
  const redirect = bailian({ image: () => resp({ status: 302, headers: { location: 'http://127.0.0.1:8080/admin' } }) })
  const { r: r2 } = await run(CFG, redirect)
  assert.equal(r2,null)
  assert.ok(!redirect.calls.some((c) => c.url.includes('127.0.0.1')))
})

test('没配齐就不画：缺密钥 / 缺模型；通义万相不需要端点，openai 协议需要', async () => {
  const f = bailian()
  assert.equal(await paint({ ...CFG, apiKey: '' }, '猫', { fetchFn: f }), null)
  assert.equal(await paint({ ...CFG, model: '' }, '猫', { fetchFn: f }), null)
  assert.equal(await paint(null, '猫', { fetchFn: f }), null)
  assert.equal(await paint({ baseUrl: '', model: 'm', apiKey: 'k', protocol: 'openai' }, '猫', { fetchFn: f }), null, 'openai 协议端点必填')
  assert.equal(f.calls.length, 0, '一个请求都没发')
})

test('openai 协议不受影响：同步；返回 url 或 b64_json；onError 收到失败原因', async () => {
  const e = []
  const okUrl = await paint({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' }, '猫', { fetchFn: router([['images/generations', () => resp({ json: { data: [{ url: 'https://i.example.com/1.png' }] } })]]), onError: (m) => e.push(m) })
  assert.deepEqual(okUrl, { url: 'https://i.example.com/1.png' })
  const b64 = await paint({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k', protocol: 'openai' }, '猫', { fetchFn: router([['images/generations', () => resp({ json: { data: [{ b64_json: PNG.toString('base64') }] } })]]) })
  assert.deepEqual(b64, { b64: PNG.toString('base64'), ext: 'png' })
  const bad = await paint({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' }, '猫', { fetchFn: router([['images/generations', () => resp({ status: 500, json: {} })]]), onError: (m) => e.push(m) })
  assert.equal(bad, null)
  assert.match(e[0], /返回 500/)
})

// ---------- 接进 brain ----------

const withBrain = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-ds-'))
  const {brain, approve}=fakeStudio(dir)
  try { return await fn(brain, dir, approve) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const setup = (brain, extra = {}) => { Object.assign(brain.config, { imageProtocol: 'dashscope', imageModel: 'wanx-v1', imageApiEndpoint: '', ...extra }); brain.saveSecret('image', 'sk-abcdefghijklmnop') }

const brokenBody = () => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')) },
  pull(controller) { controller.error(new Error('PRIVATE_DETAIL')) },
}))
for (const protocol of IMAGE_PROTOCOLS) for (const [name, submit, state] of [
  ['提交后连接断开', () => new Error('PRIVATE_DETAIL'), 'unknown'],
  ['断流', brokenBody, 'unknown'],
  ['截断', () => new Response('{"output":"PRIVATE_DETAIL'), 'unknown'],
  ['超限', () => new Response('', { headers:{'content-length':'99999999'} }), 'unknown'],
  ['空响应', () => new Response(null,{status:204}), 'unknown'],
  ['无结果', () => Response.json({}), 'unknown'],
  ['无效结构', () => Response.json([]), 'unknown'],
  ['HTTP 拒绝', () => new Response('PRIVATE_DETAIL',{status:503}), 'failed'],
  ['明确拒绝', () => Response.json({error:{message:'PRIVATE_DETAIL'}}), 'failed'],
  ['结果拒绝', () => Response.json(protocol==='openai'
    ? {data:[{error:'PRIVATE_DETAIL'}]} : {output:{error:'PRIVATE_DETAIL'}}), 'failed'],
]) test(protocol+' 提交回执区分结果未明和明确拒绝：'+name, () => withBrain(async (brain, dir, approve) => {
  setup(brain, {imageProtocol:protocol,imageApiEndpoint:'https://paint.invalid/v1'})
  const service=router([[/image-synthesis$|images\/generations$/,submit]])
  assert.equal(await approve('合成画稿',service),null)
  const {latest}=brain.studio.run({action:'drafts.list'})
  assert.equal(latest.state,state)
  assert.equal(brain.studio.run({action:'drafts.get',id:latest.draftId}).draft.state,state)
  assert.deepEqual(brain.studio.run({action:'paint.status',requestId:latest.requestId}).job,latest)
  assert.doesNotMatch(JSON.stringify([latest,brain.status().tools.image.lastError]),/PRIVATE_DETAIL/)
  assert.deepEqual(service.calls.map(call=>call.init.method),['POST'])
}))

for (const [name, poll, state] of [
  ['断网', () => new Error('PRIVATE_DETAIL'), 'unknown'],
  ['503', () => resp({ status: 503, body: 'PRIVATE_DETAIL' }), 'unknown'],
  ['无效 JSON', () => resp({ body: 'PRIVATE_DETAIL' }), 'unknown'],
  ['错误任务', () => resp({ json: { output: { task_id: 'T2', task_status: 'FAILED' } } }), 'unknown'],
  ...[['UNKNOWN','unknown'], ['FAILED','failed'], ['CANCELED','cancelled']].map(([status, state]) =>
    [status, () => resp({ json: { output: { task_id: 'T1', task_status: status } } }), state]),
]) test('已受理任务的查询结果持久可查，不能自动重提：' + name, () => withBrain(async (brain, dir, approve) => {
  setup(brain)
  const service = router([
    [/image-synthesis$/, () => resp({ json: { output: { task_id: 'T1', task_status: 'PENDING' } } })],
    [/tasks\/T1$/, poll],
  ])
  assert.equal(await approve('合成画稿', service), null)
  const { latest } = brain.studio.run({ action: 'drafts.list' })
  assert.equal(latest.state, state)
  assert.equal(brain.studio.run({ action: 'drafts.get', id: latest.draftId }).draft.state, state)
  assert.deepEqual(brain.studio.run({ action: 'paint.status', requestId: latest.requestId }).job, latest)
  assert.doesNotMatch(JSON.stringify([latest, brain.status().tools.image.lastError]), /PRIVATE_DETAIL/)
  assert.deepEqual(service.calls.map(call => call.init.method), ['POST','GET'])
}))

test('同步接口给出原图链接后下载中断，需要核账', () => withBrain(async (brain, dir, approve) => {
  setup(brain, {imageProtocol:'openai',imageApiEndpoint:'https://paint.invalid/v1'})
  const service=router([
    [/images\/generations$/,() => Response.json({data:[{url:'https://image.invalid/p.png'}]})],
    [/p\.png$/,brokenBody],
  ])
  assert.equal(await approve('合成画稿',service),null)
  assert.equal(brain.studio.run({action:'drafts.list'}).latest.state,'unknown')
  assert.deepEqual(service.calls.map(call=>call.init.method),['POST','GET'])
}))

test('通义确认成功后图片流中断，同样需要核账，不能当成未画成', () => withBrain(async (brain, dir, approve) => {
  setup(brain)
  const service = bailian({ statuses:['SUCCEEDED'], image:() => ({
    ...resp(), arrayBuffer:async () => { throw new Error('PRIVATE_DETAIL') },
  }) })
  assert.equal(await approve('合成画稿', service), null)
  assert.equal(brain.studio.run({ action:'drafts.list' }).latest.state, 'unknown')
  assert.equal(brain.paintings.count(), 0)
  assert.doesNotMatch(brain.status().tools.image.lastError.message, /PRIVATE_DETAIL/)
  assert.deepEqual(service.calls.map(call => call.init.method), ['POST','GET','GET'])
}))

test('brain：通义万相画一张 → 图落盘、内存里只有元数据；相册摘要说有图；链接为空（不存会过期的）', () => withBrain(async (brain, dir, approve) => {
  assert.equal(brain.status().tools.image.configured, false)
  setup(brain)
  assert.equal(brain.status().tools.image.configured, true, '通义万相端点留空也算配好了')
  assert.equal(brain.status().tools.image.protocol, 'dashscope')
  const p = await approve('一只猫', bailian({statuses:['SUCCEEDED']}))
  assert.equal(p.url, null, '不存会 24 小时失效的链接')
  assert.equal(p.hasImage, true)
  assert.equal(p.ext, 'png')
  assert.ok(!('b64' in p), '返回的画不带图片本身')
  assert.equal(readFileSync(join(dir, 'paintings', `${p.id}.png`)).equals(PNG), true, '图落盘了')
  assert.equal(brain.paintings.image(p.id).b64, PNG.toString('base64'))
  assert.equal(brain.view().paintings.recent[0].hasImage, true)
  assert.equal(brain.status().tools.image.lastError, null)
  assert.equal(brain.self.snapshot().agency.find((a) => a.name === 'paint').hit, 1)
}))

test('brain：下载转存失败不入册；失败原因面板看得到；之后画成功就清掉', () => withBrain(async (brain, dir, approve) => {
  setup(brain)
  const p = await approve('猫', bailian({ statuses:['SUCCEEDED'], image: () => resp({ status: 404 }) }))
  assert.equal(p,null)
  assert.equal(brain.paintings.count(),0)
  assert.equal(brain.studio.run({action:'drafts.list'}).latest.state,'unknown')
  assert.match(brain.status().tools.image.lastError.message, /核对服务记录/)
  await approve('猫', bailian({statuses:['SUCCEEDED']}))
  assert.equal(brain.status().tools.image.lastError, null)
}))

test('brain：任务失败记「没成」+ 原因；openai 协议（旧配置没有 imageProtocol）照旧', () => withBrain(async (brain, dir, approve) => {
  setup(brain)
  const failed = await approve('猫', bailian({ statuses: ['FAILED'], failure: { code: 'X', message: '审核未通过' } }))
  assert.equal(failed, null)
  assert.match(brain.status().tools.image.lastError.message, /FAILED/)
  assert.doesNotMatch(brain.status().tools.image.lastError.message, /审核未通过/)
  assert.equal(brain.self.snapshot().agency.find((a) => a.name === 'paint').hit, 0)
  delete brain.config.imageProtocol                                   // 老配置没有这个字段
  Object.assign(brain.config, { imageApiEndpoint: 'https://api.example.com/v1', imageModel: 'dall-e' })
  assert.equal(brain.status().tools.image.protocol, 'openai')
  assert.equal(brain.status().tools.image.configured, false, '通义密钥不随端点转移')
  assert.equal(await approve('猫'), null)
  brain.saveSecret('image','fixture-openai-image')
  const p = await approve('猫', router([['images/generations', () => resp({ json: { data: [{ b64_json:PNG.toString('base64') }] } })]]))
  assert.equal(brain.studio.image(p.id).bytes.equals(PNG),true)
}))

test('配置：新字段有默认值，旧配置文件（没有 imageProtocol）照样读', () => withBrain(async (brain) => {
  assert.equal(brain.config.imageProtocol, 'openai')
  assert.equal(brain.config.searchProvider, 'tavily')
}))

test('相册重启后图还在（落盘），而且不占内存', () => withBrain(async (a, dir, approve) => {
  setup(a)
  const p = await approve('猫', bailian({statuses:['SUCCEEDED']}))
  const b = createBrain({ dataRoot: dir })
  assert.equal(b.paintings.list().length, 1)
  assert.equal(b.paintings.image(p.id).b64, PNG.toString('base64'))
  assert.ok(!JSON.stringify(b.status()).includes(PNG.toString('base64')), '状态里不带图片本身')
  assert.deepEqual(readdirSync(join(dir, 'paintings')).sort(), [`${p.id}.json`, `${p.id}.png`])
  assert.equal(existsSync(join(dir, 'paintings', `${p.id}.json.tmp`)), false)
}))
