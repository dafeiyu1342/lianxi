// 只处理当前 AgentLoop 请求。消息数组随后由宿主原有的 buildRequest 逻辑冻结。
const NAME = 'lianxi:cognition'
const OPEN = '<system-reminder>\n'
const CLOSE = '\n</system-reminder>'
const escapeClose = text => text.replace(/<\/system-reminder\s*>/gi, tag => '<\\' + tag.slice(1))
const body = sections => escapeClose(sections.map(section => section.text).join('\n\n'))

// 仅识别 DSH 0.3.0-rc.4 自己拼装的、仍带来源信息的两种快照。
// 不按「鲢汐」字样猜测来源，不改引文、工具结果、摘要或形状不明的旧数据。
function omitPrevious(message) {
  const source = message.source
  if (message.role !== 'user' || source?.kind !== 'runtime-context' || source.form !== 'snapshot') return message
  const { sections } = source
  if (!Array.isArray(sections) || !sections.some(s => s?.name === NAME)
    || !sections.every(s => typeof s?.name === 'string' && typeof s.text === 'string')) return message
  if (message.content?.length !== 1 || message.content[0]?.type !== 'text') return message
  const [block] = message.content
  const suffix = '\n\n' + body(sections) + CLOSE
  if (typeof block.text !== 'string' || !block.text.endsWith(suffix)) return message
  const prefix = block.text.slice(0, -suffix.length)
  if (prefix !== OPEN + 'The following information describes your current session:'
    && prefix !== OPEN + 'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.') return message
  const rest = sections.filter(s => s.name !== NAME)
  if (!rest.length) return null
  return {
    ...message, source: { ...source, sections: rest },
    content: [{ ...block, text: prefix + '\n\n' + body(rest) + CLOSE }],
  }
}

export const preparing = Object.freeze({ version: 1, phase: 'prepare' })

export function requestBrief(sessionId) {
  let accepted = false, reference = '', delivered
  const slot = Object.freeze({
    version: 1, phase: 'request',
    accept(id, value, onDelivery) {
      if (accepted || !sessionId || id !== sessionId || typeof value !== 'string') return
      accepted = true
      reference = value
      if (value && typeof onDelivery==='function') delivered=onDelivery
    },
  })
  return {
    slot,
    project(messages) {
      // 没有加载面板或宿主禁用了该动态贡献时，保持原请求。
      if (!accepted) return messages
      const next = []
      for (const message of messages) {
        const retained = omitPrevious(message)
        if (retained) next.push(retained)
      }
      // DSH RequestUserInput 无 Session id 和 source。它仅在请求中出现，不加入事件历史。
      if (reference) next.push({
        role: 'user',
        content: [{ type: 'text', text: OPEN + escapeClose(reference) + CLOSE }],
      })
      const confirm=delivered
      delivered=undefined
      confirm?.()
      return next
    },
  }
}
