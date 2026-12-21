// 同一个词在全体内部联想和已授权片段内可有不同的词频。两条路径使用相同的计算方法。
export function specificity(frequency, documents) {
  const total = Math.max(10, documents)
  if (!(frequency > 0)) return 0
  return frequency / total > .35 ? .05 : Math.log1p(total / frequency) / Math.log1p(total)
}

export const literalEvidence = idf => idf * (.5 + idf)
