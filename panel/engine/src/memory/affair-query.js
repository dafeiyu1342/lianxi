// 只处理明确问某件事或某一天的清单。主题分类只参与读取，不开办、不结案、不约定联系。
import { ymdIn } from '../core/tz.js'
import { dateNumber } from './corrections.js'
import { cutWords } from './tokens.js'

const stamp=/大后天|后天|明天|明早|明晚|今天|今晚|昨天|(?:上|下|这|本)?(?:周|星期|礼拜)[一二三四五六日天末]?|(?:\d{4}年)?\d{1,2}月\d{1,2}[号日]/gu
const clock=/(?:早上|上午|中午|下午|晚上)?(?:[一二两三四五六七八九十\d]+点半?|\d{1,2}:\d\d)|早上|上午|中午|下午|晚上/gu
const offset={昨天:-1,今天:0,今晚:0,明天:1,明早:1,明晚:1,后天:2,大后天:3}
const dayMs=86400e3

// 日期以各自原话的当地日历为锚。夏令时切换不按两次发言相差的毫秒数推断日期。
function calendar(text,at,zone) {
  const days=new Set()
  const tokens=text.replace(/([本这上下]周)周/gu,'$1').match(stamp)
  if (!tokens) return days
  const {year,month,day}=ymdIn(at,zone || undefined)
  const today=Date.UTC(+year,+month-1,+day)/dayMs
  for (const token of tokens) {
    if (Object.hasOwn(offset,token)) { days.add(today+offset[token]); continue }
    const date=/^(?:(\d+)年)?(\d+)月(\d+)/u.exec(token)
    if (date) {
      const value=new Date(Date.UTC(+(date[1] || year),+date[2]-1,+date[3]))
      if (value.getUTCMonth()+1===+date[2] && value.getUTCDate()===+date[3]) days.add(+value/dayMs)
      else days.add('invalid')
      continue
    }
    const monday=today-(today+3)%7+(token.startsWith('下')?7:token.startsWith('上')?-7:0)
    const weekday='一二三四五六日'.indexOf(token.at(-1).replace('天','日'))
    if (weekday!==-1) days.add(monday+weekday)
    else for(let i=token.endsWith('末')?5:0;i<7;i++) days.add(monday+i)
  }
  return days
}

const trip=/(?:出行|旅行|出差|旅程|旅游|行程)/u
const transport=/出行|旅行|出差|旅程|旅游|行程|机票|车票|船票|航班|酒店|行李|签证/u
const canonical=s=>s.normalize('NFKC').toLowerCase()
  .replace(/[零一二两三四五六七八九十]{1,3}(?=[月号日点])/gu,n=>String(dateNumber(n)))
  .replace(/高铁票|火车票|动车票|列车票/gu,'车票').replace(/飞机票/gu,'机票').replace(/碰头|碰面|会面/gu,'见面')
  .replace(/住宿|旅馆|宾馆/gu,'酒店').replace(/送还|还回/gu,'归还')
const pending=/待办(?:事项)?|待处理|未办|(?:还?没(?:有)?|尚?未)(?:办|做|处理|完成|安排|落实|搞定|结清|缴纳|提交|交|归还|备齐|付|准备|寄|买)(?:好|完毕|完|妥)?/u
const closed=/已(?:经)?(?:办(?:好|完|妥)?|做完|完成)|已办/u
const cancelled=/(?:已经?)?取消/u
const stale=/久未确认|很久没提(?:起)?过?|久未跟进/u

export function affairFocus(q,at,zone) {
  if (q.length>120 || !/哪些|什么|哪几|哪一|哪笔|啥|清单|列表|还(?:有|剩)|有没有|列出|查一下/u.test(q)) return null
  const text=canonical(q).replace(/[?!.。]+$/u,'').trim()
  const marker=[stale,cancelled,pending,closed].find(re=>re.test(text))
  if (!marker || /["“”「」]|假如|如果|他说|她说|转述|例子|翻译|怎么写|[;。]/u.test(text)) return null
  const states=marker===stale?['stale']:marker===cancelled?['cancelled']:marker===closed?['done']:['open','stale']
  const days=calendar(text,at,zone)
  const times=text.match(clock)
  const hit=marker.exec(text)
  // “待办清单应用叫什么”询问的是应用名称，不能因为出现“待办”而切断普通回忆。
  if (!/^(?:[的了呢吗呀有\s]|哪些|什么|任务|事项|事情|事|清单|列表|待办)*$/u.test(text.slice(hit.index+hit[0].length))) return null
  const subject=text.slice(0,hit.index).replace(stamp,' ').replace(clock,' ')
    .replace(/请问|帮我|请帮忙|查一下|列出|列一下|查看|看看|关于|我们|之前|说过|上次|刚才|目前|现在|最近|分别|还有没有|有没有|还有|有些|剩下|还剩|哪几[件项个]?|哪一[件项个]?|哪些|哪笔|什么|事情|事项|任务|清单|列表|这件事|[这那][个件次趟份项块边些]|相关/gu,' ')
  const travel=trip.test(subject)
  const bookings=subject.match(/车票|机票|船票|门票|酒店/gu)
  const terms=subject.replace(trip,' ').split(/[\s,、:我你都有的了和去在那这吗呢呀啥]+/u).filter(t=>t && t!=='还')
  if (!terms.length && !travel && !days.size && !times) return null
  const multiple=/分别|所有|各自|逐项/u.test(text)
  const recipient=/(?:寄给|送给|给)([\p{L}]{1,12}?)的/u.exec(text)?.[1]
  const place=/(?:去|到|往)([\p{L}]{2,12}?)的?(?:车票|机票|船票|门票|票|酒店|[还各分有])/u.exec(text.replace(trip,''))?.[1]
    || /(?:^|\s)([\p{L}]{2,10})的(?:车票|机票|船票|门票|票|酒店)/u.exec(subject)?.[1]
  const ids=subject.match(/[a-z0-9]+(?:[_-][a-z0-9]+)*/gu)
  const words=[...cutWords(terms.join(' '))].filter(t=>t.length>=2 && !/^(?:任务|东西|安排|处理|帮忙|寄给|交给|提交|完成|记得|买好|开会|车票|见面)$/u.test(t))
  const ticket=/车票|机票|船票|门票/u
  const literal=body=>terms.every(t=>t==='票' ? ticket.test(body) : body.includes(t))
  function matches(content,createdAt) {
    const body=canonical(content)
    if (travel && !transport.test(body)) return false
    // 共同的日期或地名不足以把机票、车票、住宿互相替代。
    if (bookings && !bookings.some(kind=>body.includes(kind))) return false
    if (terms.includes('票') && !ticket.test(body)) return false
    if ((recipient && !body.includes(recipient)) || (place && !body.includes(place))) return false
    if (ids) {
      const codes=new Set(body.match(/[a-z0-9]+(?:[_-][a-z0-9]+)*/gu))
      if (!ids.every(id=>codes.has(id))) return false
    }
    if (days.size) {
      const candidate=calendar(body,createdAt,zone)
      if (![...candidate].some(d=>d!=='invalid' && days.has(d))) return false
    }
    if (times && !times.some(time=>(body.match(clock) || []).includes(time))) return false
    if (literal(body)) return true
    // 同类名称前的限定不同不能合并。“蓝山月报”不能借“绿洲月报”凑命中。
    if (terms.some(t=>t.length>=4 && !(recipient && t.endsWith(recipient)) && body.includes(t.slice(-2)) && !body.includes(t.slice(0,2)))) return false
    return terms.some(term=>[...term].some(c=>body.includes(c)))
  }
  function ambiguous(items) {
    if (items.length<2 || multiple || (!travel && !terms.length)) return false
    const dates=new Set(),places=new Set()
    for (const row of items) {
      const body=canonical(row.content)
      const candidate=calendar(body,row.createdAt,zone)
      const time=body.match(clock)
      dates.add(JSON.stringify([[...candidate],time]))
      const place=/(?:去|往|到|预订|订)([\p{L}]{2,12}?)(?:的)?(?:车票|机票|船票|酒店)/u.exec(body)
      if (place) places.add(place[1])
    }
    return dates.size>1 || places.size>1
  }
  function partial(item) {
    const body=canonical(item.content)
    return words.some(word=>body.includes(word))
  }
  return {states,matches,ambiguous,literal:item=>literal(canonical(item.content)),partial}
}
