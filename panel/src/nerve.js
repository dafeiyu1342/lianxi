// src/nerve.js
// 神经接线层（规格 v1.3 G1 / G3 / G5）：把 DSH 的消息流接到脑，只做「薄转发」。
//
// 分流表（G5）和传出路由（G3）的纯逻辑在引擎的 nerve-route.js；这里只调 ctx + brain，
// 不判断、不感受（G1 神经守门：脑自驱，神经只转发）。
//
// 传入：session/event 的 user/message → routeIncoming(source.kind) →
//        receive → brain.receive；其余来源 → 丢弃。
// 传出：趁有消息经过，顺手 drain brain 的 speakQueue → speakIntent（经 G6 否决闸）
//        → pickOutgoing（lastActiveAt 优先 + disposed fallback）→ agent.followup。
//        挑不到目标 → putDownSpeak 放回（V9），不丢话。
// 传入无独立 tick（Q5）：只在 session/event 到来时转发，不自己开定时器。
// 传出例外：speakQueue 有低频 drain 定时器（60s）——主动说的话不能等下一条用户消息才送得出去。

export function createNerve({ ctx, brain, route, log = null }) {
  let off = null
  let drainTimer = null
  // 主动说话的出口：低频看一眼队列，有话就送。这不是 Q5 说的「独立 tick」（那指消息转发不建定时器）——
  // 这里只 drain 说话队列，不碰传入；没有它，主动说的话要等下一条用户消息经过才送得出去，「没人说话时开口」就落空了。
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

  function handleEvent(subject, event) {
    try {
      // 引擎总开关（设置 engineEnabled）：关着大脑停摆，消息不转发（宿主 DSH 照常）。
      if (brain.config?.engineEnabled === false) return
      // agent 的回复就是「她说的话」：记下这一句是怎么做的（后果学习等用户紧接着的反应来结算）、
      // 更新习惯统计、上次说话时刻（能动感「被接住」）、对话上下文。原来这条没接——
      // noteReply 生产路径从没人调，后果学习/习惯在真实运行里永远是空的。
      // 工作模式她睡着，不记；只取 text 块（tool-call 这些中间产物不是说话）。
      if (event?.type === 'assistant/message') {
        if (brain.config?.workModeEnabled === true) return
        const content = event.data?.message?.content
        const text = Array.isArray(content)
          ? content.filter((c) => c?.type === 'text').map((c) => c.text ?? '').join('').trim()
          : (typeof content === 'string' ? content.trim() : '')
        if (text) {
          try { brain.noteReply(text) } catch (cause) { log?.warn?.(`[nerve] 记下回复失败：${cause?.message}`) }
        }
        void drainSpeak()   // 她刚说完一句，趁空档把想说的送出去
        return
      }
      if (event?.type !== 'user/message') return
      // 工作模式（面板总开关）：她「放假」，这些消息不进脑（不触发情绪/记忆/性格），
      // 她也不主动说话（drainSpeak 一并跳过）。DSH 的 agent 照常处理（写代码），只是她不「听到」。
      // brain.config 由 engine.saveConfig 就地更新，开关实时生效，不用重启。
      if (brain.config?.workModeEnabled === true) return
      const msg = event.data
      if (!msg) return
      const action = route.routeIncoming(msg.source?.kind)
      if (action === 'receive') {
        const text = textOf(msg).trim()
        // DSH 的 session/event 第一个参数是 Session 对象（不是字符串 id）。
        // windowId 会一路写进 sqlite 的 session 列（TEXT），对象绑不上去
        // （ERR_INVALID_ARG_TYPE: parameter 11），必须取它的 id 字符串。
        // 测试里的假 ctx 传的是字符串，两种都兼容。
        const windowId = typeof subject === 'string' ? subject : (subject?.id ?? null)
        if (text) {
          void brain.receive({ windowId, payload: text })          // 先记下这句话（包括「晚安」本身）
          // 道晚安同步入睡：用户睡了，鲢汐也睡。宁可漏判不误判（检测规则在引擎 bedtime.js）。
          if (route.detectBedtime?.(text)) void brain.goToSleep?.()
        }
      }
      // action === 'drop'：不认识的来源丢弃（V11 schedule 不进 stage）
      // 传出：趁有消息经过，顺手把脑想说的话送出去（Q5 神经不建独立 tick）
      void drainSpeak()
    } catch (cause) {
      log?.warn?.(`[nerve] 消息处理失败：${cause?.message}`)
    }
  }

  /**
   * 她想说的话，包一层「这是你自己的时间」再进会话。
   * 宿主 agent 也是她（人设同一人）：不包这层，宿主会把这句话当成用户发来的话去「回复」它——
   * 出来的是镜像答话，不是她主动开口（对齐 companion-core speak.wrapPrompt 的既定做法）。
   */
  function wrapSelfSpeech(text, reason) {
    return [
      '（这是你自己的时间，不是对方发来的话。）',
      reason === 'promised' ? '你答应过对方一件事，现在主动提起来。' : '你想跟对方说点什么，就说了。',
      text,
    ].join('\n')
  }

  async function drainSpeak() {
    try {
      const agents = ctx.agents?.list?.() ?? []
      while (brain.pendingSpeak() > 0) {
        const r = brain.speakIntent()   // 经 G6 否决闸
        if (!r.ok) break                 // empty / vetoed：停下，下次再试（意图留队首）
        const target = route.pickOutgoing(agents)
        if (!target) {
          // V9 putDown 补发：挑不到目标（会话都关了/disposed），意图放回，等有会话再发
          brain.putDownSpeak(r.intent)
          break
        }
        target.followup({
          role: 'user',
          source: { kind: 'companion-self' },
          content: [{ type: 'text', text: wrapSelfSpeech(r.intent.text, r.intent.reason) }],
        })
      }
    } catch (cause) {
      log?.warn?.(`[nerve] 传出失败：${cause?.message}`)
    }
  }

  function start() {
    if (off) return
    if (typeof ctx.on !== 'function') {
      // 宿主没给 session/event 监听（面板测试的假 ctx / 非 DSH 环境）：神经接线跳过，不阻塞面板。
      log?.warn?.('[nerve] ctx.on 不可用，神经接线未启用')
      return
    }
    off = ctx.on('session/event', handleEvent)
    if (drainTimer === null) {
      drainTimer = setInterval(() => {
        try {
          if (brain.config?.workModeEnabled === true || brain.config?.engineEnabled === false) return
          if (brain.pendingSpeak() > 0) void drainSpeak()
        } catch (cause) { log?.warn?.(`[nerve] 主动说话检查失败：${cause?.message}`) }
      }, DRAIN_EVERY_MS)
      if (typeof drainTimer.unref === 'function') drainTimer.unref()   // 不拖住进程退出
    }
  }

  function stop() {
    if (typeof off === 'function') off()
    off = null
    if (drainTimer !== null) { clearInterval(drainTimer); drainTimer = null }
  }

  return { start, stop, handleEvent, drainSpeak }
}
