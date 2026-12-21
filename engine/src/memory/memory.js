// src/memory/memory.js
// 记忆模块 —— 结构同灵枢（节点分层/CCG/验证基底），但存储为 sqlite。
//
// 提供：add / read / get / update / silence（沉寂≠删除）/ reactivate
// 能被单实例大脑直接调用（不依赖灵枢插件运行时）。

import { LAYERS, LAYER_TIER, SCHEMA_SQL } from './schema.js'
import { randomUUID } from 'node:crypto'

export function createMemory(db) {
  db.exec(SCHEMA_SQL)

  const insert = db.prepare(`
    INSERT INTO nodes (id, layer, content, created_at, updated_at, importance,
      verification_basis, verification_state, protected, sensitivity, session,
      tags, condition_space, non_applicable_conditions, access_count, last_access, silenced)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)

  const updateStmt = db.prepare(`
    UPDATE nodes SET content=?, updated_at=?, importance=?, verification_basis=?,
      verification_state=?, protected=?, sensitivity=?, tags=?, condition_space=?,
      non_applicable_conditions=?
    WHERE id=?
  `)

  function add({ id, layer = 'contextual', content, importance = 0.5,
    verificationBasis = null, verificationState = 'unverified', protectedFlag = false,
    sensitivity = 'internal', session = null, tags = [], conditionSpace = {},
    nonApplicable = [], createdAt = Date.now(), silent = false }) {

    if (!LAYERS.includes(layer)) {
      throw new Error(`未知记忆层：${layer}`)
    }
    const nid = id || `${layer}_${randomUUID().slice(0, 8)}`
    const now = Date.now()
    insert.run(
      nid, layer, content, createdAt, now, importance,
      verificationBasis, verificationState, protectedFlag ? 1 : 0, sensitivity, session,
      JSON.stringify(tags), JSON.stringify(conditionSpace), JSON.stringify(nonApplicable),
      0, 0, silent ? 1 : 0
    )
    return { id: nid, layer, content }
  }

  function get(id) {
    const row = db.prepare('SELECT * FROM nodes WHERE id = ?').get(id)
    if (!row) return null
    return hydrate(row)
  }

  function update(id, patch) {
    const cur = get(id)
    if (!cur) return null
    const next = { ...cur, ...patch }
    updateStmt.run(
      next.content, Date.now(), next.importance, next.verificationBasis,
      next.verificationState, next.protected ? 1 : 0, next.sensitivity,
      JSON.stringify(next.tags), JSON.stringify(next.conditionSpace),
      JSON.stringify(next.nonApplicable), id
    )
    return get(id)
  }

  function list({ layer = null, limit = 100, filter = null, sessions, containsAny = [] } = {}) {
    if (limit <= 0) return []
    const clauses = ['silenced = 0']
    const args = []
    if (layer) { clauses.push('layer = ?'); args.push(layer) }
    // 在 SQLite 内先限定授权范围。新会话或历史巨大的用户不必把别人的记忆搬进进程。
    if (sessions !== undefined) {
      if (!Array.isArray(sessions) || !sessions.length) return []
      const ids = [...new Set(sessions.filter((id) => typeof id === 'string'))]
      const alternatives = []
      if (ids.length) {
        alternatives.push('session IN (' + ids.map(() => '?').join(',') + ')')
        args.push(...ids)
      }
      if (sessions.includes(null)) alternatives.push('session IS NULL')
      if (!alternatives.length) return []
      clauses.push('(' + alternatives.join(' OR ') + ')')
    }
    // Optional scoped literal fallback. Terms stay bound parameters; callers use this only
    // after the recent candidate window is full and cannot satisfy the requested result count.
    const terms = Array.isArray(containsAny)
      ? [...new Set(containsAny.filter((term) => typeof term === 'string' && term.length >= 2))].slice(0, 32)
      : []
    let order = 'created_at DESC, rowid DESC'
    if (terms.length) {
      clauses.push('(' + terms.map(() => 'instr(content, ?) > 0').join(' OR ') + ')')
      args.push(...terms)
      order = terms.map(() => '(instr(content, ?) > 0)').join(' + ') + ' DESC, created_at DESC, rowid DESC'
      args.push(...terms)
    }
    const stmt = db.prepare('SELECT * FROM nodes WHERE ' + clauses.join(' AND ')
      + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?')
    const result = []
    const batch = filter ? 200 : limit
    for (let offset = 0; ; offset += batch) {
      const rows = stmt.all(...args, batch, offset)
      for (const row of rows) {
        const item = hydrate(row)
        if (!filter || filter(item)) result.push(item)
        if (result.length === limit) return result
      }
      if (!filter || rows.length < batch) return result
    }
  }

  // 沉寂：可及性降到 0 但深度保留（对应「沉寂≠删除」）
  function silence(id) {
    return db.prepare('UPDATE nodes SET silenced = 1 WHERE id = ?').run(id).changes > 0
  }

  // 复燃：被共现激活，恢复可见
  function reactivate(id) {
    return db.prepare('UPDATE nodes SET silenced = 0 WHERE id = ?').run(id).changes > 0
  }

  function touch(id) {
    db.prepare('UPDATE nodes SET access_count = access_count + 1, last_access = ? WHERE id = ?')
      .run(Date.now(), id)
  }

  // 全库遍历（不含沉寂）：向量建库、整理这类「覆盖整个记忆」的操作用。
  // 注意：这和「召回」不是一回事——召回要限制 top N，建库要覆盖全库。
  function all() {
    return db.prepare('SELECT * FROM nodes WHERE silenced = 0 ORDER BY created_at DESC').all().map(hydrate)
  }

  function count({ layer = null } = {}) {
    const row = layer
      ? db.prepare('SELECT COUNT(*) c FROM nodes WHERE layer = ?').get(layer)
      : db.prepare('SELECT COUNT(*) c FROM nodes').get()
    return row.c
  }

  return { add, get, update, list, all, silence, reactivate, touch, count }
}

function hydrate(row) {
  return {
    ...row,
    protected: !!row.protected,
    silenced: !!row.silenced,
    tags: safeParse(row.tags, []),
    conditionSpace: safeParse(row.condition_space, {}),
    nonApplicable: safeParse(row.non_applicable_conditions, []),
    verificationBasis: row.verification_basis ?? null,
    verificationState: row.verification_state ?? 'unverified',
    importance: Number(row.importance) || 0,
    createdAt: row.created_at !== null && row.created_at !== '' && Number.isFinite(Number(row.created_at))
      && Number.isFinite(new Date(Number(row.created_at)).getTime()) ? Number(row.created_at) : null,
  }
}

// origin 是材料来源，不是事实主体；只有可追溯原话才有发言锚。
export function memoryMetadata(m) {
  const tags = m.tags || []
  const origin = m.origin ?? (tags.includes('origin:self') ? 'self' : tags.includes('origin:user') ? 'user' : null)
  let recordType = m.recordType || tags.find((t) => t.startsWith('record:'))?.slice(7)
  if (!recordType) {
    recordType = m.kind || m.semantic || /^#/.test(m.content || '') || (m.layer && m.layer !== 'contextual')
      ? 'derived' : origin ? 'speech' : 'unknown'
    // 旧工作碎片未区分类型，不能冒充助手说过的话。
    if (origin === 'self' && tags.some((t) => t.startsWith('why:干活'))) recordType = 'work'
  }
  if (recordType === 'speech' && (m.raw || m.stage > 0)) recordType = 'retelling'
  const recordAt = m.recordAt ?? m.at ?? m.createdAt ?? null
  const valid = typeof recordAt === 'number' && Number.isFinite(recordAt) && Number.isFinite(new Date(recordAt).getTime())
  return { origin, recordType, speaker: recordType === 'speech' ? origin : null,
    at: recordType === 'speech' && valid ? recordAt : null, recordAt: valid ? recordAt : null }
}

export function formatMemoryLabel(m, timezone = 'Asia/Shanghai') {
  const meta = memoryMetadata(m)
  const source = meta.origin === 'user' ? '用户' : meta.origin === 'self' ? '助手' : '未知'
  if (meta.recordType !== 'speech') {
    const type = { summary: '整理摘要', work: '工作记录', reflection: '反思', generalization: '泛化', retelling: '复述' }[meta.recordType]
    return `${type || (meta.recordType === 'unknown' ? '来源未知；发言时间：时间未知' : '衍生记录')}；材料来源：${source}；无可靠发言锚`
  }
  let time = '时间未知'
  let zone = timezone || 'Asia/Shanghai'
  if (meta.at !== null) {
    const options = { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    let dates
    try { dates = new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: zone }) }
    catch { zone = 'Asia/Shanghai'; dates = new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: zone }) }
    time = dates.format(new Date(meta.at))
  }
  return `${source === '未知' ? '来源未知' : source + '发言'}；发言时间：${time}（${zone}）`
}

function safeParse(s, fallback) {
  try { return JSON.parse(s) } catch { return fallback }
}
