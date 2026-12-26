// v1 保留旧格式的验证范围，只覆盖前序摘要和原始 payload。
// v2 同时绑定版本、行序号、时间、动作和节点。旧行保持原样，不替历史元数据背书。
import { createHmac } from 'node:crypto'

const ZERO = '0'.repeat(64)
const VERSION = 2
const CHECKPOINT = 'audit_compact'

export const REQUIRED_AUDIT_OPS = Object.freeze(new Set([
  'config_change',
  'propose',
  'review_decide',
  'evolution_blocked',
  'evolution_proposed',
  'reply_tuning_blocked',
  'reply_tuning_propose',
  'reply_tuning_approve',
  'reply_tuning_reject',
  'reply_tuning_rollback',
]))

// 审批、接收和配置变更可能已有外层事务。只提交或回退此处拥有的保存点。
function atomic(db, operation) {
  db.exec('SAVEPOINT audit_change')
  try {
    const result = operation()
    db.exec('RELEASE audit_change')
    return result
  } catch (error) {
    // SQLite 可能已经自行回退了整个事务。保留最初的失败原因。
    try { db.exec('ROLLBACK TO audit_change; RELEASE audit_change') } catch {}
    throw error
  }
}

function checkpoint(row) {
  let data
  try { data = JSON.parse(row.payload) } catch { return null }
  if (!Number.isSafeInteger(data?.count) || data.count <= 0 ||
      !Number.isSafeInteger(data.throughId) || data.throughId < data.count || data.throughId >= row.id ||
      typeof data.throughHash !== 'string' || !/^[0-9a-f]{64}$/.test(data.throughHash) ||
      !Number.isSafeInteger(data.at) || (row.version === VERSION && data.at !== row.ts)) return null
  return data
}

export function ensureAuditSchema(db) {
  atomic(db, () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        op TEXT NOT NULL,
        node_id TEXT,
        prev_hash TEXT,
        record_hash TEXT,
        payload TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE IF NOT EXISTS audit_log_tip (
        singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
        last_id INTEGER NOT NULL,
        last_hash TEXT NOT NULL
      );
    `)
    if (!db.prepare('PRAGMA table_info(audit_log)').all().some(c => c.name === 'version')) {
      db.exec('ALTER TABLE audit_log ADD COLUMN version INTEGER NOT NULL DEFAULT 1')
    }
  })
}

export function createAudit(db, secret, { now = Date.now, isEnabled = () => true } = {}) {
  ensureAuditSchema(db)

  const insert = db.prepare(`INSERT INTO audit_log
    (id, ts, op, node_id, prev_hash, record_hash, payload, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
  const last = db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 1')
  const all = db.prepare('SELECT * FROM audit_log ORDER BY id')
  const size = db.prepare('SELECT COUNT(*) c FROM audit_log')
  // 独立记录最近一次提交的链尾，用于检测末尾记录缺失；其作用域限于本库。
  const tip = db.prepare('SELECT last_id, last_hash FROM audit_log_tip WHERE singleton=1')
  const remember = db.prepare(`INSERT INTO audit_log_tip(singleton, last_id, last_hash) VALUES (1, ?, ?)
    ON CONFLICT(singleton) DO UPDATE SET last_id=excluded.last_id, last_hash=excluded.last_hash`)

  function sign(row) {
    const data = row.version === 1 ? row.prev_hash + row.payload :
      JSON.stringify(['audit_log', VERSION, row.id, row.ts, row.op, row.node_id, row.prev_hash, row.payload])
    return createHmac('sha256', secret).update(data).digest('hex')
  }

  function valid(row) {
    return (row.version === 1 || row.version === VERSION) &&
      Number.isSafeInteger(row.id) && row.id > 0 && Number.isSafeInteger(row.ts) &&
      typeof row.op === 'string' && (row.node_id === null || typeof row.node_id === 'string') &&
      typeof row.payload === 'string' && typeof row.prev_hash === 'string' &&
      row.record_hash === sign(row)
  }

  function matchesTip(row) {
    const saved = tip.get()
    if (!saved) return !row || row.version === 1
    return row?.version === VERSION && row.id === saved.last_id && row.record_hash === saved.last_hash
  }

  function append(op, nodeId, payload, ts) {
    const previous = last.get()
    if (!matchesTip(previous) || (previous && !valid(previous))) throw new Error('audit-invalid-tail')
    // 首次升级只验证旧链，不重新写入旧记录。日常写入只检查上一条和本次写入。
    if (previous?.version === 1 && !verify().ok) throw new Error('audit-invalid-legacy-log')
    const row = {
      id: (previous?.id ?? 0) + 1, version: VERSION, ts, op, node_id: nodeId,
      prev_hash: previous?.record_hash ?? ZERO, payload: JSON.stringify(payload),
    }
    if (!Number.isSafeInteger(row.id) || !Number.isSafeInteger(ts) || typeof op !== 'string' ||
        (nodeId !== null && typeof nodeId !== 'string') || typeof row.payload !== 'string') {
      throw new TypeError('audit-invalid-record')
    }
    const hash = sign(row)
    const written = insert.run(row.id, ts, op, nodeId, row.prev_hash, hash, row.payload, VERSION)
    if (written.changes !== 1 || remember.run(row.id, hash).changes !== 1) throw new Error('audit-write-failed')
    const stored = last.get()
    if (stored?.record_hash !== hash || !matchesTip(stored) || !valid(stored)) throw new Error('audit-readback-failed')
    return { recordHash: hash, prevHash: row.prev_hash }
  }

  function record(op, { nodeId = null, payload = {}, force = false } = {}) {
    if (op === CHECKPOINT) throw new Error('audit-reserved-operation')
    if (!force && !REQUIRED_AUDIT_OPS.has(op) && isEnabled() === false) {
      return { skipped: true, reason: 'audit-disabled', recordHash: null, prevHash: lastHash() }
    }
    return atomic(db, () => append(op, nodeId, payload, now()))
  }

  function verify() {
    const total = count()
    let checked = 0
    const fail = (brokenAt, reason) => ({ ok: false, brokenAt, count: total, checked, reason })
    let first, prior, compacted = null
    for (const row of all.iterate()) {
      checked++
      first ??= row
      if (prior && (row.prev_hash !== prior.record_hash || row.version < prior.version)) {
        return fail(row.id, 'invalid_predecessor')
      }
      if (!valid(row)) return fail(row.id, 'invalid_record')
      if (row.op === CHECKPOINT) {
        const marker = checkpoint(row)
        if (!marker) return fail(row.id, 'invalid_checkpoint')
        if (marker.throughHash === first.prev_hash && marker.throughId < first.id) compacted = marker
      }
      prior = row
    }
    if (first && first.prev_hash !== ZERO && !compacted) return fail(first.id, 'truncated_without_checkpoint')
    if (!matchesTip(prior)) return fail(tip.get()?.last_id ?? prior?.id, 'invalid_tail')
    return { ok: true, count: total, compacted }
  }

  // 只能删连续过期的前缀。遇到第一条尚需保留的记录立即停止，即使后面的时间戳有回拨。
  const candidates = db.prepare('SELECT id, ts, record_hash FROM audit_log ORDER BY id LIMIT ?')
  const remove = db.prepare('DELETE FROM audit_log WHERE id <= ?')
  function compact({ beforeTs, keepMin = 500, dryRun = false } = {}) {
    if (!Number.isFinite(beforeTs) || !Number.isSafeInteger(keepMin) || keepMin < 0) return { pruned: 0 }
    return atomic(db, () => {
      const total = count()
      if (total <= keepMin) return { pruned: 0 }
      let boundary, pruned = 0
      for (const row of candidates.iterate(total - keepMin)) {
        if (row.ts >= beforeTs) break
        boundary = row
        pruned++
      }
      if (!boundary) return { pruned: 0 }
      if (!verify().ok) throw new Error('audit-invalid-before-compaction')
      const throughId = boundary.id
      if (dryRun) return { pruned, throughId }

      const at = now()
      const marker = { count: pruned, throughId, throughHash: boundary.record_hash, at }
      const receipt = append(CHECKPOINT, null, marker, at)
      if (remove.run(throughId).changes !== pruned) throw new Error('audit-delete-failed')
      const after = verify()
      if (!after.ok || after.count !== total - pruned + 1 || after.compacted?.throughId !== throughId ||
          after.compacted.throughHash !== marker.throughHash || receipt.recordHash !== lastHash()) {
        throw new Error('audit-invalid-after-compaction')
      }
      return { pruned, throughId }
    })
  }

  function count() { return size.get().c }
  function lastHash() { return last.get()?.record_hash ?? null }

  function previewCompact(options) { return compact({ ...options, dryRun: true }) }

  return { record, verify, compact, previewCompact, count, lastHash }
}
