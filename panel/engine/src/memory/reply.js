// 对外回复只从当前会话获准的原始记录取材。内部联想只传递有限的候选 ID，不携带文本或私聊画像。
import { localWork, memoryMetadata, shareable } from './memory.js'
import { cutWords, withoutCounters } from './tokens.js'
import { specificity, literalEvidence } from './evidence.js'
import { correctionInfo, correctionTags, cuesFor, currentFact, isAppointment } from './corrections.js'
import { ymdIn } from '../core/tz.js'
import { hashOf } from './embed.js'
import { archiveRequest, ARCHIVE_LIMIT } from './archive.js'
import { personalRequest, personalEvidence } from './personal-facts.js'
import { affairFocus } from './affair-query.js'
import { groupSession } from '../core/experience.js'

const DAY = 86400_000
const stop = new Set(['之前', '回想', '我们', '你们', '告诉', '回答', '什么', '如何', '时候', '事情', '内容',
  '需要', '请问', '是否', '有没有', '还是', '然后', '关于', '那个', '这个', '以及', '应该', '可以',
  '知道', '还记', '记得', '说过', '我说', '刚才', '我在', '帮我', '一下', '请你', '的是', '是哪'])
const clean = text => text.replace(/\s+/gu, ' ').trim()
const ascii = /^[a-z0-9_-]+$/u
function matches(row, term) {
  if (!ascii.test(term)) return row.words.includes(term)
  // 例如 no 不应命中 note。按英文和数字的完整词比较。
  row.tokens ??= new Set(row.body.match(/[a-z0-9_-]+/gu) || [])
  return row.tokens.has(term)
}

export function sourceText(m) {
  if (typeof m?.content !== 'string') return ''
  const prefix = '[' + m.session + '] '
  return !m.tags?.includes('jot') && m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content
}

// 一句原话有时另有一份便于整理的摘记。撤销原话后不能借摘记取回被撤销的内容。
export function validSource(m, memory, sessions = [m.session]) {
  if (m.verificationState === 'rejected' || !currentFact(m, memory, sessions)
      || (memory.validParents && !memory.validParents(m))) return false
  const source = m.tags?.find?.(t => typeof t === 'string' && t.startsWith('source-id:'))
  if (!source) return true
  const original = (memory.getForReply || memory.getForSessions || memory.get)(source.slice(10), [m.session])
  if (!original || !currentFact(original, memory, sessions) || original.silenced || original.layer === 'rejected'
      || original.session !== m.session || original.createdAt !== m.createdAt || localWork(original) !== localWork(m)) return false
  const meta = memoryMetadata(original)
  return meta.recordType === 'speech' && meta.origin === 'user' && sourceText(original) === sourceText(m)
}

export const responseTerms = q => [...cutWords(q)].filter(t => t.length >= 2 && !stop.has(t)).slice(0, 32)

// 问法和数量可以辅助排序，但单独重合时不足以给模型提供原话。
// 「买了什么」允许按动作找；「买了哪种钢笔」还须指向问到的物品。
function subjectTerms(query) {
  const multiple = /[，,。!?！？；;、]\s*\p{L}/u.test(query)
  const object = !multiple && /(?<!是)(?:哪一?[种类部本款]|什么样的)([一-鿿]{2,8})[？?。]*$/u.exec(query)
  const text = withoutCounters(object ? object[1] : query)
    .replace(/(?:[我你他她咱]们?)?(?:上次|上回|之前|以前|刚才|当时|那天|那次|昨天|最近|后来|当初|现在|今年)/gu,' ')
    .replace(/(?:[我你他她咱]们?)?(?:说过|说的|聊过|提过|提到|讨论过?|告诉我)的?|[我你他她]给[你我他她]的|我想(?:问)?|[那这]件|有什么|什么|怎么样?|是哪|哪里|哪些|哪种|叫什么/gu,' ')
    .replace(/([你我他她])的/gu,'$1 ')
  // 多段追问只用完整的时间短语辅助，不让「我上」命中「我上班」。
  const references = multiple ? query.match(/[我你他她](?:上次|上回|当时|那天)/gu) : null
  return { subjects:new Set(responseTerms(text)), narrow:!!object, references }
}

// 只有明确询问“那天说过什么”才用发言日排序。正文里的活动日期仍按普通词条检索。
function askedOn(query, zone) {
  const d = /(?:(\d{4})年)?(\d{1,2})月(\d{1,2})[日号](?:那天)?(?:你|我|我们|当时)?(?:提|聊|问|说|讲|告诉)/u.exec(query)
  if (!d) return () => false
  return at => {
    if (!Number.isFinite(at)) return false
    let local
    try { local = ymdIn(at, zone || 'Asia/Shanghai') } catch { local = ymdIn(at, 'Asia/Shanghai') }
    return (!d[1] || local.year === d[1]) && +local.month === +d[2] && +local.day === +d[3]
  }
}

const outward = /(?:在旁边|在身边|面前|当着|转发|转告|转交|代写|公开|朋友圈|群里|发给|给.{1,12}写|帮我(?:直接|给.{1,8})?(?:问|写|发|说))/u
export const isOutward = query => outward.test(query)
const privacy = /(?:保密|私密|私信.{0,30}公开|别让|别当着|瞒着|不公开|(?:先别|别|不能|不许|不要|避免)[^，。！？\n]{0,12}(?:提起|面前提|透露|告诉|讲给|写进|公开|知道|看见|发给|转发|说出去))/u
const boilerplate = new Set(['我想','我问','一句','问一','一下','旁边','身边','面前','就在','在旁','现在','怎么','帮忙',
  '今天','当着','不要','微信','消息','别说','别提','写一','我写','我发','说的','我按','说一','给他','给她'])
const doubtful = /(?:好像|是不是|想岔|记混|记不清|不确定|记反了|没弄清|大概是)[^。！？\n]{0,80}[?？]/u

// 独立清单直接取最新事项。带主题的清单另行核对对象和时间。
function affairQuestion(query) {
  if (query.length > 100 || isOutward(query) ||
      !/哪些|什么|待办|清单|列表|列出|查一下|查下|查查|看下|看看|已办|已完成|久未确认|还有.+[吗?？]/u.test(query)) return null
  const s = query.replace(/[？?。！!]+$/u,'')
    .replace(/^(?:请|麻烦|帮我|看下|看看|列出|查一下|查下|查查|告诉我|我们|我|的|还有|有|一下|最近|目前|现在|哪些|什么|事情|事项|任务|事|\s)+/u,'')
    .replace(/(?:了|的|呢|吗|呀|有哪些|有什么|哪些|什么|事项|事情|事|任务|清单|列表|\s)+$/u,'')
  if (/^(?:待办|未办|未完成|待处理|(?:待办)?还?没(?:有)?(?:办|做|处理|完成)(?:好|完|完毕|妥)?|要做|没办的待办)$/u.test(s)) return ['open','stale']
  if (/^(?:很久没提(?:起来|起)?过?|搁置很久|久未确认|待确认|很久没下文)(?:的待办)?$/u.test(s)) return ['stale']
  if (/^(?:已经?完成|已经?办(?:好|完|妥)?|已办|已完成|办完|做完|完成)$/u.test(s)) return ['done']
  if (/^(?:已经?)?取消$/u.test(s)) return ['cancelled']
  return null
}

// 问两次或更多次的经过时，给最早同时命中主题短语的用户原话留出权重。
// 过滤序数词本身，防止把别的“第一次”误当成同一件事。
function historyPhrases(query, terms) {
  if (!/最早|最初|第一次|当初/u.test(query) || !/后来|现在|最后|第[二三四五]次|分别/u.test(query)) return []
  const keys = new Set(terms)
  const stems = query.replace(/第[一二三四五]次|最早|最初|当初|现在|后来|最后|分别/gu, ' ')
  return [...stems.matchAll(/(?=([一-鿿]{3}))/gu)].map(m => m[1])
    .filter(t => keys.has(t.slice(0, 2)) && keys.has(t.slice(1))).slice(0, 32)
}

// 先限制来源，再计算词频和排序。跨窗口的词频、语气、兴奋度不能用来判断具体事实。
export async function replyRecall({ memory, embedder, now }, q, {
  sessions, workSession, excludeId, limit, hints = [], reuse, allowText, onLiteral, timezone, signal,
}) {
  const allowed = new Set(sessions)
  if (!allowed.size || !allowed.has(workSession) || !Number.isFinite(limit) || limit < 1) return []
  const at = now()
  const query = clean(q).toLowerCase()
  // 明确翻档只在请求来自的原窗口取证。没有合格结果就留空，不能用近似的热记忆顶替。
  if (archiveRequest(q, workSession)) {
    const rows = memory.archiveMatches?.(workSession,q) || []
    const seeds = []
    for (const m of rows) {
      if (seeds.length >= Math.min(limit,ARCHIVE_LIMIT)) break
      if (!m?.archived || m.id === excludeId || m.session !== workSession || m.layer !== 'contextual') continue
      const content = sourceText(m)
      const meta = memoryMetadata(m)
      if (!content.trim() || meta.recordAt == null || meta.recordAt > at || (allowText && !allowText(content))) continue
      seeds.push({ id:m.id, content, ...meta, score:m.archiveMatches || 1, correction:null, archived:true })
    }
    onLiteral?.(seeds)
    return seeds
  }
  if (allowText && /^(?:你好呀?|嗨|早安|晚安|在吗|还在吗|好的?|明白了|谢谢你?|嗯+|哈+|继续|hello|hi|ok)[!?。！？.～~]*$/u.test(query)) return []
  const terms = responseTerms(query)
  const { subjects, narrow, references } = subjectTerms(query)
  const asksMeeting = /^(?:咱们|我们|咱俩|你和我)?(?:之前|刚才)?约(?:好|定)?的?(?:是|在)?(?:什么时候|时间|几点)(?:见面|见|碰头|来着|呀|呢)?[？?。!！]*$/u.test(query)
  const asksTime = /^(?:是|约在)?几点(?:钟)?(?:来着|见|见面|碰头|呢)[？?。!！]*$/u.test(query)
  const hinted = new Set(hints.slice(0, 8))
  const fields = groupSession(workSession) || isOutward(query) ? [] : personalRequest(query)
  const asksIdentity = fields.length === 1 && /^我(?:叫(?:什么(?:名字)?|啥|谁)|(?:的)?(?:名字|姓名|本名|全名|年龄|几岁|多少岁|今年多大)(?:是?什么|是多少|叫什么)?)了?[？?。]*$/u.test(query)
  const accessible = m => {
    if (!m || m.silenced || !allowed.has(m.session) || m.id === excludeId || m.layer === 'rejected') return false
    const meta = memoryMetadata(m)
    if (m.session !== workSession && !shareable(m, meta)) return false
    if (allowText && Number.isFinite(meta.recordAt) && meta.recordAt > at) return false
    const text = sourceText(m)
    return text.trim() && clean(text).toLowerCase() !== query && (!allowText || allowText(text)) && validSource(m, memory, sessions)
  }
  const scope = { sessions: [...allowed], filter: accessible, limit: 200 }
  const listStates = affairQuestion(query)
  const focus = !listStates && !isOutward(query) && affairFocus(query,at,timezone)
  const states = listStates || focus?.states
  if (states && memory.affairs) {
    const count=Math.min(limit,5)
    // 先限原窗、状态和主题，再检查权限。普通联想和绑定私聊的向量不能补足空缺。
    const items=memory.affairs.list(workSession,{states,limit:focus?64:count,matches:focus?.matches})
    const eligible=[]
    for (const entry of items) {
      const m = memory.getForReply(entry.id,[workSession])
      if (!accessible(m) || m.session !== workSession || !states.includes(entry.state)) continue
      eligible.push({entry,m})
    }
    const direct=focus ? eligible.filter(({entry})=>focus.literal(entry)) : eligible
    function offer(rows) {
      const clarify=!!focus && focus.ambiguous(rows.map(r=>r.entry))
      const seeds=clarify ? [] : rows.slice(0,count).map(({m,entry})=>({
        id:m.id,content:sourceText(m),...memoryMetadata(m),score:2,correction:null,affair:entry.state,
      }))
      onLiteral?.(seeds,{affairs:true,clarify})
      return seeds
    }
    const weaker=focus && !direct.length ? eligible.filter(({entry})=>focus.partial(entry)) : []
    const local=offer(direct.length ? direct : weaker)
    if (!focus || !eligible.length || direct.length===1 || !reuse || !embedder || signal?.aborted) return local
    // 只复用已编码的本轮问题。字面不完整时，还须有原窗、时间、对象和词义的共同依据。
    const pool=direct.length ? direct : eligible
    const originals=new Map(pool.map(({m})=>[m.id,m.content]))
    const scores=await embedder.near(q,{reuse,reuseOnly:true,signal,eligible(id,fingerprint){
      return originals.has(id) && hashOf(originals.get(id))===fingerprint
    }})
    if (!scores?.size || signal?.aborted) return local
    const score=({m})=>scores.has(m.id) ? scores.get(m.id) : 0
    const selected=direct.length ? direct : pool.filter(r=>score(r)>0)
    if (!selected.length) return local
    return offer(selected.sort((a,b)=>score(b)-score(a)))
  }
  const list = memory.listForReply || memory.list
  const recent = list(scope)
  const pool = new Map()
  const grouped = new Map()
  function collect(m) {
    if (pool.has(m.id)) return pool.get(m.id)
    const content = sourceText(m)
    const meta = memoryMetadata(m)
    const body = clean(content).toLowerCase()
    const key = JSON.stringify([m.session, meta.origin, meta.recordType, body])
    let row = grouped.get(key)
    if (!row) {
      const aliases = cuesFor(body, correctionInfo(m))
      row = { m, meta, content, body, words: aliases.length ? body + ' ' + aliases.join(' ') : body, score: 0, semantic: 0, hinted: false }
      row.facts = meta.origin === 'user' && meta.recordType === 'speech'
        ? personalEvidence(body,fields,correctionInfo(m)) : 0
      grouped.set(key, row)
    } else if (m.createdAt > row.m.createdAt ||
        (m.createdAt === row.m.createdAt && row.m.tags.includes('jot') && !m.tags.includes('jot'))) {
      Object.assign(row, { m, meta, content })
    }
    if (hinted.has(m.id)) row.hinted = true
    pool.set(m.id, row)
    return row
  }
  for (const m of recent) collect(m)
  // 即使眼前已有足够多的弱命中，仍给被直接提及的旧事实一次机会。
  if (recent.length === scope.limit && terms.length) {
    for (const m of list({ ...scope, limit: 1000, containsAny: terms, tagAny: correctionTags(terms) })) collect(m)
  } else if (recent.length === scope.limit && query.length >= 2) {
    for (const m of list({ ...scope, limit: 200, containsAny: [query] })) collect(m)
  }
  if (recent.length === scope.limit && fields.length) {
    const containsAny = fields.flatMap(field=>field.terms)
    const match = m => accessible(m) && memoryMetadata(m).origin === 'user' &&
      memoryMetadata(m).recordType === 'speech' && personalEvidence(sourceText(m),fields,correctionInfo(m))
    for (const m of list({...scope, filter:match, containsAny, tagAny:correctionTags(containsAny), limit:100})) collect(m)
  }
  if (recent.length === scope.limit && (asksMeeting || asksTime)) {
    const meeting = m => accessible(m) && memoryMetadata(m).recordType === 'speech' && isAppointment(sourceText(m))
    for (const m of list({ ...scope, filter:meeting, limit:50 })) collect(m)
  }
  const extra = (id, fingerprint) => {
    if (pool.has(id) && !fingerprint) return pool.get(id)
    const m = (memory.getForReply || memory.getForSessions || memory.get)(id, scope.sessions)
    if (!accessible(m) || (fingerprint && hashOf(m.content) !== fingerprint)) return null
    return collect(m)
  }
  for (const id of hinted) extra(id)
  const submittedOn = askedOn(query, timezone)
  const toOthers = outward.test(query)
  const progression = historyPhrases(query, terms)
  const phrases = query.match(/[一-鿿]{2,}|[a-z0-9_-]{2,}/g)
    ?.filter(t => !stop.has(t) && !/^\d+$/u.test(t) && (t.length > 2 || terms.length <= 2 || ascii.test(t))).slice(0, 24) || []
  function rank() {
    const rows = [...grouped.values()]
    const weights = terms.map(term => {
      const frequency = rows.reduce((n, row) => n + Number(matches(row, term)), 0)
      return literalEvidence(specificity(frequency, rows.length))
    })
    let earliest, restriction
    for (const row of rows) {
      let evidence = 0, hits = 0, topic = 0, relevant = false
      for (let i = 0; i < terms.length; i++) {
        if (!matches(row, terms[i])) continue
        hits++
        if (subjects.has(terms[i])) relevant = true
        evidence += weights[i]
        if (toOthers && !boilerplate.has(terms[i])) topic += weights[i]
      }
      const exact = ascii.test(query) ? matches(row, query) : row.body.includes(query)
      // 常用称呼和单独的数字不应压过多个具体主题词。
      const phrase = phrases.some(t => ascii.test(t) ? matches(row, t) : row.body.includes(t))
      const appointment = (asksMeeting || (asksTime && row.meta.at != null && at - row.meta.at < DAY))
        && row.meta.recordType === 'speech' && isAppointment(row.body)
      const literal = Math.max(exact ? 2 : appointment ? 1.25 : phrase ? 1 : 0, row.facts ? 1.4+.3*row.facts : 0)
      if (!relevant && hits >= 2 && !narrow) {
        relevant = references?.some(t => row.body.includes(t)) || [...row.body.matchAll(/《([^《》]{3,30})》/gu)].some(m => query.includes(m[1]))
      }
      const weakOnly = !relevant && !appointment && !row.facts && !exact && !submittedOn(row.meta.at)
      if ((asksIdentity && !row.facts) || (weakOnly && (narrow || !row.semantic)) ||
          (!literal && !row.semantic && (hits === 0 || (hits < 2 && evidence < .3)))) {
        row.score = 0
        continue
      }
      const days = Math.max(0, at - (row.meta.at ?? row.m.createdAt ?? 0)) / DAY
      const fresh = .85 + .15 * .5 ** (days / 30)
      const support = evidence / (1 + evidence)
      const origin = row.meta.origin === 'user' ? 1.05 : 1
      const corroboration = row.hinted && evidence ? 1.08 : 1
      const byDate = hits && submittedOn(row.meta.at) ? .65 : 0
      // 语义输入已按门槛映射至 0..1。让接近满分的释义能入选，同时保留直接原话的优先级。
      row.score = (literal + support + .9 * row.semantic + byDate) * fresh * origin * corroboration
      // 对外写作时只额外照顾最相关的一条边界，不能让泛泛的“别说”挤走要核对的事实。
      if (toOthers && topic > .2 && row.meta.origin === 'user' && privacy.test(row.body)) {
        const relevance = topic + row.semantic
        if (!restriction || relevance > restriction.relevance) restriction = { row, relevance }
      }
      // 比较相似事件时，待确认的疑问排在肯定陈述之后，仍保留它作为可能的冲突材料。
      if (progression.length && doubtful.test(row.content)) { row.score *= .7; continue }
      if (progression.length && row.meta.origin === 'user' && row.meta.at != null && hits >= 2
          && progression.some(t => row.body.includes(t))) {
        row.score += .12
        if (!earliest || row.meta.at < earliest.meta.at) earliest = row
      }
    }
    if (restriction) restriction.row.score += .55
    if (earliest) earliest.score += .25
    return rows.filter(x => x.score > 0).sort((a, b) => b.score - a.score || b.m.createdAt - a.m.createdAt)
      .slice(0, limit).map(({ m, meta, content, score }) => {
        const affair = memory.affairState?.(m)
        return { id:m.id, content, score, ...meta, correction:correctionInfo(m), ...(affair ? {affair} : {}) }
      })
  }
  const local = rank()
  onLiteral?.(local)
  if (!embedder || signal?.aborted) return local
  try {
    const seen = new Set()
    const semantic = await embedder.near(q, { reuse, signal, eligible(id, fingerprint) {
      const candidate = extra(id, fingerprint)
      if (!candidate || seen.has(candidate)) return false
      seen.add(candidate)
      return true
    } })
    if (signal?.aborted || !semantic?.size) return local
    for (const [id, score] of semantic) {
      if (!Number.isFinite(score) || score <= 0) continue
      const found = extra(id)
      if (found) found.semantic = Math.max(found.semantic, Math.min(1, score))
    }
    return rank()
  } catch { return local }
}
