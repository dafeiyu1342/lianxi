// src/memory/cause.js
// 因果学习 —— 从经历里提取「A 导致 B」，归功/归咎，下次见 A 自动预激活 B。
//
// 机制对齐虚穹枢 cause.js（Rescorla–Wagner 式 teach(delta) + 躯体标记式预激活），
// 防僵化对齐 gap-analysis 三·六的五条 + Hindsight 式蒸馏 + 灵枢因果边的工程判据：
//
//   1. 预激活 ≠ 强制执行 —— preactivate 只返回「marker 文案 + 情绪提示」，不执行任何行为
//   2. 边可衰减、可被反例削弱 —— fade 半衰期衰减；反例削弱步长(0.15) > 印证步长(0.05)，非对称
//   3. 归因要校验 —— cause 必须和结果出现在同一条经历里（共现才是候选），来源 user/self 分开
//   4. value 可更新 —— 新证据持续修正边值，clamp ±1，不一次定型
//   5. 蒸馏式提边 —— 单次经历只落「证据」不动边；夜间 reflect 多次同向印证才提边，过治理闸
//
// 数据流（Hindsight 式）：
//   retain(证据) ──▶ cause_evidence 表（候选，未治理，像 jot）
//   夜间 reflect ──▶ 分组印证 → checkWrite 治理闸 → cause_edges 表（因果边，受审计）
//   见到起因 ─────▶ preactivate 只出躯体标记，行为决策在别处

const CONFIRM_MIN = 2      // 同向印证多少次才提边（单次烫伤只是候选证据，不是边）
const CONFIRM_STEP = 0.05  // 同向印证一步加多少（对齐灵枢 confirmed +0.05）
const WEAKEN_STEP = 0.15   // 反例一步减多少（对齐灵枢 weakened −0.15，反例权重更大）
const INIT_VALUE = 0.15    // 新边初始强度（灵枢 confidence 0.6 × 权重后的保守起步）
const TEACH_STEP = 0.05    // 在线 teach(delta) 对已有边的修正步长（有界）
const PREACT_MIN = 0.2     // |value| 低于这个不预激活（对齐虚穹枢 vivid 阈值）
const FADE_HALF_DAYS = 30  // 边强度半衰期（久不印证就褪色）
const DORMANT_AT = 0.1     // 褪到这个以下就沉睡（边还在，不参与预激活）

const STOP = new Set(['我', '你', '他', '她', '它', '们', '的', '了', '是', '在', '很', '就', '都', '也', '有', '和', '与', '不', '这', '那', '好', '今天', '我们', '一个', '什么', '怎么', '可以', '就是', '还是'])
const VALENCE_CUE = /(烫|疼|痛|累|开心|难过|伤心|好吃|难吃|喜欢|讨厌|怕|爱|气|烦|想|困|饿|冷|热)/

import { randomUUID } from 'node:crypto'
import { checkWrite, effectiveWriteGate } from '../governance/write-gate.js'

export function createCause({ db, audit = null, review = null, config = {}, now = Date.now } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cause_evidence (
      id TEXT PRIMARY KEY,
      cause TEXT NOT NULL,
      effect TEXT NOT NULL,
      value REAL NOT NULL,
      origin TEXT NOT NULL,
      ts INTEGER NOT NULL,
      digested INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS cause_edges (
      cause TEXT NOT NULL,
      effect TEXT NOT NULL,
      value REAL NOT NULL DEFAULT 0,
      evidence_n INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL DEFAULT 'active',
      last_update INTEGER NOT NULL,
      PRIMARY KEY (cause, effect)
    );
  `)

  const insEvidence = db.prepare('INSERT INTO cause_evidence (id, cause, effect, value, origin, ts, digested) VALUES (?, ?, ?, ?, ?, ?, 0)')
  const edgeByKey = db.prepare('SELECT * FROM cause_edges WHERE cause = ? AND effect = ?')
  const upsertEdge = db.prepare(`
    INSERT INTO cause_edges (cause, effect, value, evidence_n, state, last_update)
    VALUES (?, ?, ?, ?, 'active', ?)
    ON CONFLICT(cause, effect) DO UPDATE SET value = excluded.value,
      evidence_n = excluded.evidence_n, state = 'active', last_update = excluded.last_update
  `)
  const freshEvidence = db.prepare('SELECT * FROM cause_evidence WHERE digested = 0 ORDER BY ts ASC')
  const markDigested = db.prepare('UPDATE cause_evidence SET digested = 1 WHERE id = ?')

  // ---- retain：落证据（候选），当场不动因果边 ----
  function retain({ cause, effect, value, origin = 'user' }) {
    const c = String(cause || '').trim()
    const e = String(effect || '').trim()
    if (!c || !e) return null
    const v = clamp(Number(value) || 0, -1, 1)
    if (v === 0) return null   // 没有好/坏，谈不上归功归咎
    const id = `ce_${randomUUID().slice(0, 8)}`
    insEvidence.run(id, c.slice(0, 20), e.slice(0, 20), v, origin === 'self' ? 'self' : 'user', now())
    return { id, cause: c, effect: e, value: v, origin: origin === 'self' ? 'self' : 'user' }
  }

  // 从一条文本提取「起因 + 结果」：起因=第一个实义词，结果=价值线索词（没有线索就用好/坏）
  function fromText(text, { value = 0, origin = 'user' } = {}) {
    const s = String(text || '').trim()
    if (!s) return null
    const v = clamp(Number(value) || 0, -1, 1)
    if (v === 0) return null
    const cause = extractCause(s)
    if (!cause) return null
    const cue = s.match(VALENCE_CUE)
    const effect = cue ? cue[1] : (v >= 0 ? '好事' : '坏事')
    return retain({ cause, effect, value: v, origin })
  }

  // ---- 在线修正：teach(delta) 只对已有边做有界修正（对齐虚穹枢 Rescorla–Wagner 的用途） ----
  // 没有边就返回 taught:false —— 单次经历不许长边，证据已在 retain 里积累
  function teach(cause, effect, delta) {
    const row = edgeByKey.get(String(cause || ''), String(effect || ''))
    if (!row) return { taught: false, reason: 'no_edge_yet' }
    const step = clamp(Number(delta) || 0, -1, 1) * TEACH_STEP
    if (step === 0) return { taught: false, reason: 'zero_delta' }
    const next = clamp(row.value + step, -1, 1)
    upsertEdge.run(row.cause, row.effect, next, row.evidence_n + 1, now())
    if (audit) audit.record('cause_teach', { payload: { cause: row.cause, effect: row.effect, delta: step, value: next } })
    return { taught: true, cause: row.cause, effect: row.effect, value: next }
  }

  // ---- 夜间蒸馏：多件证据 → 候选边（过治理闸才入图） ----
  // 分组按 (origin, cause, effect)；同向 ≥ CONFIRM_MIN 才提边；反例按 WEAKEN_STEP 削弱（非对称）
  function reflect() {
    const rows = freshEvidence.all()
    if (rows.length === 0) return { proposed: 0, deferred: 0 }

    const groups = new Map()
    for (const r of rows) {
      const key = `${r.origin}|${r.cause}|${r.effect}`
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(r)
    }

    let proposed = 0
    let deferred = 0
    for (const group of groups.values()) {
      const pos = group.filter((g) => g.value > 0).length
      const neg = group.filter((g) => g.value < 0).length
      const majority = Math.max(pos, neg)
      if (majority < CONFIRM_MIN) {
        // 证据不够：只标记消化，不提边（单次/单边经历不焊边）
        for (const g of group) markDigested.run(g.id)
        continue
      }
      const dir = pos >= neg ? 1 : -1

      // 治理闸：知识层 + reflect/verify 复核（enforce 下缺 human 转人工裁决队列）
      const verdict = checkWrite('knowledge', ['reflect', 'verify'], effectiveWriteGate(config))
      if (!verdict.allow && verdict.deferHuman && review) {
        const pid = review.propose({ nodeId: null, kind: 'cause-edge', content: JSON.stringify({ cause: group[0].cause, effect: group[0].effect, dir }) })
        if (audit) audit.record('cause_defer', { payload: { pid, cause: group[0].cause, effect: group[0].effect } })
        deferred++
        for (const g of group) markDigested.run(g.id)
        continue
      }
      if (!verdict.allow) {
        // 硬拒（理论上 knowledge 层不会走到这里）：证据照常消化，边不入图
        for (const g of group) markDigested.run(g.id)
        continue
      }

      // 提边/修边：相对已有边的方向——同向印证 +CONFIRM_STEP，反例 −WEAKEN_STEP（非对称，反例权重更大）
      const exist = edgeByKey.get(group[0].cause, group[0].effect)
      const edgeDir = exist && exist.value !== 0 ? Math.sign(exist.value) : dir
      const same = group.filter((g) => Math.sign(g.value) === edgeDir).length
      const counter = group.length - same
      const base = exist ? exist.value : dir * INIT_VALUE
      const next = clamp(base + edgeDir * CONFIRM_STEP * same - edgeDir * WEAKEN_STEP * counter, -1, 1)
      const n = (exist ? exist.evidence_n : 0) + group.length
      upsertEdge.run(group[0].cause, group[0].effect, next, n, now())
      if (audit) audit.record('cause_reflect', { payload: { cause: group[0].cause, effect: group[0].effect, value: next, evidence: group.length, origin: group[0].origin } })
      proposed++
      for (const g of group) markDigested.run(g.id)
    }
    return { proposed, deferred }
  }

  // ---- 预激活：见 A 自动想到 B —— 只出躯体标记，不执行行为 ----
  function preactivate(cause) {
    const rows = db.prepare("SELECT * FROM cause_edges WHERE cause = ? AND state = 'active'").all(String(cause || ''))
    const markers = []
    for (const e of rows) {
      if (Math.abs(e.value) < PREACT_MIN) continue
      if (e.value < 0) {
        markers.push({ cause: e.cause, effect: e.effect, value: e.value, feel: '忧', marker: `心里一沉：${e.cause} 会 ${e.effect}` })
      } else {
        markers.push({ cause: e.cause, effect: e.effect, value: e.value, feel: '喜', marker: `心里一松：${e.cause} 会 ${e.effect}` })
      }
    }
    return { markers }   // 只给「想到什么」，做不做是决策层的事
  }

  // 从一句话里取起因再预激活（brain.receive 用：「见炉子自动想到会烫」）
  function preactivateFor(text) {
    const c = extractCause(String(text || ''))
    if (!c) return { markers: [] }
    return preactivate(c)
  }

  // ---- 衰减：边随时间褪色（虚穹枢缺的，这里补上） ----
  function fade(days) {
    const k = Math.pow(0.5, Math.max(0, Number(days) || 0) / FADE_HALF_DAYS)
    const rows = db.prepare("SELECT * FROM cause_edges WHERE state = 'active'").all()
    let dormant = 0
    for (const e of rows) {
      const next = e.value * k
      if (Math.abs(next) < DORMANT_AT) {
        db.prepare("UPDATE cause_edges SET state = 'dormant', value = ?, last_update = ? WHERE cause = ? AND effect = ?")
          .run(next, now(), e.cause, e.effect)
        dormant++
      } else {
        db.prepare('UPDATE cause_edges SET value = ?, last_update = ? WHERE cause = ? AND effect = ?')
          .run(next, now(), e.cause, e.effect)
      }
    }
    return { faded: rows.length, dormant }
  }

  function snapshot() {
    const edges = db.prepare("SELECT COUNT(*) c FROM cause_edges WHERE state = 'active'").get().c
    const evidence = db.prepare('SELECT COUNT(*) c FROM cause_evidence WHERE digested = 0').get().c
    return { edges, evidence }
  }

  function edges() {
    return db.prepare("SELECT * FROM cause_edges WHERE state = 'active' ORDER BY ABS(value) DESC").all()
  }

  return { retain, fromText, teach, reflect, preactivate, preactivateFor, fade, snapshot, edges }
}

// 起因提取（规则版，LLM 接上后换真归纳）：
// 优先取价值线索词紧邻的前 2 字（"炉子烫伤我了"→炉子），取不到再滑窗找第一个干净 2 字
function extractCause(text) {
  const s = String(text)
  const cue = s.match(VALENCE_CUE)
  let win = null
  if (cue && cue.index !== undefined) {
    const before = s.slice(Math.max(0, cue.index - 2), cue.index)
    const after = s.slice(cue.index + 1, cue.index + 3)
    if (isCleanWindow(before)) win = before
    else if (isCleanWindow(after)) win = after
  }
  if (!win) {
    for (let i = 0; i + 1 < s.length; i++) {
      const w = s.slice(i, i + 2)
      if (isCleanWindow(w)) { win = w; break }
    }
  }
  return win
}

function isCleanWindow(w) {
  if (!/[\u4e00-\u9fa5]{2}/.test(w)) return false
  if (STOP.has(w) || VALENCE_CUE.test(w)) return false
  return ![...w].some((c) => STOP.has(c))
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
