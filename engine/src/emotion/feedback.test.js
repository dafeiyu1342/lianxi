import assert from 'node:assert/strict'
import test from 'node:test'
import { createNeurochem, CHEM_NAMES } from './neurochem.js'
import { AROUSAL, NATURE } from './emotion.js'

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + ' vs ' + b)
const names = Object.keys(CHEM_NAMES)

test('事件重复消耗同向响应，反向有效，静置后再次敏感', () => {
  for (const name of names) {
    const n = createNeurochem()
    const first = n.pulse(name, .09)
    for (let i = 0; i < 16; i++) n.pulse(name, .09)
    const last = n.pulse(name, .09)
    assert.ok(first > 0 && last < first * .1, name)
    assert.ok(n.level(name) < 1 && n.pulse(name, -.09) < -.04, name)
    n.tick(30 * 24 * 60)
    assert.ok(n.pulse(name, .09) > first * .85, name)
  }
})

test('固定压力下六通道及受体按时间共同变化，分秒心跳、整段推进和中间保存一致', () => {
  function advance(steps, asleep) {
    const n = createNeurochem()
    for (const name of names) n.pulse(name, name === 'ht' ? -.25 : .15)
    for (let i = 0; i < steps; i++) {
      n.tick(60 / steps, { pressure: 1.5, asleep })
      if (i === steps / 2) n.loadState(JSON.parse(JSON.stringify(n.state())))
    }
    return n.state()
  }
  for (const asleep of [false, true]) {
    const a = advance(1, asleep), b = advance(3600, asleep)
    for (const key of ['transmitters', 'hormones', 'tones', 'levels']) {
      for (const name of Object.keys(a[key])) near(a[key][name], b[key][name])
    }
    for (const side of ['up', 'down']) for (const name of names) {
      near(a.fatigue[side][name] || 0, b.fatigue[side][name] || 0)
    }
  }
  assert.ok(advance(1, false).hormones.cortisol > advance(1, true).hormones.cortisol)
})

test('同一事件的感受合并不取决于输入顺序，普通接触不会把联结推满', () => {
  const n = createNeurochem(), m = createNeurochem()
  const event = { 怒: .6, 悲: .9, 喜: .7, 恐: .6, 感激: .8 }
  n.fromFeelings(event, NATURE, AROUSAL, { contact: true })
  m.fromFeelings(Object.fromEntries(Object.entries(event).reverse()), NATURE, AROUSAL, { contact: true })
  assert.deepEqual(m.state(), n.state())
  assert.ok(n.level('cortisol') > .2 && n.level('oxytocin') > .3)
  const calm = createNeurochem()
  for (let i = 0; i < 80; i++) {
    calm.fromFeelings({}, NATURE, AROUSAL, { contact: true })
    calm.tick(1)
  }
  assert.ok(calm.level('oxytocin') > .3 && calm.level('oxytocin') < .6)
  assert.equal(calm.level('ne'), .5)
  assert.equal(calm.effects().stress, 0)
})

test('相同浓度下，真正休息过与刚连续响应后的下一次增量不同，旧存档仍可加载', () => {
  const a = createNeurochem(), b = createNeurochem(), legacy = createNeurochem()
  for (const k of ['ne','oxytocin','da','ht']) a.pulse(k,.1)
  const json = JSON.stringify(a.state())
  b.loadState(JSON.parse(json))
  assert.equal(JSON.stringify(b.state()), json)
  assert.equal(a.snapshot().fatigue, undefined)
  legacy.loadState(a.snapshot())
  const recent = a.pulse('ne', .15)
  near(recent, b.pulse('ne', .15))
  assert.ok(legacy.pulse('ne', .15) > recent)
  assert.deepEqual(a.state(), b.state())
  const saved = b.state()
  saved.fatigue.up.ne = 1
  assert.notEqual(b.state().fatigue.up.ne, 1)
})

test('非法时长、未知通道和非有限输入不污染状态', () => {
  const n = createNeurochem()
  n.pulse('ach', .1)
  const before = n.state()
  for (const t of [-2, 0, NaN, Infinity]) n.tick(t, { pressure: 1 })
  for (const k of ['constructor','__proto__','toString','x']) {
    n.pulse(k, .1)
    n.bump(k, .1)
    n.apply({ [k]: .25 })
  }
  n.apply({ ht: Infinity, ne: NaN, da: -Infinity })
  n.apply(null)
  n.pulse('cortisol', NaN)
  assert.deepEqual(n.state(), before)
  n.tick(1e10, { asleep: true })
  for (const k of names) near(n.level(k), CHEM_NAMES[k].base)
})
