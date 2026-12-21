// 每次经历保留最明显的感受，以及足够清楚、方向相反的一项。
// 单一感受保持旧版 { name, value } 结构。只存维度和实际接纳量。
import { EMOTIONS, NATURE } from '../emotion/emotion.js'

const strength = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0
const opposite = (a, b) => NATURE[a]?.v * NATURE[b]?.v < 0

export function toneOf(gains) {
  const ranked = EMOTIONS.filter(k => strength(gains[k]) > 0).sort((a, b) => gains[b] - gains[a])
  if (!ranked.length) return null
  const name = ranked[0]
  const tone = { name, value: strength(gains[name]) }
  const second = ranked.find(k => opposite(k, name) && gains[k] >= .04)
  if (second) tone.other = { name: second, value: strength(gains[second]) }
  return tone
}

export function copyTone(tone) {
  if (!tone?.name) return null
  const result = { name: tone.name, value: strength(tone.value) }
  const other = tone.other
  if (other && opposite(tone.name, other.name) && strength(other.value)) {
    result.other = { name: other.name, value: other.value }
  }
  return result
}

export function tonesOf(tone) {
  if (!tone) return []
  return tone.other && opposite(tone.name, tone.other.name) ? [tone, tone.other] : [tone]
}

// 一段记忆即使带两种感受，也只加权一次。语义、字面匹配和可见范围由各自的调用者处理。
export function toneMatch(tone, feeling, moodFit, boost = .5) {
  if (!tone) return moodFit(null)
  let shared = 0, total = 0, weighted = 0
  for (const item of tonesOf(tone)) {
    const value = strength(item.value)
    const current = feeling?.dims?.[item.name] ?? (feeling?.name === item.name ? feeling.value : 0)
    shared = Math.max(shared, Math.min(value, strength(current)))
    weighted += value * moodFit({ name: item.name, strength: value })
    total += value
  }
  return (1 + boost * shared) * (total > 0 ? weighted / total : moodFit(null))
}
