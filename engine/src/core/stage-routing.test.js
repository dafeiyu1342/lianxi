// src/core/stage-routing.test.js
// 舞台来源分流 + 扣带回接舞台（P2）在 brain 里的接线。
//
// 要证明的：
//   · 自动化的输入不是「有人在跟她说话」：不上舞台、不引起感受 / 说话习惯 / 亲近度 / 后果结算、不叫醒她、不写记忆
//   · 真人永远先于自己的念头，更不会排在自动化后面
//   · 扣带回的「不对劲」去争舞台：没人等着才轮到；上台后她想一想、这股劲消解、restless 降下来；不写记忆；越占越腻
//   · 睡着时只处理真人

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

const MIN = 60e3
const HOUR = 3600e3

async function withBrain(startIso, fn) {
  const realNow = Date.now
  let V = Date.parse(startIso)
  Date.now = () => V
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-routing-'))
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai' }))
    return await fn(createBrain({ dataRoot: dir }), { dir, advance: (ms) => { V += ms }, now: () => V })
  } finally { Date.now = realNow; rmSync(dir, { recursive: true, force: true }) }
}

const nodeCount = (brain) => brain.tunnel.nodes.length

// ---------- 来源分流 ----------

test('自动化的输入：进自己的通道，不上舞台、不引起任何变化', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  const before = JSON.stringify({ emo: brain.emotion.snapshot(), voice: brain.voice.state(), turns: brain.psyche.snapshot().turns, cares: brain.psyche.caresView() })
  const events = []
  brain.bus.on('window:message', (e) => events.push(['window:message', e]))
  brain.bus.on('automation:input', (e) => events.push(['automation:input', e]))
  brain.noteReply('抱歉，我弄错了')                     // 挂着一个等后果的做法
  const r = await brain.receive({ windowId: 'cron', payload: '我爱你，谢谢你，好难过', source: 'automation' })
  assert.deepEqual(r, { ok: true, source: 'automation', routed: 'automation' })
  assert.equal(brain.step(), null, '舞台上没有它')
  assert.equal(brain.stage.lane('automation').length, 1)
  const after = JSON.stringify({ emo: brain.emotion.snapshot(), voice: brain.voice.state(), turns: brain.psyche.snapshot().turns, cares: brain.psyche.caresView() })
  assert.equal(after, before, '情绪 / 说话习惯 / 来回次数 / 在乎：一点没动')
  assert.equal(brain.consequence.pending(), true, '不算「对方的反应」：上一句的做法还等着真人的反应')
  assert.equal(nodeCount(brain), 0, '没写进记忆')
  assert.deepEqual(events.map((e) => e[0]), ['automation:input'], '不发 window:message（那是有人说话的事件）')
  assert.deepEqual(events[0][1], { windowId: 'cron', payload: '我爱你，谢谢你，好难过' })
}))

test('自动化的输入不会叫醒她', () => withBrain('2026-12-10T02:00:00+08:00', async (brain) => {
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 30 * HOUR })
  await brain.maybeSleep()
  assert.equal(brain.clock.snapshot().asleep, true)
  await brain.receive({ windowId: 'cron', payload: 'tick', source: 'automation' })
  assert.equal(brain.clock.snapshot().asleep, true, '还睡着')
  assert.equal(brain.status().sleeping.woke.called, 0)
  await brain.receive({ windowId: 'A', payload: '在吗' })
  assert.equal(brain.clock.snapshot().asleep, false, '真人才叫得醒')
}))

test('真人不会排在自动化后面：先来 200 件自动化，真人这一句下一步就轮到', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  for (let i = 0; i < 200; i++) await brain.receive({ windowId: 'cron', payload: `心跳${i}`, source: 'automation' })
  await brain.receive({ windowId: 'A', payload: '今天吃了鱼汤' })
  const it = brain.step()
  assert.equal(it.source, 'human')
  assert.equal(it.payload, '今天吃了鱼汤')
  assert.equal(nodeCount(brain), 1, '真人的话进了记忆')
  assert.equal(brain.step(), null, '自动化的一件都没上台')
  assert.equal(brain.stage.snapshot().lanes.automation, 200, '都在自动化通道里，与真人对话分开')
}))

test('没标来源 = 真人（兼容）；标错的 = 自动化，并计数，不冒充真人', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  const a = await brain.receive({ windowId: 'A', payload: '你好' })
  assert.deepEqual(a, { ok: true, source: 'human', routed: 'human' })
  const b = await brain.receive({ windowId: 'A', payload: '你好', source: 'human' })
  assert.equal(b.source, 'human')
  for (const bad of ['automaton', 'Human', 'self', 7]) {
    const r = await brain.receive({ windowId: 'A', payload: '混进来的', source: bad })
    assert.deepEqual(r, { ok: true, source: 'automation', routed: 'automation', invalid: true }, String(bad))
  }
  assert.equal(brain.status().stage.invalidSource, 4)
  assert.equal(brain.stage.pending(), 2, '真人通道里只有那两句真的')
}))

test('自动化每秒刷一条 + 真人隔一会儿说一句：真人每句都在下一步就上台，延迟为 0；自动化一件都没上', () => withBrain('2026-12-10T10:00:00+08:00', async (brain, ctx) => {
  const humanDone = []
  for (let i = 0; i < 120; i++) {
    await brain.receive({ windowId: 'cron', payload: `心跳${i}`, source: 'automation' })
    if (i % 20 === 5) {
      await brain.receive({ windowId: 'A', payload: `真人${i}` })
      const it = brain.step()
      humanDone.push(it && it.payload)
    } else {
      assert.equal(brain.step(), null)
    }
    ctx.advance(1000)
  }
  assert.deepEqual(humanDone, ['真人5', '真人25', '真人45', '真人65', '真人85', '真人105'])
  assert.equal(brain.stage.snapshot().staged.human, 6)
}))

// ---------- 扣带回接舞台 ----------

test('「不对劲」去争舞台：没人等着就轮到它；上台后她想一想、这股劲消解一半', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  const events = []
  brain.bus.on('conflict', (c) => events.push(['conflict', c.label]))
  brain.bus.on('conflict:attended', (c) => events.push(['attended', c.label, c.left]))
  const c = brain.self.conflict('「画画」和预想的不一样', 0.6)
  assert.equal(brain.stage.snapshot().lanes.self, 1, '递上舞台去争')
  const it = brain.step()
  assert.equal(it.source, 'self')
  assert.equal(it.kind, 'conflict')
  assert.equal(it.attended, true)
  assert.equal(it.label, c.label)
  const now = brain.self.conflicts().find((x) => x.label === c.label)
  assert.equal(now.pull, 0.3, '消解了一半')
  assert.equal(it.left, 0.3)
  assert.deepEqual(events, [['conflict', c.label], ['attended', c.label, 0.3]])
  assert.equal(brain.step(), null, '想过了，舞台空了')
}))

test('扣带回的不对劲不写记忆（它不存内容；自己想的也不能被当成用户说过的话）', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  brain.self.conflict('觉得知道「炉子」，却想不起来', 0.7)
  const memBefore = brain.memory.count()
  const nodesBefore = nodeCount(brain)
  const it = brain.step()
  assert.equal(it.attended, true)
  assert.deepEqual(brain.memory.count(), memBefore, '记忆库没有新增')
  assert.equal(nodeCount(brain), nodesBefore, '精神网没有新节点')
}))

test('上台之后 restless 降下来：不对劲不再一直挂着，把走神越催越频繁', () => withBrain('2026-12-10T10:00:00+08:00', async (brain, ctx) => {
  brain.self.conflict('「画画」和预想的不一样', 0.9)
  ctx.advance(2 * MIN); await brain.tickAll({ at: ctx.now() })
  const high = brain.loop.status().restless
  assert.ok(high > 0.5, `挂着时心绪乱：${high}`)
  brain.step()                                            // 上台，想一想，消解
  ctx.advance(2 * MIN); await brain.tickAll({ at: ctx.now() })
  const after = brain.loop.status().restless
  assert.ok(after < high - 0.2, `想过之后降下来：${high} → ${after}`)
}))

test('真人先于不对劲：不对劲排着的时候来了一句话，下一步是真人，之后才是它', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  brain.self.conflict('「画画」和预想的不一样', 0.8)
  await brain.receive({ windowId: 'A', payload: '今天吃了鱼汤' })
  assert.equal(brain.step().source, 'human')
  const second = brain.step()
  assert.equal(second.source, 'self')
  assert.equal(second.kind, 'conflict')
}))

test('越占越腻：同一件不对劲刚上过台，再冒出来不会马上又占舞台；过了不应期才再争', () => withBrain('2026-12-10T10:00:00+08:00', async (brain, ctx) => {
  const label = '「画画」和预想的不一样'
  brain.self.conflict(label, 0.8)
  assert.equal(brain.step().source, 'self')
  brain.self.conflict(label, 0.9)                         // 又对不上了
  assert.equal(brain.step(), null, '刚想过，腻着')
  assert.equal(brain.status().stage.refused.refractory, 1)
  ctx.advance(11 * MIN)
  brain.self.conflict(label, 0.9)
  assert.equal(brain.step().source, 'self', '过了不应期又能争')
}))

test('不对劲的拉力会淡：很久没人理它（一直有人在说话），它就不上台了，但仍然挂在 restless 里', () => withBrain('2026-12-10T10:00:00+08:00', async (brain, ctx) => {
  brain.self.conflict('「画画」和预想的不一样', 0.5)
  for (let i = 0; i < 6; i++) {
    await brain.receive({ windowId: 'A', payload: `话${i}` })
    ctx.advance(10 * MIN)
    brain.step()                                          // 每次都是真人先
  }
  assert.equal(brain.step(), null, '拉力淡到门槛以下，不再上台')
  assert.equal(brain.status().stage.lanes.self, 0)
}))

test('睡着时：只处理真人，不对劲不上台（也不丢，醒了接着争）', () => withBrain('2026-12-10T02:00:00+08:00', async (brain) => {
  brain.clock.loadState({ ...brain.clock.snapshot(), awakeMs: 30 * HOUR })
  await brain.maybeSleep()
  assert.equal(brain.clock.snapshot().asleep, true)
  brain.self.conflict('「画画」和预想的不一样', 0.8)
  assert.equal(brain.step(), null, '睡着：舞台是空的')
  assert.equal(brain.stage.snapshot().lanes.self, 1, '还在')
  await brain.receive({ windowId: 'A', payload: '在吗' })   // 叫醒
  assert.equal(brain.step().source, 'human')
  assert.equal(brain.step().source, 'self', '醒了才轮到')
}))

test('settleConflict：不存在的返回 0；factor 乱传按默认；消到几乎没有就清掉', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  assert.equal(brain.self.settleConflict('没有这件'), 0)
  const c = brain.self.conflict('x', 0.8)
  assert.equal(brain.self.settleConflict(c.label, 'abc'), 0.4, '乱传按一半')
  assert.equal(brain.self.settleConflict(c.label, 0.1), 0, '0.04 < 0.05：清掉了')
  assert.equal(brain.self.conflicts().length, 0)
  const d = brain.self.conflict('y', 0.8)
  assert.equal(brain.self.settleConflict(d.label, 2), 0.8, 'factor 夹到 1（不会反而变大）')
  assert.equal(brain.self.settleConflict(d.label, -1), 0, '夹到 0：清掉')
}))

test('重启：不对劲还挂在自我里（restless 照算），舞台上的候选是临时的不恢复', () => withBrain('2026-12-10T10:00:00+08:00', async (a, ctx) => {
  a.self.conflict('「画画」和预想的不一样', 0.8)
  a.watchdog.snapshot()
  const b = createBrain({ dataRoot: ctx.dir })
  assert.equal(b.watchdog.restore().ok, true)
  assert.equal(b.self.conflicts().length, 1)
  assert.equal(b.stage.snapshot().lanes.self, 0, '舞台候选不恢复')
  assert.equal(b.step(), null)
}))

test('面板：status().stage 带三条通道、上台次数、丢了几件、拒了几件、标错来源几次', () => withBrain('2026-12-10T10:00:00+08:00', async (brain) => {
  await brain.receive({ windowId: 'cron', payload: 'x', source: 'automation' })
  await brain.receive({ windowId: 'A', payload: '你好' })
  brain.self.conflict('x', 0.6)
  const s = brain.status().stage
  assert.deepEqual(s.lanes, { human: 1, self: 1, automation: 1 })
  assert.deepEqual(Object.keys(s).sort(), ['current', 'dropped', 'invalidSource', 'lanes', 'pending', 'refused', 'staged'])
  brain.step(); brain.step()
  assert.deepEqual(brain.status().stage.staged, { human: 1, self: 1 })
}))
