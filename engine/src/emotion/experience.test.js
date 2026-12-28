// src/emotion/experience.test.js
// 统一情绪评价模块测试：覆盖关闭、显式判定、否决、混合感受（道歉余怒+释然）、
// 工作（成功/失败/混合）、感染×bonding、因果忧合并、在乎/习惯化权重及无原文隐私约束。

import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateExperience } from './experience.js'
import { appraiseText, normalizeJudged } from './appraise.js'
import { createEmotion, NATURE, MAX_DELTA } from './emotion.js'
import { createPsyche } from './psyche.js'

const SENSITIVE_TOKENS = ['小岚', '13800138000', 'secret.env', '王经理', '炉子', '手术', '密码123']

function assertCleanNarrative(res, extras = []) {
  assert.equal(typeof res.expression, 'string')
  assert.equal(typeof res.reason, 'string')
  assert.ok(res.expression.length > 0 && res.expression.length <= 45, `expression 长度应简短：${res.expression}`)
  assert.ok(res.reason.length > 0 && res.reason.length <= 45, `reason 长度应简短：${res.reason}`)
  for (const token of [...SENSITIVE_TOKENS, ...extras]) {
    assert.ok(!res.expression.includes(token), `expression 不得含原文/个人信息「${token}」：${res.expression}`)
    assert.ok(!res.reason.includes(token), `reason 不得含原文/个人信息「${token}」：${res.reason}`)
  }
}

test('关闭（enabled=false）：不动情绪、不感染、不叠加因果忧、不触发 suppress 与 psyche', () => {
  let suppressCalled = 0
  let habituateCalled = 0
  let careAboutCalled = 0
  let contagionCalled = 0
  const psyche = {
    careFor: () => ({ text: '旧事', w: 0.8 }),
    habituate: () => { habituateCalled++; return 1 },
    careAbout: () => { careAboutCalled++ },
    contagion: () => { contagionCalled++; return { 悲: 0.2 } },
  }
  const j = appraiseText('我爱你呀，抱抱')
  const res = evaluateExperience({
    text: '我爱你呀，抱抱，小岚',
    judged: j,
    previous: { 怒: 0.4 },
    enabled: false,
    userFeels: { 悲: 0.8 },
    bonding: 1.5,
    psyche,
    nature: NATURE,
    suppress: (d) => { suppressCalled++; return d },
    markers: [{ feel: '忧', cause: '炉子', effect: '烫' }],
  })
  assert.deepEqual(res.delta, {})
  assert.deepEqual(res.applied, {})
  assert.equal(res.valence, 0)
  assert.equal(res.total, 0)
  assert.equal(res.care, null)
  assert.equal(res.about, j.about)
  assert.equal(suppressCalled, 0)
  assert.equal(habituateCalled, 0)
  assert.equal(careAboutCalled, 0)
  assert.equal(contagionCalled, 0)
  assert.match(res.reason, /关闭/)
  assertCleanNarrative(res, ['我爱你', '抱抱'])
})

test('显式判定（judged）：优先采用模型判定，不让规则替它加戏；空对象表示无感受', () => {
  const psyche = createPsyche()
  const emptyJudged = normalizeJudged({ feelings: {}, about: '只是随口一说' })
  const rEmpty = evaluateExperience({
    text: '我爱你呀，抱抱，部署成功测试通过',
    judged: emptyJudged,
    work: true,
    enabled: true,
    psyche,
    nature: NATURE,
  })
  assert.deepEqual(rEmpty.delta, {})
  assert.deepEqual(rEmpty.applied, {})
  assert.equal(rEmpty.total, 0)
  assert.equal(rEmpty.valence, 0)
  assert.equal(rEmpty.care, null)
  assert.equal(rEmpty.about, '只是随口一说')
  assert.deepEqual(psyche.caresView(), [])
  assertCleanNarrative(rEmpty, ['只是随口一说', '部署成功'])

  const explicit = normalizeJudged({ feelings: { 惊: 0.35 }, about: '突然问起旧事' })
  const rExp = evaluateExperience({
    text: '嗯',
    judged: explicit,
    enabled: true,
    psyche,
    nature: NATURE,
  })
  assert.deepEqual(rExp.delta, { 惊: 0.35 })
  assert.deepEqual(rExp.applied, { 惊: 0.35 })
  assert.equal(rExp.total, 0.35)
  assert.equal(rExp.about, '突然问起旧事')
  assert.equal(psyche.caresView()[0].text, '突然问起旧事')
  assertCleanNarrative(rExp, ['突然问起旧事'])
})

test('否决与压抑（suppress）：返回压抑后 delta，重算 valence/total/applied，空 delta 不调用 suppress', () => {
  let calls = 0
  const psycheA = createPsyche()
  const psycheB = createPsyche()
  const j = appraiseText('我爱你呀，抱抱')

  const normal = evaluateExperience({
    text: '我爱你呀，抱抱',
    judged: j,
    enabled: true,
    psyche: psycheA,
    nature: NATURE,
  })
  const vetoed = evaluateExperience({
    text: '我爱你呀，抱抱',
    judged: j,
    enabled: true,
    psyche: psycheB,
    nature: NATURE,
    suppress: (d) => {
      calls++
      return { ...d, 喜: Number((d.喜 * 0.3).toFixed(4)) }
    },
  })
  assert.equal(calls, 1)
  assert.equal(vetoed.delta.喜, Number((normal.delta.喜 * 0.3).toFixed(4)))
  assert.equal(vetoed.delta.感激, normal.delta.感激)
  assert.ok(vetoed.total < normal.total)
  assert.ok(vetoed.valence < normal.valence)
  assert.ok(vetoed.applied.喜 < normal.applied.喜)
  assert.match(vetoed.reason, /克制/)
  assert.match(vetoed.expression, /克制/)
  assertCleanNarrative(vetoed, ['我爱你'])

  // 空 delta 不应调用 suppress（不白耗意志力）
  let emptyCalls = 0
  evaluateExperience({
    text: '今天天气不错',
    judged: appraiseText('今天天气不错'),
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
    suppress: (d) => { emptyCalls++; return d },
  })
  assert.equal(emptyCalls, 0)
})

test('模型缺少主题时复用本轮规则判读，否认、转述、道歉和独立调用仍一致', () => {
  for (const text of ['对不起，刚才我话重了', '我没说对不起', '她说，对不起。', '我好难过']) {
    const args = { text, judged: normalizeJudged({ feelings: { 忧: .1 } }), previous: { 怒: .4 } }
    const local = appraiseText(text)
    let reads = 0
    const reading = { ...local, get about() { reads++; return local.about } }
    assert.deepEqual(evaluateExperience({ ...args, reading }), evaluateExperience(args))
    assert.equal(reads, 1)
    const withTopic = { ...args, judged: { ...args.judged, about: '其他事情' } }
    assert.deepEqual(evaluateExperience({ ...withTopic, reading }), evaluateExperience(withTopic))
    assert.equal(reads, 1)
  }
})

test('混合感受：道歉后余怒和释然共存，委屈与缓和共存，且单次正负共存均自然表达', () => {
  // 1. 真实 emotion 先有怒，再收到道歉（含个人信息原文），验证余怒与释然共存
  const emotion = createEmotion()
  emotion.apply({ 怒: 0.25 })
  emotion.apply({ 怒: 0.25 })
  const prevAngry = emotion.snapshot().dims
  assert.ok(prevAngry.怒 >= 0.4)

  const apologyText = '小岚刚才我话重了，对不起，13800138000'
  const res = evaluateExperience({
    text: apologyText,
    judged: appraiseText(apologyText),
    previous: prevAngry,
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.ok(res.delta.感激 > 0 && res.delta.喜 > 0)
  assert.ok(res.applied.感激 > 0 && res.applied.喜 > 0)
  assert.match(res.reason, /歉意|余怒/)
  assert.match(res.expression, /余怒.*释然|缓和/)
  assertCleanNarrative(res, ['话重了', '对不起'])

  const after = emotion.apply(res.applied)
  assert.ok(after.dims.怒 > 0.2, `道歉后余怒仍在：${after.dims.怒}`)
  assert.ok(after.dims.感激 > 0 || after.dims.喜 > 0, '同时有释然/正向感受')

  // 2. 委屈（悲）后收到道歉
  const resSad = evaluateExperience({
    text: '抱歉，是我不对',
    judged: appraiseText('抱歉，是我不对'),
    previous: { 悲: 0.45 },
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.match(resSad.reason, /委屈|歉意/)
  assert.match(resSad.expression, /委屈|释然|缓和/)
  assertCleanNarrative(resSad, ['抱歉', '是我不对'])

  // 3. 单次正负混合（模型显式判定）
  const resMixed = evaluateExperience({
    text: '项目拿到名额了，但王经理还要加需求',
    judged: normalizeJudged({ feelings: { 喜: 0.22, 忧: 0.2 }, about: '项目变更' }),
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.ok(resMixed.applied.喜 > 0 && resMixed.applied.忧 > 0)
  assert.match(resMixed.reason, /复杂|同时/)
  assert.match(resMixed.expression, /复杂|并存|克制/)
  assertCleanNarrative(resMixed, ['项目变更', '加需求'])
})

test('工作语境（work=true）：区分工作成功、工作失败、否定防误判与克制表达', () => {
  // 工作成功
  const okText = '修改 secret.env 配置后部署成功，全部测试通过'
  const okRes = evaluateExperience({
    text: okText,
    judged: appraiseText(okText),
    work: true,
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.ok(okRes.delta.自豪 > 0)
  assert.ok(okRes.valence > 0)
  assert.ok(okRes.applied.自豪 > 0)
  assert.match(okRes.reason, /顺利/)
  assert.match(okRes.expression, /务实|欣慰|踏实/)
  assertCleanNarrative(okRes, ['部署成功', '测试通过'])

  // 工作失败
  const failText = '王经理给的脚本执行失败，直接报错回滚了'
  const failRes = evaluateExperience({
    text: failText,
    judged: appraiseText(failText),
    work: true,
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.ok(failRes.delta.忧 > 0 && failRes.delta.思 > 0)
  assert.ok(failRes.valence < 0)
  assert.match(failRes.reason, /挫折|受阻|发紧/)
  assert.match(failRes.expression, /克制|定位/)
  assertCleanNarrative(failRes, ['脚本', '报错', '回滚'])

  // 表白、安慰、请求和提问都可能出现在工作中。不能据此宣布工作成败。
  for (const text of ['谢谢你，辛苦了', '我很难过', '我想你了', '对不起，刚才我话重了', '我又高兴又难过']) {
    const result = evaluateExperience({ text, work: true })
    assert.ok(Object.keys(result.applied).length > 0, text)
    assert.doesNotMatch(result.reason, /工作|顺利|挫折|受阻/, text)
  }
  for (const text of ['请修复配置', '完成了吗', '通过接口查询一下', '如果失败就重试', '看一下是否报错']) {
    const result = evaluateExperience({ text, work: true })
    assert.equal(result.total, 0, text)
    assert.doesNotMatch(result.reason, /顺利|挫折|受阻/, text)
  }
  assert.match(evaluateExperience({ text: '有结果了吗？', previous: { 忧: 0.25 }, work: true }).reason, /余韵/)
  assert.match(evaluateExperience({ text: '测试通过，但部署失败', work: true }).reason, /喜忧参半/)
  assert.match(evaluateExperience({ text: '部署失败，谢谢你一直帮忙', work: true }).reason, /受阻|挫折/)

  // 否定成功 → 失败
  const negOk = evaluateExperience({
    text: '这次回归未通过',
    judged: appraiseText('这次回归未通过'),
    work: true,
    enabled: true,
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.ok(negOk.delta.忧 > 0)
  assert.ok(negOk.valence < 0)
  assertCleanNarrative(negOk, ['回归未通过'])

  // 否定失败 + 成功 → 成功
  const fixed = evaluateExperience({
    text: '不再报错了，已经通过',
    judged: appraiseText('不再报错了，已经通过'),
    work: true,
    enabled: true,
    previous: { 忧: 0.35 },
    psyche: createPsyche(),
    nature: NATURE,
  })
  assert.ok(fixed.valence > 0)
  assert.match(fixed.reason, /顺利|缓和/)
  assertCleanNarrative(fixed, ['不再报错'])
})

test('感染、bonding、因果忧、在乎与习惯化：合并进单一 applied，保留现有权重，单次封顶留给 feel', () => {
  const psyche = createPsyche()
  for (let i = 0; i < 10; i++) psyche.meet(Date.UTC(2026, 11, 1 + i))
  // 先建立一条高权重在乎（对同一件事动情）
  psyche.careAbout('炉子烫', 0.8, -0.8)
  const expectedCare = psyche.careFor('炉子烫')
  assert.ok(expectedCare && expectedCare.w > 0.5)

  // 用独立 psyche2 算出原公式预期值，严格对齐 brain.reactTo + contagion + markers
  const psyche2 = createPsyche()
  psyche2.loadState(psyche.state())
  const baseDelta = { 恐: 0.3, 忧: 0.2 }
  const expectedCare2 = psyche2.careFor('炉子烫')
  const k = (0.5 + expectedCare2.w) * psyche2.habituate(expectedCare2.text, 0.3)
  const explicitUserFeels = { 忧: 0.8, 悲: 0.5 }
  const bonding = 1.4
  const expectedContagion = psyche2.contagion(explicitUserFeels)

  const res = evaluateExperience({
    text: '我又怕炉子烫着，真担心',
    judged: normalizeJudged({ feelings: baseDelta, userFeels: { 喜: 0.9 }, about: '炉子烫' }),
    enabled: true,
    userFeels: explicitUserFeels, // 显式 userFeels 优先于 judged.userFeels
    bonding,
    psyche,
    nature: NATURE,
    markers: [
      { feel: '忧', cause: '炉子', effect: '烫' },
      { feel: '喜', cause: '热茶', effect: '暖' }, // 非忧 marker 走多巴胺，不进 applied
      { feel: '忧', cause: '熬夜', effect: '头疼' },
    ],
  })

  const expectFear = Math.round(baseDelta.恐 * k * 10000) / 10000
  const expectWorry = Math.round((baseDelta.忧 * k + expectedContagion.忧 * bonding + 0.05 * 2) * 10000) / 10000
  const expectSad = Math.round((expectedContagion.悲 * bonding) * 10000) / 10000

  assert.equal(res.care.text, expectedCare.text)
  assert.deepEqual(res.delta, baseDelta)
  assert.ok(Math.abs(res.applied.恐 - expectFear) < 1e-4, `恐=${res.applied.恐} vs ${expectFear}`)
  assert.ok(Math.abs(res.applied.忧 - expectWorry) < 1e-4, `忧=${res.applied.忧} vs ${expectWorry}`)
  assert.ok(Math.abs(res.applied.悲 - expectSad) < 1e-4, `悲=${res.applied.悲} vs ${expectSad}`)
  assert.equal(res.applied.喜, undefined, '显式 userFeels 优先，且喜 marker 不进 applied')
  assert.ok(res.applied.忧 > MAX_DELTA, `applied 保留合并原值不做封顶（${res.applied.忧} > ${MAX_DELTA}），封顶由 feel 做`)
  assertCleanNarrative(res, ['炉子烫', '热茶', '熬夜'])

  // 纯感染（自身 delta 为空）也能生成自然表达且不写入 careAbout
  const purePsyche = createPsyche()
  const onlyContagion = evaluateExperience({
    text: '嗯',
    judged: normalizeJudged({ feelings: {} }),
    userFeels: { 悲: 0.7 },
    bonding: 1.2,
    psyche: purePsyche,
    nature: NATURE,
  })
  assert.deepEqual(onlyContagion.delta, {})
  assert.equal(onlyContagion.total, 0)
  assert.equal(onlyContagion.care, null)
  assert.deepEqual(purePsyche.caresView(), [])
  assert.ok(onlyContagion.applied.悲 > 0)
  assert.match(onlyContagion.reason, /对方|牵挂/)
  assertCleanNarrative(onlyContagion)
})
