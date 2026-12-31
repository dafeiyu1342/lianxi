import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../panel/src/index.js'
import { EngineHost } from '../panel/src/engine.js'
import { groupSessionFallback } from '../panel/src/onebot.js'
import { groupSession } from '../engine/src/core/nerve-route.js'

test('群聊 agent/created 调用 tools.restrict 过滤非群聊工具，私聊不过滤，卸载释放监听', async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-grp-tools-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false, embedMode: 'off', backupEnabled: false, sleepEnabled: false, speakEnabled: false,
  }))
  const emitter = new EventEmitter()
  const disposers = []
  const ctx = {
    logger: { warn() {}, info() {} },
    effect(fn) { const d = fn?.(); if (typeof d === 'function') disposers.push(d); return () => {} },
    on(ev, fn) { emitter.on(ev, fn); return () => emitter.off(ev, fn) },
    inject(_deps, fn) { fn(ctx) },
    tools: { register() { return () => {} } },
    systemPrompt: { section() { return () => {} }, context() { return () => {} }, refreshContext() {} },
    webServer: { register() { return () => {} } },
    agents: { list: () => [] },
  }
  await apply(ctx, { dataRoot })
  t.after(async () => {
    for (const d of disposers.reverse()) await d()
    assert.equal(emitter.listenerCount('agent/created'), 0, '卸载时须释放监听')
    rmSync(dataRoot, { recursive: true, force: true })
  })

  const grpDenied = []
  const privDenied = []
  for (const fn of emitter.listeners('agent/created')) {
    await fn({ agent: { id: 'onebot-group-123456', ctx: { tools: { restrict: ({ deny }) => grpDenied.push(...deny) } } } })
    await fn({ agent: { id: 'onebot-private-654321', ctx: { tools: { restrict: ({ deny }) => privDenied.push(...deny) } } } })
  }
  assert.deepEqual(grpDenied.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_paint', 'lianxi_state'])
  assert.deepEqual(privDenied, [])
})

test('群聊工具过滤优先读 agent.session.id、支持多段前缀、覆盖热重载存活 agent 并捕获 restrict 异常', async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-grp-tools-r2-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false, embedMode: 'off', backupEnabled: false, sleepEnabled: false, speakEnabled: false,
  }))
  const emitter = new EventEmitter()
  const disposers = []
  const warnings = []
  const preExistingDenied = []
  const ctx = {
    logger: { warn: (m) => warnings.push(String(m)), info() {} },
    effect(fn) { const d = fn?.(); if (typeof d === 'function') disposers.push(d); return () => {} },
    on(ev, fn) { emitter.on(ev, fn); return () => emitter.off(ev, fn) },
    inject(_deps, fn) { fn(ctx) },
    tools: { register() { return () => {} } },
    systemPrompt: { section() { return () => {} }, context() { return () => {} }, refreshContext() {} },
    webServer: { register() { return () => {} } },
    agents: {
      list: () => [{ id: 'pre-uuid', session: { id: 'dsh-onebot-group-999' }, ctx: { tools: { restrict: ({ deny }) => preExistingDenied.push(...deny) } } }],
    },
  }
  await apply(ctx, { dataRoot })
  t.after(async () => {
    for (const d of disposers.reverse()) await d()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  assert.deepEqual(preExistingDenied.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_paint', 'lianxi_state'], '热重载前已存活群聊须补封')

  const uuidGrp = [], grpNamedPriv = [], hyphenGrp = []
  for (const fn of emitter.listeners('agent/created')) {
    await fn({ agent: { id: 'agent-uuid-1111', session: { id: 'onebot-group-123456' }, ctx: { tools: { restrict: ({ deny }) => uuidGrp.push(...deny) } } } })
    await fn({ agent: { id: 'group-helper-1', session: { id: 'onebot-private-654321' }, ctx: { tools: { restrict: ({ deny }) => grpNamedPriv.push(...deny) } } } })
    await fn({ agent: { id: 'a2', session: { id: 'dsh-onebot-group-123456' }, ctx: { tools: { restrict: ({ deny }) => hyphenGrp.push(...deny) } } } })
    await assert.doesNotReject(async () => {
      await fn({ agent: { id: 'a3', session: { id: 'onebot-group-err' }, ctx: { tools: { restrict: () => { throw new Error('restrict-boom') } } } } })
    })
  }
  assert.deepEqual(uuidGrp.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_paint', 'lianxi_state'])
  assert.deepEqual(grpNamedPriv, [], '私聊 session 不得因 agent.id 含 group- 而误封')
  assert.deepEqual(hyphenGrp.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_paint', 'lianxi_state'])
  assert.ok(warnings.some((w) => w.includes('群聊工具过滤失败')))
})

test('按 agent 实例限制工具，重复通知、销毁、重建和卸载各自只释放一次', async t => {
  t.mock.method(EngineHost.prototype, 'start', async function () {
    this.brain = { config: { engineEnabled: true }, view: () => ({}) }
  })
  const emitter = new EventEmitter()
  const disposers = []
  const events = []
  function group(label, id = 'dsh-onebot-group-same') {
    return { id: 'group-same', session: { id }, ctx: { tools: {
      restrict({ deny }) {
        assert.deepEqual([...deny].sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_paint', 'lianxi_state'])
        events.push('bind ' + label)
        return () => { events.push('drop ' + label) }
      },
    } } }
  }
  const first = group('first')
  const second = group('second')
  const ctx = {
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    on(name, fn) { emitter.on(name, fn); return () => emitter.off(name, fn) },
    agents: { list: () => [first, first] },
    webServer: { register: () => () => {} },
  }
  await apply(ctx, {})
  try {
    emitter.emit('agent/created', { agent: first })
    emitter.emit('agent/created', { agent: group('private', 'onebot-private-123-agent-group-demo') })
    assert.deepEqual(events, ['bind first'])
    emitter.emit('agent/disposed', { agent: first })
    emitter.emit('agent/created', { agent: second })
    emitter.emit('agent/disposed', { agent: first })
    assert.deepEqual(events, ['bind first', 'drop first', 'bind second'])
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
  assert.deepEqual(events, ['bind first', 'drop first', 'bind second', 'drop second'])
  assert.equal(emitter.listenerCount('agent/created'), 0)
  assert.equal(emitter.listenerCount('agent/disposed'), 0)
})

test('群聊判定与旧宿主兼容路径一致，合法 OneBot 私聊中的 group 仅是后缀', () => {
  for (const id of ['group:demo', 'onebot-group-123', 'dsh-onebot-group-123', 'service:onebot:group:demo',
    'onebot-private-invalid-group-demo', 'onebot-private-123-group-' + 'x'.repeat(59)]) {
    assert.equal(groupSession(id), true, id)
    assert.equal(groupSessionFallback(id), true, id)
  }
  for (const id of ['web:demo', 'onebot-private-123', 'onebot-private-123-group',
    'onebot-private-123-agent-group-demo', 'onebot-private-123-group-' + 'x'.repeat(58)]) {
    assert.equal(groupSession(id), false, id)
    assert.equal(groupSessionFallback(id), false, id)
  }
})
