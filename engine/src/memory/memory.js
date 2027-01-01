// src/memory/memory.js
// 记忆模块 —— 结构同灵枢（节点分层/CCG/验证基底），但存储为 sqlite。
//
// 提供：add / read / get / update / silence（沉寂≠删除）/ reactivate
// 能被单实例大脑直接调用（不依赖灵枢插件运行时）。

import { iterateRows } from '../core/store.js'
import { LAYERS, SCHEMA_SQL } from './schema.js'
import { canIndexArchive, createColdStore, ensureArchiveSchema, MEMORY_TIERS, sourcesOf } from './archive.js'
import { createAffairs } from './affairs.js'
import { visibleSessions } from '../core/experience.js'
import { currentFact, linkedCorrection } from './corrections.js'
import { validSource } from './reply.js'
import { randomUUID } from 'node:crypto'

export function createMemory(db, { config = {}, now = Date.now, holds = () => false, onDetach = () => {}, onRestore, onHide, retireContact, withdrawContact, audit } = {}) {
  db.exec(SCHEMA_SQL)
  ensureArchiveSchema(db)
  // 同一问题在新的经历或撤回之后应重新检索。此计数只使内存缓存失效，不承担持久化语义。
  let revision = 0
  const dataVersion = db.prepare('PRAGMA data_version')
  const version = () => [revision, dataVersion.get().data_version]
  function transaction(fn) {
    db.exec('SAVEPOINT memory_change')
    try {
      const result = fn()
      if (result?.then) throw new TypeError('记忆事务回调必须同步完成')
      db.exec('RELEASE memory_change')
      return result
    } catch (cause) {
      db.exec('ROLLBACK TO memory_change; RELEASE memory_change')
      throw cause
    }
  }
  const detach = ids => {
    if (!ids.size) return
    revision++
    onDetach(ids)
  }
  const index = createAffairs(db, { now, config, hydrate })
  const affairs = { ...index, observe:observeAffair }
  const rootOf = m => m.tags?.find(t=>t.startsWith('source-id:'))?.slice(10) || m.id
  const affairState = m => affairs.status(rootOf(m))?.state
  const held = id => holds(id) || affairs.holds(id)
  const cold = createColdStore(db, { now, config, transaction, hydrate, holds:held, audit, detach, onHide,
    affair: affairs.status,
    metadataOf: vaultMetadata,
    searchable: m => !affairs.obsoleteEvidence(m.id) && canIndexArchive(m, memoryMetadata(m)) })

  // 明确改口时只作废同一事项被替代的结论，保留原始待办。清除旧结论衍生的摘记、索引和副本。
  const priorResults = db.prepare(`SELECT old.evidence_id AS id FROM memory_affairs current
    JOIN memory_affairs old ON old.item_id=current.item_id AND old.evidence_id!=old.item_id
    WHERE current.evidence_id=? AND current.state!='mention' AND old.state!='mention'
      AND old.evidence_id!=current.evidence_id AND (old.at<current.at OR (old.at=current.at AND old.rowid<current.rowid))
    ORDER BY old.at DESC,old.rowid DESC LIMIT 1`)
  function observeAffair(m, afterCommit) {
    let removed
    const changed = transaction(() => {
      if (!index.observe(m)) return false
      const old = priorResults.get(m.id)
      if (old && index.obsoleteEvidence(old.id)) removed = cold.invalidate(old.id)
      return true
    })
    if (changed) revision++
    if (removed?.size) {
      if (afterCommit) afterCommit.push(()=>detach(removed))
      else detach(removed)
    }
    return changed
  }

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
    nonApplicable = [], createdAt = now(), silent = false }) {

    if (!LAYERS.includes(layer)) {
      throw new Error(`未知记忆层：${layer}`)
    }
    const nid = id || `${layer}_${randomUUID().slice(0, 8)}`
    insert.run(
      nid, layer, content, createdAt, now(), importance,
      verificationBasis, verificationState, protectedFlag ? 1 : 0, sensitivity, session,
      JSON.stringify(tags), JSON.stringify(conditionSpace), JSON.stringify(nonApplicable),
      0, 0, silent ? 1 : 0
    )
    cold.track(nid, tags)
    if (layer === 'contextual' && !silent && session && !sourcesOf(tags).length) affairs.track({id:nid})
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

  // 已整理的近期原件仍能回答“我刚说了什么”。普通沉寂、撤销和冷档无此权限。
  const settled = new Map()
  function getForReply(id, sessions) {
    if (!Array.isArray(sessions) || !sessions.length || sessions.length > 32) return null
    const hot = getForSessions(id,sessions)
    if (hot) return hot
    const n = sessions.length
    if (!settled.has(n)) settled.set(n, db.prepare(`SELECT n.* FROM memory_settled s JOIN nodes n ON n.id=s.id
      WHERE s.id=? AND n.layer='contextual' AND n.silenced=1 AND s.reason='consolidated'
        AND n.session IN (${sessions.map(() => '?').join(',')})`))
    const row = settled.get(n).get(id, ...sessions)
    return row ? { ...hydrate(row), settled:true, silenced:false } : null
  }

  function update(id, patch) {
    const cur = get(id)
    if (!cur || cur.archived) return null
    const next = { ...cur, ...patch }
    updateStmt.run(
      next.content, now(), next.importance, next.verificationBasis,
      next.verificationState, next.protected ? 1 : 0, next.sensitivity,
      JSON.stringify(next.tags), JSON.stringify(next.conditionSpace),
      JSON.stringify(next.nonApplicable), id
    )
    if (patch.tags) cold.track(id, next.tags)
    if (next.content !== cur.content || (!cur.tags.includes('superseded') && next.tags.includes('superseded'))) {
      detach(cold.invalidate(id, false))
    }
    revision++
    return get(id)
  }

  function list({ layer = null, limit = 100, filter = null, sessions, containsAny = [], tagAny = [] } = {}, reply = false, start = 0) {
    const unlimited = limit === null || limit === Infinity
    if (!unlimited && (!Number.isFinite(limit) || limit <= 0)) return []
    const clauses = [reply && sessions ? `(silenced = 0 OR (layer='contextual' AND id IN
      (SELECT id FROM memory_settled WHERE reason='consolidated')))` : 'silenced = 0']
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
    const batch = (filter || unlimited) ? 200 : limit
    for (let offset = start; ; offset += batch) {
      const rows = stmt.all(...args, batch, offset)
      for (const row of rows) {
        const item = hydrate(row)
        if (reply && item.silenced) { item.settled = true; item.silenced = false }
        if (!filter || filter(item)) result.push(item)
        if (!unlimited && result.length === limit) return result
      }
      if (rows.length < batch) return result
    }
  }

  // 夜间分段扫描复用 list 的排序，每次让步前都已取完当前页，不跨轮持有游标。
  async function contextualInTurns(filter, pause, limit = null) {
    const result = []
    const size = 96
    for (let start = 0; ; start += size) {
      if (!await pause()) return null
      const page = list({layer:'contextual', limit:size}, false, start)
      for (const item of page) {
        if (filter(item)) result.push(item)
        if (result.length === limit) return result
      }
      if (page.length < size) return result
    }
  }

  // 沉寂：可及性降到 0 但深度保留（对应「沉寂≠删除」）
  function silence(id, reason) {
    if (reason === 'consolidated' || reason === 'reflected') {
      return transaction(() => {
        if (!db.prepare("UPDATE nodes SET silenced=1 WHERE id=? AND layer='contextual' AND silenced=0").run(id).changes) return false
        db.prepare('INSERT OR REPLACE INTO memory_settled(id,reason) VALUES (?,?)').run(id,reason)
        revision++
        return true
      })
    }
    const original=get(id)
    if (!original) return false
    let afterCommit
    const affected=transaction(() => {
      const ids=cold.invalidate(id)
      afterCommit=withdrawContact?.(original.session,id)
      return ids
    })
    afterCommit?.()
    detach(affected)
    return true
  }

  // 复燃：被共现激活，恢复可见
  function reactivate(id) {
    const m = get(id)
    if (!m || m.archived || m.tags.includes('superseded') || affairs.obsoleteEvidence(id) || !validParents(m)) return false
    const changed = db.prepare("UPDATE nodes SET silenced = 0 WHERE id = ? AND layer!='archive'").run(id).changes > 0
    if (changed) db.prepare('DELETE FROM memory_settled WHERE id=?').run(id)
    if (changed) revision++
    return changed
  }

  // 只从成功回复调用，合并同一轮重复引用。引用摘记也保护同窗原件，检索和扫库不续期。
  const used = db.prepare(`UPDATE nodes SET access_count=access_count+1, last_access=max(coalesce(last_access,0),?)
    WHERE id=? AND layer NOT IN ('archive','rejected') AND (silenced=0 OR id IN (SELECT id FROM memory_settled))`)
  const parents = db.prepare(`SELECT s.parent FROM memory_sources s JOIN nodes c ON c.id=s.child
    JOIN nodes p ON p.id=s.parent AND p.session IS c.session WHERE s.child=?`)
  function touch(id) {
    const ids = new Set(Array.isArray(id) ? id : [id])
    const at = now()
    transaction(() => {
      for (const key of ids) {
        if (!used.run(at,key).changes) continue
        for (const row of parents.all(key)) ids.add(row.parent)
      }
    })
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

  const parentInSession = db.prepare('SELECT * FROM nodes WHERE id=? AND session IS ?')
  const wasSettled = db.prepare('SELECT 1 FROM memory_settled WHERE id=?')
  function validParents(m, seen = new Set()) {
    if (affairs.obsoleteEvidence(m.id)) return false
    const parents = sourcesOf(m.tags ?? [])
    if (!parents.length) return true
    if (seen.has(m.id) || seen.size > 12) return false
    const branch = new Set(seen).add(m.id)
    for (const id of parents) {
      const row = parentInSession.get(id,m.session ?? null)
      const p = row && hydrate(row)
      if (!p || p.archived || p.layer === 'rejected' || p.verificationState === 'rejected' || p.tags.includes('superseded')
        || p.tags.some(t=>t.startsWith('bound-replacement:'))
        || (p.silenced && !wasSettled.get(id))
        || !validParents(p,branch)) return false
    }
    return true
  }
  const detached = db.prepare(`SELECT 1 FROM nodes n WHERE id=? AND
    (layer='archive' OR (silenced=1 AND NOT EXISTS (SELECT 1 FROM memory_settled WHERE id=n.id)))`)
  const isDetached = id => !!detached.get(id)

  const hot = MEMORY_TIERS.filter(([tier]) => tier !== 'archive')
  const heat = new Map(hot.flatMap(([tier,layers]) => layers.map(layer => [layer,tier])))
  const TIER_MAP = Object.fromEntries(hot)
  const visibleHot = '(silenced=0 OR id IN (SELECT id FROM memory_settled))'
  const protect = db.prepare(`UPDATE nodes SET protected=?, updated_at=? WHERE id=?
    AND layer NOT IN ('archive','rejected') AND ` + visibleHot)
  const sourceReader = { getForReply, getForSessions, validParents }
  const recordTypes = new Set(['speech','work','derived','summary','retelling','generalization','reflection'])

  // 管理页复用当前可见范围与来源判据，仅输出分类，不携带会话号、父记录或替换内容。
  function vaultMetadata(m) {
    const meta = memoryMetadata(m)
    const recordType = recordTypes.has(meta.recordType) ? meta.recordType : 'unknown'
    const derived = sourcesOf(m.tags).length > 0 || !['speech','unknown'].includes(recordType)
    const sessions = visibleSessions(config, m.session)
    const replaced = m.tags.includes('superseded') || affairs.obsoleteEvidence(m.id) ||
      (linkedCorrection(m) && !currentFact(m,sourceReader,sessions))
    const validity = replaced ? 'superseded' : validSource(m,sourceReader,sessions) ? 'current' : 'invalid'
    return { origin:meta.origin, recordType, derived, validity }
  }

  function hotRows(layers, id) {
    const values = layers.map(() => '?').join(',')
    const query = 'SELECT * FROM nodes WHERE layer IN (' + values + ') AND ' + visibleHot
    if (id !== undefined) return db.prepare(query + ' AND id=?').get(...layers,id)
    return iterateRows(db.prepare(query + ' ORDER BY protected DESC, created_at DESC, rowid DESC'), ...layers)
  }
  function bodyOf(m) {
    const prefix = m.session ? '[' + m.session + '] ' : ''
    return prefix && m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content
  }
  function hotView(m, preview) {
    const content = bodyOf(m)
    const tier = heat.get(m.layer)
    return {
      id:m.id, tier, layer:m.layer, ...(preview ? {} : {content}),
      preview:content.slice(0,120), chars:content.length,
      createdAt:m.createdAt, updatedAt:m.updated_at, protected:m.protected,
      importance:m.importance, ...vaultMetadata(m),
      canWithdraw:m.layer !== 'anchor' && !m.protected,
      archiveDecision:tier === 'recent' ? cold.decision(m.id) : null,
    }
  }

  const bump = () => { revision++ }
  const vault = {
    archivedItem: cold.archivedItem,
    list({ tier = 'recent', q = '', limit = 25, offset = 0, preview = false } = {}) {
      if (tier === 'archive') return { ok:true, tier, ...cold.listArchived({limit,offset,q,preview}) }
      if (tier !== 'hot' && !Object.hasOwn(TIER_MAP,tier)) return { ok:false, reason:'invalid-tier' }
      const needle = String(q ?? '').trim().toLowerCase()
      if (tier === 'hot' && !needle) return { ok:false, reason:'invalid-query' }
      const layers = tier === 'hot' ? [...heat.keys()] : TIER_MAP[tier]
      const cap = Number.isSafeInteger(limit) ? Math.max(1, Math.min(50, limit)) : 25
      const skip = Number.isSafeInteger(offset) ? Math.max(0, tier === 'recent' ? offset : Math.min(10000, offset)) : 0
      let total = 0
      const items = []
      for (const row of hotRows(layers)) {
        if (needle && !bodyOf(row).toLowerCase().includes(needle)) continue
        if (total++ < skip || items.length >= cap) continue
        items.push(hotView(hydrate(row),preview))
      }
      return {ok:true, tier, total, items}
    },
    detail(tier,id) {
      if (typeof id !== 'string' || !id.trim()) return null
      if (tier === 'archive') return cold.archiveDetail(id)
      if (!Object.hasOwn(TIER_MAP,tier)) return null
      const row = hotRows(TIER_MAP[tier],id)
      return row ? hotView(hydrate(row),false) : null
    },
    setProtected(id, value) {
      if (typeof id !== 'string' || !id.trim() || typeof value !== 'boolean') return { ok:false, reason:'invalid-input' }
      const result = transaction(() => {
        if (protect.run(Number(value),now(),id).changes !== 1) return {ok:false, reason:'not-found'}
        if (value) onHide?.(new Set([id]))
        audit?.record('memory_protect', {nodeId:id, payload:{protected:value, actor:'owner'}})
        return {ok:true, id, protected:value}
      })
      if (result.ok) bump()
      return result
    },
    withdraw(id,actor='owner') {
      if (actor!=='owner' && actor!=='onebot') return {ok:false,reason:'invalid-input'}
      if (typeof id !== 'string' || !id.trim()) return {ok:false, reason:'not-found'}
      if (get(id)?.archived) return cold.withdrawArchived(id,actor)
      let affected,afterCommit
      const result = transaction(() => {
        const m = get(id)
        if (!m || m.archived || (m.silenced && !wasSettled.get(id))) return {ok:false, reason:'not-found'}
        if (m.layer === 'anchor' || m.protected) return {ok:false, reason:'protected'}
        affected = cold.invalidate(id)
        afterCommit=withdrawContact?.(m.session,id)
        audit?.record('memory_withdraw', {nodeId:id, payload:{layer:m.layer, actor}})
        return {ok:true, id}
      })
      if (result.ok) { afterCommit?.(); detach(affected) }
      return result
    },
    restoreArchive(id) {
      const r = cold.restore(id)
      if (r.ok) {
        bump()
        onRestore?.(id)
      }
      return r
    },
    sweepArchive() {
      const r = cold.sweep()
      if (r.moved > 0) bump()
      return { ok: true, moved: r.moved }
    },
    listAffairs({ states, q = '', limit = 50, offset = 0 } = {}) {
      return { ok: true, ...affairs.listAll({ states, q, limit, offset }) }
    },
    setAffairState(id, state) {
      const removed = new Set()
      let afterCommit
      const r = transaction(() => {
        const result = affairs.setState(id, state, { audit })
        if (!result.ok || !result.changed) return result
        // 只有受控状态变更签发的结案凭据可以撤销同源提醒，失败时连同审计和状态一并回退。
        if (result.entry.id === id && result.entry.closedBy) {
          afterCommit = retireContact?.(get(id).session, result.entry.closedBy)
        }
        const olds = db.prepare(`SELECT n.id FROM memory_affairs a JOIN nodes n ON n.id = a.evidence_id
          WHERE a.item_id = ? AND a.evidence_id != a.item_id`).all(id)
        for (const old of olds) {
          if (index.obsoleteEvidence(old.id)) for (const k of cold.invalidate(old.id)) removed.add(k)
        }
        return result
      })
      if (r.ok && r.changed) {
        bump()
        if (removed.size) onDetach(removed)
        afterCommit?.()
      }
      return r
    },
  }

  return { add, get, getForSessions, getForReply, update, list, listForReply: opts => list(opts,true),
    all, contextualInTurns, silence, reactivate, touch, count, version, transaction, validParents, isDetached,
    affairs, affairState, held, tiers: cold.tiers, vault,
    archiveDue: cold.sweep, archiveDecision: cold.decision, archiveMatches: cold.find, archivedForReply: cold.archivedForReply }
}

function hydrate(row) {
  const tags = safeParse(row.tags, [])
  return {
    ...row,
    ...(row.layer === 'archive' ? { archived:true } : {}),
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
  if (recordType === 'speech' && (m.raw || m.stage > 0 ||
    (tags.includes('retold') && !tags.includes('retell-checked:v4')))) recordType = 'retelling'
  const recordAt = m.recordAt ?? m.at ?? m.createdAt ?? null
  const valid = typeof recordAt === 'number' && Number.isFinite(recordAt) && Number.isFinite(new Date(recordAt).getTime())
  return { origin, recordType, speaker: recordType === 'speech' ? origin : null,
    at: recordType === 'speech' && valid ? recordAt : null, recordAt: valid ? recordAt : null }
}

// 无来源标记的旧资料也可能记录完整工作请求。原话、摘记和旧日结使用同一判定。
const taskWords = /配置|文件|脚本|代码|插件|仓库|项目|部署|编译|回归|测试|接口|安装包|命令|日志|报错|数据库|修复|周报|报表|预算|合同|成本|字段|发布说明|发票|报价|客户|订单|薪资|薪酬|工资(?:单|表|明细)|考勤|人事档案|员工|加班费|毛利|财务|参会者|参会人|部门代号|内部(?:资料|材料|数据|代号|编号)|[a-z0-9_-]+\.(?:js|ts|py|ya?ml|json)\b/iu
const taskOperation = /导出|导入|上传|调取|核对|校对|核算|审核|统计|汇总|生成|执行|提交|审批|分发|转发|抄送|发布|部署|修复|跑通/u
const taskAction = /请|帮我|麻烦|把|将|改为|改成|保存|修改|删除|更新|分析|整理|检查/u
const dailyLife = /我叫|名字|生日|生辰|喜欢|讨厌|过敏|忌口|早安|晚安|想你|开心|难过|心情|吃饭|见面|碰头|集合|散步|约好|约会|聚餐|聚会|休息(?!室|日|区|站)|放松|野餐|探亲|回家|出去玩|家里?玩|周末(?:见|愉快|快乐|(?:我们?|咱们)?(?:想|要|打算|准备|会)?去)|明天见/u
const familyLife = /(?:陪|和|跟|看望|照顾|带|留给)(?:我的?)?(?:家人|父母|爸妈|爸爸|妈妈|爸|妈|爷爷|奶奶|外公|外婆|孩子|女儿|儿子)/u
const ordinary = text => dailyLife.test(text) || familyLife.test(text)

export function workInstruction(text, workMode = false) {
  // 只放行没有项目、接收人、数值或具体内容的个人日程陈述。工具结果和明确的工作标记仍优先。
  if (/^(?:我(?:的)?(?:生日|生辰|休假|放假|开学|毕业|搬家)(?:那天|当天)|(?:周末|假期|过节)我)(?:还|也)?(?:得|要|需要)(?:值班|开会|加班|交(?:日|周|月|年)报)[。！!]*$/u.test(text.trim())) return false
  if (/门禁码|验证码|口令|私钥|访问密钥|密码|内部编号|内部代号|保密资料/u.test(text)) return true
  if (taskWords.test(text)) return workMode || taskAction.test(text) || taskOperation.test(text)
  // 工作模式里只把有明确日常含义的话按普通私聊处理。无法判定的输入留在原窗口。
  if (!workMode) return false
  if (taskOperation.test(text) || /^(?:请|帮我|麻烦|把|将)/u.test(text.trim()) || !ordinary(text)) return true
  // “周末见”不能替同句中的工作请求放行；“周末请爸妈吃饭”本身就是生活安排。
  return text.split(/[，,。；;！？!?\n]/u).some(part => {
    const request = /(?<!邀)请(?!假|客)|帮我|麻烦你|替我|^\s*(?:麻烦|把|将|改为|改成|保存|修改|删除|更新|分析|整理|检查)/u.exec(part)
    if (!request) return false
    // 只有能明确识别的请客安排例外，任务对象里的“名字”“见面”等词不能扩大权限。
    const rest=part.slice(request.index + request[0].length).trim()
    return request[0]!=='请' || !/^(?:爸妈|父母|爸爸|妈妈|家人|朋友|大家|你|他|她)(?:一起)?(?:吃饭|吃个饭|聚餐|喝茶|喝咖啡)[吧呀啊啦]?$/.test(rest)
  })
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
