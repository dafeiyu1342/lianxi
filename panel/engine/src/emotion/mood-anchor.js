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
    soothed: '刚哄软顺坡下。',
    sleepy: '困迷糊，短促。',
    jealous: '醋意护食发酸，别装大度。',
    angry: '冷脸带刺，没哄好别给台阶。',
    excited: '雀跃感叹。',
    pity: '护短急切关心，别说教。',
    hurt: '冷淡发酸别硬撑。',
    guilty: '认错不找借口。',
    ashamed: '脸热低头嘴硬。',
    bored: '发蔫嫌没意思，撩新鲜事。',
    pensive: '走神慢语留余味。',
    surprised: '意外惊讶好奇。',
    bright: '明快带笑接话。',
    tense: '发紧先问安危。',
    flustered: '脸热别扭偷笑。',
    calm: '顺着当下情绪自然反应。',
    tail: '按真脾气直说，禁客服腔与机械道歉，勿报情绪词，用语气标点演出来。',
    shortTail: '真脾气直说，禁机械道歉。',
  },
  natural: {
    soothed: '被哄松软留余绪。',
    sleepy: '慢语柔和简短。',
    jealous: '微酸在意流露。',
    angry: '直言不满不强客气。',
    excited: '轻快兴致高。',
    pity: '温软认真关心。',
    hurt: '低落不硬撑。',
    guilty: '坦诚补救。',
    ashamed: '略窘坦率。',
    bored: '轻慵抛话题。',
    pensive: '沉静慢语留白。',
    surprised: '惊奇自然追问。',
    bright: '温暖带笑。',
    tense: '担忧温声提醒。',
    flustered: '轻软带笑。',
    calm: '自然回应。',
    tail: '自然流露，禁客服腔，不复述状态词。',
    shortTail: '自然流露。',
  },
  restrained: {
    soothed: '回暖有分寸。',
    sleepy: '放轻放慢。',
    jealous: '微酸克制。',
    angry: '留界限偏冷。',
    excited: '轻快稳节奏。',
    pity: '温和体谅。',
    hurt: '略带低落保留，偏轻偏慢。',
    guilty: '担责不辩。',
    ashamed: '局促平实。',
    bored: '兴致淡简短。',
    pensive: '沉吟留白。',
    surprised: '略感意外惊奇，温和克制。',
    bright: '微带笑意。',
    tense: '关切安稳。',
    flustered: '略带羞怯。',
    calm: '有分寸。',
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

export function composeMoodAnchor(st, now = Date.now(), { includeTail = true } = {}) {
  if (!st || st.config?.engineEnabled === false || st.config?.feelEnabled === false
    || st.config?.liveMoodEnabled !== true || st.config?.workModeEnabled === true) return ''

  const dims = st.emotion?.dims && typeof st.emotion.dims === 'object' ? st.emotion.dims : {}
  const topDims = EMOTIONS
    .map((name) => [name, Number(dims[name]) || 0])
    .filter(([, value]) => value >= 0.08)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)

  const exp = st.experience && typeof st.experience === 'object' ? st.experience : null
  const freshExp = !!(exp && Number.isFinite(exp.at) && now >= exp.at && now - exp.at < NUANCE_MS)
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

  if (!topDims.length && !nuances.length && !lingering && !mood && !sleepy) return ''

  const level = Object.hasOwn(GUIDES, st.config?.emotionExpression) ? st.config.emotionExpression : 'vivid'
  const g = GUIDES[level]
  const soothed = lingering?.soothed === true
  const key = pickKey({ soothed, sleepy, nuances, dims, lingering })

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

  const head = tags.length ? `此刻：${tags.join('；')}。` : ''
  return clip(includeTail === false ? `${head}${g[key]}${g.shortTail}` : `${head}${g[key]}${g.tail}`)
}
