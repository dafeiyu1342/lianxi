// test/cognition.mjs
// 「鲢汐此刻」接进系统提示词的接线测试。
//
// 验收：
//   - 注册一个段，组装时现算（不是一次性文本）
//   - 消息进来先 prime，组装读得到记忆
//   - 组装同步、绝不抛（宿主提示词组装失败 = 整个会话起不来）
//   - 宿主没有 systemPrompt 时跳过，不当错误
//   - 引擎不在（cognition=null）时不注册

import test from 'node:test'
import assert from 'node:assert/strict'
import { createSection, SECTION_NAME, SECTION_ORDER } from '../src/cognition.js'

/** 假 ctx：只提供 systemPrompt.section，记下注册了什么。 */
function mockCtx({ withPrompt = true } = {}) {
  const registered = []
  const ctx = {
    registered,
    logger: { warn: () => {} },
  }
  if (withPrompt) {
    ctx.systemPrompt = {
      section: (s) => { registered.push(s); return () => {} },
    }
  }
  return ctx
}

/** 假 cognition：记录 render / prime 被怎么调的。 */
function mockCognition({ text = '【鲢汐此刻】\n- 情绪：喜 0.40', fails = false } = {}) {
  const primed = []
  const rendered = []
  return {
    primed, rendered,
    prime: async (m) => { if (fails) throw new Error('预取炸了'); primed.push(m) },
    render: ({ message }) => {
      if (fails) throw new Error('渲染炸了')
      rendered.push(message)
      return text + '\n- 现在这句话：' + (message || '')
    },
  }
}

test('注册：往宿主系统提示词里挂一段，名字和位置固定', () => {
  const ctx = mockCtx()
  const sec = createSection({ cognition: mockCognition() })
  sec.register(ctx)
  assert.equal(ctx.registered.length, 1, '应当注册一段')
  assert.equal(ctx.registered[0].name, SECTION_NAME)
  assert.equal(ctx.registered[0].order, SECTION_ORDER)
  assert.equal(ctx.registered[0].interpolate, false, '她的状态里的大括号不该被当模板变量')
})

test('组装是现算的：text 是个函数，调一次出一次（不是固定文本）', async () => {
  const ctx = mockCtx()
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  sec.register(ctx)
  const section = ctx.registered[0]
  assert.equal(typeof section.text, 'function', 'text 必须是函数，否则就不会随状态变')

  await sec.prime('s1', '今天好累')
  const a = section.text({ agent: { id: 's1' } })
  await sec.prime('s1', '明天面试')
  const b = section.text({ scope: { id: 's1' } })
  assert.match(a, /鲢汐/)
  assert.notEqual(a, b, '换了一句话，内容应当跟着变')
  assert.deepEqual(cog.rendered, ['今天好累', '明天面试'], '渲染时拿到的应当是当下那句话')
})

test('prime：消息进来先预取，同一句话传给引擎的 prime', async () => {
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  await sec.prime('s1', '  我胃不好  ')
  assert.deepEqual(cog.primed, ['我胃不好'], '首尾空白要去掉')
})

test('prime：空消息不预取（没必要为一句空话跑去召回）', async () => {
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  await sec.prime('s1', '   ')
  assert.equal(cog.primed.length, 0)
})

test('prime 炸了：不抛给调用方（预取是尽力而为）', async () => {
  const sec = createSection({ cognition: mockCognition({ fails: true }) })
  await sec.prime('s1', '随便')   // 不抛就算过
})

test('render 炸了：返回空串，绝不把提示词组装弄挂', async () => {
  const sec = createSection({ cognition: mockCognition({ fails: true }) })
  assert.equal(sec.render('s1'), '', '渲染失败要给空串，不是抛')
})

test('宿主没有 systemPrompt.section：跳过，不当错误、不崩', () => {
  const ctx = mockCtx({ withPrompt: false })
  const sec = createSection({ cognition: mockCognition() })
  assert.equal(sec.register(ctx), null)
})

test('引擎没起来（cognition=null）：不注册、渲染空串', () => {
  const ctx = mockCtx()
  const sec = createSection({ cognition: null })
  assert.equal(sec.register(ctx), null, '没有引擎就别挂一段空的')
  assert.equal(ctx.registered.length, 0)
  assert.equal(sec.render('s1'), '')
})

test('Session 对象和字符串 id 都能用（DSH 传的是对象）', async () => {
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  await sec.prime({ id: 'obj-session' }, '对象形式的话')
  assert.match(sec.render('obj-session'), /对象形式的话/, '对象要取 .id')
})

test('多会话：每条会话各自记着自己那句话（render 能按会话取）', async () => {
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  await sec.prime('a', '甲说的话')
  await sec.prime('b', '乙说的话')
  assert.match(sec.render('a'), /甲说的话/)
  assert.match(sec.render('b'), /乙说的话/)
})

test('组装上下文带 agent.id：按会话取各自那句话，不再串', async () => {
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  const ctx = mockCtx()
  sec.register(ctx)
  const text = ctx.registered[0].text
  await sec.prime('a', '甲说的话')
  await sec.prime('b', '乙说的话')
  // 宿主组装时把 agent 带进来（assembleContextFor 的返回就是 {agent, scope:agent}）
  assert.match(text({ agent: { id: 'a' } }), /甲说的话/, 'A 的组装读 A 的话')
  assert.match(text({ agent: { id: 'b' } }), /乙说的话/, 'B 的组装读 B 的话')
  assert.doesNotMatch(text({ agent: { id: 'a' } }), /乙说的话/, 'A 不该读到 B 的')
})

test('裸组装（没有 agent 也没有 scope）：不借用任何窗口', async () => {
  const cog = mockCognition()
  const sec = createSection({ cognition: cog })
  const ctx = mockCtx()
  sec.register(ctx)
  await sec.prime('a', '甲说的话')
  await sec.prime('b', '乙说的话')
  assert.doesNotMatch(ctx.registered[0].text({}), /甲说的话|乙说的话/)
  assert.doesNotMatch(ctx.registered[0].text({ scope: undefined, agent: undefined }), /甲说的话|乙说的话/)
})
