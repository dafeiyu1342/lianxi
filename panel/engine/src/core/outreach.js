// 主动联系只保留可核对的原始记忆引用。普通的「记得」「下周」仍可被学习，不能替用户约定联系。
import { getMeta, setMeta } from './store.js'
import { visibleSessions, groupSession } from './experience.js'
import { hourIn, ymdIn } from './tz.js'
import { createDelivery, SPEAK_TTL } from './contact-delivery.js'

const ACTION = /(?:提醒我|通知我|联系我|来找我)(?!吗)/u
const WHEN = /^(今天|明天|后天|下周[一二三四五六日天]?)?(早上|上午|中午|下午|傍晚|晚上)?(?:([零一二两三四五六七八九十\d]{1,3})(?:[:：](\d\d)|点(?:(半|[零一二三四五六七八九十\d]{1,3})分?)?))?/u
const ATTEMPT = 'outreach:attempt'
const SENT = 'outreach:sent'
const HANDOFF = 'outreach:handoff'
const COOLDOWN = 4 * 3600e3

export function contactWindow(id) {
  return typeof id === 'string' && id.trim() !== '' && id === id.trim() && !groupSession(id)
}

// hourIn 只含整分；四舍五入消除浮点误差。起止相等为空集，跨午夜也使用左闭右开。
const minuteIn = (at, zone) => Math.round(hourIn(at, zone || undefined) * 60)
function minutes(value) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(value).trim())
  return match ? Number(match[1]) * 60 + Number(match[2]) : NaN
}
export function inSpeakWindow(config, at) {
  const m = minuteIn(at, config.timezone)
  const within = (start, end) => start <= end ? m >= start && m < end : m >= start || m < end
  const a = minutes(config.speakStart ?? '12:00'), b = minutes(config.speakEnd ?? '19:00')
  const c = minutes(config.quietStart ?? '22:00'), d = minutes(config.quietEnd ?? '07:00')
  return [a, b, c, d].every(Number.isFinite) && within(a, b) && !within(c, d)
}

// 只为明确的联系请求设最早时间，避免把“明天提醒我”当成现在就要做的事。
// 这仍受说话窗口、休息与预算约束，不承担精确定时任务。
function numberOf(s) {
  if (!s) return 0
  if (s === '半') return 30
  if (/^\d+$/.test(s)) return Number(s)
  const digit = (c) => '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c)
  const parts = s.split('十')
  if (parts.length === 1) return digit(s)
  if (parts.length !== 2) return -1
  const a = parts[0] ? digit(parts[0]) : 1
  const b = parts[1] ? digit(parts[1]) : 0
  return a < 0 || b < 0 ? -1 : a * 10 + b
}

// 先辨认说话对象和句式。能登记具体事项，不表示能算出主动联系的时间。
export function contactPhrase(text) {
  const s = String(text).trim()
  if (s.length > 240 || /[？?]|[吗么嘛呢][。！!…]*$|不用|不要|取消|不必|别再|不需要/u.test(s)) return null
  if (/这句话|这几个字|什么意思|怎么(?:说|理解|翻译)|是(?:一?个)?例子/u.test(s)) return null
  const action = ACTION.exec(s)
  if (!action) return null
  const tail = s.slice(action.index + action[0].length)
  // “提醒我妈”中的“我”是所属关系；“提醒我给妈妈买药”才是请求提醒本人。
  if (/^\s*(?:们|妈|爸|父亲|母亲|家人|家里人|爱人|丈夫|妻子|老婆|老公|对象|孩子|儿子|女儿|爷爷|奶奶|哥哥?|姐姐?|弟弟?|妹妹?|朋友|同事|同学|老师|老板|领导)/u.test(tail)) return null
  const after = tail.replace(/^(?:一下)?[，,：:\s]*/u, '')
  if (/^(?:的|了|过|吗|么|嘛|是不是|是否|有没有|能不能|可不可以)/u.test(after)) return null
  const before = s.slice(0, action.index).replace(/请|帮我|你|记得|答应我|说好了?|别忘了?|[，,\s]/gu, '')
  return { before, after }
}

function contactTime(text) {
  const phrase = contactPhrase(text)
  if (!phrase) return null
  // “明天提醒我取书”和“提醒我明天取书”都尊重时间。动作前后各有时间时，取明确修饰动作的前者。
  const { before, after } = phrase
  const timing = (before || after).replace(/^([今明后])晚/u, '$1天晚上').replace(/^([今明后])早/u, '$1天早上')
  const later = timing.match(/^(?:稍后|待会儿?)/u)
  if (later && (!before || timing === later[0])) return { delay: 30 * 60e3 }
  const m = WHEN.exec(timing)
  if (!m || (before && m[0] !== timing)) return null
  // 不支持的时间或残缺的时分宁可不登记，也不当成可以立即联系。
  const rest = timing.slice(m[0].length)
  if (/^(?:[零一二两三四五六七八九十\d]+(?:年|月|日|号|天|个?小?时|分钟|周|点|[:：])|下个?月|周[一二三四五六日天]|星期|每(?:天|周|月)|月底|过几天|[:：])/u.test(rest)) return null
  const [, day, period, hh, mm, cn] = m
  let hour = hh ? numberOf(hh) : ({ 早上: 6, 上午: 8, 中午: 12, 下午: 13, 傍晚: 17, 晚上: 18 })[period] ?? 0
  const minute = numberOf(mm || cn)
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  if (hh && hour < 12 && /下午|傍晚|晚上|中午/u.test(period)) hour += 12
  return { day, hour, minute }
}

export function isContactRequest(text) { return !!contactTime(text) }

function calendarDay(at, zone) {
  const { year, month, day } = ymdIn(at, zone)
  return Date.UTC(+year, month - 1, +day) / 86400e3
}

export function contactDue(text, created, at, zone = null) {
  const rule = contactTime(text)
  if (!rule || at < created) return false
  if (rule.delay) return at - created >= rule.delay
  const tz = zone || undefined
  const start = calendarDay(created, tz)
  let days = rule.day === '明天' ? 1 : rule.day === '后天' ? 2 : 0
  if (rule.day?.startsWith('下周')) {
    const weekday = (new Date(start * 86400e3).getUTCDay() + 6) % 7
    days = 7 - weekday + '一二三四五六日'.indexOf((rule.day[2] || '一').replace('天', '日'))
  }
  const elapsed = calendarDay(at, tz) - start
  return elapsed > days || (elapsed === days && minuteIn(at, tz) >= rule.hour * 60 + rule.minute)
}

export function createOutreach({ store, config, experience, loop, now, affairStatus }) {
  const delivery = createDelivery({ store, now })
  store.exec('CREATE TABLE IF NOT EXISTS contact_requests(memory_id TEXT PRIMARY KEY)')
  const read = store.prepare(`SELECT n.id, n.session AS windowId, n.content, n.created_at AS created
    FROM contact_requests r JOIN nodes n ON n.id = r.memory_id
    WHERE n.silenced = 0 AND n.session IS NOT NULL ORDER BY n.created_at, r.rowid`)
  const pending = store.prepare('SELECT 1 FROM contact_requests WHERE memory_id = ?')
  const remove = store.prepare('DELETE FROM contact_requests WHERE memory_id = ?')
  const cancel = store.prepare('DELETE FROM contact_requests WHERE memory_id IN (SELECT id FROM nodes WHERE session = ?)')
  const insert = store.prepare('INSERT OR IGNORE INTO contact_requests(memory_id) VALUES (?)')
  const requests = store.prepare(`SELECT r.memory_id AS id FROM contact_requests r JOIN nodes n ON n.id=r.memory_id
    WHERE ? IS NULL OR n.session=?`)

  // 事项索引已核对原件与同窗结案依据。只按同一原件撤销，绝不按关键词匹配其他承诺。
  function closedBy(id) {
    const item = affairStatus(id)
    if (item?.state === 'done' || item?.state === 'cancelled') return item.closedBy
  }
  function retireClosed(windowId = null, evidenceId = null) {
    let changed = false
    for (const {id} of requests.all(windowId, windowId)) {
      const proof = closedBy(id)
      if (!proof || proof === id || (evidenceId && proof !== evidenceId)) continue
      if (remove.run(id).changes !== 1) throw new Error('无法撤销已结事项的提醒')
      changed = true
    }
    return changed
  }

  function next(id = null, includeFuture = false) {
    for (const row of read.all()) {
      if (id && id !== row.id) continue
      const prefix = '[' + row.windowId + '] '
      if (!row.content.startsWith(prefix) || !contactWindow(row.windowId)) continue
      const text = row.content.slice(prefix.length)
      if (experience.quiet(row.windowId) || closedBy(row.id)) continue
      if (includeFuture ? !isContactRequest(text) : !contactDue(text, row.created, now(), config.timezone)) continue
      return { id: row.id, windowId: row.windowId, text }
    }
    return null
  }

  function reconcile() {
    retireClosed()
    loop.setPromised(!!next(null, true))
  }

  // 在接收事务内运行。拒绝后即使重新允许联系，过去排好的提醒也不补发。
  function observe(windowId, memoryId, text, declined) {
    // 同一私聊已有新输入，撤回尚未进入宿主回合的旧话。不撤销无关会话的约定。
    const sessions = visibleSessions(config, windowId)
    for (const session of sessions) delivery.cancel(session)
    if (declined) {
      for (const session of sessions) cancel.run(session)
    } else if (memoryId && contactWindow(windowId)
        && config.speakEnabled !== false && isContactRequest(text) && !experience.quiet(windowId)) {
      insert.run(memoryId)
    } else return
    reconcile()
  }

  // 先原子地消耗唯一的移交权，再调宿主。两步间断电可能漏发，不能因此向对方重复发。
  function begin(intent) {
    if (!contactWindow(intent.windowId) || cooling(false)) return false
    if (intent.requestId && next(intent.requestId)?.windowId !== intent.windowId) return false
    store.exec('SAVEPOINT handoff_outreach')
    try {
      const started = delivery.move(intent.id, intent.windowId, 'submitting', intent.requestId)
      if (started) {
        const at = now()
        setMeta(store, HANDOFF, at)
        if (getMeta(store, HANDOFF) !== String(at)) throw new Error('无法记录移交时间')
        if (intent.requestId && remove.run(intent.requestId).changes !== 1) throw new Error('无法完成约定移交')
      }
      store.exec('RELEASE handoff_outreach')
      if (!started) return false
    } catch (error) {
      store.exec('ROLLBACK TO handoff_outreach; RELEASE handoff_outreach')
      throw error
    }
    reconcile()
    return true
  }

  function cooling(includeAttempt = true) {
    const at = now()
    const handoff = getMeta(store, HANDOFF)
    const sent = getMeta(store, SENT)
    const tried = getMeta(store, ATTEMPT)
    return (handoff !== null && at - Number(handoff) < COOLDOWN)
        || (sent !== null && at - Number(sent) < COOLDOWN)
        || (includeAttempt && tried !== null && at - Number(tried) < SPEAK_TTL)
  }

  // 已发送回执与冷却一并提交。重复或乱序的回执不能重置冷却时间。
  function report(id, windowId, state) {
    const previous = delivery.status(id, windowId)
    if (!previous || previous.submittedAt == null) return null
    const firstSend = (state === 'sent' || state === 'delivered') && previous.sentAt == null
    if (!firstSend) return delivery.move(id, windowId, state) ? { firstSend } : null
    store.exec('SAVEPOINT outreach_receipt')
    try {
      const moved = delivery.move(id, windowId, state)
      if (moved) {
        const at = now()
        setMeta(store, SENT, at)
        if (getMeta(store, SENT) !== String(at)) throw new Error('无法记录发送时间')
      }
      store.exec('RELEASE outreach_receipt')
      return moved ? { firstSend } : null
    } catch (error) {
      store.exec('ROLLBACK TO outreach_receipt; RELEASE outreach_receipt')
      throw error
    }
  }

  return { observe, next, reconcile, retireClosed, delivery, begin, cooling, report,
    attempted: () => setMeta(store, ATTEMPT, now()),
    holds: (id) => !!pending.get(id) }
}
