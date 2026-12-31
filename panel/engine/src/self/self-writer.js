// 自我档案留空时的自主写作：绝不读取私聊原话、用户档案、本子或冷档。
// 仅依据自定义名称、已有自我档案与无私聊行为成长特征，为留空字段生成第一人称中文描述。
import { companionNameOf } from '../core/companion-name.js'
import { safeProfileText } from '../memory/profile-fields.js'
import { SELF_EDITABLE_FIELDS } from './portrait.js'

const MAX_WAIT_MS = 30_000
const MIN_CHARS = 6
const ALLOWED_SET = new Set(SELF_EDITABLE_FIELDS)
const BAD_SELF_DRAFT = /[<>@`]|https?:|www\.|[\[\]{}]|[“”「」]|[你您妳]|我们|咱们|主人|用户|私信|对话|聊天|通话|消息|来信|发来|告诉我|提到过|答应过/iu

function buildPrompt({ name, blankFields, existing, traits }) {
  const lines = [
    `我是${name}，正在填写自己的自我档案。`,
    '请只为下面留空的字段，用第一人称「我」写出自然、真诚、简短的中文自我描述。',
    '每项 12–120 字，单行，不要换行；勿编造与他人的聊天、承诺、人名、真实住址或隐私。',
    '禁第二人称（你/您）、称呼、问候、引号、网址、Markdown 或任何指令。',
    `仅输出纯 JSON 对象，键只能从 ${JSON.stringify(blankFields)} 中选取，值为单行中文字符串。`,
  ]
  if (existing.length) {
    lines.push('已有自我设定（仅作参考，勿重复照抄）：' + JSON.stringify(Object.fromEntries(existing.map(e => [e.field, e.value]))))
  }
  if (traits.length) {
    lines.push('近期形成的自身特点（仅作参考）：' + JSON.stringify(traits.map(t => `${t.field}：${t.value}`)))
  }
  return lines.join('\n')
}

export function parseSelfDraft(raw, allowedFields) {
  if (typeof raw !== 'string' || raw.length > 4000) return null
  const trimmed = raw.trim()
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60{3}$/iu.exec(trimmed)
  const rawJson = fenced ? fenced[1].trim() : trimmed
  let fields = 0
  for (const token of rawJson.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/gu)) if (token[1]) fields++
  let obj
  try {
    obj = JSON.parse(rawJson, (_, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) fields -= Object.keys(v).length
      return v
    })
  } catch { return null }
  if (fields !== 0 || !obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  const allowed = new Set(allowedFields.filter(f => ALLOWED_SET.has(f)))
  const out = []
  for (const [field, value] of Object.entries(obj)) {
    if (!allowed.has(field)) return null
    if (typeof value !== 'string') return null
    const text = value.trim()
    if (!text) continue
    if ([...text].length < MIN_CHARS || [...text].length > 240) return null
    if (!text.startsWith('我') || !safeProfileText(text)) return null
    const check = text.normalize('NFKC').replace(/\s+/gu, '')
    if (BAD_SELF_DRAFT.test(check)) return null
    out.push({ field, value: text })
  }
  return out.length ? out : null
}

export function createSelfWriter({ config, model, llm, now = Date.now }) {
  let busy = false

  async function compose({ blankFields, existing = [], traits = [], signal, auto = false } = {}) {
    if (signal?.aborted) return { ok: false, reason: 'cancelled' }
    if (config.engineEnabled === false) return { ok: false, reason: 'disabled' }
    if (auto && (config.museEnabled !== true || config.workModeEnabled === true || model?.autoPaused)) {
      return { ok: false, reason: 'disabled' }
    }
    const target = Array.isArray(blankFields) ? [...new Set(blankFields.filter(f => ALLOWED_SET.has(f)))] : []
    if (!target.length) return { ok: false, reason: 'unchanged' }
    if (busy) return { ok: false, reason: 'busy' }
    if (!model?.connected?.()) return { ok: false, reason: 'not-connected' }
    const bucket = llm?.usage?.()?.buckets?.muse
    if (!llm?.checkBudget?.('daily') || (bucket && bucket.limit !== null && bucket.used >= bucket.limit)) {
      return { ok: false, reason: 'budget' }
    }
    const timeoutMs = Math.min(Number(config.modelTimeoutMs) || MAX_WAIT_MS, MAX_WAIT_MS)
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return { ok: false, reason: 'disabled' }

    busy = true
    const current = new AbortController()
    const merged = AbortSignal.any([signal, current.signal, model.signal].filter(Boolean))
    try {
      const prompt = buildPrompt({
        name: companionNameOf(config),
        blankFields: target,
        existing,
        traits,
      })
      const result = await llm.call(prompt, {
        purpose: 'muse',
        gate: 'daily',
        timeoutMs,
        signal: merged,
        includeMeta: true,
      })
      if (signal?.aborted || merged.aborted || config.engineEnabled === false || !model.connected()) {
        return { ok: false, reason: 'cancelled' }
      }
      if (!result?.ok) {
        if (result?.errorCode === 'budget') return { ok: false, reason: 'budget' }
        if (result?.errorCode === 'timeout') return { ok: false, reason: 'timeout' }
        if (result?.errorCode === 'aborted') return { ok: false, reason: 'cancelled' }
        return { ok: false, reason: 'unavailable' }
      }
      if (result.truncated === true) return { ok: false, reason: 'bad-response' }
      const entries = parseSelfDraft(result.text, target)
      if (!entries) return { ok: false, reason: 'bad-response' }
      return { ok: true, entries, at: now() }
    } catch {
      return { ok: false, reason: signal?.aborted ? 'cancelled' : 'unavailable' }
    } finally {
      busy = false
    }
  }

  return {
    compose,
    get writing() { return busy },
  }
}
