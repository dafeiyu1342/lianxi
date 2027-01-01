// src/nerve.js
// 神经接线层（规格 v1.3 G1 / G3 / G5）：把 DSH 的消息流接到脑，只做「薄转发」。
//
// 分流表（G5）和传出路由（G3）的纯逻辑在引擎的 nerve-route.js；这里只调 ctx + brain，
// 不判断、不感受（G1 神经守门：脑自驱，神经只转发）。
//
// 优先在 agent/pre-step 获准后处理真人输入，DSH 会在构建请求前刷新动态上下文。
// session/event 负责旧宿主、回复与工具结果。主动消息只能送达原会话。
import { groupSessionFallback } from './onebot.js'
import { humanInput, legacyMediaReceipt, recalledMedia } from './media.js'
import { createHash, randomUUID } from 'node:crypto'
import { createDeliveryObserver, handoff, canHandoff, hostContext } from './nerve-delivery.js'
import { toolKind, toolReceipt } from './work-note.js'

export function createNerve({ ctx, brain, route, section = null, workNote = null, log = null, handoffTimeoutMs = 5000 }) {
  // 每轮仅保留当前真人输入的原件编号。即使预取缓存过期，也不借用后一轮的证据。
  const active = new Map()
  const disposed = new WeakSet()
  const formerSessions = new WeakSet()
  function retire(session) {
    if (session && typeof session === 'object') formerSessions.add(session)
  }
  let generation = 0
  const ownerRef = owner => owner && typeof owner === 'object' ? new WeakRef(owner) : undefined
  const belongs = (item,agent) => !item.owner || item.owner.deref() === agent || item.owner.deref() === agent.session
  const handled = new WeakMap()
  // 新宿主 append 时可能复制对象或补发 ID。以当前回合是否走过准入钩子选择唯一入口。
  const managed = new Set()
  const delivered = new Map()
  const recalled = new Set()
  const discarded = new WeakSet()
  const droppedMedia = new Map()
  const receivingMedia = new Map()
  let offRecall
  // 只保留本进程见证入队的编号和授权代次。重启或丢失凭据后不拿旧件学习或复盘。
  const reviewTickets=new Map()
  // 原生 followup 允许省略编号，取件前沿用同一冻结对象。只凭对象、原 Session 和原文校验一次。
  let unnumbered=new WeakMap()
  const witnessedInboxes=new Map()
  const legacySessions=new WeakSet()
  let lostWindow=false
  // DSH 的所有者 RPC 省略 principal，共享访问者保留自己的 principal。
  // 普通导入消息没有 RPC 凭据，不能把它归成主人。QQ 信封已由 humanInput 校验。
  function profileSpeaker(id,msg) {
    const source=msg.source
    if (source?.kind==='plugin:dsh-onebot') return 'qq'
    if (id.startsWith('onebot-') || (source?.principal && source.principal.kind!=='owner')) return 'guest'
    if (source?.principal?.kind==='owner' || (typeof source?.rpcId==='string' && source.rpcId.trim())) return 'owner'
    return undefined
  }
  // 老窗口仅在引擎首次核对归属时索取已验证的消息编号。不给档案复制历史正文。
  function ownerHistory(id,session) {
    if (session?.id!==id || typeof session.snapshotEvents!=='function') return []
    const ids=[]
    for (const {type,data} of session.snapshotEvents()) {
      if (type==='user/message' && route.routeIncoming(data.source?.kind)==='receive' &&
          profileSpeaker(id,data)==='owner' && typeof data.id==='string') ids.push(data.id)
    }
    return ids
  }
  const fingerprint=(msg,input)=>{
    const proof=[msg.source?.kind,msg.source?.principal?.kind,msg.source?.rpcId,input.eventId,input.text]
    if (input.mediaReceipt) proof.push(input.mediaReceipt)
    if (input.media) {
      proof.push(input.media)
      if (Array.isArray(msg.content)) for (const block of msg.content) {
        if (block?.type==='image' && typeof block.attachment?.attachmentId==='string') proof.push(block.attachment.attachmentId)
      }
    }
    return createHash('sha256').update(JSON.stringify(proof)).digest('hex')
  }
  function saveTicket(key,ticket) {
    reviewTickets.set(key,ticket)
    if (reviewTickets.size>512) {
      const lost=reviewTickets.keys().next().value
      reviewTickets.delete(lost)
      const [id]=JSON.parse(lost)
      if (witnessedInboxes.has(id)) witnessedInboxes.set(id,true)
    }
  }
  // QQ 退回和重投可能重建宿主编号。原窗、发送者和原消息号的摘要才对应同一份授权。
  const ticketKey=(sid,msg,input)=>sid && msg?.id
    ? JSON.stringify(input?.mediaReceipt ? [sid,'onebot',input.mediaReceipt] : [sid,msg.id]) : null
  // 只在起笔时查看宿主公开队列。旧授权票据可能长期保留，不能把它们当成在排队。
  const waiting = new Map()
  let offEssay, offDisposed, offTargets
  function pendingKey(id, msg) {
    if (msg?.id && msg.source?.kind!=='plugin:dsh-onebot') return ticketKey(id,msg)
    const input = inputFor(id,msg)
    if (msg?.id) return ticketKey(id,msg,input)
    return input && JSON.stringify([id,null,fingerprint(msg,input)])
  }
  function waitForHuman(id, msg, claim, owner) {
    if (stopped || !brain.watchEssayInbox) return
    offEssay ??= brain.watchEssayInbox(hasWaitingHuman)
    waiting.set(pendingKey(id,msg), { id, claim, owner:ownerRef(owner), at:performance.now() })
    if (waiting.size > 512) waiting.delete(waiting.keys().next().value)
  }
  function freshHuman(id, msg) {
    const input = inputFor(id,msg)
    return input && !delivered.has(JSON.stringify([id,input.eventId ?? msg.id]))
  }
  function hasWaitingHuman(windowId) {
    // 一分钟后只信仍在队列或正在预检的原件。旧宿主漏发终态不能永久封笔。
    const cutoff = performance.now() - 60e3
    const agents = ctx.agents?.list?.() ?? []
    for (const [key,item] of waiting) {
      if (windowId!==undefined && item.id!==windowId) continue
      if (item.at >= cutoff || (item.claim !== undefined && active.get(item.id)?.number === item.claim &&
          agents.some(a => sessionId(a) === item.id && !a.disposed && a.status === 'running'))) return true
      waiting.delete(key)
    }
    return agents.some(agent => {
      const id = sessionId(agent)
      if (!id || (windowId!==undefined && id!==windowId) || agent.disposed || !agent.inbox) return false
      const fresh = msg => freshHuman(id,msg)
      return agent.inbox.nextTurn?.some(fresh) || agent.inbox.nextStep?.some(fresh)
    })
  }
  function clearWaiting(id, turn, agent) {
    for (const [key,item] of waiting) if (item.id === id &&
        (agent ? belongs(item,agent) : item.claim === turn)) waiting.delete(key)
  }
  function recordTickets(windowId,event,session) {
    const {inserted}=event.data
    if (!inserted.length) return
    const first=!witnessedInboxes.has(windowId)
    if (first) {
      witnessedInboxes.set(windowId,lostWindow)
      if (witnessedInboxes.size>512) {
        witnessedInboxes.delete(witnessedInboxes.keys().next().value)
        lostWindow=true
      }
    }
    // 首次见到宿主或有未处理的凭据被挤出时才核对历史，不在普通收件热路径扫描会话。
    const lost=witnessedInboxes.get(windowId)
    const priorKeys=new Set()
    let uncertain=lost
    if ((first || lost) && typeof session?.snapshotEvents==='function') {
      try {
        for (const prior of session.snapshotEvents()) {
          if (prior===event || (event.seq!=null && prior.seq===event.seq)) break
          if (prior.type==='user/message') priorKeys.delete(pendingKey(windowId,prior.data))
          if (prior.type!=='agent/inbox/spliced') continue
          for (const msg of prior.data.inserted) {
            const key=pendingKey(windowId,msg)
            if (key) priorKeys.add(key)
          }
        }
        uncertain=false
        witnessedInboxes.set(windowId,false)
        for (const key of priorKeys) {
          if (!reviewTickets.has(key)) saveTicket(key,null)
        }
      } catch {
        uncertain=true
        witnessedInboxes.set(windowId,true)
      }
    }
    let interrupt=false
    for (const msg of inserted) {
      const input=inputFor(windowId,msg)
      if (!input) continue
      const key=ticketKey(windowId,msg,input)
      const ticket=reviewTickets.get(key)
      // 未进入预检的原件可能由宿主整批退回。沿用旧许可，不能按重投时的设置重新签发。
      if (ticket?.claimed && event.data.target==='next-turn' && event.data.start===0 && !event.data.removedCount &&
          !event.data.outcome && ticket.proof===fingerprint(msg,input)) {
        waitForHuman(windowId,msg,undefined,session)
        ticket.claimed=false
        continue
      }
      const pending=key || pendingKey(windowId,msg)
      const seen=uncertain || priorKeys.has(pending) || reviewTickets.has(pending) || delivered.has(JSON.stringify([windowId,input.eventId ?? msg.id]))
      if (!seen) { waitForHuman(windowId,msg,undefined,session); interrupt=true }
      const issue=()=>({
        proof:fingerprint(msg,input),skill:key && input.text ? brain.skillInputPermit?.() : null,
        judge:input.text ? brain.judgeInputPermit?.(windowId) : null,
        paint:input.text && !input.media ? brain.paintInputPermit?.(windowId) : null,
        embed:input.text ? brain.embedInputPermit?.() : null,
        reference:input.text ? brain.referencePermit?.(windowId,input.text,undefined,profileSpeaker(windowId,msg)) : null,
      })
      if (key) saveTicket(key,seen ? null : issue())
      else if (Object.isFrozen(msg) && session && typeof session==='object') {
        // 唯一的正向凭据是原对象。摘要只阻止中止后复制退回的旧件领取新权限。
        saveTicket(pending,null)
        unnumbered.set(msg,seen || unnumbered.has(msg) ? null : {
          ...issue(),owner:ownerRef(session),work:brain.config?.workModeEnabled===true,
        })
      }
    }
    if (interrupt && enabled()) {
      brain.interruptEssay?.()
      brain.interruptSpeak?.({source:windowId})
    }
  }
  // 新宿主退回或重启后可能只剩收件记录。缺少当时的许可时不能用新连接发送旧原话。
  function inboxKnown(windowId,msg,session) {
    if (witnessedInboxes.has(windowId)) return true
    if (!msg.id || typeof session?.snapshotEvents!=='function') return lostWindow
    if (legacySessions.has(session)) return false
    try {
      for (const e of session.snapshotEvents()) {
        if (e.type==='agent/inbox/spliced') return true
      }
      legacySessions.add(session)
      return false
    } catch { return true }
  }
  let offStep = null
  let offDiscard = null
  let offClaim = null
  let stopped = false
  let draining = false
  const sessionId = (s) => typeof s === 'string' ? s : s?.session?.id ?? s?.id
  const delivery = createDeliveryObserver({ brain, sessionId, log })
  const enabled = () => brain.config?.engineEnabled !== false
  let off = null
  let drainTimer = null
  let offReady = null
  let readyTimer = null
  // 新稿就绪后交给原有许可检查。旧引擎、离线会话恢复仍靠低频检查。
  const DRAIN_EVERY_MS = 60e3

  /** 从 DSH 消息里抽文本：content 是 [{type:'text',text}] 或纯字符串。 */
  function textOf(msg) {
    const content = msg?.content
    if (Array.isArray(content)) {
      return content.filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('')
    }
    if (typeof content === 'string') return content
    return String(msg?.text ?? '')
  }

  // 收件人由宿主事件提供。不使用昵称或正文推断身份，也不将空 ID 归给最近用户。
  function inputFor(windowId, msg, noteReceipt) {
    if (!msg || (msg.role && msg.role !== 'user') || (!noteReceipt && discarded.has(msg))) return null
    const text=textOf(msg).trim()
    const input=humanInput(windowId,msg,route,text)
    // 丢弃的旧件没有收件权，但同号副本仍可能出现在宿主批次。先记可核验的撤回依据。
    if (noteReceipt && msg.source?.kind==='plugin:dsh-onebot') {
      noteReceipt(input?.mediaReceipt ?? legacyMediaReceipt(windowId,msg,text))
    }
    if (discarded.has(msg)) return null
    if (input?.media && droppedMedia.size) {
      const old=droppedMedia.get(ticketKey(windowId,msg))
      if (old && old===fingerprint(msg,input)) return null
    }
    return input
  }

  function markWork(windowId, messages) {
    // 即使暂停也只保留原件编号的工作范围摘要，防止重启取件时扩大可见范围。
    if (!windowId || brain.config?.workModeEnabled !== true || brain.store?.isOpen===false) return
    for (const m of messages) {
      const input=inputFor(windowId,m)
      if (input) brain.experience?.setQueuedWork?.(windowId,input.mediaReceipt ?? m.id,true)
    }
  }

  function releaseWork(windowId, message, input) {
    if (!brain.experience?.queuedWork) return
    const proof=message.source?.kind==='plugin:dsh-onebot' && (input ?? inputFor(windowId,message))?.mediaReceipt
    if (proof && brain.experience.queuedWork(windowId,proof)) brain.experience.setQueuedWork(windowId,proof,false)
    // 保留旧安装按宿主 ID 登记的未处理工作范围。
    if (brain.experience.queuedWork(windowId,message.id)) brain.experience.setQueuedWork(windowId,message.id,false)
  }

  function finishInput(windowId, end) {
    const turn = active.get(windowId)
    const completed = end?.reason?.kind === 'completed' && end.turn === turn?.number ? turn?.final : undefined
    // 带编号的宿主可能在完整正文后报告错误或取消。只学正常结束的最后一条。
    if (completed) {
      try {
        brain.noteReply?.(completed.text,{windowId,eventId:completed.event.turnId,excludeId:turn.excludeId,intermediate:false,
          ...(turn.mediaSeen && {media:true})})
      } catch { log?.warn?.('[nerve] 最终回复登记失败') }
    }
    const owner = turn?.owner?.deref()
    retire(owner?.session ?? owner)
    turn?.lifetime.abort()
    active.delete(windowId)
    workNote?.clear?.(windowId)
    section?.said?.delete(windowId)
    try {
      if (brain.endTurn) brain.endTurn(windowId,completed?.event)
      else brain.cognition?.forgetEvidence?.(windowId)
    }
    catch { log?.warn?.('[nerve] 清理本轮参考失败') }
  }

  function beginInput(windowId,framed,owner) {
    const turn={received:false,framed,owner:ownerRef(owner),lifetime:new AbortController()}
    active.set(windowId,turn)
    if (active.size>256) finishInput(active.keys().next().value)
    return turn
  }

  // 记忆写入早于宿主启动模型步骤。中断时退回的同一原件仍需处理，已答完的网页原件不再重答。
  function replayState(session, msg, mid) {
    if (!msg.id || typeof session?.snapshotEvents !== 'function') return
    let insertions = 0, entered = false, matched = false, output = false
    for (const { type, data } of session.snapshotEvents()) {
      if (type === 'agent/inbox/spliced' && data.inserted.some(m => m.id === msg.id)) insertions++
      if (type === 'turn/start') matched = output = false
      if (type === 'user/message') {
        if (mid && data.source?.kind === 'plugin:dsh-onebot' && inputFor(session.id, data)?.eventId === mid) return
        if (data.id !== msg.id) continue
        entered = true
        matched = ['user', 'user-rpc'].includes(msg.source?.kind) && msg.source.kind === data.source?.kind &&
          textOf(msg) === textOf(data)
      }
      if (matched && type === 'assistant/message') {
        const reply = data.message
        output = !data.interrupted && reply?.source?.kind === 'model' && Array.isArray(reply.content) &&
          !!textOf(reply).trim() && !reply.content.some(block => block.type === 'tool-call')
      }
      if (type === 'turn/end' && matched && output && data.reason?.kind === 'completed') return 'answered'
    }
    if (!entered && insertions > 1) return 'returned'
  }

  function recallMedia({agent,event}) {
    if (stopped || disposed.has(agent) || !ctx.agents?.list?.().includes(agent)) return
    try {
      const verified=recalledMedia(agent,event)
      if (!verified) return
      const id=sessionId(agent)
      const {eventId,mediaReceipt:key}=verified
      recalled.add(key)
      if (recalled.size>1024) recalled.delete(recalled.values().next().value)
      receivingMedia.get(key)?.abort()
      const turn=active.get(id)
      if (turn?.mediaKey===key) {
        // 正在处理另一原件时先撤销旧授权，不用整轮信号打断后件的收件事务。
        if (turn.reading) {
          turn.revoked=true
          section?.said?.delete(id)
          brain.endTurn?.(id,undefined,turn.lifetime.signal)
        } else finishInput(id)
      }
      brain.withdrawMedia(id,eventId,{mediaReceipt:key})
    } catch { log?.warn?.('[nerve] 媒体撤回未完成') }
  }

  async function receive(windowId, msg, input, signal, session, batch, agent) {
    if (!windowId || signal?.aborted || !enabled()) return
    const text = input.text.trim()
    const eventId = input.eventId ?? msg.id
    const key = eventId == null ? null : JSON.stringify([windowId, eventId])
    if (input.mediaReceipt && recalled.has(input.mediaReceipt)) return true
    // QQ 用可信信封的 mid，网页还要核对宿主的完整答复。没有编号时不能按正文合并。
    const hasMid = msg.source?.kind === 'plugin:dsh-onebot' && input.eventId != null
    const cached = handled.get(msg) === windowId || (key && delivered.has(key))
    const replay = () => replayState(session, msg, hasMid && eventId)
    if (cached) {
      const state = replay()
      if (state !== 'returned') return state === 'answered' || (hasMid && delivered.get(key) === true)
    }
    // 没有 turn/start 和预检钩子的旧宿主将每条真人消息作为新回合。
    const current=active.get(windowId)
    if (current && !current.framed && current.received) finishInput(windowId)
    const turn=current?.framed ? current : beginInput(windowId,managed.has(windowId),agent ?? session)
    const inboxKey=ticketKey(windowId,msg,input)
    const saved=inboxKey ? reviewTickets.get(inboxKey) : unnumbered.get(msg)
    if (!inboxKey && saved) unnumbered.set(msg,null)
    const ticket=saved && (saved.proof!==fingerprint(msg,input) ||
      (!inboxKey && saved.owner.deref()!==session)) ? null : saved
    const write = signal => brain.receive({ windowId, payload: text, eventId, source: 'human', signal,
      profileSpeaker:profileSpeaker(windowId,msg),
      ownerHistory:()=>ownerHistory(windowId,session),
      ...(input.media ? {media:input.media} : {}),
      ...(input.mediaReceipt ? {mediaReceipt:input.mediaReceipt} : {}),
      workAtEnqueue:ticket?.work===true || (input.mediaReceipt && brain.experience?.queuedWork?.(windowId,input.mediaReceipt)) ||
        brain.experience?.queuedWork?.(windowId,msg.id),
      skillAtEnqueue:ticket?.skill,
      ...(ticket!==undefined || inboxKnown(windowId,msg,session) ? {
        judgeAtEnqueue:ticket?.judge,embedAtEnqueue:ticket?.embed,referenceAtEnqueue:ticket?.reference,
        paintAtEnqueue:ticket?.paint,
      } : {}),
      turnSignal:turn.lifetime.signal })
    let result
    const pending=input.media && input.mediaReceipt ? new AbortController() : null
    if (pending) receivingMedia.set(input.mediaReceipt,pending)
    turn.reading=true
    try { result=await write(pending ? (signal ? AbortSignal.any([signal,pending.signal]) : pending.signal) : signal) }
    finally {
      turn.reading=false
      if (pending && receivingMedia.get(input.mediaReceipt)===pending) receivingMedia.delete(input.mediaReceipt)
    }
    if (input.mediaReceipt) {
      if (pending?.signal.aborted || recalled.has(input.mediaReceipt) || result?.recalled) {
        // 提交事件可以同步触发撤回，此时内核已给出回合许可，接线尚未来得及设置 mediaKey。
        if (result?.revision && !result.duplicate && active.get(windowId)===turn) finishInput(windowId)
        return true
      }
      // 已入账的原件使用既有经历回执。撤回后不能误当成尚未打开的普通中断。
      if (result?.duplicate && result.memoryId && (brain.memory?.isDetached?.(result.memoryId) ||
          (brain.memory?.get && !brain.memory.get(result.memoryId)))) return true
    }
    if (inboxKey && result?.ok && !result.disabled && !result.ignored && reviewTickets.get(inboxKey)===saved) {
      reviewTickets.delete(inboxKey)
    }
    // 旧宿主可能连续投递。前件仍按序入账，不能在后件到达后继续持有本轮工具权限。
    if (turn !== active.get(windowId)) {
      if (!turn.framed && !turn.lifetime.signal.aborted) {
        turn.lifetime.abort()
        brain.endTurn?.(windowId,undefined,turn.lifetime.signal)
      }
      return
    }
    if (result?.ok === false || result?.disabled || result?.ignored || signal?.aborted || !enabled()) return
    handled.set(msg, windowId)
    const committedMid = hasMid && result?.ok === true
    if (key) {
      delivered.set(key, committedMid)
      if (delivered.size > 1024) delivered.delete(delivered.keys().next().value)
    }
    if (result?.duplicate) {
      if (!cached) {
        const state = replay()
        if (state !== 'returned') return state === 'answered' || committedMid
      }
      // 只等同一原件被宿主实际接手，不重放感受、预取或本轮工具许可。
      if (result.ok === true) turn.returnedId = msg.id
      return
    }
    // 纯媒体不挤掉本回合已有的文字配文，也不拿占位符查档或触发睡眠。
    if (input.media && !text) {
      if (!turn.received) {
        turn.received=true
        turn.mediaOnly=true
        turn.mediaKey=input.mediaReceipt
        turn.excludeId=null
        section?.said?.delete(windowId)
      }
      return
    }
    turn.mediaOnly = false
    turn.mediaKey = input.mediaReceipt
    turn.received = true
    turn.final = null
    turn.excludeId = result?.memoryId
    // 道晚安先记下整句再睡。整理在后台运行，不让模型等待整夜的任务。
    if (!(route.groupSession?.(windowId) ?? groupSessionFallback(windowId)) &&
        (brain.detectBedtime ? brain.detectBedtime(text) : route.detectBedtime?.(text))) {
      void Promise.resolve(brain.goToSleep?.()).catch(() => log?.warn?.('[nerve] 入睡整理失败'))
    }
    if (!section) return
    if (batch && brain.config?.stateInjectEnabled !== false) {
      section.said?.delete(windowId)
      batch.last = {turn, text, excludeId: turn.excludeId}
    } else {
      // 关闭参考时仍按收件当时的授权处理心境，不能因后件处理期间开启而补取正文。
      if (batch) batch.last = null
      await prime(windowId, text, turn, signal)
    }
  }

  async function prime(windowId, text, turn, signal) {
    let timer
    try {
      await Promise.race([section.prime(windowId, text, turn.excludeId, signal, turn.framed ? turn.lifetime.signal : undefined),
        new Promise((resolve) => { timer = setTimeout(resolve, 250) })])
    } finally { clearTimeout(timer) }
  }

  // 先让后续中间件完成准入检查。被拒绝的输入不会在记忆里凭空出现。
  async function beforeStep(input, next, registered) {
    const stale = () => stopped || registered !== generation || disposed.has(input.agent)
    if (stale()) return {kind:'reject'}
    const id = sessionId(input.agent)
    const turn = active.get(id)
    if (turn) turn.owner = ownerRef(input.agent)
    try { return await admitStep(input,next,stale) }
    finally {
      if (waiting.size && !stale()) for (const msg of input.messages ?? []) waiting.delete(pendingKey(id,msg))
    }
  }

  async function admitStep(input, next, stale) {
    const { agent, signal } = input
    const windowId = sessionId(agent)
    markWork(windowId, input.messages ?? [])
    const admission = await next()
    if (stale()) return {kind:'reject'}
    const decision = delivery.admit(input, admission)
    if (signal?.aborted) return decision
    if (decision?.kind !== 'enter' || !enabled()) {
      for (const message of input.messages ?? []) releaseWork(windowId, message)
      return decision
    }
    if (!windowId) return decision
    managed.add(windowId)
    if (managed.size > 256) managed.delete(managed.values().next().value)
    const messages = decision.messages ?? []
    const keep = []
    const acceptedMids = new Set()
    let mediaKeys
    // 同一步仍按原顺序逐条入脑。回复只消费最后一个有效原件，后面的重放和拒收不替换它。
    const batch = section && (input.messages ?? messages).length > 1 ? {} : null
    for (const message of messages) {
      if (stale()) return {kind:'reject'}
      try {
        let proof
        const parsed = inputFor(windowId,message,key=>{proof=key})
        const mid = message.source?.kind === 'plugin:dsh-onebot' && parsed?.eventId
        if (mid && acceptedMids.has(mid)) continue
        if (proof && (recalled.has(proof) || (!parsed && brain.hasMediaRecall?.(proof)))) continue
        if (proof) (mediaKeys ??= new Map()).set(message,proof)
        if (parsed && await receive(windowId, message, parsed, signal, agent.session, batch, agent)) continue
        if (mid && delivered.get(JSON.stringify([windowId, mid]))) acceptedMids.add(mid)
      } catch { log?.warn?.('[nerve] 本轮经历处理失败，宿主继续') }
      keep.push(message)
    }
    if (batch?.last && !batch.last.turn.revoked && !signal?.aborted && enabled()) {
      const {turn, text, excludeId} = batch.last
      if (turn === active.get(windowId) && turn.excludeId === excludeId && !turn.lifetime.signal.aborted) {
        try {
          if (!excludeId || !brain.memory?.isDetached?.(excludeId)) await prime(windowId, text, turn, signal)
        } catch { log?.warn?.('[nerve] 本轮参考预取失败，宿主继续') }
      }
    }
    if (stale()) return {kind:'reject'}
    // 中断后宿主可能退回原件，保留它的限制直到重新取件或明确丢弃。
    if (!signal?.aborted) for (const message of input.messages ?? messages) releaseWork(windowId, message)
    // 收件、后件判读和预取都可能让出执行权。只排除本批已验真的被撤回原件。
    const allowed = mediaKeys ? keep.filter(m => !recalled.has(mediaKeys.get(m))) : keep
    const turn=active.get(windowId)
    if (turn && (turn.revoked || allowed.length < keep.length) && belongs(turn,agent) &&
        (turn.number == null || turn.number===input.turn)) finishInput(windowId)
    if (allowed.length === messages.length) return decision
    // DSH 会给首步追加运行上下文。纯重放时清空输入，仍让宿主决定是否继续工具步骤。
    return { ...decision, messages: allowed.every(hostContext) ? [] : allowed }
  }

  async function handleEvent(subject, event) {
    const windowId = sessionId(subject)
    if (!windowId) return
    try {
      const type = event?.type
      if (type === 'assistant/message' || type === 'turn/end' || type === 'tool/call' || type === 'tool/result') {
        const turn = active.get(windowId)
        const owner = turn?.owner?.deref()
        const session = subject?.session ?? subject
        // 已知旧实例或有事件日志的真实 Session 必须匹配。字符串与逐次新建的 {id} 沿用编号判定。
        if (owner && session !== (owner.session ?? owner) &&
            (formerSessions.has(session) || typeof session?.snapshotEvents === 'function')) return
        if (turn?.number != null && event.data?.turn != null && turn.number !== event.data.turn) return
        if (type==='assistant/message' && turn && Number.isSafeInteger(event.seq) && event.seq>=0) {
          if (turn.replySeq!==undefined && event.seq<=turn.replySeq) return
          turn.replySeq=event.seq
        }
      }
      if (type === 'turn/end' && event.data?.turn !== undefined) clearWaiting(windowId,event.data.turn)
      if (type === 'user/message') waiting.delete(pendingKey(windowId,event.data))
      if (type === 'agent/inbox/spliced') {
        markWork(windowId, event.data.inserted)
        recordTickets(windowId,event,subject?.session ?? subject)
      }
      const reset = type === 'turn/start' || type === 'turn/end' || !enabled()
      try { delivery.observe(windowId, event) }
      finally {
        // 结算正常结束的输出。中断、拒绝、错误和无输出的轮次只清理。
        if (reset) {
          managed.delete(windowId)
          if (active.has(windowId)) finishInput(windowId,type==='turn/end' && enabled() ? event.data : undefined)
          if (type==='turn/start' && enabled()) beginInput(windowId,true,subject?.session ?? subject).number = event.data?.turn
        }
      }
      if (reset) return
      if (type === 'user/message') {
        const msg = event.data
        const input = inputFor(windowId, msg)
        if (!input) {
          const kind = msg?.source?.kind
          if (kind==='runtime-context') section?.admitted?.(windowId,msg.source)
          // 宿主动态上下文和时间提示可以跟在真人消息之后，不属于新的发起方。
          if (!hostContext(msg)) {
            finishInput(windowId)
          }
          return
        }
        if (!managed.has(windowId)) {
          await receive(windowId, msg, input, undefined, subject?.session ?? subject)
          releaseWork(windowId, msg)
        }
        const turn = active.get(windowId)
        // 准入成功后、正式接手前仍能退回，故无编号防重标记在此刻才释放。
        if (!msg.id) reviewTickets.delete(pendingKey(windowId,msg))
        if (msg.id && turn?.returnedId === msg.id) turn.returnedSeen = true
        // 补送的原图已有经历编号，不会再创建引擎回合。后续同批文字仍须继承媒体的回写限制。
        if (turn && input.media) turn.mediaSeen=true
        // DSH 正在同步追加 user/message，此时 followup 再写 inbox 会触发重入拒绝。
        await Promise.resolve()
        await drainSpeak()
        return
      }
      // 没有人发起的任务、定时通知以及自身回声不能被当作与人的互动。
      const turn = active.get(windowId)
      if (!turn?.received && !turn?.returnedSeen) return
      if (type === 'assistant/message') {
        turn.final = null
        if (event.data?.interrupted) return
        const msg = event.data?.message
        // 含纯工具步。只取本轮模型结算事件，忽略重放、流片段与未完成的尝试。
        const returnedMedia=turn.returnedSeen && turn.mediaSeen && !turn.lifetime.signal.aborted
        if ((turn.received || returnedMedia) && msg?.source?.kind === 'model' && Number.isSafeInteger(turn.number) &&
            turn.number === event.data.turn && Number.isSafeInteger(event.seq) && event.seq >= 0) {
          brain.noteDialogueUsage?.(windowId,event.data.usage,returnedMedia)
        }
        const text = textOf(msg).trim()
        if (text && (!msg?.source || msg.source.kind === 'model')) {
          const intermediate = Array.isArray(msg.content) && msg.content.some(part => part?.type === 'tool-call')
          if (turn.received) {
            if (intermediate || !Number.isSafeInteger(turn.number)) {
              brain.noteReply?.(text, { windowId, eventId: msg.id ?? event.seq, excludeId: turn.excludeId, intermediate,
                ...(turn.mediaSeen && {media:true}) })
            } else if (msg.source?.kind === 'model' && typeof msg.id === 'string' && msg.id.trim() &&
                turn.number === event.data.turn && Number.isSafeInteger(event.seq) && event.seq>=0) {
              turn.final = {text,event:{turnId:msg.id,turn:turn.number,seq:event.seq}}
            }
          } else if (!intermediate && msg.source?.kind === 'model' && msg.id) {
            // 上一轮权限已撤销。只记模型回复编号，不写正文，也不把输出当成传输回执。
            brain.experience.acceptReply(windowId, msg.id)
          }
          if (!turn.framed && !intermediate) finishInput(windowId)
        }
      } else if (turn.received && !turn.mediaOnly && (type === 'tool/call' || type === 'tool/result')) {
        // 按原回合配对，只保留类别。重用编号会令归属不明确，整轮都不再采信这个编号。
        if (turn.lifetime.signal.aborted || turn.revoked || turn.reading) return
        if (type === 'tool/call') {
          const { name, callId } = event.data
          if (typeof callId !== 'string' || !callId.trim() || callId.length > 256) return
          const calls = turn.toolCalls ??= new Map()
          if (calls.has(callId)) { calls.set(callId, null); return }
          if (calls.size >= 256 || typeof name !== 'string' || !name.trim()) return
          calls.set(callId, toolKind(name, event.data.arguments))
          workNote?.onEvent(event, windowId)
        } else {
          const receipt = toolReceipt(event.data)
          const kind = receipt && turn.toolCalls?.get(receipt.id)
          if (!kind) return
          turn.toolCalls.set(receipt.id, null)
          workNote?.onEvent(event, windowId)
          brain.noteToolOutcome?.(windowId, { kind, ok:receipt.ok }, turn.lifetime.signal)
        }
      }
    } catch { log?.warn?.('[nerve] 会话事件处理失败') }
  }

  /**
   * 她想说的话，包一层「这是你自己的时间」再进会话。
   * 宿主 agent 也是她（人设同一人）：不包这层，宿主会把这句话当成用户发来的话去「回复」它——
   * 出来的是镜像答话，不是她主动开口（对齐 companion-core speak.wrapPrompt 的既定做法）。
   */
  function wrapSelfSpeech(text, reason) {
    return [
      '（这是你自己的时间，不是对方发来的话。）',
      reason === 'promised'
        ? '对方曾请你联系，第一人称自然发，别当对方来信回复，别复述这段说明，不要声称已经设置或执行定时任务。'
        : '你想跟对方说点什么，第一人称自然发，不猜多久没聊，别当对方来信回复，别复述这段说明。',
      text,
    ].join('\n')
  }

  function targetFor(windowId, agents) {
    const eligible = agents.filter(a => windowId && !disposed.has(a) && sessionId(a) === windowId)
    const target = route.pickOutgoing(eligible)
    return target && canHandoff(windowId,target.session) ? target : null
  }

  async function drainSpeak() {
    if (stopped || draining || !enabled() || brain.config?.workModeEnabled || brain.canSpeak?.() === false) return
    draining = true
    const held = []
    try {
      // 一次只检查进入时已有的意图。暂时离线的会话不阻塞其他人的消息。
      for (let left = brain.pendingSpeak(); left > 0; left--) {
        if (stopped || !enabled() || brain.config?.workModeEnabled || brain.canSpeak?.() === false) break
        const r = brain.speakIntent()
        if (!r.ok) break
        const { intent } = r
        let target, message
        try {
          const agents = ctx.agents?.list?.() ?? []
          target = targetFor(intent.windowId, agents)
          if (!target || brain.canSpeak?.(intent.windowId) === false) {
            held.push(intent)
            continue
          }
          message = {
            id: intent.id ?? randomUUID(), role: 'user', source: { kind: 'companion-self' },
            content: [{ type: 'text', text: wrapSelfSpeech(intent.text, intent.reason) }],
          }
          if (brain.beginSpeak && !brain.beginSpeak(intent)) {
            held.push(intent)
            continue
          }
        } catch {
          held.push(intent)
          log?.warn?.('[nerve] 主动消息暂未入队')
          continue
        }
        // 自这里起可能已有宿主副作用。即使超时、异常或记账失败也不可重新排队。
        const result = await handoff(target, message, handoffTimeoutMs)
        try {
          if (result === 'queued') brain.acceptSpeak?.(intent)
          // DSH 可能先同步发出 inbox 已插入事件，再由后续监听器抛错。不能覆盖更准确的事实。
          else if (brain.speakStatus?.(message.id, intent.windowId)?.queuedAt == null) {
            brain.reportSpeak?.(message.id, intent.windowId, result)
          }
        } catch { log?.warn?.('[nerve] 主动联系交接后记账失败，不重复提交') }
      }
    } finally {
      try { for (const intent of held.reverse()) brain.putDownSpeak(intent) }
      finally { draining = false }
    }
  }

  // 销毁可能早于 turn/end。只结束原实例自己的回合，不把未完成的输出记成答复。
  function disposeAgent({agent}) {
    const id = sessionId(agent)
    if (!id || typeof agent !== 'object' || disposed.has(agent)) return
    disposed.add(agent)
    retire(agent.session)
    delivery.disposed(agent)
    const current = ctx.agents?.get?.(id)
    const turn = active.get(id)
    // 同名实例可能先注册后销毁旧实例。实际领过当前回合的 Agent 优先于注册表。
    if (turn?.owner ? !belongs(turn,agent) : current && current !== agent) return
    clearWaiting(id,undefined,agent)
    managed.delete(id)
    if (turn) finishInput(id)
  }

  function start() {
    if (off) return
    stopped = false
    if (typeof ctx.on !== 'function') {
      // 宿主没给 session/event 监听（面板测试的假 ctx / 非 DSH 环境）：神经接线跳过，不阻塞面板。
      log?.warn?.('[nerve] ctx.on 不可用，神经接线未启用')
      return
    }
    offEssay ??= brain.watchEssayInbox?.(hasWaitingHuman)
    offTargets ??= brain.watchSpeakTargets?.(()=>{
      const agents = ctx.agents?.list?.() ?? []
      return windowId=>{
        try { return !!targetFor(windowId,agents) }
        catch { return false }
      }
    })
    try { offDisposed = ctx.on('agent/disposed', disposeAgent) }
    catch { /* 旧宿主没有此事件 */ }
    off = ctx.on('session/event', handleEvent) ?? (() => {})
    if (brain.withdrawMedia) {
      try { offRecall=ctx.on('lianxi/media-recall',recallMedia) }
      catch { /* 旧宿主无桥接通知，仍可从所有者面板撤回原件。 */ }
    }
    const registered = generation
    try { offStep = ctx.on('agent/pre-step', (input,next) => beforeStep(input,next,registered)) }
    catch { log?.warn?.('[nerve] 宿主没有请求前钩子，改用会话事件') }
    try {
      offDiscard = ctx.on('agent/inbox/discarded', item => {
        if (disposed.has(item.agent)) return
        const id=sessionId(item.agent)
        const input=inputFor(id,item.message)
        const pending=pendingKey(id,item.message)
        if (input?.media) {
          discarded.add(item.message)
          if (item.message.id) droppedMedia.set(ticketKey(id,item.message),fingerprint(item.message,input))
          if (droppedMedia.size>512) droppedMedia.delete(droppedMedia.keys().next().value)
        }
        waiting.delete(pending)
        if (input?.mediaReceipt && pending) saveTicket(pending,null)
        else reviewTickets.delete(pending)
        if (unnumbered.has(item.message)) unnumbered.set(item.message,null)
        delivery.discarded(item)
        releaseWork(id,item.message,input)
      })
    }
    catch { /* 老版宿主不能确认丢弃时，仍以未知结果处理 */ }
    try {
      offClaim = ctx.on('agent/inbox/claimed', ({agent,message,turn})=>{
        if (disposed.has(agent)) return
        const id=sessionId(agent)
        const current = active.get(id)
        if (current && current.number === turn) current.owner = ownerRef(agent)
        if (freshHuman(id,message)) waitForHuman(id,message,turn,agent)
        const ticket=reviewTickets.get(pendingKey(id,message))
        if (ticket) ticket.claimed=true
      })
    } catch { /* 无取件见证时不能放宽重投原件的权限 */ }
    function checkQueue() {
      try {
        if (stopped || brain.config?.workModeEnabled || !enabled()) return
        if (brain.pendingSpeak() > 0) void drainSpeak().catch(() => log?.warn?.('[nerve] 主动说话交接失败'))
      } catch { log?.warn?.('[nerve] 主动说话检查失败') }
    }
    offReady=brain.bus?.on?.('speak:ready',()=>{
      if (stopped || readyTimer!==null) return
      readyTimer=setTimeout(()=>{readyTimer=null;checkQueue()},150)
      readyTimer.unref?.()
    })
    if (drainTimer === null) {
      drainTimer = setInterval(checkQueue, DRAIN_EVERY_MS)
      if (typeof drainTimer.unref === 'function') drainTimer.unref()   // 不拖住进程退出
    }
  }

  function stop() {
    stopped = true
    generation++
    waiting.clear()
    offRecall?.()
    offRecall=null
    for (const controller of receivingMedia.values()) controller.abort()
    receivingMedia.clear()
    recalled.clear()
    droppedMedia.clear()
    if (typeof offDisposed === 'function') offDisposed()
    offDisposed = null
    offEssay?.()
    offEssay = null
    offTargets?.()
    offTargets = null
    offReady?.()
    offReady=null
    if (readyTimer!==null) {clearTimeout(readyTimer);readyTimer=null}
    reviewTickets.clear()
    unnumbered=new WeakMap()
    witnessedInboxes.clear()
    if (typeof off === 'function') off()
    off = null
    if (typeof offStep === 'function') offStep()
    offStep = null
    if (typeof offDiscard === 'function') offDiscard()
    offDiscard = null
    if (typeof offClaim === 'function') offClaim()
    offClaim = null
    delivery.clear()
    for (const windowId of active.keys()) finishInput(windowId)
    managed.clear()
    delivered.clear()
    if (drainTimer !== null) { clearInterval(drainTimer); drainTimer = null }
  }

  return { start, stop, handleEvent, drainSpeak, transportReceipt: delivery.receipt }
}
