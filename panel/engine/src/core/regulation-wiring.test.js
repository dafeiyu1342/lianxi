import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { voiceGuidance } from '../emotion/voice.js'

const minute = 60_000
function setup(t) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-feedback-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    timezone: 'Asia/Shanghai', modelEnabled: false, embedMode: 'off', speakEnabled: false,
    sleepEnabled: false, museEnabled: false, backupEnabled: false, retentionEnabled: false,
  }))
  let at = Date.UTC(2026, 11, 10, 5)
  let brain
  const open = () => {
    if (brain?.store.isOpen) brain.store.close()
    brain = createBrain({ dataRoot, now: () => at, chatFetch: () => assert.fail('offline') })
    return brain
  }
  t.after(() => {
    if (brain?.store.isOpen) brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })
  return { open, advance: ms => { at += ms }, now: () => at }
}

test('高唤醒事件回滚时，递质、短期响应、突触捕获和关系均不遗留变化', async t => {
  const env = setup(t), b = env.open()
  const a = b.tunnel.plant('我喜欢吃鱼', { id: 'a' })
  b.tunnel.plant('鱼汤很好喝', { id: 'b' })
  const edge = b.tunnel.edge('a', 'b')
  edge.tagged = env.now()
  edge.labileLength = 2
  const before = () => ({
    state: b.neurochem.state(), clock: b.clock.state(), relationship: b.experience.relationship('w'),
    stability: a.stability, tag: a.captured, labile: edge.labileLength,
  })
  const event = { eventId: 1, windowId: 'w', payload: '突发状况', judged: { feelings: { 恐: .6, 惊: .5 } } }
  env.advance(15 * minute)
  const initial = before()
  assert.equal(b.clock.gapHours(), .25)
  b.store.exec("CREATE TRIGGER block_event BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT,'fail transaction'); END")
  await assert.rejects(b.receive(event), /fail transaction/)
  assert.deepEqual(before(), initial)
  assert.equal(b.clock.gapHours(), .25)
  b.store.exec('DROP TRIGGER block_event')
  assert.equal((await b.receive(event)).revision, 1)
  assert.equal(b.clock.gapHours(), 0)
  assert.ok(a.stability > initial.stability && edge.labileLength < 2)
  const once = before()
  assert.ok((await b.receive(event)).duplicate)
  assert.deepEqual(before(), once)
})

test('未到分钟快照就中断，联想与新颖度的身体反馈也能原样恢复', async t => {
  const env = setup(t), b = env.open()
  b.tunnel.plant('山上突然打雷', { id: 'thunder', emotion: { name: '恐', value: .9 } })
  b.watchdog.snapshot()
  const input = { windowId: 'w', payload: '山上突然打雷', eventId: 1, judged: { feelings: {} } }
  await b.receive(input)
  assert.ok(b.neurochem.level('ne') > .5)
  await b.receive({ ...input, payload: '小镇图书馆借阅证', eventId: 2 })
  assert.ok(b.neurochem.level('ach') > .5)
  const before = b.neurochem.state()
  assert.equal(b.view().neurochem.fatigue, undefined)
  const next = env.open()
  assert.ok(next.watchdog.restore().ok)
  assert.deepEqual(next.neurochem.state(), before)
  assert.ok((await next.receive(input)).duplicate)
  assert.deepEqual(next.neurochem.state(), before)
})

test('同一句悲喜交集记忆在重启后能同时唤起两面，不再次推动心境或催产素', async t => {
  const env = setup(t), b = env.open()
  const payload = '毕业那天既开心又难过'
  const { memoryId } = await b.receive({ windowId: 'w', payload, eventId: 1 })
  const stored = b.tunnel.node(memoryId).emotion
  assert.deepEqual([stored.name, stored.other?.name].sort(), ['喜', '悲'].sort())
  const next = env.open()
  next.recoverExperiences()
  assert.deepEqual(next.tunnel.node(memoryId).emotion, stored)
  next.emotion.tick(7 * 24 * 60)
  const state = next.emotion.state()
  const hormone = next.neurochem.level('oxytocin')
  next.recall(payload)
  const after = next.emotion.state()
  assert.ok(after.dims.悲 > state.dims.悲 && after.dims.喜 > state.dims.喜)
  assert.equal(after.mood, state.mood)
  assert.equal(next.neurochem.level('oxytocin'), hormone)
})

test('连续反刍后暂停，关联节点、话题与迟来线索不绕过休息，主动回忆仍然有效', t => {
  const env = setup(t), b = env.open()
  b.tunnel.plant('旧日失落', { id: 'a', emotion: { name: '悲', value: .6 } })
  b.emotion.loadState({ dims: { 悲: .5, 忧: .4 } })
  assert.ok(b.emotion.fixate('a'))
  const drift = (opts = {}) => b.drift({ random: () => 0, ...opts })
  let hits = 0
  for (let i = 0; i < 10; i++) if (drift()?.ruminating) hits++
  assert.ok(hits > 0 && hits <= 4 && b.emotion.resting())
  const dark = '岩洞里的雷声'
  const n = b.tunnel.plant(dark, { id: 'b', emotion: { name: '恐', value: .9 } })
  b.tunnel.plant('清晨的果园', { id: 'c', emotion: { name: '喜', value: .2 } })
  b.tunnel.attach('b', 'c')
  const rec = b.recaller.state()
  rec.tips = [{ id: 'b', cue: dark, at: env.now() - minute, ripe: env.now() - 1 }]
  b.recaller.loadState(rec)
  b.loop.want(dark, { amount: 1 })
  for (const opts of [{}, { about: dark }, { novelty: true }, { about: '清晨的果园' }]) {
    const r = drift(opts)
    assert.ok(r?.seed.includes('c'))
    assert.ok(!r.seed.includes('b') && !r.ruminating)
    assert.equal(b.tunnel.node('c').emotion.name, '喜')
  }
  assert.equal(b.emotion.state().dims.恐, 0)
  assert.equal(n.reevoked, undefined)
  assert.equal(b.recaller.state().tips.length, 1)
  b.watchdog.snapshot()
  const next = env.open()
  assert.ok(next.watchdog.restore().ok && next.emotion.resting())
  next.recall(dark)
  assert.ok(next.emotion.state().dims.恐 > 0)
  next.emotion.tick(20)
  assert.ok(!next.emotion.resting() && next.emotion.fixate('a'))
  next.emotion.endSleep()
  assert.equal(next.emotion.state().ruminationLoad, 0)
})

test('最后的记忆已褪为空壳，清掉已无内容的反刍焦点', t => {
  const b = setup(t).open()
  b.tunnel.plant('往事', { id: 'gone', emotion: { name: '悲', value: .7 } })
  b.emotion.loadState({ dims: { 悲: .5 } })
  assert.ok(b.emotion.fixate('gone'))
  b.tunnel.fade(3650 * 24 * 60)
  assert.equal(b.drift(), null)
  assert.equal(b.emotion.snapshot().rumination, null)
})

test('私聊余韵不会被无关群聊挤掉，解绑、重启和过期均执行可见范围检查', async t => {
  const env = setup(t), b = env.open()
  const group = 'onebot-group-123'
  b.config.privateSessionGroups = [['a','b']]
  await b.receive({ windowId: 'a', payload: '我很伤心' })
  await b.receive({ windowId: 'a', payload: '对不起，刚才我话重了' })
  await b.receive({ windowId: group, payload: '好消息，我被录取了' })
  await b.receive({ windowId: 'b', payload: '在吗', judged: { feelings: {} } })
  assert.match(b.experience.view('b').previous.reason, /歉意/)
  assert.equal(b.experience.view(group).previous, undefined)
  assert.doesNotMatch(JSON.stringify(b.view().experience), /private|歉意|对不起|录取|feelings/)
  b.watchdog.snapshot()
  const next = env.open()
  assert.ok(next.watchdog.restore().ok)
  assert.equal(next.experience.view('b').previous, undefined)
  next.config.privateSessionGroups = [['a', 'b']]
  assert.match(next.experience.view('b').previous.reason, /歉意/)
  env.advance(31 * minute)
  await next.receive({ windowId: 'b', payload: '喂', judged: { feelings: {} } })
  assert.equal(next.experience.view('b').previous, undefined)
})

test('关系只调节表达，不改变许可和显式免打扰', async t => {
  const b = setup(t).open()
  const warm = { closeness: .9, trust: .7 }
  assert.match(voiceGuidance(warm), /熟悉/)
  assert.match(voiceGuidance({ ...warm, trust: .3 }), /距离/)
  assert.match(voiceGuidance(warm, { work: true }), /工作/)
  assert.match(voiceGuidance(warm, { quiet: true }), /距离/)
  b.config.privateSessionGroups = [['web','qq']]
  Object.assign(b.config, { speakEnabled: true, speakStart: '12:00', speakEnd: '19:00' })
  assert.equal(b.canSpeak('qq'), true)
  await b.receive({ windowId: 'web', payload: '以后别主动联系我了' })
  b.config.privateSessionGroups = []
  assert.equal(b.canSpeak('web'), false)
  assert.equal(b.canSpeak('qq'), false)
  await b.receive({ windowId: 'qq', payload: '可以主动联系我了' })
  assert.equal(b.canSpeak('web'), false)
  assert.equal(b.canSpeak('qq'), true)
})

test('明确冲突会触发感受，不作为一次温暖问候，普通指令与转述不扣信任', async t => {
  const b = setup(t).open()
  const say = payload => b.receive({ windowId: 'w', payload })
  await say('你没用这个脚本')
  assert.equal(b.emotion.state().dims.怒, 0)
  await say('同事说你就是个废物')
  assert.equal(b.experience.relationship('w').trust, .5)
  const before = b.neurochem.state().hormones.oxytocin
  await say('你就是个废物')
  assert.ok(b.emotion.state().dims.怒 > 0 && b.emotion.state().dims.悲 > 0)
  assert.equal(b.neurochem.state().hormones.oxytocin, before)
  assert.ok(b.experience.relationship('w').trust < .5)
})

test('强度已满和中性的惊讶不会虚增愿望，显式想要仍可独立记录', async t => {
  const b = setup(t).open()
  const say = judged => b.receive({ windowId: 'w', payload: '花田', judged })
  b.emotion.loadState({ dims: { 喜: 1 } })
  await say({ feelings: { 喜: 1 }, about: '花田' })
  await say({ feelings: { 惊: 1 }, about: '花田' })
  assert.equal(b.loop.desire.snapshot().length, 0)
  await say({ feelings: { 喜: 1 }, wants: ['再去花田'] })
  assert.equal(b.loop.desire.has('再去花田'), true)
  assert.equal(b.pendingSpeak(), 0)
})
