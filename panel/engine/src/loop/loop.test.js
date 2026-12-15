// src/loop/loop.test.js
// 闭环内循环测试：三输入 urge + 醒来选事 + 歇 + 欲望。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createLoop } from './loop.js'

test('闭环：urge 由三输入合成（restless/promised/desire）', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })  // 永不命中，只看 urge
  assert.equal(loop.urge(), 0, '三输入都 0 时 urge=0')

  loop.setRestless(0.5)
  assert.ok(loop.urge() > 0, 'restless 让 urge 上升')

  loop.setPromised(true)
  assert.ok(loop.urge() > 0.5, 'promised 让 urge 更高')

  loop.want('想喝奶茶', { strength: 0.8 })
  assert.ok(loop.urge() > 0.8, '欲望让 urge 更高')
})

test('闭环：urge 超阈值 + 概率命中 → 醒来选事', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0 })  // 一定命中
  loop.setPromised(true)
  const r = loop.tick()
  assert.equal(r.state, 'awake')
  assert.equal(r.reason, 'urge')
  assert.ok(r.action, '醒来应有事做')
  assert.equal(r.action.type, 'promised', '优先做答应过的事')
})

test('闭环：rest 能自定唤醒，到时自动醒来', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  loop.rest(30)
  assert.equal(loop.tick().state, 'resting')
  t = 30 * 60e3
  const r = loop.tick()
  assert.equal(r.state, 'awake')
  assert.equal(r.reason, 'wake-up')
})

test('闭环：欲望——刚生出来的两天里求不得越想越想；得到了退下去（×sated），不会归零', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  const d = loop.want('想见你', { amount: 0.5 })
  const born = loop.desire.snapshot().find((x) => x.id === d.id).strength
  t = 24 * 3600e3                       // 一天：还在“求不得”窗口（longDays=2）
  loop.desire.tick()
  const grew = loop.desire.snapshot().find((x) => x.id === d.id).strength
  assert.ok(grew > born, `求不得：越想越想（${born} → ${grew}）`)
  const r = loop.desire.satisfy(d.id)
  assert.ok(r && r.unexpected === 1, '头一回得到最意外（unexpected=1）')
  const after = loop.desire.snapshot().find((x) => x.id === d.id).strength
  assert.ok(Math.abs(after - grew * 0.2) < 0.002, `得到后退到 ×0.2，实际 ${after}`)
  assert.ok(after > 0, '欲壑难填：不会归零')
})

test('闭环：多巴胺高（wanting>1）欲望生得更猛、被再触动长得更多', () => {
  function make(wanting) {
    const loop = createLoop({ now: () => 0, random: () => 0.99 })
    const d = loop.want('想见你', { amount: 0.5, wanting })
    const born = loop.desire.snapshot().find((x) => x.id === d.id).strength
    loop.want('想见你', { amount: 0.5, wanting })   // 又被触动一次（取）
    const deeper = loop.desire.snapshot().find((x) => x.id === d.id).strength
    return { born, deeper }
  }
  const normal = make(1)
  const boosted = make(1.5)
  assert.ok(boosted.born > normal.born, `生出时：${normal.born} vs ${boosted.born}`)
  assert.ok(boosted.deeper > normal.deeper, `再触动：${normal.deeper} vs ${boosted.deeper}`)
})

test('闭环：无聊到阈值真生出「找点新鲜的」欲望，且不每拍重复加深', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  t = 3600e3                     // 1 小时完全没被抓住 → 无聊 0.5，过阈值
  loop.tick()
  const d = loop.desire.snapshot().find((x) => x.text === '找点新鲜的')
  assert.ok(d, '无聊够了应生出找新鲜的欲望（原来这条只有注释没有实现）')
  const n1 = d.n
  t += 60e3
  loop.tick()
  const d2 = loop.desire.snapshot().find((x) => x.text === '找点新鲜的')
  assert.equal(d2.n, n1, '已经有了就不重复生/加深（每拍都 want 会把它一路喂到顶）')
})

test('闭环：无聊顶上来、醒来有事做——带着「找点新鲜的」走神，不是 idle 空转', () => {
  let t = 0
  // random=0.25：urge（≈0.59）掷得中，欲望牵引（0.3×0.7=0.21）掷不中 → 走到无聊出口
  const loop = createLoop({ now: () => t, random: () => 0.25 })
  t = 3600e3
  const r = loop.tick()
  assert.equal(r.reason, 'urge')
  assert.ok(r.action, '醒来应有事做')
  assert.equal(r.action.type, 'muse')
  assert.equal(r.action.label, '找点新鲜的')
})

test('闭环：睡着不长无聊、不生找新鲜的欲望', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  t = 2 * 3600e3
  loop.tick({ asleep: true })
  assert.equal(loop.status().boredom.bored, 0, '睡着不长无聊')
  assert.ok(!loop.desire.snapshot().some((x) => x.text === '找点新鲜的'), '睡着不生找新鲜的欲望')
})

test('闭环：做了件事（relief）无聊退下去，urge 跟着松', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  t = 3600e3
  loop.tick()
  const urgeBefore = loop.urge()
  loop.boredom.relief()
  assert.ok(loop.urge() < urgeBefore, '无聊退了，urge 跟着松')
})

test('闭环：睡着即使 urge 很高也不出 action、不累加 museCalls', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0 })   // 骰子必中
  loop.setPromised(true)      // urge=1
  loop.setRestless(1)
  const r = loop.tick({ asleep: true })
  assert.equal(r.state, 'asleep', '睡着返回睡眠状态')
  assert.equal(r.action, undefined, '不出动作')
  assert.equal(r.reason, undefined, '不是 urge')
  assert.equal(loop.status().museCalls, 0, '不累加 museCalls（原来睡着也掷骰子狂涨）')
})

test('闭环：找新鲜的欲望闭环——被抓住就被满足，不留着虚抬 urge', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  t = 3600e3
  loop.tick()   // 无聊 0.5 → 生找新鲜欲望
  assert.ok(loop.desire.has('找点新鲜的'), '前置：生出来了')
  const urgeBefore = loop.urge()
  loop.boredom.setEngagement(1)   // 被抓住
  t += 60e3
  loop.tick()
  assert.ok(loop.urge() < urgeBefore, '被抓住后找新鲜欲望被满足，urge 松了（原来只生不满足）')
})

test('闭环：找新鲜的欲望闭环——relief 让无聊退到阈值以下也被满足', () => {
  let t = 0
  const loop = createLoop({ now: () => t, random: () => 0.99 })
  t = 3600e3
  loop.tick()
  assert.ok(loop.desire.has('找点新鲜的'))
  loop.boredom.relief()   // 0.5 → 0.25，退到 wantAt(0.3) 以下
  t += 60e3
  loop.tick()
  const d = loop.desire.snapshot().find((x) => x.text === '找点新鲜的')
  assert.ok(!d || d.strength < 0.3, '无聊退了，找新鲜欲望被满足退下去（不再虚抬 urge）')
})
