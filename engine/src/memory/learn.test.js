// src/memory/learn.test.js
// 记忆学习层测试：retain / recall / reflect。

import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore } from '../core/store.js'
import { createMemory } from './memory.js'
import { createAudit } from '../governance/audit.js'
import { createLearn } from './learn.js'
import { createEmbedder } from './embed.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fresh() {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-learn-'))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 's')
  const learn = createLearn({ memory, audit, now: () => 0 })
  return { root, memory, audit, learn }
}

test('learn.retain：只记「值得记的」，寒暄不记', () => {
  const { memory, learn } = fresh()
  assert.ok(learn.retain('我胃不好，别给我点辣的'), '偏好应记')
  assert.equal(learn.retain('嗯嗯'), null, '寒暄不记')
  assert.equal(learn.retain('哈哈'), null, '语气词不记')
  assert.equal(memory.count(), 1, '只记了1条值得记的')
})

test('learn.recall：字面 + 关键词召回', async () => {
  const { learn } = fresh()
  learn.retain('我胃不好，别给我点辣的')
  learn.retain('我喜欢吃鱼')
  const hits = await learn.recall('胃')
  assert.equal(hits.length, 1, '应召回含"胃"的那条')
  assert.match(hits[0].content, /胃/)
  const hits2 = await learn.recall('鱼')
  assert.match(hits2[0].content, /鱼/)
})

test('learn.reflect：碎片升华成心智模型，过治理闸', () => {
  const { memory, audit, learn } = fresh()
  learn.retain('我胃不好')
  learn.retain('我讨厌香菜')
  learn.retain('我喜欢吃鱼')
  const r = learn.reflect()
  assert.ok(r.reflected > 0, '应有碎片被反思')
  assert.ok(r.node, '应产出心智模型节点')
  assert.ok(audit.verify().count > 0, 'reflect 写入应过审计')
  // 碎片被标记消化 + 沉寂
  const jots = memory.list({ layer: 'contextual' })
  assert.equal(jots.length, 0, 'jot 碎片应已沉寂（消化）')
})

test('learn.recall：向量建库和召回分离——buildIndex 建全库，recall 从全库召回', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-learn-sem-'))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 's')
  const fake = async (texts) => ({
    tolist: () => texts.map((t) => (String(t).includes('鱼') ? [1, 0] : [0, 1])),
  })
  const embedder = createEmbedder({ root, load: async () => fake })
  const learn = createLearn({ memory, audit, now: () => 0, embedder })
  learn.retain('我喜欢吃鱼')
  learn.retain('我讨厌开会')
  assert.equal(memory.count(), 2)
  assert.equal(embedder.status().vectors, 0, '还没建向量，不该有向量')

  // 建库：全库（这里是 2 条）。recall 本身不再负责建库。
  await learn.buildIndex(memory.all())
  assert.equal(embedder.status().vectors, 2, 'buildIndex 建全库向量')

  const got = await learn.recall('鱼')
  assert.ok(got.length > 0)
  rmSync(root, { recursive: true, force: true })
})

test('learn.recall：语义从全库召回，不受字面候选 200 条限制', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-learn-fullrecall-'))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 's')
  // 假模型：内容含「鱼」→ [1,0]，否则 [0,1]
  const fake = async (texts) => ({ tolist: () => texts.map((t) => (String(t).includes('鱼') ? [1, 0] : [0, 1])) })
  const embedder = createEmbedder({ root, load: async () => fake })
  const learn = createLearn({ memory, audit, now: () => 0, embedder })
  // 塞 201 条记忆，其中「鱼」那条排最后（created_at 最旧，进不了字面候选 200 条）
  for (let i = 0; i < 200; i++) learn.retain(`我记得第${i}件事`)
  learn.retain('我喜欢吃鱼')
  assert.equal(memory.count(), 201)
  await learn.buildIndex(memory.all())
  assert.equal(embedder.status().vectors, 201, '全库 201 条都建向量')

  const got = await learn.recall('鱼')
  // 「我喜欢吃鱼」不在字面候选（最近 200 条）里，但语义全库召回能把它带回来
  assert.ok(got.some((x) => x.content.includes('鱼')), '语义全库召回能带回字面候选之外的历史记忆')
  rmSync(root, { recursive: true, force: true })
})

test('learn.recall：建向量失败不挡字面召回（fail-open）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-learn-sem2-'))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 's')
  const embedder = createEmbedder({ root, load: async () => { throw new Error('模型没了') } })
  const learn = createLearn({ memory, audit, now: () => 0, embedder })
  learn.retain('我喜欢吃鱼')
  const got = await learn.recall('鱼')       // 不再抛错，也不返回空
  assert.ok(got.length > 0, '模型炸了也要靠字面找回来')
  rmSync(root, { recursive: true, force: true })
})

// ---- 自主判断：记不记由重要度算出来，不是关键词表 ----

test('judge：寒暄、语气词、纯问句 → 不值得记', async () => {
  const { learn } = fresh()
  for (const s of ['在吗', '好的', '嗯嗯嗯', '哈哈哈哈', '今天天气怎么样？', '你在干嘛']) {
    const v = learn.judge(s)
    assert.ok(v.importance < 0.3, `「${s}」不该值得记，算出 ${v.importance}`)
  }
})

test('judge：讲自己的事、偏好、约束 → 值得记，且重要度更高', async () => {
  const { learn } = fresh()
  const low = learn.judge('今天出门了')
  const high = learn.judge('我胃不好，别给我点辣的')
  assert.ok(high.importance > low.importance, `「我胃不好」应比「今天出门了」重要：${high.importance} vs ${low.importance}`)
  assert.ok(high.importance >= 0.5, `涉及身体约束的应算重要，实际 ${high.importance}`)
})

test('judge：约定 / 答应过的事 → 重要（这类忘了会出事）', async () => {
  const { learn } = fresh()
  const v = learn.judge('周五下午三点陪我去医院复查，别忘了')
  assert.ok(v.importance >= 0.5, `约定应算重要，实际 ${v.importance}`)
  assert.ok(v.reasons.some((r) => /约定|答应|时间/.test(r)), `要说得出为什么：${v.reasons.join(',')}`)
})

test('judge：已经记过一模一样的事 → 不重复记', async () => {
  const { memory, learn } = fresh()
  assert.ok(learn.retain('我胃不好，别给我点辣的'), '第一次该记')
  const again = learn.retain('我胃不好，别给我点辣的')
  assert.equal(again, null, '同一件事不该记两遍')
  assert.equal(memory.count(), 1)
})

test('judge：干活留下的痕迹也值得记（改了哪个文件、动了哪个插件）', () => {
  const { learn } = fresh()
  const v = learn.judge('改了个文件：src/cognition.js')
  assert.ok(v.importance >= 0.42, `干活的事实该记，实际 ${v.importance}`)
  assert.ok(v.reasons.some((r) => /干活|痕迹/.test(r)), '要说得清是为什么记')
})

test('judge：拿不准的（不高不低）当场不记，别堆碎片', () => {
  const { memory, learn } = fresh()
  assert.equal(learn.retain('我今天有点累'), null, '重要度不够不记')
  assert.equal(memory.count(), 0)
})

test('judge：理由要能说清（不是黑盒分数）', async () => {
  const { learn } = fresh()
  const v = learn.judge('我讨厌香菜，闻到就难受')
  assert.ok(Array.isArray(v.reasons) && v.reasons.length > 0, '要给出理由')
  assert.ok(v.reasons.every((r) => typeof r === 'string' && r.length > 0))
})

test('judge：再重要也夹在 0~1 之间（重要度是个概率，不能超过 1）', () => {
  const { learn } = fresh()
  const v = learn.judge('我明天要陪我妈去医院复查，答应她别忘了带药，我最怕打针')
  assert.ok(v.importance <= 1, `重要度不该超过 1，实际 ${v.importance}`)
  assert.ok(v.importance >= 0.9, `这种高度重要的该接近 1，实际 ${v.importance}`)
})

test('retain/recall：原始时间和来源保留，同来源去重但跨来源不互相遮蔽', async (t) => {
  const { root, memory, audit } = fresh()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  let at = 0
  const learn = createLearn({ memory, audit, now: () => at })
  const text = '我答应下周三陪你去看展'
  const user = learn.retain(text)
  assert.equal(user.createdAt, 0)
  at = 86400e3
  const self = learn.retain(text, { origin: 'self' })
  assert.ok(self)
  assert.equal(self.createdAt, at)
  assert.equal(learn.retain(text), null)
  assert.equal(learn.retain(text, { origin: 'self' }), null)
  assert.equal(memory.count(), 2)
  at += 86400e3
  const hits = await learn.recall('看展')
  assert.deepEqual(hits.map(({ at, origin }) => ({ at, origin })).sort((a, b) => a.at - b.at), [
    { at: 0, origin: 'user' }, { at: 86400e3, origin: 'self' },
  ])
  assert.ok(hits.every((h) => h.content === text), '不改写人称或主体')
  const legacy = '我喜欢吃鱼'
  memory.add({ layer: 'contextual', content: legacy, createdAt: 0 })
  assert.equal(learn.retain(legacy), null, '无来源旧记录沿用 user 去重语义')
  assert.ok(learn.retain(legacy, { origin: 'self' }))
  assert.equal((await learn.recall('鱼')).find((h) => h.content === legacy && h.origin === null).at, 0)
})

test('reflect：只处理 user 碎片，助手原文不进用户画像、不被消化', (t) => {
  const { root, memory, learn } = fresh()
  t.after(() => rmSync(root, { recursive: true, force: true }))
  learn.retain('我喜欢吃鱼')
  learn.retain('我喜欢喝鱼汤')
  const self = learn.retain('我讨厌芹菜', { origin: 'self' })
  const result = learn.reflect()
  assert.equal(result.reflected, 2)
  assert.doesNotMatch(memory.get(result.node).content, /讨厌/)
  const kept = memory.list({ layer: 'contextual' }).find((m) => m.id === self.id)
  assert.ok(kept)
  assert.ok(!kept.tags.includes('reflected'))
})
