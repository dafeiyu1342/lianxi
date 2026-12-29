import { closeness, closenessText } from '../emotion/psyche.js'
import { sameDay } from './day.js'

// 关系调节熟悉程度、语气与感受，不授予读取权限。情绪效价、身份声明、模型标签或响应速度都不作证据。
// 只认完整的直接表达。转述、否认、问句、普通纠错和要求不再联系都留作普通来往。
const SUPPORT = /^(?:(?:真的?|非常|特别|很)?(?:谢谢|感谢)你?(?:一直)?(?:的帮助|的支持|的关心|的陪伴|的理解|陪着?我|帮我|支持我|理解我|鼓励我|关心我)?|(?:有你真好|幸好有你|多亏了你|你辛苦了|辛苦你了|辛苦了)|我(?:一直|真的?|很|会)?(?:信任你|相信你|支持你|陪着?你|在乎你)|你(?:真的?|特别|很|太)?(?:棒|贴心|温柔|厉害)|你做得(?:真|很)?好|抱抱你)[了呀啊啦哦～~]*$/u
const CONFLICT = /^你(?:真是|就是|是|这个|真|太)?(?:一?个)?(?:废物|蠢货|垃圾|混蛋|没用的东西|没用|蠢)[啊了]*$/u
const REPAIR = /^(?:(?:真的?|很)?(?:对不起你?|抱歉)|我向你道歉|(?:刚才|刚刚)?(?:是)?我(?:说话|话)(?:太)?重了|(?:刚才|刚刚)?是我不对|我们和好吧)$/u

export function relationshipSignal(text) {
  if (typeof text !== 'string' || text.length > 120) return null
  const parts = text.trim().split(/[，,。.!！；;]+/u).map(s => s.trim()).filter(Boolean)
  if (!parts.length) return null
  if (parts.every(s => CONFLICT.test(s))) return 'conflict'
  if (!parts.every(s => SUPPORT.test(s) || REPAIR.test(s))) return null
  return parts.some(s => REPAIR.test(s)) ? 'repair' : 'support'
}

const HOUR = 3_600_000
const CONTACT_GAP = HOUR / 2
const DAILY_LIMIT = 12
const EVIDENCE_GAP = 6 * HOUR
const REPAIR_WINDOW = 7 * 24 * HOUR
const EVIDENCE_DAYS = 24
const round = n => Math.round(n * 100) / 100

// 只记有效来往。为支持日后绑定与解绑，私聊每天最多保留 11 个相邻有效来往的间隔。
// 旧库沿用 contact_days，不重扫原话，不推测过去的信任。事务和去重由 experience.commit 统一负责。
export function createRelationships(store) {
  store.exec(`
    CREATE TABLE IF NOT EXISTS relationship_days (
      session_hash TEXT NOT NULL, day TEXT NOT NULL, visits INTEGER NOT NULL, visit_at INTEGER NOT NULL,
      support_at INTEGER, conflict_at INTEGER, repair_at INTEGER, visit_gaps TEXT NOT NULL DEFAULT '[]',
      PRIMARY KEY (session_hash, day)
    );
    CREATE INDEX IF NOT EXISTS relationship_support ON relationship_days(session_hash, support_at DESC)
      WHERE support_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS relationship_conflict ON relationship_days(session_hash, conflict_at DESC)
      WHERE conflict_at IS NOT NULL;
  `)
  if (!store.prepare('PRAGMA table_info(relationship_days)').all().some(column => column.name === 'visit_gaps')) {
    store.exec("ALTER TABLE relationship_days ADD COLUMN visit_gaps TEXT NOT NULL DEFAULT '[]'")
  }
  // 旧记录或损坏的可选间隔序列可以退回计数，不应影响消息接收。
  const validGaps = `CASE WHEN json_valid(visit_gaps) THEN
    CASE WHEN json_type(visit_gaps)='array' AND json_array_length(visit_gaps)<${DAILY_LIMIT} THEN visit_gaps ELSE '[]' END
    ELSE '[]' END`
  const visit = store.prepare(`INSERT INTO relationship_days(session_hash, day, visits, visit_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(session_hash, day) DO UPDATE SET visits=visits+1, visit_at=excluded.visit_at,
      visit_gaps=CASE WHEN ? THEN json_insert(${validGaps}, '$[#]', excluded.visit_at - visit_at) ELSE '[]' END
    WHERE visits < ? AND excluded.visit_at - visit_at >= ?`)
  const supports = store.prepare(`SELECT day, support_at FROM relationship_days WHERE session_hash=?
    AND support_at IS NOT NULL AND conflict_at IS NULL ORDER BY support_at DESC LIMIT ?`)
  const conflicts = store.prepare(`SELECT day, conflict_at, repair_at FROM relationship_days WHERE session_hash=?
    AND conflict_at IS NOT NULL ORDER BY conflict_at DESC LIMIT ?`)
  const support = store.prepare('UPDATE relationship_days SET support_at=? WHERE session_hash=? AND day=? AND conflict_at IS NULL')
  const conflict = store.prepare('UPDATE relationship_days SET conflict_at=?, repair_at=NULL WHERE session_hash=? AND day=?')
  const repair = store.prepare('UPDATE relationship_days SET repair_at=? WHERE session_hash=? AND day=?')
  const alternate = store.prepare(`SELECT min(?,coalesce(r.visits,c.turns)) AS visits,r.visit_at
    FROM contact_days c LEFT JOIN relationship_days r USING(session_hash, day)
    WHERE c.session_hash=? AND c.day=?`)

  // 只缓存已封存日期的计数。当前写入日始终从 SQLite 取，回滚不会遗留未提交的统计。
  const history = new Map()
  let writingDay = ''
  const version = store.prepare('PRAGMA data_version')
  let dataVersion = version.get().data_version
  function record(session, day, at, turns, signal, privateSession, otherDay) {
    if (day !== writingDay) {
      writingDay = day
      history.clear()
    }
    // 旧日期两行并存时，另一行也占用当天次数和最小间隔。不合并两行或改写旧间隔。
    const other = otherDay ? alternate.get(DAILY_LIMIT, session, otherDay) : null
    const cap = other ? DAILY_LIMIT - other.visits : DAILY_LIMIT
    // 两边都只有轮次数时，首次建行不削减旧回退值。只记录这次真实到访，不补历史间隔。
    const priorCount = other && other.visit_at == null ? Math.min(turns - 1, DAILY_LIMIT) : 0
    const initial = Math.max(priorCount, Math.min(turns, cap))
    if (initial > 0 && (other?.visit_at == null || at - other.visit_at >= CONTACT_GAP)) {
      visit.run(session, day, initial, at, Number(privateSession), cap, CONTACT_GAP)
    }
    if (!privateSession || !signal) return
    const last = conflicts.get(session, 1)
    if (signal === 'support') {
      // 同来源当日的感谢不冲销冲突。过午夜也要与冲突或修复至少相隔一段时间。
      if (last && (sameDay(day, last.day) || at - (last.repair_at ?? last.conflict_at) < EVIDENCE_GAP)) return
      const prior = supports.get(session, 1)
      if (!prior || at - prior.support_at >= EVIDENCE_GAP) support.run(at, session, day)
      return
    }
    if (signal === 'conflict') {
      const reopened = last && last.repair_at !== null && at >= last.repair_at
      if (!last || at - last.conflict_at >= EVIDENCE_GAP || reopened) {
        conflict.run(at, session, day)
      }
    } else if (signal === 'repair' && last && last.repair_at === null
        && at >= last.conflict_at && at - last.conflict_at <= REPAIR_WINDOW) {
      // 只修复本来源最近一次尚未修复的冲突。反复道歉不额外累积支持。
      repair.run(at, session, last.day)
    }
  }

  // 绑定只影响查询。分开合并同向证据，跨午夜 6 小时内最多一次，修复后再冲突按未修复计算。
  function combine(signals) {
    const merged = []
    for (const item of signals.sort((a, b) => a.at - b.at)) {
      const last = merged.at(-1)
      if (last && (item.day === last.day || item.at - last.at < EVIDENCE_GAP)) {
        last.value = Math.max(last.value, item.value)
      } else merged.push(item)
    }
    return merged
  }

  function trustOf(sessions) {
    const days = new Map()
    function dayOf(day, at) {
      if (!days.has(day)) days.set(day, { at, positive: 0, negative: 0 })
      const row = days.get(day)
      row.at = Math.max(row.at, at)
      return row
    }
    const positive = [], negative = []
    // 跨日合并最多压缩相邻两天，额外读取一日用于判断边界。
    const limit = 2 * EVIDENCE_DAYS + 1
    for (const session of sessions) {
      for (const row of supports.all(session, limit)) positive.push({ day: row.day, at: row.support_at, value: 1 })
      for (const row of conflicts.all(session, limit)) {
        negative.push({ day: row.day, at: row.conflict_at, value: row.repair_at === null ? 1 : .25 })
      }
    }
    for (const row of combine(positive)) dayOf(row.day, row.at).positive = row.value
    for (const row of combine(negative)) dayOf(row.day, row.at).negative = row.value
    const recent = [...days.values()].sort((a, b) => b.at - a.at).slice(0, EVIDENCE_DAYS)
    // 每累积 8 个有证据的日子，旧信号的权重减半。沉默本身不改变信任。
    let balance = 0, weight = 5 // 中性先验，避免单次评价主导整个关系。
    for (const [i, item] of recent.entries()) {
      const w = .5 ** (i / 8)
      balance += w * (item.positive - item.negative)
      weight += w
    }
    return round(.5 + .4 * balance / weight)
  }

  const summaries = new Map()
  function countContacts(query, sessions) {
    if (sessions.length === 1) return query.get(DAILY_LIMIT, ...sessions, writingDay)
    let turns = 0, chatDays = 0, visits = 0
    for (const row of query.iterate(DAILY_LIMIT, ...sessions, writingDay)) {
      turns += row.turns
      chatDays++
      // 单来源已有精确计数。多来源按实际间隔合并，旧行没有间隔时只保留可确认的较大计数。
      let count = 0
      if (row.periods) {
        const starts = []
        for (const [last, gaps] of JSON.parse(row.periods)) {
          if (!Number.isFinite(last)) continue
          let at = last
          starts.push(at)
          for (let i = gaps.length - 1; i >= 0; i--) {
            if (!Number.isFinite(gaps[i]) || gaps[i] < CONTACT_GAP || gaps[i] > 26 * HOUR) break
            starts.push(at -= gaps[i])
          }
        }
        let prior = -Infinity
        for (const at of starts.sort((a, b) => a - b)) {
          if (at - prior < CONTACT_GAP) continue
          prior = at
          if (++count === DAILY_LIMIT) break
        }
      }
      visits += Math.max(row.visits, count)
    }
    return { turns, chatDays, visits }
  }

  function contacts(sessions) {
    const current = version.get().data_version
    if (current !== dataVersion) {
      history.clear()
      dataVersion = current
    }
    let query = summaries.get(sessions.length)
    if (!query) {
      const prepare = op => {
        const from = `FROM contact_days c LEFT JOIN relationship_days r USING(session_hash, day)
          WHERE c.session_hash IN (${sessions.map(() => '?').join(',')}) AND c.day ${op} ?`
        if (sessions.length === 1) return store.prepare(`SELECT coalesce(sum(c.turns),0) AS turns,
          count(*) AS chatDays, coalesce(sum(min(?,coalesce(r.visits,c.turns))),0) AS visits ${from}`)
        return store.prepare(`SELECT sum(c.turns) AS turns, min(?,max(coalesce(r.visits,c.turns))) AS visits,
          CASE WHEN count(r.visit_at) > 1 THEN json_group_array(json_array(r.visit_at,json(${validGaps})))
            FILTER (WHERE r.visit_at IS NOT NULL) END AS periods ${from} GROUP BY c.day`)
      }
      query = { prior: prepare('<>'), active: prepare('=') }
      summaries.set(sessions.length, query)
    }
    // 每次先按当下授权生成完整集合，再按集合查计数。解绑、重绑或组冲突都不能复用错误来源。
    const key = sessions.slice().sort().join(',')
    let prior = history.get(key)
    if (!prior) {
      prior = countContacts(query.prior, sessions)
      if (history.size >= 64) history.delete(history.keys().next().value)
      history.set(key, prior)
    }
    const active = countContacts(query.active, sessions)
    return { turns: prior.turns + active.turns, chatDays: prior.chatDays + active.chatDays, visits: prior.visits + active.visits }
  }

  function read(sessions, privateSession) {
    if (!sessions.length) return { turns: 0, chatDays: 0, closeness: 0, closenessText: closenessText(0) }
    const { turns, chatDays, visits } = contacts(sessions)
    const trust = privateSession ? trustOf(sessions) : .5
    const base = closeness(chatDays, visits)
    const value = round(base + .25 * (trust - .5) * (trust > .5 ? 1 - base : base))
    return { turns, chatDays, closeness: value, closenessText: closenessText(value), ...(privateSession ? { trust } : {}) }
  }

  return { record, read }
}
