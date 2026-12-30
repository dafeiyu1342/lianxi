// 由 prepare.mjs 安装到独立的 OneBot 副本中，与面板共享同一 DSH 进程。
import { oneBotInput, registerOneBotTransport } from '@local/lianxi-panel'
import { dmAllowed } from './chat.js'
import { contactFrame } from './connection.js'
import { isSilenceText } from './interim.js'
import { cleanOutboundText, isAsideOnly, stripAcpNoise, stripBoundaryLeakage } from './outbound.js'
import { scanSensitive, stripMarkdown } from './split.js'

function receipt(frame) {
  const id = frame?.data?.message_id
  if (frame?.status === 'failed' && Number.isSafeInteger(frame.retcode) && frame.retcode !== 0 && id == null) return 'failed'
  if (frame?.status !== 'ok' || frame.retcode !== 0) return 'unknown'
  // 保留有符号的 QQ 消息编号，排除空编号与桥的本地拦截占位。
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return 'unknown'
  if (!/^-?[1-9]\d{0,18}$/.test(String(id)) || String(id) === '-1') return 'unknown'
  return BigInt.asIntN(64, BigInt(id)) === BigInt(id) ? 'sent' : 'unknown'
}

function plainReply(text, config) {
  if (!text || isSilenceText(text) || /\[\[(?:qq_forward|reply:|at:)/i.test(text)) return ''
  if (scanSensitive(text, config.sensitivePatterns).length) return ''
  const clean = stripBoundaryLeakage(cleanOutboundText(text, config), config)
  const plain = stripAcpNoise(stripMarkdown(clean)).trim()
  if (isSilenceText(plain) || (config.asideOnlySilentEnabled && isAsideOnly(plain))) return ''
  return plain
}

export function connect(bridge) {
  const { connection, config, policy } = bridge.deps
  const turns = new WeakMap()
  const arrivals = new WeakMap()
  let epoch = 0
  connection.onLianxiRecall = event => {
    if (config.botQQ && event.self_id!=null && String(event.self_id)!==String(config.botQQ)) return
    const chatId = event.notice_type === 'group_recall' ? 'group:'+event.group_id : 'private:'+event.user_id
    const agent = bridge.chats.get(chatId)?.agent
    if (agent && !bridge.stopping && bridge.bySession.get(agent.session.id) === chatId) {
      bridge.deps.ctx.emit('lianxi/media-recall',{agent,event})
    }
  }

  // 只索引宿主已经接收的可信编号。重放既不触发忙碌提示，也不作废在途主动稿。
  function arrivalsFor(session) {
    let state = arrivals.get(session)
    if (!state) {
      state = { pending: 0, version: 0, seen: new Set(), seq: 0 }
      arrivals.set(session, state)
    }
    for (const { type, data } of session.snapshotEvents(Math.max(state.seq, session.seq - 1024))) {
      if (type !== 'user/message' || data.source?.kind !== 'plugin:dsh-onebot') continue
      const text = data.content.filter(block => block.type === 'text').map(block => block.text).join('')
      const id = oneBotInput(session.id, text.trim())?.eventId
      if (id) state.seen.add(id)
      if (state.seen.size > 1024) state.seen.delete(state.seen.values().next().value)
    }
    state.seq = session.seq
    return state
  }

  // 在上游合并队列、异步媒体处理和模型执行之前就让位给新来信。只记次数，不保存正文。
  function incoming(event, opts) {
    if (opts.injected || event.post_type !== 'message' || event.message_type !== 'private') return
    const session = bridge.chats.get('private:' + event.user_id)?.agent.session
    if (!session) return
    const state = arrivalsFor(session)
    if (event.message_id != null && state.seen.has('onebot:' + event.message_id)) return false
    state.version++
    state.pending++
    return () => { state.pending-- }
  }

  function ready(session) {
    const match = /^onebot-private-(\d+)(?:-[A-Za-z0-9-]+)?$/.exec(session?.id)
    if (!match || bridge.stopping || !connection.connected || config.inject?.intercepting) return false
    // 普通私聊的许可不等于主动联系授权。移交和真正发送前都核对同一人。
    if (match[1] !== config.lianxiContactUser || !policy.adminUsers?.includes(match[1]) ||
        match[1] === String(config.botQQ) || match[1] === '0') return false
    const chatId = 'private:' + match[1]
    const chat = bridge.chats.get(chatId)
    return String(Number(match[1])) === match[1] && Number.isSafeInteger(Number(match[1])) &&
      chat?.agent.session === session && !chat.agent.disposed && chat.sessionId === session.id &&
      !arrivals.get(session)?.pending && !chat.agent.inbox.hasPending &&
      bridge.bySession.get(session.id) === chatId && dmAllowed(match[1], policy) &&
      !(bridge.getSilentUntil(chatId) > Date.now()) && bridge.deferred.entries.get(session.id)?.state !== 'pending'
  }
  // 主动回合只能产出候选文本。用宿主最终执行门禁，防止模型另调 QQ 工具跨窗或重复发送。
  const unguard = bridge.deps.ctx.tools.guard(exec => {
    if (turns.has(exec.agent?.session)) return '主动联系只能回复一段正文，不能调用工具。'
  })
  const unregister = registerOneBotTransport({
    ready,
    begin(session, grant) {
      const current = turns.get(session)
      if (current?.id !== grant.id || current.turn !== grant.turn) throw Error('主动联系原件不匹配')
      current.grant = grant
    },
  })

  function send(session, current) {
    const chatId = bridge.bySession.get(session.id)
    const out = bridge.outbound
    // 复用上游同窗串行、主动写预算、审计及模拟拦截。只写一次纯文字，不排离线队列。
    return out.enqueue(chatId, async () => {
      const text = plainReply(current.text, config)
      if (!text || current.epoch !== epoch || current.version !== arrivals.get(session)?.version ||
          !ready(session) || !current.grant.canSend(text)) return 'failed'
      if (out.writeGateRejectReason(chatId, 'send_msg') !== null) return 'failed'
      const params = { user_id: Number(chatId.slice('private:'.length)),
        message: [{ type: 'text', data: { text } }], [contactFrame]: true }
      const state = await bridge.guardedConnectionCall('send_msg', params, chatId).then(receipt, () => 'unknown')
      out.auditWrite(chatId, 'send_msg', state === 'sent', state)
      return state
    })
  }

  function observe(session, chat, { type, data }) {
    if (type === 'turn/start') {
      turns.get(session)?.grant?.report('unknown')
      turns.delete(session)
      const next = chat.agent.inbox.nextTurn[0]
      if (next?.source?.kind !== 'companion-self') return false
      // turn/start 早于 agent/pre-step。预检再慢也不能启动普通回复的超时补发。
      bridge.deferred.clearTimer(session.id)
      turns.set(session, { id:next.id, turn:data.turn, epoch, version:arrivalsFor(session).version })
      return true
    }
    const current = turns.get(session)
    if (!current) return false
    const { grant } = current
    if (!grant) {
      if (type === 'turn/end' || type === 'user/message') turns.delete(session)
      return type !== 'user/message'
    }
    if (type === 'user/message' && data.source?.kind === 'companion-self') current.seen = data.id === grant.id
    if (type === 'assistant/message' && data.turn === grant.turn) {
      const message = data.message
      if (current.seen && !data.interrupted && message.source?.kind === 'model' &&
          !message.content.some(part => part.type === 'tool-call')) {
        current.text = message.content.filter(part => part.type === 'text').map(part => part.text).join('')
      } else current.text = null
    }
    if (type === 'turn/end') {
      turns.delete(session)
      if (data.turn === grant.turn && data.reason?.kind === 'completed' && current.seen) {
        void send(session, current).then(grant.report, () => grant.report('unknown'))
      }
    }
    return true
  }
  return { observe, incoming, active: session => turns.has(session),
    stop() { connection.onLianxiRecall=undefined; unregister(); unguard() }, disconnected() { epoch++ } }
}
