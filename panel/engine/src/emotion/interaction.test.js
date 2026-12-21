import test from 'node:test'
import assert from 'node:assert/strict'
import { interactionProfile } from './interaction.js'
import { createEmotion } from './emotion.js'
import { coreAffect } from './psyche.js'

const kinds = ['pat', 'poke', 'feed']
const sum = ({ delta }) => Object.values(delta).reduce((total, x) => total + x, 0)
const act = (kind, at, history, affect, dims) => interactionProfile(kind, { at, history, affect, dims })

test('中性的首次反应保持原有力度，疲惫或过于激动时三种动作都更轻', () => {
  for (const [kind, baseline] of [['pat', .095], ['poke', .05], ['feed', .095]]) {
    const first = act(kind, 0)
    assert.equal(first.familiarity, 0)
    assert.ok(Math.abs(sum(first) - baseline) < 1e-12)
    const tired = act(kind, 0, null, { energy: .15 })
    assert.match(tired.reason, /困/)
    assert.ok(sum(tired) < .6 * baseline)
    assert.ok(sum(act(kind, 0, null, { arousal: .9 })) < baseline)
  }
})

test('低落偏向感激，悲喜并存仍有安抚。无聊时更意外，紧张时以留意为主', () => {
  for (const kind of ['pat', 'feed']) {
    const first = act(kind, 0)
    for (const p of [act(kind, 0, null, { valence: -.25 }), act(kind, 0, null, { valence: .02 }, { 喜: .25, 悲: .25 })]) {
      assert.ok(p.delta.感激 > first.delta.感激 && p.delta.喜 < first.delta.喜)
      assert.match(p.reason, /低落/)
    }
  }
  const bored = act('poke', 0, null, {}, { 无聊: .5 })
  const guarded = act('poke', 0, null, {}, { 怒: .35, 无聊: .5 })
  assert.ok(bored.delta.惊 > act('poke', 0).delta.惊)
  assert.ok(guarded.delta.思 > 0 && guarded.delta.喜 === 0)
  assert.doesNotMatch(guarded.reason, /新鲜/)
})

test('重复动作衰减，切换部分恢复，间隔足够再来会恢复。密集轮换也会适应', () => {
  for (const [i, kind] of kinds.entries()) {
    const first = act(kind, 0)
    const orig = structuredClone(first.history)
    const repeat = act(kind, 4000, first.history)
    assert.deepEqual(first.history, orig)
    const other = kinds[(i + 1) % kinds.length]
    const switched = act(other, 4000, first.history)
    assert.ok(sum(repeat) < sum(first) * .4)
    assert.ok(sum(switched) > sum(act(other, 0)) * .65 && sum(switched) < sum(act(other, 0)))
    assert.notEqual(repeat.reason, first.reason)
    const rested = act(kind, 30 * 60_000, repeat.history)
    assert.ok(sum(rested) >= sum(first) * .95 && sum(rested) <= sum(first) * 1.15)
  }
  let history
  for (let i = 0; i < 600; i++) {
    const p = act(kinds[i % 3], 4000 * i, history)
    history = p.history
    if (i > 30) assert.ok(sum(p) < .005)
  }
  assert.ok(history.familiarity < .25, '密集轮换不能立刻获得熟悉反馈')
  assert.ok(JSON.stringify(history).length < 200)
})

test('持续一天按冷却上限轮换，熟悉度和残余刺激保持轻微', () => {
  let at = 0, history, last
  const emotion = createEmotion({ now: () => at })
  for (let i = 0; i < 24 * 3600 / 4; i++) {
    at = i * 4000
    const frame = emotion.tick(4 / 60)
    last = act(kinds[i % 3], at, history, coreAffect(frame), frame.dims)
    emotion.apply(last.delta)
    history = last.history
  }
  assert.ok(history.familiarity < .25)
  assert.ok(sum(last) < .0001)
  assert.ok(emotion.snapshot().mood < .15, '持续轮换不应仅靠微弱余量把心境推到很好')
})

test('面板熟悉度由分散的互动积累，长期不见会淡去，熟悉后戳脸更少惊讶', () => {
  const hour = 3600_000
  let history
  for (let i = 0; i < 5; i++) history = act('pat', i * hour, history).history
  const familiar = act('poke', 5 * hour, history)
  assert.match(familiar.reason, /熟悉/)
  assert.ok(familiar.delta.惊 < act('poke', 0).delta.惊)
  assert.ok(sum(act('feed', 5 * hour, history)) > sum(act('feed', 0)))
  const later = act('poke', 24 * 56 * hour, history)
  assert.ok(later.familiarity < .01)
  assert.equal(later.reason, act('poke', 0).reason)
})

test('仅保留有界数值，缺少历史、坏值和时钟回拨不会产生负数、无穷或身份字段', () => {
  assert.throws(() => act('constructor', 0))
  assert.throws(() => act('pat', NaN))
  for (const x of [-1, 0, .5, 1, 100, Infinity, NaN, null, 'BAD']) {
    for (const kind of kinds) {
      const history = { at: 0, familiarity: x, recent: { pat: x, poke: x, feed: x, user: 'PRIVATE' } }
      const p = act(kind, 0, history, { energy: x, arousal: x, valence: x }, { 怒: x, 无聊: x, 忧: x })
      assert.ok(sum(p) > 0 && sum(p) < .12)
      assert.ok(Object.values(p.delta).every(n => Number.isFinite(n) && n >= 0 && n < .09))
      assert.ok(p.history.familiarity >= 0 && p.history.familiarity <= 1)
      assert.ok(Object.values(p.history.recent).every(n => Number.isFinite(n) && n >= 0 && n <= 64))
      assert.deepEqual(Object.keys(p.history.recent), kinds)
      assert.deepEqual(act(kind, -1, history), act(kind, -1))
    }
  }
})
