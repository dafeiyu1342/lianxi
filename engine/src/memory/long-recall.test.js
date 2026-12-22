import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../core/brain.js'
import { openStore } from '../core/store.js'
import { createMemory } from './memory.js'
import { createAudit } from '../governance/audit.js'
import { createLearn } from './learn.js'

function freshBrain(t, privateSessionGroups = []) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-long-recall-'))
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    modelEnabled: false, embedMode: 'off', privateSessionGroups,
  }))
  const brain = createBrain({ dataRoot: root })
  t.after(() => {
    try { brain.store.close() } catch {}
    rmSync(root, { recursive: true, force: true })
  })
  return brain
}

function addSpeech(memory, { id, session, content, createdAt, origin = 'user', recordType = 'speech' }) {
  return memory.add({ id, layer: 'contextual', session, content, createdAt,
    tags: [`origin:${origin}`, `record:${recordType}`] })
}

test('长问句：授权会话 200 窗口已满时找回旧记录；沉寂、excludeId 与其他窗口仍隔离', async (t) => {
  const brain = freshBrain(t)
  const session = 'private-A'
  const query = '请回想我们之前约在乌桕桥东侧碰面，取件时需要说出的暗语是什么？请只回答地点和暗语。'
  const target = addSpeech(brain.memory, { id: 'old-secret', session, createdAt: 1,
    content: `[${session}] 约在乌桕桥东侧取件时，暗语是白桂糖。` })
  const silenced = addSpeech(brain.memory, { id: 'silenced-copy', session, createdAt: 2,
    content: `[${session}] 约在乌桕桥东侧取件时，暗语是沉寂内容。` })
  brain.memory.silence(silenced.id)
  for (let i = 0; i < 250; i++) addSpeech(brain.memory, { id: `noise-${i}`, session, createdAt: 100 + i,
    content: `[${session}] unrelated note ${i} about weather and transit.` })
  addSpeech(brain.memory, { id: 'other-window', session: 'private-C', createdAt: 10000,
    content: '[private-C] 约在乌桕桥东侧取件时，暗语是另一个暗语。' })

  let fallbackCalls = 0
  const originalList = brain.memory.listForReply
  brain.memory.listForReply = (options = {}) => {
    if (options.containsAny?.length) fallbackCalls++
    return originalList(options)
  }
  const recalled = await brain.cognition.recall({ windowId: session, message: query })
  assert.ok(recalled.some((x) => x.content.includes('白桂糖')), '长期授权上下文通过历史关键词兜底召回')
  assert.ok(recalled.every((x) => !x.content.includes('沉寂内容')), '沉寂记录被 SQL 基础条件排除')
  assert.equal(fallbackCalls, 1, 'cognition 的真实授权召回触发一次历史兜底')
  const prompt = await brain.cognition.build({ windowId: session, message: query })
  assert.match(prompt, /白桂糖/, 'build 消费兜底召回的结果')

  const excluded = await brain.cognition.recall({ windowId: session, message: query, excludeId: target.id })
  assert.ok(excluded.every((x) => !x.content.includes('白桂糖')), '当前消息自身不会被历史兜底带回')
  const otherWindow = await brain.cognition.recall({ windowId: 'private-C', message: query })
  assert.ok(otherWindow.every((x) => !x.content.includes('白桂糖')), '未授权会话不会扫到 A 的记录')
})

test('兜底只在候选饱和且正向结果不足时触发；单字查询不发起宽泛扫描', async (t) => {
  const brain = freshBrain(t)
  const session = 'private-A'
  for (let i = 0; i < 200; i++) addSpeech(brain.memory, { id: `recent-${i}`, session, createdAt: 1000 + i,
    content: i === 199 ? `[${session}] 乌桕桥东侧取件暗语白桂糖` : `[${session}] unrelated ${i}` })
  addSpeech(brain.memory, { id: 'old', session, createdAt: 1, content: `[${session}] 乌桕桥东侧取件暗语白桂糖` })
  let fallbackCalls = 0
  const originalList = brain.memory.list
  brain.memory.list = (options = {}) => {
    if (options.containsAny?.length) fallbackCalls++
    return originalList(options)
  }
  const enough = await brain.learn.recall('乌桕桥东侧取件暗语白桂糖', { sessions: [session], limit: 1 })
  assert.equal(enough.length, 1)
  assert.equal(fallbackCalls, 0, '近期正向结果已满足 limit，不扫历史')
  await brain.learn.recall('我', { sessions: [session], limit: 5 })
  assert.equal(fallbackCalls, 0, '单字没有可用词片，不执行宽泛搜索')
})

test('历史兜底与近期窗口重叠时按 id 去重；SQL 搜索词作为参数处理', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-recall-dedupe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 'dedupe')
  const session = 'A'
  addSpeech(memory, { id: 'recent-weak', session, createdAt: 2000, content: `[${session}] 乌桕` })
  for (let i = 0; i < 199; i++) addSpeech(memory, { id: `recent-noise-${i}`, session, createdAt: 1000 + i,
    content: `[${session}] unrelated ${i}` })
  const old = addSpeech(memory, { id: 'old-match', session, createdAt: 1,
    content: `[${session}] 约在乌桕桥东侧取件时，暗语是白桂糖。` })
  const learn = createLearn({ memory, audit, now: () => 0 })
  const hits = await learn.recall('请回想我们之前约在乌桕桥东侧碰面，取件时需要说出的暗语是什么？请只回答地点和暗语。', {
    sessions: [session], limit: 5,
  })
  assert.equal(hits.filter((x) => x.id === old.id).length, 1, '与近期候选重叠时结果按 id 去重')

  assert.deepEqual(memory.list({ limit: 10, sessions: [session], containsAny: ["x') OR 1=1 --"] }), [],
    '关键词使用参数绑定，不能改变 SQL 条件')
})

test('work 记忆的 workSession 过滤覆盖近期、历史与语义候选，并保留来源角色', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-work-scope-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const db = openStore(root)
  const memory = createMemory(db)
  const audit = createAudit(db, 'work-scope')
  const aWork = addSpeech(memory, { id: 'work-A', session: 'A', createdAt: 1, origin: 'self', recordType: 'work',
    content: '[A] 已改 deploy-secret.yml 并更新密钥部署流程' })
  const bWork = addSpeech(memory, { id: 'work-B', session: 'B', createdAt: 2, origin: 'self', recordType: 'work',
    content: '[B] 已改 deploy-secret.yml 并更新密钥部署流程' })
  for (let i = 0; i < 205; i++) addSpeech(memory, { id: `noise-${i}`, session: 'A', createdAt: 100 + i,
    content: `[A] unrelated ${i} transit note` })

  let calls = 0
  const learn = createLearn({ memory, audit, now: () => 0, embedder: { near: async () => {
    calls++
    return new Map([[aWork.id, 1], [bWork.id, 0.9]])
  } } })
  const scoped = await learn.recall('deploy-secret.yml 密钥部署流程', {
    sessions: ['A', 'B'], workSession: 'B', limit: 5,
  })
  assert.deepEqual(scoped.map((x) => x.id), [bWork.id], '历史和语义来源都按 workSession 限定')
  assert.deepEqual([scoped[0].origin, scoped[0].recordType, scoped[0].speaker], ['self', 'work', null],
    '助手工作记录仍标记为 work，speaker 不冒充发言')
  const semanticOnly = await learn.recall('no literal overlap query', {
    sessions: ['A', 'B'], workSession: 'B', limit: 5,
  })
  assert.deepEqual(semanticOnly.map((x) => x.id), [bWork.id], '语义分支也不能泄露绑定窗口外的工作记录')
  assert.equal(calls, 2)
  const internal = await learn.recall('deploy-secret.yml', { sessions: ['A', 'B'], limit: 5 })
  assert.ok(internal.some((x) => x.id === aWork.id), '未传 workSession 时保留内部 API 行为')
})
