// 只在可见私聊的近期真人原话中找明确的更正。省略主语时还要排除相互竞争的日期。
import { localWork, memoryMetadata, shareable } from './memory.js'

const MARK = /^(?:不对[，,、\s]*|(?:更正|纠正|改)(?:一下)?[，,:：\s]+|(?:刚才|我)?(?:说错了|记错了)[，,\s]+)/u
const UNCERTAIN = /[?？“”「」『』"‘’]|(?:吗|么|呢)[。！!]*$|如果|假如|举例|假设|翻译|转述|他说|她说|听说|可能|好像|好比|猜测/u
const DATE = /(?:\d+|[一二三四五六七八九十两]+)月(?:\d+|[一二三四五六七八九十两]+)(?:日|号)/u
const CLOCK = /(?:\d{1,2}[:：]\d{2}|(?:\d{1,2}|[一二三四五六七八九十两]+)[点时])/u
const MEET = /见面|碰头|会合|集合|相约|约好|开会|赴约|(?:馆|站|店|门|口|边|厅|里|钟|点)见[。！!呀吧哦啦]*$/u
const SHORT_DATE = /^(?:是|改成|应该是)?([0-9一二三四五六七八九十两]{1,3})月([0-9一二三四五六七八九十两]{1,3})[日号][。!.！]*$/u
const RECENT = 30 * 60_000

export function dateNumber(value) {
  if (/^\d{1,2}$/u.test(value)) return Number(value)
  const digit = ch => '零一二三四五六七八九'.indexOf(ch === '两' ? '二' : ch)
  if (value.length === 1 && value !== '十') return digit(value)
  const match = /^([一二三]?)十([一二三四五六七八九]?)$/u.exec(value)
  return match ? (match[1] ? digit(match[1]) : 1) * 10 + (match[2] ? digit(match[2]) : 0) : 0
}
function validDate(text) {
  const parts = SHORT_DATE.exec(text)
  if (!parts) return false
  const month = dateNumber(parts[1]), day = dateNumber(parts[2])
  return day >= 1 && day <= [0,31,29,31,30,31,30,31,31,30,31,30,31][month]
}
const ALIASES = {
  birthday: ['生日', '生辰'],
  meeting: ['见面', '碰头', '约好', '赴约'],
  name: ['我叫', '名字', '姓名'],
  workplace: ['工作', '上班'],
  residence: ['住在', '居住'],
}

export function isAppointment(text) {
  return typeof text === 'string' && !UNCERTAIN.test(text) && CLOCK.test(text) && MEET.test(text)
}

function subject(text) {
  const birthday = /^(?:我|本人)的?(?:生日|生辰)(?:在)?(.+)$/u.exec(text)
  if (birthday && validDate(birthday[1])) return 'birthday'
  if (/^(?:我叫|我(?:的)?(?:名字|姓名)(?:叫|是))[\p{L}·]{1,24}[。！!.]*$/u.test(text)) return 'name'
  if (/^我(?:现在|目前|已经)?在[\p{L}]{1,16}(?:工作|上班)[。！!.]*$/u.test(text)) return 'workplace'
  if (/^我(?:现在|目前|已经)?(?:住在|居住在)[\p{L}]{2,20}[。！!.]*$/u.test(text)) return 'residence'
  if (isAppointment(text) && !/(?:他|她|别人|朋友|同事|老师)/u.test(text)) return 'meeting'
  return null
}

export const superseded = m => m?.tags?.includes('superseded') === true

export function correctionInfo(m) {
  const key = m?.tags?.find?.(t => typeof t === 'string' && t.startsWith('corrects:'))?.slice(9)
  return Object.hasOwn(ALIASES, key) ? key : null
}

// 更正句本身可能只有“是三月十八号”。用固定主题查旧记录，不借用已作废的内容。
export function correctionTags(terms) {
  return Object.keys(ALIASES).filter(key => ALIASES[key].some(word => terms.includes(word)))
    .map(key => 'corrects:' + key)
}

export function correctionSubject(key) {
  const labels = { birthday:'生日', meeting:'见面安排', name:'姓名', workplace:'工作地点', residence:'住处' }
  return Object.hasOwn(labels, key) ? labels[key] : ''
}

export function cuesFor(text, key) {
  if (Object.hasOwn(ALIASES, key)) return ALIASES[key]
  if (isAppointment(text)) return ALIASES.meeting
  if (typeof text !== 'string' || text.length > 160 || UNCERTAIN.test(text)) return []
  return ALIASES[subject(text)] || []
}

export const linkedCorrection = m => m?.tags?.some(t => t.startsWith('bound-replacement:')) === true

// 跨窗口更正只在双方仍有共享权限时生效。解绑不把另一边的值或主题留在这里。
export function currentFact(m, memory, sessions = [m.session]) {
  if (superseded(m)) return false
  if (m.tags?.includes('bound-ellipsis')) {
    const id = m.tags.find(t => t.startsWith('replaces:'))?.slice(9)
    const old = id && memory.getForSessions?.(id, sessions)
    if (!old || !shareable(old) || !old.tags.includes('bound-replacement:' + m.id)) return false
  }
  if (!linkedCorrection(m)) return true
  if (!memory.getForSessions) return false
  for (const tag of m.tags) {
    if (!tag.startsWith('bound-replacement:')) continue
    const newer = memory.getForSessions(tag.slice('bound-replacement:'.length), sessions)
    if (newer && newer.layer === 'contextual' && shareable(newer) && correctionInfo(newer)
        && memoryMetadata(newer).origin === 'user' && newer.tags.includes('replaces:' + m.id)) return false
  }
  return true
}

export function previousFact(memory, session, text, at, { sessions = [session], work = false } = {}) {
  if (!session || !sessions.includes(session) || text.length > 120 || !MARK.test(text.trim()) || UNCERTAIN.test(text)) return null
  const change = text.trim().replace(MARK, '').replace(/才对[。！!]*$/u, '')
  const bareDate = validDate(change)
  const key = bareDate ? 'birthday' : subject(change)
  if (!key || (work && (bareDate || !['birthday','name','residence'].includes(key)))) return null
  const rows = memory.list({ layer:'contextual', sessions, limit:24 })
  const earlier = []
  for (const m of rows) {
    if (m.tags.includes('jot') || !currentFact(m, memory, sessions)) continue
    const meta = memoryMetadata(m)
    if (meta.origin !== 'user' || meta.recordType !== 'speech' || !Number.isFinite(m.createdAt)) continue
    if (m.createdAt > at || at - m.createdAt > RECENT) continue
    if (localWork(m)) {
      if (bareDate && m.session === session && !earlier.length) return null
      continue
    }
    const prefix = '[' + m.session + '] '
    const original = (m.content.startsWith(prefix) ? m.content.slice(prefix.length) : m.content).trim()
    const value = original.replace(MARK, '').replace(/才对[。！!]*$/u, '')
    const simple = original.length <= 120 && !UNCERTAIN.test(original) && !/[，,；;\n]/u.test(value)
    const topic = simple ? correctionInfo(m) || subject(value) : null
    if (bareDate && !earlier.length && topic !== key &&
        (DATE.test(original) || /生日|生辰|几号|日期|纪念日|哪天|[明后]天|下周|下个?月/u.test(original))) return null
    if (topic === key) earlier.push({ m, original })
    // 约定可以有多件，不能跳过另一段谈话去改一件更早的事。
    if (key === 'meeting') break
  }
  if (!earlier.length) return null
  const { original } = earlier[0]
  if (bareDate && earlier.some(row => row.original !== original)) return null
  // 重复讲过同一旧值时，把原话及对应摘记一起处理，不能只撤回最近一份。
  const originals = earlier.filter(row => row.original === original).map(row => row.m)
  const jots = rows.filter(m => m.tags.includes('jot') && originals.some(old => (
    m.session === old.session && m.createdAt === old.createdAt && memoryMetadata(m).origin === 'user'
    && m.content.trim() === original)))
  return { key, session, targets:[...originals,...jots], bareDate, bound:originals.every(m => m.session !== session),
    localIds:originals.filter(m => m.session === session).map(m => m.id) }
}

export function markReplaced(memory, correction, newId) {
  for (const old of correction.targets) {
    const tags = old.session !== correction.session ? ['bound-replacement:' + newId] : ['superseded', 'replacement:' + newId]
    const updated = memory.update(old.id, { tags: [...old.tags, ...tags] })
    if (!updated || tags.some(tag => !updated.tags.includes(tag))) throw new Error('更正未完整写入')
  }
}
