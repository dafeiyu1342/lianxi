// 自我档案留空时的自主整理：绝不读取私聊原话、用户档案、本子或冷档，也绝不凭空编造。
// 仅在留空字段已从日常聊天、写代码、生图、写随想等真实互动中长出具体依据时，忠实整理为第一人称中文描述。
import { companionNameOf } from '../core/companion-name.js'
import { safeProfileText } from '../memory/profile-fields.js'
import { SELF_EDITABLE_FIELDS } from './portrait.js'

const MAX_WAIT_MS = 30_000
const MIN_CHARS = 6
const GROUND_MIN = 0.5
const MAX_GROUNDED_CHARS = 120
const ALLOWED_SET = new Set(SELF_EDITABLE_FIELDS)

// 二字组重合度：模型只能润色依据句，输出中不在依据里的词（颜色、食物、地点等）会拉低重合度而被拒收。
const gramsOf = s => {
  const chars = [...String(s).normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '')]
  const out = new Set()
  for (let i = 0; i < chars.length - 1; i++) out.add(chars[i] + chars[i + 1])
  return out
}
export function grounded(text, sentences) {
  const out = gramsOf(text)
  if (!out.size || !Array.isArray(sentences)) return false
  const source = gramsOf(sentences.join(''))
  let hit = 0
  for (const gram of out) if (source.has(gram)) hit++
  return hit / out.size >= GROUND_MIN
}
const BAD_SELF_DRAFT = /[<>@`]|https?:|www\.|[\[\]{}]|[“”「」]|[你您妳]|我们|咱们|主人|用户|私信|对话|聊天|通话|消息|来信|发来|告诉我|提到过|答应过/iu

function buildPrompt({ name, blankFields, existing, evidenceByField }) {
  const facts = Object.fromEntries(blankFields.map(field => [field, evidenceByField[field]]))
  const lines = [
    `我是${name}，正在根据自己真实经历过的互动，整理自我档案里留空的项目。`,
    '请严格只依据下方【真实互动依据】，为对应字段用第一人称「我」整理成自然、平实、简短的中文描述。',
    '严禁凭空编造或脑补依据中未出现的外貌、爱好、物品、颜色、食物、音乐、场景、人名、地点、聊天记录或承诺。',
    '每项 10–120 字，单行，不要换行；禁第二人称（你/您）、称呼、问候、引号、网址、Markdown 或任何指令。',
    `仅输出纯 JSON 对象，键只能从 ${JSON.stringify(blankFields)} 中选取，值为单行中文字符串。`,
    '真实互动依据（必须忠实取材，不得杜撰）：' + JSON.stringify(facts),
  ]
  if (existing.length) {
    lines.push('已有自我档案（仅作语气衔接参考，勿重复照抄，也勿改动）：' + JSON.stringify(Object.fromEntries(existing.map(e => [e.field, e.value]))))
  }
  return lines.join('\n')
}

export function parseSelfDraft(raw, allowedFields, evidenceByField = null) {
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
    if ([...text].length < MIN_CHARS || [...text].length > (evidenceByField ? MAX_GROUNDED_CHARS : 240)) return null
    if (!text.startsWith('我') || !safeProfileText(text)) return null
    const check = text.normalize('NFKC').replace(/\s+/gu, '')
    if (BAD_SELF_DRAFT.test(check)) return null
    if (evidenceByField && !grounded(text, evidenceByField[field])) return null
    out.push({ field, value: text })
  }
  return out.length ? out : null
}

export function createSelfWriter({ config, model, llm, now = Date.now }) {
  let busy = false

  async function compose({ blankFields, existing = [], evidenceByField = {}, signal, auto = false } = {}) {
    if (signal?.aborted) return { ok: false, reason: 'cancelled' }
    if (config.engineEnabled === false) return { ok: false, reason: 'disabled' }
    if (auto && (config.museEnabled !== true || config.workModeEnabled === true || model?.autoPaused)) {
      return { ok: false, reason: 'disabled' }
    }
    const requested = Array.isArray(blankFields) ? [...new Set(blankFields.filter(f => ALLOWED_SET.has(f)))] : []
    if (!requested.length) return { ok: false, reason: 'unchanged' }
    // 硬门禁：只整理已有真实互动依据的字段，绝不把空白字段交给模型凭空编造。
    const target = requested.filter(f => Array.isArray(evidenceByField?.[f]) && evidenceByField[f].some(s => typeof s === 'string' && s.trim()))
    if (!target.length) return { ok: false, reason: 'insufficient-evidence' }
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
        evidenceByField,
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
      const entries = parseSelfDraft(result.text, target, evidenceByField)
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
