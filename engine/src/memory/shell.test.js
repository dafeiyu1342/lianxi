// src/memory/shell.test.js
// 空壳复用的正确性（规格 2.1）：空壳不浮现、复用不带旧痕迹、记忆库关联（memId）、
// 视觉细节褪得快、疤（scars）、绕路捷径（detours）、旧数据补发育史。
// 这些是「写好了但没真起作用」的那一类：机制在，主路径没兑现。这里逐条锁住。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createTunnel } from './tunnel.js'
import { createRecall } from './recall.js'

const DAY = 86400e3

/** 把一个节点褪成空壳（细节和要旨都褪过 gone）。 */
function makeShell(t, n, at = 400 * DAY) {
  n.keep = 0.04
  n.gistKeep = 0.04
  t.fade(1, { at })
  return n
}

test('空壳不浮现：surface / resolve / spread 都不把空壳当内容', () => {
  const t = createTunnel()
  const a = t.plant('我喜欢吃鱼', { id: 'a', at: 0 })
  const b = t.plant('鱼汤很好喝', { id: 'b', at: 0 })
  // a 褪成空壳，但和 b 的隧道还亮着（激活会沿隧道传到 a）
  makeShell(t, a)
  assert.equal(a.shell, true)
  const rec = createRecall({ tunnel: t })
  const r = rec.surface('鱼汤', { cue: 1 })
  assert.ok(!r.items.some((i) => i.id === 'a'), '空壳不该出现在浮现结果里')
  // spread 也不该把空壳当 touched
  const seeds = t.recall('鱼汤', { at: 400 * DAY })
  const touched = t.spread(seeds, { at: 400 * DAY })
  assert.ok(!touched.some((n) => n.id === 'a'), 'spread 不该点亮空壳')
  // resolve（走神共用）也不带空壳
  const active = new Map([['b', 1]])
  const rr = rec.resolve(active, { learn: false })
  assert.ok(!rr.items.some((i) => i.id === 'a'), 'resolve 不该带空壳')
})

test('空壳复用：旧情境/捕获/放下标记不带进新内容；memId 指向新记忆库记录', () => {
  const t = createTunnel()
  const a = t.plant('旧的事', { id: 'mem-old', at: 0 })
  makeShell(t, a)
  // 给空壳挂上旧内容留下的痕迹
  a.ctx = ['x', 'y']
  a.captured = 123
  a.letGo = true
  a.reevoked = { n: 2, at: 1 }
  a.affectAt = 5
  a.practiced = '2026-01-01'
  const b = t.plant('新的事', { id: 'mem-new', at: 500 * DAY })
  assert.equal(b.id, a.id, '复用空壳：神经元 id 不变')
  assert.equal(b.shell, false)
  assert.equal(b.memId, 'mem-new', '新内容的记忆库 id 记在 memId 上')
  for (const k of ['ctx', 'captured', 'letGo', 'reevoked', 'affectAt', 'practiced']) {
    assert.equal(b[k], undefined, `旧痕迹 ${k} 不该带进新内容`)
  }
})

test('空壳复用：没有新记忆库 id 时不留 memId（精神网自种的产品）', () => {
  const t = createTunnel()
  const a = t.plant('旧的事', { at: 0 })
  makeShell(t, a)
  const b = t.plant('新的事', { at: 500 * DAY })   // 不传 id
  assert.equal(b.id, a.id)
  assert.equal(b.memId, undefined)
})

test('视觉细节褪得快：腹侧视觉区的 keep 比别处褪得快，要旨照常', () => {
  const t = createTunnel()
  const vis = t.plant('看到的画面', { id: 'v', at: 0 })
  const plain = t.plant('普通的事', { id: 'p', at: 0 })
  vis.region = 'occipital'
  plain.region = 'hippocampus'
  vis.stability = plain.stability = 30
  vis.keep = plain.keep = 1
  vis.gistKeep = plain.gistKeep = 1
  t.fade(30 * 24 * 60, { at: 30 * DAY })   // 30 天
  assert.ok(vis.keep < plain.keep, '视觉细节褪得更快')
  assert.ok(Math.abs(vis.gistKeep - plain.gistKeep) < 1e-6, '要旨褪速一样（大意留得久）')
})

test('疤：沉睡隧道久不用被忘掉，留一条疤；再连上时照着疤找回一部分强度', () => {
  const t = createTunnel({ now: () => 0 })
  t.plant('我喜欢吃鱼', { id: 'a', at: 0 })
  t.plant('鱼汤很好喝', { id: 'b', at: 0 })
  const edge = t.edge('a', 'b')
  assert.ok(edge, '先有一条隧道')
  // 让它长通、定型、用过几次（有强度可找回），然后沉睡
  edge.settled = true
  delete edge.tentative
  edge.uses = 5
  edge.peak = 6
  edge.best = 2
  edge.width = 6
  edge.length = 2
  edge.lastUsed = 0
  edge.dormant = true
  // 久不用（超过 SCAR_FORGET_DAYS）：删掉留疤
  t.fade(1, { at: 200 * DAY })
  assert.equal(t.edge('a', 'b'), undefined, '久不用的沉睡隧道被忘掉')
  assert.ok(t.scars.some((s) => (s.a === 'a' && s.b === 'b') || (s.a === 'b' && s.b === 'a')), '留下疤')
  // 再连上：照着疤 revive，找回一部分原来的使用次数
  const regrown = t._grow('a', 'b', 5, 1, 'learn')
  assert.ok(regrown, '再连上应长回来')
  assert.ok(regrown.uses > 0, '照着疤找回一部分原来的强度')
  assert.equal(t.scars.length, 0, '疤用掉了')
})

test('绕路：从一头到另一头绕够 3 次，两头之间直接长出捷径', () => {
  const t = createTunnel()
  t.plant('甲', { id: 'a', at: 0 })
  t.plant('乙', { id: 'b', at: 0 })
  assert.ok(!t.edge('a', 'b'), '本来没有直接连接')
  assert.equal(t.noteDetour('a', 'b', { distance: 6, narrowest: 2 }), null)
  assert.equal(t.noteDetour('a', 'b', { distance: 6, narrowest: 2 }), null)
  const shortcut = t.noteDetour('a', 'b', { distance: 6, narrowest: 2 })
  assert.ok(shortcut, '第 3 次绕路长出捷径')
  assert.ok(t.edge('a', 'b'), '两头之间有了直接隧道')
})

test('补发育史：旧数据有神经元但脑区没发育记录，loadState 补上（标 backfilled）', () => {
  const t = createTunnel()
  const ok = t.loadState({
    nodes: [{ id: 'x', text: '一条旧记忆', region: 'temporal', keep: 1, at: 0 }],
    tunnels: [],
    development: {},
  })
  assert.equal(ok, true)
  const dev = t.development.regions
  assert.ok(dev.temporal, '有神经元的区补上发育记录')
  assert.equal(dev.temporal.backfilled, true, '补出来的标明是补的，不是经历长出来的')
  assert.ok(dev.hippocampus, '天生区还在')
})

test('疤和绕路计数进快照，重启后还在', () => {
  const t = createTunnel()
  t.plant('甲', { id: 'a', at: 0 })
  t.plant('乙', { id: 'b', at: 0 })
  t.noteDetour('a', 'b', { distance: 6 })
  t.noteDetour('a', 'b', { distance: 6 })
  const s = t.state()
  assert.equal(s.detours['a|b'], 2)
  const t2 = createTunnel()
  t2.loadState(s)
  assert.equal(t2.detours['a|b'], 2, '绕路计数恢复')
  // 恢复后再绕一次就长捷径（计数接着算）
  assert.ok(t2.noteDetour('a', 'b', { distance: 6 }), '恢复后第 3 次长捷径')
})
