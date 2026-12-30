import { claimsCompletion } from '../engine/src/core/outreach.js'

// DSH followup 只把 UserMessage 放进 next-turn。用消息 ID 与原会话关联，
// 不靠消息内容、昵称、时间相近或后来的一句“收到了”推断发送结果。
const own = message => message?.role === 'user' && message.source?.kind === 'companion-self'
export const hostContext = msg => msg?.role !== 'tool' && ['runtime-context', 'time-context', 'agent-instructions', 'skill-catalog', 'system-prompt', 'compact-checkpoint'].includes(msg?.source?.kind)

// 只有独立适配器持有传输能力。原桥会在断线后补发无原件编号的文本，不能用于主动联系。
const transports = new Set()
const oneBot = id => /^onebot-/i.test(id)

export function registerOneBotTransport(transport) {
  transports.add(transport)
  return () => transports.delete(transport)
}

function channel(session) {
  const matches = [...transports].filter(t => t.ready(session))
  return matches.length === 1 ? matches[0] : null
}

export function canHandoff(windowId, session) {
  return !oneBot(windowId) || !!channel(session)
}

export function createDeliveryObserver({ brain, sessionId, log }) {
  // 只跟踪已经交给本进程宿主的主动回合，结束即移除。不保留任何正文。
  const turns = new Map()
  let generation = 0

  function report(id, windowId, state) {
    if (!id || !windowId) return false
    try { return brain.reportSpeak?.(id, windowId, state) === true }
    catch { log?.warn?.('[nerve] 主动联系状态写入失败'); return false }
  }

  // 限定到一个已准入的原件。适配器既不能提交另一会话的编号，也不能宣称手机已送达。
  function beginContact(transport, input, id, windowId) {
    const revision = brain.experience.snapshot().revision
    const { session } = input.agent
    const lifetime = generation
    let claimed = false, finished = false
    transport.begin(session, {
      id, turn: input.turn,
      canSend(text) {
        if (claimed || finished || lifetime !== generation || input.signal?.aborted) return false
        if (typeof text !== 'string' || !text.trim() || text.length > 400 || claimsCompletion(text)) return false
        if (channel(session) !== transport || !brain.canTransmitSpeak(id, windowId, revision)) return false
        claimed = true
        return true
      },
      report(state) {
        if (finished || lifetime !== generation || !['sent', 'failed', 'unknown'].includes(state)) return false
        if (state === 'sent' && !claimed) return false
        finished = true
        return report(id, windowId, state)
      },
    })
  }

  function admit(input, decision) {
    const windowId = sessionId(input.agent)
    if (decision?.kind !== 'enter') {
      for (const m of input.messages ?? []) if (own(m)) report(m.id, windowId, 'failed')
      return decision
    }
    const messages = decision.messages ?? []
    if (!messages.some(own)) return decision
    // 旧消息的窗口已被拒绝、已过期或与真人输入合批时只移除主动消息，不阻止其他输入。
    const mixed = messages.some(m => !own(m) && !hostContext(m))
    let chosen = null
    const keep = messages.filter(message => {
      if (!own(message)) return true
      if (!chosen && !mixed && !input.signal?.aborted && windowId) {
        try {
          const transport = oneBot(windowId) ? channel(input.agent.session) : null
          if (oneBot(windowId) && (!transport || !Number.isSafeInteger(input.turn) || !brain.canTransmitSpeak)) {
            report(message.id, windowId, 'failed')
            return false
          }
          if (brain.admitSpeak?.(message.id, windowId)) {
            if (transport) beginContact(transport, input, message.id, windowId)
            chosen = message
            return true
          }
        } catch { log?.warn?.('[nerve] 无法核对主动联系，已停止处理该条') }
      }
      if (chosen?.id !== message.id && mixed) report(message.id, windowId, 'failed')
      return false
    })
    if (chosen && Number.isSafeInteger(input.turn)) {
      turns.set(windowId, { agent: typeof input.agent === 'object' ? new WeakRef(input.agent) : null,
        id: chosen.id, turn: input.turn, seen: false, output: false, partial: false, mixed: false })
    }
    return { ...decision, messages: !chosen && !mixed ? [] : keep }
  }

  function observe(windowId, event) {
    const data = event?.data
    if (event?.type === 'agent/inbox/spliced') {
      for (const message of data?.inserted ?? []) if (own(message)) report(message.id, windowId, 'queued')
      return
    }
    const current = turns.get(windowId)
    if (!current) return
    if (event.type === 'turn/start' && data?.turn !== current.turn) {
      turns.delete(windowId)
      report(current.id, windowId, 'unknown')
    } else if (event.type === 'user/message') {
      if (own(data) && data.id === current.id) current.seen = true
      else if (!hostContext(data)) current.mixed = true
    } else if (event.type === 'assistant/message' && current.seen && data?.turn === current.turn) {
      if (data.interrupted) current.partial = true
      else if (data.message?.source?.kind === 'model' && Array.isArray(data.message.content)) {
        const blocks = data.message.content
        current.output = blocks.some(c => c.type === 'text' && c.text?.trim()) && !blocks.some(c => c.type === 'tool-call')
      }
    } else if (event.type === 'turn/end' && data?.turn === current.turn) {
      turns.delete(windowId)
      // 完整的助手输出仅证明宿主生成了文本，不等于对外发送。被中断的片段更不能当作成功。
      const reason = data.reason?.kind
      const state = current.mixed || current.partial ? 'unknown'
        : reason === 'completed' && current.output ? 'output'
          : ['error', 'blocked', 'aborted'].includes(reason) && !current.output ? 'failed' : 'unknown'
      report(current.id, windowId, state)
    }
  }

  function disposed(agent) {
    const id = sessionId(agent)
    const current = turns.get(id)
    if (current?.agent?.deref() !== agent) return
    turns.delete(id)
    report(current.id, id, 'unknown')
  }

  function discarded({ agent, message }) {
    if (own(message)) report(message.id, sessionId(agent), 'failed')
  }

  // 仅传给已知的传输适配器。不注册为事件、模型工具或 Web 路由。
  function receipt(session, { id, state } = {}) {
    return ['sent', 'delivered', 'failed', 'unknown'].includes(state) && report(id, sessionId(session), state)
  }
  return { admit, observe, discarded, disposed, receipt, clear: () => { generation++; turns.clear() } }
}

// 跨过 followup 调用边界后，无响应或抛异常都不足以证明消息没有进入持久化队列。
export async function handoff(target, message, timeoutMs) {
  let timer
  const resultOf = value => value === undefined || value?.accepted === true ? 'queued'
    : value === false || value?.accepted === false ? 'failed' : 'unknown'
  try {
    const result = target.followup(message)
    if (typeof result?.then !== 'function') return resultOf(result)
    return await Promise.race([
      Promise.resolve(result).then(resultOf),
      new Promise(resolve => { timer = setTimeout(() => resolve('unknown'), timeoutMs) }),
    ])
  } catch { return 'unknown' }
  finally { clearTimeout(timer) }
}
