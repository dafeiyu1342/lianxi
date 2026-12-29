// 接收回执与可见范围。回执不保存对话内容，事件不经任何待处理队列。
import { createHash } from 'node:crypto'
import { getMeta, iterateRows, setMeta } from './store.js'
import { alternateDay, dayKey, sameDay } from './day.js'
import { createRelationships } from './relationship.js'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const HEAD = 'experience:head'
const RECALL = 'experience:recall'
const RECENT_RECALL_LIMIT = 256
const LINGERING_TTL_MS = 4 * 3600e3
const LINGERING_KINDS = new Set(['angry', 'hurt', 'jealous', 'sulking', 'excited'])
const NEGATIVE_LINGERING = new Set(['angry', 'hurt', 'jealous', 'sulking'])
const CONTACT_BACKFILL = 'experience:contact-backfill-v1-legacy-tags'
// OneBot 的私聊后缀可包含 group 单词，先核对完整信封格式，再判断多段群前缀。
export const groupSession = id => typeof id === 'string'
  && !/^onebot-private-\d+(?:-[A-Za-z0-9][A-Za-z0-9-]{0,63})?$/u.test(id)
  && /^(?:[a-z0-9_]+[-:])*group(?:[-:]|$)/i.test(id.trim())

// 快照中的待回应状态只需要验证原会话，不能存放可直接读取的会话名。
export function sessionKey(windowId) {
  return typeof windowId === 'string' && windowId.trim() ? digest(windowId) : null
}

export function eventKey(windowId, eventId, kind = 'message') {
  if (!(typeof eventId === 'string' && eventId.trim()) && !Number.isSafeInteger(eventId)) return null
  return digest([kind, windowId, eventId])
}

// 默认只允许本会话。只认管理员在数据目录里明确绑定的会话，消息正文、昵称均不能授权。
// 同一会话出现在多个分组时拒绝共享，避免错误配置把两组人串在一起。
export function visibleSessions(config, windowId) {
  if (typeof windowId !== 'string' || !windowId.trim()) return []
  const groups = config?.privateSessionGroups
  if (!Array.isArray(groups)) return [windowId]
  const matches = groups.filter((g) => Array.isArray(g) && g.includes(windowId))
  if (matches.length !== 1 || matches[0].length > 32) return [windowId]
  const group = matches[0]
  if (group.some((s) => typeof s !== 'string' || !s.trim() || groupSession(s)
      || groups.some((g) => Array.isArray(g) && g !== group && g.includes(s)))) return [windowId]
  return [...new Set(group)]
}

function ensureTables(store) {
  store.exec(`
    CREATE TABLE IF NOT EXISTS experiences (
      revision INTEGER PRIMARY KEY AUTOINCREMENT,
      event_key TEXT UNIQUE,
      at INTEGER NOT NULL,
      session_hash TEXT,
      day TEXT,
      source TEXT NOT NULL,
      memory_id TEXT,
      tone TEXT
    );
    CREATE INDEX IF NOT EXISTS experiences_by_session ON experiences(session_hash, day);
    CREATE TABLE IF NOT EXISTS observed_replies (event_key TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS quiet_sessions (session_hash TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS contact_days (
      session_hash TEXT NOT NULL, day TEXT NOT NULL, turns INTEGER NOT NULL,
      PRIMARY KEY (session_hash, day)
    );
  `)
}

const ADD_CONTACT = `INSERT INTO contact_days(session_hash, day, turns) VALUES (?, ?, 1)
  ON CONFLICT(session_hash, day) DO UPDATE SET turns = turns + 1`

function isContactSpeech(tags) {
  if (!Array.isArray(tags) || !tags.includes('origin:user') || tags.includes('origin:self') || tags.includes('jot')) return false
  if (tags.some((tag) => typeof tag === 'string' && tag.startsWith('why:干活'))) return false
  const records = tags.filter((tag) => typeof tag === 'string' && tag.startsWith('record:'))
  // v1 raw receive rows only carried origin:user. Current rows carry record:speech;
  // an explicit non-speech record type is derived or a different kind of event.
  return records.length === 0 || (records.length === 1 && records[0] === 'record:speech')
}

// Contact days are derived from receipts plus original user speech rows that have no
// linked receipt. Rebuilding them makes a v2 database from the earlier migration
// repairable once, while remaining deterministic and safe to repeat.
function rebuildContacts(store, timezone = null) {
  store.exec('DELETE FROM contact_days')
  store.exec(`INSERT OR REPLACE INTO contact_days(session_hash, day, turns)
    SELECT session_hash, day, count(*) FROM experiences WHERE session_hash IS NOT NULL AND day IS NOT NULL
    GROUP BY session_hash, day`)
  if (!store.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nodes'").get()) return
  const add = store.prepare(ADD_CONTACT)
  const rows = store.prepare(`SELECT id, session, created_at, tags FROM nodes
    WHERE layer='contextual' AND session IS NOT NULL AND session != ''
    AND substr(content, 1, length(session) + 3) = '[' || session || '] '
    AND id NOT IN (SELECT memory_id FROM experiences WHERE memory_id IS NOT NULL)`)
  for (const row of iterateRows(rows)) {
    let tags
    try { tags = JSON.parse(row.tags) } catch { continue }
    if (!isContactSpeech(tags) || !Number.isFinite(new Date(row.created_at).getTime())) continue
    add.run(digest(row.session), dayKey(row.created_at, timezone))
  }
}

function repairContactsIfNeeded(store, timezone) {
  if (getMeta(store, CONTACT_BACKFILL, '') === '1') return
  store.exec('BEGIN')
  try {
    rebuildContacts(store, timezone)
    setMeta(store, CONTACT_BACKFILL, '1')
    store.exec('COMMIT')
  } catch (error) {
    try { store.exec('ROLLBACK') } catch {}
    throw error
  }
}

// v1 的聊天次数是所有窗口之和。只从可确定归属的原始记录恢复各会话的次数和天数。
// 不重复评价，不读旧焦点，不推测昵称，也不对旧记忆伪造回执。
export function migrateContacts(store, { timezone = null } = {}) {
  ensureTables(store)
  rebuildContacts(store, timezone)
  setMeta(store, CONTACT_BACKFILL, '1')
}

// 设置了宿主消息 ID 才去重。无 ID 时不能以内容去重，重复说的话也可能是两次真实经历。
export function createExperience({ store, config }) {
  ensureTables(store)
  // Earlier v2 builds ran the backfill with a newer tag requirement than v1 wrote.
  // Repair once from the retained nodes and receipts; no schema-version bump is needed.
  repairContactsIfNeeded(store, config?.timezone)
  const addContact = store.prepare(ADD_CONTACT + ' RETURNING turns')
  const relations = createRelationships(store)
  // 当天只选一次已经使用的标签，避免绑定的另一个窗口把同日算成两天。
  // 旧账混用时各会话优先沿用自己的键，不改写或合并已有来访。
  const hasDay = store.prepare('SELECT 1 FROM contact_days WHERE day=? LIMIT 1')
  // 只有旧轮数、没有真实来访时间的行按原值保留，不让新增轮次变成虚假的来访。
  const sessionDay = store.prepare(`SELECT c.day FROM contact_days c LEFT JOIN relationship_days r USING(session_hash,day)
    WHERE c.session_hash=? AND c.day IN (?,?) ORDER BY r.visit_at IS NULL, c.day LIMIT 1`)
  let chosenDay, otherDay
  function contactDay(at, session, windowId) {
    const today = dayKey(at, config.timezone)
    if (!sameDay(today, chosenDay)) {
      const alt = alternateDay(today)
      const present = hasDay.get(alt)
      const mixed = present && hasDay.get(today)
      chosenDay = present && (!mixed || alt.length === 10) ? alt : today
      otherDay = mixed ? alternateDay(chosenDay) : null
    }
    if (otherDay && session) {
      const own = sessionDay.get(session, chosenDay, otherDay)
      if (own) return own.day
      for (const id of visibleSessions(config, windowId)) {
        if (id === windowId) continue
        const bound = sessionDay.get(digest(id), chosenDay, otherDay)
        if (bound) return bound.day
      }
    }
    return chosenDay
  }
  const find = store.prepare('SELECT revision, memory_id AS memoryId, source, at FROM experiences WHERE event_key = ?')
  const insert = store.prepare(`INSERT INTO experiences(event_key, at, session_hash, day, source, memory_id, tone)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
  let head = { revision: 0, at: null, source: null, reason: '', expression: '', nuances: [] }
  let owner = null
  // 一个无关会话的新输入不能挤掉私聊余韵。按来源保留最近的固定描述，取用时再查绑定。
  let feelings = []
  let lingering = []      // 按会话隔离的「没哄好 / 余韵」状态，绝不存原文
  let workBySession = []  // 每个工作窗口只记最近一次工具的成败，彼此不能覆盖
  const recentRecall = new Map()
  let processing = false
  let automation = 0
  let invalidSource = 0
  let legacyPending = 0

  function seen(key) {
    return key ? find.get(key) : null
  }

  // 宿主可能在工作模式关闭甚至重启后才取件。只保留原窗与宿主编号的摘要，绝不存正文。
  const mark = store.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES (?,'1')")
  const marked = store.prepare('SELECT 1 FROM meta WHERE key=?')
  const release = store.prepare('DELETE FROM meta WHERE key=?')
  function queuedWork(windowId, id) {
    const key = eventKey(windowId, id, 'inbox')
    return !!key && !!marked.get('inbox-work:' + key)
  }
  function setQueuedWork(windowId, id, pending) {
    const key = eventKey(windowId, id, 'inbox')
    if (key) (pending ? mark : release).run('inbox-work:' + key)
  }

  function lastInteractionAt() {
    return store.prepare("SELECT at FROM experiences WHERE source = 'interaction' ORDER BY revision DESC LIMIT 1").get()?.at ?? null
  }

  function ignore(invalid) {
    automation++
    if (invalid) invalidSource++
  }

  function relationship(windowId) {
    const sessions = visibleSessions(config, windowId).map(digest)
    return relations.read(sessions, !groupSession(windowId))
  }

  // 浏览器没有当前聊天身份。概览仅统计所有来源的有效来访、原始轮次和去重天数。
  const readTotals = store.prepare(`SELECT count(DISTINCT c.day) AS chatDays, coalesce(sum(c.turns),0) AS turns,
    coalesce(sum(min(12,coalesce(r.visits,c.turns))),0) AS visits
    FROM contact_days c LEFT JOIN relationship_days r USING(session_hash, day)`)
  let summaryRevision = -1, totals
  function summary() {
    if (summaryRevision !== head.revision) {
      totals = readTotals.get()
      summaryRevision = head.revision
    }
    return { ...totals }
  }

  // 同一私聊人明确拒绝主动联系时，所有当前绑定窗口都遵守，不能换个窗口绕开。
  function setQuiet(windowId, quiet) {
    const update = store.prepare(quiet
      ? 'INSERT OR IGNORE INTO quiet_sessions(session_hash) VALUES (?)'
      : 'DELETE FROM quiet_sessions WHERE session_hash = ?')
    for (const id of visibleSessions(config, windowId)) update.run(digest(id))
  }

  function quiet(windowId) {
    const match = store.prepare('SELECT 1 FROM quiet_sessions WHERE session_hash = ?')
    return visibleSessions(config, windowId).some((id) => match.get(digest(id)))
  }

  function acceptReply(windowId, eventId) {
    const key = eventKey(windowId, eventId, 'reply')
    return !key || !!store.prepare('INSERT OR IGNORE INTO observed_replies(event_key) VALUES (?)').run(key).changes
  }

  function snapshot() {
    return { ...head, processing, automation, invalidSource, legacyPending }
  }

  function view(windowId) {
    const sessions = visibleSessions(config, windowId).map(digest)
    const current = sessionKey(windowId)
    // 即使两个私聊属于同一人，也可能同时在处理不同任务。
    const authorized = owner && sessions.includes(owner) && (head.source !== 'work' || owner === current)
    const result = authorized ? { ...head } : { revision: head.revision }
    const work = current && workBySession.find(row => row.owner === current)
    if (work) result.lastWork = { ok: work.ok, at: work.at }
    if (current && !groupSession(windowId)) {
      const ling = lingering.find(row => sessions.includes(row.owner) && (!row.localOnly || row.owner === current))
      if (ling) result.lingering = { kind: ling.kind, level: ling.level, turnsLeft: ling.turnsLeft, soothed: ling.soothed === true, at: ling.at }
    }
    if (!authorized) return result
    // 当前窗口和原感受的来源窗口都要重新校验。解绑后立刻收回原因，不在新记忆上重贴旧情绪。
    const lastFeeling = feelings.find(row => sessions.includes(row.owner)
      && (!row.localOnly || row.owner === current))
    if (lastFeeling && lastFeeling.revision < head.revision) {
      const { at, reason, expression } = lastFeeling
      result.previous = { at, reason, expression }
    }
    return result
  }

  // 每次同步提交只写最近一份小状态。记忆本体在 nodes 中，精神网由分钟快照 + 新增回执恢复。
  function commit({ key, at, windowId, source, memoryId, tone, reason, expression, nuances = [], lingeringInput = null, contact = true, workOk, relationSignal }, state) {
    const session = sessionKey(windowId)
    const day = contact ? contactDay(at, session, windowId) : null
    const revision = Number(insert.run(key, at, session, day, source, memoryId, tone ? JSON.stringify(tone) : null).lastInsertRowid)
    if (session && day) {
      const { turns } = addContact.get(session, day)
      relations.record(session, day, at, turns, source === 'human' ? relationSignal : null, !groupSession(windowId),
        otherDay ? alternateDay(day) : null)
    }
    const safeNuances = Array.isArray(nuances) ? nuances.filter(x => typeof x === 'string' && x.length <= 20).slice(0, 3) : []
    const next = { revision, at, source, reason, expression, nuances: safeNuances }
    const recent = config.feelEnabled === false ? [] : feelings.filter(row =>
      at >= row.at && at - row.at < 30 * 60e3)
    if (session && tone && source !== 'interaction' && config.feelEnabled !== false) {
      const localOnly = source === 'work'
      const index = recent.findIndex(row => row.owner === session && row.localOnly === localOnly)
      if (index >= 0) recent.splice(index, 1)
      recent.unshift({ revision, owner: session, at, reason, expression, localOnly })
      if (recent.length > 64) recent.pop()
    }
    const nextLingering = config.feelEnabled === false ? [] : lingering.filter(row =>
      at >= row.at && at - row.at < LINGERING_TTL_MS).map(row => ({ ...row }))
    if (session && source === 'human' && !groupSession(windowId) && config.feelEnabled !== false) {
      const idx = nextLingering.findIndex(row => row.owner === session && !row.localOnly)
      const prev = idx >= 0 ? nextLingering[idx] : null
      if (lingeringInput && LINGERING_KINDS.has(lingeringInput.kind)) {
        const level = Math.max(0, Math.min(1, Number(lingeringInput.level) || 0.5))
        const stacked = prev && !prev.soothed && prev.kind === lingeringInput.kind
          ? Math.min(1, Math.max(level, prev.level * 0.7 + level * 0.5))
          : level
        const entry = {
          owner: session,
          kind: lingeringInput.kind,
          level: Math.round(stacked * 1000) / 1000,
          turnsLeft: Math.max(1, Math.min(6, Number(lingeringInput.turnsLeft) || 4)),
          at,
          soothed: false,
          localOnly: false,
        }
        if (idx >= 0) nextLingering.splice(idx, 1)
        nextLingering.unshift(entry)
      } else if (lingeringInput?.soothe && prev) {
        if (NEGATIVE_LINGERING.has(prev.kind)) {
          const reduced = prev.level - 0.48
          if (reduced <= 0.25) {
            nextLingering.splice(idx, 1)
            nextLingering.unshift({ ...prev, level: 0, turnsLeft: 1, at, soothed: true })
          } else {
            nextLingering.splice(idx, 1)
            nextLingering.unshift({ ...prev, level: Math.round(reduced * 1000) / 1000, turnsLeft: Math.min(prev.turnsLeft, 2), at, soothed: false })
          }
        } else if (prev.soothed) {
          nextLingering.splice(idx, 1)
        }
      } else if (prev) {
        if (prev.soothed) {
          nextLingering.splice(idx, 1)
        } else {
          const turnsLeft = prev.turnsLeft - 1
          const level = Math.round(prev.level * 0.85 * 1000) / 1000
          nextLingering.splice(idx, 1)
          if (turnsLeft > 0 && level >= 0.2) nextLingering.unshift({ ...prev, turnsLeft, level, at })
        }
      }
      if (nextLingering.length > 64) nextLingering.pop()
    }
    const work = source === 'interaction' ? workBySession : workBySession.filter(row => at - row.at < 30 * 60e3)
    if (session && typeof workOk === 'boolean') {
      const index = work.findIndex(row => row.owner === session)
      if (index >= 0) work.splice(index, 1)
      work.unshift({ at, owner: session, ok: workOk })
      if (work.length > 100) work.pop()
    }
    const saved = { head: next, owner: session, feelings: recent, lingering: nextLingering, workBySession: work }
    setMeta(store, HEAD, JSON.stringify({ ...saved, state }))
    return saved
  }

  function clearLingering() {
    lingering = []
  }

  function state() {
    return { head: { ...head }, owner, feelings: feelings.map(row => ({ ...row })),
      lingering: lingering.map(row => ({ ...row })),
      workBySession: workBySession.map(row => ({ ...row })), automation, invalidSource, legacyPending }
  }

  // 只接纳本库确实提交过的回执。备份错配时，同一个修订号也可能来自别的会话。
  function matchesReceipt({ head: saved, owner }) {
    if (!Number.isSafeInteger(saved?.revision) || saved.revision < 0) return false
    if (saved.revision === 0) return owner == null && saved.at == null && saved.source == null
    const row = store.prepare('SELECT at, source, session_hash FROM experiences WHERE revision = ?').get(saved.revision)
    return !!row && row.at === saved.at && row.source === saved.source && row.session_hash === owner
  }

  function loadState(saved) {
    if (!Number.isSafeInteger(saved?.head?.revision) || saved.head.revision < 0) return
    head = { ...saved.head, nuances: Array.isArray(saved.head.nuances) ? saved.head.nuances.slice(0, 3) : [] }
    owner = saved.owner ?? null
    const recent = Array.isArray(saved.feelings) ? saved.feelings : [saved.lastFeeling]
    feelings = recent.filter(row => row?.owner && Number.isFinite(row.at) && Number.isSafeInteger(row.revision))
      .slice(0, 64).map(row => ({ ...row }))
    const savedLing = Array.isArray(saved.lingering) ? saved.lingering : []
    lingering = savedLing.filter(row => row?.owner && LINGERING_KINDS.has(row.kind)
      && Number.isFinite(row.level) && Number.isFinite(row.at) && Number.isSafeInteger(row.turnsLeft))
      .slice(0, 64).map(row => ({
        owner: row.owner,
        kind: row.kind,
        level: Math.max(0, Math.min(1, Number(row.level))),
        turnsLeft: Math.max(0, Math.min(6, row.turnsLeft)),
        at: row.at,
        soothed: row.soothed === true,
        localOnly: row.localOnly === true,
      }))
    const work = Array.isArray(saved.workBySession) ? saved.workBySession : [saved.lastWork]
    workBySession = work.filter(row => row?.owner && Number.isFinite(row.at) && typeof row.ok === 'boolean').slice(0, 100)
    if (Number.isSafeInteger(saved.automation)) automation = saved.automation
    if (Number.isSafeInteger(saved.invalidSource)) invalidSource = saved.invalidSource
    if (Number.isSafeInteger(saved.legacyPending)) legacyPending = saved.legacyPending
  }

  // 联想会改动记忆网，只能在接收事务成功后执行。轻量补记刚唤起的感受和近期次数，
  // 不重放输入、不存原话。用原记忆 ID 与出生时间区分被复用的神经元。
  function saveRecall(revision, emotion, nodes, neurochem) {
    if (revision !== head.revision) return
    for (const node of nodes) {
      const id = node.memId || node.id
      recentRecall.delete(id)
      recentRecall.set(id, { revision, born: node.at, n: node.reevoked.n, at: node.reevoked.at })
    }
    while (recentRecall.size > RECENT_RECALL_LIMIT) recentRecall.delete(recentRecall.keys().next().value)
    setMeta(store, RECALL, JSON.stringify({ revision, emotion, neurochem, nodes: [...recentRecall] }))
  }

  function recover(snap, restore) {
    // 旧快照只有未处理条数和上一次焦点，缺少事件 ID 及队列正文，不能猜测重播。
    if (snap?.stage && !snap.experience) {
      const n = snap.stage.lanes?.human ?? snap.stage.pending
      legacyPending = Number.isSafeInteger(n) && n > 0 ? n : 0
    }
    const latest = store.prepare('SELECT revision FROM experiences ORDER BY revision DESC LIMIT 1').get()
    if (!latest || latest.revision === head.revision) return 0
    const saved = JSON.parse(getMeta(store, HEAD, 'null'))
    // 旧工作回执有显式的 state:null，仍须按原件类型补图，不能误判成丢失的回执。
    if (!saved || !Object.hasOwn(saved, 'state') || saved.head?.revision !== latest.revision || !matchesReceipt(saved)) {
      throw new Error('经历检查点与最近一次已提交的回执不符')
    }
    const rows = store.prepare(`SELECT revision, memory_id AS memoryId, at, tone FROM experiences
      WHERE revision > ? AND memory_id IS NOT NULL ORDER BY revision`).all(head.revision)
    let recall
    try { recall = JSON.parse(getMeta(store, RECALL, 'null')) } catch { /* 可选补记损坏时沿用主检查点 */ }
    recentRecall.clear()
    if (recall?.revision > head.revision && recall.revision <= saved.head.revision) {
      // 后续工作或互动已经有了自己的新感受，旧补记只能恢复次数。
      if (saved.state && recall.revision === saved.head.revision && recall.emotion?.dims) saved.state.emotion = recall.emotion
      if (saved.state && recall.revision === saved.head.revision && recall.neurochem?.transmitters) saved.state.neurochem = recall.neurochem
      if (Array.isArray(recall.nodes)) for (const pair of recall.nodes.slice(-RECENT_RECALL_LIMIT)) {
        if (!Array.isArray(pair)) continue
        const [id, r] = pair
        if (r?.revision > head.revision && r.revision <= recall.revision && Number.isFinite(r.n) && Number.isFinite(r.at)) {
          recentRecall.set(id, r)
        }
      }
    }
    restore(saved.state, rows, recentRecall)
    loadState(saved)
    return rows.length
  }

  return { seen, queuedWork, setQueuedWork, lastInteractionAt, ignore, relationship, summary, setQuiet, quiet, acceptReply, commit, clearLingering, saveRecall, snapshot, state, loadState, matchesReceipt, view, recover,
    setProcessing(value) { processing = !!value } }
}
