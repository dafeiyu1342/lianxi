// 同样长的日子，宿主心跳频率不该决定心境能否恢复。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEmotion } from '../emotion/emotion.js'
import { createPsyche } from '../emotion/psyche.js'
import { createSelf } from '../self/self.js'

function replay(seconds) {
  let ms = 0
  const now = () => ms
  const emotion = createEmotion({ now })
  const psyche = createPsyche({ now })
  const self = createSelf({ now, pullMood: emotion.pullMood })
  emotion.loadState({ mood: -0.6 })
  psyche.careAbout('能一起散步', 0.5)
  psyche.habituate('问好', 0.2)
  self.needsStep()
  for (let i = 0; i < 6; i++) self.needContact()
  for (let i = 0; i < 12 * 3600 / seconds; i++) {
    ms += seconds * 1000
    emotion.tick(seconds / 60)
    psyche.step(seconds / 3600)
    self.needsStep()
  }
  return {
    mood: emotion.snapshot().mood,
    care: psyche.state().cares[0].w,
    habit: psyche.state().habit['问好'].n,
    baseline: self.snapshot().needs.find(n => n.key === 'contact').set,
  }
}

test('日常心跳和批量推进都能恢复心境，更新在乎、习惯和需要基准', () => {
  const hourly = replay(3600)
  assert.ok(hourly.mood > -0.6 && hourly.mood < 0)
  assert.ok(hourly.care < 0.575 && hourly.habit < 0.8 && hourly.baseline > 0)
  for (const seconds of [1, 120]) {
    const actual = replay(seconds)
    for (const key of Object.keys(hourly)) {
      assert.ok(Math.abs(actual[key] - hourly[key]) < 0.005, `${seconds}s: ${key}`)
    }
  }
})

test('比平常聊得多可以被察觉，不会自动拉低心境', () => {
  let ms = 0
  const emotion = createEmotion({ now: () => ms })
  const self = createSelf({ now: () => ms, pullMood: emotion.pullMood })
  self.needsStep()
  for (let i = 0; i < 6; i++) self.needContact()
  ms += 3600000
  assert.ok(self.needsStep().contact.off > 0.15)
  assert.equal(emotion.snapshot().mood, 0)
})

test('整夜睡眠不累计需要欠账，醒着仍有感觉', () => {
  let ms = 0
  let strain = 0
  const self = createSelf({ now: () => ms, pullMood: amount => { strain += amount } })
  for (let i = 0; i < 8; i++) self.needContact()
  self.needsStep()
  ms += 8 * 3600000
  self.needsStep({ asleep: true })
  self.needsStep()
  assert.equal(strain, 0)
  ms += 3600000
  self.needsStep()
  assert.ok(strain > 0)
})

test('回忆能唤起悲伤，同一件事不会重复累加到心境', () => {
  const emotion = createEmotion()
  emotion.apply({ 悲: 0.3 })
  const mood = emotion.snapshot().mood
  assert.ok(mood < 0)
  const before = emotion.snapshot().dims.悲
  assert.ok(emotion.reevoke('悲', 0.8) > 0)
  assert.ok(emotion.snapshot().dims.悲 > before)
  assert.equal(emotion.snapshot().mood, mood)
})
