// src/core/nerve-route.test.js
// 神经分流 + 传出路由纯逻辑（规格 v1.3 G3 / G5）。
//
// 验收：V7（传出路由）、V8（disposed fallback）、V11（schedule 不进 receive）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { routeIncoming, pickOutgoing, INCOMING_ROUTES } from './nerve-route.js'

const mk = (over) => ({ id: 'a', status: 'idle', lastActiveAt: 100, followup: () => {}, ...over })

test('G5 分流：user / user-rpc 进脑（receive）', () => {
  assert.equal(routeIncoming('user'), 'receive')
  assert.equal(routeIncoming('user-rpc'), 'receive')
})

test('V11：schedule 等自动化来源不进脑（→ drop，接线层丢弃）', () => {
  for (const kind of ['schedule', 'companion-self', 'fish-world', 'webhook']) {
    assert.equal(routeIncoming(kind), 'drop', `${kind} 不进 receive`)
  }
  assert.notEqual(routeIncoming('schedule'), 'receive', 'schedule 明确不进真人体验提交')
})

test('G5 分流：未知来源 / 空 → 丢弃', () => {
  assert.equal(routeIncoming('unknown-thing'), 'drop')
  assert.equal(routeIncoming(null), 'drop')
  assert.equal(routeIncoming(undefined), 'drop')
})

test('V7 传出路由：lastActiveAt 优先', () => {
  const agents = [mk({ id: 'old', lastActiveAt: 100 }), mk({ id: 'new', lastActiveAt: 200 })]
  assert.equal(pickOutgoing(agents).id, 'new', '最近活跃的优先')
})

test('V7：idle 优先于 working（即使 working 的 lastActiveAt 更新）', () => {
  const agents = [
    mk({ id: 'busy', status: 'working', lastActiveAt: 300 }),
    mk({ id: 'free', status: 'idle', lastActiveAt: 100 }),
  ]
  assert.equal(pickOutgoing(agents).id, 'free', '空闲的先')
})

test('V8 disposed fallback：已销毁的 agent 被过滤', () => {
  const agents = [
    mk({ id: 'dead', disposed: true, lastActiveAt: 999 }),
    mk({ id: 'alive', lastActiveAt: 100 }),
  ]
  assert.equal(pickOutgoing(agents).id, 'alive', 'disposed 的被过滤，fallback 到活的')
})

test('V8：全部 disposed → null', () => {
  assert.equal(pickOutgoing([mk({ id: 'dead', disposed: true })]), null)
})

test('G3：只挑顶层会话，子代理不抢话', () => {
  const agents = [
    mk({ id: 'sub', lastActiveAt: 999, session: { header: { delegationDepth: 1 } } }),
    mk({ id: 'top', lastActiveAt: 100, session: { header: { delegationDepth: 0 } } }),
  ]
  assert.equal(pickOutgoing(agents).id, 'top', '子代理（delegationDepth>0）被排除')
})

test('G3：没有 followup 方法的 agent 不能作为目标', () => {
  assert.equal(pickOutgoing([{ id: 'no-followup', status: 'idle', lastActiveAt: 100 }]), null)
})

test('G3：空列表 / 非数组 → null', () => {
  assert.equal(pickOutgoing([]), null)
  assert.equal(pickOutgoing(null), null)
  assert.equal(pickOutgoing(undefined), null)
})
