// src/core/willpower.js
// 意志力（规格 v1.3 §3.4 铁律①）：否决权的每日配额。
//
// 否决（speakIntent 发出前 / receive 感受后 / sleepCycle 前）都要消耗意志力；
// 一天最多否 N 次（默认 3），用完就放行——「意志力每日上限 N 次用完放行」。
// 落库（meta 表），跨天重置，重启不清零（和 llm 预算同一个口径）。

import { alternateDay, dayKey, sameDay } from './day.js'

const unit = (v, fallback = 0) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback

export function createWillpower({ limit = 3, store = null, now = Date.now, timezone = null } = {}) {
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null
  const resolveCeiling = () => {
    const raw = typeof limit === 'function' ? limit() : limit
    return Number.isSafeInteger(Number(raw)) ? Math.max(0, Number(raw)) : 0
  }
  let lastCeiling = resolveCeiling()
  let overrideLimit = null
  const currentLimit = () => {
    const ceiling = resolveCeiling()
    if (ceiling !== lastCeiling) {
      lastCeiling = ceiling
      overrideLimit = null
      return ceiling
    }
    return overrideLimit !== null ? Math.min(ceiling, overrideLimit) : ceiling
  }
  let lastAt = now()
  let day, used, otherUsed
  openDay(dayKey(lastAt, resolveTimezone()))

  function metaKey(d) {
    return `willpower:${d}`
  }

  // 仅有一份时沿用已有键，两份并存时合计核额、新消耗只增 ISO 键。
  function openDay(today) {
    day = today
    used = otherUsed = 0
    if (!store) return
    const alt = alternateDay(today)
    const rows = store.prepare('SELECT key,value FROM meta WHERE key IN (?,?)').all(metaKey(today), metaKey(alt))
    if (rows.length === 1) day = rows[0].key.slice('willpower:'.length)
    if (rows.length === 2 && alt.length === 10) day = alt
    for (const row of rows) {
      const v = Number(row.value)
      if (!Number.isFinite(v) || v <= 0) continue
      used += v
      if (row.key !== metaKey(day)) otherUsed = v
    }
  }

  function roll() {
    // 校时回拨时不再领取前一天的配额。
    lastAt = Math.max(lastAt, now())
    const today = dayKey(lastAt, resolveTimezone())
    if (!sameDay(today, day)) openDay(today)
  }

  function remaining() {
    roll()
    return Math.max(0, currentLimit() - used)
  }

  // 自动克制的有效程度，按当下状态计算，无额外计时器或可透支的第二份额度。
  // 清醒、平静且额度完整时保留原力度。显式否决只走 spend()。
  function reserve({ energy = 1, stress = 0, valence = 0, arousal = 0 } = {}) {
    const cap = currentLimit()
    const left = remaining()
    if (!left || !cap) return 0
    const strain = Math.max(unit(stress), unit(-valence) * unit(arousal))
    return (.75 + .25 * left / cap) * (.5 + .5 * unit(energy, 1)) * (1 - .4 * strain)
  }

  /**
   * 消耗 1 点意志力（表示「这次否决生效了」）。
   * @returns {{ ok: boolean, remaining: number }}
   *   ok=false 表示耗尽或额度为 0，调用方据此放行。
   */
  function spend() {
    roll()
    const cap = currentLimit()
    if (cap === 0) return { ok: false, remaining: 0 }   // 0 = 永不否决：没有否决配额，直接放行
    if (used >= cap) return { ok: false, remaining: 0 }
    used += 1
    if (store) {
      try {
        store.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .run(metaKey(day), String(used - otherUsed))
      } catch { /* 落不了库不阻断否决，但也不能假装落成功 */ }
    }
    return { ok: true, remaining: Math.max(0, cap - used) }
  }

  function snapshot() {
    roll()
    const cap = currentLimit()
    return { day, limit: cap, used, remaining: Math.max(0, cap - used) }
  }

  function loadState(s) {
    roll()
    lastCeiling = resolveCeiling()
    // 事务回滚后库内计数已还原。旧快照不能抹去之后已提交的否决，也不跨日结转。
    if (s?.day != null && !sameDay(day, s.day)) return snapshot()
    if (s && Number.isSafeInteger(s.used) && s.used >= 0) {
      openDay(day)
      used = Math.max(s.used, used)
    }
    if (s && Number.isSafeInteger(s.limit) && s.limit >= 0) overrideLimit = Math.min(lastCeiling, s.limit)
    return snapshot()
  }

  return { spend, remaining, reserve, snapshot, loadState }
}
