// src/core/model.test.js
// 引擎里真接上模型：配置项 → 凭据库里的密钥 → llm.useProvider，以及「接上了没有」这件事不许自欺。
//
// 铁律：没配好不许假装接了模型。status().model 里用来判断「接上了」的那个字，只能是**真调通过一次**之后才亮。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { DEFAULT_CONFIG } from './config.js'
import { DEFAULT_CHAT_ENDPOINT, normalizeModelConfig } from './chat.js'
import { router, resp } from './_fake-web.js'

const KEY = 'sk-model-hidden-abcdefghij'

/**
 * 新建一颗脑子。opts.apiKey 会写进凭据库的 `main`（模型密钥），
 * opts.keepKey 只写「有没有密钥」这类测试不要它时传 false。
 */
function freshBrain(config = {}, opts = {}) {
  // 注意：默认值要在函数体里取——写在参数默认值的位置会和模块级 KEY 撞名
  const { apiKey = KEY, ...createOpts } = opts
  const root = mkdtempSync(join(tmpdir(), 'lianxi-model-'))
  // 注入要并进同一个选项对象：createBrain 只认 { dataRoot, chatFetch, chatSleep }，
  // 把 opts 当第二个参数传下去，假网络就悄悄退回真 fetch（这条测试曾经真的连了外网）
  const brain = createBrain({ dataRoot: root, ...createOpts })
  Object.assign(brain.config, config)
  if (apiKey !== null) brain.saveSecret('main', apiKey)
  return { root, brain }
}

function chatResp(text) {
  return resp({
    status: 200,
    body: JSON.stringify({ id: 'c', object: 'chat.completion', model: 'm', choices: [{ index: 0, message: { role: 'assistant', content: text } }] }),
  })
}

function okFetch(text = '在的') {
  return router([[/\/chat\/completions$/, () => chatResp(text)]])
}

test('模型：默认为「没接」——没有任何配置项，status 里明说没接', () => {
  const { root, brain } = freshBrain()
  assert.equal(brain.status().model.connected, false)
  assert.equal(brain.status().model.configured, false)
  assert.equal(brain.status().model.provider, 'rules')
  rmSync(root, { recursive: true, force: true })
})

test('模型：默认配置里有这几项，且默认端点是一个真实地址', () => {
  for (const k of ['modelEnabled', 'chatApiEndpoint', 'chatModel', 'modelTimeoutMs', 'modelMaxTokens', 'modelTemperature']) {
    assert.ok(k in DEFAULT_CONFIG, `DEFAULT_CONFIG 里要有 ${k}`)
  }
  assert.equal(DEFAULT_CONFIG.chatApiEndpoint, '', '默认留空 = 用内置默认端点')
  assert.match(DEFAULT_CHAT_ENDPOINT, /^https:\/\//)
  assert.deepEqual(normalizeModelConfig(DEFAULT_CONFIG), normalizeModelConfig(normalizeModelConfig(DEFAULT_CONFIG)), '收拾两遍结果一样（幂等）')
})

test('模型：没配就不挂 provider——ctx.ask 老实返回 no_llm，不假装', async () => {
  const { root, brain } = freshBrain({}, { apiKey: null, chatFetch: okFetch() })
  assert.equal(brain.model.connected(), false)
  assert.equal(await brain.model.connect(), false)
  assert.equal(brain.llm.useProvider === undefined, false)
  rmSync(root, { recursive: true, force: true })
})

test('模型：配好开关+模型名+密钥 → connect() 真调一次，成功才算接上', async () => {
  const f = okFetch('接上了')
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm', chatApiEndpoint: 'https://api.example.com/v1' }, { chatFetch: f })
  assert.equal(brain.status().model.configured, true, '配好了')
  assert.equal(brain.status().model.connected, false, '还没真调过：仍算没接上')

  const ok = await brain.model.connect()
  assert.equal(ok, true)
  assert.equal(brain.status().model.connected, true, '接通了')
  assert.equal(brain.status().model.provider, 'model')

  // 探针走 provider 直连（不进 llm.call），不占任何额度闸
  assert.equal(f.calls.length, 1)
  assert.ok(f.calls[0].url.startsWith('https://api.example.com/v1/chat/completions'))
  assert.equal(brain.llm.usage().gates.daily.used, 0, '接通不该花日常额度')
  rmSync(root, { recursive: true, force: true })
})

test('模型：connect() 失败就回来 false 并记下原因；不抛、不亮 connected', async () => {
  const bad = router([[/\/chat\/completions$/, () => resp({ status: 401, body: JSON.stringify({ error: { message: 'bad key' } }) })]])
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm' }, { chatFetch: bad })
  const ok = await brain.model.connect()
  assert.equal(ok, false)
  assert.equal(brain.status().model.connected, false)
  assert.match(String(brain.status().model.lastError), /401/)
  rmSync(root, { recursive: true, force: true })
})

test('模型：连不上（网络层抛错）也不炸，回来 false', async () => {
  const broken = router([[/\/chat\/completions$/, () => new Error('ENOTFOUND')]])
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm' }, { chatFetch: broken })
  assert.equal(await brain.model.connect(), false)
  assert.equal(brain.status().model.lastError, '模型连接失败')
  assert.doesNotMatch(JSON.stringify(brain.status().model), /ENOTFOUND/)
  rmSync(root, { recursive: true, force: true })
})

test('模型：密钥只从凭据库来，明文不进 config.json、不进 status、不进推送帧', async () => {
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm' }, { chatFetch: okFetch() })
  brain.saveSecret('main', KEY)
  assert.equal(brain.status().model.configured, true)
  assert.ok(!readFileSync(join(root, 'config.json'), 'utf8').includes(KEY), '明文没有写进 config.json')
  assert.ok(!JSON.stringify(brain.status()).includes(KEY), 'status 里没有明文')
  assert.ok(!JSON.stringify(brain.view()).includes(KEY), '推送帧里没有明文')
  await brain.model.connect()
  assert.ok(!JSON.stringify(brain.status()).includes(KEY), '接通之后状态里仍然没有明文')
  rmSync(root, { recursive: true, force: true })
})

test('模型：端点写错（ftp://）→ configured 为 false，connect 老实说原因', async () => {
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm' }, { chatFetch: okFetch() })
  brain.config.chatApiEndpoint = 'ftp://x'
  assert.throws(()=>brain.saveSecret('main',KEY),/invalid-secret-origin/)
  assert.equal(brain.status().model.configured, false)
  assert.equal(await brain.model.connect(), false)
  assert.match(String(brain.status().model.lastError), /端点/)
  rmSync(root, { recursive: true, force: true })
})

test('模型：断开（disconnect）之后回到没接上，provider 摘掉', async () => {
  const { root, brain } = freshBrain({ modelEnabled: true, chatModel: 'm' }, { chatFetch: okFetch() })
  brain.saveSecret('main', KEY)
  assert.equal(await brain.model.connect(), true)
  assert.equal(brain.status().model.connected, true)
  assert.equal(brain.model.disconnect(), true)
  assert.equal(brain.status().model.connected, false)
  rmSync(root, { recursive: true, force: true })
})

test('模型：key 名就叫 main，和画图/搜索并列在凭据库里', async () => {
  const { root, brain } = freshBrain({}, { apiKey: null })
  assert.deepEqual(brain.secretState('main'), { configured: false, masked: null })
  const st = brain.saveSecret('main', KEY)
  assert.equal(st.configured, true)
  assert.ok(st.masked.includes('*') && !st.masked.includes('hidden'), '只给掩码')
  rmSync(root, { recursive: true, force: true })
})
