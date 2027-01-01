// test/nerve.mjs
// 神经接线层薄转发测试（规格 v1.3 G1/G3/G5）。
// 纯逻辑（分流表/路由）已在引擎 nerve-route.test.js 测过；这里只验「薄转发」：
// route 的结果怎么驱动 brain.receive / speakIntent / followup / putDown。
//
// 验收：V7（传出路由接线）、V9（putDown 补发）、V11（schedule 不进 stage）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createNerve } from '../src/nerve.js'

// 分流表就用真实引擎的语义，但以 mock 注入，让本测试只关心「转发」。
const route = {
  routeIncoming: (kind) => (kind === 'user' || kind === 'user-rpc' ? 'receive' : 'drop'),
  pickOutgoing: (agents) => (agents.find((a) => a.followup) ?? null),
  detectBedtime: (text) => /晚安|去睡了|睡了/.test(text) && !/还没|没睡|不睡|吗|呢|[?？]/.test(text),
}

function mockBrain() {
  const queue = []
  const received = []
  const followed = []
  const replied = []
  let putDown = null
  let slept = 0
  return {
    received, followed, queue, replied,
    get slept() { return slept },
    config: { workModeEnabled: false },
    receive: async (o) => { received.push(o) },
    noteReply: (t) => { replied.push(t) },
    goToSleep: async () => { slept++; return true },
    pendingSpeak: () => queue.length,
    speakIntent: () => {
      if (queue.length === 0) return { ok: false, reason: 'empty' }
      return { ok: true, intent: queue.shift() }
    },
    putDownSpeak: (intent) => { putDown = intent; queue.unshift(intent); return true },
    getPutDown: () => putDown,
  }
}

function mockCtx(agents = []) {
  const listeners = {}
  return {
    listeners,
    agents: { list: () => agents },
    on: (evt, fn) => { listeners[evt] = fn; return () => { delete listeners[evt] } },
  }
}

const userMsg = (text) => ({ type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const schedMsg = (text) => ({ type: 'user/message', data: { source: { kind: 'schedule' }, content: [{ type: 'text', text }] } })

test('同轮追加真人消息共用作用域，结束时撤销，下一轮重新领取',async()=>{
  const brain=mockBrain()
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  const emit=event=>nerve.handleEvent('river',event)
  await emit({type:'turn/start'})
  await emit(userMsg('第一条'))
  await emit(userMsg('还有一件事'))
  const key=brain.received[0].turnSignal
  assert.equal(brain.received[1].turnSignal,key)
  assert.equal(key.aborted,false)
  await emit({type:'turn/end'})
  assert.equal(key.aborted,true)
  await emit({type:'turn/start'})
  await emit(userMsg('新的回合'))
  assert.notEqual(brain.received[2].turnSignal,key)
  nerve.stop()
  assert.equal(brain.received[2].turnSignal.aborted,true)
})

test('档案只认宿主身份和已核验的 QQ 信封，旧窗核对只列主人输入编号',async t=>{
  const brain=mockBrain(),nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  const events=[]
  const session={id:'web:fixture',snapshotEvents:()=>events}
  for (const [id,extra,expected] of [
    ['unknown',{},undefined],['mine',{rpcId:'rpc'},'owner'],['remote',{rpcId:'rpc',principal:{kind:'member'}},'guest'],
    ['owner',{principal:{kind:'owner'}},'owner'],['empty',{rpcId:'  '},undefined],
  ]) {
    const event=userMsg('以后叫我青蓝')
    event.data.id=id
    Object.assign(event.data.source,extra)
    events.push(event)
    await nerve.handleEvent(session,event)
    assert.equal(brain.received.at(-1).profileSpeaker,expected)
  }
  assert.deepEqual(brain.received.at(-1).ownerHistory(),['mine','owner'])
  const event=userMsg('以后叫我青蓝')
  event.data.id='typed'
  event.data.source.rpcId='real-window'
  await nerve.handleEvent('onebot-private-123',event)
  assert.equal(brain.received.at(-1).profileSpeaker,'guest')
  await nerve.handleEvent('onebot-private-123',{type:'user/message',data:{role:'user',id:'qq',
    source:{kind:'plugin:dsh-onebot'},content:'[08:35] <user_message qq="123" nickname="样本" mid="84">\n以后叫我青蓝\n</user_message>'}})
  assert.equal(brain.received.at(-1).profileSpeaker,'qq')
})

test('G5 传入：user 消息 → brain.receive', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('晚安'))
  assert.equal(brain.received.length, 1, 'receive 被调一次')
  assert.equal(brain.received[0].payload, '晚安')
})

test('V11 传入：定时任务不进入真人接收链', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', schedMsg('定时任务'))
  assert.equal(brain.received.length, 0, 'schedule 被丢弃，不进脑')
})

test('传入：非 user/message 事件不处理', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', { type: 'other/event', data: { source: { kind: 'user' } } })
  assert.equal(brain.received.length, 0)
})

test('真人消息在分发时已有草稿：等宿主退出同步 append 后只交接一次', async () => {
  const brain = mockBrain()
  let appending = false
  const attempts = []
  const agent = { session: { id: 'live' }, followup(message) {
    attempts.push({ id: message.id, appending })
    if (appending) throw Error('reentrant append')
  } }
  const ctx = mockCtx([agent])
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  const message = userMsg('请提醒我浇花')
  await ctx.listeners['agent/pre-step']({ agent, turn: 1 }, () => ({ kind: 'enter', messages: [message.data] }))
  brain.queue.push({ windowId: 'live', id: 'ready', text: '浇花' })
  appending = true
  const dispatched = ctx.listeners['session/event'](agent.session, message)
  appending = false
  await dispatched
  await nerve.drainSpeak()
  assert.deepEqual(attempts, [{ id: 'ready', appending: false }])
  nerve.stop()
})

test('V7 传出：speakIntent 放行 → pickOutgoing → followup', async () => {
  const followed = []
  const agent = { id: 'a', followup: (m) => followed.push(m) }
  const brain = mockBrain()
  brain.queue.push({ windowId: 'a', id: 's1', text: '想跟你说句话' })
  const ctx = mockCtx([agent])
  const nerve = createNerve({ ctx, brain, route })
  await nerve.drainSpeak()
  assert.equal(followed.length, 1, 'followup 被调')
  assert.equal(followed[0].source.kind, 'companion-self')
  assert.ok(followed[0].content[0].text.includes('想跟你说句话'), '台词本身在里面')
  assert.ok(followed[0].content[0].text.startsWith('（这是你自己的时间，不是对方发来的话。）'), '包了「自己的时间」——宿主不会把它当成用户的话去回复')
  assert.equal(brain.queue.length, 0, '意图已消费')
})

test('传出：主动说话包「自己的时间」——答应过的事用对应的引导语', async () => {
  const followed = []
  const agent = { id: 'a', followup: (m) => followed.push(m) }
  const brain = mockBrain()
  brain.queue.push({ windowId: 'a', id: 's1', text: '上次答应你的那件事，我记着呢', reason: 'promised' })
  brain.queue.push({ windowId: 'a', id: 's2', text: '忽然想到一个好玩的事', reason: 'desire' })
  const ctx = mockCtx([agent])
  const nerve = createNerve({ ctx, brain, route })
  await nerve.drainSpeak()
  assert.equal(followed.length, 2)
  assert.ok(followed[0].content[0].text.includes('对方曾请你联系'), 'promised 用答应事的引导语')
  assert.ok(followed[0].content[0].text.includes('别当对方来信回复'), 'promised 提醒不要当来信回复')
  assert.ok(followed[0].content[0].text.includes('不要声称已经设置或执行定时任务'), 'promised 禁止虚报定时任务')
  assert.ok(followed[1].content[0].text.includes('你想跟对方说点什么'), 'desire 用想说话的引导语')
  assert.ok(followed[1].content[0].text.includes('别复述这段说明'), 'desire 禁止复述包装说明')
  assert.ok(followed.every((m) => m.content[0].text.startsWith('（这是你自己的时间，不是对方发来的话。）')), '两条都包了自己的时间')
})

test('V9 传出：挑不到目标 → putDownSpeak 放回，不丢话', async () => {
  const brain = mockBrain()
  brain.queue.push({ windowId: 'a', id: 's1', text: '想跟你说句话' })
  const ctx = mockCtx([])   // 没有 agent
  const nerve = createNerve({ ctx, brain, route })
  await nerve.drainSpeak()
  assert.ok(brain.getPutDown(), 'putDownSpeak 被调，意图放回')
  assert.equal(brain.queue.length, 1, '意图还在队列里，等下次')
})

test('传出：speakIntent 否决（ok=false）→ 停下，不 followup', async () => {
  const followed = []
  const agent = { id: 'a', followup: (m) => followed.push(m) }
  const brain = mockBrain()
  brain.pendingSpeak = () => 1
  brain.speakIntent = () => ({ ok: false, vetoed: true })
  const ctx = mockCtx([agent])
  const nerve = createNerve({ ctx, brain, route })
  await nerve.drainSpeak()
  assert.equal(followed.length, 0, '被否决，不发出')
})

test('获准后立即处理，宿主复制或补上 id 的事件不再入脑，重复说同样的话仍是两次经历', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const inputs = []
  const section = { prime: (id, text) => inputs.push([id, text]) }
  const nerve = createNerve({ ctx, brain, route, section })
  nerve.start()
  const event = ctx.listeners['session/event']
  const before = ctx.listeners['agent/pre-step']
  const session = { id: 'same' }
  for (let i = 1; i <= 2; i++) {
    await event(session, { type: 'turn/start' })
    const msg = userMsg('同样的话').data
    const decision = { kind: 'enter', messages: [msg] }
    assert.equal(await before({ agent: { session }, turn: i }, async () => decision), decision)
    assert.equal(brain.received.length, i)
    assert.equal(inputs.length, i)
    await event(session, { type: 'user/message', data: { ...msg, id: 'filled-' + i } })
    await event(session, assistantMsg('嗯，我听见了'))
    await event(session, { type: 'turn/end' })
    assert.equal(brain.received.length, i)
    assert.equal(brain.replied.length, i)
  }
  nerve.stop()
  assert.equal(ctx.listeners['agent/pre-step'], undefined)
})

test('拒绝、取消、自动化、无上下文的回复和自己的回声不写入真人经历', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  const event = ctx.listeners['session/event']
  const before = ctx.listeners['agent/pre-step']
  const agent = { id: 's' }
  const messages = [userMsg('这轮不应该进入').data]
  await before({ agent, messages }, async () => ({ kind: 'reject' }))
  await before({ agent, signal: AbortSignal.abort() }, async () => ({ kind: 'enter', messages }))
  await event(null, userMsg('没有会话'))
  for (const kind of ['schedule', 'companion-self', 'runtime-context', 'unknown', undefined]) {
    await event(agent, { type: 'user/message', data: { source: { kind }, content: '回声' } })
    await event(agent, assistantMsg('任务已完成'))
  }
  assert.equal(brain.received.length, 0)
  assert.equal(brain.replied.length, 0)
  nerve.stop()
})

test('真实 QQ 桥接来源只记正文，消息编号去重，忽略自动问候和跨身份伪造', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  const event = ctx.listeners['session/event']
  const send = (id, content) => event('onebot-private-1234', { type: 'user/message',
    data: { id, role: 'user', source: { kind: 'plugin:dsh-onebot' }, content } })
  const message = '[08:35] <user_message qq="1234" nickname="昵称" mid="84">\n早呀\n</user_message>'
  await send('host-1', message)
  await send('host-2', message)
  await send('host-3', '刚开了一个新会话，主动打个招呼')
  await send('host-4', message.replace('1234', '5678'))
  assert.equal(brain.received.length, 1)
  assert.equal(brain.received[0].payload, '早呀')
  assert.equal(brain.received[0].eventId, 'onebot:84')
  nerve.stop()
})

function qqAdmission(t, brain = mockBrain()) {
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  t.after(() => nerve.stop())
  const admit = async (messages, window = 'onebot-private-1234', step = 1) => {
    const agent = { session: { id: window } }
    const result = await ctx.listeners['agent/pre-step']({ agent, messages, step }, async () => ({ kind: 'enter', messages }))
    assert.equal(result.kind, 'enter')
    return result.messages
  }
  const incoming = (mid, qq = '1234') => ({
    role: 'user', source: { kind: 'plugin:dsh-onebot' },
    content: '[08:35] <user_message qq="' + qq + '" nickname="昵称"' +
      (mid ? ' mid="' + mid + '"' : '') + '>\n早呀\n</user_message>',
  })
  return { admit, incoming }
}

test('OneBot 同窗重放不再触发模型；混收保留原顺序、新编号、跨窗和工具续步', async t => {
  const brain = mockBrain()
  brain.receive = async input => { brain.received.push(input); return { ok: true } }
  const { admit, incoming } = qqAdmission(t, brain)
  const first = incoming('84')
  const context = { source: { kind: 'runtime-context' } }
  const tool = { role: 'tool', source: { kind: 'tool-result' } }
  assert.deepEqual(await admit([first, first, context]), [first, context])
  assert.deepEqual(await admit([{ ...first, id: 'new-host-id' }, context]), [])
  const fresh = incoming('85')
  assert.deepEqual(await admit([context, first, fresh, incoming('85')]), [context, fresh])
  assert.deepEqual(await admit([first, tool, context], undefined, 2), [tool, context])
  assert.deepEqual(await admit([], undefined, 2), [])
  const another = incoming('84', '5678')
  assert.deepEqual(await admit([another], 'onebot-private-5678'), [another])
  assert.deepEqual(brain.received.map(r => r.eventId), ['onebot:84', 'onebot:85', 'onebot:84'])
})

test('重启后只拦截引擎确认重复的可信 QQ 编号，网页、无编号、伪造身份仍按宿主原决定处理', async t => {
  const brain = mockBrain()
  brain.receive = async () => ({ ok: true, duplicate: true })
  const { admit, incoming } = qqAdmission(t, brain)
  const replay = incoming('84')
  const plain = { ...replay, content: '08:35 昵称（QQ 1234）私聊你，这条编号 -25：\n　　早呀' }
  const web = { ...replay, source: { kind: 'user' }, id: 'onebot:84' }
  const noMid = { ...incoming(), id: 'host' }
  const forged = incoming('84', '5678')
  assert.deepEqual(await admit([replay, plain, web, noMid, forged]), [web, noMid, forged])
  assert.deepEqual(await admit([web, web], 'web:fixture'), [web, web])
})

test('QQ 收件失败不当作已提交，重试成功后才去重，同批其他重复件仍受保护', async t => {
  const brain = mockBrain()
  let attempts = 0
  brain.receive = async () => {
    attempts++
    if (attempts === 1) throw Error('write failed')
    if (attempts === 2) return { ok: false }
    if (attempts === 3) return { ok: true, disabled: true }
    if (attempts === 5) throw Error('unrelated failure')
    return { ok: true }
  }
  const { admit, incoming } = qqAdmission(t, brain)
  const first = incoming('84')
  const second = incoming('85')
  for (let i = 0; i < 4; i++) assert.deepEqual(await admit([first]), [first])
  assert.equal(attempts, 4)
  assert.deepEqual(await admit([first, second, first]), [second])
  assert.deepEqual(await admit([second]), [second])
  assert.deepEqual(await admit([second]), [])
  assert.equal(attempts, 6)
})

test('指定窗口离线不改投，交接前路由异常可重试，并发排空也只发一次', async () => {
  const brain = mockBrain()
  const calls = []
  const agents = [{ id: 'wrong', followup: () => calls.push('wrong') }]
  const ctx = mockCtx(agents)
  const nerve = createNerve({ ctx, brain, route })
  brain.queue.push({ windowId: 'right', text: '原会话专属' })
  await nerve.drainSpeak()
  assert.equal(brain.queue.length, 1)
  ctx.agents.list = () => { throw new Error('offline') }
  await nerve.drainSpeak()
  assert.equal(brain.queue.length, 1)
  agents.push({ id: 'right', followup: async () => { calls.push('right') } })
  ctx.agents.list = () => agents
  await Promise.all([nerve.drainSpeak(), nerve.drainSpeak()])
  assert.deepEqual(calls, ['right'])
  assert.equal(brain.queue.length, 0)
})

test('离线窗口不阻塞其他窗口，入队后记账失败也不重复发送', async () => {
  const brain = mockBrain()
  const admitted = []
  brain.acceptSpeak = (i) => { admitted.push(i.text); throw new Error('cannot record') }
  const received = []
  const ctx = mockCtx([{ id: 'online', followup: (m) => { received.push(m) } }])
  const nerve = createNerve({ ctx, brain, route })
  brain.queue.push({ windowId: 'a', text: 'A' }, { windowId: 'b', text: 'B' }, { windowId: 'online', text: 'C' })
  await nerve.drainSpeak()
  await nerve.drainSpeak()
  assert.deepEqual(brain.queue.map((i) => i.text), ['A', 'B'])
  assert.deepEqual(admitted, ['C'])
  assert.equal(received.length, 1)
  assert.equal(received[0].source.kind, 'companion-self')
})

test('stop() 注销监听；重复 start 不重复注册', () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  assert.ok(ctx.listeners['session/event'], '注册了监听')
  nerve.stop()
  assert.equal(ctx.listeners['session/event'], undefined, 'stop 后注销')
  nerve.start()
  nerve.start()
  assert.ok(ctx.listeners['session/event'], '重复 start 不重复注册')
})

test('工作模式开着：仍接收真人消息，但不主动打扰', async () => {
  const brain = mockBrain()
  brain.config.workModeEnabled = true
  brain.queue.push({ windowId: 'sid', text: '本该说的话' })   // 有话说，但工作模式下不该往外送
  const ctx = mockCtx([{ id: 'sid', followup: (m) => brain.followed.push(m) }])
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('帮我写个函数'))
  assert.equal(brain.received.length, 1, '工作模式仍要处理真人输入')
  assert.equal(brain.followed.length, 0, '工作模式：也不主动说话')
})

test('工作模式关着：恢复普通，进脑且说话', async () => {
  const brain = mockBrain()
  brain.config.workModeEnabled = false
  brain.queue.push({ windowId: 'sid', text: '想说的话' })
  const ctx = mockCtx([{ id: 'sid', followup: (m) => brain.followed.push(m) }])
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('你好呀'))
  assert.equal(brain.received.length, 1, '关着：正常进脑')
  assert.equal(brain.followed.length, 1, '关着：正常说话')
})


test('道晚安 → 同步入睡（goToSleep 被调），且这句话本身也进脑', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('晚安'))
  assert.equal(brain.slept, 1, '道晚安该触发入睡')
  assert.equal(brain.received.length, 1, '「晚安」这句话也要进脑')
})

test('「睡了吗」是问句 → 不触发入睡', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('你睡了吗'))
  assert.equal(brain.slept, 0, '问句不触发')
})

test('「还没睡」是否定 → 不触发入睡', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('我还没睡'))
  assert.equal(brain.slept, 0)
})

// ---- agent 回复 → noteReply（后果学习/习惯的生产接线，原来这条没接） ----

const assistantMsg = (text) => ({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } })

test('明确标号的旧助手输出和终止事件都不能改动当前回复或其归属', async t => {
  const brain=mockBrain(), receipts=[], usage=[]
  brain.endTurn=(sid,final)=>{ if (final) receipts.push(final) }
  brain.noteDialogueUsage=(sid,value)=>usage.push(value)
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  const emit=event=>nerve.handleEvent('river',event)
  const reply=(turn,seq)=>emit({type:'assistant/message',seq,data:{turn,usage:seq,
    message:{source:{kind:'model'},content:'回复'+seq,id:'r'+seq}}})
  const end=turn=>emit({type:'turn/end',data:{turn,reason:{kind:'completed'}}})
  await emit({type:'turn/start',data:{turn:2}})
  await emit(userMsg('第二轮'))
  await reply(1,14)
  await reply(2,15)
  await reply(1,16)
  await end(1)
  assert.equal(brain.received[0].turnSignal.aborted,false)
  await end(2)
  assert.deepEqual(brain.replied,['回复15'])
  assert.deepEqual(usage,[15])
  assert.deepEqual(receipts,[{turnId:'r15',turn:2,seq:15}])
})

test('未入脑的原件经宿主取件再退回时沿用原许可，正文被换或普通重投不获许可', async t=>{
  for(const mode of ['retry','changed','duplicate']) {
    const brain=mockBrain(),ctx=mockCtx()
    const old={id:1}
    brain.judgeInputPermit=()=>old
    const nerve=createNerve({ctx,brain,route})
    nerve.start()
    t.after(()=>nerve.stop())
    const agent={session:{id:'old'}}
    const message={...userMsg('原件').data,id:'claim'}
    const queue=msg=>nerve.handleEvent(agent.session,{type:'agent/inbox/spliced',
      data:{target:'next-turn',start:0,inserted:[msg]}})
    await queue(message)
    if(mode!=='duplicate') ctx.listeners['agent/inbox/claimed']({agent,message})
    brain.judgeInputPermit=()=>({id:2})
    const next=structuredClone(message)
    if(mode==='changed') next.content[0].text='替换后'
    await queue(next)
    await nerve.handleEvent(agent.session,{type:'user/message',data:next})
    assert.equal(brain.received[0].judgeAtEnqueue,mode==='retry' ? old : undefined)
  }
})

test('没有编号的原生跟进仅同会话冻结原件沿用收件权限，不能按正文冒领',async t=>{
  for (const mode of ['original','same-text','another-session','discarded','twice','unfrozen']) {
    const brain=mockBrain(),ctx=mockCtx(),permit={original:true}
    const session={id:'web:unmarked'}
    const msg=userMsg('合成材料').data
    if(mode!=='unfrozen') Object.freeze(msg)
    brain.referencePermit=brain.judgeInputPermit=brain.embedInputPermit=()=>permit
    const nerve=createNerve({ctx,brain,route})
    nerve.start()
    t.after(()=>nerve.stop())
    const queue=()=>nerve.handleEvent(session,{type:'agent/inbox/spliced',data:{inserted:[msg]}})
    await queue()
    if(mode==='twice') await queue()
    if(mode==='discarded')ctx.listeners['agent/inbox/discarded']({agent:{session},message:msg})
    const messages=[mode==='same-text'?Object.freeze(structuredClone(msg)):msg]
    const agent={session:mode==='another-session'?{...session}:session}
    await ctx.listeners['agent/pre-step']({agent,messages},()=>({kind:'enter',messages}))
    assert.equal(brain.received.length,1)
    for(const field of ['judgeAtEnqueue','referenceAtEnqueue','embedAtEnqueue']){
      assert.ok(Object.hasOwn(brain.received[0],field))
      assert.equal(brain.received[0][field],mode==='original'?permit:undefined)
    }
  }
})

test('取消时退回的无编号副本不重新领权，原件完成后同文新消息独立处理',async t=>{
  const brain=mockBrain(),ctx=mockCtx(),session={id:'web:no-id'}
  const nerve=createNerve({ctx,brain,route})
  nerve.start()
  t.after(()=>nerve.stop())
  const original=()=>Object.freeze(userMsg('相同合成文本').data)
  const queue=msg=>nerve.handleEvent(session,{type:'agent/inbox/spliced',data:{target:'next-turn',start:0,inserted:[msg]}})
  const admit=m=>ctx.listeners['agent/pre-step']({agent:{session},messages:[m]},()=>({kind:'enter',messages:[m]}))
  const first=original(), copy=original(), next=original()
  brain.receive=async input=>{brain.received.push(input);return {ok:true}}
  await queue(first)
  ctx.listeners['agent/inbox/claimed']({agent:{session},message:first,turn:1})
  brain.referencePermit=brain.embedInputPermit=brain.judgeInputPermit=()=>({epoch:2})
  await queue(copy)
  await admit(copy)
  for(const k of ['referenceAtEnqueue','embedAtEnqueue','judgeAtEnqueue'])assert.equal(brain.received[0][k],undefined)
  // 预检已入脑，但宿主尚未正式追加 user/message，仍可能再次退回。
  await nerve.handleEvent(session,{type:'turn/end'})
  const returned=original()
  await queue(returned)
  await admit(returned)
  for(const k of ['referenceAtEnqueue','embedAtEnqueue','judgeAtEnqueue'])assert.equal(brain.received[1][k],undefined)
  await nerve.handleEvent(session,{type:'user/message',data:structuredClone(returned)})
  await nerve.handleEvent(session,{type:'turn/end'})
  await queue(next)
  await admit(next)
  assert.equal(brain.received[2].referenceAtEnqueue.epoch,2)
})

test('跨 513 窗口丢票时不按当前设置给旧件补发授权',async t=>{
  const brain=mockBrain()
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  const msg={...userMsg('合成收件').data,id:'first'}
  for(let i=0;i<513;i++) {
    await nerve.handleEvent('s'+i,{type:'agent/inbox/spliced',data:{inserted:[msg]}})
  }
  brain.judgeInputPermit=brain.embedInputPermit=brain.referencePermit=()=>({latest:true})
  await nerve.handleEvent('s0',{type:'user/message',data:{...msg}})
  const received=brain.received[0]
  for(const field of ['judgeAtEnqueue','embedAtEnqueue','referenceAtEnqueue']) {
    assert.ok(Object.hasOwn(received,field))
    assert.ok(received[field]==null)
  }
})

test('同回合倒序或重放工具事件不能覆盖已确认的最终回复',async t=>{
  const brain=mockBrain(),done=[],usage=[]
  brain.endTurn=(sid,final)=>{ if(final) done.push(final) }
  brain.noteDialogueUsage=(sid,item)=>usage.push(item)
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  const emit=event=>nerve.handleEvent('web',event)
  const step=seq=>emit({type:'assistant/message',seq,data:{turn:7,usage:seq,message:{id:'m'+seq,
    source:{kind:'model'},content:[{type:'text',text:'步骤'+seq},...(seq===11?[]:[{type:'tool-call'}])]}}})
  await emit({type:'turn/start',data:{turn:7}})
  await emit(userMsg('核对'))
  for(const seq of [10,11,10,9,11])await step(seq)
  await emit({type:'turn/end',data:{turn:7,reason:{kind:'completed'}}})
  assert.deepEqual(brain.replied,['步骤10','步骤11'])
  assert.deepEqual(usage,[10,11])
  assert.deepEqual(done,[{turnId:'m11',turn:7,seq:11}])
})

test('没有回合框架的宿主在最终正文后释放工具许可，中间工具步保留',async t=>{
  const brain=mockBrain()
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  await nerve.handleEvent('web',userMsg('看一下'))
  const turn=brain.received[0].turnSignal
  const tool=assistantMsg('我查一下')
  tool.data.message.content.push({type:'tool-call'})
  await nerve.handleEvent('web',tool)
  assert.equal(turn.aborted,false)
  await nerve.handleEvent('web',assistantMsg('查到了'))
  assert.equal(turn.aborted,true)
})

test('旧宿主无回合事件时新原件撤销上一轮信号，重复通知不误撤',async t=>{
  const brain=mockBrain()
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  const emit=id=>nerve.handleEvent('river',{type:'user/message',data:{...userMsg('人类原件').data,id}})
  await emit('first')
  const old=brain.received[0].turnSignal
  await emit('first')
  assert.equal(old.aborted,false)
  await emit('next')
  assert.equal(old.aborted,true)
  assert.equal(brain.received[1].turnSignal.aborted,false)
})

test('入队即打断随笔，自动化、空白、回声和重放不打断',async t=>{
  const brain=mockBrain()
  let count=0
  brain.interruptEssay=()=>{ count++ }
  const nerve=createNerve({ctx:mockCtx(),brain,route})
  t.after(()=>nerve.stop())
  const insert=(...inserted)=>nerve.handleEvent('river',{type:'agent/inbox/spliced',data:{inserted}})
  await insert(schedMsg('定时').data,userMsg(' ').data,{source:{kind:'companion-self'},content:'回声'})
  assert.equal(count,0)
  const msg={...userMsg('我来了').data,id:'one'}
  await insert(msg)
  assert.equal(count,1)
  assert.equal(brain.received.length,0)
  await insert({...msg})
  assert.equal(count,1)
  await insert(userMsg('未标号新来信').data)
  assert.equal(count,2)
})

test('回复按原输入关联证据，工具中间文本与最终正文区分，结束后分窗口清除', async t => {
  const brain = mockBrain(), ctx = mockCtx(), records = []
  const section = { said: new Map(), prime(id, text, excludeId) { this.said.set(id, { text, excludeId }) } }
  brain.receive = async ({ eventId }) => ({ memoryId: 'original-' + eventId })
  brain.cognition = { forgetEvidence(id) { records.push(['clear',id]) } }
  brain.noteReply = (text, { windowId, eventId, excludeId, intermediate }) => {
    records.push([text,windowId,eventId,excludeId,intermediate])
  }
  const nerve = createNerve({ ctx, brain, route, section })
  nerve.start()
  t.after(() => nerve.stop())
  const event = ctx.listeners['session/event']
  const receive = (id, key) => event(id, { type:'user/message', data:{ ...userMsg('原文').data, id:key } })
  await receive('a','1')
  await receive('b','2')
  await receive('a','3')
  const mixed = assistantMsg('先核对')
  mixed.data.message.id = 'reply-1'
  mixed.data.message.content.push({ type:'tool-call', name:'fixture' })
  await event('a', mixed)
  await event('a', { type:'user/message', data:{source:{kind:'compact-checkpoint'},content:'合成压缩摘要'} })
  // 查询缓存可能已经过期，不能靠查询文本重新推断回复归属。
  section.said.delete('a')
  await event('a', { ...assistantMsg('已核对'), seq:17 })
  await event('a', { type:'turn/end', data:{reason:{kind:'completed'}} })
  await event('a', assistantMsg('过期输出'))
  await event('b', { ...assistantMsg('另一会话'), seq:19 })
  assert.deepEqual(records, [
    ['clear','a'],
    ['先核对','a','reply-1','original-3',true],
    ['已核对','a',17,'original-3',false],
    ['clear','a'],
    ['另一会话','b',19,'original-2',false],
    ['clear','b'],
  ])
  const size=records.length
  nerve.stop()
  assert.equal(records.length,size)
  assert.equal(section.said.size,0)
})

test('中止、拒绝、空回复和自动任务均结束证据归属，迟到的收件不能复活旧轮次', async t => {
  const brain = mockBrain(), ctx = mockCtx(), cleared = []
  brain.cognition = { forgetEvidence: id => cleared.push(id) }
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  t.after(() => nerve.stop())
  const event = ctx.listeners['session/event']
  for (const kind of ['blocked','aborted','error','completed']) {
    await event(kind, userMsg('这轮没有完整回复'))
    if (kind === 'aborted') {
      const msg = assistantMsg('残句')
      msg.data.interrupted = true
      await event(kind,msg)
    }
    await event(kind, { type:'turn/end', data:{reason:{kind}} })
    await event(kind, assistantMsg('迟到的输出'))
  }
  await event('scheduled',userMsg('在吗'))
  await event('scheduled',schedMsg('背景任务'))
  await event('scheduled',assistantMsg('自动输出'))
  let resolve
  brain.receive = () => new Promise(done => { resolve = done })
  const pending = event('old',userMsg('旧消息'))
  await event('old',{ type:'turn/end' })
  resolve({ memoryId:'late' })
  await pending
  await event('old',assistantMsg('上一轮已结束'))
  assert.deepEqual(cleared,['blocked','aborted','error','completed','scheduled','old'])
  assert.deepEqual(brain.replied,[])
})

test('接线：agent 回复 → brain.noteReply（记下她是怎么做的）', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('在吗'))
  await ctx.listeners['session/event']('sid', assistantMsg('抱歉，是我弄错了'))
  assert.equal(brain.replied.length, 1, 'noteReply 被调')
  assert.equal(brain.replied[0], '抱歉，是我弄错了')
  assert.equal(brain.received.length, 1, '只有最初的真人输入进 receive')
})

test('接线：assistant/message 只取 text 块，tool-call 这些中间产物不算说话', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('在吗'))
  await ctx.listeners['session/event']('sid', { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash' }, { type: 'text', text: '改好了' }] } } })
  assert.equal(brain.replied.length, 1)
  assert.equal(brain.replied[0], '改好了', '只取 text')
})

test('中断的助手输出不参与偏好或记忆学习', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('在吗'))
  const interrupted = assistantMsg('尚未说完的片段')
  interrupted.data.interrupted = true
  await ctx.listeners['session/event']('sid', interrupted)
  assert.deepEqual(brain.replied, [])
  await ctx.listeners['session/event']('sid', assistantMsg('完整的答复'))
  assert.deepEqual(brain.replied, ['完整的答复'])
  nerve.stop()
})

test('接线：工作模式也能记下自己的回复', async () => {
  const brain = mockBrain()
  brain.config.workModeEnabled = true
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('在吗'))
  await ctx.listeners['session/event']('sid', assistantMsg('写代码中'))
  assert.equal(brain.replied.length, 1, '工作模式照常记录回复')
})

test('接线：engineEnabled 关着——user 消息和 agent 回复都不转发', async () => {
  const brain = mockBrain()
  brain.config.engineEnabled = false
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('你好'))
  await ctx.listeners['session/event']('sid', assistantMsg('在的'))
  assert.equal(brain.received.length, 0, '总开关关着不进脑')
  assert.equal(brain.replied.length, 0, '总开关关着不记回复')
})

test('接线：空回复（没有 text）不调 noteReply', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('在吗'))
  await ctx.listeners['session/event']('sid', { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash' }] } } })
  assert.equal(brain.replied.length, 0, '没有话就不记')
})

// 离线回放 DSH 0.3.0-rc.4 的事件顺序。仅跟临时 SQLite 和合成消息交互。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
const engineRoot = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
const { createBrain } = await import(pathToFileURL(join(engineRoot, 'src/core/brain.js')))
const liveRoute = await import(pathToFileURL(join(engineRoot, 'src/core/nerve-route.js')))

test('正式睡前路由只为私聊即时晚安入睡，提醒、否定与群聊照常收件',async t=>{
  const ctx=mockCtx(), brain=mockBrain()
  const nerve=createNerve({ctx,brain,route:liveRoute})
  nerve.start()
  t.after(()=>nerve.stop())
  const emit=ctx.listeners['session/event']
  const session={id:'web:bedtime'}
  const messages=['今晚十点提醒我睡觉','半小时后通知我去睡觉'].map((s,i)=>({...userMsg(s).data,role:'user',id:'bed-'+i}))
  await emit(session,{type:'agent/inbox/spliced',data:{inserted:messages}})
  await emit(session,{type:'turn/start',data:{turn:1}})
  await ctx.listeners['agent/pre-step']({agent:{session},turn:1,step:1,messages},async()=>({kind:'enter',messages}))
  for(const data of messages) await emit(session,{type:'user/message',data})
  await emit(session,{type:'turn/end',data:{turn:1}})
  assert.equal(brain.received.length,2)
  assert.equal(brain.slept,0)
  await emit(session,userMsg('现在不要睡觉'))
  await emit(session,userMsg('他说晚安'))
  await emit('group:bedtime',userMsg('我去睡了'))
  assert.equal(brain.received.length,5)
  assert.equal(brain.slept,0)
  await emit(session,userMsg('晚安'))
  assert.equal(brain.slept,1)
})

test('网页只跳过同号同文且有完整答复的重放，保留中断和新请求', async t => {
  const ctx = mockCtx(), brain = mockBrain()
  brain.receive = async () => ({ ok: true, duplicate: true })
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  t.after(() => nerve.stop())
  const msg = { ...userMsg('还在吗').data, id: 'request', role: 'user' }
  const output = { type: 'assistant/message', data: { turn: 1, message: { ...assistantMsg('我在').data.message, source: {kind:'model'} } } }
  const end = { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }
  const events = [{ type: 'turn/start', data: { turn: 1 } }, { type: 'user/message', data: msg }, output, end]
  const agent = { session: { id: 'web:fixture', snapshotEvents: () => events } }
  const admit = async (...messages) => (await ctx.listeners['agent/pre-step']({agent, turn:2}, () => ({kind:'enter', messages}))).messages
  const edited = { ...msg, content: userMsg('修改后的新问题').data.content }
  const fresh = { ...msg, id: 'new' }
  assert.deepEqual(await admit(msg, fresh, edited), [fresh, edited])
  assert.deepEqual(await admit(msg), [])
  end.data.reason.kind = 'aborted'
  assert.deepEqual(await admit(msg), [msg])
  end.data.reason.kind = 'completed'
  output.data.interrupted = true
  assert.deepEqual(await admit(msg), [msg])
  output.data.interrupted = false
  output.data.message.content.push({type:'tool-call'})
  assert.deepEqual(await admit(msg), [msg])
})

for (const restart of [false, true]) {
  test('网页首步前中断退回的原件只补记回复编号，不恢复工具或记忆权限，重建接线=' + restart, async t => {
    const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-returned-'))
    writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
      embedMode: 'off', modelEnabled: false, sleepEnabled: false, backupEnabled: false,
    }))
    const ctx = mockCtx()
    const msg = { ...userMsg('还在吗').data, id: 'host-original', role: 'user' }
    const inserted = { type: 'agent/inbox/spliced', data: { inserted: [msg] } }
    const events = [inserted]
    const session = { id: 'web:fixture', snapshotEvents: () => events }
    let brain, nerve
    function start() {
      brain = createBrain({ dataRoot, chatFetch: () => assert.fail('unexpected network') })
      nerve = createNerve({ ctx, brain, route: liveRoute })
      nerve.start()
    }
    const close = () => { nerve.stop(); brain.studio.close(); brain.store.close() }
    start()
    t.after(() => { close(); rmSync(dataRoot, { recursive: true, force: true }) })
    const admit = async turn => {
      await nerve.handleEvent(session, { type: 'turn/start', data: { turn } })
      const d = await ctx.listeners['agent/pre-step']({ agent: { session }, turn }, () => ({ kind: 'enter', messages: [msg] }))
      assert.deepEqual(d.messages, [msg])
    }
    const reply = id => nerve.handleEvent(session, { type: 'assistant/message',
      data: { message: { ...assistantMsg('我在').data.message, id, source: { kind: 'model' } } } })
    const count = () => brain.store.prepare('SELECT count(*) AS n FROM observed_replies').get().n
    await admit(1)
    const size = brain.memory.count()
    events.push(inserted)
    await nerve.handleEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    if (restart) { close(); start() }
    await admit(2)
    await reply('unrelated')
    assert.equal(count(), 0)
    events.push({ type: 'user/message', data: msg })
    await nerve.handleEvent(session, events.at(-1))
    assert.equal(brain.senseState(session.id), '')
    assert.equal(brain.claimSearch(session.id).ok, false)
    await reply('response')
    await reply('response')
    assert.equal(count(), 1)
    await admit(3)
    await reply('replay')
    assert.equal(count(), 1)
    assert.equal(brain.memory.count(), size)
    assert.equal(brain.store.prepare('SELECT count(*) AS n FROM experiences').get().n, 1)
  })
}

async function deliveryFixture(t, handler = () => {}) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-contact-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    timezone: 'Asia/Shanghai', embedMode: 'off', modelEnabled: false, sleepEnabled: false, backupEnabled: false,
  }))
  let time = Date.parse('2026-01-01T14:01:00+08:00')
  const brain = createBrain({ dataRoot, now: () => time, chatFetch: () => assert.fail('unexpected network') })
  const windowId = 'contact-fixture'
  const request = await brain.receive({ source: 'human', windowId, payload: '请提醒我浇花', eventId: 'request' })
  const intent = brain.enqueueSpeak('合成草稿', {
    kind: 'spontaneous', reason: 'promised', windowId, requestId: request.memoryId, revision: request.revision,
  })
  const inbox = []
  const agent = { id: 'different-agent-name', session: { id: windowId },
    followup(message) { inbox.push(message); return handler(message) } }
  const ctx = mockCtx([agent])
  const nerve = createNerve({ ctx, brain, route: liveRoute, handoffTimeoutMs: 20 })
  nerve.start()
  t.after(() => {
    nerve.stop()
    brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  const state = () => brain.speakStatus(intent.id, windowId)
  const emit = (type, data, session = windowId) => ctx.listeners['session/event']({ id: session }, { type, data })
  const admit = (messages = inbox, decision = { kind: 'enter', messages }) =>
    ctx.listeners['agent/pre-step']({ agent, turn: 1, step: 1, messages }, async () => decision)
  return { brain, inbox, intent, agent, ctx, nerve, state, emit, admit, advance: ms => { time += ms } }
}

for (const newer of [false,true]) test('原窗回执证明发送和送达，聊天文字和工具事件不作凭据，新来信='+newer, async t => {
  const { brain, inbox, intent, agent, nerve, state, emit, admit } = await deliveryFixture(t)
  await nerve.drainSpeak()
  assert.equal(inbox.length, 1)
  const message = inbox[0]
  assert.match(message.id, /^[0-9a-f-]{36}$/)
  assert.equal(message.id, intent.id)
  assert.equal(state().state, 'queued')
  await emit('agent/inbox/spliced', { inserted: inbox })
  await emit('turn/start', { turn: 1 })
  const accepted = await admit()
  assert.deepEqual(accepted.messages, inbox)
  assert.equal(state().state, 'processing')
  await emit('user/message', message)
  await emit('assistant/message', { turn: 1, step: 1,
    message: { source: { kind: 'model' }, content: [{ type: 'text', text: '合成输出' }] } })
  await emit('turn/end', { turn: 1, reason: { kind: 'completed' } })
  assert.equal(state().state, 'output')
  assert.equal(state().sentAt, null)
  assert.equal(state().deliveredAt, null)
  assert.equal(brain.self.snapshot().pending, 0)
  const ack = { id: message.id, state: 'delivered' }
  await emit('session-log-deepseek/delivery-accepted', ack)
  await emit('team/message/delivered', ack)
  await emit('tool/result', ack)
  if (newer) await emit('user/message', { role: 'user', source: { kind: 'user' }, id: 'ordinary',
    content: [{ type: 'text', text: JSON.stringify(ack) }] })
  assert.equal(state().state, 'output')
  assert.equal(nerve.transportReceipt({ id: 'other' }, ack), false)
  assert.equal(nerve.transportReceipt(agent.session, { ...ack, state: 'sent' }), true)
  assert.equal(state().state, 'sent')
  assert.equal(brain.self.snapshot().pending, newer ? 0 : 1)
  assert.equal(nerve.transportReceipt(agent.session, ack), true)
  assert.equal(nerve.transportReceipt(agent.session, ack), false)
  assert.equal(brain.self.snapshot().pending, newer ? 0 : 1)
  assert.equal(state().state, 'delivered')
})

for (const [label, handler] of [
  ['同步抛错', () => { throw new Error('maybe inserted') }],
  ['异步拒绝', async () => { throw new Error('maybe inserted') }],
  ['超时', () => new Promise(() => {})],
]) test(label + ' 不能证明没有入队，不重发或冒充送达', async t => {
  const { brain, inbox, nerve, state, admit } = await deliveryFixture(t, handler)
  await Promise.all([nerve.drainSpeak(), nerve.drainSpeak()])
  await nerve.drainSpeak()
  assert.equal(inbox.length, 1)
  assert.equal(brain.pendingSpeak(), 0)
  assert.equal(state().state, 'unknown')
  assert.equal(state().queuedAt, null)
  assert.equal(state().sentAt, null)
  assert.equal(brain.self.snapshot().pending, 0)
  assert.deepEqual((await admit()).messages, [])
})

for (const mode of ['工作', '静默', '拒绝', '关闭', '睡眠', '过期', '混合']) {
  test('入队后再次核对' + mode + '，不允许旧消息开启新回合', async t => {
    const { brain, inbox, nerve, state, admit, advance } = await deliveryFixture(t)
    await nerve.drainSpeak()
    if (mode === '工作') brain.config.workModeEnabled = true
    if (mode === '静默') brain.config.quietStart = '14:01'
    if (mode === '关闭') brain.config.engineEnabled = false
    if (mode === '拒绝') await brain.receive({ windowId: 'contact-fixture', payload: '以后别主动找我了', eventId: 'no' })
    if (mode === '睡眠') brain.forceAsleep()
    if (mode === '过期') advance(30 * 60e3)
    const other = mode === '混合' ? [{ id: 'regular', role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: '测试消息' }] }] : []
    assert.deepEqual((await admit([...inbox, ...other])).messages, other)
    assert.ok(['failed', 'cancelled', 'unknown'].includes(state().state))
    assert.deepEqual((await admit()).messages, [])
    assert.equal(brain.self.snapshot().pending, 0)
  })
}

for (const mode of ['discarded', 'blocked', 'error', 'interrupted', 'max-tokens', 'duplicate']) {
  test('宿主回合结束边界 ' + mode, async t => {
    const { brain, agent, ctx, inbox, nerve, state, emit, admit } = await deliveryFixture(t)
    await nerve.drainSpeak()
    if (mode === 'discarded') ctx.listeners['agent/inbox/discarded']({ agent, message: inbox[0] })
    else if (mode === 'blocked') await admit(inbox, { kind: 'reject' })
    else {
      await emit('turn/start', { turn: 1 })
      await admit()
      await emit('user/message', inbox[0])
      if (mode === 'interrupted' || mode==='max-tokens') await emit('assistant/message', { turn: 1, interrupted: mode==='interrupted',
        message: { source: { kind: 'model' }, content: [{ type: 'text', text: '半句话' }] } })
      if (mode === 'duplicate') assert.deepEqual((await admit()).messages, [])
      await emit('turn/end', { turn: 1, reason: { kind: mode === 'interrupted' ? 'aborted' : mode==='max-tokens' ? mode : 'error' } })
    }
    assert.equal(state().state, mode === 'interrupted' || mode==='max-tokens' ? 'unknown' : 'failed')
    assert.equal(state().sentAt, null)
    assert.equal(state().deliveredAt, null)
    assert.equal(brain.self.snapshot().pending, 0)
    await nerve.drainSpeak()
    assert.equal(inbox.length, 1)
  })
}

test('宿主明确拒绝接收，记录失败；普通异步错误仍视为未知', async t => {
  const { nerve, state, inbox } = await deliveryFixture(t, () => ({ accepted: false }))
  await nerve.drainSpeak()
  assert.equal(state().state, 'failed')
  assert.equal(state().queuedAt, null)
  assert.equal(state().sentAt, null)
  await nerve.drainSpeak()
  assert.equal(inbox.length, 1)
})

test('收件箱先记录入队，后续监听器抛异常也不重复交接或丢失证据', async t => {
  const fixture = await deliveryFixture(t, message => {
    void fixture.emit('agent/inbox/spliced', { inserted: [message] })
    throw Error('synthetic observer error')
  })
  await fixture.nerve.drainSpeak()
  assert.equal(fixture.state().state, 'queued')
  assert.notEqual(fixture.state().queuedAt, null)
  await fixture.nerve.drainSpeak()
  assert.equal(fixture.inbox.length, 1)
})

test('同一会话只有子代理时不改投，顶层原窗口恢复后才交接', async t => {
  const { agent, nerve, state, brain, inbox } = await deliveryFixture(t)
  agent.session.header = { delegationDepth: 1 }
  await nerve.drainSpeak()
  assert.equal(brain.pendingSpeak(), 1)
  assert.equal(state().state, 'generated')
  assert.equal(inbox.length, 0)
  agent.session.header.delegationDepth = 0
  await nerve.drainSpeak()
  assert.equal(inbox.length, 1)
  assert.equal(state().state, 'queued')
})

test('同一步逐条收件和记账，只为最后获准的新原件预取；异常尾件与工具续步不覆盖它',async t=>{
  const ctx=mockCtx(),brain=mockBrain(),stored=[],primed=[]
  brain.receive=async ({payload,eventId})=>{
    brain.received.push(eventId)
    if (payload==='收件失败') throw Error('fixture')
    if (payload==='被过滤') return {ok:true,ignored:true}
    if (payload==='重复') return {ok:true,duplicate:true}
    stored.push(payload)
    return {ok:true,memoryId:'receipt-'+eventId}
  }
  const section={prime(id,text,excludeId){
    primed.push([id,text,excludeId,[...stored]])
  }}
  const nerve=createNerve({ctx,brain,route,section})
  nerve.start()
  t.after(()=>nerve.stop())
  const session={id:'web:batch'},agent={session}
  const event=ctx.listeners['session/event']
  await event(session,{type:'turn/start',data:{turn:1}})
  const messages=['我的风筝是蓝色的','我的风筝是什么颜色？','收件失败','重复','被过滤']
    .map((text,i)=>({...userMsg(text).data,id:String(i+1)}))
  const enter=async list=>ctx.listeners['agent/pre-step']({agent,messages:list},()=>({kind:'enter',messages:list}))
  assert.deepEqual((await enter(messages)).messages,messages)
  await enter([{role:'tool',content:[{type:'text',text:'合成结果'}]}])
  assert.deepEqual(brain.received,['1','2','3','4','5'])
  assert.deepEqual(primed,[['web:batch','我的风筝是什么颜色？','receipt-2',['我的风筝是蓝色的','我的风筝是什么颜色？']]])
})

test('同批收件期间撤销本轮，不启动遗留预取',async t=>{
  const ctx=mockCtx(),brain=mockBrain(),controller=new AbortController()
  const primed=[]
  brain.receive=async ({eventId})=>{
    if (eventId==='2') controller.abort()
    return {ok:true,memoryId:'receipt-'+eventId}
  }
  const nerve=createNerve({ctx,brain,route,section:{prime:(id,text)=>primed.push([id,text])}})
  nerve.start()
  t.after(()=>nerve.stop())
  const agent={session:{id:'web:cancel'}}
  const messages=['1','2'].map(id=>({...userMsg(id).data,id}))
  await ctx.listeners['agent/pre-step']({agent,signal:controller.signal,messages},()=>({kind:'enter',messages}))
  assert.deepEqual(primed,[])
})

test('后续输入处理中撤回同批原件，不再预取，也不退回旧参考',async t=>{
  const ctx=mockCtx(),brain=mockBrain(),primed=[],session={id:'web:withdraw'}
  const section={said:new Map(),prime(id,text){primed.push(text);this.said.set(id,text)}}
  let withdrawn=false
  brain.memory={isDetached:id=>withdrawn && id==='fact'}
  brain.receive=async ({eventId})=>{
    if (eventId==='tail') {withdrawn=true;return {ok:true,ignored:true}}
    return {ok:true,memoryId:eventId}
  }
  const nerve=createNerve({ctx,brain,route,section})
  nerve.start()
  t.after(()=>nerve.stop())
  await ctx.listeners['session/event'](session,{type:'turn/start',data:{turn:1}})
  const enter=(...ids)=>{
    const messages=ids.map(id=>({...userMsg(id).data,id}))
    return ctx.listeners['agent/pre-step']({agent:{session},messages},()=>({kind:'enter',messages}))
  }
  await enter('old')
  assert.equal(section.said.get(session.id),'old')
  await enter('fact','tail')
  assert.deepEqual(primed,['old'])
  assert.equal(section.said.has(session.id),false)
})

test('合批期间更改参考授权，未授权的原件不能追认，已撤权的原件不能预取',async()=>{
  for (const initial of [false,true]) {
    const ctx=mockCtx(),brain=mockBrain(),seen=[]
    const section={prime(id,text){seen.push([text,brain.config.stateInjectEnabled])}}
    brain.config.stateInjectEnabled=initial
    brain.receive=async ({eventId})=>{
      if (eventId==='tail') {
        brain.config.stateInjectEnabled=!initial
        return {ok:true,ignored:true}
      }
      return {ok:true,memoryId:eventId}
    }
    const nerve=createNerve({ctx,brain,route,section})
    nerve.start()
    try {
      const messages=['early','tail'].map(id=>({...userMsg(id).data,id}))
      await ctx.listeners['agent/pre-step']({agent:{id:'web:expired'},messages},()=>({kind:'enter',messages}))
      assert.deepEqual(seen,[['early',false]])
    } finally { nerve.stop() }
  }
})

test('主动回合的预检与准入后都允许宿主压缩摘要，完成仅算生成正文',async t=>{
  const {nerve,inbox,state,admit,emit}=await deliveryFixture(t)
  await nerve.drainSpeak()
  const checkpoint={id:'compact',role:'user',source:{kind:'compact-checkpoint'},content:'合成摘要'}
  await emit('turn/start',{turn:1})
  const messages=[...inbox,checkpoint]
  assert.deepEqual((await admit(messages)).messages,messages)
  await emit('user/message',inbox[0])
  await emit('user/message',checkpoint)
  await emit('assistant/message',{turn:1,message:{source:{kind:'model'},content:[{type:'text',text:'合成输出'}]}})
  await emit('turn/end',{turn:1,reason:{kind:'completed'}})
  assert.equal(state().state,'output')
  assert.equal(state().sentAt,null)
})

for (const message of [{role:'user',source:{kind:'user'}},{role:'tool',source:{kind:'compact-checkpoint'}}]) {
  test('混入'+message.role+'消息时只移除主动原件，其他内容保持原顺序',async t=>{
    const {nerve,inbox,state,admit}=await deliveryFixture(t)
    await nerve.drainSpeak()
    const items=[{role:'user',source:{kind:'compact-checkpoint'}},message]
    assert.deepEqual((await admit([...inbox,...items])).messages,items)
    assert.equal(state().state,'failed')
  })
}

test('主动回合销毁但没有结束通知，仅原实例结为未知，同名实例无权结算',async t=>{
  const {nerve,inbox,state,admit,emit,agent,ctx}=await deliveryFixture(t)
  await nerve.drainSpeak()
  await emit('turn/start',{turn:1})
  await admit()
  await emit('user/message',inbox[0])
  const disposed=ctx.listeners['agent/disposed']
  disposed({agent:{session:agent.session}})
  assert.equal(state().state,'processing')
  disposed({agent})
  assert.equal(state().state,'unknown')
  disposed({agent})
  await emit('turn/end',{turn:1,reason:{kind:'completed'}})
  assert.equal(state().state,'unknown')
  assert.equal(state().sentAt,null)
})

test('QQ 退回后换宿主编号，同一原件不能获得新判读、技能或嵌入许可',async t=>{
  for(const mode of ['changed-id','changed-text','discarded','fresh']) {
    const brain=mockBrain(),ctx=mockCtx(),agent={session:{id:'onebot-private-1234'}}
    const old={old:true},fresh={fresh:true}
    brain.judgeInputPermit=brain.embedInputPermit=brain.skillInputPermit=brain.referencePermit=()=>old
    const nerve=createNerve({ctx,brain,route})
    nerve.start()
    t.after(()=>nerve.stop())
    const first={role:'user',id:'a',source:{kind:'plugin:dsh-onebot'},
      content:'[08:35] <user_message qq="1234" nickname="A" mid="84">\n原件\n</user_message>'}
    const queue=m=>nerve.handleEvent(agent.session,{type:'agent/inbox/spliced',data:{target:'next-turn',start:0,inserted:[m]}})
    await queue(first)
    ctx.listeners['agent/inbox/claimed']({agent,message:first,turn:1})
    if (mode==='discarded') ctx.listeners['agent/inbox/discarded']({agent,message:first})
    brain.judgeInputPermit=brain.embedInputPermit=brain.skillInputPermit=brain.referencePermit=()=>fresh
    const retry={...first,id:'b'}
    if (mode==='changed-text') retry.content=retry.content.replace('原件','换过的原件')
    if (mode==='fresh') retry.content=retry.content.replace('84','85')
    await queue(retry)
    const messages=[retry]
    await ctx.listeners['agent/pre-step']({agent,messages,turn:1,step:1},()=>({kind:'enter',messages}))
    const [read]=brain.received
    assert.ok(read)
    for(const name of ['judgeAtEnqueue','embedAtEnqueue','referenceAtEnqueue','skillAtEnqueue']){
      assert.equal(read[name],mode==='fresh'?fresh:mode==='changed-id'?old:undefined,mode+' '+name)
    }
  }
})
