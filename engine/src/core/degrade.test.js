// src/core/degrade.test.js
// P1 校验包 V6：降级不炸。
//
// 没模型、没画图/搜索 key、网络挂了、模型函数抛错、API 挂住不回——这些「不是正常路径」的情况，
// 引擎都要静默降级：不抛错、不把主循环拖住、不把「条件不具备」记成「她试了没成」。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { paint, search } from './tools.js'
import { router, resp, bingPage, publicLookup, fakeStudio, pixel } from './_fake-web.js'

function freshBrain(now = Date.now) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-degrade-'))
  return { root, brain: createBrain({ dataRoot: root, now }) }
}
function configuredImage(brain) {
  brain.config.imageApiEndpoint = 'https://api.example.com/v1'
  brain.config.imageModel = 'dall-e'
  brain.saveSecret('image', 'sk-abcdefghijklmnop')
}
const never = () => new Promise(() => {})   // 永远不回的 API

test('V6 画图：配好了但网络抛错 / 非 200 / 返回空 / 返回坏 JSON → 都是 null，不抛，画册不增；记一次「没成」', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-degrade-'))
  const { brain, approve } = fakeStudio(root)
  try {
    configuredImage(brain)
    const cases = {
      网络抛错: async () => { throw new Error('ECONNRESET') },
      非200: async () => ({ ok: false, status: 500, json: async () => ({}) }),
      返回空: async () => ({ ok: true, json: async () => ({ data: [] }) }),
      坏JSON: async () => ({ ok: true, json: async () => { throw new SyntaxError('bad json') } }),
      没有url也没有b64: async () => ({ ok: true, json: async () => ({ data: [{}] }) }),
    }
    for (const [name, fetchFn] of Object.entries(cases)) {
      assert.equal(await approve('一只猫', fetchFn), null, name)
    }
    assert.equal(brain.paintings.snapshot().count, 0, '失败不进画册')
    const a = brain.self.snapshot().agency.find((x) => x.name === 'paint')
    assert.equal(a.n, 5, '配好了却画不出来：每次都记一次试过')
    assert.equal(a.hit, 0, '……而且都是没成的（能动感）')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('V6 搜索：Tavily 网络抛错 / 非 200 → 不抛，退到必应；必应也连不上 → 空结果，不记「没成」', async () => {
  const { root, brain } = freshBrain()
  try {
    brain.config.searchProvider = 'tavily'
    brain.saveSecret('search', 'tvly-abcdefghijklmnop')
    const bingOk = ['cn.bing.com', () => resp({ body: bingPage([{ title: '今天天气预报', url: 'https://w.example.com/', snippet: '今天天气晴' }]) })]
    for (const tavily of [() => new Error('ENOTFOUND'), () => resp({ status: 429, json: { detail: { error: 'rate limit' } } })]) {
      const r = await brain.search('今天天气', { fetchFn: router([['tavily', tavily], bingOk]), lookup: publicLookup })
      assert.equal(r.provider, 'free', 'Tavily 不行，退到免费的')
      assert.equal(r.engine, '必应')
      assert.equal(r.results.length, 1)
      assert.ok(r.skipped.some((x) => /Tavily/.test(x)), '为什么没用 Tavily 记在 skipped 里')
    }
    // 全都连不上
    const dead = await brain.search('今天天气', { fetchFn: router([[/.*/, () => new Error('ENETUNREACH')]]), lookup: publicLookup })
    assert.deepEqual(dead.results, [])
    assert.equal(dead.reached, false)
    assert.equal(brain.self.snapshot().agency.find((x) => x.name === 'search').n, 2, '只有连上了的两次记了试；连不上的那次不记')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('V6 超时：画图 / 搜索的 API 挂住不回，也要在 timeoutMs 内放弃，不拖住调用方', async () => {
  const t0 = Date.now()
  assert.equal(await paint({ baseUrl: 'https://x/v1', model: 'm', apiKey: 'k' }, '猫', { fetchFn: never, timeoutMs: 50 }), null)
  const r = await search({ provider: 'tavily', apiKey: 'k' }, '猫', { fetchFn: never, timeoutMs: 50, lookup: publicLookup })
  assert.deepEqual(r.results, [])
  assert.equal(r.provider, 'free')
  assert.equal(r.reached, false, '挂住的 API 没有连上')
  assert.ok(Date.now() - t0 < 2000, '挂住的 API 不能把调用拖住')
})

test('V6 没有模型：收话 / 浮现 / 走神 / 回想 / 走一遍时间 / 睡一觉，全都不抛，状态没有 NaN', async () => {
  // 用本地正午推进一分钟。凌晨 4 点的心跳会先触发自动整理，与下方手动整理重叠。
  let at = new Date(2026, 11, 10, 12).getTime()
  const { root, brain } = freshBrain(() => at)
  try {
    brain.tunnel.plant('我喜欢吃鱼', { id: 'a', emotion: { name: '喜', value: 0.6 } })
    brain.tunnel.plant('鱼汤很好喝', { id: 'b' })
    await brain.receive({ windowId: 'A', payload: '今天想吃鱼，有点难过' })   // 没传 related/meaning：只有字面起点
    brain.hear('鱼汤')
    brain.drift()
    at += 60e3
    await brain.tickAll()
    assert.equal(brain.clock.snapshot().asleep, false, '手动整理前没有自动入睡')
    const slept = await brain.sleepCycle()                                    // 不传 llm / reframe
    assert.ok(slept.reappraised, '无模型时也应完成整理并返回重评统计')
    assert.equal(slept.reappraised.reframed, 0, '没有模型：重评不造看法')
    assert.ok(typeof slept.reappraised.waiting === 'number', '只报有几件在等')
    const json = JSON.stringify(brain.status())
    assert.ok(!/NaN|Infinity/.test(json), '状态里没有 NaN / Infinity')
    JSON.stringify(brain.view ? brain.view() : {})
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('V6 模型函数抛错 / 返回垃圾：复述退回要旨、重评不写，睡一觉照样完成', async () => {
  const { root, brain } = freshBrain()
  try {
    brain.tunnel.plant('她说我今天做错了事', { id: 'a', emotion: { name: '悲', value: 0.7 } })
    await brain.receive({ windowId: 'A', payload: '别难过' })
    for (const [llm, reframe] of [
      [async () => { throw new Error('model down') }, async () => { throw new Error('model down') }],
      [async () => 42, async () => 'not an array'],
      [async () => null, async () => null],
    ]) {
      const r = await brain.sleepCycle({ llm, reframe })
      assert.ok(r.offline, '整理照常走完')
      assert.equal(r.reappraised.reframed, 0, '垃圾返回不算看法')
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('画册重启后还在：画一张 → 重启（全新大脑同一个 dataRoot）→ 画册里还有，面板摘要里也有', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-degrade-'))
  const { brain, approve } = fakeStudio(root)
  try {
    configuredImage(brain)
    const ok = async () => ({ ok: true, json: async () => ({ data: [{ b64_json: pixel }] }) })
    const p = await approve('一只猫', ok)
    assert.ok(p)
    const again = createBrain({ dataRoot: root })
    assert.equal(again.paintings.snapshot().count, 1)
    assert.equal(again.studio.image(p.id).bytes.toString('base64'), pixel)
    assert.equal(again.status({ compact: true }).paintings.count, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('睡一觉会让做法的预期按时间淡化（接线）：sleepCycle 返回 consequenceFade，起点进快照', async () => {
  const { root, brain } = freshBrain()
  try {
    const r = await brain.sleepCycle()
    assert.deepEqual(r.consequenceFade, { days: 0, faded: 0 }, '第一觉只记起点')
    assert.equal(typeof brain.consequence.state().fadedAt, 'number')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
