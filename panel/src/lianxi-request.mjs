import { createHash } from 'node:crypto'

// 只处理当前 AgentLoop 请求。消息数组随后由宿主原有的 buildRequest 逻辑冻结。
const NAME = 'lianxi:cognition'
const OPEN = '<system-reminder>\n'
const CLOSE = '\n</system-reminder>'
const escapeClose = text => text.replace(/<\/system-reminder\s*>/gi, tag => '<\\' + tag.slice(1))
const body = sections => escapeClose(sections.map(section => section.text).join('\n\n'))

// 仅识别 DSH 0.3.0-rc.4 和 0.4.0-rc.1 自己拼装的、仍带来源信息的两种快照。
// 不按「鲢汐」字样猜测来源，不改引文、工具结果、摘要或形状不明的旧数据。
const mixed = new WeakMap()
function omitPrevious(message) {
  const source = message?.source
  if (message?.role !== 'user' || source?.kind !== 'runtime-context' || source.form !== 'snapshot') return message
  if (mixed.has(message)) return mixed.get(message)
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
  const cleaned = {
    ...message, source: { ...source, sections: rest },
    content: [{ ...block, text: prefix + '\n\n' + body(rest) + CLOSE }],
  }
  // 宿主深冻结的混合快照可作为短工具续步的同一锚点。可变输入始终重验。
  if (Object.isFrozen(message) && Object.isFrozen(source) && Object.isFrozen(sections)
      && sections.every(Object.isFrozen) && Object.isFrozen(message.content) && Object.isFrozen(block)) {
    Object.freeze(rest)
    Object.freeze(cleaned.source)
    Object.freeze(cleaned.content[0])
    Object.freeze(cleaned.content)
    mixed.set(message, Object.freeze(cleaned))
  }
  return cleaned
}

export function withoutPrevious(messages) {
  let result
  for (let index = 0; index < messages.length; index++) {
    const item = omitPrevious(messages[index])
    if (item !== messages[index] && !result) result = messages.slice(0, index)
    if (result && item !== null) result.push(item)
  }
  return result ?? messages
}

export const preparing = Object.freeze({ version: 1, phase: 'prepare' })

// 同一轮只记位置和指纹。每次仍须由当前会话重新准入，不缓存原话或工具结果。
const positions=new WeakMap()
// 下轮不再带本轮参考，放在它后面的工具结果届时可能要重算。
// 按 DSH 两条消息及调用编号保守预留 256 字节，再计入本步内容。此估算不作计费统计。
const PAIR_OVERHEAD=256
function smallerToolStep(messages,offset,budget) {
  const pending=new Set()
  for (let i=offset;i<messages.length;i++) {
    const {role,content,source,toolCallId}=messages[i]
    const call=role==='assistant'
    if (!Array.isArray(content) || (call && pending.size)) return false
    if (!call && (role!=='tool' || source?.kind!=='tool' || source.callId!==toolCallId || !pending.delete(toolCallId))) return false
    for (const part of content) {
      if (part?.type==='text' && typeof part.text==='string') {
        budget-=Buffer.byteLength(part.text)
      } else if (call && part?.type==='tool-call' && typeof part.name==='string' && typeof part.arguments==='string'
          && typeof part.id==='string' && part.id && !pending.has(part.id)) {
        pending.add(part.id)
        budget-=PAIR_OVERHEAD+2*Buffer.byteLength(part.id)+Buffer.byteLength(part.name)+Buffer.byteLength(part.arguments)
      } else return false
      if (budget<=0) return false
    }
    if (call && !pending.size) return false
  }
  return !pending.size
}

function insertionPoint(messages,signal,sessionId,turn,generation,text) {
  if (!signal || !Number.isSafeInteger(turn) || !Number.isSafeInteger(generation)) return messages.length
  const budget=Buffer.byteLength(text)
  const end=messages.at(-1)
  if (!end || budget<=PAIR_OVERHEAD) {
    positions.delete(signal)
    return messages.length
  }
  const digest=createHash('sha256').update(text,'utf16le').digest('hex')
  const last=positions.get(signal)
  // DSH 追加工具事件时只复制数组。核对原消息对象即可兼容合法的无编号输入，不持有其正文。
  const reuse=last && last.sessionId===sessionId && last.turn===turn && last.generation===generation &&
    last.digest===digest && messages.length>=last.length && last.anchor.deref()===messages[last.offset-1] &&
    last.end.deref()===messages[last.length-1] &&
    smallerToolStep(messages,last.length,budget)
  const offset=reuse ? last.offset : messages.length
  const tail=new WeakRef(end)
  positions.set(signal,{sessionId,turn,generation,digest,anchor:reuse?last.anchor:tail,end:tail,offset,length:messages.length})
  return offset
}

export function requestBrief(sessionId,{signal,turn}={}) {
  let accepted = false, reference = '', delivered, validate
  const slot = Object.freeze({
    version: 1, phase: 'request', revalidate: true,
    accept(id, value, onDelivery, onValidate) {
      if (accepted || !sessionId || id !== sessionId || typeof value !== 'string') return
      accepted = true
      reference = value
      validate = onValidate
      if (value && typeof onDelivery==='function') delivered=onDelivery
    },
  })
  return {
    slot,
    project(messages,generation) {
      // 当前贡献被关闭、抑制或拒绝时仍要移除已核验的旧快照。
      const clean = withoutPrevious(messages)
      // 临发检查必须同步。失效等同收到空参考，剔除旧快照后既不回执也不恢复旧位置。
      if (reference && !signal?.aborted && validate !== undefined) {
        try { if (validate(signal) !== true) reference = '' }
        catch { reference = '' }
      }
      if (signal?.aborted) reference = ''
      if (!reference) {
        if (signal) positions.delete(signal)
        delivered = validate = undefined
        return clean
      }
      // DSH RequestUserInput 无 Session id 和 source。它仅在请求中出现，不加入事件历史。
      const next = clean === messages ? messages.slice() : clean
      next.splice(insertionPoint(next,signal,sessionId,turn,generation,reference),0,{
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
