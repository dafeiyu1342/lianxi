// src/stage/stage.test.js
// 舞台的三条通道（P2：source 分流）。
//
// 要证明的：真人永远先于自己的念头；自动化永远不上舞台（也就占不满它）；自己的念头只在空档上、按拉力争、会淡、会腻；
// 一次一件、绝不重复；有界、满了不静默丢弃；来源标错不会冒充真人。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createStage, normalizeSource, STAGE, SOURCES } from './stage.js'

const MIN = 60e3
function rig(limits) {
  const clk = { t: 1_000_000 }
  const stage = createStage({ now: () => clk.t, limits })
  return { clk, stage }
}
const human = (n, source) => ({ windowId: `w${n}`, type: 'window:message', payload: `话${n}`, ...(source ? { source } : {}) })

test('向后兼容：不标 source 就是真人；先进先出；一次一件；处理完即下台', () => {
  const { stage } = rig()
  stage.push(human(1)); stage.push(human(2))
  assert.equal(stage.pending(), 2)
  const a = stage.step()
  assert.equal(a.payload, '话1')
  assert.equal(a.source, 'human')
  assert.equal(stage.currentItem(), a)
  assert.equal(stage.pending(), 1)
  assert.equal(stage.step().payload, '话2')
  assert.equal(stage.step(), null, '空了：没有新事件')
  assert.equal(stage.currentItem(), null)
})

test('自动化永远不上舞台：哪怕它先到、哪怕只有它，step 也不返回它；它在自己的通道里等着', () => {
  const { stage } = rig()
  for (let i = 0; i < 50; i++) stage.push(human(i, 'automation'))
  assert.equal(stage.step(), null, '只有自动化：舞台是空的')
  assert.equal(stage.pending(), 0)
  assert.equal(stage.lane('automation').length, 50)
  stage.push(human(99))                                   // 真人在 50 件自动化之后才来
  const got = stage.step()
  assert.equal(got.payload, '话99', '真人不会被排到自动化后面')
  assert.equal(stage.step(), null)
})

test('自动化占不满舞台：自动化每秒刷一条，真人说话照样立刻轮到；自己的念头也轮得到', () => {
  const { clk, stage } = rig()
  const order = []
  for (let i = 0; i < 30; i++) {
    stage.push(human(i, 'automation'))
    if (i === 10) { stage.push(human(100)); stage.offer({ key: 'k', label: '不对劲：x', pull: 0.6 }) }   // 真人和自己的念头同时在等
    clk.t += 1000
    const it = stage.step()
    if (it) order.push(it.source === 'human' ? it.payload : it.label)
  }
  assert.deepEqual(order, ['话100', '不对劲：x'], '前 10 秒只有自动化：舞台一直空着；然后真人先、自己的念头后；自动化一件都不在里面')
  assert.equal(stage.lane('automation').length, 30, '自动化一件没少，都在自己的通道里，与真人对话分开')
})

test('来源标错不能冒充真人：不认识的标签（拼错、self、大小写不对）一律按自动化处理并计数', () => {
  const { stage } = rig()
  for (const bad of ['automaton', 'Human', 'HUMAN', 'self', 'robot', 7, {}, true]) stage.push(human(1, bad))
  assert.equal(stage.pending(), 0, '没有一件进了真人通道')
  assert.equal(stage.lane('automation').length, 8)
  assert.equal(stage.snapshot().invalidSource, 8)
  stage.push(human(2))                                    // 没标：真人
  stage.push(human(3, 'human'))
  stage.push(human(4, null)); stage.push(human(5, ''))
  assert.equal(stage.pending(), 4)
  assert.equal(stage.snapshot().invalidSource, 8, '没标 / 标对了不算无效')
  assert.deepEqual(normalizeSource(undefined), { source: 'human', invalid: false })
  assert.deepEqual(normalizeSource('x'), { source: 'automation', invalid: true })
  assert.deepEqual(SOURCES, ['human', 'self', 'automation'])
})

test('自己的念头：没人等着才上台；拉力大的先上；上了台就从候选里拿走（不重复）', () => {
  const { stage } = rig()
  stage.offer({ key: 'a', label: 'A', pull: 0.3 })
  stage.offer({ key: 'b', label: 'B', pull: 0.7 })
  stage.offer({ key: 'c', label: 'C', pull: 0.5 })
  stage.push(human(1))
  assert.equal(stage.step().source, 'human', '有人等着：先他')
  const order = []
  for (let i = 0; i < 4; i++) { const it = stage.step(); if (it) order.push(it.label) }
  assert.deepEqual(order, ['B', 'C', 'A'], '按拉力')
  assert.equal(stage.snapshot().lanes.self, 0)
})

test('真人随时能插进来：自己的念头排着的时候来了一句话，下一步就是真人', () => {
  const { stage } = rig()
  stage.offer({ key: 'a', label: 'A', pull: 0.9 })
  stage.offer({ key: 'b', label: 'B', pull: 0.8 })
  assert.equal(stage.step().label, 'A')
  stage.push(human(1))
  assert.equal(stage.step().payload, '话1')
  assert.equal(stage.step().label, 'B')
})

test('拉力会淡：半衰 selfHalfMin；淡到 minPull 以下就不上台了', () => {
  const { clk, stage } = rig()
  stage.offer({ key: 'a', label: 'A', pull: 0.4 })
  clk.t += STAGE.selfHalfMin * MIN
  const lanes = stage.lane('self')
  assert.ok(Math.abs(lanes[0].pull - 0.2) < 0.01, `一个半衰期后约一半：${lanes[0].pull}`)
  clk.t += STAGE.selfHalfMin * MIN                       // 又一个半衰期：0.1，刚好在门槛
  clk.t += 1 * MIN                                       // 再一会儿：掉到门槛以下
  assert.equal(stage.step(), null, '淡了，没人理它了')
  assert.equal(stage.snapshot().lanes.self, 0, '已清掉')
})

test('越占越腻：上过台的同一件，不应期内再递上来不收；过了不应期又能争', () => {
  const { clk, stage } = rig()
  assert.deepEqual(stage.offer({ key: 'k', label: 'K', pull: 0.8 }), { ok: true })
  assert.equal(stage.step().key, 'k')
  assert.deepEqual(stage.offer({ key: 'k', label: 'K', pull: 0.9 }), { ok: false, reason: 'refractory' }, '刚上过：腻着')
  assert.equal(stage.step(), null)
  clk.t += STAGE.refractoryMin * MIN + 1
  assert.deepEqual(stage.offer({ key: 'k', label: 'K', pull: 0.8 }), { ok: true }, '过了不应期')
  assert.equal(stage.step().key, 'k')
  assert.equal(stage.snapshot().refused.refractory, 1)
})

test('同一件再递上来只留一份、拉力取新的；太弱的不收；乱传的不收也不抛', () => {
  const { stage } = rig()
  stage.offer({ key: 'k', label: 'K', pull: 0.3 })
  stage.offer({ key: 'k', label: 'K', pull: 0.6 })
  assert.equal(stage.lane('self').length, 1)
  assert.equal(stage.lane('self')[0].pull, 0.6)
  assert.deepEqual(stage.offer({ key: 'weak', pull: STAGE.minPull - 0.01 }), { ok: false, reason: 'weak' })
  assert.equal(stage.snapshot().refused.weak, 1)
  for (const bad of [undefined, null, 5, 'str', [], {}, { key: '' }, { key: 'x', pull: NaN }, { key: 'x', pull: 'abc' }, { pull: 0.5 }]) {
    assert.doesNotThrow(() => stage.offer(bad), JSON.stringify(bad))
    assert.doesNotThrow(() => stage.push(bad), `push ${JSON.stringify(bad)}`)
    assert.doesNotThrow(() => stage.interrupt(bad), `interrupt ${JSON.stringify(bad)}`)
  }
  assert.equal(stage.lane('self').length, 1, '乱传的都没进候选')
  stage.offer({ key: 'big', pull: 7 })
  assert.equal(stage.lane('self').find((x) => x.key === 'big').pull, 1, '拉力夹到 1')
})

test('睡着时：只处理真人，自己的念头不上台（也不丢，醒了接着争）', () => {
  const { stage } = rig()
  stage.offer({ key: 'a', label: 'A', pull: 0.8 })
  assert.equal(stage.step({ asleep: true }), null)
  assert.equal(stage.snapshot().lanes.self, 1, '念头还在')
  stage.push(human(1))
  assert.equal(stage.step({ asleep: true }).payload, '话1', '真人睡着也处理')
  assert.equal(stage.step().label, 'A', '醒了才轮到')
})

test('有界、不静默：每条通道满了丢最旧的（自己的念头丢最弱的），并计数', () => {
  const { stage } = rig({ maxHuman: 3, maxAutomation: 3, maxSelf: 3 })
  for (let i = 0; i < 5; i++) { stage.push(human(i)); stage.push(human(i, 'automation')) }
  assert.deepEqual(stage.lane('human').map((x) => x.payload), ['话2', '话3', '话4'], '留最新的')
  assert.deepEqual(stage.lane('automation').map((x) => x.payload), ['话2', '话3', '话4'])
  for (const [k, p] of [['a', 0.5], ['b', 0.9], ['c', 0.3], ['d', 0.7], ['e', 0.2]]) stage.offer({ key: k, pull: p })
  assert.deepEqual(stage.lane('self').map((x) => x.key).sort(), ['a', 'b', 'd'], '留拉力大的')
  const d = stage.snapshot().dropped
  assert.deepEqual(d, { human: 2, self: 2, automation: 2 })
})

test('interrupt：插到真人通道队首；自动化不能借此插队', () => {
  const { stage } = rig()
  stage.push(human(1)); stage.push(human(2))
  stage.interrupt(human(9))
  assert.equal(stage.step().payload, '话9')
  const r = stage.interrupt({ ...human(8), source: 'automation' })
  assert.equal(r.lane, 'automation')
  assert.equal(stage.step().payload, '话1', '没插进真人通道')
  const r2 = stage.interrupt({ ...human(7), source: 'bogus' })
  assert.equal(r2.lane, 'automation')
})

test('快照：各通道几件、各上过几次台、丢了几件、拒了几件；返回的是拷贝', () => {
  const { stage } = rig()
  stage.push(human(1)); stage.push(human(2, 'automation')); stage.offer({ key: 'a', pull: 0.5 })
  const s0 = stage.snapshot()
  assert.deepEqual(s0.lanes, { human: 1, self: 1, automation: 1 })
  assert.equal(s0.current, null)
  stage.step(); stage.step()
  const s1 = stage.snapshot()
  assert.deepEqual(s1.staged, { human: 1, self: 1 })
  assert.equal(s1.current.source, 'self')
  s1.current.label = '被改了'
  assert.notEqual(stage.snapshot().current.label, '被改了')
  const lane = stage.lane('automation'); lane[0].payload = 'x'
  assert.notEqual(stage.lane('automation')[0].payload, 'x')
})

test('性质测试：随机乱序的 push / offer / step / interrupt，几条不变量始终成立', () => {
  for (let seed = 1; seed <= 40; seed++) {
    let s = seed
    const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 }
    const { clk, stage } = rig({ maxHuman: 20, maxAutomation: 20, maxSelf: 6 })
    const seen = new Set()
    let humanIn = 0, humanOut = 0, droppedHuman = 0
    for (let i = 0; i < 400; i++) {
      clk.t += Math.floor(rnd() * 90) * 1000
      const r = rnd()
      if (r < 0.3) { stage.push({ ...human(i), source: rnd() < 0.5 ? 'human' : 'automation', id: `p${i}` }); }
      else if (r < 0.4) { stage.push({ windowId: 'w', payload: 'p', id: `h${i}` }) }
      else if (r < 0.6) stage.offer({ key: `k${Math.floor(rnd() * 8)}`, label: 'L', pull: rnd() })
      else if (r < 0.65) stage.push({ windowId: 'a', payload: 'a', source: 'automation', id: `a${i}` })
      else if (r < 0.7) stage.interrupt({ windowId: 'i', payload: 'p', id: `i${i}` })
      else {
        const before = stage.snapshot().lanes.human
        const it = stage.step({ asleep: rnd() < 0.2 })
        if (it) {
          assert.notEqual(it.source, 'automation', `seed ${seed} 第 ${i} 步：自动化上了舞台`)
          if (it.source === 'human') {
            assert.ok(before > 0, `seed ${seed}：真人通道是空的却返回了真人`)
            humanOut++
            if (it.id) { assert.ok(!seen.has(it.id), `seed ${seed}：${it.id} 被返回了两次`); seen.add(it.id) }
          } else {
            assert.equal(before, 0, `seed ${seed} 第 ${i} 步：真人在等，却让自己的念头上了台`)
          }
        }
      }
      const sn = stage.snapshot()
      assert.ok(sn.lanes.human <= 20 && sn.lanes.automation <= 20 && sn.lanes.self <= 6, `seed ${seed}：通道超过上限`)
      assert.ok(sn.pending === sn.lanes.human)
    }
    void humanIn; void droppedHuman
  }
})
