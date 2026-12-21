import assert from 'node:assert/strict'
import test from 'node:test'
import { createEmotion, NATURE } from '../emotion/emotion.js'
import { createTunnel } from './tunnel.js'
import { reconsolidate, settleIfLight } from './reconsolidate.js'
import { toneOf, toneMatch, tonesOf } from './tone.js'

const HOUR = 3600_000
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + ' vs ' + b)

test('一条经历保存明显的反向感受，普通单一记录和同向记录保持旧结构', () => {
  assert.equal(toneOf({}), null)
  assert.deepEqual(toneOf({ 喜: .23, 感激: .2 }), { name: '喜', value: .23 })
  assert.deepEqual(toneOf({ 喜: .23, 悲: .01 }), { name: '喜', value: .23 })
  const both = { name: '喜', value: .23, other: { name: '悲', value: .21 } }
  for (const event of [{ 喜: .23, 悲: .21, 忧: .09 }, { 忧: .09, 悲: .21, 喜: .23 }]) {
    assert.deepEqual(toneOf(event), both)
  }
  close(toneMatch(both, { dims: { 悲: .19, 喜: .11 } }, () => 1), 1 + .5 * .19)
  close(toneMatch(both, { name: '悲', value: .4 }, () => 1), 1 + .5 * .21)
  close(toneMatch(both, { name: '思', value: .5 }, () => 1), 1)
  const tunnel = createTunnel({ now: () => 0 })
  const n = tunnel.plant('离别时的祝福', { emotion: both })
  both.other.value = .7
  assert.equal(n.emotion.other.value, .21)
  const saved = tunnel.state()
  const next = createTunnel()
  next.loadState(saved)
  assert.deepEqual(next.node(n.id).emotion, n.emotion)
})

test('同一次想起的喜悲线索按一份状态结算，重复命中、遍历顺序均不额外放大', () => {
  const a = { name: '悲', value: .8, k: 1, scale: .7 }
  const b = { name: '喜', value: .7, k: .5, scale: 1 }
  const replay = items => {
    const e = createEmotion({ now: () => 0 })
    e.loadState({ dims: { 忧: .3, 怒: .1 }, mood: .18 })
    const gains = e.reevokeMany(items)
    assert.equal(e.state().mood, .18)
    assert.ok(gains.悲 > 0 && gains.喜 > 0)
    return e.state()
  }
  assert.deepEqual(replay([a, b]), replay([b, a, a, b]))
  const e = createEmotion()
  for (let i = 0; i < 100; i++) e.reevokeMany([a, b])
  assert.ok(e.state().dims.喜 <= .35 && e.state().dims.悲 <= .8)
  assert.equal(e.state().mood, 0)
})

test('短间隔与整段淡化一致，频繁想起不会冻结微弱感受，跨过两个阈值仍能放下', () => {
  function faded(start, step) {
    const t = createTunnel({ now: () => 0 })
    const n = t.plant('暮色', { id: 'a', emotion: start, at: 0 })
    for (let hours = step; hours <= 1440; hours += step) {
      n.lastActive = hours * HOUR
      t.fadeAffect(hours * HOUR, {
        isNegative: key => NATURE[key].v < 0,
        settle: node => settleIfLight(node, NATURE),
      })
    }
    return n
  }
  for (const step of [1, 6, 24, 1440]) {
    assert.equal(faded({ name: '喜', value: .05 }, step).emotion, undefined)
    const m = faded(toneOf({ 悲: .8, 喜: .6 }), step)
    const values = Object.fromEntries(tonesOf(m.emotion).map(t => [t.name, t.value]))
    close(values.喜, .3)
    close(values.悲, .8 * .5 ** (60 / 25))
    const sad = faded({ name: '悲', value: .14 }, step)
    assert.equal(sad.letGo, true)
    assert.equal(sad.emotion, undefined)
  }
})

test('再巩固保留混合经历的另一面，单维旧档不凭空生成第二种感受', () => {
  const n = { emotion: toneOf({ 悲: .5, 喜: .24 }) }
  assert.ok(reconsolidate(n, null, NATURE, HOUR).opened)
  assert.equal(n.emotion.other.name, '喜')
  assert.equal(n.emotion.other.value, .24)
  const old = { emotion: { name: '悲', value: .5 } }
  reconsolidate(old, null, NATURE, HOUR)
  assert.equal(old.emotion.other, undefined)
})
