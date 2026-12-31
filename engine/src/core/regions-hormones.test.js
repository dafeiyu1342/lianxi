// src/core/regions-hormones.test.js
// 空壳接线回归：脑区发育（扣带回/腹侧视觉区/内侧前额叶/纹状体）与慢激素（皮质醇/催产素）
// 在生产路径里真的被触发、被下游消费。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { createNeurochem } from '../emotion/neurochem.js'

function freshBrain(opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-rh-'))
  const brain = createBrain({ dataRoot: root, ...opts })
  return { root, brain }
}

test('慢激素下游：基线不改行为；皮质醇高→压力/反刍风险↑、忍耐力↓；催产素高→联结/想要↑', () => {
  const n = createNeurochem()
  const base = n.effects()
  assert.equal(base.wanting, 1)
  assert.equal(base.tolerance, 1)
  assert.equal(base.ruminationRisk, 0)
  assert.equal(base.stress, 0)
  assert.equal(base.bonding, 1)

  n.apply({ cortisol: 0.5 })
  const stressed = n.effects()
  assert.ok(stressed.stress > 0, '皮质醇高出基线 → 压力 > 0')
  assert.ok(stressed.ruminationRisk > base.ruminationRisk, '压力让反刍风险上升')
  assert.ok(stressed.tolerance < base.tolerance, '压力让忍耐力下降')

  const warm = createNeurochem()
  warm.apply({ oxytocin: 0.5 })
  const bonded = warm.effects()
  assert.ok(bonded.bonding > 1, '催产素高出基线 → 联结 > 1')
  assert.ok(bonded.wanting > base.wanting, '催产素高时想要倍率也更高')
})

test('慢激素：真实消息会推动它们——难受推高皮质醇、温暖推高催产素、说话本身也抬一点催产素', async () => {
  const a = freshBrain()
  try {
    const before = a.brain.status().neurochem.hormones
    await a.brain.receive({ windowId: 'A', payload: '我怕得要命，好危险' })
    const after = a.brain.status().neurochem.hormones
    assert.ok(after.cortisol > before.cortisol, `威胁/难受应推高皮质醇：${before.cortisol} -> ${after.cortisol}`)
  } finally { rmSync(a.root, { recursive: true, force: true }) }

  const b = freshBrain()
  try {
    const before = b.brain.status().neurochem.hormones
    await b.brain.receive({ windowId: 'A', payload: '谢谢你，我好开心，真喜欢你' })
    const after = b.brain.status().neurochem.hormones
    assert.ok(after.oxytocin > before.oxytocin + 0.03, `温暖/好受应推高催产素：${before.oxytocin} -> ${after.oxytocin}`)
  } finally { rmSync(b.root, { recursive: true, force: true }) }

  const c = freshBrain()
  try {
    const before = c.brain.status().neurochem.hormones
    await c.brain.receive({ windowId: 'A', payload: '嗯' })
    assert.ok(c.brain.status().neurochem.hormones.oxytocin > before.oxytocin, '和人说话本身就抬一点催产素')
  } finally { rmSync(c.root, { recursive: true, force: true }) }
})

test('慢激素：一直熬着（压力高）时 tickAll 慢慢抬皮质醇', async () => {
  let T = Date.UTC(2026, 11, 15, 8, 0, 0)
  const { root, brain } = freshBrain({ now: () => T, timezone: 'UTC' })
  try {
    brain.config.sleepEnabled = false
    const before = brain.status().neurochem.hormones.cortisol
    for (let i = 0; i < 420; i++) { T += 120e3; await brain.tickAll({ at: T }) }
    assert.ok(brain.clock.snapshot().pressure > 0.6, '熬了 14 小时，压力应超过门槛')
    assert.ok(brain.status().neurochem.hormones.cortisol > before, '压力高时应抬皮质醇')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('扣带回：第一次「不对劲」时从海马旁边长出来（不存内容），同时抬皮质醇', () => {
  const { root, brain } = freshBrain()
  try {
    assert.equal(brain.status().tunnel.regions.find((r) => r.key === 'cingulate').developed, false)
    const before = brain.status().neurochem.hormones.cortisol
    brain.self.noteAgency('paint', 1, { label: '画画' })
    brain.self.noteAgency('paint', 0, { label: '画画' })
    const cing = brain.status().tunnel.regions.find((r) => r.key === 'cingulate')
    assert.equal(cing.developed, true, '扣带回应发育')
    assert.equal(cing.stores, false, '扣带回不存内容')
    assert.equal(cing.count, 0, '扣带回没有神经元')
    assert.ok(brain.status().neurochem.hormones.cortisol > before, '冲突/不对劲应抬皮质醇')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('腹侧视觉区：图片描述消息种成「看到的」，巩固够了睡觉搬去视觉区', async () => {
  const { root, brain } = freshBrain()
  try {
    await brain.receive({ windowId: 'A', payload: '一只橘猫趴在窗台上', media: { kind:'image' } })
    const img = brain.tunnel.nodes.find((n) => n.origin === 'image')
    assert.ok(img, '图片消息应种成 origin=image')
    assert.equal(img.region, 'hippocampus', '新经历先进海马')
    img.replays = 3
    const r = await brain.sleepCycle({ reason: 'manual' })
    assert.ok(r.offline.moved.some((m) => m.region === 'occipital'), '巩固够了应搬去腹侧视觉区')
    const occ = brain.status().tunnel.regions.find((x) => x.key === 'occipital')
    assert.equal(occ.developed, true)
    assert.ok(occ.count >= 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('纹状体：隔开练够天、想起够次的经历，睡觉时练熟并搬去纹状体（生疏后降回）', async () => {
  let T = Date.now()
  const { root, brain } = freshBrain({ now: () => T })
  try {
    const n = brain.tunnel.plant('每天早上泡茶', { id: 'habit', at: T })
    assert.equal(brain.status().tunnel.regions.find((r) => r.key === 'striatum').count, 0, '一开始纹状体没有内容')
    n.practiceDays = 7
    n.recalls = 12
    n.lastUsed = T
    const r = await brain.sleepCycle({ reason: 'manual' })
    assert.deepEqual(r.automated.map((x) => x.id), ['habit'], '练够了应被 automate 练熟')
    const moved = r.offline.moved.find((m) => m.region === 'striatum')
    assert.ok(moved, '练熟的应搬去纹状体')
    assert.equal(brain.status().tunnel.regions.find((x) => x.key === 'striatum').count, 1)
    const home = brain.tunnel.node(moved.to)
    assert.equal(home.skill, true)
    // 太久没用会生疏：清掉练习证据、退回对应皮层、恢复普通稳定度
    home.lastUsed = T - 31 * 86400e3
    const again = brain.tunnel.automate(T)
    assert.equal(again.length, 0)
    assert.equal(home.skill, false)
    assert.equal(home.rusty, true)
    assert.equal(home.region, 'temporal', '生疏的普通记忆退回皮层，不再算纹状体的熟练件')
    assert.equal(home.practiceDays, 0, '生疏后练习天数清零')
    assert.equal(home.recalls, 0, '生疏后想起次数清零')
    assert.ok(home.stability < 3650, '生疏后恢复普通稳定度，不再焊死在最高稳定度')
    assert.equal(brain.status().tunnel.regions.find((x) => x.key === 'striatum').count, 0, '纹状体不再把它当熟练件')
    // 生疏后紧接着再睡/再 automate：没有新练习绝不能立刻复熟
    T += 86400e3
    assert.equal(brain.tunnel.automate(T).length, 0, '紧接着再 automate 不会复熟')
    const r2 = await brain.sleepCycle({ reason: 'manual' })
    assert.equal(r2.automated.length, 0, '紧接着再睡一觉也不会复熟')
    assert.equal(home.skill, false)
    assert.equal(home.region, 'temporal')
    // 新练习不够天数也不能复熟
    home.practiceDays = 6
    home.recalls = 12
    home.lastUsed = T
    assert.equal(brain.tunnel.automate(T).length, 0, '新练习天数不够不复熟')
    // 重新隔开练够天数/次数后才重新练熟并搬回纹状体
    T += 86400e3
    home.practiceDays = 7
    home.recalls = 12
    home.lastUsed = T
    const r3 = await brain.sleepCycle({ reason: 'manual' })
    assert.ok(r3.automated.some((x) => x.id === home.id), '重新练够后再次练熟')
    const movedBack = r3.offline.moved.find((m) => m.from === home.id && m.region === 'striatum')
    assert.ok(movedBack, '重新练熟后搬回纹状体')
    const home2 = brain.tunnel.node(movedBack.to)
    assert.equal(home2.skill, true)
    assert.equal(home2.rusty, undefined)
    assert.equal(brain.status().tunnel.regions.find((x) => x.key === 'striatum').count, 1)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('一次情绪不定义性格，稳定习惯能长出独立的自我认识且不重复写', async () => {
  const { root, brain } = freshBrain()
  try {
    await brain.receive({ windowId: 'A', payload: '我很难过，今天好累' })
    const r = await brain.sleepCycle({ reason: 'manual' })
    assert.equal(r.selfReflected,null)
    assert.equal(brain.memory.list({layer:'self',limit:5}).length,0)
    for(let i=0;i<3;i++) brain.psyche.noteReply('我在听。')
    await brain.sleepCycle({reason:'manual'})
    const medial = brain.status().tunnel.regions.find((x) => x.key === 'medial')
    assert.equal(medial.developed, true, '内侧前额叶应长出来')
    assert.ok(medial.count >= 1)
    const own=brain.memory.list({layer:'self',limit:5})
    assert.ok(own.some(m=>m.tags.includes('portrait:说话倾向')))
    assert.doesNotMatch(JSON.stringify(own),/今天好累|我在乎|[0-9]+ 次/u)
    // 同样的材料再睡一觉不重复写
    const r2 = await brain.sleepCycle({ reason: 'manual' })
    assert.equal(r2.selfReflected, null, '没有新材料不重复反思')
    assert.equal(brain.memory.list({layer:'self',limit:5}).length,own.length)
  } finally { rmSync(root, { recursive: true, force: true }) }
})
