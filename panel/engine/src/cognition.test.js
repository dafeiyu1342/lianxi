// src/cognition.test.js
// 鲢汐的「此刻」——每轮喂给模型的那段东西。
//
// 这一层只做一件事：把「她是谁、现在什么状态、这件事让她想起什么」压成一段话。
// 它不是人设（人设是静态的，在 persona 里），是从她的记忆和情绪现算出来的。
//
// 几条硬规矩：
//   - 有字数上限，超了截掉最不重要的，绝不把整个记忆库倒进 prompt
//   - 任何一块拿不到（引擎没接、召回炸了、情绪没算）都跳过，不许整段消失
//   - 记忆里的话是**她的记忆**，不是用户说的原话，写的时候不能冒充用户

import test from 'node:test'
import assert from 'node:assert/strict'
import { createCognition, LIMITS } from './cognition.js'

// 一个够用的假大脑：只给 buildPrompt 会碰到的几个口子
function fakeBrain({
  status = {},
  recall = () => [],
  learnRecall = async () => [],
  memory = 0,
} = {}) {
  return {
    status: () => ({
      emotion: { dims: { 喜: 0.4, 哀: 0.1, 惧: 0.2 }, mood: { 好受: 0.3, 激动: -0.2 }, coreAffect: { good: 0.3, active: -0.2 } },
      clock: { hour: 21, asleep: false, focus: 0.6, sleepiness: 0.4 },
      psyche: { closeness: 0.62, closenessText: '挺熟的', cares: [{ what: '周五的面试', weight: 0.8 }], habits: ['先问一句再动手'] },
      experience: { revision: 2, reason: '刚才有点担心', expression: '语气放缓' },
      self: { needs: { contact: 0.7 } },
      memory,
      ...status,
    }),
    recall: recall,
    learn: { recall: learnRecall },
  }
}

test('cognition：带上她的状态——情绪、亲近、此刻在惦记什么', async () => {
  const cog = createCognition({ brain: fakeBrain({ memory: 12 }) })
  const text = await cog.build({ message: '今天好累' })
  assert.match(text, /鲢汐/, '要自报是她的状态，不是别人的')
  assert.match(text, /今天好累|累/, '要能看出这是针对这句话的')
  assert.match(text, /挺熟的/, '亲近度要带出来')
  assert.match(text, /刚才有点担心/)
  assert.match(text, /语气放缓/)
  assert.match(text, /周五的面试/, '她惦记的事要带出来')
})

test('cognition：空消息也要能出东西（开场、定时唤醒没有当下这句话）', async () => {
  const cog = createCognition({ brain: fakeBrain() })
  const text = await cog.build({ message: '' })
  assert.ok(typeof text === 'string' && text.length > 0, '没有消息也要给她一份此刻')
  assert.match(text, /鲢汐/)
})

test('cognition：把她想起的事带出来，但标明「这是她的记忆」', async () => {
  const cog = createCognition({
    brain: fakeBrain({
      learnRecall: async () => [
        { id: 'a', content: '用户说胃不好，别给他点辣的', score: 5 },
        { id: 'b', content: '上周答应陪他去看展', score: 3 },
      ],
    }),
  })
  const text = await cog.build({ message: '想吃什么' })
  assert.match(text, /胃不好/, '该带出的记忆要带出来')
  assert.match(text, /看展/)
  assert.match(text, /想起|记得|记忆/, '要标清楚这是她想起的事')
})

test('cognition：记忆条数有上限，多的不带', async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: 'm' + i, content: '第' + i + '件事', score: 10 - i * 0.1 }))
  const cog = createCognition({ brain: fakeBrain({ learnRecall: async () => many }) })
  const text = await cog.build({ message: '随便' })
  const hits = (text.match(/第\d+件事/g) || [])
  assert.ok(hits.length > 0, '至少带一条')
  assert.ok(hits.length <= LIMITS.memories, `最多带 ${LIMITS.memories} 条，实际 ${hits.length}`)
})

test('cognition：整段有字数上限，超长的记忆会被截断', async () => {
  const long = Array.from({ length: 6 }, (_, i) => ({ id: 'l' + i, content: '很长的记忆'.repeat(200), score: 1 }))
  const cog = createCognition({ brain: fakeBrain({ learnRecall: async () => long }) })
  const text = await cog.build({ message: '随便' })
  assert.ok(text.length <= LIMITS.total, `整段不超过 ${LIMITS.total} 字，实际 ${text.length}`)
})

test('cognition：召回炸了 → 状态照样给，不整段消失', async () => {
  const cog = createCognition({
    brain: fakeBrain({ learnRecall: async () => { throw new Error('召回坏了') } }),
  })
  const text = await cog.build({ message: '在吗' })
  assert.match(text, /鲢汐/, '召回失败不能把整段弄没')
  assert.ok(text.length > 10)
})

test('cognition：大脑都没有（引擎没加载）→ 返回空串，不抛错', async () => {
  const cog = createCognition({ brain: null })
  assert.equal(await cog.build({ message: '在吗' }), '', '没引擎就别硬编一段假的')
})

test('cognition：睡着的时候要说睡着，不能装作醒着聊天', async () => {
  const cog = createCognition({
    brain: fakeBrain({ status: { clock: { hour: 3, asleep: true, focus: 0.1, sleepiness: 0.95 } } }),
  })
  const text = await cog.build({ message: '睡了吗' })
  assert.match(text, /睡/, '睡着要说出来')
})

test('cognition：工作模式仍带同一份感受，表达以当前任务为先', async () => {
  const cog = createCognition({
    brain: fakeBrain({ status: { config: { workModeEnabled: true } } }),
  })
  const text = await cog.build({ message: '改个 bug' })
  assert.match(text, /工作/)
  assert.match(text, /刚才有点担心/)
})

test('cognition：同一条消息不重复召回（同一轮里被问两次也只用一次）', async () => {
  let calls = 0
  const cog = createCognition({
    brain: fakeBrain({ learnRecall: async () => { calls++; return [] } }),
  })
  await cog.build({ message: '同一句' })
  await cog.build({ message: '同一句' })
  assert.equal(calls, 1, '同一句话短时间内只召回一次')
  await cog.build({ message: '换了一句' })
  assert.equal(calls, 2, '换了一句话要重新召回')
})

// ---- 同步版（系统提示词的 section 只能同步） ----

test('cognition.render：同步出状态，不等召回', () => {
  const cog = createCognition({ brain: fakeBrain({ memory: 5 }) })
  const text = cog.render({ message: '今天好累' })
  assert.ok(typeof text === 'string' && text.length > 0, '同步版本要能出东西')
  assert.match(text, /鲢汐/)
  assert.match(text, /今天好累/)
})

test('cognition.prime → render：预取过的记忆，render 直接读到', async () => {
  const cog = createCognition({
    brain: fakeBrain({ learnRecall: async () => [{ id: 'a', content: '用户说胃不好', score: 3 }] }),
  })
  await cog.prime('想吃什么')
  assert.match(cog.render({ message: '想吃什么' }), /胃不好/, 'prime 过就该读到记忆')
})

test('cognition.render：没 prime 过就不带记忆（宁可没有，不编）', () => {
  const cog = createCognition({
    brain: fakeBrain({ learnRecall: async () => [{ id: 'a', content: '不该出现', score: 3 }] }),
  })
  assert.doesNotMatch(cog.render({ message: '没预取过' }), /不该出现/)
})

test('cognition.render：缓存的记忆只对同一句话有效（换话题就不能拿旧记忆充数）', async () => {
  const cog = createCognition({
    brain: fakeBrain({ learnRecall: async () => [{ id: 'a', content: '关于鱼的记忆', score: 3 }] }),
  })
  await cog.prime('鱼')
  assert.match(cog.render({ message: '鱼' }), /关于鱼的记忆/)
  assert.doesNotMatch(cog.render({ message: '完全换了件事' }), /关于鱼的记忆/)
})

test('cognition.prime：召回炸了也不抛（预取是尽力而为）', async () => {
  const cog = createCognition({ brain: fakeBrain({ learnRecall: async () => { throw new Error('炸') } }) })
  await cog.prime('随便')
  assert.match(cog.render({ message: '随便' }), /鲢汐/)
})

test('cognition.render：引擎没起来 → 空串', () => {
  assert.equal(createCognition({ brain: null }).render({ message: 'x' }), '')
})

test('cognition：整段的字数上限对同步版也生效', () => {
  const huge = fakeBrain({ status: { psyche: { cares: Array.from({ length: 50 }, (_, i) => ({ what: '惦记的事' + i, weight: 0.9 })) } } })
  const cog = createCognition({ brain: huge })
  const text = cog.render({ message: 'x' })
  assert.ok(text.length <= LIMITS.total, `同步版也不超过 ${LIMITS.total}，实际 ${text.length}`)
})

test('cognition.attach：先建后接——拼好大脑再接上，立刻就能读状态', async () => {
  const cog = createCognition({ brain: null })
  assert.equal(cog.render({ message: 'x' }), '', '没接之前是空串')
  const brain = fakeBrain({ memory: 3 })
  cog.attach(brain)
  const text = cog.render({ message: '今天好累' })
  assert.match(text, /鲢汐/, '接上之后要能读')
  assert.match(text, /挺熟的/)
  cog.attach(null)
  assert.equal(cog.render({ message: 'x' }), '', '摘掉之后回到空串')
})

// ---- 说话方式 / 自我模型 / 心得 / 欲望 真喂进认知段（原来这些只算出来没人用） ----

test('cognition：说话方式顺应——聊够了，把用户说话的样子和靠拢方向喂进去', () => {
  const cog = createCognition({ brain: fakeBrain({ status: { voice: { turns: 8, style: '话很短，常常就几个字，爱说“哈哈”之类的笑' } } }) })
  const text = cog.render({ message: 'x' })
  assert.match(text, /他说话的样子/, '要带上用户说话的样子')
  assert.match(text, /哈哈/, '量出来的特征要带出来')
  assert.match(text, /不.*学.*粗口|不要学他的粗口/, '靠拢的分寸要在')
})

test('cognition：聊得太少不硬说说话方式', () => {
  const cog = createCognition({ brain: fakeBrain({ status: { voice: { turns: 1, style: '才聊了几句，还看不出对方怎么说话' } } }) })
  const text = cog.render({ message: 'x' })
  assert.ok(!/他说话的样子/.test(text), '聊不够不下结论')
})

test('cognition：后果学习的心得喂进去——哪种做法多半让人满意/不快', () => {
  const cog = createCognition({ brain: fakeBrain({ status: { consequence: { lessons: [{ tag: 'empathy', text: '先共情安慰多半让人满意（试过 5 回，3 天）' }] } } }) })
  const text = cog.render({ message: 'x' })
  assert.match(text, /你的心得/, '心得要带出来')
  assert.match(text, /共情安慰/, '具体心得要在')
})

test('cognition：欲望喂进去——此刻想要什么', () => {
  const cog = createCognition({ brain: fakeBrain({ status: { loop: { desires: [{ text: '想陪他看展', strength: 0.6 }] } } }) })
  const text = cog.render({ message: 'x' })
  assert.match(text, /你想要/, '欲望要带出来')
  assert.match(text, /看展/)
})

test('cognition：自我模型喂进去——能做到什么、怎么看自己', () => {
  const cog = createCognition({ brain: fakeBrain({ status: { self: { prompt: '我：\n- 做得到的：画画（3/4）\n- 你觉得自己是：一个会记事的人（挺确定）' } } }) })
  const text = cog.render({ message: 'x' })
  assert.match(text, /自我/, '自我模型要带出来')
  assert.match(text, /画画/, '能做到的事要在')
})

test('cognition：自我模型还没内容时不硬喂', () => {
  const cog = createCognition({ brain: fakeBrain({ status: { self: { prompt: '我：\n- 对自己还没什么了解，日子过下去就知道了' } } }) })
  const text = cog.render({ message: 'x' })
  assert.ok(!/自我：/.test(text), '没内容不占地方')
})

test('cognition：stateInjectEnabled 关着——整段不出（状态注入开关真生效）', async () => {
  const cog = createCognition({ brain: fakeBrain({ status: { config: { stateInjectEnabled: false } } }) })
  assert.equal(cog.render({ message: '今天好累' }), '', '关着同步版不注入')
  assert.equal(await cog.build({ message: '今天好累' }), '', '关着完整版也不注入')
})

test('cognition：来源与原始时间明确，上海跨日、零时间及无效时间不混淆', async () => {
  const cog = createCognition({ brain: fakeBrain({
    status: { config: { timezone: 'Asia/Shanghai' } },
    learnRecall: async () => [
      { content: '明天去看展', origin: 'user', at: Date.parse('2026-06-10T16:30:00Z') },
      { content: '我答应陪你看展', origin: 'self', at: 0 },
      { content: '没有时间的记录' },
      { content: '非法时间的记录', at: 1e20 },
      { content: '字符串时间不猜', at: '2026-06-10' },
    ],
  }) })
  const text = await cog.build({ message: '看展' })
  assert.match(text, /用户发言；发言时间：2026年06月11日.*00:30:00/)
  assert.match(text, /助手发言；发言时间：1970年01月01日.*08:00:00/)
  assert.equal((text.match(/来源未知；发言时间：时间未知/g) || []).length, 3)
  assert.match(text, /不等于事件发生日期/)
  assert.match(text, /承诺不代表已经履行/)
  assert.match(text, /我答应陪你看展/)
  assert.ok(text.length <= LIMITS.total)
})

test('cognition.compose：nuances/lingering 过滤、四态事项边界与极端裁剪不超上限', async () => {
  const now = Date.UTC(2026, 6, 1, 12, 0, 0)
  const make = (exp, cfg = {}, extraSeeds = []) => createCognition({
    now: () => now,
    brain: fakeBrain({
      status: { config: { stateInjectEnabled: true, feelEnabled: true, ...cfg }, experience: exp },
      learnRecall: async () => extraSeeds,
    }),
  })

  // 1. 合法 nuances（去重+限3+别名）、excited 余韵、四态事项边界
  const c1 = make(
    { at: now, nuances: ['吃醋', 'jealous', '占有欲', '激动', '心疼', '非法标签'], lingering: { kind: 'excited', level: 0.8, at: now, soothed: false } },
    {},
    [{ id: 'm1', content: '要交水费', origin: 'user', recordType: 'speech', at: now, affair: 'stale' }],
  )
  const t1 = await c1.build({ message: '水费呢' })
  assert.match(t1, /- 细分感受：吃醋、占有欲、激动兴奋/)
  assert.doesNotMatch(t1, /非法标签|心疼/)
  assert.match(t1, /- 余韵：兴奋余韵/)
  assert.match(t1, /仅「待办」表示未完成；「久未确认」表示长期未确认而非已办；「档案」仅限当前回查使用/)

  // 2. soothed 余韵、伪造 lingering.kind 过滤与过期不渲染
  const tSoothed = make({ at: now, lingering: { kind: 'angry', at: now, soothed: true } }).render({ message: '好啦' })
  assert.match(tSoothed, /- 余韵：刚被哄好，心结松动。/)
  const tFake = make({ at: now, lingering: { kind: 'forged_kind', at: now, soothed: false } }).render({ message: '嗯' })
  assert.doesNotMatch(tFake, /余韵：|forged_kind/)
  const tExpired = make({ at: now - 31 * 60_000, nuances: ['jealous'], lingering: { kind: 'angry', at: now - 5 * 3600_000, soothed: false } }).render({ message: '嗯' })
  assert.doesNotMatch(tExpired, /细分感受：|余韵：/)

  // 3. workModeEnabled + 极端长 essential 与多条记忆仍守住 LIMITS.total = 1500
  const hugeBrain = fakeBrain({
    status: {
      config: { stateInjectEnabled: true, feelEnabled: true, workModeEnabled: true },
      experience: { at: now, reason: '长'.repeat(200), expression: '稳'.repeat(200), nuances: ['furious'], lingering: { kind: 'angry', at: now, soothed: false } },
      psyche: { closeness: 0.9, closenessText: '熟', cares: Array.from({ length: 10 }, (_, i) => ({ what: '事'.repeat(80) + i, weight: 0.9 })), habits: ['习'.repeat(80)] },
      self: { prompt: '我：\n' + '- 自省条目'.repeat(80) },
      needs: ['需要甲'.repeat(30), '需要乙'.repeat(30)],
    },
    learnRecall: async () => Array.from({ length: 5 }, (_, i) => ({ id: 's' + i, content: '记忆片段'.repeat(120) + i, origin: 'user', recordType: 'speech', at: now })),
  })
  const tHuge = await createCognition({ brain: hugeBrain, now: () => now }).build({ message: '查一下记忆片段' })
  assert.ok(tHuge.length <= LIMITS.total, `超出总预算: ${tHuge.length}`)
  assert.match(tHuge, /正在工作/)
  assert.match(tHuge, /细分感受：火大/)
})
