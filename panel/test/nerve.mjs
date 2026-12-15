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

test('G5 传入：user 消息 → brain.receive', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('晚安'))
  assert.equal(brain.received.length, 1, 'receive 被调一次')
  assert.equal(brain.received[0].payload, '晚安')
})

test('V11 传入：schedule 不进 stage（brain.receive 不被调）', async () => {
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

test('V7 传出：speakIntent 放行 → pickOutgoing → followup', async () => {
  const followed = []
  const agent = { id: 'a', followup: (m) => followed.push(m) }
  const brain = mockBrain()
  brain.queue.push({ id: 's1', text: '想跟你说句话' })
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
  brain.queue.push({ id: 's1', text: '上次答应你的那件事，我记着呢', reason: 'promised' })
  brain.queue.push({ id: 's2', text: '忽然想到一个好玩的事', reason: 'desire' })
  const ctx = mockCtx([agent])
  const nerve = createNerve({ ctx, brain, route })
  await nerve.drainSpeak()
  assert.equal(followed.length, 2)
  assert.ok(followed[0].content[0].text.includes('你答应过对方一件事'), 'promised 用答应事的引导语')
  assert.ok(followed[1].content[0].text.includes('你想跟对方说点什么'), 'desire 用想说话的引导语')
  assert.ok(followed.every((m) => m.content[0].text.startsWith('（这是你自己的时间，不是对方发来的话。）')), '两条都包了自己的时间')
})

test('V9 传出：挑不到目标 → putDownSpeak 放回，不丢话', async () => {
  const brain = mockBrain()
  brain.queue.push({ id: 's1', text: '想跟你说句话' })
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

test('工作模式开着：user 消息不进脑，她也不说话（放假）', async () => {
  const brain = mockBrain()
  brain.config.workModeEnabled = true
  brain.queue.push({ text: '本该说的话' })   // 有话说，但工作模式下不该往外送
  const ctx = mockCtx([{ followup: (m) => brain.followed.push(m) }])
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', userMsg('帮我写个函数'))
  assert.equal(brain.received.length, 0, '工作模式：不进脑')
  assert.equal(brain.followed.length, 0, '工作模式：也不主动说话')
})

test('工作模式关着：恢复普通，进脑且说话', async () => {
  const brain = mockBrain()
  brain.config.workModeEnabled = false
  brain.queue.push({ text: '想说的话' })
  const ctx = mockCtx([{ followup: (m) => brain.followed.push(m) }])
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

test('接线：agent 回复 → brain.noteReply（记下她是怎么做的）', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', assistantMsg('抱歉，是我弄错了'))
  assert.equal(brain.replied.length, 1, 'noteReply 被调')
  assert.equal(brain.replied[0], '抱歉，是我弄错了')
  assert.equal(brain.received.length, 0, '回复不是用户消息，不进 receive')
})

test('接线：assistant/message 只取 text 块，tool-call 这些中间产物不算说话', async () => {
  const brain = mockBrain()
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash' }, { type: 'text', text: '改好了' }] } } })
  assert.equal(brain.replied.length, 1)
  assert.equal(brain.replied[0], '改好了', '只取 text')
})

test('接线：工作模式睡着，agent 回复不记进她', async () => {
  const brain = mockBrain()
  brain.config.workModeEnabled = true
  const ctx = mockCtx()
  const nerve = createNerve({ ctx, brain, route })
  nerve.start()
  await ctx.listeners['session/event']('sid', assistantMsg('写代码中'))
  assert.equal(brain.replied.length, 0, '工作模式不记')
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
  await ctx.listeners['session/event']('sid', { type: 'assistant/message', data: { message: { content: [{ type: 'tool-call', name: 'bash' }] } } })
  assert.equal(brain.replied.length, 0, '没有话就不记')
})
