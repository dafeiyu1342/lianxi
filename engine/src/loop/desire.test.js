// src/loop/desire.test.js
// 欲望：完整对齐虚穹枢 desire.js + memory.js（触→受→爱→取、求不得、欲壑难填、放下）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createDesire, DESIRE, wantWord } from './desire.js'

const DAY = 24 * 3600e3
function rig() {
  const clk = { t: 1_000_000 }
  return { clk, d: createDesire({ now: () => clk.t }) }
}

test('欲望：受生爱——感受低于 bornFrom 生不出欲望；够深才生，强度 = born × 感受', () => {
  const { d } = rig()
  assert.equal(d.feel('想喝奶茶', 0.2, 1), null, '感受太淡，生不出欲望')
  const w = d.feel('想喝奶茶', 0.5, 1)
  assert.ok(w, '感受够深，生出欲望')
  assert.equal(w.w, Math.round(DESIRE.born * 0.5 * 1000) / 1000)
  assert.equal(w.sign, 1)
  assert.equal(d.feel('被烫到了', 0.5, -1).sign, -1, '难受的 → 不想再遇到（sign=-1）')
})

test('欲望：取——同一件事再被触动，往 1 涨 rate×amount×(1-w)；相像的算同一个', () => {
  const { d } = rig()
  const w1 = d.want('想喝奶茶', { amount: 0.5 })
  const before = w1.w
  const w2 = d.want('想喝奶茶', { amount: 0.5 })
  assert.equal(w2.id, w1.id, '同一个欲望')
  assert.equal(w2.n, 2)
  assert.ok(Math.abs(w2.w - (before + DESIRE.rate * 0.5 * (1 - before))) < 0.002)
  assert.equal(d.snapshot().length, 1)
})

test('欲望：方向不同不算同一个（想要 vs 不想再）', () => {
  const { d } = rig()
  d.want('炉子', { amount: 0.5, sign: 1 })
  d.want('炉子', { amount: 0.5, sign: -1 })
  assert.equal(d.snapshot().length, 2)
})

test('欲望：求不得——两天内越想越想；两天后没再被触动，每 halfDays 天减半，低于 floor 放下', () => {
  const { clk, d } = rig()
  const w = d.want('想见你', { amount: 1 })     // 0.6
  clk.t += 1 * DAY
  d.tick()
  const day1 = d.snapshot()[0].strength
  assert.ok(day1 > 0.6, '一天后更想')
  clk.t += 3 * DAY                                // 总共 4 天，已超过 longDays
  d.tick()
  const day4 = d.snapshot()[0].strength
  assert.ok(day4 < day1, '过了求不得窗口，开始放下')
  clk.t += 60 * DAY                               // 很久没被触动
  d.tick()
  assert.equal(d.snapshot().length, 0, '低于 floor 就算放下了')
  assert.ok(w.id)
})

test('欲望：满足——退到 ×sated 但不会没有；之后慢慢长回来（欲壑难填）；多巴胺跟着“没料到”走', () => {
  const { clk, d } = rig()
  d.want('想见你', { amount: 1 })
  const r1 = d.satisfy('想见你')
  assert.equal(r1.unexpected, 1, '头一回：最意外')
  assert.ok(Math.abs(r1.strength - 0.6 * DESIRE.sated) < 0.002)
  clk.t += 1 * DAY
  d.tick()
  const regrown = d.snapshot()[0].strength
  assert.ok(regrown > r1.strength, '得到过的会慢慢长回来')
  const r2 = d.satisfy('想见你')
  assert.equal(r2.unexpected, 0.5, '第二回：在意料之中一半')
  assert.equal(r2.got, 2)
})

test('欲望：自己决定放下——一次只松一半，再被勾起还会回来', () => {
  const { d } = rig()
  const w = d.want('想见你', { amount: 1 })
  const before = w.w
  const r = d.letGo('想见你')
  const loosened = r.w                 // 返回的是内部对象，先存下数值
  assert.ok(Math.abs(loosened - before * DESIRE.letGo) < 0.002, '只松一截')
  assert.equal(r.letGo, 1)
  assert.equal(d.letGo('完全无关的事'), null)
  const back = d.want('想见你', { amount: 1 })
  assert.ok(back.w > loosened, '再被勾起会回来')
})

test('欲望：level = 最强的想要 × pull（让人坐不住）；不想再（sign<0）不算牵引', () => {
  const { d } = rig()
  assert.equal(d.level(), 0)
  d.want('炉子', { amount: 1, sign: -1 })
  assert.equal(d.level(), 0, '不想再遇到的不牵着人起身')
  d.want('想见你', { amount: 1 })
  assert.ok(Math.abs(d.level() - 0.6 * DESIRE.pull) < 0.002)
  assert.equal(d.strongest().text, '想见你')
})

test('欲望：走神被最强的欲望牵着走，机会 = 强度 × drift', () => {
  const { d } = rig()
  d.want('想见你', { amount: 1 })                 // w=0.6
  const chance = 0.6 * DESIRE.drift
  assert.ok(d.pulled(() => chance - 0.01), '随机数落在机会内：被牵到')
  assert.equal(d.pulled(() => chance + 0.01), null, '落在机会外：没被牵到')
})

test('欲望：wantWord 说成人话；上限 max 条，超出留最强的', () => {
  assert.equal(wantWord(0.8, 1), '特别想')
  assert.equal(wantWord(0.5, 1), '很想')
  assert.equal(wantWord(0.1, 1), '有点想')
  assert.equal(wantWord(0.7, -1), '很不想再')
  assert.equal(wantWord(0.3, -1), '不想再')
  const { d } = rig()
  for (let i = 0; i < DESIRE.max + 5; i++) d.want(`独特的事${String.fromCharCode(0x4e00 + i * 7)}${String.fromCharCode(0x4e00 + i * 13)}`, { amount: 0.1 + (i % 10) / 20 })
  assert.ok(d.state().wants.length <= DESIRE.max)
})

test('欲望：state/loadState 往返（崩溃恢复）', () => {
  const { d } = rig()
  d.want('想见你', { amount: 1 })
  const s = d.state()
  const { d: d2 } = rig()
  d2.loadState(s)
  assert.equal(d2.snapshot()[0].text, '想见你')
  assert.equal(d2.snapshot()[0].strength, d.snapshot()[0].strength)
})

test('欲望：has 只问不加深——像且同向才算有', () => {
  const { d } = rig()
  assert.equal(d.has('想见你'), false, '还没生出来：没有')
  const w = d.want('想见你', { amount: 0.5 })
  const before = w.w
  assert.equal(d.has('想见你'), true, '生出来了：有')
  assert.equal(d.has('想见你', -1), false, '方向不同：不算同一个')
  assert.equal(w.w, before, 'has 不加深欲望（和 want 不同）')
  assert.equal(w.n, 1, 'has 不算一次触动')
})
