import assert from 'node:assert/strict'
import test from 'node:test'
import { createEmotion, EMOTIONS, MAX_DELTA, NATURE, PENT } from './emotion.js'
import { evaluateExperience } from './experience.js'
import { coreAffect, createPsyche } from './psyche.js'

const close = (a, b, eps = 1e-10) => assert.ok(Math.abs(a - b) < eps, [a, b].join(' vs '))
const impulse = (changes, starting = {}) => {
  const e = createEmotion({ now: () => 1000 })
  e.loadState(starting)
  return e.apply(changes)
}
function* permutations(entries) {
  if (!entries.length) yield []
  for (const [i, first] of entries.entries()) {
    for (const rest of permutations(entries.filter((_, j) => j !== i))) yield [first, ...rest]
  }
}

test('一件事的喜悲、担忧和感激同时结算，全部 24 种键序数值和叙述相同', () => {
  const starting = { dims: { 喜: .24, 忧: .09, 怒: .3 }, mood: -.27 }
  const event = { 喜: .22, 悲: .25, 忧: .25, 感激: .18 }
  const baseline = impulse(event, starting)
  const evaluate = feelings => evaluateExperience({ previous: starting.dims, judged: { feelings } })
  for (const pairs of permutations(Object.entries(event))) {
    const input = Object.fromEntries(pairs)
    assert.deepEqual(impulse(input, starting), baseline)
    assert.deepEqual(evaluate(input), evaluate(event))
  }
  const both = impulse({ 喜: .25, 悲: .25 })
  assert.ok(both.dims.喜 > .2 && both.dims.悲 >= .14)
  assert.ok(both.blends.some(({name}) => name.includes('喜') && name.includes('悲')))
})

test('互相冲淡只作用于已有感受，多个反向输入合计不能冲掉一半以上', () => {
  const v = impulse({ 悲: 1, 忧: 1, 恐: 1 }, { dims: { 喜: .14 } })
  assert.ok(v.dims.喜 >= .07 && v.dims.喜 < .14)
  const all = impulse(Object.fromEntries(EMOTIONS.map(dim => [dim, 1])))
  assert.ok(Object.values(all.gains).every(v => v > 0 && v <= MAX_DELTA))
  assert.ok(Object.values(all.gains).reduce((a,b) => a+b, 0) <= .55 + 1e-10)
  const same = impulse({ 喜: -.25, 悲: 1 }, { dims: { 喜: .7 } })
  assert.ok(.7 - same.dims.喜 <= MAX_DELTA + 1e-9)
})

test('饱和后不再凭空计入增量、心境和反向冲淡', () => {
  const v = impulse({ 喜: .6 }, { dims: { 喜: 1, 悲: .2 }, mood: .2 })
  assert.equal(v.gains.喜 ?? 0,0)
  assert.equal(v.mood,.2)
  assert.equal(v.dims.悲,.2)
  const part = impulse({ 喜: .6 }, { dims: { 喜: .98 } })
  close(part.dims.喜 - .98, part.gains.喜)
})

test('强反应和中等反应可区分，刺激随后先快后慢地退去', () => {
  assert.ok(impulse({ 悲: .8 }).dims.悲 > impulse({ 悲: .3 }).dims.悲)
  const e = createEmotion()
  const a = e.apply({ 悲: .65, 惊: .65 }).dims
  const b = e.tick(20).dims
  const c = e.tick(20).dims
  assert.ok(b.悲/a.悲 < c.悲/b.悲 - .05)
  assert.ok(b.惊/a.惊 < b.悲/a.悲)
  assert.ok(c.悲 > .05 && c.悲 < b.悲)
})

test('微小输入不被两位小数抹除，零时间与非法值不改变状态', () => {
  const e = createEmotion({ now: () => 10 })
  for (let i=0; i<8; i++) e.apply({ 思: .002 })
  assert.ok(e.snapshot().dims.思 > .01)
  const before = e.snapshot()
  for (const n of [NaN, Infinity, 0, -2]) assert.deepEqual(e.tick(n), before)
  for (const d of [null, undefined, { 喜: NaN, 怒: Infinity, 忧: -Infinity, 未知: 8, constructor: 1 }]) {
    e.apply(d)
    assert.deepEqual(e.snapshot(), before)
  }
})

test('心境和慢基线可按相同时间任意分步，压抑与即时反应分摊守恒', () => {
  const at = steps => {
    const e = createEmotion({ now: () => 0 })
    e.loadState({ mood: -.42, drift: .25 })
    const res = e.apply({ 悲: .5, 惊: .4 }, { hold: .6 })
    close(res.gains.悲, res.dims.悲 + e.state().pent.悲)
    assert.ok(e.state().pent.悲 <= res.gains.悲 * PENT.maxHold)
    assert.equal(e.state().pent.惊, undefined)
    for (let i=0; i<steps; i++) e.tick(8*60/steps)
    return e.state()
  }
  const a=at(1), b=at(480)
  close(a.mood,b.mood)
  close(a.drift,b.drift)
  close(a.dims.悲,b.dims.悲)
  close(a.pent.悲,b.pent.悲)
})

test('同主题密集重复变钝，换话题、反向转折和间隔后仍能响应', () => {
  let time=0
  const p=createPsyche({ now: () => time })
  const start=p.habituate('同一件事',.8,1)
  const again=p.habituate('同一件事',.8,1)
  assert.ok(start === 1 && again < start*.6)
  assert.equal(p.habituate('别的话题',.8,1),1)
  assert.ok(p.habituate('同一件事',.8,-1) > again*1.5)
  time += 45*60e3
  assert.ok(p.habituate('同一件事',.8,-1) > again*1.5)
  for (const key of ['constructor','__proto__','toString']) assert.ok(Number.isFinite(p.habituate(key,.5)))
})

test('混合感受名称稳定，核心感受综合全部维度且不因维数增加直接封顶', () => {
  const a=impulse({}, { dims:{ 喜:.2001, 悲:.2 } })
  const b=impulse({}, { dims:{ 喜:.2, 悲:.2001 } })
  assert.deepEqual(a.blends,b.blends)
  const result=coreAffect({dims:{ 喜:.7, 羞愧:.68, 无聊:.63, 悲:.28, 忧:.3, 怒:.26, 内疚:.24 },mood:.1})
  assert.ok(result.valence < 0 && result.arousal >= .5)
  const floor=coreAffect({dims:Object.fromEntries(EMOTIONS.filter(k=>NATURE[k].v<0).map(k=>[k,.8])),mood:0})
  assert.ok(floor.valence < -.2 && floor.valence > -1)
})

test('重复用户情绪不绕过适应，转折仍有反应，习惯不会无限增长', () => {
  let at = 0
  const p = createPsyche({ now: () => at })
  const event = dim => evaluateExperience({
    text: '这件事', psyche: p, judged: { about: '进展', feelings: {}, userFeels: { [dim]: .9 } },
  })
  const first = event('悲')
  at += 60000
  assert.ok(event('悲').gains.悲 < first.gains.悲 * .6)
  const saved = p.state()
  const q = createPsyche({ now: () => at })
  q.loadState(saved)
  at += 1000
  close(q.habituate('进展',.9,-1), p.habituate('进展',.9,-1))
  assert.ok(event('喜').gains.喜 > first.gains.悲)
  assert.deepEqual(p.caresView(),[])
  for (let i = 0; i < 240; i++) p.habituate('主题'+i, .5)
  assert.ok(Object.keys(p.state().habit).length <= 160)
})

test('共存的喜悲不被描述为无事发生，只有担忧时仍可区别紧张和低落', () => {
  assert.equal(coreAffect({dims:{ 喜:.2, 悲:.2 }}).text, '心绪交织')
  assert.equal(coreAffect({dims:{ 恐:.24 }}).text, '紧张、烦躁')
  assert.equal(coreAffect({dims:{ 悲:.24 }}).text, '低落、没劲')
})

test('受控压抑按实际接纳量分配，情绪感染和因果预激活不会再压一次', () => {
  const e = createEmotion()
  const result = evaluateExperience({ text: '合成事件', judged: { feelings:{ 悲:.2, 喜:.12 } },
    suppress: changes => ({ ...changes, 悲:.06 }), respond: e.apply })
  close(e.state().dims.悲 + e.state().pent.悲, result.gains.悲)
  close(e.state().pent.悲, result.gains.悲 * .7)
  assert.ok(e.state().dims.喜 > 0)
  assert.equal(e.state().pent.喜,undefined)
})

test('同样的事重复后，克制不会伪造情绪转折、放大实际表现', () => {
  for (const [name, feelings] of [['怒', { 怒: .22, 喜: .1 }], ['喜', { 怒: .15, 喜: .2 }]]) {
    const psyche = createPsyche({ now: () => 1000 })
    const event = { psyche, judged: { about: '进展', feelings } }
    for (let i = 0; i < 8; i++) evaluateExperience(event)
    const saved = psyche.state()
    const normal = evaluateExperience(event).gains[name]
    psyche.loadState(saved)
    const e = createEmotion()
    evaluateExperience({ ...event, respond: e.apply, suppress: d => ({ ...d, [name]: d[name] * .3 }) })
    assert.ok(e.state().dims[name] > 0 && e.state().dims[name] < normal * .35)
  }
})

test('自己仍在思考时也能听出对方由悲转喜，重启保留这一差别', () => {
  const p = createPsyche({ now: () => 1000 })
  const event = (psyche, dim) => evaluateExperience({ psyche, judged: {
    about: '进展', feelings: { 思: .1 }, userFeels: { [dim]: .9 },
  } })
  const first = event(p, '悲')
  for (let i = 0; i < 7; i++) event(p, '悲')
  const q = createPsyche({ now: () => 1000 })
  q.loadState(JSON.parse(JSON.stringify(p.state())))
  assert.ok(event(p, '悲').applied.悲 < first.applied.悲 * .2)
  const turn = event(q, '喜')
  close(turn.applied.喜, first.applied.悲)
  assert.ok(turn.applied.思 < first.applied.思 * .2)
})

test('只有预感时也按同一主题逐渐适应', () => {
  const psyche = createPsyche({ now: () => 0 })
  const event = () => evaluateExperience({ text: '炉子', markers: [{ feel: '忧' }], psyche })
  assert.ok(event().gains.忧 > event().gains.忧)
})

test('压抑并列时重启不改变流露方向，已饱和的一项不阻塞其他项', () => {
  const a = createEmotion(), b = createEmotion()
  for (const dim of ['忧', '悲']) for (let i = 0; i < 8; i++) a.apply({ [dim]: 1 }, { hold: .7 })
  const saved = a.state()
  assert.equal(saved.pent.忧, saved.pent.悲)
  b.loadState(JSON.parse(JSON.stringify(saved)))
  assert.deepEqual(a.leak(() => 0), b.leak(() => 0))
  b.loadState({ dims: { 怒: 1, 悲: .1 }, pent: { 怒: .8, 悲: .2 } })
  assert.equal(b.leak(() => 0).name, '悲')
})

test('系统时间回拨后，旧时间戳不会令新鲜窗口一直打开', () => {
  let at = 1200000
  const e = createEmotion({ now: () => at })
  e.apply({ 喜: .1 })
  at = 0
  assert.equal(e.snapshot().freshWindowOpen, false)
  assert.equal(e.apply({ 悲: .1 }).freshWindowOpenedAt, 0)
  at += 600000
  assert.equal(e.snapshot().freshWindowOpen, false)
})
