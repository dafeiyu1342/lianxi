// 模型只能逐项选取完整事实句。空白、私人设定、聊天和作品正文都不进入请求。
import { safeProfileText } from '../memory/profile-fields.js'
import { SELF_EDITABLE_FIELDS } from './portrait.js'

const writable = new Set(SELF_EDITABLE_FIELDS.filter(field => field !== '形象'))
const fail = reason => ({ ok:false, reason })

export function grounded(text, sentences) {
  if (typeof text !== 'string' || !text || !Array.isArray(sentences)) return false
  const chosen = text.split(/(?<=。)/u)
  return new Set(chosen).size === chosen.length && chosen.every(line => sentences.includes(line))
}

export function parseSelfDraft(raw, allowedFields, evidenceByField) {
  if (typeof raw !== 'string' || raw.length > 4000 || !Array.isArray(allowedFields) || !evidenceByField) return null
  const trimmed = raw.trim()
  const fenced = /^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60{3}$/iu.exec(trimmed)
  const json = fenced ? fenced[1] : trimmed
  let obj
  try { obj = JSON.parse(json) } catch { return null }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
  // 只允许单层字符串对象。JSON.parse 会覆盖重键，额外核对实际键的数量。
  const keys = [...json.matchAll(/"(?:\\.|[^"\\])*"\s*:/gu)]
  if (keys.length !== Object.keys(obj).length) return null
  const entries = []
  for (const [field, value] of Object.entries(obj)) {
    if (!writable.has(field) || !allowedFields.includes(field) || !safeProfileText(value) ||
        !grounded(value, evidenceByField[field])) return null
    entries.push({field,value})
  }
  return entries.length ? entries : null
}

export function createSelfWriter({ config, model, llm }) {
  let active
  async function compose({ blankFields, evidenceByField, signal, reserve }) {
    if (signal?.aborted) return fail('cancelled')
    if (active) return fail('busy')
    const fields = blankFields.filter(f => writable.has(f) && evidenceByField[f]?.length)
    if (!fields.length) return fail('insufficient-evidence')
    if (!config.engineEnabled || !config.auditEnabled || config.workModeEnabled ||
        (reserve && (!config.museEnabled || model.autoPaused))) return fail('disabled')
    if (!config.modelEnabled || !model.connected()) return fail('not-connected')
    if (!llm.checkBudget('daily','muse')) return fail('budget')
    const timeoutMs = Math.min(config.modelTimeoutMs, 30_000)
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) return fail('disabled')
    const facts = Object.fromEntries(fields.map(field => [field, evidenceByField[field]]))
    const prompt = [
      '请整理我的自我档案。每项只能从同名字段中选一句或几句完整原句，按自然顺序连接。',
      '只输出 JSON 对象，键为字段名，值为选中的原句。不得增删字词、跨项挪用或编造。没把握的项请省略。',
      JSON.stringify(facts),
    ].join('\n')
    const controller = new AbortController()
    const merged = AbortSignal.any([signal,model.signal,controller.signal].filter(Boolean))
    if (merged.aborted) return fail('cancelled')
    active = controller
    try {
      if (reserve && !reserve()) return fail('limit')
      const result = await llm.call(prompt, {
        purpose:'muse', gate:'daily', timeoutMs, signal:merged, includeMeta:true,
      })
      if (merged.aborted || !model.connected() || !config.modelEnabled) return fail('cancelled')
      if (!result.ok) {
        if (result.errorCode === 'aborted') return fail('cancelled')
        return fail(['budget','timeout'].includes(result.errorCode) ? result.errorCode : 'unavailable')
      }
      if (result.truncated) return fail('bad-response')
      const entries = parseSelfDraft(result.text, fields, facts)
      return entries ? {ok:true,entries} : fail('bad-response')
    } finally {
      active = null
    }
  }
  return {compose, interrupt:()=>active?.abort()}
}
