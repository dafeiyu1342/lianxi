// test/work-note.mjs
// Safe attribution of successful work-mode tool calls to their Session.

import test from 'node:test'
import assert from 'node:assert/strict'
import { createWorkNote, describeTool } from '../src/work-note.js'

function mockBrain(workModeEnabled = true) {
  const calls = []
  return {
    config: { workModeEnabled },
    calls,
    noteWork: (summary, options) => { calls.push({ summary, options }); return { id: 'n' + calls.length } },
  }
}

const call = (name, args, callId = 'c1') => ({
  type: 'tool/call',
  data: { name, arguments: JSON.stringify(args), callId },
})
const result = (callId = 'c1', { isError = false, sourceCallId = callId } = {}) => ({
  type: 'tool/result',
  data: { message: { toolCallId: callId, source: { kind: 'tool', callId: sourceCallId }, isError, content: [] } },
})
const noted = (brain) => brain.calls.filter((call) => call.options.ok === true)
const failed = (brain) => brain.calls.filter((call) => call.options.ok === false)

test('改文件 → 只记安全文件名，并带会话与调用 ID', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('edit', { file_path: '/fixture/project/src/app.js', content: 'TOKEN=secret-value' }), 'session-a')
  wn.onEvent(result(), 'session-a')
  assert.equal(noted(brain).length, 1)
  assert.equal(noted(brain)[0].summary, '修改文件：app.js')
  assert.deepEqual(noted(brain)[0].options, { windowId: 'session-a', eventId: 'c1', ok: true })
  assert.doesNotMatch(JSON.stringify(brain.calls), /secret-value|\/fixture\/project/)
})

test('读工具和未知来源工具不产生记忆', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  for (const name of ['read', 'grep', 'glob', 'cat', 'vendor_private_tool']) {
    wn.onEvent(call(name, { path: '/root', pattern: 'private' }), 'session-a')
    wn.onEvent(result(), 'session-a')
  }
  assert.equal(brain.calls.length, 0)
})

test('内建对象属性名不会被误识别为工具或插件动作', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('toString', {}, 'prototype-call'), 'session-a')
  wn.onEvent(call('plugin_manager', { action: 'toString', target: 'safe-plugin' }, 'prototype-action'), 'session-a')
  assert.equal(brain.calls.length, 0)
})

test('ls / cat 这类只看的命令不记', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  for (const command of ['ls -la', 'cat package.json', 'grep foo', 'find . -name x']) {
    wn.onEvent(call('bash', { command }), 'session-a')
    wn.onEvent(result(), 'session-a')
  }
  assert.equal(brain.calls.length, 0)
})

test('版本查询和 sed 只读参数不记，修改参数可记', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  for (const command of ['npm -v', 'node --version', 'sed -n 1,2p file.js']) {
    wn.onEvent(call('bash', { command }), 'session-a')
    wn.onEvent(result(), 'session-a')
  }
  assert.equal(brain.calls.length, 0)
  wn.onEvent(call('bash', { command: 'sed -i s/a/b/ file.js' }, 'edit-sed'), 'session-a')
  wn.onEvent(result('edit-sed'), 'session-a')
  assert.equal(noted(brain)[0].summary, '执行命令：sed')
})

test('修改命令只保留命令动词', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('bash', { command: 'rm -rf /tmp/junk && npm install secret-package --token=abc123' }), 'session-a')
  wn.onEvent(result(), 'session-a')
  assert.equal(noted(brain)[0].summary, '执行命令：rm')
  assert.doesNotMatch(JSON.stringify(brain.calls), /\/tmp\/junk|secret-package|abc123|npm install/)
})

test('失败结果以 ok:false 记录，不把意图存成成功', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('bash', { command: 'npm install broken-package' }), 'session-a')
  wn.onEvent(result('c1', { isError: true }), 'session-a')
  assert.equal(noted(brain).length, 0)
  assert.deepEqual(failed(brain)[0], {
    summary: null,
    options: { windowId: 'session-a', eventId: 'c1', ok: false },
  })
  assert.doesNotMatch(JSON.stringify(brain.calls), /broken-package/)
})

test('插件操作保留类别和安全插件标识', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('plugin_manager', { action: 'install_bundle', target: '@local/lianxi-panel' }), 'session-a')
  wn.onEvent(result(), 'session-a')
  assert.equal(noted(brain)[0].summary, '安装插件：@local/lianxi-panel')
})

test('定时任务不保存标题内容', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('schedule_create', { title: '备份并发送 token=super-secret' }), 'session-a')
  wn.onEvent(result(), 'session-a')
  assert.equal(noted(brain)[0].summary, '新增定时任务')
  assert.doesNotMatch(JSON.stringify(brain.calls), /super-secret/)
})

test('按会话和 callId 关联，并支持相同 ID 并发', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('edit', { file_path: '/a/first.js' }, 'same-id'), 'session-a')
  wn.onEvent(call('write', { file_path: '/b/second.js' }, 'same-id'), 'session-b')
  wn.onEvent(result('same-id'), 'session-b')
  wn.onEvent(result('same-id'), 'session-a')
  assert.deepEqual(noted(brain).map((item) => [item.summary, item.options.windowId]), [
    ['写入文件：second.js', 'session-b'],
    ['修改文件：first.js', 'session-a'],
  ])
})

test('describeTool 只把真正会改东西的工具当作写代码，只读命令、未知工具与原型属性名一律不算', () => {
  assert.equal(describeTool('edit', '{"file_path":"/a/app.js"}'), '修改文件：app.js')
  assert.equal(describeTool('write', { path: '/a/new.js' }), '写入文件：new.js')
  assert.equal(describeTool('bash', '{"command":"npm install x"}'), '执行命令：npm')
  for (const command of ['ls -la', 'cat a.js', 'grep x .', 'find . -name x']) {
    assert.equal(describeTool('bash', JSON.stringify({ command })), null, command)
  }
  assert.equal(describeTool('bash', '{}'), null)
  assert.equal(describeTool('read', '{}'), null)
  assert.equal(describeTool('toString', '{}'), null)
  assert.equal(describeTool(undefined, '{}'), null)
})

test('相同摘要的不同调用各记录一次，重投同一调用不重复', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  for (let i = 0; i < 5; i++) {
    wn.onEvent(call('edit', { file_path: '/a/app.js' }, 'c' + i), 'session-a')
    wn.onEvent(result('c' + i), 'session-a')
  }
  wn.onEvent(call('edit', { file_path: '/a/app.js' }, 'c4'), 'session-a')
  wn.onEvent(result('c4'), 'session-a')
  assert.equal(noted(brain).length, 5)
})

test('没有 callId 的未执行意图不记成功', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent({ type: 'tool/call', data: { name: 'write', arguments: '{"file_path":"/a/app.js"}' } }, 'session-a')
  assert.equal(brain.calls.length, 0)
})

test('跨会话结果、错配 ID 和无效事件被忽略', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('edit', { file_path: '/a/app.js' }, 'c1'), 'session-a')
  wn.onEvent(result('c1'), 'session-b')
  wn.onEvent(result('c1', { sourceCallId: 'other-id' }), 'session-a')
  wn.onEvent({ type: 'tool/result', data: { message: { toolCallId: 'c1', source: { kind: 'model', callId: 'c1' } } } }, 'session-a')
  wn.onEvent(null, 'session-a')
  wn.onEvent({ type: 'tool/result', data: null }, 'session-a')
  assert.equal(brain.calls.length, 0)
  assert.equal(wn.pending.size, 1)
})

test('总开关关闭时忽略调用并清除待处理项', () => {
  const brain = mockBrain(false)
  const wn = createWorkNote({ brain })
  wn.onEvent(call('edit', { file_path: '/a/app.js' }), 'session-a')
  wn.onEvent(result(), 'session-a')
  assert.equal(brain.calls.length, 0)
  assert.equal(wn.pending.size, 0)
})

test('保持旧 onEvent(event) 的单会话调用方式', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('write', { file_path: '/a/app.js' }))
  wn.onEvent(result())
  assert.equal(noted(brain)[0].summary, '写入文件：app.js')
  assert.deepEqual(noted(brain)[0].options, { windowId: undefined, eventId: 'c1', ok: true })
})

test('引擎没起来：不抛、不记', () => {
  const wn = createWorkNote({ brain: null })
  wn.onEvent(call('edit', { file_path: '/a/app.js' }), 'session-a')
  wn.onEvent(result(), 'session-a')
  assert.equal(wn.pending.size, 0)
})

test('noteWork 抛错也不连累事件处理', () => {
  const brain = { config: { workModeEnabled: true }, noteWork: () => { throw new Error('sensitive token error') } }
  const warnings = []
  const wn = createWorkNote({ brain, logger: { warn: (message) => warnings.push(message) } })
  assert.doesNotThrow(() => {
    wn.onEvent(call('edit', { file_path: '/a/app.js' }), 'session-a')
    wn.onEvent(result(), 'session-a')
  })
  assert.equal(warnings.length, 1)
  assert.doesNotMatch(warnings[0], /sensitive token error/)
})

test('回合结束仅移除本窗未完成的意图，重用调用编号不能误报上一轮成功', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('edit', { file_path: 'old.js' }), 'a')
  wn.onEvent(call('write', { file_path: 'other.js' }), 'b')
  wn.clear({ id: 'a' })
  wn.onEvent(result(), 'a')
  wn.onEvent(result(), 'b')
  wn.onEvent(call('edit', { file_path: 'new.js' }), 'a')
  wn.onEvent(result(), 'a')
  assert.deepEqual(noted(brain).map(item => item.summary), ['写入文件：other.js', '修改文件：new.js'])
})

test('同窗复用编号调用只读工具，旧操作的结果仍缺失', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  wn.onEvent(call('edit', { file_path: 'old.js' }), 'a')
  wn.onEvent(call('read', { file_path: 'new.js' }), 'a')
  wn.onEvent(result(), 'a')
  assert.deepEqual(brain.calls, [])
})

test('清理未完成的意图保留已完成事件的去重记录', () => {
  const brain = mockBrain()
  const wn = createWorkNote({ brain })
  for (let i = 0; i < 2; i++) {
    wn.onEvent(call('edit', { file_path: 'done.js' }), 'a')
    wn.onEvent(result(), 'a')
    wn.clear('a')
  }
  assert.equal(noted(brain).length, 1)
})
