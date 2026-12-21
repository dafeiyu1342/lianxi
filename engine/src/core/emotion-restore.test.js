// 同一份情绪经过失败回滚、进程恢复后，下一次反应也要一致。只比较展示值会漏掉精度损失。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createEmotion, EMOTIONS } from '../emotion/emotion.js'
import { createBrain } from './brain.js'
import { getMeta, setMeta } from './store.js'
import { createWatchdog } from './watchdog.js'

const now = () => Date.UTC(2026, 11, 10, 6)
const fit = e => e.moodFit({ name: '喜', strength: 1 })
const message = {
  windowId: 'FIXTURE_WINDOW', eventId: 'FIXTURE_EVENT', payload: 'FIXTURE_PRIVATE_TEXT',
  judged: { feelings: { 喜: 0.18 } },
}

function fixture(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-emotion-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    embedMode: 'off', modelEnabled: false, sleepEnabled: false, backupEnabled: false,
  }))
  let brain
  t.after(() => {
    if (brain?.store.isOpen) brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  function open() {
    // 模拟最后一次正常落盘之后中断，不追加停机快照。
    if (brain?.store.isOpen) brain.store.close()
    brain = createBrain({ dataRoot, now })
    return brain
  }
  return { dataRoot, open }
}

function prime(e) {
  // 先以真实事件积累内部状态，再故意把压抑量放在流露阈值附近。
  e.apply({ 思: 0.15, 忧: 0.09 })
  e.apply({ 思: 0.15 })
  e.tick(1 / 60)
  e.loadState({ ...e.state?.(), mood: 0.123456789, drift: -0.042123458, pent: { 悲: 0.39991 } })
}

function checkpoint(e) {
  // 在旧引擎也能先测到实际行为差异。新接口的存在和精度在下方独立检查。
  return { fit: fit(e), saved: structuredClone(e.state?.() ?? e.snapshot()) }
}

function assertRestored(e, before) {
  assert.equal(fit(e), before.fit, '恢复后，同一记忆与心境的匹配权重不变')
  assert.deepEqual(e.state(), before.saved, '所有内部字段原精度恢复')
}

function assertPublicEmotion(brain) {
  const publicKeys = new Set(['dims', 'freshWindowOpen', 'freshWindowOpenedAt', 'mood', 'moodText',
    'moodBase', 'drift', 'pent', 'stake', 'blends', 'rumination'])
  for (const entry of [brain.emotion.snapshot(), brain.status().emotion, brain.view().emotion, brain.promptState('other').emotion]) {
    assert.deepEqual(Object.keys(entry.dims).sort(), [...EMOTIONS].sort())
    assert.deepEqual(Object.keys(entry).filter(k => !publicKeys.has(k)), [])
    assert.doesNotMatch(JSON.stringify(entry), /FIXTURE_/)
  }
  assert.doesNotMatch(brain.cognition.render({ windowId: 'other' }), /FIXTURE_/)
}

test('情绪持久态可直接写入 JSON，与展示值和运行时对象相互独立', () => {
  const e = createEmotion({ now })
  assert.equal(typeof e.state, 'function')
  assert.deepEqual(JSON.parse(JSON.stringify(e.state())), e.state(), '初始状态也能无损往返')
  prime(e)
  const saved = e.state()
  const original = structuredClone(saved)
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), original)
  assert.equal(saved.mood, 0.123456789)
  assert.equal(saved.drift, -0.042123458)
  assert.equal(saved.pent.悲, 0.39991)
  e.apply({ 喜: 0.18 })
  assert.deepEqual(saved, original, '写入新事件不得改动之前的检查点')
  e.loadState(saved)
  saved.dims.思 = 0.99
  saved.pent.悲 = 0.99
  assert.deepEqual(e.state(), original, '恢复后不借用传入对象的嵌套引用')
  assert.equal(e.leak(() => 0), null, '略低于阈值的压抑量不能因舍入触发流露')
})

const actions = {
  真人: b => b.receive(message),
  互动: b => b.interact('feed', { eventId: 'feed-1' }),
  工作: b => {
    b.config.workModeEnabled = true
    return b.noteWork('', { windowId: message.windowId, eventId: 'work-1', ok: false })
  },
}

for (const [name, act] of Object.entries(actions)) {
  test(name + '回执失败时原精度回滚，同一事件可安全重试', async t => {
    const { open } = fixture(t)
    const b = open()
    prime(b.emotion)
    const before = checkpoint(b.emotion)
    b.store.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT, 'fixture abort'); END")
    if (name === '互动') assert.deepEqual(await act(b), { ok: false, reason: 'failed' })
    else await assert.rejects(async () => act(b), /fixture abort/)
    assert.equal(b.view().revision, 0)
    assert.equal(getMeta(b.store, 'experience:head'), null)
    assertRestored(b.emotion, before)
    assert.equal(b.emotion.leak(() => 0), null)
    b.store.exec('DROP TRIGGER fail_receipt')
    await act(b)
    assert.equal(b.view().revision, 1)
  })

  test(name + '提交后中断，SQLite 恢复最新状态且重复事件不再次结算', async t => {
    const { open } = fixture(t)
    const b = open()
    if (name !== '真人') b.watchdog.snapshot()
    prime(b.emotion)
    await act(b)
    assert.equal(b.view().revision, 1)
    assertPublicEmotion(b)
    const before = checkpoint(b.emotion)
    const fresh = open()
    if (name === '真人') fresh.recoverExperiences()
    else assert.ok(fresh.watchdog.restore().ok)
    // 没有 memory_id 的工作失败和面板互动也有最新状态，不能按补入图中的行数判断。
    assert.equal(fresh.view().revision, 1)
    assertPublicEmotion(fresh)
    assertRestored(fresh.emotion, before)
    await act(fresh)
    assert.equal(fresh.view().revision, 1)
    if (name === '互动') assert.equal((await fresh.interact('poke', { eventId: 'poke-2' })).reason, 'cooldown')
    assertRestored(fresh.emotion, before)
  })
}

for (const kind of ['full', 'delta']) {
  test(kind + ' 快照可恢复同一回执之后继续演化的情绪', async t => {
    const { open, dataRoot } = fixture(t)
    const b = open()
    await actions.互动(b)
    const writer = createWatchdog({ dataRoot, brain: b, maxDeltaRatio: 2 })
    if (kind === 'delta') writer.snapshot()
    prime(b.emotion)
    const before = checkpoint(b.emotion)
    writer.snapshot()
    assert.equal(writer.stats().kind, kind)
    const fresh = open()
    assert.ok(fresh.watchdog.restore().ok)
    assert.equal(fresh.view().revision, 1)
    assertRestored(fresh.emotion, before)
  })
}

test('互动只记录本次接纳量，强烈的多维反应按整件事耗神一次', async t => {
  const b = fixture(t).open()
  b.emotion.loadState({ dims: { 喜: .92, 感激: .8 } })
  assert.ok((await b.interact('feed', { eventId: 'feed-1' })).ok)
  const tone = JSON.parse(b.store.prepare('SELECT tone FROM experiences').get().tone)
  assert.equal(tone.name, '感激')
  assert.ok(Math.abs(tone.value - (b.emotion.state().dims.感激 - .8)) < 1e-10)
  const before = b.clock.state().strain
  const { gains } = b.feel({ 恐: 1, 怒: 1, 忧: 1, 惊: 1 })
  const total = Object.values(gains).reduce((a, b) => a + b, 0)
  assert.ok(total >= .3 && Math.abs(b.clock.state().strain - before - total * .05) < 1e-10)
})

for (const withInteraction of [false, true]) {
  test('回执之后的联想恢复原强度和次数，重投不再次唤起' + (withInteraction ? '，保留后续互动' : ''), async t => {
    const { open } = fixture(t)
    const b = open()
    const input = { ...message, payload: '炉子烫到手', judged: { feelings: {} } }
    b.tunnel.plant(input.payload, { id: 'old', emotion: { name: '恐', value: .9 } })
    b.watchdog.snapshot()
    const receipt = await b.receive(input)
    assert.ok(b.emotion.state().dims.恐 > 0)
    const counter = b.tunnel.node('old').reevoked
    assert.equal(counter.n, 1)
    if (withInteraction) assert.ok((await b.interact('pat', { eventId: 'pat-2' })).ok)
    const before = checkpoint(b.emotion)
    const fresh = open()
    assert.equal(fresh.watchdog.restore().recovered, 1)
    assertRestored(fresh.emotion, before)
    const duplicate = await fresh.receive(input)
    assert.ok(duplicate.duplicate && duplicate.revision === receipt.revision)
    assertRestored(fresh.emotion, before)
    assert.deepEqual(fresh.tunnel.node('old').reevoked, counter)
    assert.doesNotMatch(getMeta(fresh.store, 'experience:recall'), /炉子|FIXTURE_/)
  })
}

test('联想补记失败不重复结算，损坏补记不阻止回执恢复', async t => {
  const { open } = fixture(t)
  const b = open()
  const input = { ...message, payload: '炉子烫到手', judged: { feelings: {} } }
  b.tunnel.plant(input.payload, { id: 'old', emotion: { name: '恐', value: .9 } })
  b.watchdog.snapshot()
  b.store.exec("CREATE TRIGGER fail_extra BEFORE INSERT ON meta WHEN NEW.key = 'experience:recall' BEGIN SELECT RAISE(ABORT, 'fixture abort'); END")
  const warn = t.mock.method(console, 'error', () => {})
  const receipt = await b.receive(input)
  assert.ok(receipt.ok)
  assert.equal(warn.mock.callCount(), 1)
  b.store.exec('DROP TRIGGER fail_extra')
  setMeta(b.store, 'experience:recall', '{broken')
  const fresh = open()
  assert.equal(fresh.watchdog.restore().recovered, 1)
  assert.ok((await fresh.receive(input)).duplicate)
  assert.equal(fresh.view().revision, 1)
})

test('旧式无版本快照和 SQLite 检查点仍可恢复，未知字段不进入展示状态', async t => {
  const { open, dataRoot } = fixture(t)
  const legacy = {
    dims: { 忧: 0.32, 思: 0.11 }, mood: -0.123, drift: -0.044, pent: { 悲: 0.05 },
    stake: { 忧: 0.5 }, freshWindowOpenedAt: null, rumination: null, extra: 'FIXTURE_PRIVATE_FIELD',
  }
  mkdirSync(join(dataRoot, 'snapshots'))
  writeFileSync(join(dataRoot, 'snapshots', 'snapshot-000000000000100-0000.json'), JSON.stringify({ at: 100, emotion: legacy }))
  const b = open()
  assert.ok(b.watchdog.restore().ok)
  const restored = b.emotion.snapshot()
  assert.equal(restored.mood, legacy.mood)
  assert.equal(restored.dims.忧, 0.32)
  assert.equal(restored.freshWindowOpen, false)
  assert.deepEqual(restored.pent, legacy.pent)
  assert.deepEqual(restored.stake, legacy.stake)
  await b.receive(message)
  const head = JSON.parse(getMeta(b.store, 'experience:head'))
  head.state.emotion = { ...legacy, mood: 0.191 }
  setMeta(b.store, 'experience:head', JSON.stringify(head))
  const fresh = open()
  assert.ok(fresh.watchdog.restore().ok)
  assert.equal(fresh.view().revision, 1)
  assert.equal(fresh.emotion.snapshot().mood, 0.191)
  assert.equal(fresh.emotion.snapshot().dims.思, 0.11)
  assertPublicEmotion(fresh)
})
