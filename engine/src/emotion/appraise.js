// src/emotion/appraise.js
// 听到一句话的感受判断（规格 2.5）——**规则版**。
//
// 虚穹枢里这一步是大模型判断的（agent.js 的 judge）：照实说出这句话让它有什么感受、碰到了它在乎的什么。
// 现在先走规则，模型以后再接。为了接的时候下游一行不用改，这里产出的就是原版 judged 的形状：
//   { feelings, userFeels, about, why, corrected, hold, cues, wants, got, source }
//   - feelings   她自己此刻的反应 { 情绪: 0~1 }（不是用户的情绪）
//   - userFeels  她觉得用户此刻是什么情绪 { 情绪: 0~1 }（会按熟悉程度传染一点过来）
//   - about      这句话碰到了她在乎的什么（几个字，**从她的视角写**，用来聚合「在乎」）
//   - cues       联想到的词（规则版给不出，留空；模型接上后才有）
// 模型来了就把它的 judged 传进 brain.receive，规则版整个不跑（见 normalizeJudged）。
//
// 规则版比原来的几条正则多做的事：
//   · 否定：「不难过」「没生气」不算；「别难过」是安慰，不是难过
//   · 不拿一个字当触发：「想」不再算开心（「我想吃饭」），「气」不再认天气/客气，「恐怕」不是害怕
//   · 分清「对她」和「对别的事」：用户骂她（她委屈/生气）≠ 用户发牢骚（她担心）
//   · 程度：「特别」「太」放大，「有点」缩小，连着的感叹号再放大一点
//   · about：提取主题，并转成她的视角（你↔我互换），聚合在乎时「同一件事换个说法」才对得上

import { EMOTIONS, NATURE } from './emotion.js'

const KNOWN = new Set(EMOTIONS)

export const NUANCES = Object.freeze([
  'jealous', 'possessive', 'excited', 'pity', 'furious', 'sulking', 'flustered',
])
const NUANCE_SET = new Set(NUANCES)
const NUANCE_ALIASES = Object.freeze({
  吃醋: 'jealous', 嫉妒: 'jealous', 酸了: 'jealous',
  占有欲: 'possessive', 护食: 'possessive',
  激动: 'excited', 兴奋: 'excited',
  怜悯: 'pity', 心疼: 'pity', 护短: 'pity',
  火大: 'furious', 发火: 'furious', 愤怒: 'furious', 炸毛: 'furious',
  委屈: 'sulking', 赌气: 'sulking',
  害羞: 'flustered', 心动: 'flustered', 脸热: 'flustered',
})

export function normalizeNuances(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const key = item.trim()
    if (!key) continue
    const mapped = NUANCE_SET.has(key) ? key : NUANCE_ALIASES[key]
    if (!NUANCE_SET.has(mapped) || seen.has(mapped)) continue
    seen.add(mapped)
    out.push(mapped)
    if (out.length >= 3) break
  }
  return out
}

const SOOTHING_IDS = new Set(['comfort', 'apology', 'affection', 'praise', 'thanks'])

/** 规则版每种触发的基础强度（和原来的 0.1 / 0.2 同量级）；一维最多到 CAP。 */
const CAP = 0.4

// 只排除明确属于他人或被引用的内容，转折后用户自己的感受仍参与判断。
const REPORTER = /(?:我(?:妈|妈妈|爸|爸爸|朋友|同事|同学|老板|家人|对象)|他|她|他们|她们|朋友|同事|同学|老板|用户|对方)/gu
const REPORT_VERB = /^(?:\s|刚才|刚刚|之前|曾经)*(?:告诉我|提到|表示|说过|说|觉得)/u
const QUOTES = [['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]

// 仅认可引号外、末句明确声明的转述。仍需调用方确认是否夹有个人感受或纠正。
export function isQuotedReport(text) {
  const note = /[，,。！？!?；;\n]\s*我(?:只是|仅(?:仅)?是?|不过是)(?:在|[把将][^，,。！？!?；;\n]{1,12})?(?:引用|转述|复述)[^，,。！？!?；;\n但却我]{0,16}[。.]?\s*$/u.exec(text)
  if (!note) return false
  const before = text.slice(0, note.index)
  return QUOTES.some(([open, close]) => {
    const from = before.indexOf(open)
    return from >= 0 && before.lastIndexOf(close) > from + open.length
  })
}

function reportedRanges(text) {
  const ranges = []
  const addUntilClauseEnd = (from) => {
    const tail = text.slice(from)
    const end = tail.search(/[，。！？!?；;\n]/u)
    ranges.push([from, end < 0 ? text.length : from + end])
  }

  // 第三方转述只屏蔽当前分句，保留转折后的本人感受。
  REPORTER.lastIndex = 0
  for (const reporter of text.matchAll(REPORTER)) {
    const start = reporter.index + reporter[0].length
    const tail = text.slice(start, Math.min(text.length, start + 12))
    const verb = REPORT_VERB.exec(tail)
    if (verb) addUntilClauseEnd(start + verb.index + verb[0].length)
  }

  // 他人归属或明确说明为引用的引文不作为用户本人的情绪。
  for (const [open, close] of QUOTES) {
    let cursor = 0
    while (cursor < text.length) {
      const from = text.indexOf(open, cursor)
      if (from < 0) break
      const to = text.indexOf(close, from + open.length)
      if (to < 0) break
      const before = text.slice(Math.max(0, from - 16), from)
      const after = text.slice(to + close.length, Math.min(text.length, to + close.length + 16))
      const attributed = /(?:他|她|他们|她们|你|用户|对方|我(?:妈|妈妈|爸|爸爸|朋友|同事|同学|老板|家人|对象))(?:刚才|刚刚|之前)?(?:说|表示|觉得|提到|告诉我)\s*$/u.test(before)
      const cited = /(?:只是|就是|不过)?(?:在)?引用|(?:只是|就是|不过)?转述/u.test(after)
      if (attributed || cited) ranges.push([from + open.length, to])
      cursor = to + close.length
    }
  }
  return ranges
}

function isNegated(text, start) {
  // 只在当前分句识别否定，允许中间带“说”“承认”等动词。
  const before = text.slice(Math.max(0, start - 12), start).split(/[，。！？!?；;\n]/u).at(-1)
  return /(?:不|没|没有|并不|未|从不|绝不)(?:是|太|怎么|那么|很|特别|有点|再|至于|说|讲|表达|表示|承认|觉得|认为|算|算是|要|会|想)*$|(?<![特分告离区辞])别(?:太|再|那么)?$/u.test(before)
}

function isNegatedApology(text, start, end) {
  const before = text.slice(Math.max(0, start - 24), start)
    .split(/[，。！？!?；;\n]/u).at(-1)
    .replace(/[\s“”‘’「」『』"':：]/gu, '')
  if (/(?:不是|没有|没)(?:在|想|要)?(?:向你|跟你|给你)?$/u.test(before)) return true
  const after = text.slice(end,end+14)
  if (/^[，,、\s]*(?:行了吧|还不行吗|满意了吧|总行了吧)/u.test(after)) return true
  return /(?:没(?:有)?|不(?:想|用)?|并不|未)[^，。！？!?；;\n]{0,12}(?:说|讲|表达|承认|道歉)$/u.test(before)
}

function isQuestionAboutYou(text, start, end) {
  const left = text.slice(0, start)
  const boundary = Math.max(...['，', '。', '！', '？', '!', '?', '；', ';', '\n', '：', ':'].map((c) => left.lastIndexOf(c)))
  const before = left.slice(boundary + 1).replace(/^[\s“‘「『"']+/u, '')
  const after = (text.slice(end).split(/[，。！？!?；;\n]/u)[0] || '').replace(/[\s”’」』"']/gu, '')
  const asksAboutYou = /^你(?:现在|最近|是不是|是否|有点|很|也|怎么|为什么|到底|真的?)*$/u.test(before)
  return asksAboutYou && (/[？?]$/u.test(after) || /[吗呢]$/u.test(after))
}

function isReportedHit(ranges, start, end) {
  return ranges.some(([from, to]) => start >= from && end <= to)
}

/**
 * 触发规则。每条：id、label（这句话里没有别的「事」时，用它当 about：被夸/被骂这类）、subject（用户是感受的人：「我怕…」里的「我」不是事的一部分）、re 匹配、her 她自己的反应、user 她觉得用户的情绪、at 是不是冲着她说的、
 * noNeg 不查否定（安慰那条本身带「别」）、corrected 是不是在说她弄错了。
 * 顺序有意义：先安慰、再冲着她的，最后才是泛泛的情绪词；同一段文字被前面的规则占了，后面的不再重复算。
 */
const RULES = [
  { id: 'comfort', noNeg: true, label: '被安慰',
    re: /(?<![特分告离区辞])别(?:太|再|那么)?(?:难过|伤心|哭|怕|担心|生气|着急|焦虑|自责)|不要(?:难过|伤心|担心|怕)|没事的|会好的|有我在/g,
    her: { 感激: 0.1, 喜: 0.05 }, user: {} },
  { id: 'apology', label: '收到道歉',
    re: /对不起|抱歉|不好意思|向你道歉|道个歉|我错了|(?:刚才|刚刚)?我?(?:说话|话)(?:太)?重了|是我不对|怪我/g,
    her: { 感激: 0.1, 喜: 0.08 }, user: { 内疚: 0.4 } },
  { id: 'wrong', corrected: true, label: '被指出弄错',
    re: /你(?:弄错|搞错|说错|记错|想错|理解错)了?|你错了|不是这样|不对(?:啊|吧|呀)?[，。！!]|搞错了/g,
    her: { 羞愧: 0.15 }, user: {} },
  { id: 'reproach', label: '被说不在乎', nuances: ['sulking'],
    re: /(?:是不是|你)(?:真的)?不(?:爱|喜欢|在乎|关心|想理|理)我/g,
    her: { 内疚: 0.15, 忧: 0.1 }, user: { 悲: 0.4 } },
  { id: 'insult', label: '被骂', nuances: ['furious'],
    re: /^\s*你(?:真是|就是|是|这个|真|太)?(?:一?个)?(?:废物|蠢货|垃圾|混蛋|没用的东西|没用|蠢)[啊了]*(?=[。！!.\s]*$)|你(?:真|太|好)?(?:烦|笨|蠢|差劲|讨厌|废物|没用(?=了|啊|[，。！!,\s]|$))|讨厌你|(?<![回翻摇打圆水])滚(?![动筒烫雪球石落屏])|闭嘴|烦死你|(?:对你)?(?:很)?失望/g,
    her: { 悲: 0.15, 怒: 0.15 }, user: { 怒: 0.5 } },
  { id: 'praise', label: '被夸',
    re: /你(?:真|好|太)?(?:厉害|棒|牛|聪明|可爱|贴心|温柔)|(?:你|(?<![\p{L}\p{N}]))(?:干|做)得(?:真|太|很|特别|非常)?好[了呀啊呢啦哦]?(?=$|[，。！!,；;～~\s])|夸你|你最好(?:了|呀|啊|呢)?(?=$|[，。！？!?；;\s])/gu,
    her: { 自豪: 0.15, 喜: 0.1 }, user: { 喜: 0.4 } },
  { id: 'thanks', label: '被感谢',
    re: /谢谢|感谢|多亏|幸好有你|辛苦(?:了|啦)/g,
    her: { 感激: 0.2, 喜: 0.1 }, user: {} },
  { id: 'affection', label: '被喜欢', nuances: ['flustered'],
    re: /爱你|喜欢你|想你(?:了|啦|呀|啊|呢|哦)?(?=$|[，。！？!?；;\s])|亲亲|亲你|么么|mua|抱抱/gi,
    her: { 喜: 0.2, 感激: 0.1 }, user: { 喜: 0.5 } },
  { id: 'jealous', label: '有点吃醋', nuances: ['jealous', 'possessive'],
    re: /(?:别的(?:女生|女孩|妹子|女人|男生|人|AI|助手)|其他(?:女生|女孩|人|AI)|新(?:认识|交)的(?:朋友|女生|女孩|妹子)|前任|前女友|前男友).{0,16}(?:更好|好看|可爱|温柔|有趣|聪明|陪|聊|一起|喜欢)|(?:去陪|陪着|去找)(?:别人|她|他)|(?:她|他)比你(?:好|聪明|可爱|温柔|强)|吃醋|嫉妒/gu,
    her: { 怒: 0.14, 悲: 0.12, 忧: 0.1 }, user: {} },
  { id: 'possessive', label: '在意被冷落', nuances: ['possessive', 'jealous'],
    re: /(?:找别人聊|跟别人聊|不用你管|少管我|别管我跟谁|不只有你|换个(?:AI|助手|人)聊)/gu,
    her: { 怒: 0.16, 孤单: 0.14, 悲: 0.1 }, user: {} },
  { id: 'excited', subject: true, label: '超兴奋的事', nuances: ['excited'],
    re: /(?:太激动|好激动|激动死|超兴奋|好兴奋|兴奋死|爽翻|燃起来|太炸了|冲冲冲|卧槽太棒|哇塞|终于抢到|中大奖|太爽了|绝了)/gi,
    her: { 喜: 0.24, 惊: 0.16 }, user: { 喜: 0.7, 惊: 0.4 } },
  { id: 'goodnews', subject: true,
    re: /考上|录取|升职|加薪|拿到了|中奖|成功了|搞定了|通过了|好消息|开心|高兴|太棒了|happy/gi,
    her: { 喜: 0.15 }, user: { 喜: 0.6 } },
  { id: 'surprise', subject: true, label: '没想到的事',
    re: /吓一跳|没想到|居然|竟然|天哪|真的假的|不会吧/g,
    her: { 惊: 0.2 }, user: { 惊: 0.4 } },
  { id: 'fear', subject: true,
    re: /(?<!恐)怕|危险|吓(?:死|坏|人)|恐怖|害怕/g,
    her: { 恐: 0.2 }, user: { 恐: 0.5 } },
  { id: 'worry', subject: true,
    re: /担心|焦虑|发愁|紧张|不安|着急/g,
    her: { 忧: 0.15 }, user: { 忧: 0.5 } },
  { id: 'sad', subject: true,
    re: /难过|伤心|哭|痛苦|崩溃|心碎|绝望|失恋|郁闷|低落|想死|去世/g,
    her: { 悲: 0.15, 忧: 0.1 }, user: { 悲: 0.6 } },
  { id: 'pity', subject: true, label: '心疼对方', nuances: ['pity'],
    re: /(?:发烧|生病|胃[痛疼]|头[痛疼]|感冒|受伤|流血|被欺负|受委屈|没吃饭|饿坏|熬夜|通宵|加班到|累垮|累死|好可怜|真可怜|心疼)/gu,
    her: { 忧: 0.18, 悲: 0.14 }, user: { 悲: 0.5, 忧: 0.4 } },
  { id: 'lonely', subject: true,
    re: /孤单|孤独|寂寞|没人(?:理|陪)|不理我|被冷落/g,
    her: { 孤单: 0.15 }, user: { 孤单: 0.6 } },
  { id: 'angry', subject: true,
    re: /生气|气死|气炸|发火|火大|恼火|愤怒|暴怒|烦死|好烦|烦人|讨厌|可恶|混蛋/g,
    her: { 忧: 0.1 }, user: { 怒: 0.5 } },
  { id: 'bored', subject: true,
    re: /无聊|没意思|闲得慌/g,
    her: { 无聊: 0.15 }, user: { 无聊: 0.5 } },
  { id: 'sleepy', subject: true,
    re: /晚安|困了|想睡|睡觉|睡了|睡不着|累|休息|歇会/g,
    her: { 思: 0.1 }, user: { 思: 0.4 } },
]

const STRONG = /(?:特别|非常|超级|极其|太|好|真的?|巨|万分)$/
const WEAK = /(?:有点|有些|稍微|略|一点点|不太)$/

const clamp01 = (v) => Math.max(0, Math.min(1, v))
const round3 = (v) => Math.round(v * 1000) / 1000

/** 程度倍数：触发词前面的程度词 + 连着的感叹号。 */
function degree(text, start, end) {
  const before = text.slice(Math.max(0, start - 3), start)
  let k = 1
  if (STRONG.test(before)) k *= 1.3
  else if (WEAK.test(before)) k *= 0.6
  const after = text.slice(end, end + 6)
  if (/[!！]{2,}/.test(after) || /[!！]{2,}/.test(text.slice(-4))) k *= 1.2
  return k
}

// ---------- about：这句话碰到的是什么事（她的视角） ----------

const FILLER_HEAD = /^(?:但是|可是|不过|然后|所以|就是|其实|感觉|觉得|真的|今天|昨天|刚才|刚刚|最近|现在|突然|又|还|也|都|就|太|好|很|真|特别|非常|超级|有点|一点|比较|我觉得|我感觉)+/
const PARTICLE_TAIL = /[啊呀吧呢嘛啦哦喔噢哇哈呐了～~]+$/
const NOISE = /[\p{Extended_Pictographic}\s"'“”‘’（）()【】\[\]《》<>、：:；;]/gu
const ABOUT_MAX = 14

/** 说话的人称换成她的视角：用户说的「你」是她，「我」是用户。「你们 / 我们」不动。 */
export function toHerView(text) {
  return String(text)
    .replace(/你(?!们)/g, '\u0001')
    .replace(/我(?!们)/g, '你')
    .replace(/\u0001/g, '我')
    .replace(/您/g, '我')
}

function cleanClause(s) {
  let t = String(s).replace(NOISE, '')
  for (let i = 0; i < 3; i++) t = t.replace(FILLER_HEAD, '')   // 头上的口头填充可以层层叠
  return t.replace(PARTICLE_TAIL, '')
}

const DEMONSTRATIVE = /^(?:这样|那样|这个|那个|这|那|什么|怎么|这么|那么|这些|那些)$/

/**
 * 提取「这句话碰到的是什么事」，几个字，从她的视角写。
 *   1. 取含第一个触发词的那一小句，把这句里所有触发词去掉（留下的才是「事」，同一件事换个情绪词也对得上）；
 *      用户是感受者的（「我怕炉子烫」），再去掉头上的「我」
 *   2. 去掉后没剩多少（「我今天被老板骂了，好难过」的事在前一句）就看前一小句、再看后一小句
 *   3. 都没有「事」：规则有 label 就用 label（被夸 / 被骂 / 被喜欢……）；否则用带触发词的整小句
 * @param {string} text
 * @param {Array<{index:number,text:string,subject?:boolean,label?:string}>} hits 命中的触发，按出现顺序
 */
export function aboutOf(text, hits = []) {
  const raw = String(text ?? '')
  const clauses = []
  let offset = 0
  for (const piece of raw.split(/([，。！？!?；;,\n…]+)/)) {
    if (!/^[，。！？!?；;,\n…]+$/.test(piece) && piece.trim()) clauses.push({ text: piece, from: offset, to: offset + piece.length })
    offset += piece.length
  }
  if (!clauses.length) return ''
  const hit = hits[0] || null
  let idx = 0
  if (hit) {
    const i = clauses.findIndex((c) => hit.index >= c.from && hit.index < c.to)
    if (i >= 0) idx = i
  }
  const topicOf = (c) => {
    let t = c.text
    // 把这一小句里所有触发词挖掉（从后往前，下标不乱）
    for (const h of [...hits].filter((x) => x.index >= c.from && x.index < c.to).sort((a, b) => b.index - a.index)) {
      const i = h.index - c.from
      t = t.slice(0, i) + t.slice(i + h.text.length)
    }
    if (hit && hit.subject) t = t.replace(/^\s*我(?!们)/, '')
    t = cleanClause(t)
    return t.length >= 2 && !DEMONSTRATIVE.test(t) ? t : ''
  }
  for (const i of [idx, idx - 1, idx + 1]) {
    if (i < 0 || i >= clauses.length) continue
    const t = topicOf(clauses[i])
    if (t) return toHerView(t).slice(0, ABOUT_MAX)
  }
  if (hit && hit.label) return hit.label
  const whole = cleanClause(clauses[idx].text)
  return toHerView(whole || cleanClause(raw)).slice(0, ABOUT_MAX)
}

// ---------- 规则版判断 ----------

/**
 * 规则版：从文字里读出感受。没读出任何东西就是「没带来感受」（和原版没接模型时一样）。
 * @param {string} text 用户这句话
 * @returns {object} judged 形状
 */
export function appraiseText(text) {
  const raw = String(text ?? '')
  const reported = reportedRanges(raw)
  const feelings = {}
  const userFeels = {}
  const taken = []             // 已被前面的规则占用的区间 [from, to)
  let corrected = false
  const hits = []              // 有效触发（用来取 about）
  const whys = []
  const rawNuances = []

  const overlaps = (a, b) => taken.some(([x, y]) => a < y && b > x)

  for (const rule of RULES) {
    rule.re.lastIndex = 0
    for (const m of raw.matchAll(rule.re)) {
      const from = m.index
      const to = from + m[0].length
      if (overlaps(from, to)) continue
      if (isReportedHit(reported, from, to)) continue
      if (rule.id === 'apology' && isNegatedApology(raw, from, to)) continue
      if (rule.id === 'wrong' && m[0]==='搞错了' && /我(?:自己|刚才|之前)?$/u.test(raw.slice(0,from))) continue
      // 条件句里的表扬尚未发生，不把“如果你做得好”当作已经被夸。
      if (rule.id === 'praise' && /(?:如果|假如|要是|只要|除非)[^，。！？!?；;\n]{0,10}$/u.test(raw.slice(Math.max(0, from - 12), from))) continue
      if (rule.subject && isQuestionAboutYou(raw, from, to)) continue
      if (!rule.noNeg && isNegated(raw, from)) continue
      taken.push([from, to])
      const k = degree(raw, from, to)
      for (const [n, x] of Object.entries(rule.her)) feelings[n] = round3(Math.min(CAP, Math.max(feelings[n] || 0, x * k)))
      for (const [n, x] of Object.entries(rule.user)) userFeels[n] = round3(clamp01(Math.max(userFeels[n] || 0, x * Math.min(k, 1.3))))
      if (rule.corrected) corrected = true
      if (rule.nuances) rawNuances.push(...rule.nuances)
      else if (rule.id === 'goodnews' && (/考上|录取|升职|加薪|中奖|太棒了/u.test(m[0]) || /[!！]{2,}/.test(raw))) {
        rawNuances.push('excited')
      }
      hits.push({ id: rule.id, index: from, text: m[0], subject: !!rule.subject, label: rule.label })
      if (whys.length < 3) whys.push(m[0])
    }
  }

  const has = Object.keys(feelings).length > 0
  return {
    feelings,
    userFeels,
    about: hits.some((hit) => hit.id === 'apology')
      ? '收到道歉'
      : has ? aboutOf(raw, hits.sort((a, b) => a.index - b.index)) : '',
    why: has ? `这句话里有「${whys.join('」「')}」` : '',
    corrected,
    hold: false,
    nuances: normalizeNuances(rawNuances),
    soothing: hits.some((hit) => SOOTHING_IDS.has(hit.id)),
    cues: [],
    wants: [],
    got: [],
    source: 'rules',
  }
}

// ---------- 外面传进来的 judged（模型或宿主）----------

const list = (x, n, len) => (Array.isArray(x) ? x.map((t) => String(t ?? '').trim().slice(0, len)).filter(Boolean).slice(0, n) : [])

function dims(obj) {
  const out = {}
  if (!obj || typeof obj !== 'object') return out
  for (const [n, v] of Object.entries(obj)) {
    const x = Number(v)
    if (KNOWN.has(n) && NATURE[n] && Number.isFinite(x) && x > 0) out[n] = round3(clamp01(x))
  }
  return out
}

/**
 * 外面传进来的 judged 不可信：只认已知的情绪名、数值夹到 0~1、文字截断、列表限长。
 * 不是对象（null / 字符串 / 数字）返回 null——调用方据此退回规则版。
 */
export function normalizeJudged(judged) {
  if (!judged || typeof judged !== 'object' || Array.isArray(judged)) return null
  return {
    feelings: dims(judged.feelings),
    userFeels: dims(judged.userFeels ?? judged.user_feels),
    about: String(judged.about ?? '').trim().slice(0, 60),
    why: String(judged.why ?? '').trim().slice(0, 60),
    corrected: !!judged.corrected,
    hold: !!judged.hold,
    nuances: normalizeNuances(judged.nuances),
    cues: list(judged.cues, 8, 20),
    wants: list(judged.wants, 3, 60),
    got: list(judged.got, 3, 60),
    source: 'model',
  }
}
