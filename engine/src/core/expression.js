// 只校准自己答复的方式，不从心情、身份或相处时长推断对方的性格、好恶和授权。
import { groupSession, sessionKey, visibleSessions } from './experience.js'

const HOUR = 3_600_000
const DAY = 24 * HOUR
const FEEDBACK_WINDOW = 30 * 60_000
const SAMPLE_GAP = 8 * HOUR
const LIMIT = 12
const VALUES = { length: ['brief', 'detailed'], tone: ['warm', 'direct'] }

// 完整短句匹配。引用、举例、假设、问句和附加任务不作为长期指令。
const LASTING = /^(?:(?:请你?|我希望你?|我想让你|我想要你|你)?(?:以后|今后|往后|从现在起|从今往后|接下来都)|我(?:现在)?(?:更|比较)?(?:喜欢|偏好)|我希望你(?=说话|语气)|(?:请你?)?(?:改成|改为|更正为|换成|记住我喜欢|记住我的偏好是))/u
const RESET = /^(?:请你?)?(?:(?:忘记|忘掉|忘了|清除|重置|撤销)我?(?:以前|之前|原来|刚才)?(?:说过?)?的?(?:回答|回复|说话|表达)?(?:风格|方式|语气|长短|长度|详略)?偏好|(?:回答|回复|说话|表达)?(?:风格|方式|语气|长短|长度|详略)?(?:恢复默认|回到默认)(?:设置)?|恢复默认的?(?:回答|回复|说话|表达)?(?:风格|方式|语气|长短|长度|详略)?)$/u
const TEMPORARY = /^(?:请你?)?(?:这次|这回|这一条|本次|这条|今天|暂时|现在|仅这次|只这次|只这一次|就这次)/u
const CHOICE = /^(?:你|请你?)?(?:回答|回复|答复|说话|说|讲|解释|语气|表达|用)?(?:都|尽量|要|请|语气)?(?:说得|讲得|得|用|保持|更|再|先|改成|改为)?(简短|简单|简明|简洁|精简|短|详细|详尽|具体|展开|温和|温柔|柔和|直接|直白|开门见山)(?:一点|一些|点|些)?(?:的)?(?:回答|回复|语气|方式|风格|说|讲|解释)?$/u
const PREF = {
  brief: ['简短', '简单', '简明', '简洁', '精简', '短'],
  detailed: ['详细', '详尽', '具体', '展开'],
  warm: ['温和', '温柔', '柔和'],
  direct: ['直接', '直白', '开门见山'],
}

function choice(text) {
  const body = text.replace(/(?:就好|就行|吧)$/u, '')
  if (/^(?:请你?)?(?:回答|回复)?(?:都|尽量)?(?:先说结论|直接说结论|直奔主题)$/u.test(body)) return 'direct'
  if (/^(?:请你?)?(?:回答|回复)?(?:尽量)?(?:只?说重点|别长篇大论|不要长篇大论)$/u.test(body)) return 'brief'
  const key = CHOICE.exec(body)?.[1]
  return Object.keys(PREF).find(k => PREF[k].includes(key))
}

function instruction(text) {
  if (/回答|回复|表达|说话|语气|风格|详略|长度|长短/u.test(text) && RESET.test(text)) {
    if (text.includes('语气')) return { tone: null }
    if (/长短|长度|详略/u.test(text)) return { length: null }
    return { length: null, tone: null }
  }
  const parts = text.replace(/^(?:不是这样|我改主意了|我刚才说错了|更正一下)[，,]/u, '').split(/[，,、；;]/u)
  if (parts.length > 1 && LASTING.test(parts[1]) && FEEDBACK.some(([, , re]) => re.test(parts[0]))) parts.shift()
  if (/^(?:以后|今后|往后|从现在起|请记住)$/u.test(parts[0]) && parts.length > 1) {
    parts.shift()
    parts[0] = '以后' + parts[0]
  }
  const result = {}
  for (const [i, clause] of parts.entries()) {
    const prefix = LASTING.exec(clause)
    if (!i && !prefix) return null
    if (prefix && /喜欢|偏好/u.test(prefix[0]) && !/说话|回答|答复|回复|语气|表达|风格/u.test(clause)) return null
    const value = choice(clause.slice(prefix?.[0].length ?? 0))
    if (!value) return null
    const facet = VALUES.length.includes(value) ? 'length' : 'tone'
    if (result[facet] && result[facet] !== value) return null
    result[facet] = value
  }
  return result
}

// “刚好”只肯定实际做过的事。“太长”等具体纠偏要求与实际行为吻合才记为反证。
const FEEDBACK = [
  ['length', 'same', /^(?:你)?(?:刚才|这次|上次|这条|这样|这个)?的?(?:回答|回复|答复)?的?(?:长度|长短|详略)(?:刚好|正好|很合适|刚刚好|正合适)$/u],
  ['length', 'same', /^(?:你)?(?:刚才|这次|这样)(?:回答|回复|说得)?(?:很)?(?:简洁|简短)(?:就)?(?:很好|很合适|正好|我喜欢)$/u, 'brief'],
  ['length', 'same', /^(?:你)?(?:刚才|这次|这样)(?:回答|回复|说得)?(?:很)?详细(?:就)?(?:很好|很合适|正好|我喜欢)$/u, 'detailed'],
  ['length', 'brief', /^(?:你)?(?:刚才|这次|上次|这条)?的?(?:回答|回复|答复|说得|讲得)(?:太长|太啰嗦|太冗长|过于详细)了?$/u],
  ['length', 'detailed', /^(?:你)?(?:刚才|这次|上次|这条)?的?(?:回答|回复|答复|说得|讲得)(?:太短|太简略|太简短|不够详细)了?$/u],
  ['tone', 'same', /^(?:你)?(?:刚才|这次|这样|这个)?的?(?:回答|回复)?语气(?:刚好|正好|很合适|很好|很舒服|我很喜欢)$/u],
  ['tone', 'warm', /^(?:你)?(?:刚才|这次|这条)?的?(?:回答|回复)?语气(?:太硬|太冷|太生硬|太直接|太冷淡)了?$/u],
  ['tone', 'direct', /^(?:你)?(?:刚才|这次|这条)?的?(?:回答|回复|语气|说得)(?:太委婉|太绕|不够直接)了?$/u],
]

function cue(raw) {
  if (typeof raw !== 'string' || raw.length > 100) return null
  const text = raw.trim().replace(/[。!！～~]+$/u, '').replace(/[，,](?:谢谢你?|多谢|麻烦了)$/u, '')
    .replace(/^请记住[：:]/u, '')
  const direct = instruction(text)
  if (direct) return { direct }
  for (const [facet, value, pattern, expected] of FEEDBACK) {
    if (pattern.test(text)) return { facet, value, expected }
  }
  const request = text.replace(TEMPORARY, '')
  if (request === text && !/说|答|回复|讲|语气|解释|[点些]$/u.test(text)) return null
  return choice(request) ? { temporary: true } : null
}

export const isExpressionCue = text => cue(text) !== null

// 旧助手确认语也可能重新引入已撤回的偏好。只匹配明确确认表达方式的说法。
const confirmation = /(?:记住|记下|明白|收到|我会|以后我|你喜欢|你偏好)[^。！？\n；]{0,45}(?:(?:简短|简洁|详细|温和|温柔|直接|直白)的?(?:回复|回答|语气|表达|风格)|(?:回复|回答|语气|说话|表达)[^。！？\n；]{0,12}(?:简短|简洁|详细|温和|温柔|直接|直白)|先说结论|开门见山|只说重点)/u

// 旧版日结把多轮原话、关键词和标题写在同一条记录。只要含有旧指令就跳过整条，
// 不把“已撤回”的语气或长度要求当作某人的事实带入另一个提示。
export function containsExpressionCue(text) {
  if (typeof text !== 'string') return false
  if (isExpressionCue(text) || confirmation.test(text)) return true
  if (!/[\r\n；]/u.test(text)) return false
  return text.split(/[\r\n；]/u).some(line =>
    line.replace(/^(?:关键词：|·\s*)/u, '').split(' / ').some(part => isExpressionCue(part)))
}

function observed(text) {
  const body = String(text ?? '').trim()
  if (!body || /\x60\x60\x60/u.test(body)) return {}
  const length = body.length <= 80 ? 'brief' : body.length >= 160 ? 'detailed' : null
  const tone = /^(?:抱抱|辛苦了|慢慢来|别急|我理解|我在呢|我陪你|听起来你)/u.test(body) ? 'warm'
    : /^(?:(?:结论|答案|建议|要点)[是为，,：:\s]|直接说|先说结论|重点是)/u.test(body) ? 'direct' : null
  return { length, tone }
}

// 明确要求按回执顺序优先，撤回只是一道分界。绑定关系变化时从当前授权的来源重新计算。
function decide(rows, facet, now) {
  const rule = rows.find(row => row.facet === facet && row.observed === null)
  if (rule && VALUES[facet].includes(rule.value) && now >= rule.at && now - rule.at < 180 * DAY) {
    return { value: rule.value, basis: 'explicit', confidence: 1, samples: 1 }
  }
  const observations = []
  let last = Infinity
  for (const row of rows) {
    if (row.facet !== facet) continue
    const age = now - row.at
    if (row.observed === null) break
    if (!VALUES[facet].includes(row.value) || !VALUES[facet].includes(row.observed)
        || age < 0 || age >= 90 * DAY || last - row.at < SAMPLE_GAP) continue
    observations.push(row)
    last = row.at
    if (observations.length === LIMIT) break
  }
  if (observations.length < 3 || observations[0].at - last < DAY) return null
  let score = 0, mass = 0
  for (const row of observations) {
    const weight = (row.value === row.observed ? 1 : .7) * .5 ** ((now - row.at) / (30 * DAY))
    score += row.value === VALUES[facet][0] ? weight : -weight
    mass += weight
  }
  if (Math.abs(score) < 1.5 || Math.abs(score) < .6 * mass) return null
  const value = VALUES[facet][score > 0 ? 0 : 1]
  const confirmed = observations.filter(r => r.observed === value && r.value === value).length
  return { value, basis: 'learned', confidence: Math.round(100 * Math.abs(score) / (2 + mass)) / 100,
    samples: observations.length, confirmed }
}

export function createExpressionStyle({ store, config, now }) {
  store.exec(`
    CREATE TABLE IF NOT EXISTS expression_pending (
      owner TEXT PRIMARY KEY, at INTEGER NOT NULL, length TEXT, tone TEXT
    );
    CREATE TABLE IF NOT EXISTS expression_feedback (
      owner TEXT NOT NULL, facet TEXT NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL,
      value TEXT, observed TEXT, PRIMARY KEY(owner, facet, revision)
    );
    CREATE INDEX IF NOT EXISTS expression_feedback_age ON expression_feedback(at);
  `)
  const pending = store.prepare('SELECT * FROM expression_pending WHERE owner=?')
  const clear = store.prepare('DELETE FROM expression_pending WHERE owner=?')
  const remember = store.prepare('INSERT OR REPLACE INTO expression_pending VALUES (?,?,?,?)')
  const prune = store.prepare(`DELETE FROM expression_pending WHERE at < ? OR rowid IN
    (SELECT rowid FROM expression_pending ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET 128)`)
  const drop = store.prepare('DELETE FROM expression_feedback WHERE owner=? AND facet=?')
  const expire = store.prepare('DELETE FROM expression_feedback WHERE at <= ?')
  const latest = store.prepare(`SELECT at FROM expression_feedback WHERE owner=? AND facet=?
    AND observed IS NOT NULL ORDER BY revision DESC LIMIT 1`)
  const save = store.prepare('INSERT INTO expression_feedback VALUES (?,?,?,?,?,?)')
  const trim = store.prepare(`DELETE FROM expression_feedback WHERE rowid IN
    (SELECT rowid FROM expression_feedback WHERE owner=? AND facet=? AND observed IS NOT NULL
      ORDER BY revision DESC LIMIT -1 OFFSET ?)`)
  const enabled = () => config.engineEnabled !== false && config.stateInjectEnabled !== false && !config.workModeEnabled
  const ownerOf = id => typeof id === 'string' && !groupSession(id) ? sessionKey(id) : null
  const temporary = (row, at) => row && row.length === null && row.tone === null && at >= row.at && at - row.at <= FEEDBACK_WINDOW
  const queries = new Map()

  // 回复去重与待评价标记共同提交，不接收从“最近活跃窗口”猜出的来源。
  function reply(windowId, text, accept, work) {
    const owner = ownerOf(windowId)
    if (!owner) return accept()
    store.exec('SAVEPOINT expression_reply')
    try {
      const accepted = accept()
      if (accepted) {
        const at = now()
        if (work || !enabled()) clear.run(owner)
        // 临时要求只管本轮，不能将按要求给出的回答当作默认风格的样本。
        else if (!temporary(pending.get(owner), at)) {
          const { length, tone } = observed(text)
          if (length || tone) {
            remember.run(owner, at, length ?? null, tone ?? null)
            prune.run(at - FEEDBACK_WINDOW)
          } else clear.run(owner)
        }
      }
      store.exec('RELEASE expression_reply')
      return accepted
    } catch (error) {
      store.exec('ROLLBACK TO expression_reply; RELEASE expression_reply')
      throw error
    }
  }

  // 由 receive_human 的 SAVEPOINT 调用。只有相同来源的下一句真人输入能评价上一条回复。
  function receive(windowId, text, at, revision, work) {
    const owner = ownerOf(windowId)
    if (!owner) return
    const prev = pending.get(owner)
    if (prev && at >= prev.at) clear.run(owner)
    if (work) return
    const signal = cue(text)
    if (!signal) return
    // 关闭注入时不采集新反馈，仍可明确撤回。工作模式保持隔离。
    const reset = signal.direct && Object.values(signal.direct).every(value => value === null)
    if (!enabled() && !(reset && config.engineEnabled !== false && !config.workModeEnabled)) return
    if (signal.temporary) {
      remember.run(owner, at, null, null)
      prune.run(at - FEEDBACK_WINDOW)
      return
    }
    expire.run(at - 180 * DAY)
    if (signal.direct) {
      for (const [facet, value] of Object.entries(signal.direct)) {
        drop.run(owner, facet)
        save.run(owner, facet, revision, at, value, null)
      }
      return
    }
    const { facet, value } = signal
    if (!prev?.[facet] || at < prev.at || at - prev.at > FEEDBACK_WINDOW || value === prev[facet]) return
    if (signal.expected && signal.expected !== prev[facet]) return
    const prior = latest.get(owner, facet)
    if (prior && at - prior.at < SAMPLE_GAP) return
    save.run(owner, facet, revision, at, value === 'same' ? prev[facet] : value, prev[facet])
    trim.run(owner, facet, LIMIT)
  }

  function read(windowId) {
    const owner = ownerOf(windowId)
    const at = now()
    if (!enabled() || !owner || temporary(pending.get(owner), at)) return null
    const owners = visibleSessions(config, windowId).map(sessionKey)
    if (!owners.length) return null
    if (!queries.has(owners.length)) queries.set(owners.length, store.prepare(`SELECT facet, at, value, observed
      FROM expression_feedback WHERE owner IN (${owners.map(() => '?').join(',')}) ORDER BY revision DESC`))
    const rows = queries.get(owners.length).all(...owners)
    const result = {}
    for (const facet of Object.keys(VALUES)) {
      const choice = decide(rows, facet, at)
      if (choice) result[facet] = choice
    }
    return Object.keys(result).length ? result : null
  }

  return { reply, receive, read }
}
