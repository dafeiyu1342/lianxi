// src/memory/memory.js
// 记忆模块 —— 结构同灵枢（节点分层/CCG/验证基底），但存储为 sqlite。
//
// 提供：add / read / get / update / silence（沉寂≠删除）/ reactivate
// 能被单实例大脑直接调用（不依赖灵枢插件运行时）。

import { LAYERS, LAYER_TIER, SCHEMA_SQL } from './schema.js'
import { randomUUID } from 'node:crypto'

export function createMemory(db) {
  db.exec(SCHEMA_SQL)
  // 同一问题在新的经历或撤回之后应重新检索。此计数只使内存缓存失效，不承担持久化语义。
  let revision = 0
  const dataVersion = db.prepare('PRAGMA data_version')
  const version = () => [revision, dataVersion.get().data_version]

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
    revision++
    return { id: nid, layer, content }
  }

  const lookup = db.prepare('SELECT * FROM nodes WHERE id = ?')
  const scopedLookups = new Map()
  function get(id) {
    const row = lookup.get(id)
    if (!row) return null
    return hydrate(row)
  }

  // 联想和向量只给 ID。先在库中限定来源，再让调用方看到正文。
  function getForSessions(id, sessions) {
    if (!Array.isArray(sessions) || !sessions.length || sessions.length > 32) return null
    const n = sessions.length
    if (!scopedLookups.has(n)) scopedLookups.set(n, db.prepare(
      `SELECT * FROM nodes WHERE id=? AND silenced=0 AND session IN (${sessions.map(() => '?').join(',')})`))
    const row = scopedLookups.get(n).get(id, ...sessions)
    return row ? hydrate(row) : null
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
    revision++
    return get(id)
  }

  function list({ layer = null, limit = 100, filter = null, sessions, containsAny = [], tagAny = [] } = {}) {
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
    // 旧记录的定向查找。检索表达式只用固定 SQL，内容和更正主题都作为绑定参数。
    const terms = Array.isArray(containsAny)
      ? [...new Set(containsAny.filter((term) => typeof term === 'string' && term.length >= 2))].slice(0, 32)
      : []
    let order = 'created_at DESC, rowid DESC'
    if (terms.length) {
      const tags = Array.isArray(tagAny) ? tagAny.filter(t => typeof t === 'string').slice(0, 8) : []
      const checks = terms.map(term => /[a-z]/i.test(term) ? 'instr(lower(content), lower(?)) > 0' : 'instr(content, ?) > 0')
        .concat(tags.map(() => 'instr(tags, ?) > 0'))
      const argsForMatch = terms.concat(tags.map(t => JSON.stringify(t)))
      clauses.push('(' + checks.join(' OR ') + ')')
      args.push(...argsForMatch)
      order = checks.map(c => '(' + c + ')').join(' + ') + ' DESC, created_at DESC, rowid DESC'
      args.push(...argsForMatch)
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
    const changed = db.prepare('UPDATE nodes SET silenced = 1 WHERE id = ?').run(id).changes > 0
    if (changed) revision++
    return changed
  }

  // 复燃：被共现激活，恢复可见
  function reactivate(id) {
    const changed = db.prepare('UPDATE nodes SET silenced = 0 WHERE id = ?').run(id).changes > 0
    if (changed) revision++
    return changed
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

  return { add, get, getForSessions, update, list, all, silence, reactivate, touch, count, version }
}

function hydrate(row) {
  const tags = safeParse(row.tags, [])
  return {
    ...row,
    protected: !!row.protected,
    silenced: !!row.silenced,
    tags: Array.isArray(tags) ? tags.filter(t => typeof t === 'string') : [],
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
  const tags = Array.isArray(m.tags) ? m.tags.filter(t => typeof t === 'string') : []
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

// 无来源标记的旧资料也可能记录完整工作请求。原话、摘记和旧日结使用同一判定。
const taskWords = /配置|文件|脚本|代码|插件|仓库|项目|部署|编译|回归|测试|接口|安装包|命令|日志|报错|数据库|修复|周报|报表|预算|合同|成本|字段|发布说明|发票|报价|客户|订单|[a-z0-9_-]+\.(?:js|ts|py|ya?ml|json)\b/iu
const taskAction = /(?:请|帮我|麻烦|把|将|改为|改成|保存|修改|删除|更新|核对|生成|执行|提交|分析|整理|上传|导出|发布|部署|检查|修复|跑通)/u

export function workInstruction(text, workMode = false) {
  // 只放行没有项目、接收人、数值或具体内容的个人日程陈述。工具结果和明确的工作标记仍优先。
  if (/^(?:我(?:的)?(?:生日|生辰|休假|放假|开学|毕业|搬家)(?:那天|当天)|(?:周末|假期|过节)我)(?:还|也)?(?:得|要|需要)(?:值班|开会|加班|交(?:日|周|月|年)报)[。！!]*$/u.test(text.trim())) return false
  if (taskWords.test(text)) return workMode || taskAction.test(text)
  // 工作模式里只把有明确日常含义的话按普通私聊处理。无法判定的输入留在原窗口。
  if (!workMode) return false
  return /^(?:请|帮我|麻烦|把|将)/u.test(text.trim())
    || !/我叫|名字|生日|生辰|喜欢|讨厌|过敏|忌口|早安|晚安|想你|开心|难过|心情|吃饭|见面|碰头|集合|散步|约好|周末|明天见/u.test(text)
}

export function localWork(m) {
  const content = m?.content ?? ''
  const prefix = '[' + m?.session + '] '
  return m?.tags?.includes('scope:work') || memoryMetadata(m).recordType === 'work'
    || workInstruction(content.startsWith(prefix) ? content.slice(prefix.length) : content)
}

export function shareable(m, meta = memoryMetadata(m)) {
  return !localWork(m) && (meta.origin === 'user' || (meta.origin === 'self' && meta.recordType === 'speech'))
}

export function formatMemoryLabel(m, timezone = 'Asia/Shanghai') {
  const meta = memoryMetadata(m)
  const source = meta.origin === 'user' ? '用户' : meta.origin === 'self' ? '助手' : '未知'
  let time = '时间未知'
  let zone = timezone || 'Asia/Shanghai'
  const at = meta.recordType === 'work' ? meta.recordAt : meta.at
  if (at !== null) {
    const options = { year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    let dates
    try { dates = new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: zone }) }
    catch { zone = 'Asia/Shanghai'; dates = new Intl.DateTimeFormat('zh-CN', { ...options, timeZone: zone }) }
    time = dates.format(new Date(at))
  }
  if (meta.recordType !== 'speech') {
    const type = { summary: '整理摘要', work: '工作记录', reflection: '反思', generalization: '泛化', retelling: '复述' }[meta.recordType]
    const stamp = meta.recordType === 'work' && at !== null ? `；记录时间：${time}（${zone}）` : ''
    return `${type || (meta.recordType === 'unknown' ? '来源未知；发言时间：时间未知' : '衍生记录')}；材料来源：${source}${stamp}；无可靠发言锚`
  }
  return `${source === '未知' ? '来源未知' : source + '发言'}；发言时间：${time}（${zone}）`
}

function safeParse(s, fallback) {
  try { return JSON.parse(s) } catch { return fallback }
}
