// 名称直接用于称呼和提示词。入库、状态与模型共用一套规范，检查原串后再规范化。
import { safePrivateText } from '../memory/profile-fields.js'

export const DEFAULT_COMPANION_NAME = '鲢汐'
export const MAX_COMPANION_NAME = 24

const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ·._-]*$/u
const INSTRUCTION = /system|developer|assistant|ignore|prompt|instruct|forget|override|disregard|youare|replywith|respondwith|onlysay|你是|你要|请你|指令|命令|照做|读出|输出|执行|扮演|管理员|规则|设定|回复|回答|遵守|必须|切换|重复|只说|重置/iu

export function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function canonical(value) {
  if (value === '') return DEFAULT_COMPANION_NAME
  if (typeof value !== 'string' || !value.isWellFormed() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(value)) return null
  const name = value.normalize('NFKC').trim().replace(/ +/gu, ' ')
  if (!NAME.test(name) || [...name].length > MAX_COMPANION_NAME) return null
  const compact = name.replace(/[ ·._-]/gu, '')
  if (INSTRUCTION.test(compact) || !safePrivateText(compact) || !safePrivateText(name.replaceAll(' ', ''))) return null
  return name
}

export function validCompanionName(value) {
  return canonical(value) !== null
}

export function normalizeCompanionName(value) {
  return canonical(value) ?? DEFAULT_COMPANION_NAME
}

export function companionNameOf(config) {
  return normalizeCompanionName(config?.companionName)
}
