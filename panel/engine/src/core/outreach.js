// 主动联系只保留可核对的原始记忆引用。普通的「记得」「下周」仍可被学习，不能替用户约定联系。
import { getMeta, setMeta } from './store.js'
import { visibleSessions } from './experience.js'
import { hourIn, ymdIn } from './tz.js'

const ACTION = /(?:提醒我|通知我|联系我|来找我)(?!吗)/u
const WHEN = /^(今天|明天|后天|下周[一二三四五六日天]?)?(早上|上午|中午|下午|傍晚|晚上)?(?:([零一二两三四五六七八九十\d]{1,3})(?:[:：](\d\d)|点(?:(半|[零一二三四五六七八九十\d]{1,3})分?)?))?/u
const ATTEMPT = 'outreach:attempt'
const SENT = 'outreach:sent'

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

function contactTime(text) {
  const s = String(text).trim()
  if (s.length > 240 || /[？?]|(?:不用|不要|取消|不必|别再|不需要)/u.test(s)) return null
  const action = ACTION.exec(s)
  if (!action) return null
  const after = s.slice(action.index + action[0].length).replace(/^(?:一下)?[，,：:\s]*/u, '')
  if (/^(?:的|了|过|吗|么|嘛|这句话|这几个字)/u.test(after)) return null
  // “明天提醒我取书”和“提醒我明天取书”都尊重时间。动作前后各有时间时，取明确修饰动作的前者。
  const before = s.slice(0, action.index).replace(/请|帮我|你|记得|答应我|说好了?|别忘了?|[，,\s]/gu, '')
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
  return elapsed > days || (elapsed === days && Math.round(hourIn(at, tz) * 60) >= rule.hour * 60 + rule.minute)
}

export function createOutreach({ store, config, experience, loop, now }) {
  store.exec('CREATE TABLE IF NOT EXISTS contact_requests(memory_id TEXT PRIMARY KEY)')
  const read = store.prepare(`SELECT n.id, n.session AS windowId, n.content, n.created_at AS created
    FROM contact_requests r JOIN nodes n ON n.id = r.memory_id
    WHERE n.silenced = 0 AND n.session IS NOT NULL ORDER BY n.created_at, r.rowid`)
  const pending = store.prepare('SELECT 1 FROM contact_requests WHERE memory_id = ?')
  const remove = store.prepare('DELETE FROM contact_requests WHERE memory_id = ?')
  const cancel = store.prepare('DELETE FROM contact_requests WHERE memory_id IN (SELECT id FROM nodes WHERE session = ?)')
  const insert = store.prepare('INSERT OR IGNORE INTO contact_requests(memory_id) VALUES (?)')

  function next(id = null, includeFuture = false) {
    for (const row of read.all()) {
      if (id && id !== row.id) continue
      const prefix = '[' + row.windowId + '] '
      if (!row.content.startsWith(prefix) || !row.windowId || /^onebot-group-/i.test(row.windowId)) continue
      const text = row.content.slice(prefix.length)
      if (experience.quiet(row.windowId)) continue
      if (includeFuture ? !isContactRequest(text) : !contactDue(text, row.created, now(), config.timezone)) continue
      return { id: row.id, windowId: row.windowId, text }
    }
    return null
  }

  function reconcile() { loop.setPromised(!!next(null, true)) }

  // 在接收事务内运行。拒绝后即使重新允许联系，过去排好的提醒也不补发。
  function observe(windowId, memoryId, text, declined) {
    if (declined) {
      for (const session of visibleSessions(config, windowId)) cancel.run(session)
    } else if (memoryId && windowId && !/^onebot-group-/i.test(windowId)
        && config.speakEnabled !== false && isContactRequest(text) && !experience.quiet(windowId)) {
      insert.run(memoryId)
    } else return
    reconcile()
  }

  // 宿主接收成功才完成这件事。失败、窗口离线、生成被取消均不能冒充已送达。
  function accepted(intent) {
    if (intent.kind !== 'spontaneous') return
    store.exec('SAVEPOINT accept_outreach')
    try {
      setMeta(store, SENT, now())
      if (intent.requestId) remove.run(intent.requestId)
      store.exec('RELEASE accept_outreach')
    } catch (error) {
      store.exec('ROLLBACK TO accept_outreach; RELEASE accept_outreach')
      throw error
    }
    reconcile()
  }

  function cooling() {
    const at = now()
    const sent = getMeta(store, SENT)
    const tried = getMeta(store, ATTEMPT)
    return (sent !== null && at - Number(sent) < 4 * 3600e3)
        || (tried !== null && at - Number(tried) < 30 * 60e3)
  }

  return { observe, next, reconcile, accepted, cooling, attempted: () => setMeta(store, ATTEMPT, now()),
    holds: (id) => !!pending.get(id) }
}
