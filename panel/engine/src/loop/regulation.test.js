import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../core/brain.js'
import { createWillpower } from '../core/willpower.js'
import { createDesire, DESIRE } from './desire.js'
import { createLoop } from './loop.js'
import { BORED } from './boredom.js'

const HOUR = 3600e3
const DAY = HOUR * 24
const worn = { energy: .2, stress: .8, valence: -.6, arousal: .9 }

test('疲惫、压力和负向感受降低隐式积累与牵引，不改显式想要', () => {
  const sample = frame => {
    const d = createDesire({ now: () => 0, regulation: () => frame })
    const implicit = d.feel('看海', .8, 1).w
    const explicit = d.want('下棋', { amount: .9 }).w
    return { implicit, explicit, pull: d.level() }
  }
  const base = sample({})
  for (const frame of [{ energy: .2 }, { stress: 1 }, { valence: -.8 }, worn]) {
    const x = sample(frame)
    assert.ok(x.implicit < base.implicit && x.pull < base.pull)
    assert.equal(x.explicit, base.explicit)
  }
  assert.ok(sample({ valence: .9, arousal: 1 }).pull <= base.pull)
})

test('连续触动逐渐适应，间隔后恢复；反向愿望从不被选中', () => {
  function increment(gap) {
    let ms = 0
    const d = createDesire({ now: () => ms })
    d.feel('拼图', .7, 1)
    ms += gap
    d.tick()
    const before = d.strongest().strength
    return d.feel('拼图', .7, 1).w - before
  }
  assert.ok(increment(1e3) < increment(3 * HOUR))
  const d = createDesire({ now: () => 0 })
  assert.equal(d.feel('避开大雨', 1, -1).sign, -1)
  assert.equal(d.pulled(() => 0), null)
  assert.equal(d.level(), 0)
})

test('刚满足的愿望会让位，读状态不会继续消耗，时间零点也是有效满足时间', () => {
  let ms = 0
  const d = createDesire({ now: () => ms })
  d.want('散步', { amount: 1 })
  d.satisfy('散步')
  d.want('拼图', { amount: .11 })
  const before = d.state()
  assert.equal(d.strongest().text, '拼图')
  for (let i = 0; i < 20; i++) assert.equal(d.pulled(() => 0).text, '拼图')
  assert.deepEqual(d.state(), before)
  ms = DESIRE.satedHalfMs
  d.tick()
  assert.equal(d.strongest().text, '散步')
})

test('跨求不得边界的长步与短步一致，倒拨时钟不会重复计算', () => {
  function replay(step) {
    let ms = 0
    const d = createDesire({ now: () => ms })
    d.want('拼图', { amount: 1 })
    d.want('散步', { amount: .35 })
    d.satisfy('散步')
    d.feel('避开大雨', .7, -1)
    for (ms = step; ms <= 4 * DAY; ms += step) d.tick()
    const before = d.state()
    for (ms of [DAY, 4 * DAY]) d.tick()
    assert.deepEqual(d.state(), before)
    return before.wants.map(w => w.w)
  }
  const one = replay(4 * DAY)
  assert.equal(one.length, 3)
  for (const step of [60e3, HOUR, 12 * HOUR]) {
    const series = replay(step)
    assert.equal(series.length, one.length)
    series.forEach((value, index) => assert.ok(Math.abs(value - one[index]) < 1e-10))
  }
})

test('旧快照编号不连续，恢复后满足操作仍准确指向新愿望', () => {
  const d = createDesire({ now: () => 0 })
  d.loadState({ wants: [{ id: 'w_1', text: '拼图', w: .4, sign: 1, n: 1, born: 0, last: 0 }], wantStep: 0 })
  const next = d.want('散步')
  assert.notEqual(next.id, 'w_1')
  assert.equal(d.satisfy(next.id).text, '散步')
  assert.equal(d.snapshot().find(w => w.id === 'w_1').strength, .4)
})

test('低落时即使有正向牵引，醒来也只走神；睡眠与承诺仍优先', () => {
  let frame = {}
  const loop = createLoop({ now: () => 0, regulation: () => frame, random: () => 0 })
  loop.want('散步', { amount: 1 })
  loop.setRestless(1)
  assert.equal(loop.tick().action.type, 'desire')
  frame = { valence: -.6, arousal: .7 }
  assert.equal(loop.tick().action.type, 'muse')
  frame = worn
  loop.setPromised(true)
  assert.equal(loop.urge(), 1)
  assert.equal(loop.tick({ asleep: true }).action, undefined)
  assert.equal(loop.tick().action.type, 'promised')
})

test('无聊只在结束时满足一次；旧快照恢复后能再次感到无聊', () => {
  let ms = 0
  const make = () => createLoop({ now: () => ms, random: () => 1 })
  const loop = make()
  ms = HOUR
  loop.tick()
  const old = loop.status()
  delete old.desireState.seekingNovelty
  delete old.desireState.seq
  const loaded = make()
  loaded.loadState(old)
  assert.equal(loaded.status().boredom.bored, .5)
  loaded.boredom.setEngagement(1)
  loaded.tick()
  const saved = loaded.status()
  assert.equal(saved.desires[0].got, 1)
  ms += 8 * HOUR
  const restored = make()
  restored.loadState(saved)
  assert.deepEqual(restored.status().boredom, saved.boredom)
  for (let i = 0; i < 600; i++) { ms += 1000; restored.tick() }
  assert.equal(restored.status().desires[0].got, 1)
  assert.ok(restored.status().boredom.bored < BORED.wantAt)
  restored.boredom.setEngagement(0)
  ms += HOUR
  restored.tick()
  restored.boredom.setEngagement(1)
  restored.tick()
  assert.equal(restored.status().desires[0].got, 2)
})

test('意志力的可用程度不代替配额，查看、休息和压力变化不增减每日次数', () => {
  const will = createWillpower({ limit: 3, now: () => 0 })
  assert.equal(will.reserve(), 1)
  assert.ok(will.reserve(worn) > 0 && will.reserve(worn) < 1)
  assert.equal(will.remaining(), 3)
  assert.equal(will.spend().ok, true)
  assert.ok(will.reserve() < 1)
  for (let i = 0; i < 2; i++) assert.equal(will.spend().ok, true)
  assert.equal(will.spend().ok, false)
  assert.equal(will.reserve(), 0)
  assert.equal(createWillpower({ limit: 0 }).reserve(), 0)
})

test('倒拨日界或加载更高的旧额度不能额外否决，零额度始终放行', () => {
  let ms = DAY
  const will = createWillpower({ limit: 1, now: () => ms, timezone: 'UTC' })
  will.loadState({ limit: 5 })
  assert.equal(will.spend().ok, true)
  ms = 0
  assert.equal(will.spend().ok, false)
  ms = DAY
  assert.equal(will.spend().ok, false)
  ms += DAY
  assert.equal(will.spend().ok, true)
  const zero = createWillpower({ limit: 0 })
  zero.loadState({ limit: 3, used: 0 })
  assert.equal(zero.spend().ok, false)
})

function fixture(t, limit = 3) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-regulation-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false, embedMode: 'off', backupEnabled: false, sleepEnabled: false,
    timezone: 'Asia/Shanghai', willpowerLimit: limit,
  }))
  let ms = Date.parse('2026-01-01T15:59:30Z')
  let brain
  t.after(() => {
    if (brain?.store.isOpen) brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  return {
    advance(dt) { ms += dt },
    open() {
      if (brain?.store.isOpen) brain.store.close()
      brain = createBrain({ dataRoot, now: () => ms, chatFetch: () => assert.fail('unexpected model request') })
      return brain
    },
  }
}

const input = {
  payload: '合成评价', windowId: 'test', eventId: 'first',
  judged: { feelings: { 悲: .22 }, hold: true, wants: ['下棋'] },
}

test('大脑实时读取精力、压力和心境，调节牵引时不改存量或发言边界', t => {
  const brain = fixture(t).open()
  brain.loop.want('散步', { amount: 1 })
  const raw = brain.loop.desire.state()
  const initial = brain.loop.urge()
  brain.neurochem.bump('cortisol', 1)
  const stressed = brain.loop.urge()
  brain.clock.loadState({ awakeHours: 18, strain: 1 })
  const tired = brain.loop.urge()
  brain.emotion.loadState({ dims: { 悲: .8 } })
  const sad = brain.loop.urge()
  assert.ok(initial > stressed && stressed > tired && tired > sad && sad > 0)
  assert.deepEqual(brain.loop.desire.state(), raw)
  assert.equal(brain.pendingSpeak(), 0)
  assert.equal(brain.canSpeak('test'), false)
})

test('自动克制随压力和精力变弱；显式克制保留三成；配额为零时直接放行', async t => {
  async function reaction(limit, explicit, tired) {
    const brain = fixture(t, limit).open()
    brain.neurochem.bump('cortisol', 1)
    if (tired) brain.clock.loadState({ awakeHours: 18, strain: 1 })
    await brain.receive({ ...input, vetoFeel: explicit ? () => ['悲'] : undefined })
    assert.equal(brain.willpower.snapshot().used, limit ? 1 : 0)
    return brain.emotion.snapshot().dims.悲
  }
  for (const tired of [false, true]) {
    const automatic = await reaction(3, false, tired)
    const explicit = await reaction(3, true, tired)
    const full = await reaction(0, false, tired)
    assert.ok(explicit < automatic && automatic < full)
    assert.ok(Math.abs(explicit / full - .3) < .01)
  }
})

test('提交失败回滚意志力和愿望，重试一次成功，重启后按注入时钟跨上海日界', async t => {
  const f = fixture(t)
  const b = f.open()
  const before = b.loop.status()
  b.store.exec("CREATE TRIGGER fail_hold BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END")
  await assert.rejects(b.receive(input), /synthetic failure/)
  assert.deepEqual(b.loop.status(), before)
  assert.equal(b.willpower.reserve(), 1)
  b.store.exec('DROP TRIGGER fail_hold')
  await b.receive(input)
  assert.equal((await b.receive(input)).duplicate, true)
  const spent = b.willpower.snapshot()
  assert.equal(spent.used, 1)
  assert.equal(spent.day, '2026-01-01')
  assert.ok(b.satisfyWant('下棋'))
  const saved = b.loop.status().desireState
  b.watchdog.snapshot()
  const restored = f.open()
  assert.equal(restored.watchdog.restore().ok, true)
  assert.deepEqual(restored.loop.status().desireState, saved)
  assert.deepEqual(restored.willpower.snapshot(), spent)
  await restored.receive({ ...input, eventId: 'next' })
  assert.equal(restored.loop.desire.strongest().got, 1)
  assert.equal(restored.loop.desire.strongest().n, 2)
  assert.equal(restored.willpower.remaining(), 1)
  f.advance(60e3)
  assert.equal(restored.willpower.remaining(), 3)
  restored.willpower.loadState(spent)
  assert.equal(restored.willpower.remaining(), 3)
})
