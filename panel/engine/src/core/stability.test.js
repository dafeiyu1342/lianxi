// src/core/stability.test.js
// 长期稳定性回归（来自浸泡测试）：情绪不能被自己的回想顶到峰值再也下不来。
//
// 原来的回路：恐升高 → 心绪乱度升高 → 走神更频繁 → 走神想起带恐惧的记忆、再唤起恐惧 → 回到第一步。
// 浸泡测试里 96% 的恐来自走神而不是用户的话，恐在 1.0 和 0.07 之间来回，几乎没有平静的时候。
// 这里不依赖具体调参，只验证两件事：没有新输入时它自己落下去；新的真事件来了它照样起得来。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

const MIN = 60e3
const HOUR = 3600e3

/** 把 Date.now 和 Math.random 换成可控的（种子随机），跑完一定还原。 */
async function withVirtualTime(fn) {
  const realNow = Date.now
  const realRandom = Math.random
  let V = Date.parse('2026-12-10T09:00:00+08:00')
  let seed = 7
  Date.now = () => V
  Math.random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-stab-'))
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai' }))
    return await fn({ dir, advance: (ms) => { V += ms }, now: () => V })
  } finally {
    Date.now = realNow
    Math.random = realRandom
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runMinutes(brain, ctx, minutes, stepMin = 5) {
  const trace = []
  for (let m = 0; m < minutes; m += stepMin) {
    ctx.advance(stepMin * MIN)
    await brain.tickAll({ at: ctx.now() })
    trace.push(brain.emotion.snapshot().dims.恐 || 0)
  }
  return trace
}

test('回路不会失控：心里很怕、又有一大堆害怕的记忆，12 小时没有任何新输入，恐必须自己落下去', () => withVirtualTime(async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  for (let i = 0; i < 30; i++) brain.tunnel.plant(`第${i}回怕炉子烫，手指一碰就缩回来${'嗯啊哦'[i % 3]}`, { id: `f${i}`, emotion: { name: '恐', value: 0.9 } })
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 恐: 0.25 })          // 此刻很怕
  assert.ok(brain.emotion.snapshot().dims.恐 > 0.7, '起点：很怕')
  const trace = await runMinutes(brain, ctx, 12 * 60)
  const last = trace[trace.length - 1]
  assert.ok(last < 0.25, `12 小时没有新输入，恐应该落下去：${last}（轨迹 ${trace.filter((_, i) => i % 24 === 0).map((v) => v.toFixed(2)).join(' ')}）`)
  assert.ok(Math.max(...trace.slice(6 * 12)) < 0.8, '后半段也没有被自己的回想重新顶上去')
}))

test('回路刹住了，但不是麻木了：落下去之后，新的害怕的话照样把恐推起来', () => withVirtualTime(async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`第${i}回怕炉子烫，手指一碰就缩回来`, { id: `f${i}`, emotion: { name: '恐', value: 0.9 } })
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 恐: 0.25 })
  await runMinutes(brain, ctx, 24 * 60)
  const calm = brain.emotion.snapshot().dims.恐 || 0
  assert.ok(calm < 0.15, `一天之后平静了：${calm}`)
  for (const t of ['我好怕黑', '真的好怕明天的考试', '有点担心我妈的身体']) {
    await brain.receive({ windowId: 'A', payload: t })
    ctx.advance(3000)
  }
  assert.ok((brain.emotion.snapshot().dims.恐 || 0) > calm + 0.25, `新的事件照样起得来：${calm} → ${brain.emotion.snapshot().dims.恐}`)
}))

test('同一条记忆被反复想起：每次唤起的量递减（习惯化），隔了几个小时又恢复', () => withVirtualTime(async (ctx) => {
  const brain = createBrain({ dataRoot: ctx.dir })
  brain.tunnel.plant('我怕炉子烫', { id: 'f', emotion: { name: '恐', value: 0.9 } })
  /** 把恐清零，想起一次，量这一次唤起了多少（清零是为了排除「已经到上限」的影响）。 */
  const oneRecall = () => {
    brain.emotion.loadState({ dims: { 恐: 0 } })
    brain.hear('我怕炉子烫', { cue: 1 })
    return brain.emotion.snapshot().dims.恐 || 0
  }
  const gains = []
  for (let i = 0; i < 5; i++) { gains.push(oneRecall()); ctx.advance(2 * MIN) }
  assert.ok(gains[0] > 0.02, `第一次确实唤起了：${gains[0]}`)
  // 情绪值按 0.01 取整，后面几次可能相等，所以是「不增加」+ 下面的整体下降
  for (let i = 1; i < gains.length; i++) assert.ok(gains[i] <= gains[i - 1] + 1e-9, `不会越想越强：${gains.map((g) => g.toFixed(3)).join(' ')}`)
  assert.ok(gains[4] < gains[0] * 0.5, `五次之后不到第一次的一半：${gains.map((g) => g.toFixed(3)).join(' ')}`)
  // 隔了 10 小时：习惯化的「近期次数」淡掉了，再想起一次比紧接着想起的唤起得多。
  // （不拿「第一次」当基准：那是全新状态下量的，之后心境、血清素已经被前面几次改过了）
  const immediate = oneRecall()
  ctx.advance(10 * HOUR)
  const rested = oneRecall()
  assert.ok(rested > immediate, `隔了 10 小时恢复：紧接着 ${immediate} → 隔了 10 小时 ${rested}`)
  assert.ok(rested >= gains[0] * 0.3, `而且恢复得不少：${rested} vs 第一次 ${gains[0]}`)
}))

test('记忆节点上的「想起次数」进快照，重启后习惯化不被清零', () => withVirtualTime(async (ctx) => {
  const a = createBrain({ dataRoot: ctx.dir })
  a.tunnel.plant('我怕炉子烫', { id: 'f', emotion: { name: '恐', value: 0.9 } })
  for (let i = 0; i < 3; i++) a.hear('我怕炉子烫', { cue: 1 })
  const n = a.tunnel.node('f').reevoked
  assert.ok(n && n.n > 0)
  a.watchdog.snapshot()
  const b = createBrain({ dataRoot: ctx.dir })
  assert.equal(b.watchdog.restore().ok, true)
  assert.deepEqual(b.tunnel.node('f').reevoked, n)
}))
