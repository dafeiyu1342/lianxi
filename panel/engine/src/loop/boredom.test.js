// src/loop/boredom.test.js
// 无聊驱动测试：没被抓住就涨、被抓住就退、到阈值想找新鲜的。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createBoredom } from './boredom.js'

test('无聊：没被抓住时随时间涨', () => {
  let t = 0
  const b = createBoredom({ now: () => t })
  b.setEngagement(0)  // 完全没被抓住
  t = 3600e3  // 1 小时
  b.tick()
  const s = b.snapshot()
  assert.ok(s.bored > 0.4, `1小时完全无聊应涨到0.4以上，实际 ${s.bored}`)
})

test('无聊：被抓住后退（relief）', () => {
  let t = 0
  const b = createBoredom({ now: () => t })
  b.setEngagement(0)
  t = 3600e3
  b.tick()  // 先涨起来
  // 被抓住
  b.setEngagement(1)
  t += 5 * 60e3  // 5 分钟
  b.tick()
  const after = b.snapshot().bored
  assert.ok(after < 0.5, '被抓住后无聊应退')
})

test('无聊：到阈值想找点新鲜的', () => {
  let t = 0
  const b = createBoredom({ now: () => t })
  b.setEngagement(0)
  // 连续 2 小时完全无聊
  for (let i = 0; i < 2; i++) {
    t += 3600e3
    b.tick()
  }
  assert.equal(b.wantsNovelty(), true, '无聊到阈值应想找点新鲜的')
})

test('无聊：睡着不长（asleep 传进来才守得住）', () => {
  let t = 0
  const b = createBoredom({ now: () => t })
  b.setEngagement(0)
  t = 3600e3
  b.tick({ asleep: true })
  assert.equal(b.snapshot().bored, 0, '睡着的一小时不该长无聊')
  t += 3600e3
  b.tick({ asleep: false })
  assert.ok(b.snapshot().bored > 0, '醒着照常涨')
})

test('无聊：自己真做了件事（relief）——立刻退一截，不用等外部刺激', () => {
  let t = 0
  const b = createBoredom({ now: () => t })
  b.setEngagement(0)
  t = 3600e3
  b.tick()
  const before = b.snapshot().bored
  assert.ok(before > 0.4)
  b.relief()
  const after = b.snapshot().bored
  assert.ok(after <= before * 0.5 + 1e-9, `做了事无聊退一半（${before} → ${after}）`)
  assert.equal(b.wantsNovelty(), after >= 0.3, '退到阈值以下就不再好新鲜')
})
