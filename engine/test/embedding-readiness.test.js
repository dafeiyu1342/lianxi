// 仅使用独立临时库和受控编码器。虚拟时钟覆盖慢机加载，不放宽真实收件、预取或推理时限。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate as drain } from 'node:timers/promises'
import { boot } from '../src/index.js'
import * as configModule from '../src/core/config.js'
import { createEmbedder, MEANING, modelEnv } from '../src/memory/embed.js'
import { EngineHost } from '../../panel/src/engine.js'

const encode = async texts => ({ tolist: () => texts.map(() => [1, 0]) })
const nextModel = 'Xenova/bge-small-zh-v1.5'
function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'embed-ready-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'data')
}
function weight(dir, name = MEANING.model) {
  const onnx = join(dir, name, 'onnx')
  mkdirSync(onnx, { recursive: true })
  writeFileSync(join(onnx, 'model_int8.onnx'), 'stub')
}
function start(t, dataRoot, embedLoad, patch = {}) {
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false, modelJudgeEnabled: false, chatAutoConnect: false, speakEnabled: false,
    sleepEnabled: false, backupEnabled: false, museEnabled: false, embedMode: 'local', ...patch,
  }))
  const network = () => assert.fail('unexpected request')
  const running = boot({ dataRoot, embedLoad, chatFetch: network, embedFetch: network })
  t.after(running.stop)
  const host = new EngineHost({ dataRoot })
  host.brain = running.brain
  host.configModule = configModule
  return { brain: running.brain, set: patch => host.saveConfig(patch, { actor:'owner' }) }
}

test('只预热当前型号的本地权重，库内优先，没有文件、关闭或云端时不触发', async t => {
  for (const layout of ['inner', 'sibling', 'both', 'other', 'partial', 'empty', 'off', 'disabled', 'cloud']) {
    const root = directory(t), inner = join(root, 'models'), sibling = root + '.models'
    if (layout === 'partial') mkdirSync(join(inner, MEANING.model), { recursive:true })
    if (['inner', 'both'].includes(layout)) weight(inner)
    if (['sibling', 'both', 'partial', 'off', 'disabled', 'cloud'].includes(layout)) weight(sibling)
    if (layout === 'other') weight(inner, nextModel)
    if (layout === 'empty') mkdirSync(sibling)
    const patch = layout === 'disabled' ? { engineEnabled:false } : ['off','cloud'].includes(layout) ? { embedMode:layout } : {}
    let loaded = 0, inferred = 0
    const { brain } = start(t, root, async () => { loaded++; return async texts => { inferred++; return encode(texts) } }, patch)
    await drain()
    const available = ['inner','sibling','both','partial'].includes(layout)
    assert.equal(loaded, Number(available), layout)
    assert.equal(brain.status().embed.local.ready, available, layout)
    if (available) assert.equal(modelEnv(root, MEANING.model).localModelPath,
      ['inner','both'].includes(layout) ? inner : sibling, layout)
    assert.equal(inferred, 0)
  }
})

test('关闭引擎时立即退出本地预热的等待，不把整段启动时限留给已关闭实例',async t=>{
  const root=directory(t),gate=Promise.withResolvers()
  weight(join(root,'models'))
  const {brain}=start(t,root,()=>gate.promise)
  const pending=brain.embedder.ready()
  brain.studio.close()
  const result=await Promise.race([pending,drain().then(()=>'pending')])
  gate.resolve(encode)
  await pending
  assert.equal(result,null)
})

test('首次冷启动 44 秒后仍可用，推理单独限制为 15 秒，晚结果不会留下向量', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] })
  const gate = Promise.withResolvers(), blocked = Promise.withResolvers()
  let calls = 0
  const e = createEmbedder({ load:async () => {
    calls++
    await gate.promise
    return texts => texts[0] === '慢推理' ? blocked.promise : encode(texts)
  } })
  const first = e.near('下雨')
  t.mock.timers.tick(44000)
  await drain()
  gate.resolve()
  assert.ok(await first instanceof Map)
  const job = e.index([{ id:'one', content:'慢推理' }])
  await drain()
  t.mock.timers.tick(15000)
  assert.equal(await job, 0)
  assert.equal(e.status().errorCode, 'timeout')
  assert.equal(e.status().ready, true)
  blocked.resolve(await encode(['晚结果']))
  await drain()
  assert.equal(e.status().vectors, 0)
  assert.ok(await e.near('换一句') instanceof Map)
  assert.equal(e.status().errorCode, null)
  assert.equal(calls, 1)
})

test('加载有独立上限，显式短时限仍含加载，超时后的真实加载成功可清错', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] })
  for (const options of [{ timeoutMs:40 }, {}]) {
    const gate = Promise.withResolvers()
    let calls = 0
    const e = createEmbedder({ ...options, load:async () => { calls++; return gate.promise } })
    const pending = e.near('下雨')
    const ready = e.ready()
    t.mock.timers.tick(options.timeoutMs ?? 90000)
    assert.equal(await pending, null)
    assert.equal(e.status().errorCode, 'timeout')
    gate.resolve(encode)
    await ready
    await drain()
    assert.equal(e.status().ready, true)
    assert.equal(e.status().errorCode, null)
    assert.ok(await e.near('下雨') instanceof Map)
    assert.equal(calls, 1)
  }
})

test('显式短时限不在初始化后重新计时，云端仍只有 15 秒', async t => {
  t.mock.timers.enable({ apis:['setTimeout'] })
  const loaded = Promise.withResolvers(), called = Promise.withResolvers()
  const e = createEmbedder({ timeoutMs:50, load:() => loaded.promise })
  const operation = e.embed(['首次查询'])
  t.mock.timers.tick(40)
  loaded.resolve(async () => { called.resolve();return new Promise(()=>{}) })
  await called.promise
  t.mock.timers.tick(10)
  assert.equal(await operation, null)
  assert.equal(e.status().errorCode, 'timeout')
  let count = 0
  const cloud = createEmbedder({ mode:'cloud', model:'synthetic', endpoint:'https://fixture.invalid/v1',
    getApiKey:()=>'fixture', fetchFn:async () => { count++;return new Promise(()=>{}) } })
  const query = cloud.near('云端模拟')
  t.mock.timers.tick(15000)
  assert.equal(await query, null)
  assert.equal(cloud.status().errorCode, 'timeout')
  assert.equal(count, 1)
})

test('加载失败不随每次查询重试，显式恢复仅启动一次', async () => {
  let attempts = 0
  const e = createEmbedder({ load:async () => {
    if (++attempts === 1) throw Error('synthetic failure')
    return encode
  } })
  for (let i=0;i<3;i++) assert.equal(await e.near('重试'+i), null)
  assert.equal(attempts, 1)
  assert.doesNotMatch(e.status().broken, /synthetic failure/)
  await Promise.all([e.ready({ retry:true }), e.ready({ retry:true })])
  assert.equal(attempts, 2)
  assert.equal(e.status().errorCode, null)
  assert.ok(await e.near('恢复') instanceof Map)
})

test('一个调用取消时，同题的其他调用可以继续，加载只发生一次', async () => {
  const gate = Promise.withResolvers(), controller = new AbortController()
  let calls = 0
  const e = createEmbedder({ load:async () => { calls++;return gate.promise } })
  const cancelled = e.near('同题', { signal:controller.signal })
  const live = e.near('同题')
  controller.abort()
  assert.equal(await cancelled, null)
  gate.resolve(encode)
  assert.ok(await live instanceof Map)
  assert.equal(calls, 1)
  assert.equal(e.status().errorCode, null)
})

for (const mode of ['local-model','off-on','disabled','cloud']) {
  test('切换后在途索引、已签发票据和迟到的旧查询均失效 '+mode, async t => {
    const gate = Promise.withResolvers()
    let hold = false, started = 0
    const {brain:b,set} = start(t, directory(t), async () => async texts => {
      if (hold) { started++;await gate.promise }
      return encode(texts)
    })
    const add = content => b.memory.add({session:'test',content:'[test] '+content,tags:['record:speech','origin:user']})
    const one = add('青花瓷书签'), two = add('红色杯子'), before = b.embedder
    assert.equal(await before.index([one]), 1)
    const ticket = {}
    assert.ok(await before.near('旧票', { prepare:ticket }))
    const form = {windowId:'test',message:'远处的海湾有什么？'}
    hold = true
    const query = b.cognition.prime(form.message,form)
    const indexing = before.index([two])
    await drain()
    assert.equal(started, 2)
    if (mode === 'local-model') set({embedLocalModel:nextModel})
    if (mode === 'off-on') { set({embedMode:'off'});set({embedMode:'local'}) }
    if (mode === 'disabled') { set({engineEnabled:false});set({engineEnabled:true}) }
    if (mode === 'cloud') set({embedMode:'cloud'})
    gate.resolve()
    assert.equal(await indexing, 0)
    await query
    assert.equal(before.status().vectors, 1)
    assert.equal(b.store.prepare('SELECT count(*) AS n FROM vectors WHERE node_id=?').get(two.id).n, 0)
    assert.equal(await before.near('旧票', {reuseOnly:true,reuse:ticket}), null)
    assert.equal(b.cognition.renderBrief(form), '')
  })
}

test('明确重新开启本地模式时，仅在当前型号权重存在时重试一次', async t => {
  const root = directory(t)
  let attempts = 0
  const {brain,set} = start(t, root, async () => {
    if (++attempts === 1) throw Error('missing')
    return encode
  })
  assert.equal(await brain.embedder.near('未安装'), null)
  set({embedMode:'off'})
  set({embedMode:'local'})
  await drain()
  assert.equal(attempts, 1)
  weight(root + '.models')
  set({embedFloor:.6})
  assert.equal(await brain.embedder.near('仍未重新开启'), null)
  assert.equal(attempts, 1)
  set({embedMode:'off'})
  set({embedMode:'local'})
  await drain()
  assert.equal(attempts, 2)
  assert.ok(await brain.embedder.near('重新开启') instanceof Map)
  assert.equal(attempts, 2)
})
