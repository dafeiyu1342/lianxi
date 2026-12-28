// src/core/tools.test.js
// 工具适配层测试：画图降级 + 搜索降级。

import test from 'node:test'
import assert from 'node:assert/strict'
import { paint, search } from './tools.js'
import { router, resp, bingPage, publicLookup, fakeStudio, pixel } from './_fake-web.js'

test('画图：没配 API → 返回 null（默认不画）', async () => {
  const r = await paint(null, '一只猫')
  assert.equal(r, null, '没配 API 应返回 null 不画')
})

test('画图：配了 OpenAI 兼容 API → 能画', async () => {
  const fakeFetch = async (url, opts) => ({
    ok: true,
    json: async () => ({ data: [{ url: 'https://example.com/img.png' }] }),
  })
  const r = await paint({ baseUrl: 'https://api.example.com', apiKey: 'k', model: 'dall-e' }, '一只猫', { fetchFn: fakeFetch })
  assert.equal(r.url, 'https://example.com/img.png', '应返回图片 url')
})

test('搜索：优先 Tavily，配了 key → 走 tavily', async () => {
  const fakeFetch = async (url, opts) => {
    assert.ok(url.includes('tavily'), '应走 tavily 端点')
    return { ok: true, json: async () => ({ results: [{ title: 't', url: 'u', content: 'c' }] }) }
  }
  const r = await search({ provider: 'tavily', apiKey: 'k' }, 'test', { fetchFn: fakeFetch })
  assert.equal(r.provider, 'tavily')
  assert.equal(r.results.length, 1)
})

test('搜索：没配 Tavily → 用必应（免费，真搜索），结果过相关性检查', async () => {
  const fetchFn = router([['cn.bing.com', () => resp({ body: bingPage([{ title: '北京天气预报', url: 'https://www.weather.com.cn/x', snippet: '北京今天晴' }]) })]])
  const r = await search({ provider: 'tavily' }, '北京天气', { fetchFn, lookup: publicLookup })   // 没 apiKey
  assert.equal(r.provider, 'free', '没 key 用免费的')
  assert.equal(r.engine, '必应')
  assert.equal(r.results.length, 1)
  assert.equal(r.results[0].url, 'https://www.weather.com.cn/x')
  assert.equal(r.reached, true)
  assert.ok(!fetchFn.calls.some((c) => c.url.includes('tavily')), '没有密钥就不碰 Tavily')
})

// ---- 接进 brain：配置 + 凭据库 ----
import { createBrain } from './brain.js'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { maskSecret, SECRET_NAMES } from './credentials.js'

function freshBrain(config = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-tools-'))
  const brain = createBrain({ dataRoot: root })
  Object.assign(brain.config, config)
  return { root, brain }
}

test('密钥：只存凭据库，不进 config.json；对外只有「配没配」和掩码', () => {
  const { root, brain } = freshBrain()
  assert.deepEqual(brain.secretState('image'), { configured: false, masked: null })
  const st = brain.saveSecret('image', 'sk-abcdefghijklmnopqrstuvwxyz')
  assert.equal(st.configured, true)
  assert.equal(st.masked, 'sk-********yz')
  assert.ok(!JSON.stringify(st).includes('abcdefghij'), '掩码里没有明文')
  assert.ok(!readFileSync(join(root, 'config.json'), 'utf8').includes('abcdefghij'), '明文没有写进 config.json')
  assert.ok(!JSON.stringify(brain.view()).includes('abcdefghij'), '推送给面板的状态里没有明文')
  assert.ok(!JSON.stringify(brain.status()).includes('abcdefghij'), 'status 里也没有明文')
  assert.equal(brain.secretState('search').configured, false, '两把密钥互不影响')
  assert.equal(brain.secretState('embed').configured, false, '嵌入密钥互不影响')
  const embedSt = brain.saveSecret('embed', 'sk-embed-1234567890abcdef')
  assert.equal(embedSt.configured, true)
  assert.ok(!JSON.stringify(embedSt).includes('1234567890'), '嵌入密钥掩码里没有明文')
  assert.ok(!readFileSync(join(root, 'config.json'), 'utf8').includes('1234567890'), '嵌入密钥明文没有写进 config.json')
  assert.equal(brain.saveSecret('embed', '').configured, false, '嵌入密钥空串 = 清掉')
  assert.equal(brain.saveSecret('image', '').configured, false, '空串 = 清掉')
  assert.throws(() => brain.secretState('unknown'), /未知密钥名/)
  assert.throws(() => brain.saveSecret('../x', 'v'), /未知密钥名/)
  assert.deepEqual(SECRET_NAMES, ['main', 'image', 'search', 'embed'], 'main 是主对话/反思用的模型密钥，和画图/搜索/嵌入分开')
  assert.equal(maskSecret('short'), '********', '太短的整个遮住，不泄露头尾')
  assert.equal(maskSecret(''), null)
  rmSync(root, { recursive: true, force: true })
})

test('画图：没配好 → 默认不画（null，不报错，不算没成）；配好了 → 存进画册并记能动感', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-tools-'))
  const { brain, approve } = fakeStudio(root)
  assert.equal(brain.paint, undefined)
  assert.equal(await approve('一只猫'), null, '没配 API：默认不画')
  assert.equal(brain.self.snapshot().agency.length, 0, '没条件不算「她试了没成」')
  assert.equal(brain.status().tools.image.configured, false)

  brain.config.imageApiEndpoint = 'https://api.example.com/v1'
  brain.config.imageModel = 'dall-e'
  assert.equal(await approve('一只猫'), null, '缺密钥：仍不画')
  brain.saveSecret('image', 'sk-abcdefghijklmnop')
  assert.equal(brain.status().tools.image.configured, true)

  const calls = []
  const ok = async (url, opts) => { calls.push({ url, auth: opts.headers.authorization }); return { ok: true, json: async () => ({ data: [{ b64_json: pixel }] }) } }
  const p = await approve('一只猫', ok)
  assert.equal(brain.studio.image(p.id).bytes.toString('base64'), pixel)
  assert.equal(calls[0].url, 'https://api.example.com/v1/images/generations')
  assert.equal(calls[0].auth, 'Bearer sk-abcdefghijklmnop', '密钥只在发请求时用明文')
  assert.equal(brain.paintings.snapshot().count, 1)
  assert.equal(brain.self.expectAct('paint') > 0.5, true, '画成了：预期上升')
  assert.ok(brain.psyche.state().used.draw >= 1, '画画是她的一种做法')

  const bad = async () => ({ ok: false })
  const expBefore = brain.self.expectAct('paint')
  assert.equal(await approve('再画一张', bad), null, '配好了却画不出来：静默不画')
  assert.ok(brain.self.expectAct('paint') < expBefore, '记了一次没成：预期往下挪')
  assert.equal(brain.self.snapshot().agency[0].n, 2)
  assert.equal(brain.paintings.snapshot().count, 1, '没成不入画册')

  brain.config.imageEnabled = false
  assert.equal(await approve('关了开关', ok), null, '开关关了不画')
  rmSync(root, { recursive: true, force: true })
})

test('搜索：配了 Tavily 密钥 → 走 tavily；没配 → 用必应（连上了才算她试了；连不上不算没成）', async () => {
  const { root, brain } = freshBrain()
  const bing = router([['cn.bing.com', () => resp({ body: bingPage([{ title: '今天天气预报', url: 'https://w.example.com/', snippet: '今天天气晴' }]) })]])
  const free = await brain.search('今天天气', { fetchFn: bing, lookup: publicLookup })
  assert.equal(free.provider, 'free')
  assert.equal(free.engine, '必应')
  assert.equal(free.results.length, 1)
  assert.equal(brain.self.snapshot().agency.find((a) => a.name === 'search').hit, 1, '免费搜索也是真搜索：搜到了记成功')
  // 连不上（断网 / 被拦）：环境问题，不是她没搜到
  const offline = router([[/.*/, () => new Error('ENETUNREACH')]])
  const gone = await brain.search('今天天气', { fetchFn: offline, lookup: publicLookup })
  assert.deepEqual(gone.results, [])
  assert.equal(gone.reached, false)
  assert.equal(brain.self.snapshot().agency.find((a) => a.name === 'search').n, 1, '连不上不记「没成」')
  assert.match(brain.status().tools.search.lastError.message, /连不上搜索/, '面板看得到为什么')

  brain.saveSecret('search', 'tvly-abcdefghijklmnop')
  assert.equal(brain.status().tools.search.configured, true)
  const fetchFn = async (url, opts) => ({ ok: true, json: async () => ({ results: [{ title: 't', url: 'u', content: 'c' }] }) })
  const r = await brain.search('今天天气', { fetchFn })
  assert.equal(r.provider, 'tavily')
  assert.equal(r.results.length, 1)
  assert.ok(brain.psyche.state().used.web >= 1, '上网查是她的一种做法')
  assert.equal(brain.self.snapshot().agency.find((a) => a.name === 'search').hit, 2, '必应那次 + 这次 Tavily，都搜到了')

  // Tavily 连上了但没结果、必应也给不出相关的：连上了却一无所获，记一次没成
  const none = await brain.search('冷门', { fetchFn: router([['tavily', () => resp({ json: { results: [] } })], ['cn.bing.com', () => resp({ body: bingPage([{ title: '完全无关的页面', url: 'https://x.example.com/', snippet: '无关' }]) })], ['m.so.com', () => resp({ body: '<html></html>' })]]), lookup: publicLookup })
  assert.equal(none.results.length, 0)
  assert.equal(brain.self.snapshot().agency.find((a) => a.name === 'search').n, 3, '连上了却一无所获：记一次没成（共 3 次：必应 / Tavily / 这次）')

  brain.config.searchApiEndpoint = 'https://search.example.com/q'
  let seen = null
  const mismatched=await brain.search('x',{fetchFn:async url=>{seen=url}})
  assert.equal(mismatched.reached,false)
  assert.equal(seen,null)
  brain.saveSecret('search','fixture-custom-search')
  // 第一个请求是 Tavily（配了自己的端点）；它没结果之后才会去试必应 / 360，所以只看第一个
  await brain.search('x', { lookup: publicLookup, fetchFn: async (url) => { seen = seen ?? url; return { ok: true, json: async () => ({ results: [] }) } } })
  assert.equal(seen, 'https://search.example.com/q', '可独立配置端点')
  rmSync(root, { recursive: true, force: true })
})

test('view()：本子和画册只给最近几条的摘要，图片数据（b64）不进推送帧', () => {
  const { root, brain } = freshBrain()
  for (let i = 0; i < 9; i++) brain.notebook.write(`第${i}篇：${'字'.repeat(200)}`, { title: `标题${i}` })
  brain.paintings.add({ prompt: '海边', url: 'https://img.example.com/a.png' })
  brain.paintings.add({ prompt: '花园', b64: 'A'.repeat(500000) })
  const v = brain.view()
  assert.equal(v.notebook.count, 9)
  assert.equal(v.notebook.recent.length, 6)
  assert.ok(v.notebook.recent.every((p) => p.preview.length <= 80 && !('text' in p)), '只给开头，不给全文')
  assert.equal(v.paintings.count, 2)
  assert.equal(v.paintings.recent[0].prompt, '花园', '最近的在前')
  assert.equal(v.paintings.recent[0].hasImage, true)
  assert.equal(v.paintings.recent[0].url, null)
  assert.ok(!JSON.stringify(v).includes('AAAAAAAAAA'), 'b64 不进推送帧')
  assert.ok(JSON.stringify(v).length < 20000, `推送帧很小：${JSON.stringify(v).length}`)
  assert.ok(!JSON.stringify(brain.status()).includes('AAAAAAAAAA'), '完整 status() 也不带图片本身了（图在盘上，要看用 paintings.image(id)）')
  assert.equal(brain.paintings.image(brain.paintings.list()[1].id).b64.length, 500000, '要看图按需取')
  assert.ok('tools' in v && 'image' in v.tools && 'search' in v.tools)
  rmSync(root, { recursive: true, force: true })
})
