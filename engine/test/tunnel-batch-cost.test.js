import test from 'node:test'
import assert from 'node:assert/strict'
import { createTunnel } from '../src/memory/tunnel.js'

const graph = () => createTunnel({ now: () => 1700000000000 })

test('追加贴合只更新两端，查重和连通判断不为每次追加重扫旧边', () => {
  const t = graph()
  for (const id of ['a','b',...Array.from({length:64}, (_,i) => 'c' + i)]) t.plant('word_' + id, { id })
  t.attach('a', 'b')
  const first = t.contacts[0]
  let reads = 0
  Object.defineProperty(first, 0, { get() { reads++; return 'a' } })
  for (let i = 0; i < 64; i++) {
    const id = 'c' + i
    assert.equal(t.attach('b', id), true)
    assert.equal(t.attach(id, 'b'), false)
    assert.ok(t.touching(id, 'b') && t.linked(id))
  }
  assert.ok(reads <= 1, `首条边被重新读取 ${reads} 次`)
  assert.equal(t.group('a').length, 66)
  assert.equal(t.sameGroup('c0', 'c63'), true)
  assert.equal(t.touching('c0', 'c63'), false)
})

test('无同区空壳时不遍历隧道；复用仍排除亮边，优先近邻数量再比清空时间', () => {
  const t = graph()
  for (const id of ['near','lit','old','recent','tied']) t.plant('word_' + id, { id })
  let reads = 0
  t.tunnels.push({ a:'lit', b:'near', length:2, width:1, get dormant() { reads++; return false } })
  t.plant('unrelated', { id:'new' })
  assert.equal(reads, 0)
  for (const [i,id] of ['lit','old','recent','tied'].entries()) {
    Object.assign(t.node(id), { shell:true, emptiedAt:i+1 })
  }
  t.tunnels.push({ a:'tied', b:'near', length:2, width:1, dormant:true })
  assert.equal(t.plant('word_near', { id:'first' }).id, 'tied')
  assert.equal(t.plant('different', { id:'second' }).id, 'old')
  assert.ok(t.node('lit').shell && t.node('recent').shell)
})

test('载入、拆分、重新贴合、清空及旧快照都刷新同一份索引', () => {
  const t = graph()
  for (const id of ['a','b','c','d']) t.plant('word_' + id, { id })
  const state = t.state()
  state.contacts = [['b','a'],['a','b'],['b','c'],['d','d'],['a','gone']]
  assert.ok(t.loadState(state))
  assert.deepEqual(t.contacts, [['b','a'],['b','c']])
  assert.deepEqual(t.group('c'), ['a','b','c'])
  assert.equal(t.detachMemories(new Set(['b'])), 1)
  assert.ok(!t.touching('b','a') && !t.linked('c') && !t.sameGroup('a','c'))
  assert.ok(t.attach('a','d') && t.attach('d','c'))
  assert.deepEqual(t.group('c'), ['a','c','d'])
  assert.ok(t.attach('a','c'))
  t.contacts.length = 0
  assert.ok(!t.touching('a','c') && !t.sameGroup('d','c') && !t.linked('d'))
  assert.ok(t.attach('a','d'))
  assert.ok(t.loadState({ nodes: [], tunnels: [] }))
  assert.ok(!t.linked('a') && !t.touching('a','d'))
  assert.ok(t.loadState({ nodes: state.nodes, tunnels: [] }))
  assert.deepEqual(t.group('a'), ['a'])
})

test('成壳、复用、迁移和按新来源撤回不残留旧贴合', () => {
  const t = graph()
  for (const id of ['a','b','c']) t.plant('word_' + id, { id })
  t.attach('a','b')
  assert.deepEqual(t.group('a'), ['a','b'])
  t.node('b').gistKeep = .04
  t.fade(0)
  assert.ok(t.node('b').shell && !t.touching('a','b') && !t.linked('a'))
  const reused = t.plant('word_c', { id: 'fresh' })
  assert.equal(reused.id, 'b')
  assert.ok(t.touching('c','b') && !t.sameGroup('a','b'))
  const home = t.move(reused, 'prefrontal')
  assert.ok(t.attach(home.id, 'c') && t.sameGroup('b', home.id))
  assert.equal(t.detachMemories(new Set(['b'])), 0)
  assert.equal(t.detachMemories(new Set(['fresh'])), 2)
  assert.ok(!t.node('b') && !t.node(home.id) && !t.linked('c'))
  assert.deepEqual(t.group('c'), ['c'])
})

test('亲和度沿用旧分词、去重和最短分母，同分取最先出现的节点，合并隧道仍判重', () => {
  const t = graph()
  assert.equal(t.affinity('我的你', '你的我'), 0)
  assert.equal(t.affinity('甲甲乙 abc abc', '甲乙 xyz'), 2 / 4)
  assert.equal(t.affinity('ABC abc', 'abc'), 1)
  for (const id of ['z','a']) t.plant('red blue', { id, joinAt: 2 })
  t.plant('red blue', { id: 'x' })
  assert.deepEqual(t.contacts, [['z','x']])
  assert.deepEqual(t.group('x'), ['x','z'])
  const edge = t.edge('z','a')
  Object.assign(edge, { length: 1, width: 8, tentative: false })
  assert.equal(t.bond(), 1)
  assert.ok(t.touching('a','z') && !t.attach('z','a'))
  assert.deepEqual(t.group('x'), ['a','x','z'])
})
