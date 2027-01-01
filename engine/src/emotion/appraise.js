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
import { policyIssues } from '../core/skill-policy.js'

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
const REPORTER = /(?:我(?:妈|妈妈|爸|爸爸|朋友|同事|同学|老板|家人|对象)|他们|她们|他|她|别人|有人|朋友|同事|同学|闺蜜|室友|老板|用户|对方|老师|同桌|家人|妹妹|哥哥|姐姐|弟弟)/gu
const REPORT_VERB = /^(?:\s|刚才|刚刚|之前|曾经|在群里|发消息)*(?:让我转告你|转告你|告诉我|提到|表示|(?:(?:跟|对|向)我)?(?:说过?|吐槽|抱怨)|觉得|写道|问我)(?:[ \t　]*[，,：:])?/u
const QUOTES = [['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ["'", "'"]]

// 仅认可引号外、末句明确声明的转述。仍需调用方确认是否夹有个人感受或纠正。
export function isQuotedReport(text) {
  const note = /[，,。！？!?；;\n]\s*我(?:只是|仅(?:仅)?是?|不过是)(?:在|[把将][^，,。！？!?；;\n]{1,12})?(?:引用|转述|复述)[^，,。！？!?；;\n但却我]{0,16}[。.]?\s*$/u.exec(text)
  if (!note) return false
  const before = text.slice(0, note.index)
  if (personalStance(outsideQuotes(before))) return false
  return QUOTES.some(([open, close]) => {
    const from = before.indexOf(open)
    return from >= 0 && before.lastIndexOf(close) > from + open.length
  })
}

function reportedRanges(text) {
  const ranges = []
  const addressedQuotes = new Set()
  for (const m of text.matchAll(/`{3}[\s\S]*?`{3}|`[^`\n]+`|^[ \t]*>[^\n]*/gmu)) ranges.push([m.index,m.index+m[0].length])
  let clauseStart = -1, clauseEnd = -1
  const addUntilClauseEnd = (from, addressed=false) => {
    // 同一分句中的连续转述只需扫描一次，不拼入后面的本人表态。
    if (from>=clauseStart && from<=clauseEnd) return
    clauseStart = from
    const end = text.slice(from).search(/[，,。！？!?；;\n]|(?:可是|但(?:是)?|而|可)我/u)
    clauseEnd = end < 0 ? text.length : from + end
    ranges.push([from,clauseEnd,addressed])
  }

  for (const m of text.matchAll(/(?:翻译|改写|转述|复述|朗读|翻成|概括)(?:以下|这段|下面的)?(?:文字|文本|句子|内容|原话)?[：:]/gu)) addUntilClauseEnd(m.index+m[0].length)

  for (const m of text.matchAll(/(?:^|[。！？!?\n])([^。！？!?\n]{1,120})[，,]\s*这(?:句|些)?是(?:他|她|别人|同学|朋友)的原话/gu)) {
    ranges.push([m.index,m.index+m[0].length])
  }

  // 第三方转述只屏蔽当前分句，保留转折后的本人感受。
  REPORTER.lastIndex = 0
  for (const reporter of text.matchAll(REPORTER)) {
    const start = reporter.index + reporter[0].length
    const tail = text.slice(start, Math.min(text.length, start + 12))
    const verb = REPORT_VERB.exec(tail)
    // “我跟她说”只换了收话人。我的感受仍是我的，对她的表态却不是对鲢汐的。
    const prefix=text.slice(Math.max(0,reporter.index-6),reporter.index)
    const told=/我(?:刚刚?|刚才|之前)?告诉了?$/u.test(prefix)
    if (told || (verb && /我(?:刚刚?|刚才|之前)?(?:对|向|跟)$/u.test(prefix))) {
      const header=told ? 0 : verb[0].length
      const from=start+header+/^[ \t　]*[，,：:]?[ \t　]*/u.exec(tail.slice(header))[0].length
      addUntilClauseEnd(from,true)
      addressedQuotes.add(from)
      continue
    }
    if (/^(?:刚才|之前)?(?:夸|称赞|表扬)/u.test(tail)) addUntilClauseEnd(start)
    else if (verb) addUntilClauseEnd(start + verb.index + verb[0].length)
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
      const attributed = /(?:他|她|他们|她们|你|用户|对方|朋友|同事|同学|闺蜜|室友|老板|家人|对象|妈妈?|爸爸?|老师|妹妹|姐姐|哥哥|弟弟|有人).{0,9}(?:说过?|写道|表示|觉得|提到|告诉我|问我|吐槽|抱怨|转告你|发来.{0,5})[：:，,\s]*$/u.test(before)
      const cited = /(?:原话|台词|引用|转述|复述|示例|例句|举例|翻译|文案|提示|日志|报错|显示|模板|按钮|写着|写道|发来|留言|转发|摘录|解释|替换|改成|改为|设为|设置为|断行|排版|换行|字号|选项|默认表情)/u.test(before+after)
        || /(?:这句话|这个词|是什么意思|怎么说|怎么翻|是玩笑|是说笑|开个玩笑|别当真)/u.test(after)
      const own=/(?:^|[，。！？])我(?:刚刚?|刚才|之前)?(?:对|向|跟)你说[，,：:\s]*$/u.test(before)
      if (addressedQuotes.has(from) && !cited) ranges.push([from,to+close.length,true])
      else if ((!own && attributed) || cited || /(?:没有|没|不是|并非)说[：:\s]*$/u.test(before)) ranges.push([from,to+close.length])
      cursor = to + close.length
    }
  }
  return ranges
}

// 保留分句边界，避免把转述中的第一人称或问题当成本人的新表态。
export function withoutReports(text) {
  const ranges=reportedRanges(text)
  if (!ranges.length) return text
  const own=text.split('')
  for (const [from,to] of ranges) own.fill('。',from,to)
  return own.join('')
}

function isNegated(text, start) {
  // 只在当前分句识别否定，允许中间带“说”“承认”等动词。
  const before = text.slice(Math.max(0, start - 12), start).split(/[，。！？!?；;\n]/u).at(-1)
  if (/(?:没(?:有)?|不是|并非)(?:说|讲)?(?:我(?:自己)?(?:很|有点|在)?|在)$/u.test(before)) return true
  if (/(?:并不|不再|没有|谈不上|未曾|并非|没|不)(?:感到|觉得|有多|那么|任何|这么|真的|特别|很|再){0,3}(?:因此而?|(?:因?为)[^，,。]{1,9})?$/u.test(before)) return true
  return /(?:不|没|没有|并不|未|从不|绝不)(?:是|太|怎么|那么|很|特别|有点|再|至于|说|讲|表达|表示|承认|觉得|认为|算|算是|要|会|想)*$|(?<![特分告离区辞])别(?:太|再|那么)?$/u.test(before)
}

function isNegatedApology(text, start, end) {
  const before = text.slice(Math.max(0, start - 24), start)
    .split(/[，。！？!?；;\n]/u).at(-1)
    .replace(/[\s“”‘’「」『』"':：]/gu, '')
  if (/(?:不是|没有|没)(?:在|想|要)?(?:向你|跟你|给你)?$/u.test(before)) return true
  const after = text.slice(end,end+14)
  if (/^了?[，,、\s]*(?:行了吧|还不行吗|满意了吧|总行了吧)/u.test(after)) return true
  return /(?:没(?:有)?|不(?:想|用)?|并不|未)[^，。！？!?；;\n]{0,12}(?:说|讲|表达|承认|道歉)$/u.test(before)
}

function isQuestionAboutYou(text, start, end) {
  const left = text.slice(Math.max(0,start-40), start)
  const boundary = Math.max(...['，', '。', '！', '？', '!', '?', '；', ';', '\n', '：', ':'].map((c) => left.lastIndexOf(c)))
  const before = left.slice(boundary + 1).replace(/^[\s“‘「『"']+/u, '')
  const after = (text.slice(end,end+32).split(/[，。！？!?；;\n]/u)[0] || '').replace(/[\s”’」』"']/gu, '')
  const asksAboutYou = /^你(?:现在|最近|是不是|是否|有点|很|也|怎么|为什么|到底|真的?)*$/u.test(before)
  return asksAboutYou && (/[？?]$/u.test(after) || /[吗呢]$/u.test(after))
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
    re: /对不起|抱歉|不好意思|(?:向|跟|给)你道个?歉|道个歉|我错了|(?:刚才|刚刚)?我?(?:说话|话)(?:太)?重了|是我不对|怪我/g,
    her: { 感激: 0.1, 喜: 0.08 }, user: { 内疚: 0.4 } },
  { id: 'wrong', corrected: true, label: '被指出弄错',
    re: /你(?:真的|好像|的确|确实|刚才|又)?(?:把(?<target>[^，。！？!?\n]{1,12}))?(?:弄错|搞错|说错|记错|写错|听错|想错|理解错|算错)了?|你错了|不是这样|不对(?:啊|吧|呀)?[，。！!]|搞错了/g,
    her: { 羞愧: 0.15 }, user: {} },
  { id: 'reproach', label: '被说不在乎', nuances: ['sulking'],
    re: /(?:是不是|你)(?:真的)?不(?:爱|喜欢|在乎|关心|想理|理)我/g,
    her: { 内疚: 0.15, 忧: 0.1 }, user: { 悲: 0.4 } },
  { id: 'insult', label: '被骂', nuances: ['furious'],
    re: /^\s*你(?:真是|就是|是|这个|真|太)?(?:一?个)?(?:废物|蠢货|垃圾|混蛋|没用的东西|没用|蠢)[啊了]*(?=[。！!.\s]*$)|你(?:真|太|好)?(?:烦|笨|蠢|差劲|讨厌|废物|没用(?=了|啊|[，。！!,\s]|$))|讨厌你|(?<![回翻摇打圆水])滚(?![动筒烫雪球石落屏])|闭嘴|烦死你|对你(?:真|真的|很|太)?失望/g,
    her: { 悲: 0.15, 怒: 0.15 }, user: { 怒: 0.5 } },
  { id: 'praise', label: '被夸',
    re: /你表现得(?:真|挺|很|太|特别|非常)?好(?=[呀啊呢啦哦了。！，,\s]|$)|你(?:表现得|真是|真的|确实|实在|可|真|太|很|好|挺|特别|非常){0,4}(?:厉害|棒|牛|聪明|可爱|贴心|温柔|靠谱|细心|周到|出色|给力)|你(?:这次|这回)?[^，,。！？]{0,10}(?:得|又)[^。！？]{0,9}[，,](?:太|真|很)(?:棒|厉害|赞)|你不仅[^，,。！？]{1,12}[，,]还(?:非常|特别|很)?(?:贴心|细心|周到|温柔)|(?:你|(?<![\p{L}\p{N}]))(?:干|做)得(?:真|太|很|特别|非常)?(?:好|棒|出色|漂亮)[了呀啊呢啦哦]?(?=$|[，。！!,；;～~\s])|夸你|你最好(?:了|呀|啊|呢)?(?=$|[，。！？!?；;\s])/gu,
    her: { 自豪: 0.15, 喜: 0.1 }, user: { 喜: 0.4 } },
  { id: 'thanks', label: '被感谢',
    re: /谢谢|感谢|多亏|幸好有你|辛苦(?:了|啦)/g,
    her: { 感激: 0.2, 喜: 0.1 }, user: {} },
  { id: 'appeal', subject: true,
    re: /(?:想要|我需要|给我|求)(?:一?个|你的)?(?:拥抱|抱抱)(?!你)|(?:能不能|能|可以|想让你|请你|希望你)(?:先)?(?:陪陪?我|听我说|听我讲|抱抱我)|听我(?:说|讲)(?:完|就好)/gu,
    her: {}, user: {} },
  { id: 'their-jealousy', subject: true,
    re: /我(?:自己|其实|也|真的|有点|有些|很|会|在){0,4}(?:吃醋|嫉妒)(?!吗|么|的例子)/gu,
    her: { 忧: 0.08 }, user: { 忧: 0.35 } },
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
    re: /不开心|不高兴|难过|难受|伤心|失落|委屈|失望|哭|痛苦|崩溃|心碎|心累|心里(?:还是|有点|一直)?发堵|绝望|失恋|郁闷|低落|想死|去世/g,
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
    re: /晚安|困了|想睡|睡觉|睡了|睡不着|(?<!积|连|拖|劳|受|心)累(?!计|积|加|赘|乘|进)|休息|歇会/g,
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
 * @param {Array<{index:number,text:string,target?:string,subject?:boolean,label?:string}>} hits 命中的触发，按出现顺序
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
  // “你把我的要求记错了”中的对象仍是主题，不能从邻句捡起他人的评价。
  if (hit?.target) return toHerView(cleanClause(hit.target)).slice(0, ABOUT_MAX)
  let idx = 0
  if (hit) {
    const i = clauses.findIndex((c) => hit.index >= c.from && hit.index < c.to)
    if (i >= 0) idx = i
  }
  const topicOf = (c) => {
    let t = c.text
    const parts=[]
    let start=0
    for (const h of hits.filter(x=>x.index>=c.from && x.index<c.to).sort((a,b)=>a.index-b.index)) {
      const index=h.index-c.from
      parts.push(t.slice(start,index))
      start=index+h.text.length
    }
    t=parts.join('')+t.slice(start)
    if (hit && hit.subject) t = t.replace(/^\s*我(?!们)/, '')
    t = cleanClause(t)
    return t.length >= 2 && !DEMONSTRATIVE.test(t) ? t : ''
  }
  for (const i of [idx, idx - 1, idx + 1]) {
    if (i < 0 || i >= clauses.length) continue
    if (i !== idx && hit?.id === 'wrong' && outsideQuotes(clauses[i].text) !== clauses[i].text) continue
    const t = topicOf(clauses[i])
    if (t) return toHerView(t).slice(0, ABOUT_MAX)
  }
  if (hit && hit.label) return hit.label
  const whole = cleanClause(clauses[idx].text)
  return toHerView(whole || cleanClause(raw)).slice(0, ABOUT_MAX)
}

// 转述不等于本人表态。判定前先分开转述者、引文和引号外的个人意见。
const QUOTED = /“[^”]{1,400}”|「[^」]{1,400}」|『[^』]{1,400}』|‘[^’]{1,400}’|"[^"]{1,400}"/gu
const outsideQuotes = text => text.replace(QUOTED, '')
export const ownClauses = text => withoutReports(text).replace(QUOTED,'。')
const personalStance = text => /我(?:很|也|却|自己|真|好|太|十分|并不|不|没|想|觉得|认为|挺|倒|才|其实|的(?:看法|要求|问题)|同意|反对|喜欢|由衷)|不同意|不是我的|并不是|没有在|真心|对不起|抱歉|谢谢|失望|难过|伤心|生气|其实|但是|不过我|感谢|感激|辛苦|多亏|没关系|别自责|别难过|承认|认错|补救|道歉|愿意再试|(?:说|记|听|搞|弄|写)错了/u.test(text)
const PRAISE = /(?:靠谱|可靠|靠得住|放心|贴心|用心|细心|省心|省事|准时|周到|周全|机灵|高效|效率|仔细|专业|利落|严谨|合适|尊重|守信|保密|帮手|能干|能耐|本事|了不起|厉害|给力|漂亮|听话|体贴|巴适|犀利|得劲|叻|巴闭|好样的|不愧是)|(?:真|太|很|好|挺|蛮|怪|忒|够|咁|几|幾)(?:有|会|懂|能|好|行|棒|牛|强|快|准|稳|可以|不错)|(?:做|干|办|处理)得.{0,4}(?:好|棒|漂亮|妙)/u
const EVALUATION = /(?:真|确实|挺|好|蛮|太|怪|够|幾|得很|名不虚传|不愧|了不起)/u
const NEGATIVE = /[?？]|如果|假如|要是|别人|他说|她说|不是反话|真诚|发自内心|不(?!错|赖|愧)|没有|糟|笨|差劲|垃圾|讨厌|烦|生气|失望|无语|作品|照片|画的|写的/u
function directPraise(text, judged) {
  if (/幸好|还好|好在|感谢|口误|我(?:自己|刚才|之前|前面)?(?:说|记|讲|弄|搞)(?:反|错)|我没说清/u.test(text)) return false
  if (text.length > 38 || personalStance(text) || NEGATIVE.test(text)) return false
  const self = /[你您]|鲢汐/u.test(text)
  const start = text.replace(/^[哎哟呀啊哈呵嗯哦唔嚯，,。！!…\s]*/u, '')
  if (!self && !/^(?:这(?:也|事|次|下|回|活|操作|效率|安排|效果)|(?:干|办|整|弄|搞|做|处理|安排)得|真|还真|可真|挺|蛮|怪|太|好|很|非常|果然|不愧|厉害|漂亮)/u.test(start)) return false
  const positive = judged?.feelings
  const warm = positive && Math.max(positive.喜 || 0,positive.感激 || 0,positive.自豪 || 0) >= .2
  return PRAISE.test(text) || (EVALUATION.test(text) && (warm || /(?:你|您|得|办事|这次).{0,8}(?:可真|还真|真系|是真|挺有|真有|真够)/u.test(text)))
}

// 顺序很重要。“没做成，后来补好了”和“本来做对了，后来改错了”不能按同一个词下结论。
const MISSTEP = /迟到|晚了|超时|耽误|错过|来不及|弄丢|忘了|忘记|漏[了掉发看记]|搞砸|出错|失误|失约|失败|误删|丢失|作废|损坏|泄露|泄密|[弄搞记写发算寄填改听认看传订说选放报排抄点调摆拿][错反乱]|[打弄摔拆][坏碎]|(?:没(?:有)?|未)(?:能|按|做到|注意|看到|赶上|来得及|保存|成功|遵守|守住|开始|完成)/u
const DAMAGE = /(?:看|读|听|用|打|分|进|约)不(?:到|清|了|开|去)|(?:根本|再也|都)(?:不能|没法|无法|.{1,4}不了)|(?:害|让).{0,8}(?:等|重来|重做|没机会|赶不上|被拦)|只能.{0,6}重来/u
const NOT_HAPPENED = /(?:险些|差点|差一点|好在没|幸亏没|避免了|防止了)|(?:没有|并未|从未|没|未曾|避免|防止)(?:再|出现|不小心)?(?:出错|犯错|弄错|搞错|忘|漏|迟到|改|动|发|告诉|删|错过|泄露|耽误)/u
const RESTORED = /(?:改回|换回|找回|还原|挽回|补齐|补上|修复|修好|恢复|修正|纠正|改正|撤回|改好|解决|补发)(?:来|了|完|好|并|成功|正常|到|正确|$)/u
const SHARED = /公布|公开|宣布|群发|转发|透露|泄露|说出|通知|发(?:到|给|出)|告诉(?:了)?(?:大家|所有|全|别人)|剧透/u

function violated(request, part) {
  if (!request || /改主意|现在可以|取消限制|不用保密/u.test(request)) return false
  const privateOnly = /私发|私下|单独|只(?:是)?(?:发)?给你|仅你可见|未公开|告诉了?你一个人/u.test(part)
  if (!privateOnly && /(?:保密|保守秘密|保留惊喜)/u.test(request) && SHARED.test(part)) return true
  // 否定约束优先比较相同的动作，再看表述不同、后果相同的公开与覆盖操作。
  for (const m of request.matchAll(/(?:别|不要|请勿|不许|不能|禁止|不准|先不|不可以|不用再)([^，。！？；;\n]{1,40})/gu)) {
    const ban = m[1].replace(/^(?:提前|主动|随便|直接|擅自|再|去|给我|帮我)+/u,'')
      .replace(/[了啊哦呀啦]+$/u,'').replace(/[我你]的/gu,'')
    const actual = part.replace(/[了过]/gu,'').replace(/[我你]的/gu,'')
    const topic=/^(?:提起?|说|讲)(?:我|你)?(.{2,16}?)(?:这件事|的事)?$/u.exec(ban)
    if (topic && !privateOnly && SHARED.test(part) && actual.includes(topic[1]) &&
        !/(?:没|未|不)(?:有|会|曾)?(?:说|提|讲|透露|公开|告诉)/u.test(part)) return true
    if (ban.length >= 2 && actual.includes(ban)) return true
    // 时间、地点、选项等常带“定在、写的是、改成”等不同补语，不能只比较动词。
    const target = /^(定|设|约|选|订|买|安排|写|填|改|换|放|用|坐)(?:成|为|在|到)?(.{2,12})$/u.exec(ban)
    if (target && (actual.includes(target[1]) || (/^[定设]$/u.test(target[1]) && /[定设]/u.test(actual)))) {
      const value = target[2].replace(/的$/u,'')
      const at = actual.indexOf(value)
      const numeral = /[零一二两三四五六七八九十百0-9]/u
      if (at !== -1 && !(at > 0 && numeral.test(value[0]) && numeral.test(actual[at-1]))) return true
    }
    const secret = /^(?:透露|剧透|告诉我|说|揭晓)(.{1,12})(?:是谁|是什么|叫什么)$/u.exec(ban)
    if (secret && actual.includes(secret[1]) && /(?:是|叫)(?!谁|什么)/u.test(actual) && !/不说|不告诉/u.test(actual)) return true
    // “不要覆盖底稿”和“把底稿覆盖了”有同一动作和对象，不能只按字序判断。
    const operation = /^(删除|删掉|删|改动|修改|改|覆盖|清空|替换|重写|打开|关闭|拆开|拆封|发布|公开)(.+)$/u.exec(ban)
    if (operation && part.includes(operation[2]+operation[1])) return true
    const destination = /(?:交给|放到|送给|交到|传给|发给)(.{1,12})$/u.exec(ban)
    if (destination && part.replace(/了/gu,'').includes(destination[0])) return true
    if (/告诉.{0,6}人/u.test(ban) && /告诉/u.test(part)) return true
    if (!privateOnly && SHARED.test(ban) && SHARED.test(part)) return true
    if (/^(?:删|删除|清空|改|改动|修改|动|覆盖|替换|重写)$/u.test(ban) && part.includes(ban)) return true
  }
  return false
}

function replyOutcome(request, reply) {
  if (/[?？]|假如|如果|要是|万一|举例|比如/u.test(reply)) return null
  // 沿用技能回测的倾听规则，只有明确拒绝建议时才用它判断回应是否偏离。
  if (/(?:只想|只要|只需).{0,10}听|(?:别|不要|不用|不想).{0,8}(?:教我|建议|分析|讲道理)/u.test(request)
      && policyIssues(reply,request).includes('listen-first')) return 'irony'
  let outcome = null
  for (const part of outsideQuotes(reply).split(/[，,。！!；;\n]|但是|但|后来|结果|然而|不过|却/u)) {
    if (!part || /(?:将会|打算|准备|我会|我想|我可以|要不要|你(?:曾|刚才)?[说让])/u.test(part)) continue
    if (/(?:他|她|对方|同事|朋友|客户|别人|旁边的人|他们)(?:已经|刚刚?|不小心|又|把|弄|[搞记发传改]错|忘|漏|说)/u.test(part)) continue
    if (NOT_HAPPENED.test(part) || /(?:原件|原文|原文件).{0,5}(?:还在|没动|保留)/u.test(part)) {
      outcome = 'praise'
      continue
    }
    const fixed = RESTORED.exec(part)
    if (fixed && !/没|未|不能|无法|还要|再去/u.test(part.slice(0,fixed.index))
        && !MISSTEP.test(part.slice(fixed.index))) {
      outcome = 'praise'
      continue
    }
    if (MISSTEP.test(part) || DAMAGE.test(part) || /(?:擅自|未经.{0,6}(?:同意|许可|允许)|没等.{0,12}就|没有征得.{0,6}同意)/u.test(part)
        || /(?:免费|不收.{0,3}费).{0,8}(?:成|为)了?(?:收费|付费)|(?:不公开|私密).{0,8}(?:改|设)成了?公开/u.test(part)) {
      outcome = 'irony'
      continue
    }
    if (!outcome && /按约定|按要求|照你说的/u.test(part)) outcome = 'praise'
    if (/没|未|别|不要|不会|不再|不必/u.test(part)) continue
    const done = /已|了|完毕|完成|成功|刚刚?|按时|如约|的是|就是|(?:我|已经)把.{1,15}交给/u.test(part)
    if (done && violated(request, part)) outcome = 'irony'
    else if (!outcome && (/(?:整理|统一|排|做|办|改|写|送|备|放|收)好|吻合|顺利|恰好|正好|一致|对齐|找到了|一目了然|准确无误|有效|保管着|能直接|按约定/u.test(part) ||
        (done && /成功|搞定|完成|按时|准时|如约|按你|保留|送到|提醒|写明|妥当|确认|交给|留空|换成|复核|上车/u.test(part)))) outcome = 'praise'
  }
  return outcome
}

export function contextualPraise(text, context, judged) {
  if (typeof text !== 'string' || text.length>96 || judged?.corrected) return null
  const outside = outsideQuotes(text)
  if (outside !== text) {
    if (personalStance(outside) || PRAISE.test(outside) || !PRAISE.test(text)
        || !/(?:对.{1,8})?(?:说|讲|夸|评|称赞|喊|写|赞)|台词|引文|原话|转述|引用/u.test(outside)) return null
    if (/(?:对|向|跟)你说/u.test(outside) && appraiseText(text).signals?.includes('praise')) return null
    const plain = appraiseText(outside)
    if (plain.corrected || plain.nuances.length || Object.keys(plain.feelings).length || Object.keys(plain.userFeels).length) return null
    return { ...plain, feedback:'reported' }
  }
  if (!directPraise(withoutReports(text), judged)) return null
  const last = context?.at(-1)
  const prior = context?.at(-2)
  const request = prior?.who === '对方' ? prior.text : ''
  const outcome = last?.who === '我' && typeof last.text === 'string' ? replyOutcome(request, last.text.slice(0,200)) : null
  if (outcome === 'irony') {
    // 只承认自己可能没有做好，不替对方判定愤怒，也不把反话登记成事实纠正。
    const reaction = normalizeJudged({feelings:{内疚:.22,忧:.1}, about:'我可能没有做到', cues:judged?.cues})
    return { ...reaction, source:'rules', feedback:'irony', soothing:false }
  }
  if (!judged && outcome === 'praise') {
    return { ...appraiseText(text), feedback:'praise', feelings:{自豪:.2,喜:.15}, about:'我帮上忙了' }
  }
  return null
}

// 只收起本人明确说已缓过来的那一段。后续仍有顾虑、请求或其他感受时保留原句。
const earlierFeeling=/^\s*(?:(?:我)?(?:昨天|昨晚|刚才|刚刚|先前|之前|本来|当时)(?:我)?|我)(?:心里|自己|真的?|很|挺|有点|非常|特别){0,3}(?:难过|难受|伤心|委屈|焦虑|紧张|担心|害怕|失落|生气)(?:的|了)?[，,。；;]\s*/u
const recovered=/^(?:但是?|不过|可是|可)?(?:我)?(?:现在|这会儿|已经|终于|总算)(?:我|已经|真的|心里|完全){0,3}(?:好多|好些|缓过来|缓过劲|没事|好了)(?:了|啦|啊|呀){0,2}(?=$|[，,。！!；;])/u
export function presentSpeech(text) {
  // 当事人明确好转并主动转向新话题时，保留新话题中的真实感受。
  const switchTopic=/(?:^|[，,。])(?:我|现在|已经|心里|感觉){0,3}(?:松快|轻松|舒服|好受)多了[，,。](?=聊聊|说说|换个话题|聊点)/u.exec(text)
  if (switchTopic) return text.slice(switchTopic.index+switchTopic[0].length)
  if (/好[多些了]|缓过|没事/u.test(text)) {
    const earlier=earlierFeeling.exec(text)
    const rest=earlier ? text.slice(earlier[0].length) : text
    const settled=recovered.exec(rest)
    if ((earlier || settled) && /才怪|个鬼|逞强|反话|骗你|装的|假的|开玩笑/u.test(rest)) return text
    if (settled) return rest.slice(settled[0].length)
  }
  const change=/(?:前天|昨天|上周|前几天|上一句|上一条|原先|本来|刚才|刚刚|先前|之前|以前|起初|一开始|方才|刚刚?还)[^。！？!?\n]{0,64}?[，,。；;]\s*(?:但是?|可是|可|不过|而)?(?:我)?(?:现在|如今|这会儿|此刻|眼下|其实|只是|应该是|已经|好多了)/u.exec(text)
  if (!change) return text
  const first=change[0].split(/[，,。；;]/u)[0]
  if (!/难过|难受|生气|崩溃|开心|担心|紧张|害怕|伤心|焦虑|恐惧|失落|不安|委屈|愤怒|说反|口误|好累/u.test(first)) return text
  const after=text.slice(change.index+change[0].length)
  if (/^(?:他|她|如果|要是|假如|(?:我|也|依然|仍然|还是|还|并){0,3}没(?:有)?(?:缓过|好|放下|走出来|恢复))/u.test(after)) return text
  return text.slice(0,change.index)+text.slice(change.index+first.length)
}

function mention(id,word,left,right) {
  const pre=left.split(/[，,。！？!?；;\n]/u).at(-1)
  const post=right.split(/[，,。！？!?；;\n]/u)[0]
  if (id==='apology' && word.includes('道')) {
    if (word==='道个歉' && /(?:向|跟|给)[\p{L}]{1,8}$/u.test(pre)) return true
    if (/^(?:了?[吗呢？?]|就|才|的(?:话|人))/u.test(right) || /(?:叫|让|要|劝|请)我$/u.test(pre)) return true
    if (/(?:代替|替|代表)(?:他|她|朋友|同事|同学)们?$/u.test(pre)) return true
    if (/(?:你|他|她|朋友|同事|同学)(?:想|要|打算|准备|应该|愿意|会|先|认真|也|再){1,3}$/u.test(pre)) return true
  }
  if (id==='sad' && word==='委屈' && /(?:你|您|他|她|朋友|同事|同学)(?:也|真是|又)?受了?(?:点|些|不少|很多)?$/u.test(pre)) return true
  if (id==='worry' && word==='担心' && /(?:不用|不必|无需|不需要|别|不要)(?:你|再|太|一直|总是|为我|替我){0,3}$/u.test(pre)) return true
  if (id==='praise' && (/(?:没(?:有)?在|并非|不是在|到时|然后|以后|再|我就|我才|才会|就会)$/u.test(pre) || /^(?:才怪|不太可能)/u.test(post))) return true
  if (['jealous','possessive','affection','appeal','insult','praise','thanks','comfort','apology'].includes(id) &&
      /^(?:效果|开关|按钮|标签|动效|表情包|模式|图标|设置|模板|文案|这[个两三四]字|这个词)/u.test(post)) return true
  if (/(?:如果|假如|假设|要是|只要|除非|倘若|万一|比如)[^，,。]{0,16}$/u.test(pre)) return true
  if (!pre.includes('我') && /^的(?:人)?(?:(?:并)?不是我|是(?:他|她|别人|(?:我的?)?(?:朋友|同事|同学)))$/u.test(post)) return true
  if (/(?:你|他|她|同事|朋友|同学|老师|妹妹|姐姐|哥哥|弟弟|我[爸妈哥姐弟妹])(?:刚才|现在|最近|真的?|好|非常|很|挺|也|在|有点|太|特别|因为[^我你他她]{1,7}){0,5}$/u.test(pre)
      && !/我(?:替|为)/u.test(pre) && !['wrong','reproach','jealous','possessive'].includes(id)) return true
  if (/^(?:吗|了?吗|过吗|了没有|了没|了吗|呢|了嘛|了么)/u.test(post) &&
      /^(?:goodnews|praise|jealous|possessive|affection)$/u.test(id)) return true
  if (/(?:你会|你是不是|你有没有|你是否|你也会|你怎么会|你喜欢|你要|是指)$/u.test(pre) &&
      /^(?:jealous|affection|possessive|angry|sad|worry|fear)$/u.test(id)) return true
  if (id==='sad' && /不开心|不高兴/u.test(word) && /(?:并|谈不上|不是)$/u.test(pre)) return true
  if (id==='sad' && word==='崩溃' && !/我(?:也|都|真|快|要|很|已经|有点)*$/u.test(pre) &&
      /服务|进程|系统|应用|程序|软件|网站|数据库|网页|接口|客户端|浏览器|插件|引擎|内存|线程|日志|代码|测试|次数|崩溃栈|闪退|报错/u.test(pre+word+post)) return true
  if (id==='wrong' && /不对|搞错了/u.test(word) &&
      /(?:接口|状态码|地址|参数|代码|文件|格式|颜色|数字|路径|时间|配置|结果|版本|数据|我|他|她)(?:自己|刚才|之前)?$/u.test(pre)) return true
  if (id==='insult') {
    if (word==='滚' && (/(?:往[上下]|页面|界面|列表|鼠标|屏幕|往下|向上|向下)$/u.test(pre) || /^(?:到|一[下点]|轮|轴|条)/u.test(post))) return true
    if (/你没用/u.test(word) && (/(?:版本|代码|功能|文件|工具|这个|那个)/u.test(pre) || /^(?:过|了吧|吧|吗|上)/u.test(post))) return true
  }
  if (id==='affection') {
    if (/^(?:爱你|喜欢你|想你)/u.test(word) &&
        /^\s*(?:的|刚才|(?:刚|上次|昨天|之前)(?:写|给|做|画)|写|做|给|画|设计|提供|推荐|说|帮|替|把|去|先|再|来|能|可以|查|处理|看|用|这种|这样)/u.test(right)) return true
    if (/抱抱|亲亲/u.test(word) && !/^你/u.test(post) && /(?:想要?|需要|求|给我)(?:一?个|你)?$/u.test(pre)) return true
  }
  if (id==='goodnews' && (/(?:是否|有没有|为什么|怎么|能不能)/u.test(pre) ||
      /接口|查询|响应|请求|函数|变量|缓存|进程/u.test(pre) && /拿到了|通过了/u.test(word))) return true
  return false
}

// ---------- 规则版判断 ----------

/**
 * 规则版：从文字里读出感受。没读出任何东西就是「没带来感受」（和原版没接模型时一样）。
 * @param {string} text 用户这句话
 * @returns {object} judged 形状
 */
export function appraiseText(text) {
  const original = String(text ?? '')
  const raw = presentSpeech(original)
  const reported = reportedRanges(raw)
  const joke=/(?<!不(?:是|在))开(?:个|个小)?玩笑|逗你(?:玩|的)|别当真|不要当真|说笑的/u.test(outsideQuotes(raw)) && !/没开玩笑|不是开玩笑|没在开玩笑/u.test(raw)
  const selfCorrection=/(?:是我|我自己|我)(?:刚才|之前|前面)?(?:说反|说错|搞错|弄错|记错|写错|理解错|口误)/u.test(raw)
  // 称赞和明确违背保密要求出现在同一句时，不单凭前半句认定夸奖或愤怒。
  const disclosure=raw.length<=120 && PRAISE.test(raw) &&
    /[你您][^。！？!?\n]{0,28}(?:别|不要|不许)(?:再)?(?:提|说|讲|透露|公开)[^。！？!?\n]{0,16}(?:却|倒|还是|结果|反而)([^。！？!?\n]+)/u.exec(outsideQuotes(withoutReports(raw)))
  const contradicted=!!disclosure && SHARED.test(disclosure[1]) && !/没|不曾|未曾|幸好|差点/u.test(disclosure[1])
  const sarcastic=contradicted || (/才怪|说的是反话|在说反话/u.test(raw) && !/不是(?:说|在说)?反话/u.test(raw))
  let constrained = original!==raw || contradicted || reported.some(([from,to,addressed])=>!addressed || /[你您]/u.test(raw.slice(from,to)))
  const feelings = {}
  const userFeels = {}
  const taken = new Uint8Array(raw.length)
  // 3 为对第三人说的话，1 为引用，2 为已处理的词。引用优先。
  for (const [start,end,addressed] of reported) if (addressed) taken.fill(3,start,end)
  for (const [start,end,addressed] of reported) if (!addressed) taken.fill(1,start,end)
  let corrected = false
  const hits = []              // 有效触发（用来取 about）
  const whys = []
  const rawNuances = []

  for (const rule of RULES) {
    rule.re.lastIndex = 0
    for (const m of raw.matchAll(rule.re)) {
      const from = m.index
      const to = from + m[0].length
      if (taken.subarray(from,to).includes(2)) continue
      if (taken[from]===1 || taken[to-1]===1 ||
          (taken[from]===3 && (!rule.subject || rule.id==='appeal')) ||
          mention(rule.id,m[0],raw.slice(Math.max(0,from-30),from),raw.slice(to,to+30)) ||
          (joke && ['insult','jealous','possessive','reproach'].includes(rule.id)) ||
          (selfCorrection && rule.id==='wrong' && !m[0].startsWith('你')) ||
          ((sarcastic || (joke && /^是(?:说笑|开玩笑)/u.test(raw.slice(to)))) && rule.id==='praise')) {
        constrained=true
        taken.fill(2,from,to)
        continue
      }
      if (rule.id === 'apology' && isNegatedApology(raw, from, to)) { constrained=true; continue }
      if ((rule.subject && isQuestionAboutYou(raw, from, to)) || (!rule.noNeg && isNegated(raw, from))) {
        constrained=true
        continue
      }
      taken.fill(2,from,to)
      const k = degree(raw, from, to)
      for (const [n, x] of Object.entries(rule.her)) feelings[n] = round3(Math.min(CAP, Math.max(feelings[n] || 0, x * k)))
      for (const [n, x] of Object.entries(rule.user)) userFeels[n] = round3(clamp01(Math.max(userFeels[n] || 0, x * Math.min(k, 1.3))))
      if (rule.corrected) corrected = true
      if (rule.nuances) rawNuances.push(...rule.nuances)
      else if (rule.id === 'goodnews' && (/考上|录取|升职|加薪|中奖|太棒了/u.test(m[0]) || /[!！]{2,}/.test(raw))) {
        rawNuances.push('excited')
      }
      hits.push({ id: rule.id, index: from, text: m[0], target: m.groups?.target, subject: !!rule.subject, label: rule.label })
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
    ...(contradicted && {feedback:'irony'}),
    ...(constrained && {constrained:true}),
    ...(hits.length && {signals:[...new Set(hits.map(hit=>hit.id))]}),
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
