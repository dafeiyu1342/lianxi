// src/memory/contacts.test.js
// 贴合（contacts）与集群（对齐虚穹枢 memory.js 的 contacts / _touching / _groupSet / _rivals / _strengthen 里的「贴合」）。
//
// 要证明的：太像的贴着长而不是连隧道（并且因此不再 n² 膨胀）/ 贴合传激活不损耗 / 算「有连接」/
// 贴着的不再长隧道 / 隧道用到又短又宽并成贴合 / 同一团里互为对手 / 存得下读得回。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTunnel } from './tunnel.js'
import { createRecall, CONTEST } from './recall.js'
import { createBrain } from '../core/brain.js'

const HOUR = 3600e3
const DAY = 24 * HOUR
const T0 = 10 * DAY

function rig(opts = {}) {
  const clk = { t: T0 }
  const tunnel = createTunnel({ now: () => clk.t, ...opts })
  return { clk, tunnel }
}
/** 一串互不重叠的汉字（各不相像的记忆）。 */
const uniq = (i, n = 8) => Array.from({ length: n }, (_, j) => String.fromCharCode(0x4e00 + ((i * n + j) % 5000))).join('')

test('太像的（亲和度 ≥ joinAt）：贴着长，记成一次贴合，不长隧道', () => {
  const { tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  assert.deepEqual(tunnel.contacts, [['a', 'b']])
  assert.equal(tunnel.tunnels.length, 0, '贴着的不再长隧道')
  assert.equal(tunnel.touching('a', 'b'), true)
  assert.equal(tunnel.touching('b', 'a'), true, '不分先后')
  assert.deepEqual(tunnel.group('a'), ['a', 'b'])
  assert.equal(tunnel.sameGroup('a', 'b'), true)
})

test('有点像但没到 joinAt：长隧道，不贴合', () => {
  const { tunnel } = rig()
  tunnel.plant('我喜欢吃鱼', { id: 'a' })
  tunnel.plant('鱼汤很好喝', { id: 'b' })
  assert.equal(tunnel.contacts.length, 0)
  assert.equal(tunnel.tunnels.length, 1)
  assert.equal(tunnel.touching('a', 'b'), false)
  assert.equal(tunnel.sameGroup('a', 'b'), false)
})

test('不像的：既不贴合也不连', () => {
  const { tunnel } = rig()
  tunnel.plant(uniq(1), { id: 'a' })
  tunnel.plant(uniq(2), { id: 'b' })
  assert.equal(tunnel.contacts.length + tunnel.tunnels.length, 0)
  assert.deepEqual(tunnel.group('a'), ['a'], '没贴着谁：一团就只有自己')
})

test('joinAt 可调：惊让它更容易长出新球（要更像才贴着长）；大于 1 就永远不贴合', () => {
  const near = ['我喜欢吃鱼汤', '我喜欢喝鱼汤']
  const a = rig().tunnel
  a.plant(near[0], { id: 'a' }); a.plant(near[1], { id: 'b' })
  assert.equal(a.contacts.length, 1, '默认：贴合')
  const b = rig().tunnel
  b.plant(near[0], { id: 'a' }); b.plant(near[1], { id: 'b', joinAt: 2 })
  assert.equal(b.contacts.length, 0, 'joinAt > 1：不贴合')
  assert.equal(b.tunnels.length, 1, '改长隧道')
})

test('一个神经元最多伸出 5 条隧道（原来和所有有点像的都连，n 条记忆 n²/2 条隧道）', () => {
  const { tunnel } = rig()
  // 20 条各自只和新来的共享一个字（亲和度 ≈ 0.125，≥ linkAt、< joinAt）
  for (let i = 0; i < 20; i++) tunnel.plant('甲' + uniq(i + 10, 7), { id: `o${i}` })
  const m = tunnel.plant('甲' + uniq(99, 7), { id: 'new' })
  const mine = tunnel.tunnels.filter((t) => t.a === m.id || t.b === m.id)
  assert.equal(mine.length, 5, `伸出的隧道数：${mine.length}`)
  assert.equal(tunnel.contacts.length, 0)
})

test('不再膨胀：300 条相似的记忆 → 0 条隧道、299 次贴合、连成一团；状态体积不随 n² 涨', () => {
  const { tunnel } = rig()
  for (let i = 0; i < 300; i++) tunnel.plant(`这是第${i}条记忆，今天吃了鱼汤，很好喝，想起了很多事${i}`, { id: `m${i}` })
  assert.equal(tunnel.tunnels.length, 0)
  assert.equal(tunnel.contacts.length, 299, '每条贴着最像的那条：连成一棵树')
  assert.equal(tunnel.group('m0').length, 300)
  assert.ok(JSON.stringify(tunnel.state()).length < 300 * 1000, '原来这个数量是 9 MB')
})

test('贴合传激活不损耗：想起一件，贴着的那件也一并亮起来（长度 0、宽度无限）', () => {
  const { tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  const active = new Map([['a', 1]])
  tunnel._spread_map(active)
  assert.ok(active.get('b') >= 0.85, `贴着的几乎不损耗：${active.get('b')}`)
  const touched = tunnel.spread([tunnel.node('a')])
  assert.ok(touched.some((n) => n.id === 'b'), '浮现的结果里有它')
})

test('贴合链：A–B–C 一路传过去；同一团的全算在内，不在团里的不算', () => {
  const { tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  tunnel.plant('又怕炉子烫着了手', { id: 'c' })
  tunnel.plant(uniq(7), { id: 'z' })
  assert.deepEqual(tunnel.group('c'), ['a', 'b', 'c'])
  assert.equal(tunnel.sameGroup('a', 'c'), true, '传递：同一团')
  assert.equal(tunnel.sameGroup('a', 'z'), false)
  assert.equal(tunnel.sameGroup('a', 'a'), false, '自己不是自己的对手')
})

test('算「有连接」：只贴着别的、没有隧道，也不是孤立的（不褪得更快，也不算新奇）', () => {
  const { clk, tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  tunnel.plant(uniq(3), { id: 'lone' })
  assert.equal(tunnel.linked('b'), true)
  assert.equal(tunnel.linked('lone'), false)
  clk.t += 30 * DAY
  tunnel.fade(30 * 24 * 60, { at: clk.t })
  // 同样的稳定度下：连着的按正常速度褪，孤立的 ×1.5 更快
  assert.ok(tunnel.node('b').keep > tunnel.node('lone').keep, `连着 ${tunnel.node('b').keep} > 孤立 ${tunnel.node('lone').keep}`)
})

test('贴着的不再长隧道：_grow 拒绝；REM 那类「远处连线」也不连已经贴着的', () => {
  const { tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  assert.equal(tunnel._grow('a', 'b', 9, 1, 'reach'), null)
  assert.equal(tunnel.tunnels.length, 0)
  tunnel.plant(uniq(5), { id: 'c' })
  assert.ok(tunnel._grow('a', 'c', 9, 1, 'reach'), '没贴着的照常长')
})

test('贴合（隧道用到又短又宽）：长度 ≤ 1.2、宽度 ≥ 6、长通了的 → fade 时并成贴合，隧道没了', () => {
  const { tunnel } = rig()
  tunnel.plant('我喜欢吃鱼', { id: 'a' })
  tunnel.plant('鱼汤很好喝', { id: 'b' })
  const t = tunnel.edge('a', 'b')
  delete t.tentative
  delete t.grow
  t.length = 1.2
  t.width = 6
  tunnel.fade(1)
  assert.equal(tunnel.tunnels.length, 0, '隧道并成了贴合')
  assert.equal(tunnel.touching('a', 'b'), true)
})

test('贴合的条件：不够短 / 不够宽 / 试探的 / 沉睡的 / 还没长通的，都不并', () => {
  const mk = (patch) => {
    const { tunnel } = rig()
    tunnel.plant('我喜欢吃鱼', { id: 'a' })
    tunnel.plant('鱼汤很好喝', { id: 'b' })
    const t = tunnel.edge('a', 'b')
    delete t.tentative; delete t.grow
    t.length = 1.2; t.width = 6
    Object.assign(t, patch)
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete t[k]
    tunnel.bond()
    return tunnel
  }
  assert.equal(mk({}).contacts.length, 1, '对照：条件齐了就并')
  assert.equal(mk({ length: 1.5 }).contacts.length, 0, '不够短')
  assert.equal(mk({ width: 5.5 }).contacts.length, 0, '不够宽')
  assert.equal(mk({ tentative: true }).contacts.length, 0, '试探的不算')
  assert.equal(mk({ dormant: true }).contacts.length, 0, '沉睡的不算')
  const growing = mk({ grow: { from: 'a', start: T0, end: T0 + 1e9 } })
  assert.equal(growing.contacts.length, 0, '还没长通的不算')
})

test('悲让贴合更容易：悲高时阈值放宽（长度 +1.5×悲、宽度 −2×悲）', () => {
  const run = (pull) => {
    const { tunnel } = rig({ pull: () => pull })
    tunnel.plant('我喜欢吃鱼', { id: 'a' })
    tunnel.plant('鱼汤很好喝', { id: 'b' })
    const t = tunnel.edge('a', 'b')
    delete t.tentative; delete t.grow
    t.length = 2.5; t.width = 4.5                  // 平时不够；悲 = 1 时阈值是 长 ≤ 2.7、宽 ≥ 4
    tunnel.bond()
    return tunnel.contacts.length
  }
  assert.equal(run(0), 0)
  assert.equal(run(1), 1)
  assert.equal(run(99), 1, '悲超出 0~1 按 1 算')
  assert.equal(run(NaN), 0, '不是数按 0')
})

test('空壳：内容褪光时不再贴着谁；装进新东西不带旧的贴合', () => {
  const { clk, tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  assert.equal(tunnel.contacts.length, 1)
  const a = tunnel.node('a')
  a.gistKeep = 0.04; a.keep = 0.04
  clk.t += 1000 * DAY
  tunnel.fade(60)
  assert.equal(tunnel.node('a').shell, true)
  assert.equal(tunnel.contacts.length, 0, '空壳的贴合放开了')
  assert.equal(tunnel.touching('a', 'b'), false)
  assert.deepEqual(tunnel.group('b'), ['b'])
})

test('state / loadState：贴合往返；老快照（没有 contacts）读得了；坏的丢掉；深拷贝', () => {
  const { tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  tunnel.plant('又怕炉子烫着了手', { id: 'c' })
  const saved = JSON.parse(JSON.stringify(tunnel.state()))
  assert.equal(saved.contacts.length, 2)
  const u = rig().tunnel
  assert.equal(u.loadState(saved), true)
  assert.deepEqual(u.state().contacts, saved.contacts)
  assert.deepEqual(u.group('a'), ['a', 'b', 'c'], '读回后分团也对')
  u.contacts[0][0] = 'x'
  assert.notDeepEqual(tunnel.contacts[0][0], 'x', '不共享引用')

  const old = { ...saved }; delete old.contacts
  const v = rig().tunnel
  assert.equal(v.loadState(old), true)
  assert.equal(v.contacts.length, 0, '老快照没有贴合：就是没有')

  const bad = { ...saved, contacts: [['a', 'b'], ['a', 'b'], ['b', 'a'], ['a', 'a'], ['a', 'nope'], ['x'], 'oops', null, [1, 2], ['a', 'c']] }
  const w = rig().tunnel
  w.loadState(bad)
  assert.deepEqual(w.contacts, [['a', 'b'], ['a', 'c']], '重复 / 自己贴自己 / 指向不存在的 / 形状不对的丢掉')
  const x = rig().tunnel
  x.loadState({ ...saved, contacts: 'garbage' })
  assert.deepEqual(x.contacts, [])
})

test('面板：summary / snapshot 里有贴合数', () => {
  const { tunnel } = rig()
  tunnel.plant('我怕炉子烫', { id: 'a' })
  tunnel.plant('我又怕炉子烫着', { id: 'b' })
  assert.equal(tunnel.summary().contacts, 1)
  assert.deepEqual(tunnel.snapshot().contacts, [['a', 'b']])
})

// ---- 竞争：同一团里互为对手 ----

test('对手：贴在同一团的互为对手，哪怕内容相似度不够；不在同一团的照旧只看相似度', () => {
  const { tunnel } = rig()
  const recall = createRecall({ tunnel, now: () => T0 })
  tunnel.plant(uniq(1), { id: 'a' })
  tunnel.plant(uniq(2), { id: 'b' })                       // 内容毫不相干
  recall.inhibit(new Map([['a', 0.9], ['b', 0.6]]), { learn: true })
  assert.equal(recall.inhibitions().length, 0, '不是对手：谁也不压谁，也不记抑制')
  tunnel.attach('a', 'b')                                  // 贴到一起
  recall.inhibit(new Map([['a', 0.9], ['b', 0.6]]), { learn: true })
  const inh = recall.inhibitions()
  assert.equal(inh.length, 1, '同一团：成了对手，最亮的压住另一件，记下一条抑制')
  assert.deepEqual([inh[0].kind, inh[0].from, inh[0].to], ['compete', 'a', 'b'])
})

// ---- 接进 brain ----

test('接线：说了几乎一样的话 → 贴着长，不算新奇；和什么都不像的才新奇', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-contacts-'))
  try {
    const brain = createBrain({ dataRoot: dir })
    let novel = 0
    const orig = brain.self.noteNovel
    brain.self.noteNovel = (...a) => { novel++; return orig(...a) }
    await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
    assert.equal(novel, 1, '第一句和什么都不像：新奇')
    await brain.receive({ windowId: 'A', payload: '我又怕炉子烫着' })
    assert.equal(novel, 1, '几乎一样：贴着长，不是新奇的')
    assert.equal(brain.tunnel.contacts.length, 1)
    assert.equal(brain.tunnel.tunnels.length, 0)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('接线：贴合进快照，重启后还在，分团也对', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-contacts-'))
  try {
    const a = createBrain({ dataRoot: dir })
    for (const t of ['我怕炉子烫', '我又怕炉子烫着', '又怕炉子烫着了手']) await a.receive({ windowId: 'A', payload: t })
    assert.ok(a.tunnel.contacts.length >= 2)
    a.watchdog.snapshot()
    const b = createBrain({ dataRoot: dir })
    assert.equal(b.watchdog.restore().ok, true)
    assert.deepEqual(b.tunnel.contacts, a.tunnel.contacts)
    const id = a.tunnel.nodes[0].id
    assert.deepEqual(b.tunnel.group(id), a.tunnel.group(id))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('接线：悲让贴合更容易——brain 把此刻的悲传给精神网', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-contacts-'))
  try {
    const brain = createBrain({ dataRoot: dir })
    brain.tunnel.plant('我喜欢吃鱼', { id: 'a' })
    brain.tunnel.plant('鱼汤很好喝', { id: 'b' })
    const t = brain.tunnel.edge('a', 'b')
    delete t.tentative; delete t.grow
    t.length = 1.6; t.width = 5.5
    assert.equal(brain.tunnel.bond(), 0, '平静时不够')
    for (let i = 0; i < 6; i++) brain.emotion.apply({ 悲: 0.25 }, { hold: 0.7 })
    const sad = brain.emotion.snapshot().dims.悲 || 0
    assert.ok(sad > 0.1, `悲起来了：${sad}`)
    // 阈值随悲放宽：长度 ≤ 1.2 + 1.5×悲、宽度 ≥ 6 − 2×悲。把隧道放在「平静时不够、悲着刚好」的位置
    t.length = 1.2 + 1.5 * sad - 0.05
    t.width = 6 - 2 * sad + 0.05
    assert.equal(brain.tunnel.bond(), 1, '悲时贴合了（brain 把此刻的悲传给了精神网）')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
