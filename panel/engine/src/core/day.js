// src/core/day.js
// 「哪一天」的判定 —— 日界必须明确，不能悄悄跟着运行机器的时区走。
//
// 背景：代码里几处按天做的事（练习天数、聊天天数、每日 musing 计数、每日深度整理日闸）
// 原来直接用 new Date().toDateString()，那是**机器本地日界**：同一瞬间在 UTC+8 和 UTC-5
// 是不同的一天，测试换台机器就会假过或假失败。
//
// 规则：
//   - 传了 timezone（IANA 名，和 config.timezone 同源）→ 用那个时区的日界
//   - 没传 → 保持机器本地日界（兼容既有行为与已存数据，不静默改变语义）

/**
 * @param {number} at - 时刻（ms）
 * @param {string|null} [timezone] - IANA 时区名；null/空 = 机器本地（沿用旧行为）
 * @returns {string} 作为分组键的“哪一天”
 */
import { dateIn } from './tz.js'

export function dayKey(at, timezone = null) {
  if (!timezone) return new Date(at).toDateString()
  // en-CA 给出 YYYY-MM-DD；固定格式，不受 locale 影响（格式化器缓存在 tz.js，不每次新建）
  return dateIn(at, timezone)
}

// 旧系统日期与显式时区的 ISO 日期只是同一日的两种写法。只转换标签，
// 不把历史日期重新解释为当前时区里的某个时刻。心跳反复比较时沿用最近一对。
let pair
export function alternateDay(day) {
  if (day === pair?.iso) return pair.legacy
  if (day === pair?.legacy) return pair.iso
  const date = new Date(day.length === 10 ? day + 'T00:00:00Z' : day + ' UTC')
  const [weekday, dd, mon, year] = date.toUTCString().split(' ')
  pair = { iso: date.toISOString().slice(0, 10), legacy: `${weekday.slice(0,3)} ${mon} ${dd} ${year}` }
  return day === pair.iso ? pair.legacy : pair.iso
}

export function sameDay(today, saved) {
  return today === saved || (typeof saved === 'string' && saved.length !== today.length && alternateDay(today) === saved)
}
