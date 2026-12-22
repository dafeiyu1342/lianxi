// src/memory/unlimited-recall.test.js
// 验证热记忆超过 200 条后：去重、召回（含弱命中饱和与无 scope）、replyRecall、reflect 与夜间整理不再被 200 条截断。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../core/store.js'
import { createMemory } from './memory.js'
import { createAudit } from '../governance/audit.js'
import { createLearn } from './learn.js'
import { replyRecall } from './reply.js'
import { createSleep } from '../loop/sleep.js'

function fresh(t) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-unlimited-'))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 's')
  let clock = 1_700_000_000_000
  const now = () => clock
  const learn = createLearn({ memory, audit, now })
  const sleep = createSleep({ memory, audit, config: { writeGate: 'warn' }, now })
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  return { memory, audit, learn, sleep, now, tick: () => { clock += 1000 } }
}

test('memory.list 支持 limit:null 全量分页遍历', (t) => {
  const { memory, tick } = fresh(t)
  for (let i = 0; i < 235; i++) {
    tick()
    memory.add({ layer: 'contextual', content: `记录-${i}`, session: 'A', tags: ['origin:user', 'record:speech'] })
  }
  assert.equal(memory.list({ limit: 200 }).length, 200)
  assert.equal(memory.list({ limit: null }).length, 235)
  assert.equal(memory.list({ limit: Infinity }).length, 235)
  assert.equal(memory.list({ limit: 0 }).length, 0)
})

test('超过 200 条热记忆后，去重与召回（含弱命中饱和与无 scope）仍能命中第 1 条老记忆', async (t) => {
  const { memory, learn, now, tick } = fresh(t)
  const old = learn.retain('我特别喜欢吃红烧茄子盖浇饭，每次加班都会点', { windowId: 'A', at: now() })
  assert.ok(old)
  for (let i = 0; i < 220; i++) {
    tick()
    memory.add({
      layer: 'contextual',
      content: `我今天加班处理第 ${i} 份日常表格`,
      session: 'A',
      createdAt: now(),
      tags: ['origin:user', 'record:speech'],
    })
  }
  // 重复检测不应因为超过 200 条就失效
  assert.equal(learn.retain('我特别喜欢吃红烧茄子盖浇饭，每次加班都会点', { windowId: 'A', at: now() }), null)

  // 无 sessions 调用：近期 200 条都有弱命中「加班」，但老记忆是强命中「红烧茄子盖浇饭」
  const unscopedHits = await learn.recall('我加班想吃红烧茄子盖浇饭', { limit: 3 })
  assert.ok(unscopedHits.some((h) => h.id === old.id), '无 scope 召回不应漏掉 200 条外的强命中')

  // 有 sessions 调用：近期 200 条已充满「加班」弱命中，老记忆仍应靠强命中排上前列
  const scopedHits = await learn.recall('我加班想吃红烧茄子盖浇饭', { sessions: ['A'], limit: 3 })
  assert.ok(scopedHits.some((h) => h.id === old.id), 'scoped 召回不应因近期弱命中饱和漏掉老记忆')

  // replyRecall 也能捞回 200 条之外的老原话
  const replyHits = await replyRecall({ memory, embedder: null, now }, '我加班想吃红烧茄子盖浇饭', {
    sessions: ['A'], workSession: 'A', limit: 3,
  })
  assert.ok(replyHits.some((h) => h.id === old.id), 'replyRecall 应能召回 200 条外的老事实')
})

test('超过 200 条热记忆后，reflect / consolidate / generalize / 规则版 retell 均可覆盖全集', async (t) => {
  const { memory, learn, sleep, now, tick } = fresh(t)
  // 第 1 条和第 230 条构成同类经历，中间插入 228 条无关碎片
  memory.add({
    layer: 'contextual',
    content: '我喜欢海边看蓝鲸',
    session: 'A',
    createdAt: now(),
    tags: ['jot', 'origin:user', 'record:speech'],
  })
  for (let i = 0; i < 228; i++) {
    tick()
    memory.add({
      layer: 'contextual',
      content: `我今天记录日常序号${i}`,
      session: 'A',
      createdAt: now(),
      tags: ['jot', 'origin:user', 'record:speech'],
    })
  }
  tick()
  memory.add({
    layer: 'contextual',
    content: '我又去海边看蓝鲸了',
    session: 'A',
    createdAt: now(),
    tags: ['jot', 'origin:user', 'record:speech'],
  })
  const gen = await sleep.generalize()
  assert.ok(gen.generalized >= 1, `相隔超 200 条的同类 jot 应能一起泛化：${JSON.stringify(gen)}`)

  const ref = learn.reflect()
  assert.equal(ref.reflected, 230, `reflect 应覆盖全部 230 条 jot，实际 ${ref.reflected}`)

  // 再写 215 条非 jot 情景记录，验证 consolidate 和规则版 retell 都覆盖全集
  for (let i = 0; i < 215; i++) {
    tick()
    memory.add({
      layer: 'contextual',
      content: `讨论项目架构第${i}节关于缓存设计`,
      session: 'A',
      createdAt: now(),
      tags: ['origin:user', 'record:speech'],
    })
  }
  const ret = await sleep.retell({ llm: null })
  assert.ok(ret.retold >= 215, `规则版 retell 应覆盖全部 215 条以上记录，实际 ${ret.retold}`)
  const con = sleep.consolidate()
  assert.ok(con.merged >= 215, `consolidate 应归并全部 215 条以上记录，实际 ${con.merged}`)
})
