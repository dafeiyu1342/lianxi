// src/core/willpower.js
// 意志力（规格 v1.3 §3.4 铁律①）：否决权的每日配额。
//
// 否决（speakIntent 发出前 / receive 感受后 / sleepCycle 前）都要消耗意志力；
// 一天最多否 N 次（默认 3），用完就放行——「意志力每日上限 N 次用完放行」。
// 落库（meta 表），跨天重置，重启不清零（和 llm 预算同一个口径）。

import { dayKey } from './day.js'

const unit = (v, fallback = 0) => Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback

export function createWillpower({ limit = 3, store = null, now = Date.now, timezone = null } = {}) {
  const ceiling = Number.isSafeInteger(Number(limit)) ? Math.max(0, Number(limit)) : 0
  limit = ceiling
  let lastAt = now()
  let day = dayKey(lastAt, timezone)
  let used = readStored(day)

  function metaKey(d) {
    return `willpower:${d}`
  }

  function readStored(d) {
    if (!store) return 0
    try {
      const row = store.prepare('SELECT value FROM meta WHERE key = ?').get(metaKey(d))
      const v = Number(row?.value)
      return Number.isFinite(v) && v > 0 ? v : 0
    } catch {
      return 0
    }
  }

  function roll() {
    // 校时回拨时不再领取前一天的配额。
    lastAt = Math.max(lastAt, now())
    const today = dayKey(lastAt, timezone)
    if (today !== day) {
      day = today
      used = readStored(today)   // 新的一天从头算，旧的一天留在库里不删
    }
  }

  function remaining() {
    roll()
    return Math.max(0, limit - used)
  }

  // 自动克制的有效程度，按当下状态计算，无额外计时器或可透支的第二份额度。
  // 清醒、平静且额度完整时保留原力度。显式否决只走 spend()。
  function reserve({ energy = 1, stress = 0, valence = 0, arousal = 0 } = {}) {
    const left = remaining()
    if (!left || !limit) return 0
    const strain = Math.max(unit(stress), unit(-valence) * unit(arousal))
    return (.75 + .25 * left / limit) * (.5 + .5 * unit(energy, 1)) * (1 - .4 * strain)
  }

  /**
   * 消耗 1 点意志力（表示「这次否决生效了」）。
   * @returns {{ ok: boolean, remaining: number }}
   *   ok=false 表示耗尽或额度为 0，调用方据此放行。
   */
  function spend() {
    roll()
    if (limit === 0) return { ok: false, remaining: 0 }   // 0 = 永不否决：没有否决配额，直接放行
    if (used >= limit) return { ok: false, remaining: 0 }
    used += 1
    if (store) {
      try {
        store.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
          .run(metaKey(day), String(used))
      } catch { /* 落不了库不阻断否决，但也不能假装落成功 */ }
    }
    return { ok: true, remaining: Math.max(0, limit - used) }
  }

  function snapshot() {
    roll()
    return { day, limit, used, remaining: Math.max(0, limit - used) }
  }

  function loadState(s) {
    roll()
    // 事务回滚后库内计数已还原。旧快照不能抹去之后已提交的否决，也不跨日结转。
    if (s?.day != null && s.day !== day) return snapshot()
    if (s && Number.isSafeInteger(s.used) && s.used >= 0) {
      used = Math.max(s.used, readStored(day))
    }
    if (s && Number.isSafeInteger(s.limit) && s.limit >= 0) limit = Math.min(ceiling, s.limit)
    return snapshot()
  }

  return { spend, remaining, reserve, snapshot, loadState }
}
