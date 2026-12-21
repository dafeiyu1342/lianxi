// src/governance/review.js
// 审核队列 —— 审批/裁决（对齐灵枢 review）。
//
// 变更类写入（知识层及以上）出单待裁决，accept/reject/edit/merge 四态。
// 每次裁决走审计链（不自批自改）。

import { randomUUID } from 'node:crypto'

export function createReview(db, audit, tuningKey = Symbol()) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS pending (
      pid TEXT PRIMARY KEY,
      node_id TEXT,
      kind TEXT,
      content TEXT,
      created_at INTEGER NOT NULL,
      status TEXT DEFAULT 'pending'
    );
  `)

  const insert = db.prepare(`
    INSERT INTO pending (pid, node_id, kind, content, created_at, status)
    VALUES (?, ?, ?, ?, ?, 'pending')
  `)
  const byPid = db.prepare('SELECT * FROM pending WHERE pid = ?')
  const setStatus = db.prepare('UPDATE pending SET status = ? WHERE pid = ?')

  function propose({ nodeId, kind, content }, key) {
    if (kind === 'reply-tuning' && key !== tuningKey) throw new Error('请通过参数审批提交')
    const pid = `prop_${randomUUID().slice(0, 12)}`
    insert.run(pid, nodeId, kind, content, Date.now())
    audit.record('propose', { nodeId, payload: { pid, kind } })
    return pid
  }

  function decide(pid, decision, key) {
    const row = byPid.get(pid)
    if (!row) throw new Error(`提案不存在：${pid}`)
    if (row.kind === 'reply-tuning' && key !== tuningKey) throw new Error('请通过参数审批裁决')
    if (row.status !== 'pending') throw new Error(`提案已裁决：${row.status}`)
    if (!['accept', 'reject', 'edit', 'merge'].includes(decision)) {
      throw new Error(`非法裁决：${decision}`)
    }
    setStatus.run(decision, pid)
    audit.record('review_decide', { nodeId: row.node_id, payload: { pid, decision } })
    return { pid, decision, recordHash: audit.lastHash() }
  }

  function list() {
    return db.prepare("SELECT * FROM pending WHERE status = 'pending' ORDER BY created_at ASC").all()
  }

  function count() {
    return db.prepare("SELECT COUNT(*) c FROM pending WHERE status = 'pending'").get().c
  }

  return { propose, decide, list, count }
}
