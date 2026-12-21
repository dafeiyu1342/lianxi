// 只承认同一私聊中有明确改口、主题一致的相邻用户原话。保留原件，不把旁人的话和疑问改成事实。
import { localWork, memoryMetadata } from './memory.js'

const MARK = /^(?:不对[，,、\s]*|(?:更正|纠正|改)(?:一下)?[，,:：\s]+|(?:刚才|我)?(?:说错了|记错了)[，,\s]+)/u
const UNCERTAIN = /[?？“”「」『』"‘’]|(?:吗|么|呢)[。！!]*$|如果|假如|举例|假设|翻译|转述|他说|她说|听说|可能|好像|好比|猜测/u
const DATE = /(?:\d+|[一二三四五六七八九十两]+)月(?:\d+|[一二三四五六七八九十两]+)(?:日|号)/u
const CLOCK = /(?:\d{1,2}[:：]\d{2}|(?:\d{1,2}|[一二三四五六七八九十两]+)[点时])/u
const MEET = /见面|碰头|会合|集合|相约|约好|开会|赴约|(?:馆|站|店|门|口|边|厅|里|钟|点)见[。！!呀吧哦啦]*$/u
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
  if (/^(?:我|我的|本人)(?:的)?(?:生日|生辰)/u.test(text) && DATE.test(text)) return 'birthday'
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

export function previousFact(memory, session, text, at) {
  if (!session || text.length > 120 || !MARK.test(text.trim()) || UNCERTAIN.test(text)) return null
  const change = text.trim().replace(MARK, '').replace(/才对[。！!]*$/u, '')
  const rows = memory.list({ layer: 'contextual', sessions: [session], limit: 24 })
  const prior = rows.find(m => !m.tags.includes('jot') && !superseded(m) && memoryMetadata(m).origin === 'user')
  if (!prior || prior.session !== session || localWork(prior)
      || memoryMetadata(prior).recordType !== 'speech' || !Number.isFinite(prior.createdAt)
      || at < prior.createdAt || at - prior.createdAt > 30 * 60_000) return null
  const original = prior.content.replace(/^\[[^\]]+\] /u, '').trim()
  if (UNCERTAIN.test(original) || original.length > 120 || /[，,；;\n]/u.test(original.replace(MARK, ''))) return null
  const key = correctionInfo(prior) || subject(original.replace(MARK, ''))
  if (!key) return null
  const bareDate = key === 'birthday' && /^是?[0-9一二三四五六七八九十两月日号]+[。!.！]*$/u.test(change) && DATE.test(change)
  if (!bareDate && subject(change) !== key) return null
  const ids = rows.filter(m => m.createdAt === prior.createdAt && memoryMetadata(m).origin === 'user' &&
    (m.id === prior.id || (m.tags.includes('jot') && m.content.trim() === original))).map(m => m.id)
  return { ids, key, originalId: prior.id }
}

export function markReplaced(memory, correction, newId) {
  for (const id of correction.ids) {
    const old = memory.get(id)
    memory.update(id, { tags: [...old.tags, 'superseded', 'replacement:' + newId] })
  }
}
