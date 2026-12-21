// src/core/evolution.js
// 持续进化默认关闭。只对回复可引用的条数和摘录长度提供受控调参。
//
// 安全铁律（CHANGE-MATRIX 第十节）：
//   1. 默认关，必须用户显式拍板才启用
//   2. 每次进化动作必须走审批裁决（不自批自改）
//   3. 每次改动留审计链 + 前像（可回滚）
//   4. 不接受文件、代码、脚本、治理开关或网络参数
//   5. 频率受预算闸限制
//
// 旧的独立评审工具仍可登记文字建议，没有执行能力，也不能进入生产参数表。
import { getMeta, setMeta } from './store.js'
import { REPLY_DEFAULTS, verifyReplySettings } from '../memory/excerpt.js'

export const FORBIDDEN_TARGETS = [
  'governance',   // 治理层：审批/裁决/审计/写闸 —— 免疫系统，不可自改
  'core/brain',   // 单实例大脑核心
  'core/config',  // 配置模块（配置本身可改，但配置模块代码不可自改）
  'memory/schema', // 记忆分层结构
  'emotion/emotion', // 情绪天性（NATURE/DAMPEN）
]

export const ALLOWED_TARGETS = [
  'skills',       // 能力/技能层
  'panel',        // 面板
  'retrieval',    // 检索策略
]

function reviewOnly({ config, review, audit }) {
  function isEnabled() {
    return config.selfEvolutionEnabled === true
  }

  function proposeEvolution({ target, description, patch }) {
    if (!isEnabled()) {
      throw new Error('持续进化未启用（需用户拍板开启 selfEvolutionEnabled）')
    }
    // 边界判定：禁止改治理层/自我核心/三条铁律
    if (patch !== undefined || typeof target !== 'string' || !/^[a-z-]+(?:\/[a-z0-9_-]+)*$/u.test(target)
        || !ALLOWED_TARGETS.includes(target.split('/')[0]) || typeof description !== 'string'
        || description.length > 200 || config.auditEnabled === false || config.reviewEnabled === false) {
      const r = audit.record('evolution_blocked', { payload: { reason: 'forbidden_target' } })
      return { allowed: false, reason: '禁止自改目标', recordHash: r.recordHash }
    }
    // 必须走审批裁决（不自批自改）
    const pid = review.propose({
      nodeId: null,
      kind: 'evolution',
      content: `${target}: ${description}`,
    })
    audit.record('evolution_proposed', { payload: { target, pid } })
    return { allowed: true, pid, pending: true, note: '待裁决（不自批自改）' }
  }

  return { isEnabled, proposeEvolution }
}

const REVISION = 'reply-tuning:revision'
const DAY = 86_400_000
const ALLOWANCE = 6
// 有效期从提出建议时算，过期后保留给所有者核对和拒绝，不允许继续批准。
export const PROPOSAL_TTL = 7 * DAY
const fail = reason => ({ ok: false, reason })
const shape = (body, fields) => Object.keys(body).length === fields.length &&
  fields.every(k => Object.hasOwn(body, k))
const valid = (key, value) => typeof key === 'string' && Object.hasOwn(REPLY_DEFAULTS, key)
  && verifyReplySettings({ ...REPLY_DEFAULTS, [key]: value })
const draftOf = ({ key, before, after, at }) => ({ key, before, after, at })
const validAction = body => body && typeof body === 'object' && !Array.isArray(body)
  && Number.isSafeInteger(body.revision) && body.revision >= 0
  && ['propose','approve','reject','rollback'].includes(body.action)
  && (body.action === 'propose' ? shape(body, ['action','revision','key','value'])
    : shape(body, ['action','revision','pid']) && typeof body.pid === 'string')

export function createEvolution(options) {
  const { store, config, review, audit, tuningKey, now = Date.now } = options
  if (!store) return reviewOnly(options)
  const isEnabled = () => config.selfEvolutionEnabled === true
  const governed = () => isEnabled() && config.reviewEnabled === true && config.auditEnabled === true
  store.exec(`
    CREATE TABLE IF NOT EXISTS reply_tuning (
      pid TEXT PRIMARY KEY, key TEXT NOT NULL CHECK(key IN ('memoryLimit','excerptChars')),
      before INTEGER NOT NULL, after INTEGER NOT NULL, at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','applied','rejected','rolled-back'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS tuning_pending ON reply_tuning(key) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS tuning_at ON reply_tuning(at);
    CREATE INDEX IF NOT EXISTS tuning_status ON reply_tuning(status, key);
  `)
  // 独立保留实际批准内容。通用审核单可能按期清理，回退时仍须能核对原值。
  // 迁移只处理升级前已经生效的条目。后续重启不能给缺少批准凭据的新条目补签。
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='reply_approvals'").get()) {
    store.exec('SAVEPOINT init_approval_records')
    try {
      store.exec(`CREATE TABLE reply_approvals (
        pid TEXT PRIMARY KEY, key TEXT NOT NULL, before INTEGER NOT NULL, after INTEGER NOT NULL,
        at INTEGER NOT NULL, actor TEXT NOT NULL, approved_at INTEGER, revision INTEGER, rolled_back_at INTEGER
      );
      INSERT INTO reply_approvals(pid,key,before,after,at,actor)
        SELECT pid,key,before,after,at,'legacy' FROM reply_tuning WHERE status='applied';`)
      store.exec('RELEASE init_approval_records')
    } catch (error) {
      store.exec('ROLLBACK TO init_approval_records; RELEASE init_approval_records')
      throw error
    }
  }
  const approval = store.prepare('SELECT * FROM reply_approvals WHERE pid=?')
  const saveApproval = store.prepare(`INSERT INTO reply_approvals(pid,key,before,after,at,actor,approved_at,revision)
    VALUES(?,?,?,?,?,'owner',?,?)`)
  const endApproval = store.prepare('UPDATE reply_approvals SET rolled_back_at=? WHERE pid=? AND rolled_back_at IS NULL')
  function matchesApproval(item) {
    const receipt = approval.get(item.pid)
    return receipt?.rolled_back_at === null
      && Object.entries(draftOf(item)).every(([key,value]) => receipt[key] === value)
  }
  const last = store.prepare(`SELECT pid, key, before, after, at FROM reply_tuning
    WHERE key=? AND status='applied' ORDER BY rowid DESC LIMIT 1`)
  const waiting = store.prepare(`SELECT pid, key, before, after, at FROM reply_tuning
    WHERE status='pending' ORDER BY rowid`)
  const quota = store.prepare('SELECT COUNT(*) AS used FROM reply_tuning WHERE at>?')
  const change = store.prepare('UPDATE reply_tuning SET status=? WHERE pid=? AND status=?')
  const getTicket = store.prepare("SELECT content,status FROM pending WHERE pid=? AND kind='reply-tuning'")
  const saved = store.prepare('SELECT key,before,after,at,status FROM reply_tuning WHERE pid=?')
  const active = () => Object.keys(REPLY_DEFAULTS).map(key => last.get(key)).filter(Boolean)
  const effective = rows => Object.assign({}, REPLY_DEFAULTS, Object.fromEntries(rows.map(r => [r.key, r.after])))

  function settings() {
    if (!governed()) return REPLY_DEFAULTS
    const rows = active()
    if (!rows.every(matchesApproval)) return REPLY_DEFAULTS
    const current = effective(rows)
    return verifyReplySettings(current) ? current : REPLY_DEFAULTS
  }

  function overview() {
    const applied = active()
    const timestamp = now()
    const pending = waiting.all().map(row => ({
      ...row, expiresAt:row.at + PROPOSAL_TTL, expired:timestamp >= row.at + PROPOSAL_TTL,
    }))
    const rows = [...pending, ...applied]
    if (rows.some(r => !valid(r.key, r.before) || !valid(r.key, r.after)
        || !/^prop_[a-f0-9]{8}-[a-f0-9]{3}$/u.test(r.pid) || !Number.isSafeInteger(r.at))) {
      throw new Error('invalid-reply-record')
    }
    const counter = Number(getMeta(store, REVISION, '0'))
    if (counter < 0 || !Number.isSafeInteger(counter * 8 + 7)) throw new Error('invalid-version')
    const flags = Number(isEnabled()) * 4 + Number(config.reviewEnabled === true) * 2 + Number(config.auditEnabled === true)
    return {
      enabled: isEnabled(), revision: counter * 8 + flags,
      canPropose: governed() && pending.length < 2 && quota.get(now() - DAY).used < ALLOWANCE,
      settings: governed() && applied.every(matchesApproval) ? effective(applied) : REPLY_DEFAULTS,
      pending, active: applied,
    }
  }

  function apply(body, state) {
    const { action, key, value, pid } = body
    if (body.revision !== state.revision) return fail('stale')
    if ((action === 'propose' || action === 'approve') && !governed()) return fail('disabled')
    if (action !== 'reject' && !state.active.every(matchesApproval)) return fail('stale')
    if (action === 'propose') {
      if (!valid(key, value) || value === state.settings[key]) return fail('invalid-value')
      if (state.pending.some(p => p.key === key)) return fail('pending')
      if (!state.canPropose) return fail('limit')
      const draft = { key, before: state.settings[key], after: value, at: now() }
      const id = review.propose({ nodeId: null, kind: 'reply-tuning', content: JSON.stringify(draft) }, tuningKey)
      store.prepare("INSERT INTO reply_tuning(pid,key,before,after,at,status) VALUES(?,?,?,?,?,'pending')")
        .run(id, key, draft.before, value, draft.at)
      return { ok: true, item: { pid: id, ...draft } }
    }
    const rollback = action === 'rollback'
    const item = (rollback ? state.active : state.pending).find(row => row.pid === pid)
    if (!item) return fail('stale')
    if (rollback) {
      if (state.pending.some(row => row.key === item.key)) return fail('pending')
      if (!change.run('rolled-back', pid, 'applied').changes) return fail('stale')
      const time = now()
      if (endApproval.run(time,pid).changes !== 1 || approval.get(pid)?.rolled_back_at !== time) throw new Error('receipt')
    } else {
      const draft = draftOf(item)
      const ticket = getTicket.get(pid)
      if (ticket?.status !== 'pending' || ticket.content !== JSON.stringify(draft)) return fail('stale')
      if (action === 'approve') {
        const time = now()
        if (time < item.at) return fail('stale')
        if (time >= item.at + PROPOSAL_TTL) return fail('expired')
        if (state.settings[item.key] !== item.before) return fail('stale')
        if (!valid(item.key,item.after) || item.before === item.after) return fail('invalid-value')
        const result = saveApproval.run(pid,item.key,item.before,item.after,item.at,time,state.revision)
        const receipt = approval.get(pid)
        if (result.changes !== 1 || !matchesApproval(item) || receipt.actor !== 'owner'
            || receipt.approved_at !== time || receipt.revision !== state.revision) throw new Error('receipt')
      }
      review.decide(pid, action === 'approve' ? 'accept' : 'reject', tuningKey)
      if (!change.run(action === 'approve' ? 'applied' : 'rejected', pid, 'pending').changes) throw new Error('stale')
    }
    return { ok: true, item: { pid,...draftOf(item) } }
  }

  // SQLite 的触发器也可能忽略一次写入而没有异常。逐项重新读取，绝不只靠“没有抛错”。
  function verifyChange(action, item) {
    const { pid, ...draft } = item
    const row = saved.get(pid)
    const status = { propose:'pending', approve:'applied', reject:'rejected', rollback:'rolled-back' }[action]
    if (row?.status !== status || Object.entries(draft).some(([k,v]) => row[k] !== v)) throw new Error('storage')
    // 通用审批单可按期清理。回退只依赖独立保存的已批准记录。
    if (action !== 'rollback') {
      const ticket = getTicket.get(pid)
      const decision = { propose:'pending', approve:'accept', reject:'reject' }[action]
      if (ticket?.status !== decision || ticket.content !== JSON.stringify(draft)) throw new Error('ticket')
    }
  }

  // 仅向宿主的所有者路由提供。版本检查、审批单、可回退前像和审计在同一个事务内提交。
  function act(body, peer) {
    if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted) return fail('forbidden')
    try {
      store.exec('SAVEPOINT change_reply_settings')
      const state = overview()
      const prior = audit.verify()
      if (!prior.ok) throw new Error('audit')
      const change = validAction(body) ? apply(body, state) : fail('bad-request')
      if (!change.ok) {
        store.exec('ROLLBACK TO change_reply_settings')
        if (['bad-request','invalid-value','expired','limit','pending'].includes(change.reason)) {
          // 拒绝记录只含固定枚举，不能把路径、请求体、聊天内容或凭据抄进日志。
          const op = 'reply_tuning_blocked'
          const action = ['propose','approve','reject','rollback'].includes(body?.action) ? body.action : 'invalid'
          const blocked = audit.record(op,{payload:{op, actor:'owner', action, reason:change.reason}})
          if (audit.lastHash() !== blocked.recordHash || audit.count() !== prior.count + 1) throw new Error('audit')
        }
        store.exec('RELEASE change_reply_settings')
        return change
      }
      const { action } = body
      const { key, before, after } = change.item
      const expected = effective(state.active)
      if (action === 'approve') expected[key] = after
      if (action === 'rollback') expected[key] = before
      setMeta(store, REVISION, Math.floor(state.revision / 8) + 1)
      const op = 'reply_tuning_' + action
      const revision = state.revision + 8
      const receipt = audit.record(op, { payload: { op, ...change.item, baseRevision:state.revision, revision,
        expiresAt:change.item.at + PROPOSAL_TTL, decidedAt: now(), actor: 'owner' } })
      verifyChange(action, change.item)
      const next = overview()
      const actual = effective(next.active)
      if (next.revision !== revision || !verifyReplySettings(actual) || (action !== 'reject' && !next.active.every(matchesApproval))
          || Object.keys(expected).some(k => expected[k] !== actual[k])) throw new Error('readback')
      const checked = audit.verify()
      if (!checked.ok || checked.count !== prior.count + (action === 'rollback' ? 1 : 2)
          || receipt.recordHash !== audit.lastHash()) throw new Error('audit')
      store.exec('RELEASE change_reply_settings')
      return { ok: true, state: next }
    } catch {
      // RAISE(ROLLBACK) 会先于这里撤销整个事务。
      try { store.exec('ROLLBACK TO change_reply_settings; RELEASE change_reply_settings') } catch {}
      return fail('verification-failed')
    }
  }

  return { isEnabled, overview, settings, act }
}
