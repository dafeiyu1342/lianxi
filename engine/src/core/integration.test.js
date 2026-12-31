// src/core/integration.test.js
// 集成测试：单实例大脑完整链路 + watchdog 崩溃防护。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrain } from './brain.js'
import { createWatchdog } from './watchdog.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function freshRoot() {
  return mkdtempSync(join(tmpdir(), 'lianxi-int-'))
}

test('集成：窗口消息 → 即时体验提交 → 情绪 → 记忆（过审计）整条链路', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  const committed = []
  brain.bus.on('experience:committed', (event) => committed.push(event))

  // 两个窗口发消息
  const first = await brain.receive({ windowId: 'A', payload: '晚安，早点睡' })
  assert.equal(brain.status().memory, 1, '第一次 receive resolve 时情景记忆已写入')
  const second = await brain.receive({ windowId: 'B', payload: '我爱你呀' })
  assert.equal(brain.status().memory, 2, '第二次 receive resolve 时情景记忆已写入')
  assert.deepEqual([first.source, first.routed, second.source, second.routed], ['human', 'human', 'human', 'human'])
  assert.ok(first.revision < second.revision, '体验按 receive 顺序提交')
  assert.deepEqual(committed.map((event) => [event.windowId, event.revision, event.memoryId, event.source]), [
    ['A', first.revision, first.memoryId, 'human'],
    ['B', second.revision, second.memoryId, 'human'],
  ], '提交事件顺序及标识和 receive 结果一致')

  // 情绪有反应（"我爱你"触发喜/感激）
  const s = brain.status()
  assert.ok(s.emotion.dims.喜 > 0 || s.emotion.dims.感激 > 0, '情绪应有反应')

  // 记忆写入（情景层），审计有记录
  assert.ok(s.memory > 0, '记忆应有写入')
  assert.ok(s.auditCount > 0, '审计链应有记录')
  assert.equal(brain.audit.verify().ok, true, '审计链应可验签')

  rmSync(root, { recursive: true, force: true })
})

test('集成：watchdog 能快照、能检测卡死', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  const wd = createWatchdog({ dataRoot: root, brain, intervalMs: 100 })

  // 心跳正常
  wd.beat()
  assert.equal(wd.isAlive(), true, '有心跳时应存活')

  // 快照能落盘，且能真正恢复（写回各子系统）
  const file = wd.snapshot()
  assert.ok(file, '快照应生成')
  const restored = wd.restore()
  assert.ok(restored && restored.ok === true, '快照应能真正恢复')
  assert.ok(restored.restoredAt, '应带恢复时间')

  rmSync(root, { recursive: true, force: true })
})

test('集成：status 聚合所有子系统', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  const s = brain.status()
  assert.ok('config' in s && 'experience' in s && 'emotion' in s && 'loop' in s, 'status 应含各子系统')
  assert.equal(s.stage, undefined, 'status 不再暴露舞台状态')
  assert.ok('memory' in s && 'reviewPending' in s && 'auditCount' in s)
  rmSync(root, { recursive: true, force: true })
})

test('集成：即时体验提交接线学习层与记忆网（jot 碎片 + 隧道种点）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  await brain.receive({ windowId: 'A', payload: '我喜欢吃鱼' })   // 值得记（含"喜欢"）→ 应产 jot
  await brain.receive({ windowId: 'B', payload: '嗯嗯' })          // 寒暄 → 不产 jot
  const s = brain.status()
  // 情景记录 2 条 + 值得记的 jot 1 条
  assert.equal(s.memory, 3, `应 3 个记忆节点（2 情景 + 1 jot），实际 ${s.memory}`)
  assert.equal(s.tunnel.nodes.length, 2, '每条经历都应在记忆网里种下节点')
  // jot 存在且带 origin:user
  const jots = brain.memory.list({ layer: 'contextual' }).filter((m) => (m.tags || []).includes('jot'))
  assert.equal(jots.length, 1, '应只有 1 条 jot（寒暄不记）')
  assert.ok(jots[0].tags.includes('origin:user'), 'jot 应带来源标记')
  rmSync(root, { recursive: true, force: true })
})

test('集成：sleepCycle 夜间整理全链（泛化→反思→沉淀→复述）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  await brain.receive({ windowId: 'A', payload: '我喜欢吃鱼' })
  // 同一人的偏好才能归纳为一份画像，另一个窗口的经历独立整理。
  await brain.receive({ windowId: 'A', payload: '我喜欢喝鱼汤' })
  await brain.receive({ windowId: 'C', payload: '今天聊了服务器' })
  const r = await brain.sleepCycle()
  assert.ok(r.generalized.generalized > 0, '同类经历应被泛化')
  assert.ok(r.reflected.reflected > 0, 'jot 碎片应升华成心智模型')
  assert.ok(r.consolidated.merged > 0, '情景记忆应按来源沉淀')
  assert.ok(r.retold.retold > 0, '应有记忆被复述')
  // 心智模型进 self 层（过治理闸），沉淀进 knowledge 层
  assert.ok(brain.memory.count({ layer: 'self' }) >= 1, '心智模型应写入 self 层')
  assert.ok(brain.memory.count({ layer: 'knowledge' }) >= 1, '沉淀应写入 knowledge 层')
  assert.equal(brain.audit.verify().ok, true, '审计链应可验签')
  rmSync(root, { recursive: true, force: true })
})

test('集成：因果学习全链（情绪价落证据→夜间提边→见起因出躯体标记）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  // 两次「怕炉子烫」：恐 0.2×2 → 负 valence → 因果证据；当场不允许长边
  await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  await brain.receive({ windowId: 'B', payload: '我怕炉子烫' })
  assert.equal(brain.cause.edges().length, 0, '单次经历不允许当场长边')
  assert.equal(brain.cause.snapshot().evidence, 2, '两次经历应落 2 条证据')

  // 夜间蒸馏：多次同向印证 → 提边
  await brain.sleepCycle()
  const edges = brain.cause.edges()
  assert.equal(edges.length, 1, '两次同向印证应提出 1 条因果边')
  assert.equal(edges[0].cause, '炉子')
  assert.ok(edges[0].value < 0, '坏结果 → 负边')

  // 再见炉子：预激活只出躯体标记（忧 stir），不执行行为
  const dimsBefore = brain.status().emotion.dims.忧
  await brain.receive({ windowId: 'C', payload: '炉子' })
  const { markers } = brain.cause.preactivateFor('炉子')
  assert.equal(markers.length, 1)
  assert.equal(markers[0].feel, '忧')
  assert.match(markers[0].marker, /心里一沉/)
  assert.ok(!('action' in markers[0]), '标记不含行为指令')
  assert.ok(brain.status().emotion.dims.忧 > dimsBefore, '负面预激活应 stir 忧')
  rmSync(root, { recursive: true, force: true })
})

test('集成：sleepCycle 接线入睡/醒来 + 回放定型（精神网整理、sleptAt 推进、时钟状态机复位）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  await brain.receive({ windowId: 'A', payload: '我喜欢吃鱼' })
  await brain.receive({ windowId: 'B', payload: '我喜欢喝鱼汤' })
  assert.equal(brain.clock.snapshot().asleep, false, '睡前醒着')
  const strain0 = brain.clock.snapshot().strain
  assert.ok(strain0 > 0, '处理事情费脑子（exert）')

  const r = await brain.sleepCycle()
  assert.ok(r.offline && typeof r.offline.replayed === 'number', 'sleepCycle 应含离线整理结果')
  assert.ok(r.offline.sleptAt > 0, 'sleptAt 应推进')
  assert.equal(brain.clock.snapshot().asleep, false, '整理完醒来')
  // 精神网里的隧道都被定型（settled）。例外：REM 在定型之后才连的远处试探细线（tentative），要等下一觉再定
  assert.ok(brain.tunnel.tunnels.every((t) => t.settled || t.tentative), '睡一觉后所有（定型时就有的）隧道定型')
  assert.ok(brain.tunnel.tunnels.filter((t) => !t.settled).every((t) => t.length === 9 && t.width === 1), '没定型的只有 REM 刚连的最长最细的试探线')
  rmSync(root, { recursive: true, force: true })
})

test('集成：情绪起来反馈给递质——激动的推高去甲，难受的压低血清素，强烈的感受耗神', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  const ne0 = brain.neurochem.level('ne')
  const ht0 = brain.neurochem.level('ht')
  const strain0 = brain.clock.snapshot().strain
  await brain.receive({ windowId: 'A', payload: '我怕得要命，好危险' })   // 恐 0.2（唤醒度 0.9，难受）
  assert.ok(brain.neurochem.level('ne') > ne0, '激动的情绪推高去甲肾上腺素')
  assert.ok(brain.neurochem.level('ht') < ht0, '难受的情绪压低血清素')
  assert.ok(brain.clock.snapshot().strain >= strain0, '强烈感受耗神不会让疲劳下降')
  rmSync(root, { recursive: true, force: true })
})

test('集成：走神——被欲望牵着走、陷进反刍、想起带情绪的往事重新唤起情绪（REEVOKE）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  assert.equal(brain.drift(), null, '没有记忆就没东西可想')

  brain.tunnel.plant('那天炉子烫到手好难过', { id: 'm1', emotion: { name: '悲', value: 0.8 } })
  brain.tunnel.plant('炉子很烫', { id: 'm2' })
  brain.tunnel.plant('今天天气不错', { id: 'm3', emotion: { name: '喜', value: 0.4 } })

  // 心里沉（忧悲高）：走神挑中带难受情绪的事，就陷进去反复想
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 })
  const dimsBefore = brain.emotion.snapshot().dims.悲
  const r1 = brain.drift({ about: '炉子' })
  assert.deepEqual([...r1.seed].sort(), ['m1', 'm2'], '顺着牵着的话题（炉子）去想：提到炉子的两条记忆，没提的不算')
  assert.ok(brain.emotion.snapshot().dims.悲 >= dimsBefore, '想起难受的往事，那份情绪被重新唤起一点')

  // 直接把心里沉的事钉在反刍上：空闲走神就会接着想，耗神 + 压低血清素
  assert.equal(brain.emotion.fixate('m1'), true)
  const ht = brain.neurochem.level('ht')
  const strain = brain.clock.snapshot().strain
  const r2 = brain.drift({ random: () => 0 })
  assert.equal(r2.ruminating, true, '空闲时又想起那件难受的事')
  assert.equal(r2.seed[0], 'm1', '最亮的是反刍的那件')
  assert.equal(r2.items[0].ruminating, true, '标出这是反刍')
  assert.ok(r2.items.length <= 3, '走神最多带出 3 件')
  assert.ok(r2.touched.every((id) => id !== 'm1'), '其余是沿隧道联想到的（同一脑区的隧道更近，所以连带想起相近的事）')
  assert.ok(brain.neurochem.level('ht') < ht, '反刍慢慢压低血清素')
  assert.ok(brain.clock.snapshot().strain > strain, '反刍耗神')
  rmSync(root, { recursive: true, force: true })
})

test('集成：recall 主动想起——字面命中、重新唤起情绪、联想沿隧道传出去；别的话题打断反刍', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  brain.tunnel.plant('我喜欢吃鱼', { id: 'a', emotion: { name: '喜', value: 0.9 } })
  brain.tunnel.plant('鱼汤很好喝', { id: 'b' })
  brain.tunnel.plant('我讨厌香菜', { id: 'c' })
  const joy0 = brain.emotion.snapshot().dims.喜
  const r = brain.recall('鱼')
  assert.ok(r.seeds.some((n) => n.id === 'a'))
  assert.ok(brain.emotion.snapshot().dims.喜 > joy0, '想起开心的事，那份开心被重新唤起')
  assert.equal(brain.recall('完全不存在的东西').seeds.length, 0)

  // 打断反刍：心里沉、陷在 c 上，主动想起别的事 → 有一半机会被打断（random 不可注入，循环到被打断）
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 })
  let broken = false
  for (let i = 0; i < 40 && !broken; i++) {
    brain.emotion.fixate('c')
    brain.recall('鱼')
    broken = brain.emotion.snapshot().rumination === null
  }
  assert.ok(broken, '想起别的事，反刍被打断')
  rmSync(root, { recursive: true, force: true })
})

test('集成：receive 听到别的话题打断反刍；话题就是那件事则不打断', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  brain.tunnel.plant('炉子烫到手了', { id: 'm1', emotion: { name: '悲', value: 0.8 } })
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 })
  let interrupted = false
  for (let i = 0; i < 40 && !interrupted; i++) {
    brain.emotion.fixate('m1')
    await brain.receive({ windowId: 'A', payload: '明天去公园' })
    interrupted = brain.emotion.snapshot().rumination === null
  }
  assert.ok(interrupted, '听到别的话题，反刍被打断')
  brain.emotion.fixate('m1')
  for (let i = 0; i < 40; i++) await brain.receive({ windowId: 'A', payload: '炉子烫到手了' })
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '话题就是那件事，不打断')
  rmSync(root, { recursive: true, force: true })
})

test('集成：sleepCycle 睡醒——情绪退到三成、心境缓和、反刍放下、多巴胺/乙酰胆碱回基线、去甲从低处回来', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  brain.tunnel.plant('炉子烫到手了', { id: 'm1', emotion: { name: '悲', value: 0.8 } })
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 })
  brain.emotion.fixate('m1')
  brain.neurochem.apply({ da: 0.2, ach: 0.2, ne: 0.2 })
  const sad = brain.emotion.snapshot().dims.悲
  const mood = brain.emotion.snapshot().mood
  await brain.sleepCycle()
  const after = brain.emotion.snapshot()
  assert.ok(after.dims.悲 <= Math.round(sad * 0.3 * 100) / 100 + 0.001, `情绪退到三成：${sad} → ${after.dims.悲}`)
  assert.ok(Math.abs(after.mood) < Math.abs(mood), '心境缓和')
  assert.equal(after.rumination, null, '反刍的事放下')
  assert.equal(brain.neurochem.level('da'), 0.5, '多巴胺回基线')
  assert.equal(brain.neurochem.level('ach'), 0.5, '乙酰胆碱回基线')
  assert.ok(brain.neurochem.level('ne') < 0.5, '刚醒，去甲肾上腺素从低处慢慢回来')
  rmSync(root, { recursive: true, force: true })
})

test('集成：tickAll 记忆里带的情绪按真实时间自己淡（难受的淡得比好受的快）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  const day = 86400e3
  brain.tunnel.plant('难受的事', { id: 'neg', at: Date.now() - 50 * day, emotion: { name: '悲', value: 0.8 } })
  brain.tunnel.plant('开心的事', { id: 'pos', at: Date.now() - 50 * day, emotion: { name: '喜', value: 0.8 } })
  const n = brain.tunnel.fadeAffect(Date.now(), { isNegative: (name) => name === '悲', posHalfDays: 60, negHalfDays: 25, drop: 0.03 })
  assert.equal(n, 2)
  const neg = brain.tunnel.node('neg').emotion.value
  const pos = brain.tunnel.node('pos').emotion.value
  assert.ok(neg < pos, `难受的淡得快：悲 ${neg} < 喜 ${pos}`)
  assert.ok(Math.abs(neg - 0.8 * 0.5 ** (50 / 25)) < 0.01, '悲 25 天半衰期')
  assert.ok(Math.abs(pos - 0.8 * 0.5 ** (50 / 60)) < 0.01, '喜 60 天半衰期')
  // 淡到 drop 以下就没有情绪了
  brain.tunnel.fadeAffect(Date.now() + 400 * day, { isNegative: (name) => name === '悲', drop: 0.03 })
  assert.equal(brain.tunnel.node('neg').emotion, undefined)
  rmSync(root, { recursive: true, force: true })
})

test('集成：感受够深才生欲望——亲近的话生出想要，status 暴露欲望与心境', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })    // 喜 0.2 + 感激 0.1 = 0.3 ≥ bornFrom
  const wants = brain.status().loop.desires
  assert.ok(wants.length >= 1, '感受够深生出欲望')
  assert.equal(wants[0].sign, 1)
  const s = brain.status().emotion
  assert.ok('mood' in s && 'moodText' in s && 'pent' in s && 'blends' in s && 'rumination' in s, 'status 暴露心境/压抑/混合/反刍')
  await brain.receive({ windowId: 'A', payload: '晚安' })               // 思 0.1 < bornFrom：生不出
  assert.equal(brain.status().loop.desires.length, wants.length)
  assert.equal(wants[0].text, '被喜欢', '想要的是「那件事」（被喜欢），不是整句话')
  const r = brain.satisfyWant('被喜欢')
  assert.ok(r && r.unexpected === 1, '头一回得到最意外')
  rmSync(root, { recursive: true, force: true })
})

test('集成：性格从经历里长出来——动情的事记进在乎，越在乎感受越强；同类事接连来越来越淡；status 暴露心理', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  assert.deepEqual(brain.psyche.caresView(), [], '没有预先写好的在乎清单')
  await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  const cares = brain.psyche.caresView()
  assert.equal(cares.length, 1, '动了情，记进在乎的事')
  assert.equal(cares[0].text, '炉子烫', '在乎的是那件事，不是整句话')
  assert.ok(cares[0].valence < 0, '这件事让它难受')
  assert.deepEqual(brain.emotion.snapshot().stake, {}, '第一次碰到：还没有在乎，谈不上要紧')
  await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  assert.ok(brain.emotion.snapshot().stake.恐 > 0, '再碰到：为要紧的事起的情绪，退得慢')

  // 同一件事接连来：习惯化，第二次起得比第一次少（在乎让它略强，但习惯化更强）
  const e = brain.emotion.snapshot().dims.恐
  for (let i = 0; i < 5; i++) await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  const gainLate = brain.psyche.state().habit['炉子烫']
  assert.ok(gainLate.n > 1, '习惯化的次数在累积')
  assert.ok(brain.emotion.snapshot().dims.恐 >= e)

  // 用户的情绪传过来：越熟传得越多
  const joy0 = brain.emotion.snapshot().dims.喜
  await brain.receive({ windowId: 'A', payload: '嗯', userFeels: { 喜: 1 } })
  assert.ok(brain.emotion.snapshot().dims.喜 > joy0, '感染：用户的开心传过来一点')

  brain.noteReply('抱歉，我弄错了')
  for (let i = 0; i < 3; i++) brain.noteReply('抱歉')
  assert.ok(brain.status().psyche.habits.some((h) => h.tag === 'sorry'), '最常用的做法就是习惯')
  const s = brain.status().psyche
  assert.ok('cares' in s && 'closeness' in s && 'coreAffect' in s && 'habits' in s)
  assert.ok(s.coreAffect.text.length > 0)
  assert.equal(s.turns, 8, '一共来回 8 次')
  rmSync(root, { recursive: true, force: true })
})

test('集成：watchdog 快照恢复 psyche/sleep 状态（在乎、习惯、睡眠整理时间不丢）', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  brain.noteReply('抱歉')
  brain.watchdog.snapshot()
  const fresh = createBrain({ dataRoot: root })
  assert.equal(fresh.psyche.caresView().length, 0, '新实例还没恢复')
  const r = fresh.watchdog.restore()
  assert.ok(r.ok)
  assert.equal(fresh.psyche.caresView().length, 1, '在乎恢复了')
  assert.equal(fresh.psyche.state().used.short, 1, '用过的做法恢复了')
  rmSync(root, { recursive: true, force: true })
})

test('集成：自我模型——能动感/知不知道/新奇感/需要接进主循环，status.self 暴露同一段“我”', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  // 新奇感：第一件和什么都不像的新事 → 新奇感升、乙酰胆碱升
  const ach0 = brain.neurochem.level('ach')
  await brain.receive({ windowId: 'A', payload: '量子力学入门' })
  assert.ok(brain.self.novelty() > 0, '新事 → 新奇感')
  assert.ok(brain.neurochem.level('ach') > ach0, '新事 → 乙酰胆碱升')

  // 知不知道：精神网里没有的东西，感觉“不知道”，想不起来也没毛病
  brain.tunnel.plant('我喜欢吃鱼', { id: 'a' })
  const hit = brain.recall('鱼')
  assert.equal(hit.seeds.length, 1)
  brain.recall('完全没听过的东西')
  const s = brain.status().self
  assert.equal(s.know.n, 2)
  assert.ok(s.prompt.startsWith('我：'))

  // 能动感：做成/没成
  for (let i = 0; i < 3; i++) brain.noteAgency('paint', 1, { label: '画画' })
  assert.ok(brain.self.expectAct('paint') > 0.5)
  assert.match(brain.status().self.prompt, /做得到的：画画/)

  // 主动找对方说话：对方回了算成
  brain.reachOut()
  assert.equal(brain.status().self.pending, 1)
  await brain.receive({ windowId: 'A', payload: '嗨' })
  assert.equal(brain.status().self.pending, 0, '对方回应了，这件事了结')
  assert.ok(brain.status().self.agency.some((a) => a.name === 'reach'))
  rmSync(root, { recursive: true, force: true })
})

test('集成：不对劲（扣带回）——预料落空时发出事件、拉高心绪乱度；前额叶越累越压不住想藏的难受', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  const seen = []
  brain.bus.on('conflict', (c) => seen.push(c))
  for (let i = 0; i < 6; i++) brain.noteAgency('paint', 1, { label: '画画' })   // 头一回做成本身就是意外（预期一半一半）
  seen.length = 0
  brain.noteAgency('paint', 0, { label: '画画' })          // 以为做得到，结果没成
  assert.equal(seen.length, 1)
  assert.match(seen[0].label, /不对劲/)
  assert.ok(brain.status().self.conflicts.length === 1)
  await brain.tickAll()
  assert.ok(brain.status().loop.restless > 0, '不对劲让人坐不住')

  // 前额叶：精神好时压得住，累了压不住
  const fresh = createBrain({ dataRoot: freshRoot() })
  const tired = createBrain({ dataRoot: freshRoot() })
  for (let i = 0; i < 40; i++) tired.clock.exert(0.5)
  tired.clock.loadState({ ...tired.clock.snapshot(), awakeMs: 40 * 3600e3 })
  assert.ok(tired.clock.focus() < fresh.clock.focus(), '累了注意力更差')
  fresh.feel({ 悲: 0.25 }, { hold: true })
  tired.feel({ 悲: 0.25 }, { hold: true })
  assert.ok(fresh.emotion.snapshot().pent.悲 > tired.emotion.snapshot().pent.悲, '越累越压不住想藏的难受')
  rmSync(root, { recursive: true, force: true })
})

// 回归：v0.2.1 之前 CI 偶发失败过（本机 200 次里 183 次）。
// 根因：tickAll() 里「这一步没有 elapsed 就直接返回」那道闸，把**由当前状态算出的瞬时值** restless 一起挡住了。
// 进程刚起、贴着创建时间调用时 dtMin = 0 → 整段跳过 → restless 停在旧值。时区/机器快慢只影响命中率。
// 用 tickAll({ at }) 传一个不晚于上一步的时刻，就能确定地复现 dtMin=0，不再靠时序运气。
test('回归：dtMin=0（同一毫秒）时，心绪乱度这个瞬时值仍然被刷新', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  assert.equal(brain.status().loop.restless, 0, '初始平静')
  for (let i = 0; i < 6; i++) brain.noteAgency('paint', 1, { label: '画画' })
  brain.noteAgency('paint', 0, { label: '画画' })          // 预料落空：一条「不对劲」
  assert.ok(brain.status().self.conflicts.length === 1)
  await brain.tickAll({ at: 1 })                                  // 远早于创建时刻 → dtMin 夹到 0
  assert.ok(brain.status().loop.restless > 0, '没时间流逝也该刷新 restless（它是瞬时状态，不是累积量）')
  const before = brain.status().loop.restless
  for (let i = 0; i < 20; i++) await brain.tickAll({ at: 1 })
  assert.equal(brain.status().loop.restless, before, '同一状态下重复刷新结果稳定')
  rmSync(root, { recursive: true, force: true })
})

test('回归：早退那道闸仍在——dtMin=0 不推进任何随时间演化的量，dtMin>0 才推进', async () => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  await brain.tickAll({ at: 1 })                                  // 时间没走
  const frozen = brain.status()
  assert.equal(frozen.clock.livedMs, 0, 'dtMin=0：clock.tick 不该被调用，在场时长不涨')
  brain.feel({ 喜: 0.25 })
  const emo0 = brain.status().emotion.dims.喜
  await brain.tickAll({ at: 1 })
  assert.equal(brain.status().emotion.dims.喜, emo0, 'dtMin=0：情绪不回落')
  assert.equal(brain.status().clock.livedMs, 0, 'dtMin=0：在场时长仍不涨')
  await brain.tickAll({ at: 1 + 60e3 })                           // 过了一分钟
  assert.ok(brain.status().emotion.dims.喜 < emo0, 'dtMin>0：情绪按真实时间回落')
  rmSync(root, { recursive: true, force: true })
})

test('后果学习 V5：中性反应不结算、也不让上一句的做法挂着等后面不相干的情绪来认领', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-conseq-neutral-'))
  try {
    const brain = createBrain({ dataRoot: dir })
    brain.noteReply('抱歉，我弄错了')
    await brain.receive({ windowId: 'A', payload: '嗯' })                   // 紧接着的是句中性的话
    assert.equal(brain.consequence.expect(['sorry']), 0, '中性反应：不结算，预期仍是说不准')
    assert.equal(brain.consequence.pending(), false, '中性反应也把这次做法放掉了（只有紧接着的那句算）')
    await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })       // 之后一句好受的话，是另一件事
    assert.equal(brain.consequence.expect(['sorry']), 0, '后面不相干的好话不记到道歉头上')
    // 对照：紧接着就是好受的反应，照常结算
    brain.noteReply('抱歉，我弄错了')
    await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
    assert.ok(brain.consequence.expect(['sorry']) > 0, '紧接着的好反应照常结算')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('后果学习接线：说一句 → 对方反应 → 做法预期被修正；进状态与快照', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-conseq-'))
  try {
    const brain = createBrain({ dataRoot: dir })
    brain.noteReply('抱歉，我弄错了')
    await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })   // 好受的反应
    assert.ok(brain.consequence.expect(['sorry']) > 0, '道歉得到好反应，预期变正')
    assert.ok(brain.status().consequence.habits.some((h) => h.tag === 'sorry'), '进了状态')
    // 快照往返
    brain.watchdog.snapshot()
    const fresh = createBrain({ dataRoot: dir })
    fresh.watchdog.restore()
    assert.ok(fresh.consequence.expect(['sorry']) > 0, '重启后预期还在')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('集成：sleepCycle 全量建向量（睡眠整理补齐语义召回的全库索引）', async () => {
  const root = freshRoot()
  // 假模型：内容含「鱼」→ [1,0]，否则 [0,1]；这样 buildIndex 只给「鱼」的记忆建出可区分向量。
  const fake = async (texts) => ({ tolist: () => texts.map((t) => (String(t).includes('鱼') ? [1, 0] : [0, 1])) })
  const brain = createBrain({ dataRoot: root, embedLoad: async () => fake })
  await brain.receive({ windowId: 'A', payload: '我喜欢吃鱼' })
  await brain.receive({ windowId: 'B', payload: '我喜欢喝鱼汤' })
  await brain.receive({ windowId: 'C', payload: '今天聊了服务器' })
  // 睡一觉：整理里先全量建向量
  const r = await brain.sleepCycle()
  assert.ok(typeof r.indexed === 'number', 'sleepCycle 应返回本次建了多少条向量')
  assert.ok(r.indexed > 0, '睡眠整理应至少建出向量（retain 增量建的已存在，这里补全库）')
  // 语义召回应能带回「鱼」相关记忆（含被 reflect 沉寂前建好的向量，以及字面候选之外的历史）
  const hits = await brain.learn.recall('鱼')
  assert.ok(hits.length > 0, '睡眠全量建向量后，语义召回应能命中')
  rmSync(root, { recursive: true, force: true })
})

test('集成：user/self 记忆使用注入时钟，重要助手回复原文进入两条召回链', async (t) => {
  const root = freshRoot()
  let at = 0
  const brain = createBrain({ dataRoot: root, now: () => at })
  brain.config.embedMode = 'off'
  t.after(() => { brain.store.close(); rmSync(root, { recursive: true, force: true }) })
  const text = '我答应下周三陪你去看展'
  await brain.receive({ windowId: 'A', payload: text })
  const user = brain.tunnel.nodes.find((n) => n.text === text)
  assert.equal(user.at, 0)
  assert.equal(brain.memory.get(user.id).createdAt, 0)
  at = 86400e3
  brain.recaller.noteExcited(user.id)
  const original = brain.psyche.noteReply
  const expected = { originalReturn: true }
  brain.psyche.noteReply = (reply) => { original(reply); return expected }
  assert.equal(brain.noteReply(text), expected, '保持同步及原返回值')
  const self = brain.tunnel.nodes.find((n) => n.text === text && n.origin === 'self')
  assert.ok(self)
  assert.equal(self.at, at)
  assert.equal(brain.memory.get(self.memId || self.id).createdAt, at)
  assert.ok(brain.memory.get(self.memId || self.id).tags.includes('origin:self'))
  assert.ok(self.ctx.includes(user.id), '记下时携带刚才的情境')
  assert.ok(brain.recaller.contextNow().has(self.id))
  const count = brain.memory.count()
  brain.noteReply(text)
  brain.noteReply('嗯嗯')
  brain.noteReply('今天想吃什么？')
  assert.equal(brain.memory.count(), count, '重复、寒暄及纯问句不增加长期记忆')
  at += 86400e3
  const hit = brain.hear(text).items.find((m) => m.id === self.id)
  assert.ok(hit)
  assert.equal(hit.origin, 'self')
  assert.equal(hit.at, 86400e3)
  assert.equal(self.at, 86400e3)
  const hits = await brain.learn.recall('看展')
  assert.ok(hits.some((m) => m.origin === 'self' && m.at === 86400e3 && m.content === text))
  assert.ok(hits.some((m) => m.origin === 'user' && m.at === 0))
})

test('集成：回复入库失败和索引拒绝不影响习惯、近期对话、后果及原返回', async (t) => {
  const root = freshRoot()
  const brain = createBrain({ dataRoot: root })
  t.after(() => { brain.store.close(); rmSync(root, { recursive: true, force: true }) })
  const order = []
  const act = brain.consequence.act
  const note = brain.psyche.noteReply
  const retain = brain.learn.retain
  brain.consequence.act = (text) => { order.push('consequence'); return act(text) }
  brain.psyche.noteReply = (text) => { order.push('psyche'); return note(text) }
  brain.learn.retain = () => { order.push('retain'); throw new Error('入库失败') }
  const text = '抱歉，我答应下周三陪你去看展'
  assert.deepEqual(brain.noteReply(text), ['short', 'sorry'])
  assert.deepEqual(order, ['consequence', 'psyche', 'retain'])
  assert.ok(brain.consequence.pending())
  assert.equal(brain.psyche.state().used.sorry, 1)
  brain.learn.retain = retain
  let indexed = null
  brain.learn.buildIndex = (items) => { indexed = items; return Promise.reject(new Error('索引失败')) }
  assert.deepEqual(brain.noteReply(text), ['short', 'sorry'])
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(indexed[0].content, text)
  assert.ok(brain.tunnel.node(indexed[0].id))
  assert.equal(brain.psyche.state().used.sorry, 2)
  assert.ok(brain.consequence.pending())
})

test('集成：助手回复即时建语义索引，睡眠不把 self 碎片归入用户画像', async (t) => {
  const root = freshRoot()
  const fake = async (texts) => ({ tolist: () => texts.map(() => [1, 0]) })
  const brain = createBrain({ dataRoot: root, embedLoad: async () => fake })
  t.after(() => { brain.store.close(); rmSync(root, { recursive: true, force: true }) })
  brain.noteReply('我答应下周三陪你去看展')
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(brain.embedder.status().vectors > 0)
  const hits = await brain.learn.recall('展览')
  assert.ok(hits.some((m) => m.origin === 'self'))
  brain.noteReply('我喜欢吃鱼')
  brain.noteReply('我喜欢喝鱼汤')
  const result = await brain.sleepCycle()
  assert.equal(result.reflected.reflected, 0)
  assert.equal(result.generalized.generalized, 0)
  // 三句短回复只能说明表达习惯，回复中提到的喜好和承诺没有用户来源。
  const own = brain.memory.list({ layer: 'self' })
  assert.equal(own.length, 1)
  assert.equal(own[0].content, '# 自我认识\n我常用几句短话回应。')
  assert.ok(own[0].tags.includes('origin:self') && own[0].tags.includes('portrait:说话倾向'))
  assert.doesNotMatch(JSON.stringify(own), /看展|喜欢|鱼/u)
  assert.ok(brain.memory.list({ layer: 'knowledge' }).every((m) => m.tags.includes('origin:self')))
})
