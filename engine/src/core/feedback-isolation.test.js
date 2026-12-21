import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBrain } from './brain.js'

function make(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-feedback-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({ embedMode: 'off', modelEnabled: false }))
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }))
  return () => {
    const brain = createBrain({ dataRoot })
    t.after(() => { if (brain.store.isOpen) brain.store.close() })
    return brain
  }
}

const A = 'web:fictional-first-person'
const B = 'web:fictional-second-person'
const react = (brain, windowId, feelings) => brain.receive({ windowId, payload: '收到', judged: { feelings } })

for (const work of [false, true]) {
  test(`重启后会话 B 不能替 A 的道歉作出反馈（工作模式 ${work}）`, async (t) => {
    const open = make(t)
    const first = open()
    first.noteReply('抱歉，我弄错了', { windowId: A })
    assert.ok(!JSON.stringify(first.consequence.state()).includes(A))
    first.watchdog.snapshot()
    first.store.close()

    const next = open()
    assert.ok(next.watchdog.restore().ok)
    next.config.workModeEnabled = work
    await react(next, B, { 喜: 0.5 })
    assert.equal(next.consequence.expect(['sorry']), 0)
    assert.equal(next.self.needLevels().understood, null)
    assert.ok(next.consequence.pending())
    await react(next, A, { 喜: 0.5 })
    assert.ok(next.consequence.expect(['sorry']) > 0)
    assert.ok(next.self.needLevels().understood > 0.5)
    assert.ok(!next.consequence.pending())
  })
}

test('两个窗口同时等待回应，只学习各自的下一句，工具结果不占用这个机会', async (t) => {
  const brain = make(t)()
  brain.noteReply('抱歉', { windowId: A })
  brain.noteReply('你觉得呢？', { windowId: B })
  brain.noteWork('检查通过', { windowId: B })
  await react(brain, A, { 悲: 0.5 })
  assert.ok(brain.consequence.expect(['sorry']) < 0)
  assert.equal(brain.consequence.expect(['ask']), 0)
  await react(brain, B, { 喜: 0.5 })
  assert.ok(brain.consequence.expect(['ask']) > 0)
  assert.ok(!brain.consequence.pending())
})

test('不同会话交替工作，各自最近一次工具成败互不覆盖，重启后只给原窗口', async (t) => {
  const open = make(t)
  let brain = open()
  const resume = () => {
    brain.config.workModeEnabled = true
    brain.config.privateSessionGroups = [[A, B]]
  }
  const status = (windowId) => brain.cognition.render({ windowId, message: '有结果了吗' })
  resume()
  brain.noteWork(null, { windowId: A, eventId: 1, ok: false })
  brain.noteWork('修改文件', { windowId: B, eventId: 2, ok: true })
  assert.match(status(A), /工具操作失败/)
  assert.doesNotMatch(status(A), /工具操作成功|工作进展顺利|工作推进顺利/)
  assert.match(status(B), /工具操作成功/)
  assert.doesNotMatch(status('unrelated'), /工具操作/)
  brain.watchdog.snapshot()
  brain.store.close()
  brain = open()
  assert.ok(brain.watchdog.restore().ok)
  resume()
  await react(brain, A, {})
  assert.match(status(A), /工具操作失败/)
  assert.match(status(B), /工具操作成功/)
  brain.noteWork('重试', { windowId: A, eventId: 3, ok: true })
  assert.match(status(A), /工具操作成功/)
  assert.doesNotMatch(status(A), /工具操作失败/)
})

test('没有会话归属的旧回复重启后不能由首个窗口认领', async (t) => {
  const open = make(t)
  const first = open()
  first.noteReply('抱歉')
  first.watchdog.snapshot()
  first.store.close()
  const restored = open()
  assert.ok(restored.watchdog.restore().ok)
  await react(restored, B, { 喜: 0.5 })
  assert.equal(restored.consequence.expect(['sorry']), 0)
})
