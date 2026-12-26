// src/memory/tokens.js
// 词切分与相似度 —— 逐条对齐虚穹枢 memory.js 的 tokenize / cutWords / similarity。
//   中文：单字（整段仅一字时）+ 相邻二字组（跳过 STOP）；英文数字：[a-z0-9_]{2,}。
//   similarity：关键词权重 4，其余 1；返回 命中权重 / 总权重。

const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'are', 'was', '一个', '这个', '那个', '我们', '他们', '因为', '所以', '但是', '就是', '可以', '没有', '什么'])

// 只用于查找原话。先隔开数量短语，避免「有一」「一只」及跨边界的字对成为主题。
export function withoutCounters(text) {
  return text.replace(/有?(?:[哪每几]|[零一二两三四五六七八九十百]{1,6})[个只把张件本条对双支台枚幅座盒袋辆份块颗杯碗朵顶封副棵间艘瓶部]/gu, ' ')
}

const memo = new Map()

export function cutWords(text) {
  const out = new Set()
  const lower = String(text).toLowerCase()
  for (const word of lower.match(/[a-z0-9_]{2,}/g) || []) if (!STOP.has(word)) out.add(word)
  for (const run of lower.match(/[一-鿿]+/g) || []) {
    if (run.length === 1) out.add(run)
    for (let i = 0; i < run.length - 1; i++) {
      const gram = run.slice(i, i + 2)
      if (!STOP.has(gram)) out.add(gram)
    }
  }
  return out
}

/** 同一句话切出来的词总是一样：记下来，每次返回一份拷贝。 */
export function tokenize(text) {
  const key = String(text)
  let cut = memo.get(key)
  if (!cut) {
    if (memo.size > 50000) memo.clear()
    cut = cutWords(key)
    memo.set(key, cut)
  }
  return new Set(cut)
}

export function fragmentTokens(f) {
  const tokens = tokenize(f.text)
  for (const k of f.keywords || []) {
    tokens.add(String(k).toLowerCase())
    for (const t of tokenize(k)) tokens.add(t)
  }
  return tokens
}

/** 新内容有多大比例已经出现在目标里；关键词权重更高。 */
export function similarity(fragment, tokens) {
  const own = fragmentTokens(fragment)
  if (!own.size) return 0
  const keys = new Set((fragment.keywords || []).map((k) => String(k).toLowerCase()))
  let total = 0
  let hit = 0
  for (const t of own) {
    const weight = keys.has(t) ? 4 : 1
    total += weight
    if (tokens.has(t)) hit += weight
  }
  return hit / total
}
