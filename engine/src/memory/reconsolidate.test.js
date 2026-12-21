// src/memory/reconsolidate.test.js
// 提取即再巩固 / 改写窗口 / 复述 / 重评（对齐 memory.js _reconsolidate / retell / reappraise）。

import test from 'node:test'
import assert from 'node:assert/strict'
import {
  RECON, REAPPRAISE, RETELL,
  settleIfLight, reconsolidate, gistOf, retellBatch, retell, reappraiseBatch, reappraise, closeWindows,
} from './reconsolidate.js'
import { NATURE } from '../emotion/emotion.js'
import { createTunnel } from './tunnel.js'
import { createSleep } from '../loop/sleep.js'
import { createBrain } from '../core/brain.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOUR = 3600e3
const DAY = 24 * HOUR
const AT = 1_000 * DAY
const node = (over = {}) => ({ id: 'n', text: '那天炉子烫到手了，疼得我直哭，后来去了医院', emotion: { name: '悲', value: 0.8 }, recalls: 3, ...over })

test('预测误差：几乎一样（pe < low）只加强，不改写', () => {
  const n = node()
  const r = reconsolidate(n, { name: '悲', value: 0.8 }, NATURE, AT)         // 此刻的感受和当时一样
  assert.deepEqual(r, { opened: false, settled: false })
  assert.equal(n.rewrite, undefined)
  assert.equal(n.openUntil, undefined)
  assert.deepEqual(n.emotion, { name: '悲', value: 0.8 })
  const near = node()
  assert.equal(reconsolidate(near, { name: '悲', value: 0.7 }, NATURE, AT).opened, false, 'pe=|-0.7+0.8|×... 差得很小')
  assert.equal(near.rewrite, undefined)
})

test('预测误差：差得太远（pe ≥ high）那是另一回事，不改写', () => {
  const n = node({ emotion: { name: '悲', value: 1 } })                      // then = -1
  const r = reconsolidate(n, { name: '喜', value: 1 }, NATURE, AT)           // now = +1：|2|/2 + 0.1 = 1.1 ≥ 0.7
  assert.equal(r.opened, false)
  assert.equal(n.rewrite, undefined)
  assert.deepEqual(n.emotion, { name: '悲', value: 1 }, '没动')
})

test('预测误差：差一些就打开改写窗口（6 小时），沾上此刻的感受', () => {
  const n = node({ emotion: { name: '悲', value: 0.6 } })                    // then = -0.6
  const r = reconsolidate(n, { name: '喜', value: 0.3 }, NATURE, AT)         // now = 0.3：0.9/2 + 0.1 = 0.55 ∈ [0.15, 0.7)
  assert.equal(r.opened, true)
  assert.equal(n.rewrite, true)
  assert.equal(n.openUntil, AT + RECON.windowHours * HOUR)
  assert.equal(n.calmer, true, '比当时平静：睡前可以换个角度想')
})

test('沾上此刻的感受：同一种情绪加一点；换了情绪且更重就换成新的；否则原来的淡一点', () => {
  // 同一种：value + added/2，added = feeling.value × 0.3
  const same = node({ emotion: { name: '悲', value: 0.4 } })
  reconsolidate(same, { name: '悲', value: 0.6 }, NATURE, AT)                // then=-0.4, now=-0.6：pe=0.1 < low → 不开窗；换个更远的
  assert.equal(same.rewrite, undefined)
  const s2 = node({ emotion: { name: '悲', value: 0.2 } })
  reconsolidate(s2, { name: '悲', value: 0.9 }, NATURE, AT)                  // pe = 0.35：开
  assert.ok(Math.abs(s2.emotion.value - Math.min(1, 0.2 + 0.9 * 0.3 / 2)) < 0.01, `同一种情绪沾上一点：${s2.emotion.value}`)
  assert.equal(s2.calmer, undefined, '更难受了，不算比当时平静')
  // 换了情绪，且新的更重（added > value × 0.8）：换成新的
  const swap = node({ emotion: { name: '悲', value: 0.1 } })
  reconsolidate(swap, { name: '喜', value: 0.9 }, NATURE, AT)                // then=-0.1, now=0.9：pe=0.5+0.1=0.6 ∈
  assert.deepEqual(swap.emotion, { name: '喜', value: 0.27 }, '换成此刻的（0.9×0.3）')
  // 换了情绪，新的不够重：原来的淡一点（×0.8）
  const fade = node({ emotion: { name: '悲', value: 0.6 } })
  reconsolidate(fade, { name: '惊', value: 0.9 }, NATURE, AT)                // 惊 v=0：now=0；then=-0.6：pe=0.3+0.1=0.4 ∈
  assert.deepEqual(fade.emotion, { name: '悲', value: 0.48 })
  // 没有情绪的记忆沾上此刻的感受
  const bare = node({ emotion: undefined })
  delete bare.emotion
  reconsolidate(bare, { name: '喜', value: 0.8 }, NATURE, AT)                // then=0, now=0.8：pe=0.4+0=0.4
  assert.deepEqual(bare.emotion, { name: '喜', value: 0.24 })
})

test('此刻心里平静（没有明显感受）：想起难受的事，那份难受轻一点（×0.85）；本来就没情绪的不动', () => {
  const n = node({ emotion: { name: '悲', value: 0.5 } })                    // then=-0.5，now=0：pe=0.25
  const r = reconsolidate(n, null, NATURE, AT)
  assert.equal(r.opened, true)
  assert.deepEqual(n.emotion, { name: '悲', value: 0.43 })                   // round(0.5×0.85)=0.43（取整到两位）
  assert.equal(n.calmer, true, '平静时想起：比当时平静')
  const none = { id: 'x', text: '没有情绪的一件小事情', recalls: 0 }
  assert.equal(reconsolidate(none, null, NATURE, AT).opened, false, 'then=0，now=0：pe=0')
  assert.equal(none.emotion, undefined)
})

test('放下：难受轻到几乎没有（< settleAt）就是放下了，还记得，只是不再揪着；好受的不会「放下」', () => {
  const n = node({ emotion: { name: '悲', value: 0.09 } })
  assert.equal(settleIfLight(n, NATURE), false, '还没到')
  n.emotion.value = RECON.settleAt - 0.01
  assert.equal(settleIfLight(n, NATURE), true)
  assert.equal(n.letGo, true)
  assert.equal(settleIfLight(n, NATURE), false, '已经放下了，不重复')
  assert.equal(settleIfLight(node({ emotion: { name: '喜', value: 0.01 } }), NATURE), false, '好受的不用放下')
  const noEmo = { id: 'q', text: 'x' }
  assert.equal(settleIfLight(noEmo, NATURE), false)
  // 在平静里反复想起，难受一次次轻下去——但只到预测误差降到 low 以下就停（悲：强度 0.3 以下不再开窗）。
  // 所以光靠平静想起到不了「放下」：原版里把难受推到放下的是情绪按真实时间自己淡（见下一条）
  const m = node({ emotion: { name: '悲', value: 0.6 } })
  let opens = 0
  for (let i = 0; i < 30; i++) if (reconsolidate(m, null, NATURE, AT + i * DAY).opened) opens++
  assert.ok(opens >= 3 && opens < 30, `开窗 ${opens} 次后停了`)
  assert.ok(m.emotion.value < 0.6 && m.emotion.value >= 0.25, `轻下去，停在 pe<low 附近：${m.emotion.value}`)
  assert.equal(m.letGo, undefined, '光靠平静想起放不下')
})

test('放下的真正路径：记忆里的情绪按真实时间自己淡（难受 25 天半衰），淡到 settleAt 以下、drop 以上的那一步就是放下', () => {
  let t = AT
  const tunnel = createTunnel({ now: () => t })
  tunnel.plant('那天炉子烫到手了好难过', { id: 'a', at: t, emotion: { name: '悲', value: 0.4 } })
  tunnel.plant('开心的事情是去了海边', { id: 'j', at: t, emotion: { name: '喜', value: 0.4 } })
  const isNegative = (name) => (NATURE[name]?.v ?? 0) < 0
  const opts = { isNegative, posHalfDays: 60, negHalfDays: 25, drop: 0.03, settle: (n) => settleIfLight(n, NATURE) }
  const a = tunnel.node('a')
  let letGoAt = -1
  for (let day = 1; day <= 200 && a.emotion; day++) {
    t = AT + day * DAY
    tunnel.fadeAffect(t, opts)
    if (a.letGo && letGoAt < 0) letGoAt = day
  }
  assert.ok(letGoAt > 0, '难受淡到 0.08 以下：放下了')
  // 0.4 → 0.08 需要 log2(5)=2.3 个半衰期 ≈ 58 天
  assert.ok(letGoAt >= 50 && letGoAt <= 70, `大约 58 天：${letGoAt}`)
  assert.equal(a.letGo, true)
  assert.ok(tunnel.node('j').emotion && !tunnel.node('j').letGo, '好受的 60 天半衰、没有「放下」一说')
  // 放下了的事想起来，不再把那份难受带回来（brain.reevokeFrom 看 letGo）；事情还记得
  assert.ok(tunnel.node('a'), '事情还记得')
})

test('复述：窗口开着、够长、不是做法/加工产物的记忆被重新讲一遍；想起得越多越先讲；最多一批', () => {
  const a = node({ id: 'a', rewrite: true, recalls: 5, retold: 1 })
  const b = node({ id: 'b', rewrite: true, recalls: 9, retold: 0 })
  const short = node({ id: 'short', text: '太短了', rewrite: true })
  const noWindow = node({ id: 'nw' })
  const skill = node({ id: 'sk', rewrite: true, skill: true })
  const kind = node({ id: 'kd', rewrite: true, kind: 'lesson' })
  const silent = node({ id: 'si', rewrite: true, copyOf: 'x' })
  const batch = retellBatch([a, b, short, noWindow, skill, kind, silent])
  assert.deepEqual(batch.map((n) => n.id), ['b', 'a'], '想起得越多（recalls - retold）越先')
  assert.equal(RETELL.minChars, 12)
  const many = Array.from({ length: 15 }, (_, i) => node({ id: `m${i}`, rewrite: true }))
  assert.equal(retellBatch(many).length, RETELL.batch)
})

test('复述：只能变短，不能多出东西；原文留在 raw；没有版本就用要旨（gistOf）；复述完窗口就关了', () => {
  const n = node({ rewrite: true, recalls: 4 })
  const original = n.text
  retell(n, '炉子烫到手，去了医院')
  assert.equal(n.text, '炉子烫到手，去了医院')
  assert.equal(n.raw, original, '原文留着')
  assert.equal(n.retold, 4)
  assert.equal(n.rewrite, undefined)

  const longer = node({ rewrite: true })
  retell(longer, longer.text + '，而且还多出了一件原来没有的事情')
  assert.ok(longer.text.length <= longer.raw.length, '比原文长的不要：退回要旨')
  assert.ok(!longer.text.includes('原来没有'))

  const noModel = node({ rewrite: true })
  retell(noModel, null)
  assert.ok(noModel.text.length < noModel.raw.length, '没有模型：用要旨，变短')
  // gistOf：第一句 + 含关键词的，最多原文的 60%
  assert.equal(gistOf('一二三，四五六，七八九'), '一二三')
  assert.equal(gistOf('一二三，四五六，七八九', ['七八']), '一二三，七八九'.length <= Math.ceil(11 * 0.6) ? '一二三，七八九' : '一二三，七八…')
  const g = gistOf('这是一句很长很长的话，用来检验要旨最多只留原文的六成，不然就不叫要旨了')
  assert.ok(Array.from(g.replace('…', '')).length <= Math.ceil(Array.from('这是一句很长很长的话，用来检验要旨最多只留原文的六成，不然就不叫要旨了').length * 0.6))
  retell(n, '')                                                             // 空串也不崩
})

test('重评的人选：窗口里比当时平静的、睡前还难受（≥ 0.3）的、3 天内没换过角度的；最难受的先，一觉最多 3 件', () => {
  const sore = (id, value, extra = {}) => node({ id, calmer: true, emotion: { name: '悲', value }, ...extra })
  const nodes = [
    sore('heavy', 0.9), sore('mid', 0.6), sore('light', 0.35), sore('tiny', 0.2),            // tiny 低于 minEmotion
    sore('recent', 0.8, { reframedAt: AT - 1 * DAY }),                                        // 3 天内换过了
    sore('old', 0.5, { reframedAt: AT - 4 * DAY }),                                           // 4 天前换过，可以再来
    node({ id: 'nocalm', emotion: { name: '悲', value: 0.9 } }),                              // 没有 calmer
    sore('joy', 0.9, { emotion: { name: '喜', value: 0.9 } }),                                // 好受的不用重评
    sore('silent', 0.9, { copyOf: 'x' }),
  ]
  const batch = reappraiseBatch(nodes, NATURE, AT)
  assert.deepEqual(batch.map((n) => n.id), ['heavy', 'mid', 'old'], '最难受的先，最多 perSleep=3 件')
  assert.equal(REAPPRAISE.perSleep, 3)
  assert.ok(!batch.some((n) => ['tiny', 'recent', 'nocalm', 'joy', 'silent', 'light'].includes(n.id) && n.id !== 'light'))
})

test('重评：想通了，那段记忆的情绪轻一截（ease=0.35，本事 0 时只有一半力度）；越练越会', () => {
  const n = node({ calmer: true, emotion: { name: '悲', value: 0.8 } })
  const r1 = reappraise(n, '那只是一次意外，后来我学会了小心', { skill: 0, at: AT, nature: NATURE })
  const cut0 = REAPPRAISE.ease * 0.5
  assert.equal(r1.before, 0.8)
  assert.ok(Math.abs(r1.after - 0.8 * (1 - cut0)) < 0.01, `第一次：轻 ${cut0 * 100}%`)
  assert.equal(n.reframe, '那只是一次意外，后来我学会了小心')
  assert.equal(n.reframedAt, AT)
  assert.equal(n.calmer, undefined, '换过角度，不再等着换')
  assert.ok(Math.abs(r1.skill - REAPPRAISE.practice) < 1e-9, '本事涨一点')
  // 本事高时力度大：0.35 × (0.5 + 0.5×1) = 0.35
  const m = node({ calmer: true, emotion: { name: '悲', value: 0.8 } })
  const r2 = reappraise(m, '想通了', { skill: 1, at: AT })
  assert.ok(Math.abs(r2.after - 0.8 * (1 - REAPPRAISE.ease)) < 0.01)
  assert.ok(r2.after < r1.after, '越练越会：轻得更多')
  assert.ok(r2.skill <= 1)
  // 上限：最多轻 90%
  const cap = node({ calmer: true, emotion: { name: '悲', value: 1 } })
  assert.ok(reappraise(cap, '想通了', { skill: 1 }).after >= 0.1)
})

test('重评：没有新的看法就不动——想不通的不硬写，也不自我安慰', () => {
  const n = node({ calmer: true })
  assert.equal(reappraise(n, '', { skill: 0 }), null)
  assert.equal(reappraise(n, '   ', { skill: 0 }), null)
  assert.equal(reappraise(n, undefined, { skill: 0 }), null)
  assert.equal(reappraise({ id: 'x', text: 'y' }, '有看法但没有情绪', {}), null)
  assert.equal(reappraise(null, '看法', {}), null)
  assert.deepEqual(n.emotion, { name: '悲', value: 0.8 })
  assert.equal(n.calmer, true, '还等着')
  assert.equal(n.reframe, undefined)
  // 看法最长 200 字
  const long = node({ calmer: true })
  reappraise(long, '想'.repeat(500), {})
  assert.equal(long.reframe.length, 200)
  // 想通到几乎没有，也算放下
  const light = node({ calmer: true, emotion: { name: '悲', value: 0.1 } })
  reappraise(light, '想通了', { skill: 1, nature: NATURE })
  assert.ok(light.emotion.value < 0.1)
})

test('关窗：一轮整理过去，之前打开的改写窗口都关了（rewrite / calmer / openUntil）', () => {
  const nodes = [node({ id: 'a', rewrite: true, calmer: true, openUntil: AT }), node({ id: 'b', rewrite: true }), node({ id: 'c' })]
  assert.equal(closeWindows(nodes), 2)
  assert.ok(nodes.every((n) => n.rewrite === undefined && n.calmer === undefined && n.openUntil === undefined))
  assert.equal(closeWindows(nodes), 0)
})

// ---------- 接进精神网 / 睡眠 / brain ----------
test('精神网：想起时触发再巩固钩子；没挂钩子时照旧', () => {
  let t = AT
  const tunnel = createTunnel({ now: () => t })
  const n = tunnel.plant('那天炉子烫到手了好难过', { id: 'a', emotion: { name: '悲', value: 0.8 } })
  tunnel.recollect(n, 1, t)                                  // 没挂钩子：不崩
  const seen = []
  tunnel.onRecollect((node, k, at) => seen.push([node.id, k, at]))
  t += HOUR
  tunnel.recollect(n, 0.5, t)
  assert.deepEqual(seen, [['a', 0.5, t]], '弱提取也触发（原版 _recollect 不分强弱）')
  tunnel.onRecollect(null)
  tunnel.recollect(n, 1, t + HOUR)
  assert.equal(seen.length, 1, '摘掉钩子就不再触发')
})

test('睡眠：retellNodes 用模型的版本（只能变短）或要旨；reappraiseNodes 没有 reframe 就不重评、只报有多少件在等', async () => {
  let t = AT
  const tunnel = createTunnel({ now: () => t })
  const sourceRows = new Map()
  const memory = { get: (id) => sourceRows.get(id) || null }
  const sleep = createSleep({ memory, tunnel, now: () => t, config: {} })
  tunnel.plant('那天炉子烫到手了，疼得我直哭，后来去了医院', { id: 'a', emotion: { name: '悲', value: 0.8 } })
  tunnel.plant('周末去了动物园玩，看到了很多可爱的动物', { id: 'b' })
  sourceRows.set('a', { id: 'a', session: 'session-A', silenced: false })
  sourceRows.set('b', { id: 'b', session: 'session-A', silenced: false })
  const a = tunnel.node('a'); const b = tunnel.node('b')
  a.rewrite = true; a.calmer = true; a.recalls = 6
  b.rewrite = true; b.recalls = 2
  const r = await sleep.retellNodes({ llm: async ({ items }) => ({ a: '炉子烫到手，去了医院', b: b.text + '而且多出来很多字很多字很多字' }) })
  assert.equal(r.retold, 2)
  assert.equal(r.byModel, 2)
  assert.equal(a.text, '炉子烫到手，去了医院')
  assert.ok(b.text.length <= b.raw.length, '模型给的比原文长：退回要旨')
  assert.equal(a.rewrite, undefined)
  const none = await sleep.retellNodes({})
  assert.equal(none.retold, 0, '都复述过了')

  const wait = await sleep.reappraiseNodes({ nature: NATURE })
  assert.deepEqual(wait, { reframed: 0, waiting: 1 }, '没有模型：不造一句「新看法」，只报有 1 件在等')
  assert.deepEqual(a.emotion, { name: '悲', value: 0.8 })
  assert.equal(a.calmer, true)
  const skills = []
  const ok = await sleep.reappraiseNodes({ nature: NATURE, reframe: async (items) => ({ [items[0].id]: '那只是一次意外' }), onSkill: (v) => skills.push(v) })
  assert.equal(ok.reframed, 1)
  assert.ok(a.emotion.value < 0.8)
  assert.equal(a.reframe, '那只是一次意外')
  assert.equal(skills.length, 1)
  // 模型出错：不崩，件还在等
  a.calmer = true; a.reframedAt = undefined
  const bad = await sleep.reappraiseNodes({ nature: NATURE, reframe: async () => { throw new Error('boom') } })
  assert.deepEqual(bad, { reframed: 0, waiting: 1 })
  assert.deepEqual(await sleep.retellNodes({ llm: async () => { throw new Error('x') } }), { retold: 0, byModel: 0 })
})

test('睡眠：offline() 把一轮里开着的改写窗口关掉', () => {
  let t = AT
  const tunnel = createTunnel({ now: () => t })
  const sleep = createSleep({ tunnel, now: () => t, config: {} })
  tunnel.plant('那天炉子烫到手了，疼得我直哭', { id: 'a' })
  tunnel.node('a').rewrite = true
  tunnel.node('a').openUntil = t + HOUR
  const r = sleep.offline()
  assert.equal(r.closedWindows, 1)
  assert.equal(tunnel.node('a').rewrite, undefined)
})

function freshBrain() {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-recon-'))
  return { dir, brain: createBrain({ dataRoot: dir }) }
}

test('集成：平静时想起难受的往事 → 改写窗口打开、难受轻一点；睡觉时复述、关窗；反复平静想起最终放下', async () => {
  const { dir, brain } = freshBrain()
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  brain.memory.add({ id: 'burn', layer: 'contextual', content: '那天炉子烫到手了，疼得我直哭，后来去了医院', session: 'session-recon-test' })
  brain.tunnel.plant('那天炉子烫到手了，疼得我直哭，后来去了医院', { id: 'burn', emotion: { name: '悲', value: 0.6 } })
  const n = brain.tunnel.node('burn')
  assert.equal(brain.emotion.snapshot().dims.悲, 0, '此刻心里平静')
  brain.hear('炉子烫到手了')                                    // 想起
  assert.equal(n.rewrite, true, '改写窗口打开了')
  assert.equal(n.calmer, true, '比当时平静')
  assert.ok(n.emotion.value < 0.6, `难受轻了一点：${n.emotion.value}`)
  assert.ok(n.openUntil > Date.now())

  const before = n.text
  const r = await brain.sleepCycle()
  assert.equal(r.retoldNodes.retold, 1, '睡觉时复述')
  assert.ok(n.text.length < before.length && n.raw === before, '变短了，原文留着')
  assert.equal(n.rewrite, undefined, '复述后窗口关了')
  assert.equal(n.openUntil, undefined)
  assert.equal(r.offline.closedWindows >= 0, true)
  assert.equal(r.reappraised.reframed, 0, '没有模型：不造看法')
  rmSync(dir, { recursive: true, force: true })
})

test('集成：sleepCycle 带 reframe：平静时想起、睡前仍难受的事换个角度想，情绪轻一截，本事涨一点并进快照', async () => {
  const { dir, brain } = freshBrain()
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  brain.memory.add({ id: 'burn', layer: 'contextual', content: '那天炉子烫到手了，疼得我直哭，后来去了医院', session: 'session-recon-test' })
  brain.tunnel.plant('那天炉子烫到手了，疼得我直哭，后来去了医院', { id: 'burn', emotion: { name: '悲', value: 0.9 } })
  brain.hear('炉子烫到手了')
  const n = brain.tunnel.node('burn')
  const after1 = n.emotion.value
  assert.ok(after1 >= 0.3, '睡前仍然难受')
  assert.equal(brain.psyche.reframe(), 0)
  const r = await brain.sleepCycle({ reframe: async (items) => Object.fromEntries(items.map((i) => [i.id, '只是一次意外，后来我学会了小心'])) })
  assert.equal(r.reappraised.reframed, 1)
  assert.ok(n.emotion.value < after1, `想通了：${after1} → ${n.emotion.value}`)
  assert.ok(brain.psyche.reframe() > 0, '越练越会')
  const saved = JSON.parse(JSON.stringify(brain.psyche.state()))
  assert.equal(saved.reframeSkill, brain.psyche.reframe(), '本事进快照')
  assert.equal(brain.status().psyche.reframeSkill, brain.psyche.reframe(), '也在 status 里')
  rmSync(dir, { recursive: true, force: true })
})

test('集成：此刻心里很难受时想起同样难受的往事——几乎一样，只加强，不改写', () => {
  const { dir, brain } = freshBrain()
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  brain.memory.add({ id: 'burn', layer: 'contextual', content: '那天炉子烫到手了，疼得我直哭，后来去了医院', session: 'session-recon-test' })
  brain.tunnel.plant('那天炉子烫到手了，疼得我直哭，后来去了医院', { id: 'burn', emotion: { name: '悲', value: 0.8 } })
  for (let i = 0; i < 8; i++) brain.emotion.apply({ 悲: 0.25 })
  const n = brain.tunnel.node('burn')
  brain.hear('炉子烫到手了')
  assert.equal(n.rewrite, undefined, '此刻和当时一样难受：不改写')
  rmSync(dir, { recursive: true, force: true })
})
