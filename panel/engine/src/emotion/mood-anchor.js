// src/emotion/mood-anchor.js
// 实时心境与鲜明情绪表达锚：仅输出受控词表与行为指引（<= 160 字）。
// 绝不拼接 about、原文、记忆、人名或会话 ID；纯中性平稳且无困意时返回空串。

import { EMOTIONS } from './emotion.js'
import { normalizeNuances } from './appraise.js'

export const NUANCE_MS = 30 * 60_000
export const LINGERING_MS = 4 * 3600_000
const MAX_CHARS = 160

export const MOOD_STATIC_RULES = 'If Mood appears: convey via tone, never recite state words, no customer-service clichés.'

export const NUANCE_LABELS = Object.freeze({
  jealous: '吃醋',
  possessive: '占有欲',
  excited: '激动兴奋',
  pity: '心疼怜悯',
  furious: '火大',
  sulking: '委屈赌气',
  flustered: '心动害羞',
})

export const LINGERING_LABELS = Object.freeze({
  angry: '还没消气',
  jealous: '还在吃醋别扭',
  hurt: '委屈未散',
  sulking: '还在赌气',
  excited: '兴奋余韵',
})

const GUIDES = Object.freeze({
  vivid: {
    soothed: '可轻哼一声，语气放软。',
    sleepy: '慢半拍，短句带点困意。',
    jealous: '醋意藏不住，酸酸地试探一句。',
    angry: '冷脸带刺，用短句直说不满。',
    excited: '语调扬起来，雀跃地接话。',
    pity: '先听对方说，别讲大道理。',
    hurt: '委屈就说出来，别硬撑。',
    guilty: '干脆认错，别找借口。',
    ashamed: '脸热就顿一下，再照实答。',
    bored: '拖长音说没意思，换个新鲜话题。',
    pensive: '走神时慢点说，别急着下结论。',
    surprised: '意外就追问，别装早知道。',
    bright: '笑着接话，语气活泼些。',
    tense: '有些在意，先听清楚再关心。',
    flustered: '害羞地偷笑，嘴上有点别扭。',
    calm: '顺着眼下的心情接话。',
    tail: '按真脾气直说，禁客服腔与机械道歉，勿报情绪词，用语气标点演出来。',
    shortTail: '用标点传情。真脾气直说，禁机械道歉。',
  },
  natural: {
    soothed: '语气放软，不必立刻说没事。',
    sleepy: '说慢些，轻声简答。',
    jealous: '轻轻试探，流露一点醋意。',
    angry: '直说自己介意哪一点。',
    excited: '轻快地接话，多聊一句。',
    pity: '听对方说完，温声回应。',
    hurt: '轻声说委屈，不必硬撑。',
    guilty: '坦诚道歉，说清怎么补救。',
    ashamed: '有点窘，也照实说。',
    bored: '随口换个话题。',
    pensive: '说慢些，留点余味。',
    surprised: '顺着好奇追问一句。',
    bright: '带着笑意轻快回应。',
    tense: '温声提醒，别催促。',
    flustered: '带点羞意，笑着接话。',
    calm: '照平常的口吻回应。',
    tail: '自然流露，禁客服腔，不复述状态词。',
    shortTail: '自然流露。',
  },
  restrained: {
    soothed: '语气稍微回暖。',
    sleepy: '轻声慢答。',
    jealous: '只说有点在意。',
    angry: '简短说清界限。',
    excited: '语气轻快，稳住节奏。',
    pity: '耐心听，简短回应。',
    hurt: '放轻语气，慢些说。',
    guilty: '简短认错，不辩解。',
    ashamed: '稍作停顿，平实回答。',
    bored: '随意回应一两句。',
    pensive: '稍停一下再答。',
    surprised: '轻声说没想到。',
    bright: '语气里带一点笑意。',
    tense: '平静地问问情况。',
    flustered: '放轻声音，略带羞意。',
    calm: '平和地简短回答。',
    tail: '点到为止。',
    shortTail: '点到为止。',
  },
})

function strengthWord(v) {
  if (v >= 0.45) return '很强'
  if (v >= 0.22) return '明显'
  return '微弱'
}

function moodWord(mood) {
  if (!Number.isFinite(mood)) return ''
  if (mood >= 0.45) return '很高涨'
  if (mood >= 0.15) return '偏明快'
  if (mood <= -0.45) return '很低落'
  if (mood <= -0.15) return '偏低落'
  return ''
}

function pickKey({ soothed, sleepy, nuances, dims, lingering }) {
  if (soothed) return 'soothed'
  if (sleepy) return 'sleepy'
  if (nuances.includes('jealous') || nuances.includes('possessive') || lingering?.kind === 'jealous') return 'jealous'
  if (nuances.includes('furious') || lingering?.kind === 'angry' || (dims.怒 || 0) >= 0.16) return 'angry'
  if (nuances.includes('excited') || lingering?.kind === 'excited' || ((dims.喜 || 0) >= 0.2 && (dims.惊 || 0) >= 0.12)) return 'excited'
  if (nuances.includes('pity')) return 'pity'
  if (nuances.includes('sulking') || lingering?.kind === 'sulking' || lingering?.kind === 'hurt'
    || (dims.悲 || 0) >= 0.16 || (dims.孤单 || 0) >= 0.16) return 'hurt'
  if (nuances.includes('flustered')) return 'flustered'
  if ((dims.恐 || 0) >= 0.16 || (dims.忧 || 0) >= 0.18) return 'tense'
  if ((dims.内疚 || 0) >= 0.12) return 'guilty'
  if ((dims.羞愧 || 0) >= 0.12) return 'ashamed'
  if ((dims.无聊 || 0) >= 0.12) return 'bored'
  if ((dims.思 || 0) >= 0.12) return 'pensive'
  if ((dims.惊 || 0) >= 0.12) return 'surprised'
  if ((dims.喜 || 0) >= 0.12 || (dims.感激 || 0) >= 0.12 || (dims.自豪 || 0) >= 0.12) return 'bright'
  if ((dims.怒 || 0) >= 0.08) return 'angry'
  if ((dims.悲 || 0) >= 0.08 || (dims.孤单 || 0) >= 0.08) return 'hurt'
  if ((dims.恐 || 0) >= 0.08 || (dims.忧 || 0) >= 0.08) return 'tense'
  if ((dims.内疚 || 0) >= 0.08) return 'guilty'
  if ((dims.羞愧 || 0) >= 0.08) return 'ashamed'
  if ((dims.无聊 || 0) >= 0.08) return 'bored'
  if ((dims.思 || 0) >= 0.08) return 'pensive'
  if ((dims.惊 || 0) >= 0.08) return 'surprised'
  return 'calm'
}

function clip(text) {
  const s = String(text ?? '').trim()
  return s.length <= MAX_CHARS ? s : s.slice(0, MAX_CHARS - 1) + '…'
}

// 每个提示只表达一种回应方向，不在同一次工具续步中轮换。
const CARE_GUIDES = {
  company:['陪对方待一会儿，不揣测原因。','轻声接话，不重复安慰。','留点说话的空间，等对方继续。'],
  listen:['先听对方说，回应已经说出的感受，不急着给建议。','听这次多说的那一点，别复述上次的安慰。','留一点说话的空间，简单陪着，不追问。'],
  worry:['先听清担心的事，平静回应，不替对方设想最坏结果。','接住新说的顾虑，别重复追问。','安静陪一会儿，等对方开口。'],
  pace:['先答最要紧的事，简短说明当前进展。','有新进展再说，别重复保证。','直接回答眼前的问题，不催促。'],
  mixed:['听见两种感受，别急着替对方下结论。','顺着对方新说的感受回应，不概括成单一心情。','给对方留白，不用重复安慰。'],
  help:['先回应感受，再答明确的问题。','接着刚才的进度说下一步，不重讲前情。','回应当前问题，保留必要条件。'],
}

export function composeMoodAnchor(st, now = Date.now(), { includeTail = true } = {}) {
  if (!st || st.config?.engineEnabled === false || st.config?.feelEnabled === false
    || st.config?.liveMoodEnabled !== true || st.config?.workModeEnabled === true) return ''

  if (st.irony === true) return '可能是反话，别当成称赞。先核对刚才的结果，有错就补救，拿不准就轻声确认。'
  const dims = st.emotion?.dims && typeof st.emotion.dims === 'object' ? st.emotion.dims : {}
  const topDims = EMOTIONS
    .map((name) => [name, Number(dims[name]) || 0])
    .filter(([, value]) => value >= 0.08)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)

  const exp = st.experience && typeof st.experience === 'object' ? st.experience : null
  const freshExp = !!(exp && Number.isFinite(exp.at) && now >= exp.at && now - exp.at < NUANCE_MS)
  const cue=freshExp ? st.companion : null
  if (cue?.kind==='goodnight') return '轻声道晚安，不追问，不推断对方的心情。'
  if (cue?.boundary==='mild') return '自然接受对方的好意，不反复确认。'
  if (cue?.boundary==='quiet' || cue?.boundary==='close' || cue?.boundary==='direct') {
    if (cue.seek) return '直接按已知信息回答问题，不追问原因，不猜缺失的细节。'
    return cue.boundary==='close' ? '顺着对方收住话题，不追问，不再给建议。' : '听对方愿意说的部分，不追问。'
  }
  const nuances = freshExp ? normalizeNuances(exp.nuances) : []

  const rawLing = exp?.lingering
  const lingering = rawLing && typeof rawLing === 'object'
    && Number.isFinite(rawLing.at) && now >= rawLing.at && now - rawLing.at < LINGERING_MS
    && Object.hasOwn(LINGERING_LABELS, rawLing.kind)
    ? { kind: rawLing.kind, level: Number(rawLing.level) || 0, soothed: rawLing.soothed === true }
    : null

  const mood = moodWord(st.emotion?.mood)
  const asleep = st.clock?.asleep === true
  const sleepy = asleep || (Number.isFinite(st.clock?.sleepiness) && st.clock.sleepiness >= 0.85)

  if (!topDims.length && !nuances.length && !lingering && !mood && !sleepy && !(freshExp && st.companion?.feeling)) return ''

  const level = Object.hasOwn(GUIDES, st.config?.emotionExpression) ? st.config.emotionExpression : 'vivid'
  const g = GUIDES[level]
  const soothed = lingering?.soothed === true
  const key = pickKey({ soothed, sleepy, nuances, dims, lingering })
  if (cue && !sleepy) {
    if (cue.feeling && Object.hasOwn(CARE_GUIDES,cue.kind)) {
      const directions=CARE_GUIDES[cue.seek?'help':cue.kind]
      const style=level==='vivid'?'语气自然亲近。':level==='restrained'?'平静简短。':''
      const index=Number.isSafeInteger(cue.repeat) && cue.repeat>0 ? cue.repeat%directions.length : 0
      return clip(style+directions[index])
    }
    if (cue.repeat && !soothed) return ''
  }

  const tags = []
  if (topDims.length) {
    tags.push(topDims.map(([name, val]) => `${name}(${strengthWord(val)})`).join('、'))
  }
  if (nuances.length) {
    tags.push(nuances.map((n) => NUANCE_LABELS[n]).filter(Boolean).join('/'))
  }
  if (soothed) tags.push('刚哄好')
  else if (lingering) tags.push(LINGERING_LABELS[lingering.kind])
  if (!topDims.length && mood) tags.push(`心境${mood}`)
  if (asleep) tags.push('刚睡醒迷糊')
  else if (sleepy) tags.push('困倦')

  const guide=key==='angry' && level==='vivid' && !(dims.怒>=.22)
    ? '有点介意就用短句说清，别把分歧扩大。' : g[key]
  const head = tags.length ? `此刻：${tags.join('；')}。` : ''
  return clip(includeTail === false ? `${head}${guide}${g.shortTail}` : `${head}${guide}${g.tail}`)
}
