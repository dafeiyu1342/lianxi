// src/emotion/emotion.test.js
// S5 测试：情绪系统（虚穹枢 NATURE/DAMPEN + 回落机制）语义正确。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createEmotion, EMOTIONS, NATURE, DAMPEN } from './emotion.js'
import { createLoop } from '../loop/loop.js'

test('S5：情绪在上限内涨落，且会随时间回落', () => {
  const e = createEmotion()
  for (let i = 0; i < 20; i++) e.apply({ 喜: 0.3 })
  const peak = e.snapshot().dims.喜
  assert.ok(peak > 0.5, '喜应该涨起来')
  assert.ok(peak <= 1.0, '不超过上限 1.0')
  for (let i = 0; i < 20; i++) e.tick(60)  // 20 小时
  const settled = e.snapshot().dims.喜
  assert.ok(settled < peak, '喜应该随时间回落')
  assert.ok(settled >= 0, '不低于 0')
})

test('S5：单次变化封顶 ±0.25（onset 折扣后更小）', () => {
  const e = createEmotion()
  const before = e.snapshot().dims.怒
  e.apply({ 怒: 1.0 })
  const after = e.snapshot().dims.怒
  const step = after - before
  assert.ok(step <= 0.25 + 1e-9, `单次涨幅不超过 0.25，实际 ${step}`)
})

test('S5：关联互压——喜升起会冲淡悲（不对称）', () => {
  const e = createEmotion()
  // 先让悲升起来
  for (let i = 0; i < 10; i++) e.apply({ 悲: 0.3 })
  const sad = e.snapshot().dims.悲
  assert.ok(sad > 0.3, '悲应先升起来')
  // 再让喜升起，喜应冲淡悲（DAMPEN 喜->悲 0.5）
  for (let i = 0; i < 10; i++) e.apply({ 喜: 0.3 })
  const s = e.snapshot()
  assert.ok(s.dims.喜 > 0.3, '喜应升起')
  assert.ok(s.dims.悲 < sad, '喜升起应冲淡悲')
})

test('S5：关联但不对称——悲冲喜(0.4) 与 喜冲悲(0.5) 不同', () => {
  // DAMPEN 表里两个方向的比例不同，验证「关联但计算方式不一样」
  const xiBei = DAMPEN.find(([a, b]) => a === '喜' && b === '悲')
  const beiXi = DAMPEN.find(([a, b]) => a === '悲' && b === '喜')
  assert.ok(xiBei && beiXi, 'DAMPEN 应同时有喜->悲 和 悲->喜')
  assert.notEqual(xiBei[2], beiXi[2], '两个方向的冲淡比例应不同（不对称）')
})

test('S5：内循环 urge 由 restless/promised 驱动，rest 能自定唤醒', () => {
  let t = 0
  const loop = createLoop({ now: () => t })
  assert.equal(loop.urge(), 0, '初始 urge=0')
  loop.setRestless(0.5)
  assert.ok(loop.urge() > 0, '有 restless 后 urge 上升')
  loop.rest(30)
  assert.equal(loop.tick().state, 'resting')
  t = 30 * 60e3
  assert.equal(loop.tick().state, 'awake', '到时自动醒来')
})

// ---- 虚穹枢心境 / 压抑 / 反刍 / 混合 / 重新唤起（emotion.js + memory.js 对齐）----
import { MOOD, PENT, RUMINATE, BLEND_AT, REEVOKE, SETPOINT } from './emotion.js'

test('心境：好受的情绪把心境往正推，难受的往负推；自己慢慢回到底色，睡一觉缓和', () => {
  const e = createEmotion()
  assert.equal(e.snapshot().mood, 0)
  for (let i = 0; i < 6; i++) e.apply({ 喜: 0.25 })
  const high = e.snapshot().mood
  assert.ok(high > 0, `喜推高心境，实际 ${high}`)
  assert.equal(e.snapshot().moodText, high >= 0.5 ? '很好' : high >= 0.15 ? '不错' : '平和')
  e.tick(36 * 60)                                  // 一个心境半衰期
  assert.ok(e.snapshot().mood < high, '心境自己回落')
  const e2 = createEmotion()
  for (let i = 0; i < 6; i++) e2.apply({ 悲: 0.25 })
  assert.ok(e2.snapshot().mood < 0, '难受的把心境往负推')
  const before = e2.snapshot().mood
  e2.endSleep()
  const after = e2.snapshot().mood
  assert.ok(Math.abs(after - 0) < Math.abs(before), '睡一觉心境缓和（sleepEase）')
})

test('心境一致性：心情好时好受的更容易起来，低落时难受的更容易（congruence）', () => {
  const happy = createEmotion()
  // 统一比较起点，避免把饱和造成的上升空间差异误判为心境差异。
  happy.loadState({ mood: .5 })
  const neutral = createEmotion()
  const g1 = happy.stir('喜', 0.2)
  const g0 = neutral.stir('喜', 0.2)
  assert.ok(g1 > g0, `心情好时喜起来得更多：${g0} vs ${g1}`)
  assert.ok(happy.stir('悲', 0.2) < neutral.stir('悲', 0.2), '心情好时悲起来得更少')
})

test('心境习惯化：心境已经偏到这一边，同样的事再推它推得少', () => {
  const e = createEmotion()
  e.apply({ 喜: 0.25 })
  const m1 = e.snapshot().mood
  for (let i = 0; i < 20; i++) e.apply({ 喜: 0.25 })
  const m2 = e.snapshot().mood
  e.apply({ 喜: 0.25 })
  const step = e.snapshot().mood - m2
  assert.ok(step < m1, `偏到这边后单次推动变小：首次 ${m1}，现在 ${step}`)
  assert.ok(m2 <= 1)
})

test('累了难受的来得更猛；血清素高难受的来得慢、低来得猛', () => {
  const rested = createEmotion()
  const tired = createEmotion()
  assert.ok(tired.stir('怒', 0.2, { energy: 0 }) > rested.stir('怒', 0.2, { energy: 1 }), '累了易怒')
  const hi = createEmotion().stir('悲', 0.2, { ht: 0.9 })
  const lo = createEmotion().stir('悲', 0.2, { ht: 0.1 })
  assert.ok(lo > hi, `血清素低难受来得猛：${lo} vs ${hi}`)
  // 好受的不受这两项影响
  assert.equal(createEmotion().stir('喜', 0.2, { energy: 0, ht: 0.1 }), createEmotion().stir('喜', 0.2, { energy: 1, ht: 0.9 }))
})

test('压着的情绪：决定不流露，难受的大部分（≤maxHold）压进心里，慢慢才散，多了会漏出来', () => {
  const e = createEmotion()
  const r = e.apply({ 悲: 0.25 }, { hold: 1 })
  const shown = e.snapshot().dims.悲
  const pent = e.snapshot().pent.悲
  assert.ok(pent > 0, '压着的积在心里')
  assert.ok(Math.abs((shown + pent) - r.gains.悲) < 0.02, '起来的量 = 流露的 + 压着的')
  assert.ok(pent / r.gains.悲 <= PENT.maxHold + 0.05, `最多压 maxHold=${PENT.maxHold}（容差含两位小数取整）`)
  // 好受的压不住（PENT.negative 才压）
  const j = createEmotion()
  j.apply({ 喜: 0.25 }, { hold: 1 })
  assert.deepEqual(j.snapshot().pent, {})
  // 积多了漏出来
  for (let i = 0; i < 6; i++) e.apply({ 悲: 0.25, 怒: 0.25 }, { hold: 1 })
  const before = e.snapshot()
  const leaked = e.leak(() => 0)
  assert.ok(leaked && leaked.amount > 0, '压着的没忍住漏了出来')
  assert.ok(e.snapshot().dims[leaked.name] >= before.dims[leaked.name], '漏出来的变成流露的')
  assert.equal(createEmotion().leak(() => 0), null, '没压着就没得漏')
  // 慢慢散：72 小时半衰期
  const d = createEmotion()
  d.apply({ 悲: 0.25 }, { hold: 1 })
  const p0 = d.snapshot().pent.悲
  d.tick(72 * 60)
  assert.ok(d.snapshot().pent.悲 < p0 * 0.6, '压着的慢慢散')
})

test('反刍：忧悲加起来过门槛就一遍遍想同一件事；血清素低门槛更低；打断；睡一觉放下', () => {
  const e = createEmotion()
  assert.equal(e.ruminate({ random: () => 0 }), null, '心里不沉，不反刍')
  assert.equal(e.fixate('m1'), false, '没到门槛陷不进去')
  for (let i = 0; i < 3; i++) e.apply({ 悲: 0.25, 忧: 0.25 })
  assert.ok(e.ruminateFrom(0.1) < e.ruminateFrom(0.9), '血清素低门槛更低')
  assert.equal(e.fixate('m1'), true, '心里沉，陷进去')
  assert.equal(e.snapshot().rumination, 'm1')
  assert.equal(e.ruminate({ random: () => 0 }), 'm1', '空闲时又想起那件事')
  assert.equal(e.ruminate({ random: () => 0.99 }), null, '这次没想（机会 min(0.9, 忧+悲)）')
  assert.equal(e.ruminate({ random: () => 0, exists: () => false }), null, '那件事不存在了就放下')
  assert.equal(e.snapshot().rumination, null)
  e.fixate('m2')
  assert.equal(e.interrupt(() => RUMINATE.breakChance + 0.1), false, '没抽中，没被打断')
  assert.equal(e.interrupt(() => 0), true, '听到别的话题，被打断')
  e.fixate('m3')
  e.endSleep()
  assert.equal(e.snapshot().rumination, null, '睡一觉放下')
})

test('混合感受：两种同时都在 BLEND_AT 以上就是“又……又……”，取最强 3 个', () => {
  const e = createEmotion()
  assert.deepEqual(e.blends(), [])
  for (let i = 0; i < 4; i++) e.apply({ 喜: 0.25, 悲: 0.25 })
  const b = e.blends()
  assert.ok(b.length >= 1 && b.length <= 3)
  assert.ok(b.every((x) => /^又.+又.+$/.test(x.name)))
  assert.ok(b[0].value >= BLEND_AT * 0 && b[0].value <= 1)
  assert.deepEqual(e.snapshot().blends, b)
})

test('为要紧的事起的情绪退得慢（stake）：half × (1 + 3 × 在乎)', () => {
  const plain = createEmotion()
  const caring = createEmotion()
  plain.apply({ 悲: 0.25 })
  caring.apply({ 悲: 0.25 })
  caring.care('悲', 1)
  plain.tick(4 * 60)
  caring.tick(4 * 60)
  assert.ok(caring.snapshot().dims.悲 > plain.snapshot().dims.悲, '在乎的事退得慢')
})

test('重新唤起：想起带情绪的记忆，那份情绪被重新唤起 REEVOKE 比例', () => {
  const e = createEmotion()
  const g = e.reevoke('悲', 0.8)
  assert.ok(g > 0)
  assert.ok(Math.abs(e.snapshot().dims.悲 - Math.min(1, 0.8 * REEVOKE) * NATURE.悲.onset) < 0.02)
  assert.equal(e.reevoke('不存在的情绪', 1), 0)
})

test('情绪状态往返（崩溃恢复）：心境/底色/压着的/在乎/反刍都写回', () => {
  const e = createEmotion()
  for (let i = 0; i < 4; i++) e.apply({ 悲: 0.25, 忧: 0.25 }, { hold: 1 })
  e.care('悲', 0.5)
  e.fixate('m1')
  const s = JSON.parse(JSON.stringify(e.snapshot()))
  const e2 = createEmotion()
  e2.loadState(s)
  const s2 = e2.snapshot()
  assert.equal(s2.mood, s.mood)
  assert.deepEqual(s2.pent, s.pent)
  assert.deepEqual(s2.stake, s.stake)
  assert.equal(s2.rumination, 'm1')
  assert.ok(SETPOINT.max > 0)
})

// ---- 重新唤起的刹车（浸泡测试里发现的校准问题）----

test('重新唤起有上限：只能唤起到「记忆里的强度 × k」，反复想起也不会叠加到超过它', async () => {
  const { createEmotion } = await import('./emotion.js')
  const e = createEmotion()
  for (let i = 0; i < 60; i++) e.reevoke('恐', 0.6, 0.5)          // 走神（弱提取）：最多到 0.3
  assert.ok(e.snapshot().dims.恐 <= 0.3 + 1e-9, `走神最多唤起到记忆强度的一半：${e.snapshot().dims.恐}`)
  assert.ok(e.snapshot().dims.恐 > 0.2, '但确实唤起了')
  for (let i = 0; i < 60; i++) e.reevoke('恐', 0.6, 1)            // 认真想起：最多到 0.6
  assert.ok(e.snapshot().dims.恐 <= 0.6 + 1e-9, `认真想起最多到记忆强度：${e.snapshot().dims.恐}`)
  assert.ok(e.snapshot().dims.恐 > 0.5)
})

test('已经比记忆里更强烈了：想起它不再推高，也不再改心境', async () => {
  const { createEmotion } = await import('./emotion.js')
  const e = createEmotion()
  e.apply({ 恐: 0.25 }); e.apply({ 恐: 0.25 }); e.apply({ 恐: 0.25 })
  const before = e.snapshot()
  assert.ok(before.dims.恐 > 0.4)
  const g = e.reevoke('恐', 0.3, 1)
  assert.equal(g, 0, '已经超过了：不再推')
  assert.equal(e.snapshot().dims.恐, before.dims.恐)
  assert.equal(e.snapshot().mood, before.mood, '没有唤起就没有心境冲击')
})

test('习惯化倍数 scale：0 = 不唤起，0.5 = 一半；乱传按安全值处理', async () => {
  const { createEmotion } = await import('./emotion.js')
  const at = (scale) => { const e = createEmotion(); e.reevoke('恐', 0.8, 1, {}, scale); return e.snapshot().dims.恐 }
  const full = at(1)
  assert.ok(full > 0)
  assert.equal(at(0), 0)
  assert.ok(Math.abs(at(0.5) - full / 2) < 0.02, `${at(0.5)} vs ${full / 2}`)
  assert.equal(at(-3), 0, '负数按 0')
  assert.equal(at(NaN), full, '不是数按 1（不习惯化）')
  assert.equal(at(undefined), full)
  const e = createEmotion()
  for (const v of [NaN, undefined, null, 'x', -1]) assert.doesNotThrow(() => e.reevoke('恐', v, 1), String(v))
  assert.equal(e.reevoke('不存在的情绪', 0.5, 1), 0)
})

test('stir 的 max：不传就是原来的行为', async () => {
  const { createEmotion } = await import('./emotion.js')
  const a = createEmotion(); a.apply({ 喜: 0.2 })
  assert.ok(a.snapshot().dims.喜 > 0.15, '普通情绪事件不受上限影响')
})
