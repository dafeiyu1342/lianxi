// src/core/bedtime.test.js
// 道晚安检测：宁可漏判，不误判。

import test from 'node:test'
import assert from 'node:assert/strict'
import { detectBedtime } from './bedtime.js'
import { isContactRequest } from './outreach.js'

test('明确的道晚安 → 该睡', () => {
  for (const s of ['晚安', '晚安啦', '我去睡了', '我先睡了', '去睡了', '睡觉了', '睡了', '要睡了', '先睡了，明天见', '睡觉']) {
    assert.ok(detectBedtime(s), `「${s}」该触发入睡`)
  }
})

test('提「睡」但不是现在要睡 → 不睡', () => {
  for (const s of ['我昨晚没睡好', '昨晚没睡', '还没睡', '睡不着', '不想睡', '别睡了', '睡不好', '我睡醒了', '不困', '昨天睡到很晚']) {
    assert.equal(detectBedtime(s), false, `「${s}」不该触发`)
  }
})

test('问句 → 不睡（是关心，不是道晚安）', () => {
  for (const s of ['睡了吗', '怎么还不睡', '你不睡吗？', '晚安了吗']) {
    assert.equal(detectBedtime(s), false, `「${s}」不该触发`)
  }
})

test('未来睡眠约定仍可登记，不是现在入睡', () => {
  for (const s of ['今晚十点提醒我睡觉','提醒我明天22:00睡觉','半小时后通知我去睡觉']) {
    assert.ok(isContactRequest(s),s)
    assert.equal(detectBedtime(s),false,s)
  }
})

test('否定、以后才睡、转述和讨论不会触发即时晚安', () => {
  for (const s of ['现在不要睡觉','我不是要睡了','别去睡了','我还不打算睡觉','先别说晚安',
    '取消今晚十点睡觉的提醒','等会儿我去睡了','明天要睡个懒觉','我十点再睡觉',
    '妹妹已经睡了','他说，晚安','“我去睡了”','晚安怎么翻译','睡觉有益健康','晚安，但我还要工作']) {
    assert.equal(detectBedtime(s),false,s)
  }
  for (const s of ['我先去睡了，晚安。','鲢汐，晚安啦！','我要睡觉了，明天见','晚安，做个好梦']) {
    assert.ok(detectBedtime(s),s)
  }
})

test('太长的句子 → 不睡（不是单纯道晚安）', () => {
  assert.equal(detectBedtime('晚安，今天工作辛苦了一整天，早点休息，明天还要早起开会，别忘了带电脑'), false)
})

test('空 / 无关 → 不睡', () => {
  for (const s of ['', '在吗', '今天天气怎么样', '   ', '我困了', '明天见', '好梦', '早点休息']) {
    assert.equal(detectBedtime(s), false)
  }
})
