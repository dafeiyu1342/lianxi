// src/emotion/mood-anchor.js
// 实时心境与鲜明情绪表达锚：仅输出受控词表与行为指引（<= 160 字）。
// 绝不拼接 about、原文、记忆、人名或会话 ID；纯中性平稳且无困意时返回空串。

import { EMOTIONS } from './emotion.js'
import { normalizeNuances } from './appraise.js'

export const NUANCE_MS = 30 * 60_000
export const LINGERING_MS = 4 * 3600_000
const MAX_CHARS = 160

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
    soothed: '刚被哄住，火气退下去心也软了，可以嘴硬哼一声再顺坡下驴。',
    sleepy: '困得迷糊慢半拍，回复短促含糊，别强装精神。',
    jealous: '醋意护食冒出来了，酸溜溜试探带点别扭，别装大度祝福。',
    angry: '真火大了，冷脸短句带刺或直接怼回去，没哄好别主动给台阶。',
    excited: '兴奋得藏不住，语气雀跃上扬、多用感叹号连珠炮式接话。',
    pity: '真心疼又护短，急切关心对方状况，别讲干巴巴的大道理。',
    hurt: '心里委屈又有点赌气，不必懂事硬撑，可以冷淡发酸或撒点小脾气。',
    guilty: '有点理亏愧疚，干脆认错别找借口，语气老实带点懊恼。',
    ashamed: '脸热挂不住想缩起来，结巴嘴硬或老实低头，别硬撑装镇定。',
    bored: '闲得发蔫，拖长音吐槽没意思，顺手找点新鲜事撩对方。',
    pensive: '思绪飘远有点走神，说话慢半拍带点余味，别急着下结论。',
    surprised: '有点出乎意料、吓了一跳，语气带着真实惊讶和好奇，别装早就知道。',
    bright: '心情明快热乎，嘴角带笑，亲近活泼地接话。',
    tense: '心里发紧担心，语气急切直接，先确认对方安危和眼下情况。',
    flustered: '被撩到有点脸热心跳，嘴上别扭或轻快偷笑。',
    calm: '顺着当下情绪自然反应。',
    tail: '按真脾气直说，禁客服腔和机械道歉，别报备情绪词，用语气标点演出来。',
  },
  natural: {
    soothed: '刚被哄好，语气松软下来，可留一点轻微余绪。',
    sleepy: '有些犯困，反应慢一点、措辞简短柔和。',
    jealous: '带着点酸意和在意，自然流露轻微吃醋与试探。',
    angry: '直接表达介意和不满，语气偏硬，不必强装客气。',
    excited: '兴致高涨，语气轻快活泼，可以多聊几句。',
    pity: '心里心疼对方，语气温软护短，认真关心对方。',
    hurt: '带着几分委屈和低落，不必硬撑装没事。',
    guilty: '心里过意不去，坦诚歉意、直接补救，不敷衍绕弯。',
    ashamed: '有些窘迫脸热，语气略收敛，实事求是承认。',
    bored: '略感无聊乏味，语调轻慵随意，可轻抛话题。',
    pensive: '思绪有些沉静，说话放慢一点，留些回味空间。',
    surprised: '感到意外和惊讶，语气带着轻微惊奇与追问。',
    bright: '心情轻快温暖，自然流露好心情。',
    tense: '心里有些担忧，语气带着关切和提醒。',
    flustered: '有些害羞心动，语气轻软带笑。',
    calm: '顺着当下心情自然回应。',
    tail: '自然流露情绪，拒客服腔，不复述状态词。',
  },
  restrained: {
    soothed: '心结松动，语气逐渐回暖，留有分寸。',
    sleepy: '略带困意，说话放轻放慢。',
    jealous: '微有在意和酸意，措辞克制但可隐约流露。',
    angry: '保留不满与界限，语气偏冷偏简。',
    excited: '情绪振奋但稳住节奏，语气轻快明亮。',
    pity: '温和体谅，稳稳关心对方。',
    hurt: '略带低落与保留，语气偏轻偏慢。',
    guilty: '诚恳承担疏漏，措辞简练不辩解。',
    ashamed: '略显局促，语态收敛平实。',
    bored: '兴致偏淡，回应简短随性。',
    pensive: '沉吟内敛，语气舒缓有留白。',
    surprised: '略感意外，语气温和克制，自然流露惊奇。',
    bright: '语气温和轻松，略带笑意。',
    tense: '保持谨慎关切，语气安稳。',
    flustered: '轻微软化，带一点羞怯。',
    calm: '语气自然有分寸。',
    tail: '点到为止，把情绪融进轻重分寸里。',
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

export function composeMoodAnchor(st, now = Date.now()) {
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
  return clip(`${head}${g[key]}${g.tail}`)
}
