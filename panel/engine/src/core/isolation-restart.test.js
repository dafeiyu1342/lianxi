import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

test('对话外发上下文：私聊记忆只在授权视图内可见，解绑和重启后仍按会话隔离', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-isolation-restart-'))
  const dm = 'private-dm-isolation-test'
  const alias = 'private-alias-isolation-test'
  const group = 'onebot-group-isolation-test'
  const rareName = 'VELVET-QUASAR-731'
  const config = { modelEnabled: false, embedMode: 'off', stateInjectEnabled: true, feelEnabled: true,
    privateSessionGroups: [[dm, alias]] }
  writeFileSync(join(dir, 'config.json'), JSON.stringify(config))

  let brain = createBrain({ dataRoot: dir })
  t.after(() => {
    try { brain?.store.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  const read = (windowId) => brain.cognition.build({ windowId, message: '项目代号' })

  await brain.receive({ windowId: dm, payload: `我的项目代号是 ${rareName}，写在蓝色本子里。` })
  const recall = (windowId) => brain.cognition.recall({ windowId, message: '项目代号', sessions: [dm] })
  assert.deepEqual(await recall(undefined), [], '无身份不可读')
  assert.deepEqual(await recall(group), [], '不能自己指定私聊范围')
  const records = await recall(alias)
  assert.match(records[0].content, new RegExp(rareName))
  assert.deepEqual(Object.keys(records[0]).sort(), ['at', 'content', 'origin', 'recordType'])
  records[0].content = '污染缓存'
  assert.match((await recall(alias))[0].content, new RegExp(rareName))
  assert.match(await read(dm), new RegExp(rareName), '原私聊可召回自己的原话')
  assert.match(await read(alias), new RegExp(rareName), '管理员绑定的私聊别名可见')
  assert.ok(Object.hasOwn(brain.promptState(alias).experience, 'reason'), '授权别名能看到该私聊的体验视图')
  assert.doesNotMatch(await read(group), new RegExp(rareName), '未绑定群聊不可见私聊原话')
  assert.ok(!Object.hasOwn(brain.promptState(group).experience, 'reason'), '群聊只看到空的体验版本号视图')
  assert.doesNotMatch(JSON.stringify(brain.promptState(group)), new RegExp(rareName))

  brain.config.privateSessionGroups = []
  assert.doesNotMatch(brain.cognition.render({ windowId: alias, message: '项目代号' }), new RegExp(rareName), '解绑立即让已缓存的授权视图失效')
  assert.ok(!Object.hasOwn(brain.promptState(alias).experience, 'reason'), '解绑后体验视图也立即收回')
  assert.match(await read(dm), new RegExp(rareName), '解绑别名不影响原私聊所有者')

  brain.watchdog.snapshot()
  brain.store.close()
  brain = null
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...config, privateSessionGroups: [] }))
  brain = createBrain({ dataRoot: dir })
  assert.ok(brain.watchdog.restore().ok, '恢复同一个临时库的持久状态')
  assert.doesNotMatch(await read(group), new RegExp(rareName), '重启后未绑定群聊仍不可见')
  assert.doesNotMatch(await read(alias), new RegExp(rareName), '重启后解绑别名仍不可见')
  assert.ok(!Object.hasOwn(brain.promptState(alias).experience, 'reason'), '重启后仍没有解绑别名体验视图')
  assert.match(await read(dm), new RegExp(rareName), '重启后原私聊仍能召回自己的记录')
  assert.doesNotMatch(JSON.stringify(brain.promptState(group)), new RegExp(rareName))

  brain.config.privateSessionGroups = [[dm, alias]]
  assert.match(await read(alias), new RegExp(rareName), '重启后重新授权才恢复别名视图')
  assert.ok(Object.hasOwn(brain.promptState(alias).experience, 'reason'), '重授权后恢复相应体验视图')
  brain.config.privateSessionGroups = []
  assert.doesNotMatch(await read(alias), new RegExp(rareName), '再次解绑后不再外发')
  assert.deepEqual(await recall(alias), [], '解绑也收回独立片段接口的读取权限')
  for (const { id } of brain.memory.list({ sessions: [dm] })) brain.memory.silence(id)
  assert.deepEqual(await recall(dm), [], '沉寂的条目不能从热缓存再次外发')
})
