// 主动联系只保留可核对的原始记忆引用。普通的「记得」「下周」仍可被学习，不能替用户约定联系。
import { getMeta, setMeta } from './store.js'
import { visibleSessions, groupSession, sessionKey } from './experience.js'
import { hourIn, ymdIn } from './tz.js'
import { createDelivery, SPEAK_TTL } from './contact-delivery.js'

const ACTION = /提醒我|通知我|联系我|来找我/u
const POLITE = /^(?:(?:请|麻烦|拜托|帮我|你|答应我|记得|说好了?|别忘了?)[,\s]*)+/u
const INDIRECT = /[?？]|[吗么嘛呢]$|是不是|是否|算不算|好不好|行不行|能不能|可不可以|有没有|如果|假如|假设|比如|比方|(?:是|打|作)(?:一?个)?(?:比喻|类比|示例|玩笑)|只是说说|开玩笑|别当真|譬如|例如|例子|举(?:一?个)?例|引用|转述|这句话|这几个字|什么意思|怎么(?:说|理解|翻译)|(?:是|听|据).{1,12}(?:说|写|提议)的/u
const WHEN = /^(今天|明天|大后天|后天|下周[一二三四五六日天]?)?(早上|上午|中午|下午|傍晚|晚上)?(?:([零一二两三四五六七八九十]{1,3}|\d{1,2})(?::(\d\d)|点(?:(半)|([零一二三四五六七八九十]{1,3}|\d{1,2})分?)?))?/u
const PERIOD_HOURS = { 早上: 6, 上午: 8, 中午: 12, 下午: 13, 傍晚: 17, 晚上: 18 }
const LATER = /^(?:稍后|待会儿?|半个?小时后)/u
// “我”后直接接人名或身份称呼时，不能推断对方要提醒本人。只认明确的动作或时间。
const SELF_ACTION = /^(?:给|替|为|帮|把|向|跟|去|带|记得|要|需要|该|别忘|喝|倒|浇|吃|用|取|领(?:取|回|快递|包裹|资料|证|药|票|卡|书|钱|工资|奖金|补贴|礼物|东西)|拿|购?买|续|付|交|缴|还|寄|发(?:送|给|出|布|货|起(?!人)|(?:一?[封条份个张])?(?:邮件|消息|短信|通知|文件|资料|照片|报告|快递|红包))|看|读|写|回|开|打|收|出|关|查|借|做|跑|睡|起床|准备|整理|检查|提交|处理|参加|预约|复查|复诊|体检|挂号|散步|休息|运动|洗|遛|喂|换|修|预订|订|叫|接|送|报名|打印|签|完成|打扫|清理|备份|更新|充电|充值)/u
const expandTime = s => s.replace(/^([今明后])晚/u, '$1天晚上').replace(/^([今明后])早/u, '$1天早上')
const normalize = s => s.normalize('NFKC').trim().replace(/[。.!…~]+$/u,'').trim()
const ATTEMPT = 'outreach:attempt'
const SENT = 'outreach:sent'
const HANDOFF = 'outreach:handoff'
const ATTRIBUTION = 'outreach:attribution'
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
function numberOf(s, minute = false) {
  if (!s) return 0
  if (s === '半') return 30
  if (/^\d+$/.test(s)) return Number(s)
  const digit = c => c.length === 1 ? '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c) : -1
  if (minute && s.length === 2 && s[0] === '零') return digit(s[1])
  const parts = s.split('十')
  if (parts.length === 1) return digit(s)
  if (parts.length !== 2) return -1
  const a = parts[0] ? digit(parts[0]) : 1
  const b = parts[1] ? digit(parts[1]) : 0
  return a < 1 || b < 0 || (parts[1] && b === 0) ? -1 : a * 10 + b
}

// 先辨认说话对象和句式。能登记具体事项，不表示能算出主动联系的时间。
export function contactPhrase(text) {
  if (typeof text !== 'string' || text.length > 240) return null
  const s = normalize(text)
  if (INDIRECT.test(s) || /不用|不要|取消|撤销|不必|别再|不需要/u.test(s)) return null
  const action = ACTION.exec(s)
  if (!action) return null
  const before = s.slice(0,action.index).replace(POLITE,'').replace(/(?:[,\s]|请|你|帮我|记得|别忘了?)+$/u,'')
  const after = s.slice(action.index+action[0].length).replace(/^(?:一下)?[,:\s]*/u,'')
  if (after && !SELF_ACTION.test(after) && !LATER.test(after) &&
      !/^(?:[今明后][天早晚]|大后天|下个?月|[本下这]?周|星期|早上|上午|中午|下午|晚上|傍晚|[零一二两三四五六七八九十\d])/u.test(after)) return null
  if (!before && after) {
    // 时间跟在“提醒我”之后时，也要检查实际动作，不能将“明天发小…”当作本人待办。
    const timed = expandTime(after)
    const [stamp] = LATER.exec(timed) ?? WHEN.exec(timed)
    const task = timed.slice(stamp.length).replace(/^[,\s]+/u,'')
    if (stamp && task && !SELF_ACTION.test(task)) return null
  }
  return { before, after, action:action[0] }
}

function contactTime(text) {
  const phrase = contactPhrase(text)
  if (!phrase) return null
  // “明天提醒我取书”和“提醒我明天取书”都尊重时间。动作前后各有时间时，取明确修饰动作的前者。
  const { before, after, action } = phrase
  const timing = expandTime(before || after)
  const later = LATER.exec(timing)
  const m = WHEN.exec(timing)
  const stamp = later ? later[0] : m[0]
  if (before && stamp !== timing) return null
  // 必须完整消费时间字段。残留数字、冒号和未支持的时间表达都不能降为立即提醒。
  const topic = before ? after : timing.slice(stamp.length).replace(/^[,\s]+/u,'')
  if (topic && !SELF_ACTION.test(topic)) {
    // 动作前已有确定时点时，动作后的“下周的安排”等仅表示话题。
    const qualifier = WHEN.exec(topic)[0]
    if (!before || !qualifier || !/^的.+/u.test(topic.slice(qualifier.length))) return null
  }
  if (later) return { action, topic, delay: 30 * 60e3 }
  const [, day, period, hh, mm, half, cn] = m
  let hour = hh ? numberOf(hh) : PERIOD_HOURS[period] ?? 0
  const minute = numberOf(mm || half || cn, true)
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  const midnight = period === '晚上' && hour === 12
  if (midnight) hour = 0
  else if (period==='中午' && hh) {
    if (hour===1) hour=13
    if (hour<11 || hour>13) return null
  } else if (hh && /下午|傍晚|晚上/u.test(period)) {
    if (hour === 0 || (period === '傍晚' && hour === 12)) return null
    if (hour < 12) hour += 12
  }
  return { action, topic, day, period, hour, minute, midnight, timed: !!hh }
}

export function isContactRequest(text) { return !!contactTime(text) }

// 更正只解释完整的新指令。单独解析不授予联系权，必须再匹配同一原窗的旧约定。
export function revisedReminder(text) {
  if (typeof text!=='string' || text.length>160) return null
  const s=normalize(text)
  const lead=/^(?:我)?(?:刚才说错了|更正(?:一下)?|纠正(?:一下)?|刚才记错了)[,:\s]*/u.exec(s)
  if (!lead || INDIRECT.test(s) || /["“”‘’「」『』;。\r\n]|也许|可能|好像|或者|顺便|然后|同时/u.test(s)) return null
  const body=s.slice(lead[0].length)
  const change=/^(?:把)?(.+?)改到(.+?)再(提醒|通知)我?$/u.exec(body)
  const next=change ? change[2]+change[3]+'我'+change[1] : body.replace(/^改(?:为|成)/u,'')
  if (/[,;]|(?:提醒|通知).*(?:提醒|通知)/u.test(next)) return null
  const rule=contactTime(next)
  if (!rule?.topic || !['提醒我','通知我'].includes(rule.action) ||
      !(rule.day || rule.timed || rule.delay || rule.period)) return null
  return next
}

function requestText(content,prefix) {
  const text=content.slice(prefix.length)
  return revisedReminder(text) || text
}

// 提醒草稿没有设置闹钟或代办的执行回执。只拦明确的完成宣称，不推断引用、询问或否认。
export function claimsCompletion(text) {
  const own=text.normalize('NFKC').replace(/“[^”]*”|「[^」]*」|『[^』]*』|‘[^’]*’|"[^"]*"/gu,' ')
  return own.split(/[,。!;\n]|(?<=\?)/u).some(part=>{
    // “你的车票我买好了”里的“你”是领属语，动作仍由说话者宣称完成。
    const line=part.trim().replace(/^(?:但是?|不过|可是)/u,'')
      .replace(/^你的(?=.{0,20}(?:票|提醒|闹钟|日程|定时任务|座位|位子|餐位)我)/u,'')
    if (INDIRECT.test(line) || /没有|还没|并没|尚未|不会|并未|不能|没法|无法|不是|还要|打算|记得|别忘|等到|了没|^(?:请|等|你|他|她)/u.test(line)) return false
    if (!/已|刚|了|啦[~.]*$/u.test(line)) return false
    const action=line.replace(/^.{1,16}(?:那边|这边)(?=我)/u,'')
      .replace(/^(?:我|刚刚?|这边|已经?|成功|帮你|替你|为你|给你|都|把){1,6}/u,'')
      .replace(/[一二两三四五六七八九十\d]{1,6}张(?=(?:.{1,18}的)?(?:车|高铁|火车|动车|机|船|门)?票)/u,'')
    if (/^(?:购?买|抢|预?[订定])(?:好|到|妥|完|成功)?了?(?:.{1,18}的)?(?:车票|高铁票|火车票|动车票|机票|船票|门票|票)了?[啦哦啊~.]*$/u.test(action) ||
        /^(?:.{1,18}的)?(?:车票|高铁票|火车票|机票|船票|门票|票)(?:我|已经?|都|帮你|替你|给你){0,4}(?:购?买|抢|预?[订定])(?:好|到|妥|完|成功)?了?[啦哦啊~.]*$/u.test(action)) return true
    if (/^(?:预?[订定]|预约|预留)(?:好|妥)?了?(?:.{1,12}的)?(?:座位|位子|餐位)了?[啦哦啊~.]*$/u.test(action) ||
        /^(?:座位|位子|餐位)(?:我|已经?|都|帮你|替你|给你){0,4}(?:预?[订定]|预约|预留)(?:好|妥)?了?[啦哦啊~.]*$/u.test(action)) return true
    return /^(?:设(?:置)?好|设置|定好|订好|安排好|加上)了?(?:.{1,12}的)?(?:定时任务|定时提醒|提醒|闹钟|日程|票)了?[啦哦啊~.]*$/u.test(action) ||
      /^(?:定时任务|定时提醒|提醒|闹钟|日程|票)(?:我|已经?|都|帮你|替你|给你){0,4}(?:定好|订好|设(?:置)?好|设置|安排好|加上)了?[啦哦啊~.]*$/u.test(action) ||
      /^(?:我)?(?:已经?|帮你|替你|为你)(?:帮你|替你)?(?:办妥|完成)了[啦哦啊~.]*$/u.test(line)
  })
}

// 只处理独立的撤回指令。未给主题时撤回本窗同类请求，提醒和通知互不代替。
export function reminderWithdrawal(text) {
  if (typeof text !== 'string' || text.length > 240) return null
  const s = normalize(text).replace(POLITE,'').replace(/^(?:以后|先)/u,'').replace(/[了啦]$/u,'')
  if (INDIRECT.test(s)) return null
  const m = /^(?:(?:取消|撤销|停止)(?:所有|全部)?|(?:不用|不要|不必|不需要|别)(?:再)?)(提醒|通知)我?(?:一下)?[,:\s]*(.*)$/u.exec(s)
  const suffix = /^(?:取消|撤销)(.+)的(?:全部|所有)?(提醒|通知)$/u.exec(s)
  if (!m && !suffix) return null
  const action = (m ? m[1] : suffix[2])+'我'
  const topic = (m ? m[2] : suffix[1]).trim()
  const expanded = expandTime(topic)
  const [stamp, day, period, hh] = WHEN.exec(expanded)
  // “下周”没有指明哪一天，不擅自扩大为整周或缩小为周一。
  if ((day || hh) && day !== '下周') {
    const task=expanded.slice(stamp.length).replace(/^[,\s]+/u,'').trim()
    if (stamp === day) return { action,day,topic:task }
    if (period && !hh) return { action,day,period,topic:task }
    const time = contactTime(stamp + action + task)
    if (!time?.timed) return null
    return { action,day,hour:time.hour,minute:time.minute,midnight:time.midnight,topic:time.topic }
  }
  return { action,topic }
}

function calendarDay(at, zone) {
  const { year, month, day } = ymdIn(at, zone)
  return Date.UTC(+year, month - 1, +day) / 86400e3
}

// 到期和撤回共享同一日历算法。原请求与撤回指令的相对日期各自以发言当日为准。
function targetDay(rule, created, tz, byPeriod = false) {
  if (rule.delay) return calendarDay(created + rule.delay, tz)
  const start = calendarDay(created, tz)
  let days = rule.day === '大后天' ? 3 : rule.day === '后天' ? 2 : rule.day === '明天' ? 1 : 0
  if (rule.day?.startsWith('下周')) {
    const weekday = (new Date(start * 86400e3).getUTCDay() + 6) % 7
    days = 7 - weekday + '一二三四五六日'.indexOf((rule.day[2] || '一').replace('天', '日'))
  }
  // 今晚十二点是次日零点。按“今晚”整段撤回时仍归入原来指明的晚上。
  return start + days + (rule.midnight && !byPeriod ? 1 : 0)
}

export function contactDue(text, created, at, zone = null) {
  const rule = contactTime(text)
  if (!rule || at < created) return false
  if (rule.delay) return at - created >= rule.delay
  const tz = zone || undefined
  const today = calendarDay(at, tz), target = targetDay(rule, created, tz)
  return today > target || (today === target && minuteIn(at, tz) >= rule.hour * 60 + rule.minute)
}

export function createOutreach({ store, config, experience, loop, now, affairStatus, requestStamp, diagnostics }) {
  const delivery = createDelivery({ store, now, diagnostics })
  store.exec('CREATE TABLE IF NOT EXISTS contact_requests(memory_id TEXT PRIMARY KEY)')
  const read = store.prepare(`SELECT n.id, n.session AS windowId, n.content, n.created_at AS created
    FROM contact_requests r JOIN nodes n ON n.id = r.memory_id
    WHERE n.silenced = 0 AND n.session IS NOT NULL ORDER BY n.created_at, r.rowid`)
  const pending = store.prepare('SELECT 1 FROM contact_requests WHERE memory_id = ?')
  const remove = store.prepare('DELETE FROM contact_requests WHERE memory_id = ?')
  const cancel = store.prepare('DELETE FROM contact_requests WHERE memory_id IN (SELECT id FROM nodes WHERE session = ?)')
  const insert = store.prepare('INSERT OR IGNORE INTO contact_requests(memory_id) VALUES (?)')
  const inWindow = store.prepare(`SELECT n.id,n.content,n.created_at AS created FROM contact_requests r JOIN nodes n ON n.id=r.memory_id
    WHERE n.session=?
    UNION ALL SELECT id,content,created_at FROM nodes WHERE id=? AND session=?`)
  const unsent = store.prepare(`SELECT id FROM contact_delivery WHERE scope=? AND request_key=?
    AND submitted IS NULL AND phase IN ('generating','generated')`)
  const requests = store.prepare(`SELECT r.memory_id AS id FROM contact_requests r JOIN nodes n ON n.id=r.memory_id
    WHERE ? IS NULL OR n.session=?`)

  // 与原件撤回同一事务，不能等到下一拍才移除约定。已经移交的传输事实仍可入账。
  const handed=store.prepare('SELECT 1 FROM contact_delivery WHERE scope=? AND request_key=? AND submitted IS NOT NULL LIMIT 1')
  function withdraw(windowId,id) {
    if (!contactWindow(windowId)) return false
    const scope=sessionKey(windowId), key=sessionKey(id)
    const queued=!!pending.get(id), submitted=!!handed.get(scope,key)
    if (!queued && !submitted) return false
    if (queued && remove.run(id).changes!==1) throw Error('无法撤回原件的联系约定')
    for (const draft of unsent.all(scope,key)) {
      if (!delivery.move(draft.id,windowId,'cancelled')) throw Error('无法撤回原件的联系草稿')
    }
    if (submitted) attribution(null,null,null,key)
    return true
  }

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

  function* requestsFor(id) {
    for (const row of read.all()) {
      if (id && id !== row.id) continue
      const prefix = '[' + row.windowId + '] '
      if (!row.content.startsWith(prefix) || !contactWindow(row.windowId)) continue
      const text = requestText(row.content,prefix)
      if (experience.quiet(row.windowId)) continue
      const stamp=requestStamp(row.id,row.windowId)
      if (stamp) yield { id: row.id, windowId: row.windowId, text, created:row.created, stamp }
    }
  }

  function next(id = null, includeFuture = false, reachable) {
    for (const row of requestsFor(id)) {
      if (includeFuture ? !isContactRequest(row.text) : !contactDue(row.text, row.created, now(), config.timezone)) continue
      if (reachable && !reachable(row.windowId)) continue
      return { id:row.id, windowId:row.windowId, text:row.text, stamp:row.stamp }
    }
    return null
  }

  // 只保留下一个相对时刻和日历分钟。心跳不扫原件，生成前仍按原件逐条验权。
  let zone, after, minute
  function schedule() {
    zone = config.timezone || undefined
    after = minute = Infinity
    for (const {text,created} of requestsFor()) {
      const rule = contactTime(text)
      if (!rule) continue
      if (rule.delay) after = Math.min(after, created + rule.delay)
      else minute = Math.min(minute, targetDay(rule,created,zone)*1440 + rule.hour*60 + rule.minute)
    }
  }
  function due() {
    if ((config.timezone || undefined) !== zone) schedule()
    const at = now()
    return at >= after || (minute < Infinity && calendarDay(at,zone)*1440 + minuteIn(at,zone) >= minute)
  }
  function reconcile() {
    retireClosed()
    schedule()
    loop.setPromised(after < Infinity || minute < Infinity, due)
  }

  const lastHuman=store.prepare('SELECT memory_id FROM experiences WHERE session_hash=? AND day IS NOT NULL ORDER BY revision DESC LIMIT 1')
  function revisionOf(windowId,text,at,handedId) {
    const revised=revisedReminder(text)
    if (!revised || !contactWindow(windowId) || !config.speakEnabled || experience.quiet(windowId)) return null
    const change=contactTime(revised)
    const prefix='['+windowId+'] '
    const matches=[]
    for (const row of inWindow.all(windowId,handedId,windowId)) {
      if (!row.content.startsWith(prefix) || !requestStamp(row.id,windowId)) continue
      const rule=contactTime(requestText(row.content,prefix))
      if (rule?.action===change.action && rule.topic) matches.push({row,topic:rule.topic})
    }
    const same=matches.filter(m=>m.topic===change.topic)
    if (same.length===1) return {id:same[0].row.id,text:revised}
    // 改换对象时要求明确指向“刚才”，且本窗紧邻的原话就是唯一一条同类请求。
    if (matches.length!==1 || !/^(?:我)?刚才(?:说|记)错了/u.test(normalize(text))) return null
    const {row}=matches[0]
    if (row.created>at || at-row.created>30*60e3 || lastHuman.get(sessionKey(windowId))?.memory_id!==row.id) return null
    return {id:row.id,text:revised}
  }

  // 在接收事务内运行。拒绝后即使重新允许联系，过去排好的提醒也不补发。
  function observe(windowId, memoryId, text, declined, receivedAt, handedId=null) {
    const stop = !declined && contactWindow(windowId) && reminderWithdrawal(text)
    if (stop) {
      const withdrawn = new Set()
      const prefix = '[' + windowId + '] '
      const zone = config.timezone || undefined
      const day = (stop.day || stop.hour !== undefined) ? targetDay(stop,receivedAt,zone) : null
      for (const row of inWindow.all(windowId,handedId,windowId)) {
        if (!row.content.startsWith(prefix)) continue
        const source = requestText(row.content,prefix)
        if (ACTION.exec(source)?.[0] !== stop.action) continue
        const rule = contactTime(source)
        if (day !== null && (!rule || targetDay(rule,row.created,zone,!!stop.period) !== day)) continue
        if (stop.period) {
          // 明说的时段优先。纯数字时刻按与登记相同的起始钟点归类，只有日期则不推定时段。
          const hour = rule.delay ? hourIn(row.created + rule.delay,zone) : rule.hour
          const period = rule.period || ((rule.timed || rule.delay) && Object.entries(PERIOD_HOURS).findLast(([,start])=>hour>=start)?.[0])
          if (period !== stop.period) continue
        }
        if (stop.hour !== undefined) {
          // 仅给日期的约定没有指定零点，不能被“取消零点的提醒”误撤。
          if (!rule.timed && !rule.delay) continue
          const minute = rule.delay ? minuteIn(row.created + rule.delay,zone) : rule.hour * 60 + rule.minute
          if (minute !== stop.hour * 60 + stop.minute) continue
        }
        const original = contactPhrase(source)
        if (stop.topic && (!original || (stop.topic !== original.before+original.after &&
            stop.topic !== rule?.topic))) continue
        // 已移交的原件已消费排队权，只在收件提交后收回对应发送许可。
        if (row.id===handedId) { withdrawn.add(row.id); continue }
        if (remove.run(row.id).changes !== 1) throw new Error('无法撤回提醒')
        // 草稿可能刚被宿主取走但尚未移交，仍以原窗和原请求核对。
        for (const draft of unsent.all(sessionKey(windowId),sessionKey(row.id))) {
          if (!delivery.move(draft.id,windowId,'cancelled')) throw new Error('无法撤回提醒草稿')
        }
        withdrawn.add(row.id)
      }
      reconcile()
      return withdrawn
    }
    // 同一私聊已有新输入，撤回尚未进入宿主回合的旧话。不撤销无关会话的约定。
    const sessions = visibleSessions(config, windowId)
    let cancelled = 0
    for (const session of sessions) cancelled += delivery.cancel(session)
    if (declined || cancelled) attribution(null,null,declined ? new Set(sessions.map(sessionKey)) : null)
    if (declined) {
      for (const session of sessions) cancel.run(session)
    } else if (memoryId && contactWindow(windowId)
        && config.speakEnabled !== false && isContactRequest(text) && !experience.quiet(windowId)) {
      insert.run(memoryId)
    } else return
    reconcile()
  }

  // 归因凭据只随账本中仍可能收到首次成功回执的行保留（至多 256 条）。
  // 只记交接、来源修订号和摘要，不复制原话、窗口或原件号。旧库缺证据时仍可记真实投递。
  const activeReceipts = store.prepare(`SELECT id,scope,request_key FROM contact_delivery WHERE submitted IS NOT NULL
    AND phase IN ('submitting','queued','processing','output','unknown')`)
  const savedProofs = store.prepare('SELECT value FROM meta WHERE key=? AND json_valid(value)')
  const clearProofs = store.prepare('DELETE FROM meta WHERE key=?')
  function clearAttribution() {
    clearProofs.run(ATTRIBUTION)
    if (getMeta(store,ATTRIBUTION)!==null) throw Error('无法清除联系归因')
  }
  // 也覆盖停机期间修改配置、以及旧版本在配置提交后异常退出的情况。
  if (config.engineEnabled===false || config.speakEnabled===false || config.workModeEnabled) clearAttribution()
  function attribution(id, proof, revoked, withdrawn) {
    const row = savedProofs.get(ATTRIBUTION)
    if (!proof && !row) return null
    const before = row ? JSON.parse(row.value) : {}
    const key = sessionKey(id)
    const keep = {}
    for (const receipt of activeReceipts.all()) {
      if (revoked?.has(receipt.scope) || receipt.request_key===withdrawn) continue
      const name = sessionKey(receipt.id)
      if (name===key && proof) keep[name]=proof
      else if (before?.[name]) keep[name]=before[name]
    }
    if (Object.keys(keep).length) {
      const value = JSON.stringify(keep)
      setMeta(store,ATTRIBUTION,value)
      if (getMeta(store,ATTRIBUTION)!==value) throw Error('无法登记联系归因')
    } else clearAttribution()
    return before?.[key]
  }

  // 未决与已发分开限量，失败尝试不能挤掉已确认的问候。键和值都不保存窗口或正文。
  const waiting='outreach:greeting:waiting:', greeted='outreach:greeting:sent:'
  const dropGreeting=store.prepare('DELETE FROM meta WHERE key=?')
  const capGreetings=store.prepare('DELETE FROM meta WHERE key IN (SELECT key FROM meta WHERE key GLOB ? ORDER BY rowid DESC LIMIT -1 OFFSET ?)')
  const recentGreetings=store.prepare(`SELECT json_extract(value,'$.digest') AS digest FROM meta
    WHERE key GLOB ? AND json_valid(value) AND json_extract(value,'$.at')>? AND json_extract(value,'$.at')<=?`)
  function sentGreetings(windowId) {
    const at=now()
    return recentGreetings.all(greeted+sessionKey(windowId)+':*',at-24*3600e3,at)
  }
  function rememberGreeting(id,digest) {
    const key=waiting+sessionKey(id)
    setMeta(store,key,digest)
    if (getMeta(store,key)!==digest) throw Error('无法登记待核验的问候')
    capGreetings.run(waiting+'*',256)
  }

  // 先原子地消耗唯一的移交权，再调宿主。两步间断电可能漏发，不能因此向对方重复发。
  function begin(intent, proof, greeting) {
    if (!contactWindow(intent.windowId) || cooling(false)) return false
    if (intent.requestId && next(intent.requestId)?.windowId !== intent.windowId) return false
    store.exec('SAVEPOINT handoff_outreach')
    try {
      const started = delivery.move(intent.id, intent.windowId, 'submitting', intent.requestId)
      if (started) {
        const at = now()
        attribution(intent.id,proof)
        if (greeting) rememberGreeting(intent.id,greeting)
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
    if (!firstSend && state!=='failed' && state!=='cancelled') return delivery.move(id, windowId, state) ? { firstSend } : null
    store.exec('SAVEPOINT outreach_receipt')
    try {
      const moved = delivery.move(id, windowId, state)
      const proof = moved && attribution(id)
      const receiptKey=greeted+sessionKey(windowId)+':'+sessionKey(id)
      const pendingKey=waiting+sessionKey(id)
      if (moved && firstSend) {
        const at = now()
        setMeta(store, SENT, at)
        if (getMeta(store, SENT) !== String(at)) throw new Error('无法记录发送时间')
        const digest=getMeta(store,pendingKey)
        if (digest!==null && /^[a-f0-9]{64}$/u.test(digest)) {
          const value=JSON.stringify({at,digest})
          setMeta(store,receiptKey,value)
          if (getMeta(store,receiptKey)!==value) throw Error('无法登记已发问候')
          capGreetings.run(greeted+'*',64)
        }
      }
      if (moved && state==='failed') dropGreeting.run(receiptKey)
      if (moved) dropGreeting.run(pendingKey)
      store.exec('RELEASE outreach_receipt')
      return moved ? { firstSend, proof } : null
    } catch (error) {
      store.exec('ROLLBACK TO outreach_receipt; RELEASE outreach_receipt')
      throw error
    }
  }

  return { observe, revisionOf, next, reconcile, refreshSchedule:schedule, retireClosed, withdraw, requestStamp, delivery, begin, cooling, report,
    clearAttribution, sentGreetings, rememberGreeting,
    attempted: () => setMeta(store, ATTEMPT, now()),
    holds: (id) => !!pending.get(id) }
}
