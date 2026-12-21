// 对同一条原文只截一个连续片段，不拼接不同句子。预算按 JS 字符串长度计算，
// 截断时向内对齐完整字符。两个省略号均计入预算。
export const REPLY_DEFAULTS = Object.freeze({ memoryLimit: 5, excerptChars: 120 })

export function excerpt(input, terms, limit) {
  const text = String(input ?? '').replace(/\s+/gu, ' ').trim()
  if (text.length <= limit) return text
  if (limit < 3) return limit > 0 ? '…' : ''
  const normalized = text.toLowerCase()
  const positions = []
  for (const term of terms) {
    const i = normalized.indexOf(term)
    if (i >= 0) positions.push(i)
  }
  // 在有限个查询词的首次出现位置中，选能保留最多不同查询词的一段。
  // 同分保留靠前的段落。前后都尽量留出时间、主语、否定词所在的上下文。
  positions.sort((a, b) => a - b)
  let best = 0, start = 0
  for (let i = 0, j = 0; i < positions.length; i++) {
    while (j < positions.length && positions[j] - positions[i] < limit * .6) j++
    if (j - i <= best) continue
    best = j - i
    const center = (positions[i] + positions[j - 1]) / 2
    start = Math.max(0, Math.min(text.length - limit + 1, Math.floor(center - limit * .4)))
  }
  let end = start + limit - (start ? 1 : 0)
  if (end < text.length) end--
  if (start && /[\uDC00-\uDFFF]/u.test(text[start])) start++
  if (/[\uD800-\uDBFF]/u.test(text[end - 1])) end--
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

// 只用合成数据验证拟应用的设置，不取真实对话或写入记忆。
export function verifyReplySettings(settings) {
  const { memoryLimit, excerptChars } = settings
  if (!Number.isInteger(memoryLimit) || memoryLimit < 1 || memoryLimit > REPLY_DEFAULTS.memoryLimit
      || !Number.isInteger(excerptChars) || excerptChars < 60 || excerptChars > REPLY_DEFAULTS.excerptChars) return false
  const sample = '🌱'.repeat(80) + '约定在东门见面。'
  const result = excerpt(sample, ['东门'], excerptChars)
  return result.length <= excerptChars && result.includes('东门') && result.isWellFormed()
}
