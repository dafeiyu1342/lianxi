// 宿主入队只能证明已经移交。只有直接来自传输适配器的回执才表示发送或送达。
// 状态按随机消息 ID 与原会话摘要匹配，不复制原文、联系人、错误详情或模型响应。
import { randomUUID } from 'node:crypto'
import { sessionKey } from './experience.js'

export const SPEAK_TTL = 30 * 60e3
const TRANSITIONS = {
  generating: ['generated', 'failed', 'cancelled'],
  generated: ['submitting', 'cancelled'],
  submitting: ['queued', 'processing', 'failed', 'unknown', 'sent', 'delivered', 'cancelled'],
  queued: ['processing', 'failed', 'unknown', 'sent', 'delivered', 'cancelled'],
  processing: ['output', 'failed', 'unknown', 'sent', 'delivered'],
  output: ['failed', 'unknown', 'sent', 'delivered'],
  unknown: ['sent', 'delivered', 'failed'],
  sent: ['delivered', 'failed'],
}

export function createDelivery({ store, now, diagnostics }) {
  store.exec(`
    CREATE TABLE IF NOT EXISTS contact_delivery (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, request_key TEXT,
      phase TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
      generated INTEGER, submitted INTEGER, queued INTEGER, output INTEGER, sent INTEGER, delivered INTEGER
    )
  `)
  const select = store.prepare('SELECT * FROM contact_delivery WHERE id=? AND scope=?')
  const latest = store.prepare('SELECT id FROM contact_delivery WHERE scope=? ORDER BY rowid DESC LIMIT 1')
  const insert = store.prepare(`INSERT INTO contact_delivery(id, scope, request_key, phase, created, updated)
    VALUES (?,?,?,'generating',?,?)`)
  const transition = store.prepare(`
    UPDATE contact_delivery SET phase=$phase, updated=$at,
      generated=CASE WHEN $phase='generated' THEN $at ELSE generated END,
      submitted=CASE WHEN $phase='submitting' THEN $at ELSE submitted END,
      queued=CASE WHEN $phase IN ('queued','processing') THEN coalesce(queued,$at) ELSE queued END,
      output=CASE WHEN $phase='output' THEN $at ELSE output END,
      sent=CASE WHEN $phase='sent' THEN $at ELSE sent END,
      delivered=CASE WHEN $phase='delivered' THEN $at ELSE delivered END
    WHERE id=$id AND phase=$previous`)
  const withdraw = store.prepare(`
    UPDATE contact_delivery SET phase='cancelled', updated=?
    WHERE scope=? AND phase IN ('generating','generated','submitting','queued') RETURNING submitted`)
  // 重启时只允许尚未交给宿主的约定重新生成。已经移交的消息可能仍在 DSH 的持久化 inbox 中。
  const recovered=store.prepare(`UPDATE contact_delivery SET updated=?, phase=CASE
    WHEN submitted IS NULL THEN 'cancelled' ELSE 'unknown' END
    WHERE phase IN ('generating','generated','submitting','queued','processing') RETURNING submitted`).all(now())
  diagnostics?.count('delivery','unknown',recovered.filter(row=>row.submitted!==null).length)
  const pending="phase IN ('submitting','queued','processing')"
  const expire=store.prepare(`UPDATE contact_delivery SET phase='unknown', updated=? WHERE ${pending} AND updated<=?`)
  const earliest=store.prepare(`SELECT min(updated) AS at FROM contact_delivery WHERE ${pending}`)
  let checkAt=Infinity

  function start(windowId, requestId) {
    const id = randomUUID()
    const at = now()
    insert.run(id, sessionKey(windowId), sessionKey(requestId), at, at)
    // 只保留最近 256 次。超出保留期的回执不再匹配，也不会因此重新生成已消耗的约定。
    store.exec('DELETE FROM contact_delivery WHERE rowid IN (SELECT rowid FROM contact_delivery ORDER BY rowid DESC LIMIT -1 OFFSET 256)')
    return id
  }

  function find(id, windowId) {
    const scope = sessionKey(windowId)
    if (!scope || store.isOpen === false) return null
    if (id == null) id = latest.get(scope)?.id
    return typeof id === 'string' ? select.get(id, scope) : null
  }

  function move(id, windowId, phase, requestId) {
    if (typeof id !== 'string') return false
    const row = find(id, windowId)
    if (!row || !TRANSITIONS[row.phase]?.includes(phase)) return false
    if (phase === 'submitting' && row.request_key !== sessionKey(requestId)) return false
    const at=now()
    if (transition.run({ id, previous: row.phase, phase, at }).changes !== 1) return false
    if (phase==='submitting' || phase==='queued' || phase==='processing') checkAt=Math.min(checkAt,at+SPEAK_TTL)
    // 首次移交后的确证才属于传输阶段。拟稿失败、重复回执与事务回滚不计。
    if (phase==='submitting' || (row.submitted!==null && !['queued','processing'].includes(phase))) {
      diagnostics?.count('delivery',phase)
    }
    return true
  }

  function status(id, windowId) {
    const row = find(id, windowId)
    if (!row) return null
    if (now() - row.updated >= SPEAK_TTL && ['submitting','queued','processing'].includes(row.phase)) {
      if (move(row.id, windowId, 'unknown')) return status(row.id, windowId)
    }
    return {
      id: row.id, state: row.phase, createdAt: row.created, updatedAt: row.updated,
      transport: row.submitted == null ? 'not-submitted' :
        ['sent', 'delivered', 'failed'].includes(row.phase) ? row.phase : 'unknown',
      generatedAt: row.generated, submittedAt: row.submitted, queuedAt: row.queued,
      outputAt: row.output, sentAt: row.sent, deliveredAt: row.delivered,
    }
  }

  function cancel(windowId) {
    // 与同刻的心跳和按编号查询一致。已经过期的移交仍可能收到真实传输回执。
    const at=now()
    if (at>=checkAt) markUnknown(at)
    const changed=withdraw.all(at,sessionKey(windowId))
    const submitted=changed.filter(row=>row.submitted!==null).length
    diagnostics?.count('delivery','cancelled',submitted)
    return submitted
  }
  // 草稿可能正在适配器手中等待离线窗口，按未移交阶段撤销，不消费原始约定。
  function cancelDrafts() {
    store.prepare("UPDATE contact_delivery SET phase='cancelled', updated=? WHERE phase IN ('generating','generated')").run(now())
    if (store.prepare("SELECT 1 FROM contact_delivery WHERE phase IN ('generating','generated') LIMIT 1").get()) {
      throw Error('待发草稿未全部撤销')
    }
  }
  function markUnknown(at) {
    const {changes}=expire.run(at,at-SPEAK_TTL)
    diagnostics?.count('delivery','unknown',changes)
  }
  // 收件的保存点可能回滚，只有独立心跳推进检查时刻。最早的移交到期前不查库。
  function expireStalled(at) {
    if (at<checkAt) return
    markUnknown(at)
    const first=earliest.get().at
    checkAt=first===null ? Infinity : first+SPEAK_TTL
  }
  return { start, move, status, cancel, cancelDrafts, expireStalled }
}
