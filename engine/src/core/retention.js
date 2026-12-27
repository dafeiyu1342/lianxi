// src/core/retention.js
// 日志清理 —— 定期清掉长期积累、没有用了的记录，防止数据库和快照无限膨胀。
//
// 实时显示数据（面板每秒读状态）、主循环每秒写审计，会让下面这几类东西只增不减：
//   events      事件流水
//   evidence    因果证据里已经「消化」过的（已经提成边或已被判定不够，原始证据没用了）
//   review      已经裁决完的审核单（裁决本身在审计链里有记录）
//   audit       审计链：**压缩而不是删除**——先追加一条已签名的检查点，再删前缀，链不断、悄悄截断也发现得了
//   contextual  已经沉淀进知识层/心智模型、又被沉寂了的情景记录（原始流水账）
//
// 原则：
//   - 只清「已经被消化、沉寂、没受保护」的；知识层/自我层/锚点层/结构层一律不碰（沉寂≠删除）
//   - 每类单独设保留天数，0 = 这一类永不清理；总开关 retentionEnabled
//   - 清理本身留审计（只记条数，不记内容），而且只在真的清掉了东西时才记，免得「清理日志」自己又制造日志
//   - 一天最多跑一次（上次运行时间存在 meta 里，重启不会重复跑）
//   - 任何失败都不能影响主循环：run() 内部各类各自 try/catch

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { getMeta, setMeta } from './store.js'

const DAY = 24 * 3600e3

/** 默认保留天数。0 = 这一类永不清理。 */
export const RETENTION_DEFAULTS = { events: 30, evidence: 30, review: 90, audit: 180, contextual: 90 }
export const RETENTION_KINDS = Object.keys(RETENTION_DEFAULTS)

/** 最长保留 10 年；再长等于不清。 */
export const MAX_DAYS = 3650

/** 一天最多跑一次。 */
export const RUN_EVERY_MS = DAY

/** 审计链最近这么多条永远不压缩。 */
export const AUDIT_KEEP_MIN = 500

/** 清掉这么多行以上才做 VACUUM（它要重写整个库文件，不值得每次都做）。 */
const VACUUM_AT = 500

/** 已经被「沉淀 / 反思 / 泛化」消化过的情景记录才会被清；没消化的、受保护的、没沉寂的一律不动。 */
const DIGESTED_TAGS = ['consolidated', 'reflected', 'generalized']

export function createRetention({ store, audit, config, dataRoot, now = Date.now, onPurge } = {}) {
  let lastRunAt = null            // 内存缓存；真正的记录在 meta 里
  let statsCache = null           // { at, value }：面板每秒读状态，统计不能每秒都去 COUNT

  const hasTable = (name) => !!store.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)

  /** 某一类的保留天数（夹在 0 ~ MAX_DAYS，非法值回退默认）。 */
  function days(kind) {
    const raw = config.retentionDays && config.retentionDays[kind]
    const n = Number(raw)
    if (raw === undefined || raw === null || !Number.isFinite(n)) return RETENTION_DEFAULTS[kind]
    return Math.max(0, Math.min(MAX_DAYS, Math.floor(n)))
  }

  // v4 的正常整理仍可核对原件，交给归档策略决定去向。旧沉寂行仍按原来的清理设置执行。
  const digestedClause = '(' + DIGESTED_TAGS.map(() => 'tags LIKE ?').join(' OR ') + ')' +
    (hasTable('memory_settled') ? ' AND NOT EXISTS (SELECT 1 FROM memory_settled WHERE id=nodes.id)' : '')
  const digestedParams = DIGESTED_TAGS.map((t) => `%"${t}"%`)

  /** 每一类「现在能清多少」。dryRun 和真清共用同一份判据，免得预览和实际对不上。 */
  const POLICIES = {
    events: {
      table: 'events',
      count: (cutoff) => store.prepare('SELECT COUNT(*) c FROM events WHERE ts < ?').get(cutoff).c,
      purge: (cutoff) => store.prepare('DELETE FROM events WHERE ts < ?').run(cutoff).changes,
    },
    evidence: {
      table: 'cause_evidence',
      count: (cutoff) => store.prepare('SELECT COUNT(*) c FROM cause_evidence WHERE digested = 1 AND ts < ?').get(cutoff).c,
      purge: (cutoff) => store.prepare('DELETE FROM cause_evidence WHERE digested = 1 AND ts < ?').run(cutoff).changes,
    },
    review: {
      table: 'pending',
      count: (cutoff) => store.prepare("SELECT COUNT(*) c FROM pending WHERE status != 'pending' AND created_at < ?").get(cutoff).c,
      purge: (cutoff) => store.prepare("DELETE FROM pending WHERE status != 'pending' AND created_at < ?").run(cutoff).changes,
    },
    contextual: {
      table: 'nodes',
      // 情景层 + 已沉寂 + 没受保护 + 已被消化 + 沉寂后又过了 N 天
      count: (cutoff) => store.prepare(`SELECT COUNT(*) c FROM nodes WHERE layer = 'contextual' AND silenced = 1 AND protected = 0 AND updated_at < ? AND (${digestedClause})`).get(cutoff, ...digestedParams).c,
      purge: (cutoff) => store.prepare(`DELETE FROM nodes WHERE layer = 'contextual' AND silenced = 1 AND protected = 0 AND updated_at < ? AND (${digestedClause})`).run(cutoff, ...digestedParams).changes,
    },
    audit: {
      table: 'audit_log',
      count: (cutoff) => audit.previewCompact({ beforeTs: cutoff, keepMin: AUDIT_KEEP_MIN }).pruned,
      purge: (cutoff) => audit.compact({ beforeTs: cutoff, keepMin: AUDIT_KEEP_MIN }).pruned,
    },
  }

  /** 预览：每一类现在能清多少（不动任何东西）。 */
  function plan() {
    const t = now()
    const out = {}
    for (const kind of RETENTION_KINDS) {
      const d = days(kind)
      const policy = POLICIES[kind]
      if (d === 0 || !hasTable(policy.table)) { out[kind] = { days: d, wouldPurge: 0, skipped: d === 0 ? 'keep-forever' : 'no-table' }; continue }
      try {
        out[kind] = { days: d, wouldPurge: policy.count(t - d * DAY) }
      } catch (cause) {
        out[kind] = { days: d, wouldPurge: 0, error: String(cause.message || cause) }
      }
    }
    return out
  }

  /**
   * 清理。返回每一类清了多少。
   * @param {{ dryRun?: boolean, force?: boolean }} [opts] dryRun 只预览；force 无视总开关（手动清理用）。
   */
  function run({ dryRun = false, force = false } = {}) {
    if (!config.retentionEnabled && !force) return { skipped: 'disabled', purged: {}, total: 0 }
    if (dryRun) {
      const p = plan()
      const purged = Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.wouldPurge]))
      return { dryRun: true, purged, total: Object.values(purged).reduce((a, b) => a + b, 0), plan: p }
    }
    const t = now()
    const purged = {}
    const errors = {}
    for (const kind of RETENTION_KINDS) {
      const d = days(kind)
      const policy = POLICIES[kind]
      purged[kind] = 0
      if (d === 0 || !hasTable(policy.table)) continue
      try {
        purged[kind] = policy.purge(t - d * DAY)
      } catch (cause) {
        errors[kind] = String(cause.message || cause)     // 一类失败不影响别的类
      }
    }
    const total = Object.values(purged).reduce((a, b) => a + b, 0)
    if (total > 0) {
      // 回收磁盘：WAL 截断；清得多才 VACUUM（它要重写整个库文件）
      try { store.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* 回收不了不算失败 */ }
      if (total >= VACUUM_AT) { try { store.exec('VACUUM') } catch { /* 同上 */ } }
      // 清理留痕：只记条数，只在真清掉了东西时才记（清理日志自己不能又制造日志）
      try { audit.record('retention_run', { payload: { purged, at: t } }) } catch { /* 留不下痕也不能让清理失败 */ }
      try { onPurge?.(purged) } catch { /* 回调失败不影响清理 */ }
    }
    const result = { at: t, purged, total, errors: Object.keys(errors).length ? errors : undefined }
    lastRunAt = t
    try { setMeta(store, 'retention_last', JSON.stringify(result)) } catch { /* meta 写不了也不能让清理失败 */ }
    statsCache = null
    return result
  }

  function lastRun() {
    if (lastRunAt !== null) return lastRunAt
    try {
      const raw = getMeta(store, 'retention_last')
      lastRunAt = raw ? Number(JSON.parse(raw).at) || 0 : 0
    } catch {
      lastRunAt = 0
    }
    return lastRunAt
  }

  /** 主循环里每秒调：到点（距上次 ≥ 一天）才真的跑；平时只是一次数字比较。 */
  function maybeRun() {
    if (!config.retentionEnabled) return null
    if (now() - lastRun() < RUN_EVERY_MS) return null
    return run()
  }

  /** 给面板看的：开关、保留天数、上次清理、各类现有多少、库和快照的体积。60 秒缓存。 */
  function stats() {
    const t = now()
    // 缓存以「配置」为键：开关/保留天数一改立刻重算，不能让面板显示旧的设置
    const sig = JSON.stringify([config.retentionEnabled, config.retentionDays])
    if (statsCache && statsCache.sig === sig && t - statsCache.at < 60e3) return statsCache.value
    const counts = {}
    for (const [kind, table, where] of [
      ['events', 'events', ''],
      ['evidence', 'cause_evidence', ''],
      ['review', 'pending', ''],
      ['contextual', 'nodes', "WHERE layer = 'contextual'"],
    ]) {
      counts[kind] = hasTable(table) ? store.prepare(`SELECT COUNT(*) c FROM ${table} ${where}`).get().c : 0
    }
    counts.audit = audit.count()
    const sizeOf = (f) => { try { return statSync(f).size } catch { return 0 } }
    const snapDir = join(dataRoot || '', 'snapshots')
    let snaps = { count: 0, bytes: 0 }
    if (dataRoot && existsSync(snapDir)) {
      const files = readdirSync(snapDir).filter((f) => f.endsWith('.json'))
      snaps = { count: files.length, bytes: files.reduce((n, f) => n + sizeOf(join(snapDir, f)), 0) }
    }
    let last = null
    try { const raw = getMeta(store, 'retention_last'); last = raw ? JSON.parse(raw) : null } catch { last = null }
    const value = {
      enabled: !!config.retentionEnabled,
      days: Object.fromEntries(RETENTION_KINDS.map((k) => [k, days(k)])),
      last,
      counts,
      bytes: dataRoot ? sizeOf(join(dataRoot, 'state.db')) + sizeOf(join(dataRoot, 'state.db-wal')) : 0,
      snapshots: snaps,
    }
    statsCache = { at: t, sig, value }
    return value
  }

  return { run, plan, maybeRun, stats, lastRun, days }
}
