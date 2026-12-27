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

test('模型：取消主动下调 max_tokens 与白名单/自愈；全模型保留 modelMaxTokens；includeMeta 透传 finishReason 与 truncated', async () => {
  const { createModel } = await import('./model.js')
  const f = router([[/\/chat\/completions$/, () => chatJson({
    id: 'c2', object: 'chat.completion', created: 1, model: 'deepseek-r1',
    choices: [{ index: 0, message: { role: 'assistant', content: '{"a":1' }, finish_reason: 'length' }],
  })]])
  const r = await chatComplete({ ...CFG, chatModel: 'deepseek-r1', modelMaxTokens: 1200, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 64 })
  assert.equal(r.ok, true)
  assert.equal(r.finishReason, 'length')
  assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1200, 'chatComplete 应始终使用 modelMaxTokens')

  const provider = createChatProvider({ config: { ...CFG, chatModel: 'deepseek-r1', modelMaxTokens: 1200 }, apiKey: KEY, fetchFn: f })
  assert.equal(typeof (await provider('x', { maxTokens: 64 })), 'string')
  assert.deepEqual(await provider('x', { includeMeta: true, maxTokens: 64 }), { text: '{"a":1', finishReason: 'length' })
  assert.equal(JSON.parse(f.calls[1].init.body).max_tokens, 1200, 'createChatProvider 应始终使用 modelMaxTokens')
  assert.equal(JSON.parse(f.calls[2].init.body).max_tokens, 1200)

  const llm = createLLM({ limits: { daily: 0, sleep: 0 } })
  llm.useProvider(provider)
  const lr = await llm.call('x', { maxTokens: 64, includeMeta: true })
  assert.equal(lr.ok, true)
  assert.equal(lr.finishReason, 'length')
  assert.equal(lr.truncated, true)
  assert.equal(JSON.parse(f.calls[3].init.body).max_tokens, 1200, 'llm.call 不得向下透传 maxTokens')

  const lrNoMeta = await llm.call('x')
  assert.equal(lrNoMeta.ok, true)
  assert.equal(lrNoMeta.finishReason, undefined)
  assert.equal(lrNoMeta.truncated, undefined)

  // 原先曾被白名单下调的快照、推理模型、滚动别名、未知新模型均完全尊重用户 modelMaxTokens
  for (const modelName of [
    'qwen3-4b-instruct-2507', 'qwen3-30b-a3b-instruct-2507', 'qwen3-235b-a22b-instruct-2507',
    'Qwen/Qwen3-4B-Instruct-2507', 'glm-4-flash-250414', 'glm-4-air-250414',
    'deepseek-ai/DeepSeek-V3-0324', 'deepseek/deepseek-chat-v3-0324',
    'Qwen3-4B-Q4_K_M', 'gpt-5', 'claude-opus-4-6', 'unknown-future-model-2027',
  ]) {
    const fDirect = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fDirect, maxTokens: 64 })
    assert.equal(JSON.parse(fDirect.calls[0].init.body).max_tokens, 1500, `chatComplete(${modelName}) 必须发送 modelMaxTokens`)

    const fProv = router([[/\/chat\/completions$/, () => chatResp('好')]])
    const prov = createChatProvider({ config: { ...CFG, chatModel: modelName, modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fProv })
    await prov('x', { maxTokens: 64 })
    assert.equal(JSON.parse(fProv.calls[0].init.body).max_tokens, 1500, `createChatProvider(${modelName}) 必须发送 modelMaxTokens`)
  }

  // model.connect 探针使用用户配置 modelMaxTokens
  const probeBodies = []
  const llmProbe = createLLM({ limits: { daily: 0, sleep: 0 } })
  const m = createModel({
    getConfig: () => ({ modelEnabled: true, chatModel: 'qwen3-4b-instruct-2507', chatApiEndpoint: 'https://api.example.com/v1', modelMaxTokens: 1024 }),
    getApiKey: () => KEY,
    llm: llmProbe,
    fetchFn: async (_u, init) => { probeBodies.push(JSON.parse(init.body)); return chatResp('在') },
  })
  assert.equal(await m.connect(), true)
  assert.equal(probeBodies[0].max_tokens, 1024)

  // 哑巴实现带 includeMeta 时返回 finishReason:null 与 truncated:false
  const dummyLlm = createLLM({ limits: { daily: 0, sleep: 0 } })
  const dMeta = await dummyLlm.call('x', { includeMeta: true })
  assert.equal(dMeta.finishReason, null)
  assert.equal(dMeta.truncated, false)
  const dPlain = await dummyLlm.call('x')
  assert.equal(dPlain.finishReason, undefined)
  assert.equal(dPlain.truncated, undefined)

  // 空文本 + LENGTH / max_output_tokens 经 llm.call(includeMeta:true) 返回 truncated:true
  for (const fr of ['LENGTH', 'max_output_tokens']) {
    const fEmpty = router([[/\/chat\/completions$/, () => chatJson({
      id: 'c3', object: 'chat.completion', created: 1, model: 'Qwen3-4B-Q4_K_M',
      choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: fr }],
    })]])
    const llmE = createLLM({ limits: { daily: 0, sleep: 0 } })
    llmE.useProvider(createChatProvider({ config: { ...CFG, chatModel: 'Qwen3-4B-Q4_K_M', modelMaxTokens: 800 }, apiKey: KEY, fetchFn: fEmpty }))
    const res = await llmE.call('x', { includeMeta: true })
    assert.equal(res.ok, false)
    assert.equal(res.errorCode, 'bad_response')
    assert.equal(res.truncated, true, `finish_reason=${fr} 应标 truncated`)
    assert.equal(res.finishReason, fr.toLowerCase())

    const resNoMeta = await llmE.call('x')
    assert.equal(resNoMeta.ok, false)
    assert.equal(resNoMeta.truncated, undefined)
  }

  // 账单矛盾的空文本 length 不误标 truncated
  const fBadTotal = router([[/\/chat\/completions$/, () => chatJson({
    id: 'h3', object: 'chat.completion', created: 1, model: 'qwen3-4b-instruct-2507',
    choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 99 },
  })]])
  const llmBt = createLLM({ limits: { daily: 0, sleep: 0 } })
  llmBt.useProvider(createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fBadTotal }))
  const rbt = await llmBt.call('x', { includeMeta: true })
  assert.equal(rbt.ok, false)
  assert.equal(rbt.errorCode, 'bad_response')
  assert.equal(rbt.truncated, undefined, '账单矛盾响应不得误标 truncated')

  // choice.finish_reason 空串不得遮蔽顶层 stop_reason:max_tokens
  const fStopReason = router([[/\/chat\/completions$/, () => chatJson({
    id: 'h4', object: 'chat.completion', created: 1, model: 'qwen3-4b-instruct-2507',
    stop_reason: 'max_tokens',
    choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: '' }],
  })]])
  const llmSr = createLLM({ limits: { daily: 0, sleep: 0 } })
  llmSr.useProvider(createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fStopReason }))
  const rsr = await llmSr.call('x', { includeMeta: true })
  assert.equal(rsr.ok, false)
  assert.equal(rsr.truncated, true, '空 finish_reason 不得遮蔽顶层 stop_reason')
  assert.equal(rsr.finishReason, 'max_tokens')
})
