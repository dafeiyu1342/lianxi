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

test('模型：chatComplete 透传 finishReason；createChatProvider 默认 string、includeMeta 返回元数据；llm.call 暴露 truncated；推理模型忽略下调 maxTokens', async () => {
  const f = router([[/\/chat\/completions$/, () => chatJson({
    id: 'c2', object: 'chat.completion', created: 1, model: 'deepseek-r1',
    choices: [{ index: 0, message: { role: 'assistant', content: '{"a":1' }, finish_reason: 'length' }],
  })]])
  const r = await chatComplete({ ...CFG, chatModel: 'deepseek-r1', modelMaxTokens: 1200, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 64 })
  assert.equal(r.ok, true)
  assert.equal(r.finishReason, 'length')
  assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1200, '推理模型应忽略调用点下调封顶，直接用 modelMaxTokens')

  const provider = createChatProvider({ config: { ...CFG, chatModel: 'deepseek-r1', modelMaxTokens: 1200 }, apiKey: KEY, fetchFn: f })
  assert.equal(typeof (await provider('x', { maxTokens: 64 })), 'string')
  assert.deepEqual(await provider('x', { includeMeta: true, maxTokens: 64 }), { text: '{"a":1', finishReason: 'length' })

  const llm = createLLM({ limits: { daily: 0, sleep: 0 } })
  llm.useProvider(provider)
  const lr = await llm.call('x', { maxTokens: 64, includeMeta: true })
  assert.equal(lr.ok, true)
  assert.equal(lr.finishReason, 'length')
  assert.equal(lr.truncated, true)
})

test('模型：Round 3 推理模型家族（含 Qwen3-4B-Q4_K_M）忽略下调 maxTokens；探针不传 32 封顶；空截断识别为 TRUNCATED', async () => {
  const { createModel } = await import('./model.js')
  for (const modelName of ['Qwen3-4B-Q4_K_M', 'gpt-5', 'gemini-2.5-flash', 'glm-z1-air', 'o3-mini', 'qvq-72b', 'ernie-x1', 'hunyuan-t1', 'minimax-m1', 'grok-3-mini', 'magistral-medium']) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 64 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1500, `${modelName} 不应被下调 maxTokens`)
  }
  const fNorm = router([[/\/chat\/completions$/, () => chatResp('好')]])
  await chatComplete({ ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fNorm, maxTokens: 192 })
  assert.equal(JSON.parse(fNorm.calls[0].init.body).max_tokens, 192, '不可变非推理快照仍按调用点封顶')

  // model.connect 探针不再传 maxTokens: 32，应直接使用用户配置 modelMaxTokens
  const probeBodies = []
  const llmProbe = createLLM({ limits: { daily: 0, sleep: 0 } })
  const m = createModel({
    getConfig: () => ({ modelEnabled: true, chatModel: 'Qwen3-4B-Q4_K_M', chatApiEndpoint: 'https://api.example.com/v1', modelMaxTokens: 1024 }),
    getApiKey: () => KEY,
    llm: llmProbe,
    fetchFn: async (_u, init) => { probeBodies.push(JSON.parse(init.body)); return chatResp('在') },
  })
  assert.equal(await m.connect(), true)
  assert.equal(probeBodies[0].max_tokens, 1024, '连接探针须使用用户配置的 modelMaxTokens')

  // 空文本 + LENGTH / max_output_tokens 经 llm.call(includeMeta:true) 返回 truncated:true
  for (const fr of ['LENGTH', 'max_output_tokens']) {
    const fEmpty = router([[/\/chat\/completions$/, () => chatJson({
      id: 'c3', object: 'chat.completion', created: 1, model: 'Qwen3-4B-Q4_K_M',
      choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: fr }],
    })]])
    const llm = createLLM({ limits: { daily: 0, sleep: 0 } })
    llm.useProvider(createChatProvider({ config: { ...CFG, chatModel: 'Qwen3-4B-Q4_K_M', modelMaxTokens: 800 }, apiKey: KEY, fetchFn: fEmpty }))
    const res = await llm.call('x', { includeMeta: true })
    assert.equal(res.ok, false)
    assert.equal(res.errorCode, 'bad_response')
    assert.equal(res.truncated, true, `finish_reason=${fr} 应标 truncated`)
    assert.equal(res.finishReason, fr.toLowerCase())

    const resNoMeta = await llm.call('x')
    assert.equal(resNoMeta.ok, false)
    assert.equal(resNoMeta.truncated, undefined)
  }

  // Round 5：补齐 9 个常见推理/混合思考模型名，且非推理模型仍按调用点封顶
  for (const modelName of [
    'deepseek-r1t-chimera', 'qwen30b', 'qwen35-4b', 'gemini-3-pro',
    'glm-4.5', 'glm-4.6', 'minimax-m2', 'grok-4', 'claude-3-7-sonnet-20250219',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1500, `${modelName} 不应被下调 maxTokens`)
  }
  for (const modelName of ['qwen3-4b-instruct-2507', 'glm-4-flash-250414', 'glm-4-air-250414']) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 192, `${modelName} 仍应按调用点封顶`)
  }

  // Round 6：补齐 16 个推理/混合思考模型（含 claude-<tier>-4-* 倒置命名）与非推理变体排除
  for (const modelName of [
    'deepseek-r1t2-chimera', 'qwen3max', 'qwen-3.5',
    'claude-opus-4-6', 'claude-sonnet-4-20250514', 'claude-opus-4-20250514',
    'claude-haiku-4-5-20251001', 'claude-sonnet-4-5', 'claude-opus-4.1',
    'glm-4.7', 'glm-4.7-flash', 'glm-5', 'kimi-k2.5', 'kimi-k2-5',
    'o3mini', 'sonar-deep-research',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1500, `${modelName} 不应被下调 maxTokens`)
  }
  for (const modelName of ['qwen3-30b-a3b-instruct-2507', 'qwen3-235b-a22b-instruct-2507', 'Qwen/Qwen3-4B-Instruct-2507', 'Qwen/Qwen3-30B-A3B-Instruct-2507', 'Qwen/Qwen3-235B-A22B-Instruct-2507', 'glm-4-flash-250414', 'glm-4-air-250414']) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 192, `${modelName} 不可变非推理快照应按调用点封顶`)
  }

  // Round 7：显式推理模型不被 instruct 误排 + 补齐 14 个 2025-2026 推理模型
  for (const modelName of [
    'deepseek-r1-instruct', 'deepseek-r1-distill-qwen-7b-instruct',
    'qwen3-thinking-instruct', 'qwq-32b-instruct', 'glm-4.5-instruct', 'qwen3-235b-a22b-thinking-instruct',
    'glm-4-5', 'glm-4-6', 'glm-4-7', 'gpt-oss-120b', 'gpt-oss-20b',
    'deepseek-v3.1', 'deepseek-v3.2', 'deepseek-v3.1-terminus',
    'doubao-seed-1-6', 'doubao-seed-1-8', 'doubao-seed-2-0', 'seed-1.6', 'kimi-k1.5', 'kimi-k1-5', 'step-3', 'exaone-deep',
    'glm-4.5v', 'glm-4.6v', 'glm-4.6v-flash', 'glm-4.7v', 'glm-4-5v', 'glm-4-6v',
    'mimo-v2-flash', 'mimo-v2-pro', 'llama-3.3-nemotron-super-49b-v1.5', 'nvidia/llama-3.1-nemotron-ultra-253b-v1',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1500, `${modelName} 不应被下调 maxTokens`)
  }

  // Round 10：反转为仅对明确已知的纯非推理模型下调 maxTokens，未知/新推理/衍生模型保守保留 modelMaxTokens
  for (const modelName of [
    'tencent/Hunyuan-A13B-Instruct', 'hunyuan-a13b',
    'baichuan-inc/Baichuan-M2-32B', 'baichuan-m2-32b',
    'inclusionAI/Ring-1T', 'unknown-future-model-2027',
    'Qwen2.5-7B-OpenR1', 'Qwen2.5-7B-GRPO',
    'deepseek-v3-speciale', 'deepseek-r1-chat-latest',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1500, `${modelName} 不应被下调 maxTokens`)
  }
  for (const modelName of [
    'deepseek-ai/DeepSeek-V3-0324', 'deepseek/deepseek-chat-v3-0324',
    'Qwen/Qwen3-235B-A22B-Instruct-2507', 'qwen3-4b-instruct-2507',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 192, `${modelName} 已知非推理模型应按调用点封顶`)
  }

  // Round 11：严格全串锚定 + Vendor 绑定 + 无无界量词白名单，防止混合思考/数学/RL衍生/推理型rerank/截断与换行拼接误杀
  for (const modelName of [
    'deepseek/deepseek-chat-v3.1', 'deepseek/deepseek-chat-v3.2', 'deepseek/deepseek-chat-v3.2-exp', 'deepseek/deepseek-chat-v3.1-terminus',
    'deepseek-v3-0821', 'deepseek-v3-0929', 'deepseek-v3.0', 'deepseek-v3_1', 'deepseek-v3_2', 'deepseek-v3_1_terminus',
    'deepseek-v3-r2', 'deepseek-v3-0324-terminus', 'deepseek-v3-0324-dapo',
    'Qwen/Qwen2.5-Math-7B-Instruct', 'Qwen/Qwen2.5-Math-72B-Instruct',
    'Qwen2.5-32B-LIMO', 'Qwen2.5-32B-DAPO', 'Qwen2.5-32B-s1.1', 'Qwen2.5-32B-OpenThoughts', 'Qwen2.5-7B-DeepScaleR', 'Qwen2.5-7B-Instruct-1M',
    'qwen3-30b-a3b-instruct-2507-dapo', 'glm-4-9b-z1', 'glm-4-9b-0414-rumination',
    'llama-3.1-8b-instruct-dapo', 'llama-3.3-70b-instruct-limo', 'mistral-small-2503-sft',
    'gpt-4o-search-preview', 'gpt-4o-mini-search-preview', 'my-lab/llama-3.3-70b-instruct', 'gpt-4o-mini:thinking',
    'qwen3-reranker-thinking', 'Qwen3-Reranker-4B-Thinking', 'deepseek-r1-reranker',
    'bge-reranker-reasoning', 'rerank-r1', 'embed-o3-mini', 'my-gateway/reasoner-rerank',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 1500, `${modelName} 不应被下调 maxTokens`)
  }
  for (const modelName of ['org/' + 'x'.repeat(70) + '/qwen2.5-32b-instruct-thinking', 'gpt-4o\n-mini']) {
    const fDirect = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fDirect, maxTokens: 192 })
    assert.equal(JSON.parse(fDirect.calls[0].init.body).max_tokens, 1500, `chatComplete(${JSON.stringify(modelName)}) 不应被下调 maxTokens`)

    const fProv = router([[/\/chat\/completions$/, () => chatResp('好')]])
    const prov = createChatProvider({ config: { ...CFG, chatModel: modelName, modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fProv })
    await prov('x', { maxTokens: 192 })
    assert.equal(JSON.parse(fProv.calls[0].init.body).max_tokens, 1500, `createChatProvider(${JSON.stringify(modelName)}) 不应被下调 maxTokens`)
  }
  for (const modelName of [
    'Qwen/Qwen3-4B-Instruct-2507', 'Qwen/Qwen3-30B-A3B-Instruct-2507',
    'glm-4-flash-250414', 'glm-4-air-250414',
    'deepseek-ai/DeepSeek-V3-0324', 'deepseek/deepseek-chat-v3-0324',
  ]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: 192 })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, 192, `${modelName} 官方标准非推理模型应按调用点封顶`)
  }

  // Round 12：零滚动/无日期别名误放行 + maxTokens <= 0 回退 modelMaxTokens
  for (const modelName of [
    'mistral-large-latest', 'mistralai/mistral-large-latest', 'mistral-large',
    'mistral-small-latest', 'mistral-small', 'mistral-medium-latest', 'mistral-medium',
    'mistral-tiny-latest', 'mistral-tiny', 'mistral-nemo-latest', 'mistral-nemo',
    'deepseek-chat', 'deepseek/deepseek-chat', 'deepseek-coder', 'deepseek-v3', 'deepseek/deepseek-v3',
    'qwen3-4b-instruct', 'qwen3-30b-a3b-instruct', 'qwen3-235b-a22b-instruct',
    'gpt-4o-latest', 'gpt-5-chat-latest', 'claude-3-5-sonnet-latest', 'claude-3-5-haiku-latest',
    'gemini-1.5-pro-latest', 'gemini-2.0-flash-latest', 'qwen2.5-plus',
  ]) {
    const fDirect = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fDirect, maxTokens: 192 })
    assert.equal(JSON.parse(fDirect.calls[0].init.body).max_tokens, 1500, `chatComplete(${modelName}) 滚动/无日期别名不应被下调 maxTokens`)

    const fProv = router([[/\/chat\/completions$/, () => chatResp('好')]])
    const prov = createChatProvider({ config: { ...CFG, chatModel: modelName, modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fProv })
    await prov('x', { maxTokens: 192 })
    assert.equal(JSON.parse(fProv.calls[0].init.body).max_tokens, 1500, `createChatProvider(${modelName}) 滚动/无日期别名不应被下调 maxTokens`)
  }
  for (const [mt, expected] of [[0, 1500], [-1, 1500], [-100, 1500], [5, 16], [192, 192]]) {
    const f = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: f, maxTokens: mt })
    assert.equal(JSON.parse(f.calls[0].init.body).max_tokens, expected, `maxTokens=${mt} 应发 ${expected}`)
  }

  // Round 13：精确不可变快照 Set，零无日期商业别名/非官方别名/停服别名/笛卡尔积/Unicode 折合/跨 vendor 错配
  for (const modelName of [
    'glm-4-plus', 'glm-4-flash', 'glm-4-flashx', 'glm-4-air', 'glm-4-airx', 'glm-4-long', 'glm-3-turbo',
    'gpt-5-chat-instant', 'openai/gpt-5-chat-instant', 'claude-3-5-sonnet', 'claude-3.5-sonnet', 'claude-3-5-haiku',
    'gpt-4o', 'gpt-4o-mini', 'gpt-4.1', 'gpt-4.5-preview', 'gemini-2.0-flash',
    'deepseek-v2', 'deepseek-v2.5', 'qwen3-embedding', 'qwen3-reranker',
    'llama-3-1b-instruct', 'llama-3.2-70b-instruct', 'deepsee\u212a-v3-0324', 'google/gpt-4o-2024-11-20',
  ]) {
    const fDirect = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fDirect, maxTokens: 192 })
    assert.equal(JSON.parse(fDirect.calls[0].init.body).max_tokens, 1500, `chatComplete(${modelName}) 不应被下调 maxTokens`)

    const fProv = router([[/\/chat\/completions$/, () => chatResp('好')]])
    const prov = createChatProvider({ config: { ...CFG, chatModel: modelName, modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fProv })
    await prov('x', { maxTokens: 192 })
    assert.equal(JSON.parse(fProv.calls[0].init.body).max_tokens, 1500, `createChatProvider(${modelName}) 不应被下调 maxTokens`)
  }

  // Round 14：逐条精确登记（零笛卡尔积、区分大小写），拒收非官方/跨生态错配/已停服/无日期开源权重及大写变体
  for (const modelName of [
    'deepseek-v3-2412', 'deepseek/deepseek-v3-0324', 'thudm/glm-4-0520', 'zai-org/glm-4-flash-250414',
    'zhipu/glm-4-0520', 'mistralai/mistral-tiny-2312', 'mistral/mistral-large-2411', 'meta/llama-3.3-70b-instruct',
    'gemini-1.5-pro-001', 'gemini-2.0-flash-001', 'claude-3-sonnet-20240229', 'claude-3-5-sonnet-20241022',
    'gpt-4-0613', 'OPENAI/GPT-4O-2024-08-06', 'MISTRALAI/MISTRAL-LARGE-2411',
    'qwen2.5-7b-instruct', 'llama-3.3-70b-instruct', 'glm-4-9b-chat',
  ]) {
    const fDirect = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fDirect, maxTokens: 192 })
    assert.equal(JSON.parse(fDirect.calls[0].init.body).max_tokens, 1500, `chatComplete(${modelName}) 未精确登记快照不应被下调 maxTokens`)

    const fProv = router([[/\/chat\/completions$/, () => chatResp('好')]])
    const prov = createChatProvider({ config: { ...CFG, chatModel: modelName, modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fProv })
    await prov('x', { maxTokens: 192 })
    assert.equal(JSON.parse(fProv.calls[0].init.body).max_tokens, 1500, `createChatProvider(${modelName}) 未精确登记快照不应被下调 maxTokens`)
  }

  // Round 15：移除 4 条已退役 + 5 条临停 OpenAI 快照，仅保留 10 条在服不可变快照；并验证实例级截断自愈回退
  for (const modelName of [
    'gpt-4o-2024-05-13', 'gpt-4.1-nano-2025-04-14', 'mistral-large-2411', 'mistral-small-2503',
    'gpt-4o-2024-08-06', 'gpt-4o-2024-11-20', 'gpt-4o-mini-2024-07-18', 'gpt-4.1-2025-04-14', 'gpt-4.1-mini-2025-04-14',
  ]) {
    const fDirect = router([[/\/chat\/completions$/, () => chatResp('好')]])
    await chatComplete({ ...CFG, chatModel: modelName, modelMaxTokens: 1500, apiKey: KEY }, 'x', { fetchFn: fDirect, maxTokens: 192 })
    assert.equal(JSON.parse(fDirect.calls[0].init.body).max_tokens, 1500, `chatComplete(${modelName}) 已退役/临停快照不应被下调`)

    const fProv = router([[/\/chat\/completions$/, () => chatResp('好')]])
    const prov = createChatProvider({ config: { ...CFG, chatModel: modelName, modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fProv })
    await prov('x', { maxTokens: 192 })
    assert.equal(JSON.parse(fProv.calls[0].init.body).max_tokens, 1500, `createChatProvider(${modelName}) 已退役/临停快照不应被下调`)
  }

  // Round 16 截断自愈策略：
  // 1) 空文本 length 截断 1 次立即回退 modelMaxTokens；不影响另一独立实例
  const fEmptyHeal = router([[/\/chat\/completions$/, () => chatJson({
    id: 'h1', object: 'chat.completion', created: 1, model: 'qwen3-4b-instruct-2507',
    choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
  })]])
  const pe1 = createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fEmptyHeal })
  const pe2 = createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fEmptyHeal })
  await assert.rejects(() => pe1('x', { maxTokens: 192 }))
  assert.equal(JSON.parse(fEmptyHeal.calls[0].init.body).max_tokens, 192)
  await assert.rejects(() => pe1('x', { maxTokens: 192 }))
  assert.equal(JSON.parse(fEmptyHeal.calls[1].init.body).max_tokens, 1500, '空文本截断 1 次立即自愈回退 modelMaxTokens')
  await assert.rejects(() => pe2('x', { maxTokens: 192 }))
  assert.equal(JSON.parse(fEmptyHeal.calls[2].init.body).max_tokens, 192, '另一独立实例不得被污染')

  // 2) 非空 length 截断需连续 2 次才锁存，中间遇 stop 则重置计数
  const seq = ['length', 'stop', 'length', 'length', 'stop']
  let si = 0
  const fStreak = router([[/\/chat\/completions$/, () => chatJson({
    id: 'h2', object: 'chat.completion', created: 1, model: 'qwen3-4b-instruct-2507',
    choices: [{ index: 0, message: { role: 'assistant', content: '正文' }, finish_reason: seq[si++] ?? 'stop' }],
  })]])
  const ps1 = createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fStreak })
  const ps2 = createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fStreak })
  for (let i = 0; i < 5; i++) await ps1('x', { maxTokens: 192 })
  assert.deepEqual(fStreak.calls.slice(0, 5).map((c) => JSON.parse(c.init.body).max_tokens), [192, 192, 192, 192, 1500])
  await ps2('x', { maxTokens: 192 })
  assert.equal(JSON.parse(fStreak.calls[5].init.body).max_tokens, 192, '连续截断锁存仅限当前实例')

  // 3) 账单矛盾的空文本 length 不触发自愈；choice.finish_reason 空串 + stop_reason:max_tokens 正常触发自愈
  const fBadTotal = router([[/\/chat\/completions$/, () => chatJson({
    id: 'h3', object: 'chat.completion', created: 1, model: 'qwen3-4b-instruct-2507',
    choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'length' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 99 },
  })]])
  const pbt = createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fBadTotal })
  await assert.rejects(() => pbt('x', { maxTokens: 192 }))
  await assert.rejects(() => pbt('x', { maxTokens: 192 }))
  assert.equal(JSON.parse(fBadTotal.calls[1].init.body).max_tokens, 192, '账单矛盾响应不得触发自愈')

  const fStopReason = router([[/\/chat\/completions$/, () => chatJson({
    id: 'h4', object: 'chat.completion', created: 1, model: 'qwen3-4b-instruct-2507',
    stop_reason: 'max_tokens',
    choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: '' }],
  })]])
  const psr = createChatProvider({ config: { ...CFG, chatModel: 'qwen3-4b-instruct-2507', modelMaxTokens: 1500 }, apiKey: KEY, fetchFn: fStopReason })
  await assert.rejects(() => psr('x', { maxTokens: 192 }))
  await assert.rejects(() => psr('x', { maxTokens: 192 }))
  assert.equal(JSON.parse(fStopReason.calls[1].init.body).max_tokens, 1500, '空 finish_reason 不得遮蔽顶层 stop_reason')
})
