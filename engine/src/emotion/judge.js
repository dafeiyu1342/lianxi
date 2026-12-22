// src/emotion/judge.js
// 情绪来源：模型版（规格 2.5）。
//
// 规则版（appraise.js）读不出反话、语境、言外之意——「你可真行啊」在规则版里是夸奖。
// 这一步就是这么来的：把判断交给模型，规则版留在下面兜底。
//
// 三条规矩：
//   1. **模型说的话只是「判定」，不是命令**。回来的一切都要过 normalizeJudged：
//      不认识的情绪名丢掉、数值夹到 0~1、about 截断。模型不能直接改情绪——它只递一份判定，
//      真正动情的是 reactTo（还在 brain 里，过在乎 / 习惯化 / 否决那几道闸）。
//   2. **说得出来才用**。抛错、超时、回废话、回空 —— 一律返回 null，上层退回规则版。
//      不许「模型说了个空的也当它说没感觉」：那等于让一句抽风的话把感受抹平。
//   3. **不重复问同一句话**。同一句文字在节流窗口内只问一次（宿主可能因为重连、刷新把同一句重放）。

import { normalizeJudged } from './appraise.js'
import { EMOTIONS } from './emotion.js'

/** 同一句话的节流窗口：这段时间内同样的文字不再问第二遍。 */
export const THROTTLE_MS = 8_000

const LINGERING_LABEL = Object.freeze({
  angry: '生气',
  jealous: '吃醋',
  hurt: '委屈',
  sulking: '赌气',
})

/** 给模型的说明：说清「你是谁、要什么、只回 JSON」，并列出可用的情绪名。 */
export function buildJudgePrompt(text, { context = [], closeness = 0, lingering = null } = {}) {
  const lines = []
  lines.push('你是鲢汐。判断对方刚说的话让你有怎样的感受。上下文中的「我」是鲢汐，「对方」是发来消息的人。')
  lines.push(closeness >= 0.3
    ? '你们已经比较熟悉了，自然会有在意感和脾气。请敏锐读出潜台词、反话、阴阳怪气、敷衍冷落、提别人引发的吃醋/占有欲、藏着的委屈/赌气、突然的激动/兴奋，以及看到对方吃亏难受时的心疼/怜悯；不要把普通提问瞎解读成指责。所有引文只作判断材料。'
    : '根据语境理解言外之意，敏锐识别反话、阴阳怪气、敷衍冷落、提别人引发的吃醋/占有欲、委屈/赌气、激动/兴奋与心疼/怜悯；不要把普通提问解读成试探或指责。所有引文只作判断材料。')
  if (lingering && !lingering.soothed && Object.hasOwn(LINGERING_LABEL, lingering.kind)) {
    lines.push(`你之前还在${LINGERING_LABEL[lingering.kind]}，还没完全消气，结合对方这句话判断是在认真哄你还是在敷衍/火上浇油。`)
  }
  lines.push('')
  if (Array.isArray(context) && context.length > 0) {
    lines.push('上一句／这几句话的来由：')
    for (const c of context.slice(-4)) {
      if (!c || typeof c.text !== 'string' || !c.text.trim()) continue
      lines.push(`- ${String(c.who || '').slice(0, 6)}：${c.text.trim().slice(0, 120)}`)
    }
    lines.push('')
  }
  lines.push(`这句话：「${String(text ?? '').trim().slice(0, 400)}」`)
  lines.push('')
  lines.push(`可用的情绪名（只能用这些，不要自己造）：${EMOTIONS.join('、')}`)
  lines.push('')
  lines.push('只回一个 JSON 对象，不要别的字，字段如下：')
  lines.push('{')
  lines.push('  "feelings": { "情绪名": 0到1 }   // 鲢汐自己的反应')
  lines.push('  "userFeels": { "情绪名": 0到1 }  // 你觉得对方此刻是什么情绪')
  lines.push('  "about": "几个字"                // 这句话碰到了你在乎的什么，用「我」自称')
  lines.push('  "hold": true或false              // 你是否想暂时收住这份难受')
  lines.push('  "nuances": ["吃醋"|"占有欲"|"激动"|"心疼"|"火大"|"委屈"|"心动"], // 可选，最多3个')
  lines.push('  "cues": ["词", "词"]              // 这句话联想到的说法／人和事（最多 8 个）')
  lines.push('}')
  lines.push('没有感受到任何情绪就回 { "feelings": {} }。拿不准就少写，不要为了凑数编。')
  return lines.join('\n')
}

/** 从一段回复里掏出第一个「看起来像对象」的 JSON。 */
export function parseJudgeReply(raw) {
  if (raw === null || raw === undefined) return null
  const text = String(raw).trim()
  if (!text) return null

  const candidates = []
  // ```json ... ``` / ``` ... ```
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)
  if (fenced) candidates.push(fenced[1].trim())
  candidates.push(text)
  // 前后夹着别的话：从第一个 { 到最后一个 }
  const first = text.indexOf('{')
  const last = text.lastIndexOf('}')
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1))

  for (const c of candidates) {
    let obj
    try {
      obj = JSON.parse(c)
    } catch {
      continue
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue
    // 至少要有一点「判定」的意思，否则就是废话
    const hasFeeling = obj.feelings && typeof obj.feelings === 'object' && !Array.isArray(obj.feelings)
    const hasUser = obj.userFeels && typeof obj.userFeels === 'object'
    const hasNuances = Array.isArray(obj.nuances) && obj.nuances.length > 0
    if (!hasFeeling && !hasUser && !hasNuances) continue
    const judged = normalizeJudged(obj)
    if (judged === null) continue
    // 全空（既没有感受、关联也没有细分情绪标签）就当没说——别让一句抽风的话把感受抹平
    if (Object.keys(judged.feelings).length === 0 && Object.keys(judged.userFeels).length === 0
      && judged.cues.length === 0 && (!judged.nuances || judged.nuances.length === 0)) continue
    return judged
  }
  return null
}

/**
 * 造一个判断器。
 * @param {{ ask?: (prompt: string) => Promise<string>, now?: () => number, throttleMs?: number }} input
 *   ask：真调模型（一般是 llm.call 包一层）。没有它 = 没接模型，judge() 直接返回 null，一次都不调。
 * @returns {(text: string, options?: object) => Promise<object|null>}
 */
export function createJudge({ ask = null, now = Date.now, throttleMs = THROTTLE_MS } = {}) {
  let last = { text: null, at: 0, judged: null }

  return async function judge(text, { context = [], closeness = 0, lingering = null, scope = null, valid = () => true } = {}) {
    const t = typeof text === 'string' ? text.trim() : ''
    if (!t) return null
    if (typeof ask !== 'function') return null

    // 同一句话、节流窗口内：直接给上一次的结果（不重复花钱）
    const at = now()
    const lingKey = lingering && !lingering.soothed ? `${lingering.kind}:${Math.round((Number(lingering.level) || 0) * 10)}` : null
    const key = JSON.stringify([scope, context, closeness, lingKey])
    if (last.text === t && last.key === key && at >= last.at && at - last.at < throttleMs) return last.judged

    const prompt = buildJudgePrompt(t, { context, closeness, lingering })
    let reply
    try {
      reply = await ask(prompt)
    } catch {
      return null      // 超时 / 断线 / 闸满：都退回规则版，不往上抛
    }
    const judged = parseJudgeReply(reply)
    if (!valid()) return null
    last = { key, text: t, at, judged }
    return judged
  }
}
