// src/emotion/voice.js
// 说话方式的顺应（规格 2.2，对齐虚穹枢 voice.js + memory.js 的 listen / voicePrompt）。
//
// 一开始就像个人那样说话；然后跟着用户的说话方式、和用户熟起来的程度慢慢变。
// 这里只有规则：从用户的话里**量**出来的是事实，往哪边靠、靠多少由熟悉程度决定，不规定它最后变成什么腔调。
// 熟悉程度（亲近度）本来就在 psyche 里（聊过的日子、来回），这里不重复算，用的时候传进来。
//
// 对原版有三处有依据的调整（都有测试）：
//   1. 标记更不容易误判：原版 `我去` / `操` / `靠` 会把「我去吃饭」「操作」「靠谱」当粗口，
//      一个爱说「我去吃饭了」的用户会被记成「会说粗口」
//   2. 单条消息的长度封顶（LENGTH_CAP）：贴一大段代码不该把「用户话多长」的平均拉飞
//   3. 聊得太少不下结论（MIN_TURNS）：原版第一句话就当真平均，一句「好」就成了「话很短，常常就几个字」

import { closenessText } from './psyche.js'

/** 对齐原版 VOICE.rate：每条消息只往平均值挪一点，一句话改变不了多少。 */
export const VOICE_RATE = { rate: 0.1 }

/** 单条消息算长度时最多算这么多字。 */
export const LENGTH_CAP = 200

/** 至少听过几句，才敢说「用户说话是什么样」。 */
export const MIN_TURNS = 3

// 只调节表达分寸，不拿熟悉度换权限。留给对话层的是一句提示，关系数值不进入这条提示。
export function voiceGuidance({ closeness = 0, trust = .5 } = {}, { work = false, quiet = false } = {}) {
  if (work) return '先交代已核实的工作结果。措辞简明，不要学他的粗口。'
  if (quiet || trust < .45) return '尊重对方的距离，平和直接地回应当前问题。不要擅用昵称，不要学他的粗口。'
  if (closeness >= .4 && trust >= .55) return '可以顺着熟悉的说话节奏和长短自然回应，不要学他的粗口。'
  return '按这次对话的长短和语气自然回应，不要强行模仿，不要学他的粗口。'
}

/** 说话特征的标记（对齐原版 MARKERS，修了会误判的几个）。 */
export const MARKERS = {
  laugh: /哈哈|hhh|嘿嘿|嘻嘻|笑死|233|666|逗死我了/i,
  emoji: /\p{Extended_Pictographic}/u,
  exclaim: /[!！]/,
  tilde: /[~～]/,
  ellipsis: /…|\.\.\.|。。/,
  particle: /[吧呀啦嘛呢哦噢喔嘞咯]/,
  question: /[？?]/,
  polite: /请|麻烦|谢谢|您|劳驾|不好意思/,
  // 粗口：「我去」只有后面紧跟标点或句末（一声感叹）才算（「我去吃饭」不算）；「操」不算操作/操心/体操；「靠」只算「我靠」
  swear: /卧槽|我靠|妈的|尼玛|傻逼|煞笔|\b(?:tm|tmd|sb|wtf)\b|(?<![体早出会节])操(?![作心场练劳控盘持纵])|我去(?=[!！?？，,。~…]|\s*$)/i,
  english: /[a-z]{3,}/i,
}

const round3 = (v) => Math.round(v * 1000) / 1000

/** 一条消息里的说话特征：长度，和各种标记是 0 还是 1。 */
export function styleOf(text) {
  const clean = String(text || '').trim()
  const out = { length: Math.min(clean.length, LENGTH_CAP) }
  for (const [k, re] of Object.entries(MARKERS)) out[k] = re.test(clean) ? 1 : 0
  return out
}

/** 平均下来的特征翻成人话。只说明显的，不明显的不提。 */
export function describeStyle(avg) {
  if (!avg) return ''
  const parts = []
  const len = avg.length || 0
  parts.push(len < 12 ? '话很短，常常就几个字' : len < 30 ? '话不长，一两句' : len < 80 ? '一次说好几句' : '常常一大段')
  const often = (k, yes, rare) => {
    const v = avg[k] || 0
    if (v >= 0.4) parts.push(yes)
    else if (rare && v < 0.05) parts.push(rare)
  }
  often('laugh', '爱说“哈哈”之类的笑')
  often('emoji', '常用表情符号', '几乎不用表情')
  often('exclaim', '常用感叹号')
  often('tilde', '爱用“～”')
  often('ellipsis', '常用省略号')
  often('particle', '语气词多（吧、啦、嘛、呢……）')
  often('question', '常常在问问题')
  often('polite', '说话客气')
  often('swear', '会说点粗口')
  often('english', '中英混着说')
  return parts.join('，')
}

export function createVoice() {
  let avg = null     // 平均下来的说话特征（和 styleOf 同形）
  let turns = 0      // 听过用户几句（决定前几句按真平均算）

  /**
   * 听用户怎么说话：每句只往平均值挪一点；刚开始几句按真平均算（rate = max(0.1, 1/(n+1))）。
   * @returns {object|null} 平均下来的特征；空消息不算，返回 null
   */
  function listen(message) {
    const text = String(message ?? '').trim()
    if (!text) return null
    const st = styleOf(text)
    const rate = Math.max(VOICE_RATE.rate, 1 / (turns + 1))
    if (!avg) avg = {}
    for (const [k, x] of Object.entries(st)) {
      const cur = avg[k] ?? x
      avg[k] = round3(cur + rate * (x - cur))
    }
    turns++
    return { ...avg }
  }

  /** 用户说话的样子（人话）。聊得太少不下结论。 */
  function style() {
    if (!turns) return '还没怎么聊过，不知道'
    if (turns < MIN_TURNS) return '才聊了几句，还看不出对方怎么说话'
    return describeStyle(avg)
  }

  /**
   * 给模型的提示：和用户熟不熟、用户说话的样子、往哪边靠。
   * @param {number} closeness 亲近度 0~1（来自 psyche.closeness()）
   */
  function prompt(closeness = 0) {
    const c = Number.isFinite(Number(closeness)) ? Math.max(0, Math.min(1, Number(closeness))) : 0
    return `你和用户：${closenessText(c)}
用户说话的样子：${style()}
刚认识时自然大方就好，不用太拘谨端着；越熟越放松，自然地贴近用户的说话节奏、长短、语气词和分寸，不要一下子硬学，也不要学用户的粗口。`
  }

  function snapshot() {
    return { turns, avg: avg ? { ...avg } : null, style: style() }
  }

  function state() {
    return { avg: avg ? { ...avg } : null, turns }
  }

  /** 从快照恢复：只认已知的特征、数值必须有限；坏数据不动现有状态。 */
  function loadState(s) {
    if (!s || typeof s !== 'object') return false
    const t = Number(s.turns)
    if (!Number.isFinite(t) || t < 0) return false
    let next = null
    if (s.avg && typeof s.avg === 'object') {
      next = {}
      for (const k of ['length', ...Object.keys(MARKERS)]) {
        const v = Number(s.avg[k])
        if (s.avg[k] === undefined || s.avg[k] === null || !Number.isFinite(v)) continue
        next[k] = k === 'length' ? Math.max(0, Math.min(LENGTH_CAP, v)) : Math.max(0, Math.min(1, v))
      }
      if (!Object.keys(next).length) next = null
    }
    avg = next
    turns = next ? Math.floor(t) : 0
    return true
  }

  return { listen, style, prompt, snapshot, state, loadState }
}
