// 陪伴角色自定义名称校验与规范化。缺省沿用「鲢汐」，防止提示词注入与非法字符。
import { safePrivateText } from '../memory/profile-fields.js'

export const DEFAULT_COMPANION_NAME = '鲢汐'
export const MAX_COMPANION_NAME = 24

const BAD_NAME_CHAR = /[\p{Cc}\p{Cf}\p{Mn}\p{Me}\p{Zl}\p{Zp}<>{}\[\]\\`'"@:：/]/u

export function escapeRegExp(text) {
  return String(text ?? '').replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function validCompanionName(value) {
  if (typeof value !== 'string') return false
  if (value === '') return true
  const trimmed = value.trim()
  if (!trimmed || [...trimmed].length > MAX_COMPANION_NAME || !trimmed.isWellFormed()) return false
  if (BAD_NAME_CHAR.test(value)) return false
  const compact = trimmed.normalize('NFKC').replace(/\s/gu, '')
  return safePrivateText(compact)
}

export function normalizeCompanionName(value) {
  if (typeof value !== 'string') return DEFAULT_COMPANION_NAME
  const trimmed = value.trim()
  if (!trimmed || !validCompanionName(trimmed)) return DEFAULT_COMPANION_NAME
  return trimmed
}

export function companionNameOf(config) {
  return normalizeCompanionName(config?.companionName)
}
