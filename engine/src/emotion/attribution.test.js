import test from 'node:test'
import assert from 'node:assert/strict'
import { appraiseText } from './appraise.js'
import { evaluateExperience } from './experience.js'
import { createPsyche } from './psyche.js'

test('明确否认道歉不触发道歉反应，真实道歉仍识别', () => {
  for (const text of ['我没说对不起', '我没有道歉', '我说“抱歉”只是引用他的话']) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.equal(judged.about, '', text)
    const result = evaluateExperience({
      text, judged, previous: { 悲: 0.3 }, enabled: true, psyche: createPsyche(),
    })
    assert.doesNotMatch(result.reason, /歉意|道歉/, text)
  }

  const text = '刚才我话重了，对不起'
  const judged = appraiseText(text)
  assert.ok(judged.feelings.感激 > 0)
  assert.equal(judged.about, '收到道歉')
  const result = evaluateExperience({
    text, judged, previous: { 怒: 0.4 }, enabled: true, psyche: createPsyche(),
  })
  assert.match(result.reason, /歉意|余怒/)
})

test('程度词修饰的直接夸奖能被听见，疑问、条件、否定、引文和夸他人不算', () => {
  for (const text of ['你做得太好了，真棒', '干得非常好！', '你干得真好呀', '做得好']) {
    const { feelings } = appraiseText(text)
    assert.ok(feelings.自豪 > 0 && feelings.喜 > 0, text)
  }
  for (const text of [
    '你做得不好', '你做得好不好', '你做得很好吗？', '你做得好？', '你做得好慢',
    '我没说你做得太好了', '如果你做得好，下次再给你', '他干得很好', '我做得好',
    '同事说“你做得太好了”', '“你干得真好”只是引用',
  ]) {
    assert.deepEqual(appraiseText(text).feelings, {}, text)
  }
})

test('第三方转述和归属于他人的引文不算成用户情绪', () => {
  for (const text of [
    '我妈说她好难过',
    '同事说我好害怕',
    '你刚才说“我好难过”',
    '朋友说“我很担心”，这是她的原话',
  ]) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.deepEqual(judged.userFeels, {}, text)
  }
})

test('转述之后的本人感受、本人自述和转折后自述仍保留', () => {
  const cases = [
    ['我妈说她好难过，但我也很难过', '悲'],
    ['朋友说“我很害怕”，我现在也很害怕', '恐'],
    ['我说“我好难过”，现在还是难过', '悲'],
    ['我不难过，但现在真的很难过', '悲'],
  ]
  for (const [text, emotion] of cases) {
    const judged = appraiseText(text)
    assert.ok(judged.feelings[emotion] > 0, text)
    assert.ok(judged.userFeels[emotion] > 0, text)
  }

  const apology = appraiseText('同事来找我，我说对不起')
  assert.ok(apology.feelings.感激 > 0)
  assert.equal(apology.about, '收到道歉')
})

test('只有宿主 judged feelings 时仍可识别真实道歉，不能跨标点借用第三方转述', () => {
  const genuine = evaluateExperience({
    text: '刚才我话重了，对不起',
    judged: { feelings: { 感激: 0.1 } },
    previous: { 怒: 0.3 },
    enabled: true,
    psyche: createPsyche(),
  })
  assert.match(genuine.reason, /歉意|余怒/)

  for (const text of ['同事说我很抱歉。今天天气不错', '朋友说我对不起她。现在开会']) {
    const judged = appraiseText(text)
    assert.equal(judged.about, '', text)
    const result = evaluateExperience({ text, judged, previous: { 悲: 0.3 }, enabled: true })
    assert.doesNotMatch(result.reason, /歉意|道歉/, text)
  }
})

test('普通输入和独立否定不生成情绪或道歉线索', () => {
  for (const text of ['普通天气挺好', '我不难过', '我没有生气']) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.deepEqual(judged.userFeels, {}, text)
    assert.equal(judged.about, '', text)
  }
})

test('区分请求、建议、否认引用和问对方感受，保留明确表白与自述', () => {
  for (const text of [
    '我想你帮我修复脚本',
    '你最好先备份配置',
    '我没说“对不起”',
    '我没说：“对不起”',
    '你不用跟我说对不起',
    '我不想你每次都说对不起',
    '你难过吗？',
    '我问你：你难过吗？',
    '他说：“对不起”',
  ]) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.deepEqual(judged.userFeels, {}, text)
    assert.equal(judged.about, '', text)
  }

  for (const [text, dim] of [
    ['我想你了', '喜'],
    ['你最好了', '自豪'],
    ['我难过得很', '悲'],
    ['对不起，我话重了', '感激'],
  ]) {
    assert.ok(appraiseText(text).feelings[dim] > 0, text)
  }
})
