// test/experiences.test.js
// 单实例体验提交与总线通知。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../src/core/brain.js'

function freshRoot(prefix) { return mkdtempSync(join(tmpdir(), prefix)) }

test('单实例大脑按接收顺序即时提交体验', async () => {
  const root = freshRoot('lianxi-experiences-')
  try {
    const brain = createBrain({ dataRoot: root })
    const committed = []
    brain.bus.on('experience:committed', (event) => committed.push(event))

    const first = await brain.receive({ windowId: 'A', type: 'window:message', payload: '晚安' })
    const afterFirst = brain.status()
    assert.equal(first.ok, true)
    assert.equal(first.source, 'human')
    assert.equal(first.routed, 'human')
    assert.equal(afterFirst.memory, 1, 'receive resolve 时第一条体验已写入')
    assert.equal(afterFirst.experience.revision, first.revision)

    const second = await brain.receive({ windowId: 'B', type: 'window:message', payload: '长任务' })
    const status = brain.status()
    assert.equal(second.ok, true)
    assert.equal(second.source, 'human')
    assert.equal(second.routed, 'human')
    assert.equal(status.memory, 2, 'receive resolve 时第二条体验已写入')
    assert.ok(second.revision > first.revision, '提交修订号递增')
    assert.ok(first.memoryId && second.memoryId && first.memoryId !== second.memoryId, '每条体验都有独立记忆 id')
    assert.deepEqual(committed.map(({ windowId, revision, memoryId, source }) => ({ windowId, revision, memoryId, source })), [
      { windowId: 'A', revision: first.revision, memoryId: first.memoryId, source: 'human' },
      { windowId: 'B', revision: second.revision, memoryId: second.memoryId, source: 'human' },
    ], '事件按提交顺序携带对应体验')
    assert.equal(status.experience.revision, second.revision)
    assert.equal(status.experience.source, 'human')
    assert.ok(Object.hasOwn(status.experience, 'at'), '状态携带最近体验时间')
    assert.ok(Object.hasOwn(status.experience, 'processing'), '状态暴露当前处理状态')
    assert.equal(status.config.engineEnabled, true, '配置应已加载')
    assert.ok('emotion' in status, '状态仍包含情绪子系统')

    const automation = await brain.receive({ windowId: 'cron', payload: 'ping', source: 'automation' })
    assert.equal(automation.source, 'automation')
    assert.equal(brain.status().memory, 2, '自动化输入不写入情景记忆')
    assert.equal(brain.status().experience.revision, second.revision, '自动化输入不增加体验修订号')
    assert.equal(committed.length, 2, '自动化输入不发出体验提交事件')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('事件总线能跨窗口通知原始消息', async () => {
  const root = freshRoot('lianxi-experiences-bus-')
  try {
    const brain = createBrain({ dataRoot: root })
    let heard = null
    brain.bus.on('window:message', ({ windowId, payload }) => {
      heard = { windowId, payload }
    })
    const result = await brain.receive({ windowId: 'A', type: 'window:message', payload: '晚安' })
    assert.deepEqual(heard, { windowId: 'A', payload: '晚安' }, '总线应把事件广播给订阅者')
    assert.equal(result.ok, true)
    assert.equal(brain.status().memory, 1, '订阅者收到消息时体验已提交')
  } finally { rmSync(root, { recursive: true, force: true }) }
})
