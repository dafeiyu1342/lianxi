import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { getMeta, setMeta } from './store.js'

const historyKey = 'interaction:adaptation:v1'
const historyOf = b => getMeta(b.store, historyKey)
const lastTone = b => JSON.parse(b.store.prepare("SELECT tone FROM experiences WHERE source='interaction' ORDER BY revision DESC LIMIT 1").get().tone)

function fresh(t, extra = {}) {
  let at = Date.parse('2026-12-21T10:00:00+08:00')
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-affection-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false, embedMode: 'off', sleepEnabled: false,
    backupEnabled: false, retentionEnabled: false, privateSessionGroups: [], ...extra,
  }))
  const brains = new Set()
  t.after(() => {
    for (const brain of brains) if (brain.store?.isOpen) try { brain.store.close() } catch {}
    rmSync(dataRoot, { recursive: true, force: true })
  })
  return {
    dataRoot,
    now: () => at,
    advance(ms) { at += ms },
    open() {
      const brain = createBrain({ dataRoot, now: () => at })
      brains.add(brain)
      return brain
    },
  }
}

test('interact：只接受固定动作，温和影响同一份情绪，回执去重并限频', async (t) => {
  const env = fresh(t)
  const brain = env.open()
  const committed = []
  brain.bus.on('experience:committed', (event) => committed.push(event))
  assert.deepEqual(await brain.interact('wave'), { ok: false, reason: 'invalid-kind' })
  assert.deepEqual(await brain.interact('pat', { eventId: {} }), { ok: false, reason: 'invalid-id' })

  const before = brain.emotion.snapshot().dims
  const first = await brain.interact('pat', {
    eventId: 'ui-101', windowId: 'spoofed-window', payload: 'spoofed private text', feelings: { 悲: 1 },
  })
  assert.equal(first.ok, true)
  assert.ok(first.revision > 0)
  assert.ok(brain.emotion.snapshot().dims.喜 > before.喜 || brain.emotion.snapshot().dims.感激 > before.感激)
  assert.equal(brain.memory.count(), 0, '互动不写真人发言或情景记忆')
  assert.equal(brain.experience.relationship('spoofed-window').turns, 0, '互动不增加关系')
  assert.equal(brain.status().experience.source, 'interaction')
  const adminExperience = brain.status().experience
  assert.match(adminExperience.reason, /温柔|低落/)
  assert.ok(adminExperience.expression.length > 0)
  assert.ok(!Object.hasOwn(adminExperience, 'windowId'), '管理员感受摘要不需要暴露会话身份')
  assert.equal(committed.at(-1).source, 'interaction')
  assert.equal(committed.at(-1).memoryId, null)
  assert.equal(committed.at(-1).windowId, null, '调用者无法指定会话归属')
  assert.ok(!Object.hasOwn(brain.promptState('spoofed-window').experience, 'reason'), '互动原因不会归入伪造会话')

  const history = historyOf(brain)
  assert.deepEqual(Object.keys(JSON.parse(history)).sort(), ['at', 'familiarity', 'recent'])
  assert.doesNotMatch(history, /ui-101|spoofed/)
  assert.doesNotMatch(JSON.stringify(brain.status()), /interaction:adaptation|familiarity|ui-101|spoofed/)
  const duplicate = await brain.interact('pat', { eventId: 'ui-101' })
  assert.equal(duplicate.ok, true)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.revision, first.revision)
  const beforeCooldown = brain.status().experience.revision
  const limited = await brain.interact('poke', { eventId: 'ui-102' })
  assert.equal(limited.ok, false)
  assert.equal(limited.reason, 'cooldown')
  assert.equal(brain.status().experience.revision, beforeCooldown)
  assert.equal(historyOf(brain), history, '重发和冷却不能累积适应')

  env.advance(4_000)
  const poke = await brain.interact('poke', { eventId: 'ui-103' })
  assert.equal(poke.ok, true)
  assert.ok(poke.revision > first.revision)
  assert.equal(brain.memory.count(), 0)
})

test('interact：睡眠、引擎关闭或感受关闭时不改状态，且不妨碍普通 receive', async (t) => {
  const env = fresh(t)
  const brain = env.open()
  assert.ok(brain.forceAsleep())
  const sleepingBefore = { emotion: brain.emotion.snapshot(), experience: brain.status().experience }
  const sleepingResult = await brain.interact('feed', { eventId: 'sleeping' })
  assert.deepEqual(sleepingResult, { ok: false, reason: 'asleep' })
  assert.equal(brain.clock.snapshot().asleep, true, '互动不会把她叫醒')
  assert.deepEqual(brain.emotion.snapshot(), sleepingBefore.emotion)
  assert.equal(brain.status().experience.revision, sleepingBefore.experience.revision)

  brain.wakeUp()
  brain.config.feelEnabled = false
  const noFeelBefore = brain.status().experience.revision
  assert.deepEqual(await brain.interact('pat', { eventId: 'feel-off' }), { ok: false, reason: 'feeling-disabled' })
  assert.equal(brain.status().experience.revision, noFeelBefore)
  brain.config.feelEnabled = true

  brain.config.engineEnabled = false
  assert.deepEqual(await brain.interact('poke', { eventId: 'engine-off' }), { ok: false, reason: 'engine-disabled' })
  assert.equal(brain.status().experience.revision, noFeelBefore)
  brain.config.engineEnabled = true
  assert.equal(historyOf(brain), null, '睡眠和开关拦下的互动不产生历史')

  const reply = await brain.receive({ windowId: 'A', eventId: 'human-after-interaction', payload: '普通消息仍然正常处理' })
  assert.equal(reply.ok, true)
  assert.equal(reply.source, 'human')
  assert.ok(reply.revision > noFeelBefore)
  assert.equal(brain.experience.relationship('A').turns, 1, '只有真实消息计入关系')
})

test('interact：不清除其他会话的工作结果，状态和限频在重启后保留', async (t) => {
  const env = fresh(t, { workModeEnabled: true })
  const brain = env.open()
  const work = brain.noteWork('完成了私有构建检查', { windowId: 'A', eventId: 'work-A', ok: true })
  assert.ok(work?.id)
  brain.emotion.stir('悲', 0.5)
  const beforeA = brain.experience.view('A').lastWork
  const beforeB = brain.experience.view('B').lastWork
  const interaction = await brain.interact('feed', { eventId: 'persistent-feed' })
  assert.equal(interaction.ok, true)
  assert.match(brain.status().experience.reason, /低落稍缓/, '管理员状态里可读到当前情绪下的安抚反馈')
  assert.ok(!Object.hasOwn(brain.promptState('A').experience, 'reason'), '互动原因不会进入私聊提示状态')
  assert.deepEqual(brain.experience.view('A').lastWork, beforeA)
  assert.deepEqual(brain.experience.view('B').lastWork, beforeB)

  brain.watchdog.snapshot()
  brain.store.close()
  const restored = env.open()
  assert.ok(restored.watchdog.restore().ok)
  assert.equal(restored.status().experience.source, 'interaction')
  assert.ok(restored.status().experience.reason.length > 0)
  const duplicate = await restored.interact('feed', { eventId: 'persistent-feed' })
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.revision, interaction.revision)
  const cooldown = await restored.interact('pat', { eventId: 'persistent-pat' })
  assert.deepEqual(cooldown, { ok: false, reason: 'cooldown' }, '重启后仍遵守 4 秒限频')
  assert.equal(restored.memory.count(), 1, '只有工具工作记录，没有互动记忆')
})

test('interact：事务失败返回短码并完整回滚，可用同一事件 ID 安全重试', async (t) => {
  const env = fresh(t)
  const brain = env.open()
  const before = { dims: brain.emotion.snapshot().dims, revision: brain.status().experience.revision }
  brain.store.exec(`CREATE TRIGGER reject_interaction BEFORE INSERT ON experiences
    WHEN NEW.source = 'interaction' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`)
  assert.deepEqual(await brain.interact('pat', { eventId: 'retry-me' }), { ok: false, reason: 'failed' })
  assert.deepEqual(brain.emotion.snapshot().dims, before.dims)
  assert.equal(brain.status().experience.revision, before.revision)
  assert.equal(brain.status().experience.processing, false)

  assert.equal(historyOf(brain), null, '回执失败时也要撤销已经写入的面板适应')
  brain.store.exec('DROP TRIGGER reject_interaction')
  const retried = await brain.interact('pat', { eventId: 'retry-me' })
  assert.equal(retried.ok, true, '失败回执已回滚，同一 ID 可以重试')
  assert.equal(brain.status().experience.source, 'interaction')
})

test('面板独立于聊天亲近度，身体状态相同时激素和感受也应相同', async t => {
  const a = fresh(t).open(), b = fresh(t).open()
  for (let i = 0; i < 300; i++) b.psyche.meet(Date.UTC(2026, 1, i + 1))
  assert.ok(b.psyche.closeness() > .8 && a.psyche.closeness() === 0)
  for (const brain of [a, b]) {
    assert.ok((await brain.interact('feed', { eventId: 'first' })).ok)
    assert.equal(brain.memory.count(), 0)
    assert.equal(brain.experience.relationship('A').turns, 0)
  }
  assert.deepEqual(b.emotion.state(), a.emotion.state())
  assert.deepEqual(b.neurochem.snapshot(), a.neurochem.snapshot())
  assert.equal(historyOf(a), historyOf(b))
})

test('密集摸头在重启后仍减弱，换动作与休息可恢复，旧库继续遵守冷却', async t => {
  const env = fresh(t)
  const b = env.open()
  b.watchdog.snapshot()
  assert.ok((await b.interact('pat', { eventId: 'a' })).ok)
  const first = lastTone(b).value
  const before = historyOf(b)
  b.store.close()
  const next = env.open()
  assert.ok(next.watchdog.restore().ok)
  assert.equal(historyOf(next), before)
  env.advance(4_000)
  assert.ok((await next.interact('pat', { eventId: 'b' })).ok)
  const second = lastTone(next).value
  assert.ok(second > 0 && second < first * .4)
  assert.match(next.status().experience.reason, /轻了一些/)
  env.advance(4_000)
  assert.ok((await next.interact('feed', { eventId: 'c' })).ok)
  assert.ok(lastTone(next).value > second)
  env.advance(30 * 60_000)
  assert.ok((await next.interact('pat', { eventId: 'd' })).ok)
  assert.ok(lastTone(next).value > first * .9)
  next.store.prepare('DELETE FROM meta WHERE key=?').run(historyKey)
  assert.equal((await next.interact('poke', { eventId: 'old' })).reason, 'cooldown')
  assert.equal(historyOf(next), null)
  env.advance(4_000)
  assert.ok((await next.interact('poke', { eventId: 'old' })).ok)
  assert.equal(JSON.parse(historyOf(next)).recent.poke, 1)
  setMeta(next.store, historyKey, 'not valid JSON')
  env.advance(4_000)
  assert.ok((await next.interact('poke', { eventId: 'repaired' })).ok)
  assert.equal(JSON.parse(historyOf(next)).recent.poke, 1)
})

test('已饱和时只确认动作，不报告新的感受或改写心境', async t => {
  const env = fresh(t)
  const b = env.open()
  b.emotion.loadState({ dims: Object.fromEntries(Object.keys(b.emotion.NATURE).map(k => [k, 1])) })
  const initial = b.emotion.state()
  for (const kind of ['pat','poke','feed']) {
    env.advance(4_000)
    assert.ok((await b.interact(kind, { eventId: kind })).ok)
    assert.equal(lastTone(b), null)
    assert.match(b.status().experience.reason, /没有新波动/)
    assert.deepEqual(b.emotion.state(), initial)
  }
  assert.equal(b.memory.count(), 0)
})
