// src/core/bedtime.js
// 道晚安检测 —— 判断用户这句话是不是「要睡了」。
//
// 为什么单独一层：用户要睡，鲢汐要同步睡。但「晚安」和「我昨晚没睡好」
// 长得像，纯规则很容易误判（用户随口提一句，鲢汐就睡了）。
// 所以这里**宁可漏判，不误判**：只认非常明确的道晚安信号，其它一律不动。

import { DEFAULT_COMPANION_NAME, escapeRegExp, normalizeCompanionName } from './companion-name.js'

const immediate = /^(?:(?:鲢汐)?晚安(?:鲢汐|好梦)?|我去睡|我?(?:先|要)睡|我?(?:现在|这就)?(?:先|要)?去?睡(?:了|觉了?))[啦啊呀喽咯哦哟吧哈]*$/u
const farewell = /^(?:鲢汐|我?困了|明天见|好梦|做个好梦|(?:你也)?早点休息)[啦啊呀哦哟吧哈]*$/u

function bedtimeMatchers(who) {
  if (who === DEFAULT_COMPANION_NAME) return [immediate, farewell]
  const n = escapeRegExp(who)
  return [
    new RegExp(`^(?:(?:${n})?晚安(?:${n}|好梦)?|我去睡|我?(?:先|要)睡|我?(?:现在|这就)?(?:先|要)?去?睡(?:了|觉了?))[啦啊呀喽咯哦哟吧哈]*$`, 'u'),
    new RegExp(`^(?:${n}|我?困了|明天见|好梦|做个好梦|(?:你也)?早点休息)[啦啊呀哦哟吧哈]*$`, 'u'),
  ]
}

/**
 * @param {string} text 用户这句话
 * @param {string} [name] 陪伴角色自定义名称（缺省「鲢汐」）
 * @returns {boolean} 是否该同步入睡
 */
export function detectBedtime(text, name = DEFAULT_COMPANION_NAME) {
  const s = String(text ?? '').trim()
  const who = normalizeCompanionName(name)
  if (!s || s.includes('\0') || s.length > 24 + (s.includes(who) ? who.length : 0)) return false          // 太长的句子多半不是单纯道晚安

  // 只接受完整的即时告别。提醒、否定、转述和问句不能因中间出现“睡觉”就让她入睡。
  // 姓名里允许空格和点。先保护完整名字，再切分告别短语。
  const protectedName = /[ .]/u.test(who)
  const [imm, bye] = bedtimeMatchers(protectedName ? '\0' : who)
  const parts = (protectedName ? s.replaceAll(who, '\0') : s).split(/[，,。.!！~～…\s]+/u).filter(Boolean)
  return parts.some(part => imm.test(part)) && parts.every(part => imm.test(part) || bye.test(part))
}
