// 事项只是原记录的索引。所有状态变化都须能回查同一私聊的证据，不保存第二份正文。
import { iterateRows } from '../core/store.js'
import { randomUUID } from 'node:crypto'
import { groupSession } from '../core/experience.js'
import { containsExpressionCue } from '../core/expression.js'
import { contactPhrase, reminderWithdrawal, revisedReminder } from '../core/outreach.js'
import { archiveDays } from './archive.js'

const DAY = 86400_000
const BACKFILL = 'memory_affairs_backfill_v1'
export const AFFAIR_LABELS = Object.freeze({ open:'待办', stale:'久未确认', done:'已办', cancelled:'已取消' })

export function ensureAffairsSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_affairs(
      evidence_id TEXT PRIMARY KEY, item_id TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('open','mention','done','cancelled')), at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS memory_affairs_item ON memory_affairs(item_id,at DESC);
  `)
}

const uncertain = /[“”「」『』"'‘’\x60\r\n]|假如|如果|假设|打个比方|比如|举例|例如|引用|翻译|转述|听说|据说|(?:他|她|他们|别人|用户|同事|朋友)说|可能|似乎|好像|大概|也许|据称|说错了|记错了|更正|纠正/u
const question = /[?？]|吗|是否|怎么|如何|什么时|几时|能不能|可不可以|有没有|是不是|了没|[吧呢么]$/u
const negative = /没|未|不|别|暂缓|尚欠|差点|尚待|还差|还要等|无法/u
const habit = /平时|总是|经常|习惯|每[天日周月年晚]|一直|喜欢|偏好|讨厌|希望|有空|有机会|想要|想去|或许/u
const when = /^(?:(?:今天|明天|后天|大后天|今晚|明早|明晚|半个?小时后|稍后|待会儿?|(?:[本下这]?周|星期)[一二三四五六日天末]|本周|下周|下个?月|(?:[零一二三四五六七八九十\d]+月)?[零一二三四五六七八九十\d]+[号日]|早上|上午|中午|下午|傍晚|晚上|[一二两三四五六七八九十\d]+点半?|\d{1,2}:\d\d)(?:前|之前|后)?\s*)+/u
const verbs = '购买|买|领取|取|办理|补办|申办|办|提交|递交|交付|缴费|续费|充值|缴纳|缴|交|支付|付|归还|续借|还|预订|预定|预约|订|送还|送|寄出|寄|发送|发|打印|拟写|编写|写|准备|整理|核对|检查|签署|签|审核|修改|修复|更新|备份|上传|导出|发布|部署|迁移|验收|测试|续签|报名|完成|处理|见面|碰头|会合|集合|开会|赴约|参加|致电|打电话|联系|提醒|通知|陪|报销|复诊|换证|取药|体检|取件|挂号|退票|改签|退货|退款|开发票|开票|对账|跟进|清理|打扫|修理|更换|安装|升级|配置|拿快递'
const duties = verbs + '|复查|回电话|回电|接|打疫苗|补材料|面试'
const correction = /^(?:我们|我)?(?:(?:刚才|之前|上次|先前)?(?:说错了|记错了|弄错了)|(?:更正|纠正)(?:一下)?|不对)[,:\s]*/u
const denied = new RegExp('(?:根本没(?:有)?|压根没(?:有)?|其实还没(?:有)?|还没(?:有)?|并没(?:有)?|尚未|没有|未能|没|未)(?=(?:' + duties + '|办完|办妥|搞定|做完|结案|取消|撤销|作废))','u')
const actionFirst = new RegExp('^(' + duties + ')(.+)$','u')
const actionLast = new RegExp('^(.+?)(' + duties + ')$','u')
const result = new RegExp('(' + duties + ')(?:完毕|完|好|妥|成功|了)(?:了)?','u')
const doneComplement = /(寄)出去(?:了)?|(发)过去(?:了)?|(还)掉(?:了)?|(处理)掉(?:了)?|(退票|退货|退款)掉(?:了)?|(买|取|领|拿)到(?:了)?/u
const standalone = /^(?:面试|复查|复诊|体检|换证|打疫苗|补材料|缴费|续费|充值|挂号|退票|改签|退货|退款|开发票|开票|对账|拿快递)$/u
const generic = /^(?:这|那|它|此|这些|那些)?(?:一?[件个些项点])?(?:事|事儿|事情|任务|项目|工作|待办|问题|事宜|内容|一下|好了|东西|安排|约定|全部|所有|我们|你们|他们|你的|自己|以后|明天|今天|认真|尽力|看看|什么|情绪|心情|念头|脾气|心态|压力|烦恼|想法)?$/u
const appointment = /(?:见面|碰头|会合|集合|开会|[门站馆厅口桥店]见)$/u
const privateWindow = id => typeof id === 'string' && !!id && id === id.trim() && !groupSession(id)

function material(row, hydrate, now) {
  if (!row) return null
  const m = hydrate(row)
  if (m.layer !== 'contextual' || !privateWindow(m.session) || !m.content || m.archived ||
      m.verificationState === 'rejected' || !Number.isFinite(m.createdAt) || m.createdAt > now ||
      !['public','internal'].includes(m.sensitivity)) return null
  const tags = m.tags
  if (tags.some(tag => /^(?:source-id:|derived-from:|superseded$|bound-|corrects:|replaces:)/u.test(tag))
      || (tags.includes('retold') && !tags.includes('retell-checked:v4'))) return null
  const user = tags.includes('origin:user'), self = tags.includes('origin:self')
  if (user === self || tags.includes('origin:unknown')) return null
  const prefix = '[' + m.session + '] '
  const prefixed = m.content.startsWith(prefix)
  const text = (prefixed ? m.content.slice(prefix.length) : m.content).trim()
  const types = tags.filter(t => t.startsWith('record:'))
  if (!text || types.length > 1 || containsExpressionCue(text)) return null
  // 摘记中的 record:work 是适配器核实过的单项操作，不能用于结掉其它事项。
  if (self && tags.includes('jot') && types[0] === 'record:work') return { m, text, kind:'work' }
  if (types[0] !== 'record:speech' && !(user && !types.length && prefixed)) return null
  // 真人以消息原件为准，助手只接受引擎保留下来的独立摘记。
  if ((user && tags.includes('jot')) || (self && !tags.includes('jot'))) return null
  return { m, text, kind:user ? 'human' : 'promise' }
}

function clean(text) {
  return text.normalize('NFKC').trim().replace(/[。.!！~～]+$/u,'').trim()
}

// 只从整句抽取一个主题。保留地名和修饰词，例如“去杭州的车票”不能缩成“车票”。
function topic(text, allowLabel = false) {
  const body = text.replace(when,'').replace(/^(?:我们|我)?(?:帮你|帮我|把|将)/u,'')
    .replace(/^去(?=购?买|参加|接|面试|复查|复诊|体检|.{1,16}(?:复查|复诊|体检|面试|补材料)$)/u,'')
    .replace(/([门站馆厅口桥店])见$/u,'$1见面').trim()
  if (body.length > 80 || /[，,、：:；;。!?]|以及|或者|并且|同时|还有|还要|顺便|然后|和.{2}|与.{2}/u.test(body)) return null
  // 保留收件人、接人地点等限定，不能用一句“明信片寄了”关闭有具体收件人的事。
  const delivery = /^给(.{1,18}?)(寄出|寄|发送|送|购买|买)(.{1,40})$/u.exec(body)
  if (delivery && !generic.test(delivery[3])) {
    const verb = ({寄出:'寄',购买:'买'})[delivery[2]] || delivery[2]
    return {object:'给' + delivery[1] + '的' + delivery[3], verb}
  }
  if (/^去.{2,16}接.{2,16}$/u.test(body)) return { object:body, verb:'接' }
  if (standalone.test(body)) return {object:body === '开发票' ? '开票' : body,verb:''}
  const first = actionFirst.exec(body)
  const last = !first && actionLast.exec(body)
  const verb = first?.[1] || last?.[2] || ''
  const object = (first?.[2] || last?.[1] || body).replace(/^在(?=.{2,})/u,'').replace(/^(?:一下|一点)(?=.{1,})/u,'').trim()
  const concrete = /^(?:购?买[票药菜]|取[票药件]|还书|交[费税])$/u.test(verb + object)
  if ((!verb && !allowLabel) || (object.length < 2 && !concrete) || generic.test(object) || !/[\p{L}\p{N}]/u.test(object)) return null
  return { object, verb: ({购买:'买',递交:'提交',缴纳:'缴',预定:'预订',回电:'回电话',寄出:'寄',开发票:'开票'})[verb] || verb }
}

function withMeetingTime(key, text) {
  if (!key || !appointment.test(key.verb)) return key
  // 同一地点不同日期、时刻的约定不能互相关闭。未重述时间时仍需唯一完整主题。
  return { ...key,
    day: text.match(/大后天|后天|明天|今天|今晚|明早|明晚|(?:[本下这]?周|星期)[一二三四五六日天末]|(?:[零一二三四五六七八九十\d]+月)?[零一二三四五六七八九十\d]+[号日]/u)?.[0],
    clock: text.match(/(?:早上|上午|中午|下午|晚上)?(?:[一二两三四五六七八九十\d]+点半?|\d{1,2}:\d\d)/u)?.[0],
  }
}

function intent(item) {
  if (item.kind === 'work') return { work:true }
  const text = item.m.tags.includes('reminder-revision') ? revisedReminder(item.text) : clean(item.text)
  if (!text) return null
  const afterWhen = text.replace(when,'')
  const reminderLead = item.kind === 'human' ? /^(?:别忘了?|不要忘(?:记|了)?)(?:去)?/u.exec(afterWhen)?.[0] || '' : ''
  const negTarget = reminderLead ? afterWhen.slice(reminderLead.length) : text
  if (text.length > 160 || uncertain.test(text) || question.test(text) || habit.test(text)
      || negative.test(negTarget) || /已经|已办|已完成|取消|撤销|重开|重新打开|办好|办完|完成了|搞定|了$/u.test(negTarget)) return null
  let lead = text.replace(/^(?:好的?|说定了),\s*/u,'').replace(when,'')
    .replace(/^(我们|咱们|我)(.+)$/u, (_, who, rest) => who + rest.replace(when,''))
  if (item.kind === 'human') {
    if (reminderWithdrawal(text)) return null
    const request = lead.replace(/^(?:(?:请|拜托|麻烦)你?(?:帮我)?|帮我)/u,'').replace(when,'')
    if (/^(?:提醒我|通知我)/u.test(request)) {
      // 共用联系请求的句式判定，但只索引所托事项，不在这里登记或发送提醒。
      if (!contactPhrase(text)) return null
      lead = request
    }
  }
  if (result.test(lead)) return null
  const label = /^(?:我的)?(?:待办事项|待办|任务|约定)\s*:\s*/u
  if (item.kind === 'human' && label.test(lead)) return withMeetingTime(topic(lead.replace(label,''),true), text)
  const start = item.kind === 'human'
    ? /^(?:(?:我们|咱们|我)(?:必须|还?要|得|需要|计划|打算|约好|约定|说好|准备)|约好|约定|说好|请(?:帮我|你)?|帮我|麻烦(?:你|帮我)?|要记得|记得|别忘了?|不要忘(?:记|了)?|(?:提醒我|通知我)(?:一下)?)/u
    : /^(?:我(?:答应你?|承诺|保证|会|来|负责)|我们(?:约好|约定|说好))/u
  const match = start.exec(lead)
  if (!match && appointment.test(lead) && /(?:[一二两三四五六七八九十\d]+点|\d{1,2}:\d\d)/u.test(text)) {
    return withMeetingTime(topic(lead.replace(/^(?:我们|咱们)/u,'')),text)
  }
  if (!match && lead === text) return null
  if (!match && item.kind === 'promise') return null
  const rest = lead.slice(match?.[0].length || 0).trim().replace(/^[,，:]\s*/u,'').replace(when,'')
  const body = rest.replace(/^(?:要|得|需要|我会|帮你|帮我)/u,'').replace(/^一起/u,'')
  const agreed = /约好|约定|说好/u.test(match?.[0] || '')
  return withMeetingTime(topic(body, agreed && /^去.{2,}/u.test(body)), text)
}

function mention(text) {
  text = clean(text)
  if (!text || text.length > 160) return null
  const correcting = correction.test(text)
  text = text.replace(correction,'').replace(/(?:我们|我)?(?:其实|事实上|实际上)[, ]*/gu,'')
  if (uncertain.test(text)) return null
  const weak = question.test(text) || /计划|打算|准备要|将要|想要|请完成|要完成|希望|但|不过|可是|只是|还差|有望/u.test(text)
  let body = text.replace(/[?？]+$/u,'').replace(/(?:吗|呢|了没|了吗|吧)$/u,'')
    .replace(/^(?:我们|我|请|关于|至于|还记得|再说说|聊聊)/u,'').replace(when,'')
    .replace(/(?:我们|我)?(?:暂时|至今)?(?:根本没(?:有)?|压根没(?:有)?|还没有|还没|并没有|并没|尚未|没有|未能|没|未|已确认|已经|已|确认)/gu,'')
    .replace(/^(?:把|将)/u,'').trim()
  let state = 'mention'
  for (const [change,word] of [
    ['open',/^(?:重新打开|重开|重新启动|恢复为待办)[: ]*|(?:重新打开|重开|重新启动|恢复为待办)了?$/u],
    ['cancelled',/^(?:取消|撤销|作废)了?[: ]*|(?:取消|撤销|作废)了?$/u],
    ['done',/^(?:完成|办完|办妥|搞定|办好|处理完|处理好|做完|结案)了?[: ]*|(?:完成|办完|办妥|搞定|办好|处理完|处理好|做完|结案|结束)了?$/u],
  ]) {
    if (!word.test(body)) continue
    state = change
    body = body.replace(word,'')
    break
  }
  const completed = state === 'mention' && (result.exec(body) || doneComplement.exec(body))
  if (completed) {
    const verb = completed.slice(1).find(Boolean)
    const rest = body.slice(completed.index+completed[0].length)
    // “买好车票了”的末尾语气词属于结果句。保留对象末尾本来就有的字和所有限定词。
    body = body.slice(0,completed.index)+verb+(completed.index===0 ? rest.replace(/了$/u,'') : rest)
    state = 'done'
  }
  const key = withMeetingTime(topic(body.replace(/(?:这件事|这项任务|的进度|怎么样|进度如何)$/u,''),true),text)
  // 有完整主题的“其实还没办”可撤销旧结论，反问、猜测或无关否定只算提及。
  if (!weak && key && denied.test(text) && (state === 'done' || state === 'cancelled' || key.verb)) {
    return { ...key, state:'open', denies:state === 'cancelled' ? 'cancelled' : 'done' }
  }
  if (state === 'mention' && key?.verb && key.verb !== '准备' && text.includes('已')) state = 'done'
  // “买好车票”可能只是要求；明确说已办、办妥或有完成标记，才采信为结果。
  if (state === 'done' && !/已|了|完成$|办妥|搞定|完毕|成功|结案|完成:/u.test(text)) state = 'mention'
  return key && { ...key, state:weak || correcting || negative.test(text) ? 'mention' : state }
}

function matches(opening, update) {
  return !!opening && !opening.work && !!update && opening.object === update.object
    && (update.verb || !appointment.test(opening.verb))
    && (!update.day || !opening.day || opening.day === update.day)
    && (!update.clock || !opening.clock || opening.clock === update.clock)
    && (!update.verb || !opening.verb || opening.verb === update.verb)
}

export function createAffairs(db, { now = Date.now, config = {}, hydrate }) {
  ensureAffairsSchema(db)
  const scoped = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_settled'").get()
  const live = `n.layer='contextual' AND (n.silenced=0${scoped ? " OR EXISTS (SELECT 1 FROM memory_settled s WHERE s.id=n.id AND s.reason='consolidated')" : ''})`
  const source = db.prepare('SELECT n.*,n.rowid AS seq FROM nodes n WHERE n.id=? AND ' + live)
  const byId = db.prepare('SELECT * FROM memory_affairs WHERE evidence_id=?')
  const save = db.prepare('INSERT OR IGNORE INTO memory_affairs(evidence_id,item_id,state,at) VALUES (?,?,?,?)')
  const roots = `SELECT n.*,n.rowid AS seq FROM memory_affairs a JOIN nodes n ON n.id=a.item_id
    WHERE a.evidence_id=a.item_id AND a.at=n.created_at AND ${live}`
  const inWindow = db.prepare(roots + ' AND n.session=? ORDER BY n.created_at DESC,n.rowid DESC')
  const all = db.prepare(roots)
  // 只看证据链的顺序，旧凭据即便已进冷档也不用读取原文。新结论撤回时宁可未办，
  // 不再用较早的结论代替。普通提及、疑问和任务原件均不构成替代。
  const replaced = db.prepare(`SELECT 1 FROM memory_affairs old JOIN memory_affairs newer
      ON newer.item_id=old.item_id AND newer.evidence_id!=newer.item_id AND newer.state!='mention'
    WHERE old.evidence_id=? AND old.item_id!=old.evidence_id AND old.state!='mention'
      AND (newer.at>old.at OR (newer.at=old.at AND newer.rowid>old.rowid)) LIMIT 1`)
  const obsoleteEvidence = id => typeof id === 'string' && !!replaced.get(id)
  const history = db.prepare(`SELECT a.evidence_id,a.state,a.at,n.* FROM memory_affairs a
    LEFT JOIN nodes n ON n.id=a.evidence_id AND n.session=? AND n.created_at=a.at AND ${live}
    WHERE a.item_id=? AND a.evidence_id!=a.item_id ORDER BY a.at DESC,a.rowid DESC`)
  const read = row => material(row, hydrate, now())

  function insert(item) {
    if (!item) return false
    const opening = intent(item)
    return !!opening && save.run(item.m.id,item.m.id,opening.work ? 'done' : 'open',item.m.createdAt).changes === 1
  }
  function track(m) {
    return !!m?.id && insert(read(source.get(m.id)))
  }
  // 回填只识别仍可核对的原件，不拿历史对话重放确认，更不会产生通知。
  if (!db.prepare('SELECT 1 FROM meta WHERE key=?').get(BACKFILL)) {
    db.exec('SAVEPOINT affairs_backfill')
    try {
      for (const row of iterateRows(db.prepare('SELECT n.* FROM nodes n WHERE ' + live))) insert(read(row))
      db.prepare("INSERT INTO meta(key,value) VALUES (?, '1')").run(BACKFILL)
      db.exec('RELEASE affairs_backfill')
    } catch (err) {
      db.exec('ROLLBACK TO affairs_backfill; RELEASE affairs_backfill')
      throw err
    }
  }

  function observe(m) {
    if (!m?.id || byId.get(m.id)) return false
    const row = source.get(m.id), item = read(row)
    if (item?.kind !== 'human' || reminderWithdrawal(item.text)) return false
    const update = mention(item.text)
    if (!update) return false
    let found
    for (const candidate of inWindow.iterate(item.m.session)) {
      if (candidate.seq >= row.seq || candidate.created_at > item.m.createdAt) continue
      const prior = read(candidate)
      if (!prior || !matches(intent(prior),update)) continue
      if (found) return false
      found = prior.m.id
    }
    if (!found) return false
    if (update.denies) {
      const previous = status(found)?.state
      // “没取消”不推翻办妥，“还没办”也不代表主动恢复已取消的任务。
      if ((previous === 'cancelled' || previous === 'done') && previous !== update.denies) return false
    }
    return save.run(item.m.id,found,update.state,item.m.createdAt).changes === 1
  }

  function resolve(item) {
    const key = item && intent(item)
    if (!key) return null
    const { id, createdAt, session } = item.m
    const entry = { id, state:'open', createdAt, lastMentionAt:createdAt, lastMentionId:id, closedAt:null, closedBy:null }
    if (key.work) return { ...entry, state:'done', closedBy:id, closedAt:createdAt }
    let decided = false
    for (const row of history.iterate(session,id)) {
      const isOwner = typeof row.evidence_id === 'string' && row.evidence_id.startsWith('owner:')
      const witness = !isOwner && row.id ? read(row) : null
      const update = witness?.kind === 'human' && mention(witness.text)
      const valid = isOwner
        ? (row.state === 'open' || row.state === 'done' || row.state === 'cancelled')
        : (matches(key,update) && update.state === row.state)
      if (valid && entry.lastMentionId === id) {
        entry.lastMentionAt = row.at
        entry.lastMentionId = row.evidence_id
      }
      // 新的结论一旦失效，不复活更早的结案结论。仍可参考上次有效提及时间。
      if (!decided && row.state !== 'mention') {
        decided = true
        if (valid && row.state !== 'open') {
          entry.state = row.state
          entry.closedAt = row.at
          entry.closedBy = row.evidence_id
        }
      }
      if (decided && entry.lastMentionId !== id) break
    }
    if (entry.state === 'open' && now() - entry.lastMentionAt >= archiveDays(config.archiveAfterDays) * DAY) entry.state = 'stale'
    return entry
  }

  function status(id) {
    const ref = typeof id === 'string' && byId.get(id)
    if (!ref || ref.item_id !== id) return null
    const item = read(source.get(id))
    return item?.m.createdAt === ref.at ? resolve(item) : null
  }
  function holds(id) {
    const ref = typeof id === 'string' && byId.get(id)
    if (!ref) return false
    const entry = status(ref.item_id)
    if (!entry) return false
    if (ref.item_id !== id) return entry.lastMentionId === id || entry.closedBy === id
    return entry.state === 'open' || entry.state === 'stale'
  }
  function counts() {
    const total = { open:0, stale:0, done:0, cancelled:0 }
    for (const row of all.iterate()) {
      const entry = resolve(read(row))
      if (entry) total[entry.state]++
    }
    return total
  }
  function list(windowId,{limit=10, states, matches}={}) {
    if (!privateWindow(windowId) || !Number.isSafeInteger(limit) || limit < 1) return []
    if (states !== undefined && (!Array.isArray(states) || !states.length ||
        states.some(state => typeof state !== 'string' || !Object.hasOwn(AFFAIR_LABELS,state)))) return []
    const out = []
    for (const row of inWindow.iterate(windowId)) {
      const item = read(row)
      if (!item || (matches && !matches(item.text,item.m.createdAt))) continue
      const entry = resolve(item)
      if (entry && (!states || states.includes(entry.state))) out.push({ ...entry, content:item.text })
    }
    return out.sort((a,b)=>b.lastMentionAt-a.lastMentionAt).slice(0,limit)
  }
  function listAll({ limit = 50, offset = 0, states, q = '' } = {}) {
    const skip = Number.isSafeInteger(offset) ? Math.max(0, Math.min(10000, offset)) : 0
    const cap = Number.isSafeInteger(limit) ? Math.max(1, Math.min(100, limit)) : 50
    if (states !== undefined && (!Array.isArray(states) || !states.length ||
        states.some(state => typeof state !== 'string' || !Object.hasOwn(AFFAIR_LABELS, state)))) {
      return { total: 0, items: [] }
    }
    const needle = String(q ?? '').trim().toLowerCase()
    const matched = []
    for (const row of all.iterate()) {
      const item = read(row)
      const entry = resolve(item)
      if (!entry) continue
      if (states && !states.includes(entry.state)) continue
      if (needle && !item.text.toLowerCase().includes(needle)) continue
      matched.push({
        id: entry.id,
        state: entry.state,
        content: item.text,
        kind: item.kind,
        mutable: !intent(item)?.work,
        createdAt: entry.createdAt,
        lastMentionAt: entry.lastMentionAt,
        closedAt: entry.closedAt,
      })
    }
    matched.sort((a, b) => b.lastMentionAt - a.lastMentionAt)
    return { total: matched.length, items: matched.slice(skip, skip + cap) }
  }
  function setState(id, nextState, { audit } = {}) {
    if (!['open', 'done', 'cancelled'].includes(nextState)) return { ok: false, reason: 'invalid-state' }
    const ref = typeof id === 'string' && byId.get(id)
    if (!ref || ref.item_id !== id) return { ok: false, reason: 'not-found' }
    const item = read(source.get(id))
    if (!item || item.m.createdAt !== ref.at) return { ok: false, reason: 'not-found' }
    if (intent(item)?.work) return { ok: false, reason: 'immutable' }
    const cur = resolve(item)
    if (cur.state === nextState) return { ok: true, changed: false, entry: cur }
    save.run('owner:' + randomUUID(), id, nextState, Math.max(now(), cur.lastMentionAt + 1))
    audit?.record('affair_set_state', { nodeId: id, payload: { state: nextState, actor: 'owner' } })
    return { ok: true, changed: true, entry: status(id) }
  }
  return { track, observe, status, holds, counts, list, listAll, setState, obsoleteEvidence }
}
