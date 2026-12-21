// 工作场景的跨窗口边界：真实工具结果只能给原窗口，中性追问不能改写结果，
// 过期或重启后不能把旧成败继续塞给模型。全部使用实际 brain 和临时数据目录。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain, boot } from './index.js'

const MIN = 60_000
const GROUP = 'onebot-group-7001'

function temp(t) {
  let time = Date.parse('2026-12-10T14:00:00+08:00')
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-work-boundaries-'))
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    timezone: 'Asia/Shanghai',
    modelEnabled: false,
    embedMode: 'off',
    sleepEnabled: false,
    backupEnabled: false,
    retentionEnabled: false,
    workModeEnabled: true,
    privateSessionGroups: [['web', 'qq']],
  }))
  const now = () => time
  const brains = new Set()
  let running = null
  t.after(() => {
    if (running) try { running.stop() } catch {}
    for (const b of brains) if (b.store?.isOpen) try { b.store.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return {
    dir,
    now,
    advance(ms) { time += ms },
    open() {
      const b = createBrain({ dataRoot: dir, now })
      brains.add(b)
      return b
    },
    boot() {
      running = boot({ dataRoot: dir, now })
      brains.add(running.brain)
      return running
    },
  }
}

test('同一窗口工具失败后中性追问仍保留失败结果与余绪', async (t) => {
  const env = temp(t)
  const brain = env.open()
  await brain.receive({ windowId: 'web', eventId: 'start', payload: '帮我修一下测试' })

  const failAt = env.now()
  assert.equal(brain.noteWork('失败步骤 SECRET-FAIL-STACK', { windowId: 'web', eventId: 'tool-fail', ok: false }), null)
  const failed = brain.promptState('web').experience
  assert.deepEqual(failed.lastWork, { ok: false, at: failAt })
  assert.match(failed.reason, /挫折|受阻|发紧/)
  assert.ok(brain.emotion.snapshot().dims.忧 > 0)
  const failedPrompt = brain.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.match(failedPrompt, /本会话最近一次工具操作失败/)
  assert.doesNotMatch(failedPrompt, /工具操作成功|SECRET-FAIL-STACK/)

  // 追问带“修好了吗”，仍是中性提问，不能把失败误判成成功。
  await brain.receive({ windowId: 'web', eventId: 'follow-up', payload: '现在有结果了吗？修好了吗？' })
  const after = brain.promptState('web').experience
  assert.equal(after.lastWork.ok, false, '中性提问不能把失败改写成成功或清掉结果')
  assert.equal(after.lastWork.at, failAt)
  assert.match(after.previous?.reason || '', /挫折|受阻|发紧/, '中性提问不该冲掉失败感受的余绪')
  assert.ok(brain.emotion.snapshot().dims.忧 > 0, '没有新情绪时仍延续失败后的不快')
  const prompt = brain.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.match(prompt, /本会话最近一次工具操作失败/)
  assert.doesNotMatch(prompt, /工具操作成功|工作进展顺利|SECRET-FAIL-STACK/)
})

test('同一窗口重试成功覆盖旧失败，快照重启后不再提示失败', async (t) => {
  const env = temp(t)
  const brain = env.open()
  await brain.receive({ windowId: 'web', eventId: 'start', payload: '帮我修一下测试' })
  brain.noteWork('失败步骤 SECRET-OLD-FAIL', { windowId: 'web', eventId: 'tool-fail', ok: false })
  await brain.receive({ windowId: 'web', eventId: 'ask', payload: '有结果了吗？' })
  assert.match(brain.cognition.render({ windowId: 'web', message: '有结果了吗' }), /工具操作失败/)

  const okNode = brain.noteWork('修改 engine/test.js 并跑通回归 SECRET-OK-DETAIL', {
    windowId: 'web', eventId: 'tool-ok', ok: true,
  })
  assert.ok(okNode?.id)
  const memory = brain.memory.get(okNode.id)
  assert.equal(memory.session, 'web')
  assert.ok(memory.tags.includes('record:work'))
  const success = brain.promptState('web').experience
  assert.equal(success.lastWork.ok, true)
  assert.match(success.reason, /顺利/)
  assert.ok(brain.emotion.snapshot().dims.自豪 > 0 || brain.emotion.snapshot().dims.喜 > 0)
  const prompt = brain.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.match(prompt, /本会话最近一次工具操作成功/)
  assert.match(prompt, /工作进展顺利/)
  assert.doesNotMatch(prompt, /工具操作失败|SECRET-OLD-FAIL|SECRET-OK-DETAIL/)

  brain.watchdog.snapshot()
  brain.store.close()
  const restored = env.open()
  assert.ok(restored.watchdog.restore().ok)
  const restoredView = restored.promptState('web').experience
  assert.deepEqual(restoredView.lastWork, success.lastWork)
  const restoredPrompt = restored.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.match(restoredPrompt, /本会话最近一次工具操作成功/)
  assert.match(restoredPrompt, /工作进展顺利/)
  assert.doesNotMatch(restoredPrompt, /工具操作失败|SECRET-OLD-FAIL|SECRET-OK-DETAIL/)
  for (const windowId of ['qq', GROUP]) {
    assert.doesNotMatch(restored.cognition.render({ windowId, message: '有结果了吗' }),
      /工具操作|SECRET-OLD-FAIL|SECRET-OK-DETAIL/)
  }
})

test('已绑定的另一私聊和群聊不可见工具成败与摘要，仍共享情绪底色', async (t) => {
  const env = temp(t)
  const brain = env.open()
  await brain.receive({ windowId: 'web', eventId: 'start', payload: '帮我修一下测试' })
  brain.noteWork('失败摘要 SECRET-FAIL-TOOL', { windowId: 'web', eventId: 'tool-fail', ok: false })
  assert.match(brain.cognition.render({ windowId: 'web', message: '有结果了吗' }), /工具操作失败/)

  for (const windowId of ['qq', GROUP]) {
    const view = brain.experience.view(windowId)
    assert.equal(view.lastWork, undefined)
    assert.equal(Object.hasOwn(view, 'reason'), false)
    assert.equal(Object.hasOwn(view, 'previous'), false)
    const prompt = brain.cognition.render({ windowId, message: '有结果了吗' })
    assert.doesNotMatch(prompt, /工具操作|SECRET-FAIL-TOOL|工作遇到挫折/)
    assert.match(prompt, /情绪：.*忧/, `${windowId} 仍共享当下的情绪底色`)
  }

  const okNode = brain.noteWork('修改通过 SECRET-OK-TOOL', { windowId: 'web', eventId: 'tool-ok', ok: true })
  assert.ok(okNode?.id)
  const webPrompt = brain.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.match(webPrompt, /工具操作成功/)
  assert.doesNotMatch(webPrompt, /工具操作失败|SECRET-OK-TOOL/)
  for (const windowId of ['qq', GROUP]) {
    const prompt = brain.cognition.render({ windowId, message: '有结果了吗' })
    assert.doesNotMatch(prompt, /工具操作|SECRET-OK-TOOL|工作进展顺利/)
    assert.ok(!JSON.stringify(brain.promptState(windowId)).includes('SECRET-OK-TOOL'))
  }

  // 原会话 A 可以用 recall / build 取回成功摘要；查询词不含摘要令牌，确认不是当前输入回显。
  const ownRecall = await brain.cognition.recall({ windowId: 'web', message: '修改通过' })
  assert.ok(ownRecall.some((row) => row.recordType === 'work' && row.content.includes('SECRET-OK-TOOL')))
  assert.match(await brain.cognition.build({ windowId: 'web', message: '修改通过' }), /SECRET-OK-TOOL/)

  // 同一人绑定的另一私聊 B 与群聊都拿不到 record:work 摘要。
  for (const windowId of ['qq', GROUP]) {
    const rows = await brain.cognition.recall({ windowId, message: '修改通过' })
    assert.ok(!rows.some((row) => row.content.includes('SECRET-OK-TOOL')), `${windowId} 不应 recall 到工作摘要`)
    const context = await brain.cognition.build({ windowId, message: '修改通过' })
    assert.doesNotMatch(context, /SECRET-OK-TOOL/, `${windowId} 不应 build 出工作摘要`)
  }

  // 普通话语不属于 record:work，仍可按绑定共享给同一人的另一私聊。
  await brain.receive({ windowId: 'web', eventId: 'share-normal', payload: '周末去南门碰头，普通暗号 SHARED-NORMAL-42' })
  const sharedRecall = await brain.cognition.recall({ windowId: 'qq', message: '周末去南门碰头' })
  assert.ok(sharedRecall.some((row) => row.content.includes('SHARED-NORMAL-42')))
  assert.match(await brain.cognition.build({ windowId: 'qq', message: '周末去南门碰头' }), /SHARED-NORMAL-42/)
  assert.deepEqual(await brain.cognition.recall({ windowId: GROUP, message: '周末去南门碰头' }), [])
  assert.doesNotMatch(await brain.cognition.build({ windowId: GROUP, message: '周末去南门碰头' }), /SHARED-NORMAL-42/)
})

test('无快照重启仍能恢复失败结果，满 30 分钟或再次重启后不误报', async (t) => {
  const env = temp(t)
  const first = env.open()
  await first.receive({ windowId: 'web', eventId: 'start', payload: '帮我修一下测试' })
  const failAt = env.now()
  first.noteWork('失败步骤 SECRET-RESTART-FAIL', { windowId: 'web', eventId: 'tool-fail', ok: false })
  first.store.close()

  // 还没写过快照就重启：仍应从 SQLite 回执恢复失败结果，不能当成成功或空白。
  let running = env.boot()
  assert.equal(running.restored.ok, false)
  assert.equal(running.restored.reason, 'no_snapshots')
  assert.ok(running.restored.recovered >= 1)
  let brain = running.brain
  assert.deepEqual(brain.promptState('web').experience.lastWork, { ok: false, at: failAt })
  assert.match(brain.cognition.render({ windowId: 'web', message: '有结果了吗' }), /工具操作失败/)
  for (const windowId of ['qq', GROUP]) {
    assert.doesNotMatch(brain.cognition.render({ windowId, message: '有结果了吗' }),
      /工具操作|SECRET-RESTART-FAIL/)
  }

  // 把失败时刻的结果写进快照并重启，29 分 59 秒时还可提示。
  brain.watchdog.snapshot()
  running.stop()
  env.advance(29 * MIN + 59_000)
  running = env.boot()
  assert.equal(running.restored.ok, true)
  brain = running.brain
  assert.match(brain.cognition.render({ windowId: 'web', message: '有结果了吗' }), /工具操作失败/)

  // 恰好满 30 分钟后再重启：旧失败不再提示，也不会反过来说成功。
  brain.watchdog.snapshot()
  running.stop()
  env.advance(1000)
  running = env.boot()
  assert.equal(running.restored.ok, true)
  brain = running.brain
  const expiredPrompt = brain.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.doesNotMatch(expiredPrompt, /工具操作|SECRET-RESTART-FAIL/)
  assert.doesNotMatch(expiredPrompt, /工作进展顺利|工作遇到挫折/)

  // 过期后的中性消息只清掉内存里的旧结果，不制造新的成败提示。
  await brain.receive({ windowId: 'web', eventId: 'after-expiry', payload: '有结果了吗？' })
  assert.equal(brain.promptState('web').experience.lastWork, undefined)
  const afterPrompt = brain.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.doesNotMatch(afterPrompt, /工具操作|SECRET-RESTART-FAIL/)
  assert.doesNotMatch(afterPrompt, /工作进展顺利|工作遇到挫折/)
})

test('时钟回拨到工具结果之前不误报，回到结果之后仍按真实间隔判断', async (t) => {
  const env = temp(t)
  const brain = env.open()
  await brain.receive({ windowId: 'web', eventId: 'start', payload: '帮我修一下测试' })
  const workAt = env.now()
  assert.ok(brain.noteWork('修改通过 SECRET-CLOCK-OK', {
    windowId: 'web', eventId: 'tool-ok', ok: true,
  })?.id)
  assert.match(brain.cognition.render({ windowId: 'web', message: '有结果了吗' }), /工具操作成功/)

  brain.watchdog.snapshot()
  brain.store.close()
  env.advance(-60 * MIN)
  const rolled = env.open()
  assert.ok(rolled.watchdog.restore().ok)
  assert.ok(rolled.promptState('web').experience.lastWork, '历史结果仍保留，但不能冒充当前提示')
  const rolledPrompt = rolled.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.doesNotMatch(rolledPrompt, /工具操作|工作进展顺利|工作遇到挫折|SECRET-CLOCK-OK/)

  // 回拨期间收到中性追问，也不能把未来的成功结果当作刚发生来报。
  await rolled.receive({ windowId: 'web', eventId: 'rolled-ask', payload: '有结果了吗？' })
  const afterAsk = rolled.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.doesNotMatch(afterAsk, /工具操作成功|工具操作失败|工作进展顺利|工作遇到挫折|SECRET-CLOCK-OK/)

  // 时钟回到结果之后 10 分钟：仍在 30 分钟有效期内，恢复提示成功。
  env.advance(70 * MIN)
  assert.equal(env.now(), workAt + 10 * MIN)
  const backPrompt = rolled.cognition.render({ windowId: 'web', message: '有结果了吗' })
  assert.match(backPrompt, /工具操作成功/)
  assert.doesNotMatch(backPrompt, /SECRET-CLOCK-OK/)
})
