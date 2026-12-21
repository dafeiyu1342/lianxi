// 用固定的合成输入观察身体、关系、欲望、互动与记忆。每组在独立空库中运行。
// node scripts/regulation-trace.mjs 输出检查与简表。--json 导出各步实测数据供版本对照。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../engine/src/core/brain.js'

const minute = 60000
const start = Date.parse('2026-12-10T13:00:00+08:00')
const results = []

async function scenario(name, run) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-regulation-'))
  const frames = []
  let time = start, seq = 0, brain
  try {
    writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
      timezone: 'Asia/Shanghai', modelEnabled: false, embedMode: 'off',
      sleepEnabled: false, museEnabled: false, speakEnabled: false,
      selfEvolutionEnabled: false, backupEnabled: false, retentionEnabled: false,
    }))
    brain = createBrain({ dataRoot, now: () => time, chatFetch: () => assert.fail('离线回放') })
    const say = payload => brain.receive({ windowId: 'example', eventId: ++seq, payload })
    async function advance(ms) {
      for (let left = ms; left > 0; left -= 2 * minute) {
        time += Math.min(left, 2 * minute)
        await brain.tickAll()
      }
    }
    function record(event, extra = {}) {
      const { revision, emotion, clock, neurochem, loop, experience, psyche } = brain.view()
      const { turns, trust = null, closeness } = brain.experience.relationship('example')
      const { valence, arousal, energy, text } = psyche.coreAffect
      const { stress } = brain.neurochem.effects()
      const reserve = brain.willpower.reserve?.({ energy, stress, valence, arousal }) ?? null
      frames.push({ event, seconds: (time - start) / 1000, revision, turns, trust, closeness,
        dims: emotion.dims, mood: emotion.mood, valence, arousal, energy, text, strain: clock.strain,
        levels: neurochem.levels, concentrations: { ...neurochem.transmitters, ...neurochem.hormones },
        reserve, desire: loop.desire, reason: experience.reason, ...extra })
    }
    await run({ brain, advance, say, record })
    assert.equal(brain.pendingSpeak(), 0)
    results.push({ name, frames })
  } finally {
    if (brain?.store.isOpen) brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
}

await scenario('普通来往', async ({ say, advance, record }) => {
  record('初始')
  for (let i = 1; i <= 80; i++) {
    if (i > 1) await advance(minute)
    await say('嗯')
    if ([1, 5, 10, 20, 40, 60, 80].includes(i)) record('第 ' + i + ' 次')
  }
})

await scenario('关系修复', async ({ say, advance, record }) => {
  record('初始')
  for (const text of ['我很难过', '你就是个废物', '谢谢你', '对不起，刚才我话重了', '谢谢你', '以后别主动找我了']) {
    await advance(minute)
    await say(text)
    record(text)
  }
})

await scenario('安静想想', async ({ brain: b, advance, record }) => {
  b.tunnel.plant('难过的旧事', { id: 'past', emotion: { name: '悲', value: .8 } })
  b.emotion.loadState({ dims: { 悲: .5, 忧: .45 } })
  b.emotion.fixate('past')
  record('初始')
  for (let i = 1; i <= 20; i++) {
    if (i > 1) await advance(minute)
    const r = b.drift({ random: () => 0 })
    record('第 ' + i + ' 轮', { ruminating: !!r?.ruminating, resting: b.emotion.resting?.() ?? false })
  }
})

await scenario('精力与意愿', async ({ brain: b, record, advance }) => {
  b.loop.want('读完这本书', { amount: 1 })
  record('想读书')
  b.clock.exert(.95)
  b.neurochem.apply({ cortisol: .25 })
  record('疲劳和压力增加')
  b.satisfyWant('读完这本书')
  record('读完了')
  for (const wait of [10, 20, 30, 60]) {
    await advance(wait * minute)
    record('又过了 ' + wait + ' 分钟')
  }
})

await scenario('重复摸头', async ({ brain: b, record, advance }) => {
  for (let i = 1; i <= 6; i++) {
    if (i > 1) await advance(i === 6 ? 30 * minute : 4100)
    const result = await b.interact('pat', { eventId: i })
    assert.ok(result.ok)
    const receipt = b.store.prepare('SELECT tone FROM experiences WHERE revision=?').get(result.revision)
    record(i === 6 ? '休息半小时后' : '第 ' + i + ' 次', { gain: JSON.parse(receipt.tone)?.value ?? 0 })
  }
  assert.equal(b.memory.count(), 0)
})

await scenario('回想毕业那天', async ({ brain: b, record, advance, say }) => {
  const text = '毕业那天，我很开心但也很难过'
  await say(text)
  record('初次听到')
  await advance(4 * 60 * minute)
  record('四小时后')
  b.recall('毕业那天')
  record('主动回想')
})

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2))
} else {
  const [contact, relation, thought, drive, touch, memory] = results.map(r => r.frames)
  assert.ok(contact.at(-1).closeness < .1 && contact.at(-1).concentrations.oxytocin < .6)
  assert.equal(relation[1].trust, .5)
  assert.ok(relation[2].trust < .5 && relation[4].trust > relation[2].trust && relation[4].trust < .5)
  assert.equal(relation.at(-1).trust, relation[4].trust)
  assert.ok(thought.some(r => r.ruminating) && thought.some(r => r.resting))
  assert.ok(drive[1].desire < drive[0].desire && drive[2].desire < drive[1].desire)
  assert.ok(drive[1].reserve < drive[0].reserve)
  assert.ok(touch[2].gain < touch[0].gain && touch[5].gain > touch[2].gain)
  assert.ok(memory[2].dims.喜 > memory[1].dims.喜 && memory[2].dims.悲 > memory[1].dims.悲)
  assert.equal(memory[2].mood, memory[1].mood)
  for (const { name, frames } of results) {
    console.log(name)
    console.table(frames.map(f => ({
      事件: f.event, 亲近: f.closeness, 信任: f.trust, 精力: f.energy.toFixed(2),
      疲劳: f.strain, 意愿: f.desire.toFixed(3), 克制: f.reserve.toFixed(3),
      喜: f.dims.喜.toFixed(3), 悲: f.dims.悲.toFixed(3), 心境: f.mood,
    })))
  }
  console.log('六组联动回放通过')
}
