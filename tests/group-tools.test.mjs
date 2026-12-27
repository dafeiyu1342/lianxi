import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../panel/src/index.js'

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
  assert.deepEqual(grpDenied.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_state'])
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
  assert.deepEqual(preExistingDenied.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_state'], '热重载前已存活群聊须补封')

  const uuidGrp = [], grpNamedPriv = [], hyphenGrp = []
  for (const fn of emitter.listeners('agent/created')) {
    await fn({ agent: { id: 'agent-uuid-1111', session: { id: 'onebot-group-123456' }, ctx: { tools: { restrict: ({ deny }) => uuidGrp.push(...deny) } } } })
    await fn({ agent: { id: 'group-helper-1', session: { id: 'onebot-private-654321' }, ctx: { tools: { restrict: ({ deny }) => grpNamedPriv.push(...deny) } } } })
    await fn({ agent: { id: 'a2', session: { id: 'dsh-onebot-group-123456' }, ctx: { tools: { restrict: ({ deny }) => hyphenGrp.push(...deny) } } } })
    await assert.doesNotReject(async () => {
      await fn({ agent: { id: 'a3', session: { id: 'onebot-group-err' }, ctx: { tools: { restrict: () => { throw new Error('restrict-boom') } } } } })
    })
  }
  assert.deepEqual(uuidGrp.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_state'])
  assert.deepEqual(grpNamedPriv, [], '私聊 session 不得因 agent.id 含 group- 而误封')
  assert.deepEqual(hyphenGrp.sort(), ['lianxi_draw', 'lianxi_jot', 'lianxi_state'])
  assert.ok(warnings.some((w) => w.includes('群聊工具过滤失败')))
})
