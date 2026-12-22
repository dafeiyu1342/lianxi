// Owner 专属五层记忆与事项管理（memory.vault）单元与集成测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../core/store.js'
import { getOrCreateAuditSecret } from '../core/credentials.js'
import { createAudit } from '../governance/audit.js'
import { createMemory } from './memory.js'

const DAY = 86400_000

function setup(t) {
  let at = Date.parse('2026-06-01T04:00:00Z')
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-vault-'))
  const db = openStore(dir)
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }) })
  const config = { engineEnabled: true, archiveEnabled: true, archiveAfterDays: 30, archiveRecallEnabled: true, stateInjectEnabled: true }
  const audit = createAudit(db, getOrCreateAuditSecret(db), { now: () => at })
  const detached = []
  const memory = createMemory(db, {
    config,
    now: () => at,
    audit,
    onDetach: (ids) => detached.push(...ids),
  })
  return { memory, db, audit, config, detached, now: () => at, advance: (ms) => { at += ms } }
}

test('vault.list 五层分栏、关键词筛选、分页、剥离会话前缀且不泄露 session', t => {
  const { memory, now } = setup(t)
  memory.add({ layer: 'anchor', content: '身份锚点：我是鲢汐', session: null, createdAt: now() })
  memory.add({ layer: 'self', content: '自我观察：喜欢安静看雨', session: 'priv-a', createdAt: now() })
  memory.add({ layer: 'structural', content: '规则：不透露他人隐私', session: 'priv-a', createdAt: now() })
  memory.add({ layer: 'knowledge', content: '常识：西湖在杭州', session: 'priv-a', createdAt: now() })
  memory.add({ layer: 'contextual', content: '[priv-a] 今天买了桂花糕', session: 'priv-a', tags: ['origin:user', 'record:speech'], createdAt: now() })
  memory.add({ layer: 'contextual', content: '[priv-b] 晚上去江边吹风', session: 'priv-b', tags: ['origin:user', 'record:speech'], createdAt: now() + 1 })

  assert.deepEqual(memory.vault.list({ tier: 'bad' }), { ok: false, reason: 'invalid-tier' })
  assert.equal(memory.vault.list({ tier: 'identity' }).total, 2)
  assert.equal(memory.vault.list({ tier: 'rules' }).total, 1)
  assert.equal(memory.vault.list({ tier: 'knowledge' }).total, 1)

  const recent = memory.vault.list({ tier: 'recent', limit: 1, offset: 0 })
  assert.equal(recent.ok, true)
  assert.equal(recent.total, 2)
  assert.equal(recent.items.length, 1)
  assert.equal(recent.items[0].content, '晚上去江边吹风')
  assert.ok(!('session' in recent.items[0]))
  assert.ok(recent.items[0].archiveDecision)

  const filtered = memory.vault.list({ tier: 'recent', q: '桂花' })
  assert.equal(filtered.total, 1)
  assert.equal(filtered.items[0].content, '今天买了桂花糕')
})

test('vault.setProtected 与 vault.withdraw 守住锚点与受保护记录并写入审计', t => {
  const { memory, audit, detached, now } = setup(t)
  const anchor = memory.add({ layer: 'anchor', content: '身份锚点', session: null, createdAt: now() })
  const note = memory.add({ layer: 'contextual', content: '[w1] 窗台上的风铃响了', session: 'w1', tags: ['origin:user', 'record:speech'], createdAt: now() })

  assert.deepEqual(memory.vault.withdraw(anchor.id), { ok: false, reason: 'protected' })

  const beforeAudit = audit.count()
  assert.deepEqual(memory.vault.setProtected(note.id, true), { ok: true, id: note.id, protected: true })
  assert.deepEqual(memory.vault.withdraw(note.id), { ok: false, reason: 'protected' })
  assert.equal(memory.vault.list({ tier: 'recent' }).items[0].canWithdraw, false)

  assert.deepEqual(memory.vault.setProtected(note.id, false), { ok: true, id: note.id, protected: false })
  assert.deepEqual(memory.vault.withdraw(note.id), { ok: true, id: note.id })
  assert.equal(memory.vault.list({ tier: 'recent' }).total, 0)
  assert.ok(detached.includes(note.id))
  assert.equal(audit.count(), beforeAudit + 3)
  assert.equal(audit.verify().ok, true)
})

test('冷档浏览、恢复到热层与彻底移除', t => {
  const { memory, audit, now, advance, detached } = setup(t)
  const old = memory.add({
    layer: 'contextual',
    content: '[s1] 去年春天去苏州逛了拙政园',
    session: 's1',
    tags: ['origin:user', 'record:speech'],
    createdAt: now(),
  })
  advance(35 * DAY)

  const swept = memory.vault.sweepArchive()
  assert.deepEqual(swept, { ok: true, moved: 1 })
  assert.equal(memory.vault.list({ tier: 'recent' }).total, 0)

  const archived = memory.vault.list({ tier: 'archive', q: '拙政园' })
  assert.equal(archived.total, 1)
  assert.equal(archived.items[0].id, old.id)
  assert.equal(archived.items[0].layer, 'contextual')
  assert.ok(!('session' in archived.items[0]))

  // 恢复到热层：回到 recent 且可被日常检索，不再位于冷档，也不立刻再次被归档
  const verBeforeRestore = memory.version()[0]
  assert.deepEqual(memory.vault.restoreArchive(old.id), { ok: true, id: old.id, layer: 'contextual' })
  assert.ok(memory.version()[0] > verBeforeRestore)
  assert.equal(memory.vault.list({ tier: 'archive' }).total, 0)
  assert.equal(memory.vault.list({ tier: 'recent' }).total, 1)
  assert.equal(memory.vault.sweepArchive().moved, 0)

  // 再次到期归档后彻底移除
  advance(35 * DAY)
  assert.equal(memory.vault.sweepArchive().moved, 1)
  const verBeforeWithdraw = memory.version()[0]
  assert.deepEqual(memory.vault.withdraw(old.id), { ok: true, id: old.id })
  assert.ok(memory.version()[0] > verBeforeWithdraw)
  assert.equal(memory.vault.list({ tier: 'archive' }).total, 0)
  assert.equal(memory.archiveMatches('s1', '翻档案，找一下拙政园').length, 0)
  assert.ok(detached.includes(old.id))
  assert.deepEqual(memory.vault.restoreArchive(old.id), { ok: false, reason: 'not-found' })
  assert.equal(audit.verify().ok, true)
})

test('事项列表与手动改状态（含久未确认重开、幂等、工作记录不可改与版本递增）', t => {
  const { memory, audit, now, advance } = setup(t)
  const task = memory.add({
    layer: 'contextual',
    content: '[p1] 明天要买去杭州的车票',
    session: 'p1',
    tags: ['origin:user', 'record:speech'],
    createdAt: now(),
  })
  const work = memory.add({
    layer: 'contextual',
    content: '[p1] 修改文件：README.md',
    session: 'p1',
    tags: ['origin:self', 'jot', 'record:work'],
    createdAt: now(),
  })

  // 35 天后待办变为 stale
  advance(35 * DAY)
  const list = memory.vault.listAffairs({ q: '车票' })
  assert.equal(list.ok, true)
  assert.equal(list.total, 1)
  assert.equal(list.items[0].state, 'stale')
  assert.equal(list.items[0].mutable, true)
  assert.ok(!('session' in list.items[0]))

  // 工作记录不可改
  assert.deepEqual(memory.vault.setAffairState(work.id, 'open'), { ok: false, reason: 'immutable' })

  // stale 手动重新打开变为 open
  const v0 = memory.version()[0]
  const reopened = memory.vault.setAffairState(task.id, 'open')
  assert.equal(reopened.ok, true)
  assert.equal(reopened.changed, true)
  assert.equal(reopened.entry.state, 'open')
  assert.ok(memory.version()[0] > v0)

  // 幂等重复设置
  const idem = memory.vault.setAffairState(task.id, 'open')
  assert.equal(idem.ok, true)
  assert.equal(idem.changed, false)

  // 标为已办、再取消、再非法状态
  assert.equal(memory.vault.setAffairState(task.id, 'done').entry.state, 'done')
  assert.equal(memory.vault.setAffairState(task.id, 'cancelled').entry.state, 'cancelled')
  assert.deepEqual(memory.vault.setAffairState(task.id, 'stale'), { ok: false, reason: 'invalid-state' })
  assert.equal(memory.affairs.counts().cancelled, 1)
  assert.equal(audit.verify().ok, true)
})
