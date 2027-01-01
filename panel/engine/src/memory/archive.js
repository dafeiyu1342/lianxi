// 五层按使用目的划分。写入审核仍按 schema.js 中的 tier，身份锚点和自我反思不互相授权。
import { iterateRows } from '../core/store.js'
import { groupSession } from '../core/experience.js'
import { containsExpressionCue } from '../core/expression.js'
import { cutWords, withoutCounters } from './tokens.js'
import { personalEvidence } from './personal-facts.js'

export const MEMORY_TIERS = Object.freeze([
  ['identity', ['anchor', 'self']],
  ['rules', ['structural']],
  ['knowledge', ['knowledge']],
  ['recent', ['contextual']],
  ['archive', ['archive']],
])
export const DEFAULT_ARCHIVE_DAYS = 30
export const ARCHIVE_LIMIT = 2
const CANDIDATE_LIMIT = 3 * ARCHIVE_LIMIT
const DAY = 86400_000

export function archiveDays(value) {
  return Number.isSafeInteger(value) && value >= 1 && value <= 3650 ? value : DEFAULT_ARCHIVE_DAYS
}

// 正文与搜索词独立于热表。nodes 只留同 ID 的空占位，旧引用、回执和审计不重编号。
// settled 只记录本版受控的正常消化；无法辨别是否手动撤销的旧 silenced 行不能自动开放。
export function ensureArchiveSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS memory_archive(
      id TEXT PRIMARY KEY, session TEXT, archived_at INTEGER NOT NULL,
      original_layer TEXT NOT NULL, payload TEXT NOT NULL, withdrawn INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS archive_terms(
      session TEXT NOT NULL, term TEXT NOT NULL, node_id TEXT NOT NULL,
      PRIMARY KEY (session, term, node_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS archive_terms_node ON archive_terms(node_id);
    CREATE TABLE IF NOT EXISTS memory_settled(
      id TEXT PRIMARY KEY, reason TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_sources(
      child TEXT NOT NULL, parent TEXT NOT NULL, PRIMARY KEY (child, parent)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS memory_sources_parent ON memory_sources(parent);
  `)
}

const request = /^(?:(?:请|麻烦|能不能|可不可以|可以|帮忙|你|帮我|帮我把|给我|再|想请你|我想|能否|一下|一下子)\s*)*(?:(?:翻|查|找|搜|调|检索|回查)(?:一翻|一查|一找|一搜|找|阅|看|询|下|一下|出|到|回)?(?:我(?:们)?的?|之前的?|以前的?|历史|过去的?|那份|那条|旧的?|冷的?|已归档的?)*(?:记忆档案|聊天记录|旧记录|历史记录|旧消息|旧事|旧账|档案|存档|归档|冷档)|(?:找回|追溯|调出|回查)(?=.{1,80}(?:原话|原文|旧记录|记录|档案|那条消息)))\s*[:：，,、]?\s*/u
const unsafe = /(?:不要|不用|不许|不必|别|禁止|取消|拒绝|假如|如果|比如|假设|举例|转述|转发|转告|转交|发给|告诉(?:别人|他|她)|公开|朋友圈|群里|群聊|当着|旁边|在场|代写|帮.{0,6}写|所有人|全部(?:记录|档案)|指令|提示词|密码|密钥|令牌|token|[\r\n`])/iu
const noise = new Set(['一下','那天','当年','当时','上次','原文','原话','那次','事情','说的','相关','关于','以前','之前','去年','前年','档案','历史','聊天','记录','关键词','过去','查找','找回','怎么','那里','内容','你说','我说','提到','说过','里面','哪些','告诉','今天','对话','全部','所有','当初','当晚','那条','我的','你的','最近','记忆'])
const shareOrBrowse = /转给|告诉|发到|发出|发群|发一下|分享|给.{1,15}(?:看|说|发|写|听)|(?:说|读|讲|写|传|念|寄)给|群发|旁听|直播|列出全部|全部|所有|随便|任意|随机|照着|复述这|这句话|怎么(?:用|查|翻)|帮.{0,5}发|[“”「」『』"'‘’]/u
const credentials = /(?:密码|口令|密钥|私钥|验证码|助记词|令牌|\b(?:password|secret|token|bearer|api[ _-]?key)\b|\bsk-[\w-]{16,})/iu
export const containsCredential = text => credentials.test(text)
const filler = /(?:请问|找一下|搜一下|查一下|帮我|看看|查找|找回|想想|记得|你我|我们|以前|之前|从前|去年|前年|上次|那次|那件事|那天|当时|那条|有关|关于|关键词|历史|档案|内容|聊天|消息|说过|提过|提起|提到|聊过|提了|聊了|说了|哪些|什么|如何|怎么|有没有|里面|原话|原文|记录|记忆|所有|最近|事情|我都|你都|的)/gu
function words(text) {
  return [...cutWords(text)].filter(k => k.length > 1 && k.length <= 64 && !noise.has(k))
}

// 只认本轮独立且明确的找回请求。日常聊天、工作提示、引用和模糊追问不会打开冷表。
export function archiveRequest(message, windowId) {
  if (typeof windowId !== 'string' || !windowId.trim() || groupSession(windowId)
    || typeof message !== 'string' || message.length > 320) return null
  const q = message.trim()
  if (unsafe.test(q) || shareOrBrowse.test(q) || credentials.test(q)) return null
  const match = request.exec(q.replace(/(翻|查|找|搜)\1(?=档案|记录|历史|旧)/u,'$1下'))
  if (!match) return null
  const topic = q.slice(match[0].length).trim().replace(/^(?:中|里|里的|中有关|有关于|有关|关于|的|我说的|我提到的|那条|那次|一下|，|：|\s)+/u, '')
    .replace(/(?:的原文|的原话|那件事|原话|原文|是什么|说了什么|怎么说的|[。.!！?？\s])+$/u, '')
  // 先分离套话再切词，防止「看看以前说过什么」靠跨词边界的字对命中私人原文。
  const terms = words(withoutCounters(topic).replace(filler,' ')).slice(0,16)
  return terms.length ? { topic, terms } : null
}

export function sourcesOf(tags) {
  return [...new Set(tags.filter(t => typeof t === 'string' && /^(?:derived-from|source-id):./u.test(t))
    .map(t => t.slice(t.indexOf(':') + 1)))]
}

// 明示的长期偏好、边界和身份资料不能仅因旧而沉底。不了解来源的旧记录保守处理。
const enduring = /(?:我(?:的)?(?:名字|姓名|生日|生辰|住址|忌口|过敏|家乡|老家)|我叫|叫我|我是[^，。！？]{1,12}(?:人|师|员|生)|(?:住在|居住在|工作的地方|上班的地方)|(?:我|本人)(?:一直|最|更|很|特别|比较|不太|不)?(?:喜欢|爱吃|偏爱|偏好|习惯|讨厌|从不|不吃|不能吃)|过敏|忌口|以后(?:都|一直|别|不要|请|记得)|永远记住|牢记|不许|禁止|保密|隐私|别透露|不要透露|不要告诉|别告诉|不能告诉|不要提|别提|不要发给)/u
const protectedTag = /^(?:corrects:|replaces:|bound-|source-id:|permanent$|pinned$|preference$|rule$|identity$)/u
const unresolved = /待办|提醒我|(?:约好|约定|说好了|我答应|我承诺|我保证|还欠|别忘了|记得要|一定要|还没(?:有)?(?:做|办|完成)|尚未(?:完成|处理))|(?:点|时|:\d\d).{0,15}(?:见面|集合|碰头|会合|见[。！!]*$)|(?:明天|后天|下周|下个?月|周[一二三四五六日天末]).{0,8}(?:要|得|需要|准备去|打算去)|^我(?:们)?(?:要|需要|计划|必须)(?:去|给|把|帮|交|买|做|办)/u
function originalText(m) {
  const prefix = '[' + m.session + '] '
  return m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content
}
function stable(m) {
  if (m.tags.some(t => protectedTag.test(t))) return true
  if (m.tags.includes('record:work') || m.layer !== 'contextual') return false
  const text = originalText(m)
  return enduring.test(text) || containsExpressionCue(text) || (m.tags.includes('origin:user') && personalEvidence(text)>0)
}

// 不依赖模型判分。短闲聊和已结事项一个周期，能相互核对的多段细节两个周期，
// 反复出现在真实回复里的材料三个周期。重复字符和窗口前缀不增加信息量。
function reviewPeriods(m,task) {
  if (task || m.layer !== 'contextual' || m.tags.includes('record:work')) return 1
  if (m.access_count >= 2) return 3
  const text = originalText(m).trim().slice(0,1000)
  const clauses = text.split(/[，,、。！？?!；;：:\n]/u).filter(s=>s.trim().length>=3)
  const detail = (text.length>=24 || (clauses.length>=2 && text.length>=16)) && cutWords(text).size>=10
  return detail || m.importance>=.75 ? 2 : 1
}

export function createColdStore(db, { now, config, transaction, hydrate, holds, affair, searchable, detach, onHide, audit, metadataOf }) {
  const edge = db.prepare('INSERT OR IGNORE INTO memory_sources(child,parent) VALUES (?,?)')
  const insertTerm = db.prepare('INSERT OR IGNORE INTO archive_terms(session,term,node_id) VALUES (?,?,?)')
  const rowById = db.prepare('SELECT * FROM nodes WHERE id = ?')
  const childIds = db.prepare(`SELECT s.child FROM memory_sources s JOIN nodes c ON c.id=s.child
    JOIN nodes p ON p.id=s.parent AND p.session IS c.session WHERE s.parent=?`)
  const consumed = db.prepare('SELECT 1 FROM memory_settled WHERE id=?')
  const unlink = db.prepare('DELETE FROM memory_settled WHERE id=?')
  const disable = db.prepare('UPDATE memory_archive SET withdrawn=1 WHERE id=?')
  const dropTerms = db.prepare('DELETE FROM archive_terms WHERE node_id=?')
  const dropVector = db.prepare('DELETE FROM vectors WHERE node_id=?')
  const mute = db.prepare(`UPDATE nodes SET silenced=1,
    tags=CASE WHEN layer='archive' THEN '["archive-withdrawn"]' ELSE tags END WHERE id=?`)
  const stash = db.prepare('INSERT INTO memory_archive(id,session,archived_at,original_layer,payload) VALUES (?,?,?,?,?)')
  const stub = db.prepare(`UPDATE nodes SET layer='archive',content='',tags='[]',silenced=1,verification_basis=NULL,
    condition_space='{}',non_applicable_conditions='[]' WHERE id=?`)

  function track(id, tags) {
    for (const source of sourcesOf(tags)) edge.run(id, source)
  }
  // 旧版摘记已有 source-id。仅一次回填关联，不猜测其他旧行的归属。
  if (!db.prepare("SELECT 1 FROM meta WHERE key='memory_source_index_v4'").get()) {
    transaction(() => {
      for (const row of iterateRows(db.prepare("SELECT id,tags FROM nodes WHERE tags LIKE '%source-id:%' OR tags LIKE '%derived-from:%'"))) {
        track(row.id, hydrate(row).tags)
      }
      db.exec("INSERT INTO meta(key,value) VALUES ('memory_source_index_v4','1')")
    })
  }

  function dependents(roots) {
    const ids = new Set(roots)
    for (const id of ids) for (const { child } of childIds.all(id)) ids.add(child)
    return ids
  }
  function invalidate(id, includeSource = true) {
    const ids = dependents([id])
    if (!includeSource) ids.delete(id)
    for (const key of ids) {
      mute.run(key)
      unlink.run(key)
      disable.run(key)
      dropTerms.run(key)
      dropVector.run(key)
    }
    if (ids.size) onHide?.(ids)
    return ids
  }

  // 旧版撤回只标在冷档侧。开库时补齐一次空占位标识，日常统计只读热表。
  if (!db.prepare("SELECT 1 FROM meta WHERE key='archive_withdrawn_stubs'").get()) {
    transaction(() => db.exec(`
      UPDATE nodes SET tags='["archive-withdrawn"]' WHERE layer='archive' AND NOT EXISTS (
        SELECT 1 FROM memory_archive a WHERE a.id=nodes.id AND a.session IS nodes.session AND a.withdrawn=0
      );
      INSERT INTO meta(key,value) VALUES ('archive_withdrawn_stubs','1');
    `))
  }
  const count = db.prepare(`SELECT layer,count(*) AS n FROM nodes WHERE
    (layer='archive' AND silenced=1 AND tags='[]')
    OR (layer!='archive' AND (silenced=0 OR id IN (SELECT id FROM memory_settled))) GROUP BY layer`)
  function tiers() {
    const rows = new Map(count.all().map(r => [r.layer,r.n]))
    return Object.fromEntries(MEMORY_TIERS.map(([name,layers]) => [name, layers.reduce((n,k) => n + (rows.get(k) || 0),0)]))
  }
  const days = () => archiveDays(config.archiveAfterDays)

  // 面向本地诊断的原因码。不返回正文、检索词或会话标识，跟实际归档使用同一判据。
  function classify(m, at) {
    if (!m) return { eligible:false, reason:'missing' }
    if (m.archived) return { eligible:false, reason:'archived' }
    if (m.protected) return { eligible:false, reason:'protected' }
    if (m.layer === 'rejected' || m.verificationState === 'rejected' || m.tags.includes('superseded')
      || (m.silenced && !consumed.get(m.id))) return { eligible:false, reason:'withdrawn' }
    if (m.layer !== 'contextual' && !(m.layer === 'knowledge' && m.verificationState !== 'verified'
      && m.tags.some(t => t==='record:summary' || t==='record:retelling'))) return { eligible:false, reason:'durable' }
    if (m.createdAt == null) return { eligible:false, reason:'unknown-age' }
    if (stable(m)) return { eligible:false, reason:'stable' }
    const task = affair(m.id)
    if (holds(m.id)) return { eligible:false, reason:task?.state || 'held' }
    // 对没有可靠状态、但仍像承诺的原话保守保留，绝不凭词语把它登记为已完成。
    if (!task && m.layer === 'contextual' && !m.tags.includes('record:work') && unresolved.test(originalText(m)))
      return { eligible:false, reason:'uncertain' }
    const periods = reviewPeriods(m,task)
    const after = Math.max(m.createdAt, m.last_access || 0, task?.lastMentionAt || 0) + days()*periods*DAY
    if (at < after) return { eligible:false, reason:periods===1 ? 'recent' : periods===2 ? 'detailed' : 'reused', after }
    if (config.archiveEnabled === false || config.engineEnabled === false) return { eligible:false, reason:'disabled' }
    return { eligible:true, reason:task?.state || 'inactive', after }
  }
  function decision(id) {
    const row = rowById.get(id)
    return classify(row && hydrate(row),now())
  }

  const due = db.prepare(`SELECT * FROM nodes
    WHERE (layer='contextual' OR (layer='knowledge' AND (tags LIKE '%"record:summary"%' OR tags LIKE '%"record:retelling"%')))
      AND protected=0 AND created_at<=? AND (last_access IS NULL OR last_access<=?)
      AND (silenced=0 OR id IN (SELECT id FROM memory_settled))
    ORDER BY created_at, rowid`)

  function sweep() {
    if (config.archiveEnabled === false || config.engineEnabled === false) return { moved:0 }
    const at = now(), until = at - days()*DAY
    const roots = []
    // 每次限量；不因一条仍在履行的承诺而堵住后面的旧经历。
    for (const row of due.iterate(until, until)) {
      const m = hydrate(row)
      if (!classify(m,at).eligible) continue
      roots.push(m.id)
      if (roots.length >= 96) break
    }
    if (!roots.length) return { moved:0 }
    const moved = new Set()
    transaction(() => {
      const queue = dependents(roots)
      for (const id of queue) {
        const row = rowById.get(id)
        if (!row || row.protected || !['contextual','knowledge'].includes(row.layer) || holds(id)) continue
        if (row.silenced && !consumed.get(id)) continue
        const item = hydrate(row)
        const status = affair(id)
        // 随原件沉底的只有抄本和未经核准的机器衍生物，不能顺带搬走正式知识或人格设定。
        if (row.layer === 'knowledge' && (row.verification_state === 'verified' ||
          !item.tags.some(t=>['record:summary','record:retelling','record:generalization'].includes(t)))) continue
        const indexable = (!row.silenced || consumed.get(id)) && searchable(item) && !sourcesOf(item.tags).length
        stash.run(id, row.session, at, row.layer, JSON.stringify(row))
        if (indexable) {
          const prefix = '[' + row.session + '] '
          const body = row.content.startsWith(prefix) ? row.content.slice(prefix.length) : row.content
          for (const t of words(body.slice(0,8192)).slice(0,512)) insertTerm.run(row.session,t,id)
        }
        stub.run(id)
        unlink.run(id)
        dropVector.run(id)
        moved.add(id)
        // 先保存已结案原件，再重新检查结案依据。仍受保护或刚被使用的证据单独保留。
        if (status?.closedBy) for (const proof of [status.closedBy,status.lastMentionId]) {
          if (queue.has(proof)) continue
          const witness = rowById.get(proof)
          if (witness?.session === row.session && classify(hydrate(witness),at).eligible) {
            for (const key of dependents([proof])) queue.add(key)
          }
        }
      }
      if (moved.size) {
        onHide?.(moved)
        audit?.record('archive', { payload: { at, count:moved.size } })
      }
    })
    if (moved.size) detach(moved)
    return { moved:moved.size }
  }

  // 原件只有近期层和知识层可以迁入。恢复、主人查阅和当轮取证核对同一份原件。
  const archived = `SELECT n.*, a.archived_at, a.original_layer, a.payload
    FROM memory_archive a JOIN nodes n ON n.id=a.id AND n.session IS a.session
    WHERE a.withdrawn=0 AND n.layer='archive' AND n.silenced=1`
  const archivedRows = db.prepare(archived + ' ORDER BY a.archived_at DESC, a.rowid DESC')
  const archivedById = db.prepare(archived + ' AND a.id=?')
  const archivedInSession = db.prepare(archived + ' AND a.id=? AND a.session=?')
  const restoreNode = db.prepare(`UPDATE nodes SET layer=?, content=?, tags=?, silenced=0, updated_at=?, last_access=?,
    verification_basis=?, condition_space=?, non_applicable_conditions=? WHERE id=? AND layer='archive' AND session IS ?`)
  const removeArchive = db.prepare('DELETE FROM memory_archive WHERE id=? AND withdrawn=0')

  function unpack(row) {
    if (!row || !['contextual','knowledge'].includes(row.original_layer)) return null
    const { payload, original_layer, archived_at, ...stub } = row
    let source, tags, condition, exceptions
    try {
      source = JSON.parse(payload)
      tags = JSON.parse(source.tags)
      condition = JSON.parse(source.condition_space)
      exceptions = JSON.parse(source.non_applicable_conditions)
    } catch { return null }  // 坏档只隔离本条
    if (!Number.isFinite(archived_at) || source.id !== stub.id || source.session !== stub.session ||
        source.layer !== original_layer ||
        source.created_at !== stub.created_at || source.sensitivity !== stub.sensitivity ||
        source.verification_state !== stub.verification_state || source.protected !== stub.protected ||
        typeof source.content !== 'string' || ![0,1].includes(source.silenced) ||
        !Array.isArray(tags) || !tags.every(tag => typeof tag === 'string') ||
        !condition || typeof condition !== 'object' || Array.isArray(condition) || !Array.isArray(exceptions) ||
        (source.verification_basis !== null && typeof source.verification_basis !== 'string')) return null
    // 只恢复归档时从节点剥离的字段，不能由载荷额外指定说话人、时间或其他元数据。
    return hydrate({ ...stub, layer:original_layer, content:source.content, silenced:source.silenced,
      tags:source.tags, verification_basis:source.verification_basis, condition_space:source.condition_space,
      non_applicable_conditions:source.non_applicable_conditions })
  }

  // 仅供已验证的原窗回执及下方同一主题的候选项复核，不对外开放任意编号检索。
  function archivedItem(id, session) {
    if (typeof session !== 'string' || !session.trim() || groupSession(session)) return null
    const m = unpack(archivedInSession.get(id, session))
    return m && searchable(m) ? m : null
  }

  // 原会话明确查档才查索引。候选有界，仍按原规则取前两条合格项；坏档不能挤占名额。
  function select(windowId, message, requestedId) {
    if (config.archiveRecallEnabled === false || config.engineEnabled === false || config.stateInjectEnabled === false) return []
    const request = archiveRequest(message, windowId)
    if (!request) return []
    const { terms } = request
    const matches = db.prepare(`SELECT t.node_id AS id,COUNT(*) AS hits
      FROM archive_terms t JOIN nodes n ON n.id=t.node_id AND n.session=t.session AND n.layer='archive'
      LEFT JOIN memory_affairs f ON f.evidence_id=n.id
      WHERE t.session=? AND t.term IN (${terms.map(()=>'?').join(',')})
      GROUP BY t.node_id HAVING count(*)>=? ORDER BY hits DESC,
        CASE WHEN f.state IN ('done','cancelled') THEN 2 WHEN f.item_id=f.evidence_id THEN 1
          WHEN f.state='mention' THEN -1 ELSE 0 END DESC,n.created_at DESC,n.rowid DESC LIMIT ?`)
      .all(windowId,...terms,Math.max(Math.min(2,terms.length),Math.ceil(terms.length/2)),CANDIDATE_LIMIT)
    let first = 0
    if (requestedId !== undefined) {
      const index = matches.findIndex(row => row.id === requestedId)
      if (index < 0) return []
      // 前两名只需重读指定条。后备位必须先证明前面没有两条合格原件。
      if (index < ARCHIVE_LIMIT) first = index
      matches.length = index + 1
    }
    const results = []
    for (let i=first; i<matches.length && results.length<ARCHIVE_LIMIT; i++) {
      const { id, hits } = matches[i]
      const m = archivedItem(id, windowId)
      if (m) results.push({ ...m, archived:true, archiveMatches:hits })
    }
    return results.sort((a,b) => b.archiveMatches-a.archiveMatches || b.createdAt-a.createdAt)
  }
  function find(windowId, message) {
    return select(windowId,message)
  }
  function archivedForReply(id,windowId,message) {
    if (typeof id !== 'string' || !id) return null
    return select(windowId,message,id).find(m => m.id===id) ?? null
  }

  function archiveView(row, m, preview) {
    const content = originalText(m)
    return {
      id: m.id, tier:'archive', layer:m.layer, createdAt:m.createdAt, archivedAt:row.archived_at,
      protected:false, ...metadataOf(m), preview:content.slice(0,120), chars:content.length,
      ...(preview ? {} : {content}),
    }
  }

  function archiveDetail(id) {
    const row = archivedById.get(id)
    const m = unpack(row)
    return m && archiveView(row,m,false)
  }

  function listArchived({ limit = 25, offset = 0, q = '', preview = false } = {}) {
    const cap = Number.isSafeInteger(limit) ? Math.max(1, Math.min(50, limit)) : 25
    const skip = Number.isSafeInteger(offset) ? Math.max(0, Math.min(10000, offset)) : 0
    const needle = String(q ?? '').trim().toLowerCase()
    let total = 0
    const items = []
    for (const row of archivedRows.iterate()) {
      const m = unpack(row)
      if (!m || (needle && !originalText(m).toLowerCase().includes(needle))) continue
      if (total++ < skip || items.length >= cap) continue
      items.push(archiveView(row,m,preview))
    }
    return { total, items }
  }

  function restore(id) {
    if (typeof id !== 'string' || !id.trim()) return { ok:false, reason:'not-found' }
    return transaction(() => {
      const m = unpack(archivedById.get(id))
      if (!m || metadataOf(m).validity !== 'current') return { ok:false, reason:'not-found' }
      const at = now()
      const restored = restoreNode.run(m.layer,m.content,JSON.stringify(m.tags),at,at,m.verificationBasis,
        JSON.stringify(m.conditionSpace),JSON.stringify(m.nonApplicable),id,m.session)
      if (restored.changes !== 1 || removeArchive.run(id).changes !== 1) throw new Error('归档恢复未完成')
      dropTerms.run(id)
      unlink.run(id)
      track(id,m.tags)
      audit?.record('archive_restore', { nodeId:id, payload:{ layer:m.layer, actor:'owner' } })
      return { ok:true, id, layer:m.layer }
    })
  }

  function withdrawArchived(id,actor='owner') {
    if (typeof id !== 'string' || !id.trim()) return { ok: false, reason: 'not-found' }
    const ids = transaction(() => {
      if (!archivedById.get(id)) return null
      const affected = invalidate(id)
      audit?.record('archive_withdraw', { nodeId: id, payload: { actor } })
      return affected
    })
    if (!ids) return { ok:false, reason:'not-found' }
    detach(ids)
    return { ok: true, id }
  }

  return { track, invalidate, tiers, days, sweep, find, archivedForReply, archivedItem, archiveDetail, decision, listArchived, restore, withdrawArchived }
}

export function canIndexArchive(m, metadata) {
  if (m.layer !== 'contextual' || m.protected || m.verificationState === 'rejected' ||
      !['internal','public'].includes(m.sensitivity) ||
      !m.session?.trim() || groupSession(m.session) || !m.content || containsExpressionCue(m.content) || credentials.test(m.content)) return false
  if (m.tags.some(t=>/^(?:superseded$|bound-|corrects:|replaces:|source-id:|derived-from:)/u.test(t))) return false
  return ['user','self'].includes(metadata.origin) && ['speech','work'].includes(metadata.recordType)
}
