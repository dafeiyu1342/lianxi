import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

test('倾听状态随实际处理开始与结束，异常、撤销和重复消息不留残影', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-presence-'))
  writeFileSync(join(root, 'config.json'), JSON.stringify({ modelEnabled: false, embedMode: 'off', sleepEnabled: false }))
  const brain = createBrain({ dataRoot: root })
  t.after(() => {
    brain.store.close()
    rmSync(root, { recursive: true, force: true })
  })
  const events = []
  const input = { windowId: 'test-private', eventId: 'first', payload: '只用于测试的私聊消息' }
  brain.bus.on('experience:processing', (event) => events.push([event, brain.view().experience.processing]))
  const expected = [[{ processing: true }, true], [{ processing: false }, false]]
  for (const action of ['first', 'abort', 'error']) {
    const controller = new AbortController()
    const wait = Promise.withResolvers()
    const started = Promise.withResolvers()
    const off = brain.bus.on('experience:processing', () => started.resolve())
    const turn = brain.receive({ ...input, eventId: action, judged: wait.promise, meaning: [], signal: controller.signal })
    await started.promise
    off()
    assert.deepEqual(events, expected.slice(0, 1))
    if (action === 'error') {
      wait.reject(new Error('synthetic error'))
      await assert.rejects(turn, /synthetic error/)
    } else {
      if (action === 'abort') controller.abort()
      wait.resolve(null)
      const result = await turn
      assert.equal(action === 'abort' ? result.disabled : result.ok, true)
    }
    assert.deepEqual(events, expected)
    assert.equal(brain.view().revision, 1)
    events.length = 0
  }
  assert.equal((await brain.receive(input)).duplicate, true)
  await brain.receive({ ...input, source: 'automation' })
  assert.deepEqual(events, [])
})
