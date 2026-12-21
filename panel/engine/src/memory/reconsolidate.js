// src/memory/reconsolidate.js
// 提取即再巩固 / 改写窗口 / 重新评价 / 复述 —— 逐段对齐虚穹枢 memory.js。
//
// 想起一件事，那份记忆会短暂变得可以改写（再巩固）：
//   此刻的感受和记忆里的感受差多少（预测误差 pe），决定会不会改写它——
//     几乎一样（pe < low）：只加强，不改写
//     差一些：打开改写窗口，沾上此刻的感受（平静时想起，难受就轻一点；轻到几乎没有，就是放下了：还记得，不再揪着）
//     差得太远（pe ≥ high）：那是另一回事，不改写
// 睡觉时：
//   复述   窗口开着的记忆被重新讲一遍（只能变短，不能多出东西；原文留在 raw）
//   重评   在比当时平静的时候想起过、睡前还让它难受的事，换个角度想：想通了，那段记忆的情绪轻一截，越练越会
//          （新的看法由模型写；想不通的不硬写，也不自我安慰——所以没有模型时不造一句固定的「新看法」）
//   窗口   一轮整理过去，之前打开的改写窗口都关了

export const RECON = { low: 0.15, high: 0.7, windowHours: 6, settleAt: 0.08 }
export const REAPPRAISE = { perSleep: 3, minEmotion: 0.3, ease: 0.35, practice: 0.05, againDays: 3 }
export const RETELL = { minChars: 12, batch: 10 }

const HOUR = 3600e3
const DAY = 24 * HOUR
const round = (v) => Math.round(v * 100) / 100
const round3 = (v) => Math.round(v * 1000) / 1000

/** 难受轻到几乎没有了，就是放下了：事情还记得，只是不再揪着。返回这次是不是刚放下。 */
export function settleIfLight(node, nature) {
  const e = node.emotion
  if (node.letGo || !e || !nature[e.name] || nature[e.name].v >= 0 || e.value >= RECON.settleAt) return false
  node.letGo = true
  return true
}

/**
 * 提取即再巩固：此刻的感受（feeling = { name, value } 或 null）和这段记忆里的感受差多少，决定会不会改写它。
 * 返回 { opened, settled }：改写窗口开没开、是不是刚放下。
 */
export function reconsolidate(node, feeling, nature, at = Date.now()) {
  if (!node || node.recordType === 'work') return { opened: false, settled: false }
  const then = node.emotion && nature[node.emotion.name] ? nature[node.emotion.name].v * node.emotion.value : 0
  const nowV = feeling && nature[feeling.name] ? nature[feeling.name].v * feeling.value : 0
  const pe = Math.abs(nowV - then) / 2 + (feeling && node.emotion && feeling.name !== node.emotion.name ? 0.1 : 0)
  if (pe < RECON.low || pe >= RECON.high) return { opened: false, settled: false }
  const before = node.emotion
  node.openUntil = at + RECON.windowHours * HOUR
  node.rewrite = true
  if (nowV > then && then < 0) node.calmer = true            // 比当时平静：睡前可以换个角度想
  if (!feeling) {
    if (!node.emotion) return { opened: true, settled: false }
    node.emotion = { name: node.emotion.name, value: round(node.emotion.value * 0.85) }
  } else {
    const added = feeling.value * 0.3
    if (node.emotion && node.emotion.name === feeling.name) {
      node.emotion = { name: feeling.name, value: round(Math.min(1, node.emotion.value + added / 2)) }
    } else if (!node.emotion || added > node.emotion.value * 0.8) {
      node.emotion = { name: feeling.name, value: round(added) }
    } else {
      node.emotion = { name: node.emotion.name, value: round(node.emotion.value * 0.8) }
    }
  }
  // 主感受仍在时保留同一经历的另一面。被新感受取代时不把同一维重复记两次。
  if (before?.other && before.name === node.emotion?.name) node.emotion.other = { ...before.other }
  return { opened: true, settled: settleIfLight(node, nature) }
}

// ---------- 复述 ----------

/** 要旨：每个分句留第一句和含关键词的，最多原文的 60%。 */
export function gistOf(text, keywords = []) {
  const parts = String(text).split(/[，,。；;！!？?、\n]+/).map((p) => p.trim()).filter(Boolean)
  const keys = keywords.map((k) => String(k).toLowerCase())
  const kept = parts.filter((p, i) => i === 0 || keys.some((k) => p.toLowerCase().includes(k)))
  const chars = Array.from(kept.join('，'))
  const limit = Math.ceil(Array.from(String(text)).length * 0.6)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : chars.join('')
}

/** 想起时打开了改写窗口、还没被重新讲过的记忆：想起得越多越先讲。 */
export function retellBatch(nodes, limit = RETELL.batch) {
  return nodes
    .filter((n) => !n.copyOf && n.recordType !== 'work' && !n.skill && !n.kind
      && String(n.text).length >= RETELL.minChars && n.rewrite)
    .sort((a, b) => ((b.recalls || 0) - (b.retold || 0)) - ((a.recalls || 0) - (a.retold || 0)))
    .slice(0, limit)
}

/** 换成重新讲过的版本。只能变短，不能多出东西；原文留在 raw。 */
export function retell(node, text) {
  if (!node || node.recordType === 'work') return node?.text
  const clean = String(text || '').trim()
  const next = clean && clean.length <= node.text.length ? clean : gistOf(node.text)
  if (next && next !== node.text) {
    node.raw = node.raw || node.text
    node.text = next
  }
  node.retold = node.recalls || 0
  delete node.rewrite
  return node.text
}

// ---------- 重评 ----------

/** 睡前还让它难受、又在比当时平静的时候想起过（打开了改写窗口）的事：带难受情绪最重的几段。 */
export function reappraiseBatch(nodes, nature, at = Date.now(), limit = REAPPRAISE.perSleep) {
  return nodes
    .filter((n) => {
      if (n.copyOf || n.recordType === 'work' || !n.calmer || !n.emotion
          || !nature[n.emotion.name] || nature[n.emotion.name].v >= 0) return false
      if (n.emotion.value < REAPPRAISE.minEmotion) return false
      if (n.reframedAt && at - n.reframedAt < REAPPRAISE.againDays * DAY) return false
      return true
    })
    .sort((a, b) => b.emotion.value - a.emotion.value)
    .slice(0, limit)
}

/**
 * 换个角度想通了一件事：那段记忆的情绪轻一截。越练越会（skill 0~1）。
 * 没有看法（view 空）就不动：想不通的不硬写，也不自我安慰。返回 { before, after, skill } 或 null。
 */
export function reappraise(node, view, { skill = 0, at = Date.now(), nature = null } = {}) {
  if (!node || node.recordType === 'work') return null
  const text = String(view || '').trim().slice(0, 200)
  if (!node || !node.emotion || !text) return null
  const cut = Math.min(0.9, REAPPRAISE.ease * (0.5 + 0.5 * skill))
  const before = node.emotion.value
  node.emotion = { ...node.emotion, value: round(before * (1 - cut)) }
  node.reframe = text
  node.reframedAt = at
  delete node.calmer
  const next = round3(skill + REAPPRAISE.practice * (1 - skill))
  if (nature) settleIfLight(node, nature)
  return { before, after: node.emotion.value, skill: next }
}

/** 一轮整理过去，之前打开的改写窗口都关了。 */
export function closeWindows(nodes) {
  let n = 0
  for (const node of nodes) {
    if (node.rewrite || node.calmer || node.openUntil) n++
    delete node.rewrite
    delete node.calmer
    delete node.openUntil
  }
  return n
}
