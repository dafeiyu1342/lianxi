// src/core/chat.test.js
// 真实模型接入：OpenAI 兼容的 /chat/completions 客户端 + 把它挂进 createLLM。
//
// 全部用假网络（_fake-web.js），**不连真 API**。要证明的是：
// 请求按文档发、响应按文档解、四种失败（连不上 / 401 / 超时 / 返回不是 JSON）都不炸且说得出原因，
// 配好了才挂上去（没配 = 退回哑巴实现，不许假装接了模型）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createChatProvider, isModelReady, normalizeModelConfig, DEFAULT_CHAT_ENDPOINT, chatComplete } from './chat.js'
import { createLLM } from './llm.js'
import { router, resp } from './_fake-web.js'

const ENDPOINT = DEFAULT_CHAT_ENDPOINT
const KEY = 'sk-test-1234567890'
const MODEL = 'test-model'

/**
 * 一份像样的 OpenAI 兼容回复。
 * 注意 body 走 `body:`（字符串），不走 `json:`：假 Response 的 text() 只认 body，
 * 而客户端是先读文本再解析的（真网关故障时会回 HTML，直接 .json() 看不出所以然）。
 */
function chatJson(obj, status = 200) {
  return resp({ status, body: JSON.stringify(obj) })
}

function chatResp(text = '好的') {
  return chatJson({ id: 'cmpl-1', object: 'chat.completion', created: 1, model: MODEL, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] })
}

const CFG = { enabled: true, chatApiEndpoint: '', chatModel: MODEL }
const noSleep = async () => {}

test('模型：端点默认值是一个 http(s) 地址；留空就用它', async () => {
  assert.match(DEFAULT_CHAT_ENDPOINT, /^https:\/\/[^\s]+$/)
  const f = router([[DEFAULT_CHAT_ENDPOINT, () => chatResp('在')]])
  const r = await chatComplete({ ...CFG, apiKey: KEY }, '你好', { fetchFn: f, sleep: noSleep })
  assert.equal(r.ok, true)
  assert.equal(r.text, '在')
  assert.ok(f.calls[0].url.startsWith(DEFAULT_CHAT_ENDPOINT), '留空时走默认端点')
})

test('模型：请求按 OpenAI 兼容格式发（POST /chat/completions、bearer、model、messages）', async () => {
  const f = router([[/\/chat\/completions$/, () => chatResp('嗯')]])
  await chatComplete({ ...CFG, apiKey: KEY }, '今天有点累', { fetchFn: f, sleep: noSleep })
  const [call] = f.calls
  assert.equal(call.init.method, 'POST')
  assert.equal(call.init.headers.authorization, `Bearer ${KEY}`)
  assert.match(call.init.headers['content-type'], /application\/json/)
  const body = JSON.parse(call.init.body)
  assert.equal(body.model, MODEL)
  assert.ok(Array.isArray(body.messages) && body.messages.length >= 1)
  assert.equal(body.messages[body.messages.length - 1].role, 'user')
  assert.equal(body.messages[body.messages.length - 1].content, '今天有点累')
  assert.equal(body.stream, undefined, '不要求流式（流式在这条线路上不稳）')
})

test('模型：temperature 默认不发（claude-sonnet-5.5 弃用了它，发了 400）；显式给了才发', async () => {
  const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
  // 默认（null）：请求体里没有 temperature 字段
  await chatComplete({ ...CFG, apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
  assert.equal('temperature' in JSON.parse(f.calls[0].init.body), false, '默认不往请求体塞 temperature')

  // 显式给了数字：才发
  await chatComplete({ ...CFG, modelTemperature: 0.3, apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
  const body = JSON.parse(f.calls[1].init.body)
  assert.equal(body.temperature, 0.3)
})

test('模型：自定义端点拼上 /chat/completions；尾部斜杠不拼出双斜杠', async () => {
  const f = router([['https://api.example.com/v1/chat/completions', () => chatResp('好')]])
  const r = await chatComplete({ ...CFG, chatApiEndpoint: 'https://api.example.com/v1/', apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
  assert.equal(r.ok, true)
  assert.equal(f.calls.length, 1)
})

test('模型：system 提示词可带可不带', async () => {
  const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
  await chatComplete({ ...CFG, apiKey: KEY, system: '你是鲢汐' }, 'x', { fetchFn: f, sleep: noSleep })
  const body = JSON.parse(f.calls[0].init.body)
  assert.equal(body.messages[0].role, 'system')
  assert.equal(body.messages[0].content, '你是鲢汐')
})

test('模型：401 → ok:false，原因说得出是认证（不吞成「空回复」）', async () => {
  const f = router([[/\/chat\/completions$/, () => chatJson({ error: { message: 'invalid api key' } }, 401)]])
  const r = await chatComplete({ ...CFG, apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
  assert.equal(r.ok, false)
  assert.match(r.reason, /401/)
  assert.equal(r.text, undefined)
})

test('模型：429 / 500 也是 ok:false，并带上状态码', async () => {
  for (const status of [429, 500]) {
    const f = router([[/\/chat\/completions$/, () => chatJson({ error: { message: 'nope' } }, status)]])
    const r = await chatComplete({ ...CFG, apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
    assert.equal(r.ok, false)
    assert.match(r.reason, new RegExp(String(status)))
  }
})

test('模型：连不上（fetch 抛错）→ ok:false，不把异常抛给调用方', async () => {
  const f = router([[/\/chat\/completions$/, () => new Error('other side closed')]])
  const r = await chatComplete({ ...CFG, apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
  assert.equal(r.ok, false)
  assert.equal(r.errorCode, 'network')
  assert.doesNotMatch(r.reason, /other side closed/)
})

test('模型：超时 → ok:false（reason 说超时），不会一直挂着', async () => {
  // 永不返回的 fetch：传输层必须如期结束等待
  const hanging = async () => new Promise(() => {})
  const r = await chatComplete({ ...CFG, apiKey: KEY }, 'x', { fetchFn: hanging, sleep: noSleep, timeoutMs: 30 })
  assert.equal(r.ok, false)
  assert.match(r.reason, /超时/)
})

test('模型：返回不是 JSON / 没有 choices / 内容为空 → ok:false，原因能说清', async () => {
  const cases = [
    ['不是 JSON', () => resp({ status: 200, body: '<html>502 Bad Gateway</html>' })],
    ['没有 choices', () => chatJson({ object: 'chat.completion' })],
    ['内容为空', () => chatResp('')],
  ]
  for (const [label, handler] of cases) {
    const f = router([[/\/chat\/completions$/, handler]])
    const r = await chatComplete({ ...CFG, apiKey: KEY }, 'x', { fetchFn: f, sleep: noSleep })
    assert.equal(r.ok, false, label)
    assert.ok(typeof r.reason === 'string' && r.reason.length > 0, label)
  }
})

test('模型：请求体里不含密钥明文以外的敏感信息（messages 只有我们放进去的）', async () => {
  const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
  await chatComplete({ ...CFG, apiKey: KEY, system: 'sys' }, 'u', { fetchFn: f, sleep: noSleep })
  const body = JSON.parse(f.calls[0].init.body)
  assert.equal(body.messages.length, 2)
})

test('模型：normalizeModelConfig 收坏值（负数超时 / 非布尔开关 / 不认识的键丢掉）', () => {
  const c = normalizeModelConfig({ modelEnabled: 'yes', modelTimeoutMs: -5, modelMaxTokens: 1.7, modelTemperature: 9, chatModel: 'm', junk: 1 })
  assert.equal(c.modelEnabled, true, '不认识的布尔回退默认（默认开）')
  assert.equal(c.modelTimeoutMs, 60000, '负数回退默认')
  assert.equal(c.modelMaxTokens, 16, '小数取整后夹到下限（16）')
  assert.equal(c.modelTemperature, 2, '温度夹到 0~2')
  assert.equal(c.junk, undefined, '未知字段丢掉')
})

test('模型：isModelReady——开关关 / 没密钥 / 没模型名，缺一样都不算接上', () => {
  assert.equal(isModelReady({ config: { ...CFG }, apiKey: KEY }), true)
  assert.equal(isModelReady({ config: { ...CFG, modelEnabled: false }, apiKey: KEY }), false)
  assert.equal(isModelReady({ config: { ...CFG }, apiKey: '' }), false)
  assert.equal(isModelReady({ config: { ...CFG, chatModel: '' }, apiKey: KEY }), false)
  assert.equal(isModelReady({ config: { ...CFG, chatApiEndpoint: 'ftp://x' }, apiKey: KEY }), false)
})

test('模型：createChatProvider 把提示词交给 provider；没配好就返回 null（退回哑巴实现）', async () => {
  assert.equal(createChatProvider({ config: { ...CFG, modelEnabled: false }, apiKey: KEY }), null)
  assert.equal(createChatProvider({ config: { ...CFG }, apiKey: '' }), null)

  const f = router([[/\/chat\/completions$/, () => chatResp('接上了')]])
  const provider = createChatProvider({ config: { ...CFG, chatApiEndpoint: 'https://api.example.com/v1' }, apiKey: KEY, fetchFn: f, sleep: noSleep })
  assert.equal(typeof provider, 'function')
  const text = await provider('在吗', { purpose: 'chat', gate: 'daily' })
  assert.equal(text, '接上了')
})

test('模型：provider 调不通就抛（让 llm.call 走它自己的失败路径，不吞成空字符串）', async () => {
  const f = router([[/\/chat\/completions$/, () => chatJson({ error: { message: 'bad key' } }, 401)]])
  const provider = createChatProvider({ config: { ...CFG }, apiKey: KEY, fetchFn: f, sleep: noSleep })
  await assert.rejects(() => provider('x', {}), /401/)
})

test('模型：挂进 createLLM 之后，哑巴占位不再出现，走的是真 provider', async () => {
  const f = router([[/\/chat\/completions$/, () => chatResp('真回复')]])
  const llm = createLLM({ limits: { daily: 0, sleep: 0 } })
  const before = await llm.call('x')
  assert.match(before.text, /LLM占位/, '挂之前是占位')

  const connected = llm.useProvider(createChatProvider({ config: { ...CFG }, apiKey: KEY, fetchFn: f, sleep: noSleep }))
  assert.equal(connected, true)
  const after = await llm.call('x')
  assert.equal(after.ok, true)
  assert.equal(after.text, '真回复')
})

test('模型：真实调用失败时 llm.call 回 ok:false（闸照记，不重复花）', async () => {
  const f = router([[/\/chat\/completions$/, () => chatJson({}, 500)]])
  const llm = createLLM({ limits: { daily: 5, sleep: 0 } })
  llm.useProvider(createChatProvider({ config: { ...CFG }, apiKey: KEY, fetchFn: f, sleep: noSleep }))
  const r = await llm.call('x')
  assert.equal(r.ok, false)
  assert.match(r.reason, /500/)
  assert.equal(llm.usage().gates.daily.used, 1, '失败也算一次调用（额度按「试了」算，防止死循环白刷）')
})
