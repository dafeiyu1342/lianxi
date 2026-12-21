// 面板没有私聊身份。只根据身体、当前感受和面板自身成功的互动调整反应。
import { getMeta, setMeta } from '../core/store.js'

const HISTORY_KEY = 'interaction:adaptation:v1'
const KINDS = ['pat', 'poke', 'feed']
const RECENT_HALF_MS = 90_000
const FAMILIAR_HALF_MS = 7 * 24 * 3600_000
const bounded = (n, max = 1, fallback = 0) => Number.isFinite(n) ? Math.min(max, Math.max(0, n)) : fallback

// 所有反馈都是固定文案，不用传入的事件 ID、会话或文本拼接。
const REPEATED = {
  pat: '又被摸了摸头，这次的反应轻了一些',
  poke: '又被轻轻戳了一下，已经不太意外了',
  feed: '又收到一份点心，惊喜淡了一些',
}
const TIRED = {
  pat: '有些困了，被摸头时只想安静一会儿',
  poke: '有些困了，轻戳让注意力回来了片刻',
  feed: '有些困了，仍能感到这份照顾',
}
const FAMILIAR = {
  pat: '摸头时有种熟悉的安心感',
  poke: '轻轻一戳，觉得熟悉又有点好笑',
  feed: '这份照顾让人觉得熟悉又温暖',
}

function feedback(kind, { repeated, busy, tired, low, guarded, bored, familiar }) {
  if (repeated) return [REPEATED[kind], '轻轻回应，保留原来的心情']
  if (busy) return ['接连几次互动，心情没再起多少波澜', '轻轻回应，保留原来的心情']
  if (tired) return [TIRED[kind], '带着困意，轻声简短地回应']
  if (kind === 'poke') {
    if (guarded) return ['留意到轻柔互动，心绪稍微松开', '语气缓下来，仍保留一点安静']
    if (bored) return ['轻戳带来一点新鲜感', '语气轻快些，带点小小惊讶']
  } else if (low) {
    return kind === 'pat'
      ? ['轻柔互动让低落稍稍缓和', '语气柔和下来，慢慢放松']
      : ['收到一份贴心照顾，低落稍缓', '语气温和些，安稳地接住这份心意']
  }
  if (familiar) return [FAMILIAR[kind], '语气自然亲切，带着一点熟悉的默契']
  if (kind === 'pat') return ['感到被温柔对待，心里暖了一点', '语气柔和温暖，带着一点愉快']
  if (kind === 'poke') return ['轻轻一戳带来一点意外', '语气略带惊讶，很快放松下来']
  return ['收到贴心照顾，觉得满足又温暖', '语气轻快温和，带着满足感']
}

/**
 * 纯计算。history = { at, recent: { pat, poke, feed }, familiarity }，不修改入参。
 * at 是上次成功互动的毫秒时间，recent 是各动作随时间衰减的次数（各 0..64），
 * familiarity 是跨动作的面板熟悉度（0..1）。没有历史时从零开始。
 * 返回的 familiarity 是本次使用的事前值，history 是本次成功后应保存的新值。
 */
export function interactionProfile(kind, { at, dims = {}, affect = {}, history } = {}) {
  if (!KINDS.includes(kind) || !Number.isFinite(at)) throw new TypeError('invalid panel interaction')
  const elapsed = Number.isFinite(history?.at) && history.at <= at ? at - history.at : Infinity
  const decay = .5 ** (elapsed / RECENT_HALF_MS)
  const recent = Object.fromEntries(KINDS.map(k => [k, bounded(history?.recent?.[k], 64) * decay]))
  const familiarity = bounded(history?.familiarity) * .5 ** (elapsed / FAMILIAR_HALF_MS)
  const same = recent[kind]
  const total = recent.pat + recent.poke + recent.feed
  // 同动作最容易习惯，换动作恢复部分新鲜感。密集轮换也会变淡，不能靠连点快速刷熟悉度。
  const load = .17 * total
  const novelty = 1 / (1 + .65 * same + load + load ** 2) ** 2
  recent[kind] = Math.min(64, same + 1)
  const next = { at, recent, familiarity: familiarity + .1 * (1 - familiarity) * Math.exp(-total) }

  const energy = bounded(affect?.energy, 1, 1)
  const excited = bounded((bounded(affect?.arousal) - .3) / .7)
  const sadness = bounded(dims?.悲), worry = bounded(dims?.忧)
  const distress = bounded(-affect?.valence)
  const comfort = bounded(Math.max(distress / .3, sadness / .45, worry / .6, bounded(dims?.孤单) / .5))
  const guard = bounded(Math.max(bounded(dims?.怒) / .25, bounded(dims?.恐) / .3, comfort * .8))
  const interest = bounded(bounded(dims?.无聊) / .3) * (1 - guard)
  const low = distress >= .1 || sadness >= .15 || worry >= .2
  const [reason, expression] = feedback(kind, {
    repeated: same >= .6, busy: total >= 3, tired: energy < .4, familiar: familiarity >= .25,
    low, guarded: guard >= .6 || low, bored: interest >= .6,
  })

  // 低落时更多是感激，不强行转成开心。紧张时轻戳主要引起留意，熟悉后不容易受惊。
  const scale = novelty * (.4 + .6 * energy) * (1 - .2 * excited) * (1 + .15 * familiarity)
  let delta
  if (kind === 'pat') {
    delta = { 感激: (.05 + .02 * comfort) * scale, 喜: (.045 - .02 * comfort) * scale }
  } else if (kind === 'feed') {
    delta = { 喜: (.055 - .025 * comfort) * scale, 感激: (.04 + .025 * comfort) * scale }
  } else {
    delta = {
      惊: (.03 + .005 * interest - .005 * guard) * (1 - .35 * familiarity) * scale,
      喜: (.02 + .005 * interest) * (1 - guard) * scale,
      思: .02 * guard * scale,
    }
  }
  return { delta, reason, expression, familiarity, history: next }
}

// 仅在既有的 interaction 保存点内调用。与回执一起提交或回滚，不向面板、提示或快照暴露历史。
export function recordInteraction(store, kind, input) {
  const raw = getMeta(store, HISTORY_KEY)
  let history
  if (raw) {
    try { history = JSON.parse(raw) } catch { /* 受损的可选适应记录按首次处理 */ }
  }
  const profile = interactionProfile(kind, { ...input, history })
  setMeta(store, HISTORY_KEY, JSON.stringify(profile.history))
  return profile
}
