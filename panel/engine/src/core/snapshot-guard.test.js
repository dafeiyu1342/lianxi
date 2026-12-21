// src/core/snapshot-guard.test.js
// P1 校验包 V3 / V4：快照守卫。
//
// 防的是三种「悄悄坏掉」：
//   1. 新加了一个有状态的子系统，却忘了接进快照（重启后默默归零）—— 测试强迫它被登记
//   2. 存了再读，状态不一致
//   3. 旧版本写出的快照（缺新字段）或坏数据，让启动失败 / 抛错

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'

const root = () => mkdtempSync(join(tmpdir(), 'lianxi-snapguard-'))

/**
 * brain 上「看起来有状态」的对象，但有意不进快照的，必须在这里写明去处。
 * 新增模块如果有 snapshot()/state()/loadState() 又不在快照里，又没登记在这里，下面的测试会红。
 */
const NOT_IN_SNAPSHOT = {
  willpower: '意志力存 sqlite meta 表（store），不走快照',
  cause: '因果证据与边在 sqlite',
  watchdog: '它自己就是快照的写入者',
  paintings: '每张画单独存 <dataRoot>/paintings/<id>.json（图片不变、体积大，不进快照）',
}

/** 写进了快照、但恢复时有意不读回的（只作留档/面板用）。 */
const NOT_RESTORED = {
  at: '快照时间戳，不是子系统',
}

/** 往各子系统里放点东西，让「存了再读」有东西可比。 */
async function grow(brain) {
  brain.tunnel.plant('我喜欢吃鱼', { id: 'a', emotion: { name: '喜', value: 0.6 } })
  brain.tunnel.plant('鱼汤很好喝', { id: 'b' })
  brain.tunnel.plant('我是个爱吃鱼的人', { id: 's', kind: 'self', origin: 'self' })
  brain.noteReply('抱歉，我弄错了')
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
  brain.noteReply('哈哈，好家伙，真有你的')
  brain.noteAgency('paint', 1, { label: '画画' })
  for (let i = 0; i < 3; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 }, { hold: 0.7 })
  brain.notebook.write('今天记一笔', { title: '随手' })
}

function persistable(brain) {
  return Object.entries(brain).filter(([, v]) => v && typeof v === 'object'
    && ['state', 'snapshot', 'loadState'].some((n) => typeof v[n] === 'function'))
}

test('V3 守卫：有状态的子系统，要么在快照里，要么在 NOT_IN_SNAPSHOT 里写明去处', async () => {
  const dir = root()
  try {
    const brain = createBrain({ dataRoot: dir })
    await grow(brain)
    const file = brain.watchdog.snapshot()
    const inSnap = new Set(Object.keys(brain.watchdog.read(file.split('/').pop())))
    const missing = []
    for (const [key] of persistable(brain)) {
      if (inSnap.has(key) || key in NOT_IN_SNAPSHOT) continue
      missing.push(key)
    }
    assert.deepEqual(missing, [], `这些子系统有状态却没进快照、也没登记去处：${missing.join(', ')}`)
    // 写了不读：快照里每个字段，要么 brain 上有对应的 loadState，要么登记在 NOT_RESTORED
    const dead = [...inSnap].filter((k) => !(k in NOT_RESTORED) && !(brain[k] && typeof brain[k].loadState === 'function'))
    assert.deepEqual(dead, [], `这些字段写进了快照却没有 loadState 读回：${dead.join(', ')}`)
    // 反过来：登记过的，别已经悄悄进了快照还留着旧登记
    for (const key of Object.keys(NOT_IN_SNAPSHOT)) {
      assert.ok(!inSnap.has(key), `${key} 已经进快照了，请把它从 NOT_IN_SNAPSHOT 删掉`)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('V3 往返等价：快照 → 全新实例恢复 → 各子系统 state() 逐个一致', async () => {
  const dir = root()
  try {
    const a = createBrain({ dataRoot: dir })
    await grow(a)
    a.watchdog.snapshot()
    const b = createBrain({ dataRoot: dir })
    assert.equal(b.watchdog.restore().ok, true)
    const bad = []
    for (const [key, sa] of persistable(a)) {
      if (key in NOT_IN_SNAPSHOT || typeof sa.state !== 'function') continue
      const sb = b[key]
      if (!sb || typeof sb.state !== 'function') { bad.push(`${key}（新实例没有 state）`); continue }
      const x = JSON.stringify(sa.state())
      const y = JSON.stringify(sb.state())
      if (x !== y) bad.push(key)
    }
    assert.deepEqual(bad, [], `往返后不一致：${bad.join(', ')}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('V4 旧快照兼容：缺了后来才加的字段（consequence / recaller / self …）照样能恢复，缺的走默认值', async () => {
  const dir = root()
  const legacy = root()
  try {
    const a = createBrain({ dataRoot: dir })
    await grow(a)
    const file = a.watchdog.snapshot()
    const full = a.watchdog.read(file.split('/').pop())
    // 模拟老版本：只有最早那几项
    const old = { at: full.at, emotion: full.emotion, neurochem: full.neurochem, clock: full.clock, loop: full.loop, stage: { pending: 2, current: { payload: '旧焦点不重播' } } }
    writeFileSync(file, JSON.stringify(old))
    // 旧库不含 grow() 刚写的新版检查点。单独加载老快照，避免混合两个版本的数据。
    const b = createBrain({ dataRoot: legacy })
    const r = b.watchdog.restore(dir)
    assert.equal(r.ok, true, '老快照能恢复')
    assert.equal(b.consequence.expect(['sorry']), 0, '缺的字段走默认（后果学习从零开始）')
    assert.equal(b.status().experience.legacyPending, 2)
    assert.equal(b.status().stage, undefined)
    assert.equal(b.status().consequence.habits.length, 0)
    assert.equal(b.tunnel.nodes.length, 0)
    assert.equal(typeof b.status().emotion.mood, 'number', '有的字段照常恢复')
  } finally {
    for (const path of [dir, legacy]) rmSync(path, { recursive: true, force: true })
  }
})

test('V4 前向容忍：快照里有这版不认识的字段 → 忽略，不报错', async () => {
  const dir = root()
  try {
    const a = createBrain({ dataRoot: dir })
    await grow(a)
    const file = a.watchdog.snapshot()
    const snap = a.watchdog.read(file.split('/').pop())
    snap.fromTheFuture = { x: 1 }
    writeFileSync(file, JSON.stringify(snap))
    const b = createBrain({ dataRoot: dir })
    assert.equal(b.watchdog.restore().ok, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('V4 坏数据：每个子系统的 loadState 吃到 null / 数字 / 字符串 / 数组 / 空对象都不抛，也不把已有状态弄坏成 NaN', async () => {
  const dir = root()
  try {
    const brain = createBrain({ dataRoot: dir })
    await grow(brain)
    const garbage = [null, undefined, 42, 'x', [], {}, { acts: 'x' }, { nodes: 5 }]
    const threw = []
    for (const [key, sys] of persistable(brain)) {
      if (typeof sys.loadState !== 'function') continue
      for (const g of garbage) {
        try { sys.loadState(g) } catch (e) { threw.push(`${key}(${JSON.stringify(g)}): ${e.message}`) }
      }
    }
    assert.deepEqual(threw, [], '这些 loadState 遇到坏数据抛了')
    const s = JSON.stringify(brain.status())
    assert.ok(!/NaN|Infinity/.test(s.replace(/"[^"]*"\s*:\s*null/g, '')), '状态里不该出现 NaN / Infinity')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('V4 快照目录里只有 .tmp 或空目录：恢复返回 no_snapshots，不崩', () => {
  const dir = root()
  try {
    mkdirSync(join(dir, 'snapshots'), { recursive: true })
    writeFileSync(join(dir, 'snapshots', 'snapshot-1-0000.json.tmp'), '{')
    const b = createBrain({ dataRoot: dir })
    const r = b.watchdog.restore()
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'no_snapshots')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
