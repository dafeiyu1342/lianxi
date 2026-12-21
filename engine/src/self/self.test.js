// src/self/self.test.js
// 自我模型：能动感 / 利害（设定点）/ 知不知道（FOK）/ 统一的“我”/ 扣带回的“不对劲”/ 前额叶注意力。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createSelf, AGENCY, NEED, KNOW, PLASTICITY, focusOf, FATIGUE } from './self.js'

const HOUR = 3600e3
const MINUTE = 60e3
const DAY = 24 * HOUR

function rig(extra = {}) {
  const clk = { t: 1000 * DAY }
  const log = { surprise: [], conflicts: [], mood: [] }
  const s = createSelf({
    now: () => clk.t,
    onSurprise: (a) => log.surprise.push(a),
    onConflict: (c) => log.conflicts.push(c),
    pullMood: (a) => log.mood.push(a),
    ...extra,
  })
  return { clk, s, log }
}

test('能动感：没做过预期一半一半；做成了预期往上挪 rate×差；做不成往下挪', () => {
  const { s } = rig()
  assert.equal(s.expectAct('reach'), 0.5)
  const r1 = s.noteAgency('paint', 1, { label: '画画' })
  assert.equal(r1.exp, 0.5)
  assert.ok(Math.abs(r1.error - 0.5) < 1e-9)
  assert.ok(Math.abs(s.expectAct('paint') - (0.5 + AGENCY.rate * 0.5)) < 0.01, '两位小数取整')
  for (let i = 0; i < 12; i++) s.noteAgency('paint', 1)
  assert.ok(s.expectAct('paint') > 0.9, '做成过很多回：多半做得到')
  for (let i = 0; i < 12; i++) s.noteAgency('swim', 0, { label: '游泳' })
  assert.ok(s.expectAct('swim') < 0.1, '总没成：多半不由你')
})

test('能动感：实际和预期差得多（≥ surpriseAt）就是意外——一惊 + 扣带回发出“不对劲”', () => {
  const { s, log } = rig()
  for (let i = 0; i < 10; i++) s.noteAgency('paint', 1, { label: '画画' })
  assert.equal(log.surprise.length, 1, '第一回就差了 0.5 → 意外一次；之后预期上来了就不意外')
  log.surprise.length = 0
  log.conflicts.length = 0
  s.noteAgency('paint', 0, { label: '画画' })           // 以为做得到，结果没成
  assert.equal(log.surprise.length, 1)
  assert.ok(log.surprise[0] >= AGENCY.surpriseAt / 2 - 1e-9, '一惊的量 = 差 / 2')
  assert.equal(log.conflicts.length, 1)
  assert.match(log.conflicts[0].label, /不对劲：「画画」和预想的不一样/)
  assert.match(s.agencyEvidence()[s.agencyEvidence().length - 1], /本以为「画画」做得到，结果没成/)
})

test('能动感：主动找对方说话，一小时内对方回了算成，没回算没成', () => {
  const { clk, s } = rig()
  s.reachOut()
  s.resolvePending(false)
  assert.equal(s.snapshot().pending, 1, '还没到一小时，再等等')
  clk.t += AGENCY.replyHours * HOUR
  s.resolvePending(false)
  assert.equal(s.snapshot().pending, 0)
  assert.ok(s.expectAct('reach') < 0.5, '没回：算没成')
  s.reachOut()
  s.resolvePending(true)
  assert.ok(s.expectAct('reach') > 0.3, '回了：算成')
  assert.equal(s.snapshot().agency[0].label, '主动找对方说话，对方回应')
})

test('主动联系：回复只结算同 scope；scope 随状态恢复，snapshot 只报 pending 数量', () => {
  const { clk, s } = rig()
  const scopeA = 'a'.repeat(64)
  const scopeB = 'b'.repeat(64)
  s.reachOut(scopeA)
  s.reachOut(scopeB)
  s.reachOut() // 兼容旧的无 scope pending
  assert.equal(s.snapshot().pending, 3)
  assert.doesNotMatch(JSON.stringify(s.snapshot()), /scope|a{64}|b{64}/, '快照只公开数量')

  const restored = createSelf({ now: () => clk.t })
  restored.loadState(JSON.parse(JSON.stringify(s.state())))
  assert.match(JSON.stringify(restored.state()), new RegExp(scopeA), '状态保留不透明 scope')
  restored.resolvePending(true, scopeB)
  assert.equal(restored.snapshot().pending, 2, '只结算 B 的回复')
  let reach = restored.snapshot().agency.find((x) => x.name === 'reach')
  assert.deepEqual([reach.n, reach.hit], [1, 1])

  restored.resolvePending(true, scopeA)
  assert.equal(restored.snapshot().pending, 1, '随后结算 A 的回复')
  reach = restored.snapshot().agency.find((x) => x.name === 'reach')
  assert.deepEqual([reach.n, reach.hit], [2, 2])

  restored.resolvePending(true, scopeB)
  assert.equal(restored.snapshot().pending, 1, '旧无 scope 记录不匹配任一窗口')
  restored.resolvePending(true)
  assert.equal(restored.snapshot().pending, 0, '旧无 scope 记录仍可由无 scope 回复结算')
})

test('主动联系：其他 scope 的回复不阻止旧请求按一小时超时结算', () => {
  const { clk, s } = rig()
  s.reachOut('a'.repeat(64))
  s.reachOut('b'.repeat(64))
  clk.t += AGENCY.replyHours * HOUR
  s.resolvePending(true, 'a'.repeat(64))
  assert.equal(s.snapshot().pending, 0)
  const reach = s.snapshot().agency.find((x) => x.name === 'reach')
  assert.deepEqual([reach.n, reach.hit], [2, 1], '同 scope 算成功，其他已超时的 scope 算失败')
})

test('利害：和人说话的量往满推；半衰期 12 小时；新奇感升了又回落（不会变老）', () => {
  const { clk, s } = rig()
  assert.equal(s.needLevels().contact, 0)
  s.needContact()
  const c1 = s.needLevels().contact
  assert.ok(Math.abs(c1 - NEED.contactGain) < 0.005)
  s.needContact()
  assert.ok(s.needLevels().contact > c1)
  const c2 = s.needLevels().contact
  clk.t += NEED.contactHalfHours * HOUR
  assert.ok(Math.abs(s.needLevels().contact - c2 / 2) < 0.01, '12 小时减半')

  const { clk: k2, s: s2 } = rig()
  for (let i = 0; i < 20; i++) s2.noteNovel()
  assert.ok(Math.abs(s2.novelty() - PLASTICITY.noveltyMax) < 1e-9, '封顶 noveltyMax')
  assert.equal(s2.needLevels().novelty, 1)
  k2.t += PLASTICITY.noveltyHalfLifeHours * HOUR
  assert.ok(Math.abs(s2.novelty() - PLASTICITY.noveltyMax / 2) < 0.005, '12 小时回落一半')
})

test('利害：被接住的程度往这次的反应挪（-1~1 映射到 0~1）', () => {
  const { s } = rig()
  assert.equal(s.needLevels().understood, null)
  s.needUnderstood(1)
  assert.equal(s.needLevels().understood, 1)
  s.needUnderstood(-1)
  assert.ok(Math.abs(s.needLevels().understood - (1 - NEED.understoodGain)) < 0.005)
})

test('利害：设定点是这个量过去几天的平均——头一回谈不上缺；之后冷清下来才察觉缺并影响心境', () => {
  const { clk, s, log } = rig()
  // 头一回：习惯的就是现在这样
  for (let i = 0; i < 6; i++) s.needContact()
  s.needsStep()
  assert.equal(s.snapshot().needs.find((n) => n.key === 'contact').felt, false, '头一回不缺')
  // 过得热闹：设定点慢慢跟上
  for (let day = 0; day < 6; day++) {
    for (let h = 0; h < 24; h++) {
      clk.t += HOUR
      if (h % 2 === 0) { s.needContact(); s.needContact() }
      s.needsStep()
    }
  }
  const busy = s.snapshot().needs.find((n) => n.key === 'contact')
  assert.ok(busy.set > 0.3, `习惯了热闹：设定点 ${busy.set}`)
  // 突然冷清：量按 12 小时半衰期掉，设定点还没来得及跟，偏离了
  log.mood.length = 0
  clk.t += 36 * HOUR
  for (let i = 0; i < 6; i++) { clk.t += HOUR; s.needsStep() }
  const lonely = s.snapshot().needs.find((n) => n.key === 'contact')
  assert.ok(lonely.off < -NEED.feltAt, `偏离了：${lonely.off}`)
  assert.equal(lonely.felt, true)
  assert.equal(lonely.text, NEED.names.contact.low)
  assert.ok(log.mood.length > 0 && log.mood.every((a) => a > 0), '偏离设定点：心境被往下拉')
  const cands = s.needCandidates()
  assert.ok(cands.some((c) => c.key === 'need:contact' && c.pull >= NEED.feltAt), '偏得够多，形成明确的需要信号')
  assert.match(s.selfPrompt(), /和人说话比你习惯的少/)
})

test('知不知道：碰到一句话先凭线索熟不熟有个感觉；猜错了修正偏差，扣带回发“觉得知道却想不起来”', () => {
  let score = 0.9
  const { s, log } = rig({ seedScore: () => score })
  const fok = s.feelingOfKnowing('炉子')
  assert.equal(fok, 0.9)
  const last = s.noteKnowing('炉子', fok, false)          // 以为知道，想不起来
  assert.equal(last.got, 0)
  assert.ok(s.snapshot().know.bias < 0, '猜错了：感觉往下修')
  assert.ok(Math.abs(s.snapshot().know.bias - (-KNOW.rate * 0.9)) < 0.01)
  assert.equal(log.conflicts.length, 1)
  assert.match(log.conflicts[0].label, /觉得知道「炉子」，却想不起来/)
  score = 0.2
  const low = s.feelingOfKnowing('陌生的词')
  s.noteKnowing('陌生的词', low, true)                   // 以为不知道，结果想起来了
  assert.ok(s.snapshot().know.bias > -KNOW.rate * 0.9, '往回修一点')
  assert.equal(log.conflicts.length, 1, '没觉得知道，不报不对劲')
  const k = s.snapshot().know
  assert.equal(k.n, 2)
  assert.ok(k.right >= 0 && k.right <= k.n)
})

test('统一的“我”：能做到什么、缺什么、知不知道自己知道、它怎么看自己，放在同一段里', () => {
  assert.match(rig().s.selfPrompt(), /对自己还没什么了解，日子过下去就知道了/, '什么经历都没有：就老实说还不了解')
  const { s } = rig({ selves: () => [{ text: '我是个爱吃鱼的人', confidence: 0.8 }, { text: '我有点怕黑', confidence: 0.3 }] })
  for (let i = 0; i < 4; i++) s.noteAgency('paint', 1, { label: '画画' })
  for (let i = 0; i < 4; i++) s.noteAgency('swim', 0, { label: '游泳' })
  for (let i = 0; i < 4; i++) s.noteKnowing('x', 0.9, true)
  const p = s.selfPrompt()
  assert.match(p, /^我：/)
  assert.match(p, /做得到的：画画（4\/4）/)
  assert.match(p, /不太由你的：游泳（0\/4）/)
  assert.match(p, /觉得自己知道的时候，4\/4 回是对的/)
  assert.match(p, /你觉得自己是：我是个爱吃鱼的人（挺确定）；我有点怕黑（不太确定）/)
  assert.ok(!/对自己还没什么了解/.test(p))
  assert.equal(s.snapshot().prompt, p, '各处读的是同一段“我”')
})

test('扣带回：不对劲不存内容；同一标签合并；只保留最近 8 条', () => {
  const { s, log } = rig()
  assert.equal(s.conflict('x', 0), null, '没有拉力就不发')
  s.conflict('预料落空：他不会来', 0.7)
  s.conflict('预料落空：他不会来', 0.9)
  assert.equal(s.conflicts().length, 1, '同一件事只留最新的')
  assert.equal(s.conflicts()[0].pull, 0.9)
  for (let i = 0; i < 12; i++) s.conflict(`事${i}`, 0.5)
  assert.equal(s.conflicts().length, 8)
  assert.ok(log.conflicts.length >= 14)
  assert.ok(s.conflict('越界', 5).pull <= 1, '拉力封顶 1')
})

test('扣带回：每 10 分钟半衰；每秒推进也不被两位小数取整卡住', () => {
  const { clk, s } = rig()
  s.conflict('慢慢淡化', 0.8)
  for (let i = 0; i < 10 * 60; i++) {
    clk.t += 1000
    assert.deepEqual(s.advanceConflicts(clk.t, { reflect: false }), [])
  }
  assert.ok(Math.abs(s.conflicts()[0].pull - 0.4) < 1e-9, `10 分钟后减半：${s.conflicts()[0].pull}`)
})

test('扣带回：醒着时满一分钟且拉力够才首次反思；睡着只衰减', () => {
  const { clk, s } = rig()
  const c = s.conflict('到点反思', 0.8)
  clk.t += MINUTE - 1
  assert.deepEqual(s.advanceConflicts(clk.t), [], '一分钟前不报告')
  clk.t += 1
  const reports = s.advanceConflicts(clk.t)
  assert.equal(reports.length, 1)
  assert.equal(reports[0].label, c.label)
  assert.ok(Math.abs(reports[0].pull - s.conflicts()[0].pull) < 1e-12, '返回消解一半后的拉力')
  assert.equal(reports[0].reflected, true)
  assert.deepEqual(s.advanceConflicts(clk.t + 1000), [], '同一条冲突只报告一次')

  const sleeping = rig()
  const pending = sleeping.s.conflict('睡着时', 0.8)
  const pendingPull = pending.pull
  sleeping.clk.t += MINUTE
  assert.deepEqual(sleeping.s.advanceConflicts(sleeping.clk.t, { reflect: false }), [], '睡着不报告')
  assert.ok(sleeping.s.conflicts()[0].pull < pendingPull, '睡着时仍按时间衰减')
  assert.equal(sleeping.s.advanceConflicts(sleeping.clk.t).length, 1, '醒来后可报告已到期的冲突')

  const weak = rig()
  weak.s.conflict('拉力太小', 0.09)
  weak.clk.t += MINUTE
  assert.deepEqual(weak.s.advanceConflicts(weak.clk.t), [], '有效拉力低于 0.1 不报告')
})

test('扣带回：同标签 10 分钟冷却随状态恢复；冷却后新冲突可报告', () => {
  const { clk, s } = rig()
  s.conflict('重复项', 0.8)
  clk.t += MINUTE
  assert.equal(s.advanceConflicts(clk.t).length, 1)
  const lastReflection = clk.t

  clk.t += MINUTE
  s.conflict('重复项', 0.8)
  clk.t += MINUTE
  assert.deepEqual(s.advanceConflicts(clk.t), [], '相同标签在 10 分钟内不重复反思')

  const restored = createSelf({ now: () => clk.t })
  restored.loadState(JSON.parse(JSON.stringify(s.state())))
  clk.t = lastReflection + 10 * MINUTE - 1
  assert.deepEqual(restored.advanceConflicts(clk.t), [], '重启后冷却仍然生效')
  clk.t += 1
  const reports = restored.advanceConflicts(clk.t)
  assert.equal(reports.length, 1, '冷却结束后新的同标签冲突可报告')
  assert.equal(reports[0].label, '不对劲：重复项')
})

test('前额叶注意力：醒得久、累了最先不灵——到一半困意开始掉，最差时只剩一半', () => {
  assert.equal(focusOf(0), 1)
  assert.equal(focusOf(FATIGUE.from), 1)
  assert.ok(focusOf(1) < 1 && focusOf(1) > FATIGUE.focusFloor)
  assert.equal(focusOf(FATIGUE.worst), FATIGUE.focusFloor)
  assert.equal(focusOf(5), FATIGUE.focusFloor, '再累也只剩一半')
})

test('自我状态往返（崩溃恢复）', () => {
  const { s } = rig()
  for (let i = 0; i < 3; i++) s.noteAgency('paint', 1, { label: '画画' })
  s.needContact()
  s.noteKnowing('炉子', 0.9, false)
  const saved = JSON.parse(JSON.stringify(s.state()))
  const { s: t } = rig()
  t.loadState(saved)
  assert.equal(t.expectAct('paint'), s.expectAct('paint'))
  assert.equal(t.snapshot().know.n, 1)
  assert.equal(t.conflicts().length, s.conflicts().length)
})

// ---------- 六、预料自己（规格 2.4） ----------

test('预料自己：下判断 → 到点核对 → 猜对记进准头', () => {
  const time = { t: 0 }
  const self = createSelf({ now: () => time.t })
  const p = self.foresee({ kind: 'tired', hours: 2, yes: true, sure: 0.8 })
  assert.equal(p.yes, true)
  assert.match(p.say, /会困/)
  assert.equal(self.openForesee().length, 1, '还没到点，挂着')

  time.t = 3 * 3600e3              // 过了 3 小时，超过 2 小时
  const checked = self.checkForesee({ tired: () => true })   // 实际确实困了
  assert.equal(checked.length, 1)
  assert.equal(checked[0].done, 'right', '猜对了')
  assert.deepEqual(self.calibration().find((c) => c.kind === 'tired'), { kind: 'tired', n: 1, hit: 1, rate: 1 })
})

test('预料自己：猜错会吃惊，吃惊量 = 意外 × 把握（越笃定错得越吓一跳）', () => {
  const time = { t: 0 }
  const surprises = []
  const self = createSelf({ now: () => time.t, onSurprise: (a) => surprises.push(a) })
  self.foresee({ kind: 'tired', hours: 1, yes: true, sure: 0.8 })
  time.t = 2 * 3600e3
  self.checkForesee({ tired: () => false })          // 实际没困：猜错了
  assert.equal(surprises.length, 1, '吃一惊')
  assert.ok(surprises[0] > 0, `吃惊量 ${surprises[0]} > 0`)

  // 把握 0 的预料猜错不吃惊（本来就没把握）
  const s2 = []
  const self2 = createSelf({ now: () => 0, onSurprise: (a) => s2.push(a) })
  self2.foresee({ kind: 'tired', hours: 1, yes: true, sure: 0 })
  self2.checkForesee({ tired: () => false })
  assert.equal(s2.length, 0, '没把握就不吃惊')
})

test('预测缺少观测时不记错，明确为零的把握不会引发意外', () => {
  let now = 0
  const surprise = []
  const self = createSelf({ now: () => now, onSurprise: amount => surprise.push(amount) })
  const event = self.foresee({ kind: 'tired', sure: 0 })
  assert.equal(event.sure, 0)
  now += HOUR
  assert.deepEqual(self.checkForesee({}), [])
  assert.deepEqual(self.checkForesee({ tired: () => null }), [])
  assert.deepEqual(self.calibration(), [])
  assert.equal(self.checkForesee({ tired: () => false })[0].done, 'wrong')
  assert.deepEqual(surprise, [])
  assert.throws(() => self.foresee({ kind: 'constructor' }))
})

test('自动预测用多日同类误差校正把握，重启后保留，证据过期会恢复', () => {
  let now = 0
  let self = createSelf({ now: () => now })
  const predict = (params = {}) => self.foresee({ kind:'feel', emotion:'喜', calibrate:true, sure:.7, ...params })
  for (let i = 0; i < 3; i++) {
    assert.equal(predict().sure, .7)
    assert.equal(predict({ kind:'tired', emotion:null }).sure, .7)
    now += DAY
    assert.equal(self.checkForesee({ feelLevel: () => 0, tired: () => true }).length, 2)
  }
  const old = self.state()
  self = createSelf({ now: () => now })
  self.loadState(old)
  assert.equal(predict().sure, .5)
  // 三次命中约有 2.93 份权重，校正为 0.70 + 0.30 × 2.93 / 6.93。
  assert.equal(predict({ kind:'tired', emotion:null }).sure, .83)
  assert.equal(predict({ emotion:'悲' }).sure, .7)
  assert.equal(predict({ yes:false }).sure, .7)
  assert.equal(predict({ calibrate:false }).sure, .7)
  now += 91 * DAY
  assert.equal(predict().sure, .7)
})

test('同一次集中核对、人工预测与没有初始强度的旧记录都不能批量校正', () => {
  let now = 0
  const self = createSelf({ now: () => now })
  for (let day = 0; day < 5; day++) {
    self.foresee({ kind:'tired', sure:.8, calibrate:false })
    now += DAY
    self.checkForesee({ tired: () => false })
  }
  const predict = () => self.foresee({ kind:'tired', sure:.8, calibrate:true })
  for (let i = 0; i < 6; i++) predict()
  now += 2 * HOUR
  assert.equal(self.checkForesee({ tired: () => false }).length, 6)
  assert.equal(predict().sure, .8)
})

test('预料自己：准头按种类分开记（会不会困 / 感受 / 想要 / 去做）', () => {
  const time = { t: 0 }
  const self = createSelf({ now: () => time.t })
  self.foresee({ kind: 'tired', hours: 1, yes: true })
  self.foresee({ kind: 'feel', emotion: '喜', hours: 1, yes: true })
  time.t = 2 * 3600e3
  self.checkForesee({ tired: () => true, feelLevel: () => 0.05 })   // 困了猜对，喜只有 0.05 猜错
  const calib = Object.fromEntries(self.calibration().map((c) => [c.kind, c]))
  assert.equal(calib.tired.hit, 1)
  assert.equal(calib.feel.hit, 0, '喜没到 0.2，猜错')
  assert.equal(calib.feel.n, 1)
})

test('预料自己：到点前不核对（不能提前判对错）', () => {
  const time = { t: 0 }
  const self = createSelf({ now: () => time.t })
  self.foresee({ kind: 'tired', hours: 2, yes: true })
  time.t = 1 * 3600e3              // 才过 1 小时
  assert.equal(self.checkForesee({ tired: () => true }).length, 0, '还没到点')
})

test('预料自己：种类/参数错误要立刻报错，不静默', () => {
  const self = createSelf()
  assert.throws(() => self.foresee({ kind: 'unknown' }), /预料的种类只能是/)
  assert.throws(() => self.foresee({ kind: 'feel' }), /预料感受要写是哪一种/)
  assert.throws(() => self.foresee({ kind: 'want' }), /要写清楚是什么事/)
})

test('预料自己：挂着的太多就丢掉最早的（maxOpen=8）', () => {
  const self = createSelf({ now: () => 0 })
  for (let i = 0; i < 12; i++) self.foresee({ kind: 'tired', hours: 10, yes: true })
  const open = self.openForesee()
  assert.ok(open.length <= 8, `挂着的 ${open.length} 不超过 8`)
})

test('预料自己：猜错的那几回进睡前材料（foreseeEvidence）', () => {
  const time = { t: 0 }
  const self = createSelf({ now: () => time.t })
  self.foresee({ kind: 'tired', hours: 1, yes: true })
  time.t = 2 * 3600e3
  self.checkForesee({ tired: () => false })
  const ev = self.foreseeEvidence(0)
  assert.equal(ev.length, 1)
  assert.match(ev[0], /以为「.*会困」，结果不是/)
})

test('预料自己：进快照、能恢复（重启后准头不丢）', () => {
  const time = { t: 0 }
  const self = createSelf({ now: () => time.t })
  self.foresee({ kind: 'tired', hours: 1, yes: true })
  time.t = 2 * 3600e3
  self.checkForesee({ tired: () => true })
  const snap = self.snapshot()
  assert.ok(Array.isArray(snap.calib) && snap.calib.length === 1, '快照带准头')

  const restored = createSelf({ now: () => time.t })
  restored.loadState(JSON.parse(JSON.stringify(self.state())))
  assert.equal(restored.calibration()[0].hit, 1, '恢复后准头还在')
})
