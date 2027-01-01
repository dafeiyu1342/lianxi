// src/memory/embed.test.js
// 嵌入测试：量化往返 + fail-open 降级 + 语义召回。

import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmbedder, quantize, fromRow, toRow, hashOf, MEANING, modelEnv } from './embed.js'

test('联想和回复共用同一句的本地编码，当前筛选、撤回与重试仍独立',async()=>{
  let calls=0
  const emb=createEmbedder({load:async()=>async texts=>{
    if (texts[0]==='选点音乐') calls++
    if (texts[0]==='失败样本') throw Error('fixture')
    return {tolist:()=>texts.map(()=>[1,0])}
  }})
  await emb.index([{id:'a',content:'慢歌'},{id:'b',content:'钢琴曲'}])
  const [first,second]=await Promise.all(['a','b'].map(allowed=>
    emb.near('选点音乐',{eligible:id=>id===allowed})))
  assert.deepEqual([...first.keys()],['a'])
  assert.deepEqual([...second.keys()],['b'])
  assert.equal((await emb.near('选点音乐',{eligible:()=>false})).size,0)
  assert.equal(calls,1)
  emb.forget(['b'])
  assert.deepEqual([...(await emb.near('选点音乐')).keys()],['a'])
  assert.equal(calls,2)
  assert.equal(await emb.near('失败样本'), null)
  assert.equal(emb.status().errorCode, 'network')
  assert.doesNotMatch(emb.status().broken, /fixture/)
  await emb.near('选点音乐')
  assert.equal(calls,3)
})

test('待办只用本轮已成功编码的查询。无票、过期或问题变化不会另做一次编码',async()=>{
  let calls=0
  const emb=createEmbedder({load:async()=>async texts=>{
    calls+=texts.length
    return {tolist:()=>texts.map(()=>[1,0])}
  }})
  await emb.index([{id:'a',content:'整理材料'}])
  const k={},other={}
  const q='材料还有什么没整理？'
  await emb.near(q,{prepare:k})
  await emb.near(q,{prepare:other})
  const used=calls
  assert.equal(await emb.near(q,{reuseOnly:true}),null)
  assert.equal(await emb.near(q,{reuseOnly:true,reuse:{}}),null)
  assert.equal(await emb.near('其他问题',{reuseOnly:true,reuse:other}),null)
  assert.equal(await emb.near(q,{reuseOnly:true,reuse:other}),null)
  assert.ok((await emb.near(q,{reuseOnly:true,reuse:k})).has('a'))
  assert.equal(await emb.near(q,{reuseOnly:true,reuse:k}),null)
  assert.equal(calls,used)
})

test('embed：int8 量化往返不丢信息', () => {
  const arr = [0.1, -0.5, 0.9, 0.0, -0.3]
  const { q, s } = quantize(arr)
  assert.ok(q instanceof Int8Array)
  assert.ok(s > 0)
  // 往返：q * s 应近似原值
  for (let i = 0; i < arr.length; i++) {
    assert.ok(Math.abs(q[i] * s - arr[i]) < Math.abs(arr[i]) * 0.05 + 0.01, '量化误差应在 5% 内')
  }
})

test('embed：模型不可用 → near 返回 null（fail-open，不崩）', async () => {
  const embedder = createEmbedder({
    root: '/tmp/no-model',
    load: async () => { throw new Error('model not installed') },
  })
  const r = await embedder.near('查询')
  assert.equal(r, null, '模型不可用应返回 null 让调用方降级')
  const s = embedder.status()
  assert.equal(s.ready, false)
  assert.ok(s.broken, '应记录 broken 原因')
})

test('embed：注入可用模型 → index 能建向量、near 不抛错', async () => {
  const DIM = 512
  const fakeModel = async (texts) => ({
    tolist: () => texts.map(() => Array(DIM).fill(0.05)),  // 常量向量，方向一致
  })
  const embedder = createEmbedder({ root: '/tmp/fake', load: async () => fakeModel })
  const items = [{ id: 'a', content: '我喜欢吃鱼' }]
  const n = await embedder.index(items)
  assert.equal(n, 1, '应建 1 条向量')
  const near = await embedder.near('鱼')
  // 模型可用，near 不返回 null（召回空不空取决于模型质量，这里只验证不崩）
  assert.notEqual(near, null, '模型可用时 near 不应返回 null')
  assert.equal(embedder.status().vectors, 1, '向量数应=1')
})

test('embed：本地模型目录指向 <root>/models，且不联网找模型', async () => {
  const env = modelEnv('/data/lianxi')
  assert.equal(env.localModelPath, '/data/lianxi/models', '应只在数据目录下找模型')
  assert.equal(env.cacheDir, '/data/lianxi/models', '缓存也落这儿，不留一份在包里')
  assert.equal(env.allowRemoteModels, false, '不许偷偷联网下模型')
})

test('embed：独立权重目录避开滚动备份，已有库内目录优先，不联网', t => {
  const tmp=mkdtempSync(join(tmpdir(),'model-path-'))
  t.after(()=>rmSync(tmp,{recursive:true,force:true}))
  const root=join(tmp,'data')
  mkdirSync(root+'.models')
  assert.deepEqual(modelEnv(root),{cacheDir:root+'.models',localModelPath:root+'.models',allowRemoteModels:false})
  mkdirSync(join(root,'models'),{recursive:true})
  assert.equal(modelEnv(root).localModelPath,join(root,'models'))
})

test('embed：已知本地模型的旧向量即使指纹被沿用，也不能把 512 维算入 1024 维覆盖',()=>{
  const row=n=>({...toRow(hashOf('旧资料'),quantize(Array(n).fill(1))),t:MEANING.model+'|q=|d=|c='+MEANING.chars})
  const e=createEmbedder({model:MEANING.model,vectors:{wrong:row(512),current:row(1024)}})
  assert.equal(e.status().dim,1024)
  assert.equal(e.status().vectors,1)
})

test('embed：装了真模型 → 1024 维、已归一化的向量（没有模型/库就跳过）', async (t) => {
  const root = process.env.LIANXI_DATA_ROOT || `${process.env.HOME}/.lianxi-engine`
  const testFile = process.env.LIANXI_EMBED_MODEL || MEANING.model
  const dir = `${root}/models/${testFile}/onnx/model_int8.onnx`
  if (!existsSync(dir)) return t.skip(`没装模型：${dir}`)
  // 真模型路径需要 transformers 库。公开侧引擎**故意零依赖**（embedding fail-open 到字面搜索），
  // 库里没有 transformers；光有模型文件没有库也跑不起来，所以库不可用同样跳过。
  try {
    await import('@huggingface/transformers')
  } catch {
    return t.skip('没装 @huggingface/transformers（公开侧零依赖，真模型是可选项）')
  }
  const embedder = createEmbedder({ root, model: testFile })
  const near = await embedder.near('下雨')
  assert.notEqual(near, null, '真模型应能算出来')
  const st = embedder.status()
  assert.equal(st.ready, true)
  assert.ok(st.vectors >= 0)
  // 直接调一次 embed 看维度和归一化
  const out = (await embedder.embed(['鲢汐']))[0]
  assert.equal(out.length, MEANING.localDim, 'bge-large-zh 默认是 1024 维')
  const norm = Math.sqrt(out.reduce((s, x) => s + x * x, 0))
  assert.ok(Math.abs(norm - 1) < 0.02, `应已归一化，实际 ${norm}`)
})

test('embed：上一套编码留下的向量不当数（内容没变也不拿它算）', async () => {
  const DIM = 4
  // 这条旧向量和查询同向（余弦 ≈1）：如果被当成数，它一定会被召回，测试就看得出差别
  const stale = { ...toRow(hashOf('同一段内容'), quantize([1, 0, 0, 0])), t: 'v1|old-model' }
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) })
  const embedder = createEmbedder({ root: '/tmp/fake2', load: async () => fake, vectors: { a: stale } })
  assert.equal(embedder.status().vectors, 0, '指纹对不上的旧向量加载时就丢掉')
  const got = await embedder.near('查询')
  assert.equal(got.size, 0, '不该拿旧向量算分（新向量还没建）')
})

test('embed：换了模型/编码方式后，index 会把旧向量重建一遍', async () => {
  const DIM = 4
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) })
  const stale = { ...toRow(hashOf('同一段内容'), quantize([0.1, 0.995, 0, 0])), t: 'v1|old-model' }
  const embedder = createEmbedder({ root: '/tmp/fake2b', load: async () => fake, vectors: { a: stale } })
  assert.equal(await embedder.index([{ id: 'a', content: '同一段内容' }]), 1, '内容没变但指纹变了，要重算')
  assert.equal(embedder.status().vectors, 1)
})

test('embed：存下来的向量带指纹', async () => {
  const DIM = 4
  const saved = {}
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) })
  const embedder = createEmbedder({
    root: '/tmp/fake2c', load: async () => fake,
    saveVector: async (id, row) => { saved[id] = row },
  })
  await embedder.index([{ id: 'a', content: '同一段内容' }])
  assert.ok(saved.a && typeof saved.a.t === 'string' && saved.a.t.includes(MEANING.model), '落盘的向量要带编码指纹')
})

test('embed：编码方式没变时，同样的内容不重算', async () => {
  const DIM = 8
  const fake = async (texts) => ({ tolist: () => texts.map(() => Array(DIM).fill(0.3)) })
  const embedder = createEmbedder({ root: '/tmp/fake3', load: async () => fake })
  const items = [{ id: 'a', content: '同一段内容' }]
  assert.equal(await embedder.index(items), 1)
  assert.equal(await embedder.index(items), 0, '内容没变不应再算一遍')
})

test('embed：门槛可调——同一份向量，松门槛亮、严门槛不亮', async () => {
  // 模型返回的向量都同向（余弦恒为 1），只是绝对分数落在 1.0；用「门槛 > 1」造不亮，
  // 用缺省门槛造亮。这样只验门槛这一件事，不掺模型质量。
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) })
  const items = [{ id: 'a', content: 'doc' }]

  const loose = createEmbedder({ root: '/tmp/fake4', load: async () => fake })
  await loose.index(items)
  assert.equal((await loose.near('任意一句')).size, 1, '余弦 1.0 ≥ 缺省 0.55，应亮')

  const strict = createEmbedder({ root: '/tmp/fake5', floor: 0.999, load: async () => fake })
  await strict.index(items)
  // 余弦 1.0 的量化往返会差一点点（int8 量化），把门槛顶到 1 以上才轮到编码误差决定
  const embedder = createEmbedder({ root: '/tmp/fake6', floor: 1.1, load: async () => fake })
  await embedder.index(items)
  assert.equal((await embedder.near('任意一句')).size, 0, '门槛比最高可能的分数还高，不该亮')
})

test('embed：门槛可以是个函数，配置改了立刻算新的（不用重建嵌入器）', async () => {
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) })
  let floor = 0.5
  const embedder = createEmbedder({ root: '/tmp/fake7', load: async () => fake, floor: () => floor })
  const items = [{ id: 'a', content: 'doc' }]
  await embedder.index(items)
  assert.equal((await embedder.near('任意一句')).size, 1, '门槛 0.5，余弦 1.0 应亮')
  floor = 2
  assert.equal((await embedder.near('任意一句')).size, 0, '门槛改成 2，同一份向量就不该亮')
  floor = 0.5
  assert.equal((await embedder.near('任意一句')).size, 1, '改回去又该亮')
})

test('embed：门槛函数给出坏值 → 退回默认门槛，不崩', async () => {
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) })
  const embedder = createEmbedder({ root: '/tmp/fake8', load: async () => fake, floor: () => NaN })
  const items = [{ id: 'a', content: 'doc' }]
  await embedder.index(items)
  assert.equal((await embedder.near('任意一句')).size, 1, '坏门槛不该把召回废掉')
  const bad = createEmbedder({ root: '/tmp/fake9', load: async () => fake, floor: () => '很相关' })
  await bad.index(items)
  assert.equal((await bad.near('任意一句')).size, 1)
})


// ---- 全库召回：near 不收候选参数，从 store.vectors（全库）召回 ----

test('embed：near 从全库向量召回，不收候选参数（建库和召回分离）', async () => {
  const DIM = 4
  // 假模型：按内容造出可区分的向量（第一维=是否含「鱼」，第二维=是否含「码」）
  const fake = async (texts) => ({ tolist: () => texts.map((t) => {
    const s = String(t)
    return [s.includes('鱼') ? 1 : 0, s.includes('码') ? 1 : 0, 0, 0]
  }) })
  const embedder = createEmbedder({ root: '/tmp/full', load: async () => fake })
  const items = [
    { id: 'a', content: '我喜欢吃鱼' },
    { id: 'b', content: '写代码到很晚' },
  ]
  await embedder.index(items)
  // near 不收 items 参数，直接从已建的全库向量里召回
  const fish = await embedder.near('鱼好吃吗')
  assert.ok(fish.has('a'), '应召回「吃鱼」那条')
  assert.ok(!fish.has('b'), '不该召回「写代码」那条')
  const code = await embedder.near('写代码')
  assert.ok(code.has('b'))
})

test('embed：near 的 limit 是召回条数限制，不是建库限制', async () => {
  const DIM = 2
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0]) })  // 全同向，全部够门槛
  const embedder = createEmbedder({ root: '/tmp/lim', load: async () => fake, floor: 0.5 })
  await embedder.index(Array.from({ length: 20 }, (_, i) => ({ id: 'm' + i, content: '内容' + i })))
  const all = await embedder.near('查询', { limit: 100 })
  assert.equal(all.size, 20, '向量建了 20 条，召回 limit 放宽就能全拿到')
  const top3 = await embedder.near('查询', { limit: 3 })
  assert.equal(top3.size, 3, 'limit=3 只回 3 条（这才是召回限制）')
})

test('embed：默认本地模型为 1024 维 bge-large-zh-v1.5，非法模型名回退默认防路径穿越', async () => {
  const { validLocalModel, knownLocalDim } = await import('./embed.js')
  assert.equal(MEANING.model, 'Xenova/bge-large-zh-v1.5')
  assert.equal(MEANING.localDim, 1024)
  assert.equal(knownLocalDim('Xenova/bge-large-zh-v1.5'), 1024)
  assert.equal(knownLocalDim('Xenova/bge-base-zh-v1.5'), 768)
  assert.equal(knownLocalDim('Xenova/bge-small-zh-v1.5'), 512)
  assert.equal(validLocalModel('../secret/model'), MEANING.model)
  assert.equal(validLocalModel('/etc/passwd'), MEANING.model)
  assert.equal(validLocalModel('Xenova/bge-small-zh-v1.5'), 'Xenova/bge-small-zh-v1.5')
  const emb = createEmbedder({ root: '/tmp/def' })
  assert.equal(emb.status().mode, 'local')
  assert.equal(emb.status().model, 'Xenova/bge-large-zh-v1.5')
  assert.equal(emb.status().dim, 1024)
})

test('embed：云端模式调用 /embeddings、按 index 排序、L2 归一化、可传递 dimensions 并支持失败后重试', async () => {
  const calls = []
  let shouldFail = false
  const fakeFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
    if (shouldFail) return { ok: false, status: 503, text: async () => JSON.stringify({ error: { message: 'busy' } }) }
    const input = JSON.parse(init.body).input
    const data = input.map((text, idx) => ({
      index: input.length - 1 - idx,
      embedding: String(text).includes('鱼') ? [3, 0, 4, 0] : [0, 2, 0, 0],
    }))
    return { ok: true, text: async () => JSON.stringify({ data }) }
  }
  const embedder = createEmbedder({
    root: '/tmp/cloud',
    mode: 'cloud',
    endpoint: 'https://embed.example.com/v1',
    model: 'text-embedding-3-large',
    dimensions: 1024,
    getApiKey: () => 'sk-cloud-test',
    fetchFn: fakeFetch,
  })
  assert.equal(embedder.status().mode, 'cloud')
  assert.equal(embedder.status().configured, true)
  assert.equal(embedder.status().ready, false)

  const n = await embedder.index([{ id: 'a', content: '我爱吃鱼' }, { id: 'b', content: '今天写代码' }])
  assert.equal(n, 2)
  assert.equal(calls[0].url, 'https://embed.example.com/v1/embeddings')
  assert.equal(calls[0].headers.authorization, 'Bearer sk-cloud-test')
  assert.equal(calls[0].body.dimensions, 1024)
  assert.equal(embedder.status().ready, true)
  assert.equal(embedder.status().dim, 4, '应记录实测向量维度')

  // index 逆序返回时应按 index 还原顺序：a 指向 [0.6,0,0.8,0]（鱼），b 指向 [0,1,0,0]
  const hits = await embedder.near('红烧鱼')
  assert.ok(hits.has('b'), '按逆序 index 排序后应精准对应各自向量')

  // 单次故障 fail-open 返回 null 且记 broken，不永久锁死，恢复后可重试
  shouldFail = true
  assert.equal(await embedder.near('红烧鱼'), null)
  assert.match(embedder.status().broken, /503/)
  shouldFail = false
  assert.notEqual(await embedder.near('红烧鱼'), null)
  assert.equal(embedder.status().broken, null)
})

test('embed：云端缺配置不发请求；点积遇到长度不匹配向量安全跳过不产生 NaN', async () => {
  let called = 0
  const unconfigured = createEmbedder({
    root: '/tmp/cloud-miss',
    mode: 'cloud',
    endpoint: 'https://embed.example.com/v1',
    model: 'text-embedding-3-small',
    getApiKey: () => null,
    fetchFn: async () => { called++; return { ok: true, text: async () => '{}' } },
  })
  assert.equal(unconfigured.status().configured, false)
  assert.equal(await unconfigured.near('hello'), null)
  assert.equal(called, 0)
  assert.ok(unconfigured.status().broken)

  const badVec = { ...toRow(hashOf('bad'), quantize([1, 0, 0])), t: `${MEANING.model}|q=${MEANING.query}|d=${MEANING.query}|c=${MEANING.chars}` }
  const goodVec = { ...toRow(hashOf('good'), quantize([1, 0, 0, 0])), t: `${MEANING.model}|q=${MEANING.query}|d=${MEANING.query}|c=${MEANING.chars}` }
  const emb = createEmbedder({
    root: '/tmp/dim-guard',
    load: async () => async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) }),
    vectors: { bad: badVec, good: goodVec },
  })
  const res = await emb.near('x')
  assert.equal(res.has('bad'), false)
  assert.equal(res.has('good'), true)
})

test('embed：brain 支持 local 1024 维与 cloud 并存热切换，撤回记忆同步清理双槽位', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createBrain } = await import('../core/brain.js')
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-embed-dual-'))
  try {
    const brain = createBrain({
      dataRoot: dir,
      embedLoad: async () => async (texts) => ({ tolist: () => texts.map(() => [1, 0, 0, 0]) }),
      embedFetch: async (url, init) => {
        const input = JSON.parse(init.body).input
        return { ok: true, text: async () => JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [0, 1, 0, 0] })) }) }
      },
    })
    brain.config.embedMode = 'local'
    const m = brain.memory.add({ layer: 'contextual', content: '我喜欢热可可', session: 'A', tags: ['origin:user', 'record:speech'] })
    await brain.embedder.index([m])
    assert.equal(brain.status().embed.mode, 'local')
    assert.equal(brain.status().embed.local.ready, true)
    assert.equal(brain.status().embed.local.vectors, 1)
    assert.equal(brain.status().embed.cloud.configured, false)

    // 热切到 cloud 并配齐参数，无需重启；local 状态仍并存
    brain.config.embedApiEndpoint = 'https://embed.example.com/v1'
    brain.config.embedModel = 'text-embedding-3-large'
    brain.saveSecret('embed', 'sk-cloud-dual')
    brain.config.embedMode = 'cloud'
    await brain.embedder.index([m])
    const st = brain.status().embed
    assert.equal(st.mode, 'cloud')
    assert.equal(st.cloud.configured, true)
    assert.equal(st.cloud.ready, true)
    assert.equal(st.cloud.vectors, 1)
    assert.equal(st.local.ready, true)
    assert.equal(st.local.vectors, 1)
    assert.ok(!JSON.stringify(st).includes('https://embed.example.com'), 'status().embed 不泄露云端端点')
    assert.ok(!JSON.stringify(st).includes('sk-cloud-dual'), 'status().embed 不泄露密钥')

    // 撤回记忆时双槽位内存向量均应被清除
    brain.memory.silence(m.id, 'withdraw')
    assert.equal(brain.status().embed.local.vectors, 0)
    assert.equal(brain.status().embed.cloud.vectors, 0)

    // 切到 off 时主状态关闭，双槽位元数据仍可见
    brain.config.embedMode = 'off'
    assert.equal(brain.embedder, null)
    assert.equal(brain.status().embed.mode, 'off')
    assert.equal(brain.status().embed.ready, false)
    assert.equal(brain.status().embed.local.ready, true)
    assert.equal(brain.status().embed.cloud.ready, true)
    brain.store.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
