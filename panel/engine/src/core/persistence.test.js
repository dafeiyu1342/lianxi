// src/core/persistence.test.js
// 崩溃恢复：重启后，随时间演化的状态（脑区发育、搬家后的沉默旧份、回放夜数、性格、自我、欲望、情绪）都要回来。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot } from '../index.js'
import { createBrain } from './brain.js'
import { createTunnel } from '../memory/tunnel.js'

const root = () => mkdtempSync(join(tmpdir(), 'lianxi-persist-'))

async function grow(brain) {
  // 一个有「形状」的大脑：常识长出颞叶、自我认识长出内侧前额叶、巩固搬家留下沉默旧份
  brain.tunnel.plant('我喜欢吃鱼', { id: 'a', emotion: { name: '喜', value: 0.6 } })
  brain.tunnel.plant('鱼汤很好喝', { id: 'b' })
  brain.tunnel.plant('鱼汤是常识', { id: 'k', semantic: true })
  brain.tunnel.plant('我是个爱吃鱼的人', { id: 's', kind: 'self', origin: 'self' })
  brain.tunnel.node('a').replays = 3
  brain.tunnel.relocate()
  await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  brain.noteReply('抱歉，我弄错了')
  brain.noteAgency('paint', 1, { label: '画画' })
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 }, { hold: 0.7 })
}

test('精神网 state/loadState：节点、隧道、脑区发育、沉默旧份、回放夜数都往返；坏数据不崩', async () => {
  const t = createTunnel()
  t.plant('我喜欢吃鱼', { id: 'a', emotion: { name: '喜', value: 0.5 } })
  t.plant('鱼汤很好喝', { id: 'b' })
  t.plant('常识：鱼', { id: 'k', semantic: true })
  t.node('a').replays = 4
  t.relocate()
  const saved = JSON.parse(JSON.stringify(t.state()))
  const u = createTunnel()
  assert.equal(u.loadState(saved), true)
  assert.equal(u.nodes.length, t.nodes.length)
  assert.equal(u.tunnels.length, t.tunnels.length)
  assert.deepEqual(u.state().development, saved.development, '脑区发育（先后、从哪块长出来）')
  assert.ok(u.development.regions.temporal, '颞叶长出来了')
  const old = u.node('a')
  assert.ok(old.copyOf, '沉默的旧份还是沉默的')
  assert.equal(old.replays, 4, '回放夜数')
  assert.equal(u.node(old.copyOf).region, 'temporal', '搬家后的新份在皮层')
  assert.equal(u.node(old.copyOf).emotion.name, '喜', '情绪标记跟着')
  assert.deepEqual(u.regionsView().map((r) => [r.key, r.count, r.silent]), t.regionsView().map((r) => [r.key, r.count, r.silent]))
  // 深拷贝：恢复后的对象和原来的不共享引用
  u.node('b').keep = 0.01
  assert.notEqual(t.node('b').keep, 0.01)

  // 坏数据
  const v = createTunnel()
  assert.equal(v.loadState(null), false)
  assert.equal(v.loadState({ nodes: 'x', tunnels: [] }), false)
  assert.equal(v.loadState({
    nodes: [{ id: 'a', text: 'x' }, { id: 5 }, null, { id: 'b' }],
    tunnels: [{ a: 'a', b: 'nope', length: 5, width: 5 }, { a: 'a', b: 'a', length: 'x', width: 1 }, null],
    development: { temporal: { order: 9 } },
  }), true)
  assert.equal(v.nodes.length, 1, '缺字段的节点丢掉')
  assert.equal(v.tunnels.length, 0, '指向不存在节点/数值坏掉的隧道丢掉')
  assert.ok(v.development.regions.hippocampus && v.development.regions.amygdala && v.development.regions.striatum, '天生的原型区一定在')
})

test('快照 → 全新实例恢复：脑区发育、性格、自我、欲望、情绪、睡眠整理时间都回来', async () => {
  const dir = root()
  const a = createBrain({ dataRoot: dir })
  await grow(a)
  a.sleep.loadState({ sleptAt: 123456 })
  a.watchdog.snapshot()
  const before = a.status()

  const b = createBrain({ dataRoot: dir })
  assert.equal(b.tunnel.nodes.length, 0, '新实例一开始什么都没有')
  const r = b.watchdog.restore()
  assert.equal(r.ok, true)
  const after = b.status()
  assert.equal(b.tunnel.nodes.length, a.tunnel.nodes.length, '精神网回来了')
  assert.deepEqual(after.tunnel.regions.map((x) => [x.key, x.developed, x.count, x.silent]), before.tunnel.regions.map((x) => [x.key, x.developed, x.count, x.silent]), '脑区一览一模一样')
  assert.ok(b.tunnel.node('a').copyOf, '沉默的旧份还在')
  assert.deepEqual(after.psyche.cares, before.psyche.cares, '在乎')
  assert.deepEqual(after.psyche.habits, before.psyche.habits, '习惯')
  assert.equal(after.self.agency[0].exp, before.self.agency[0].exp, '能动感预期')
  assert.equal(after.emotion.mood, before.emotion.mood, '心境')
  assert.deepEqual(after.emotion.pent, before.emotion.pent, '压着的情绪')
  assert.deepEqual(after.loop.desires.map((d) => d.text), before.loop.desires.map((d) => d.text), '欲望')
  assert.equal(b.sleep.state().sleptAt, 123456, '上次睡觉整理的时间（下一觉只回放这之后的）')
  assert.equal(after.memory, before.memory, '记忆本体在 sqlite 里本来就在')
  rmSync(dir, { recursive: true, force: true })
})

test('快照坏了不让启动失败：最新一份被截断 → 退到上一份', async () => {
  const dir = root()
  const a = createBrain({ dataRoot: dir })
  await grow(a)
  a.watchdog.snapshot()
  const good = a.watchdog.snapshot()
  const bad = a.watchdog.snapshot()
  writeFileSync(bad, readFileSync(bad, 'utf8').slice(0, Math.floor(readFileSync(bad, 'utf8').length / 2)))   // 盘满 / 被截断（增量很小，截一半才算截）
  const b = createBrain({ dataRoot: dir })
  const r = b.watchdog.restore()
  assert.equal(r.ok, true, '没有因为一份坏快照失败')
  assert.equal(r.skipped, 1, '跳过了 1 份坏的')
  assert.ok(good.endsWith(r.file), '用的是上一份好的')
  assert.equal(b.tunnel.nodes.length, a.tunnel.nodes.length)

  // 全坏了：不崩，告诉调用方
  for (const f of readdirSync(join(dir, 'snapshots'))) writeFileSync(join(dir, 'snapshots', f), '{坏')
  const c = createBrain({ dataRoot: dir })
  const r2 = c.watchdog.restore()
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'all_snapshots_corrupt')
  assert.equal(r2.skipped, 3)
  rmSync(dir, { recursive: true, force: true })
})

test('原子写：进程死在写到一半，留下的 .tmp 不会被当成快照；快照按时间顺序命名，连拍不重名', async () => {
  const dir = root()
  const a = createBrain({ dataRoot: dir })
  await grow(a)
  const files = [a.watchdog.snapshot(), a.watchdog.snapshot(), a.watchdog.snapshot()]
  assert.equal(new Set(files).size, 3, '同一毫秒内连拍也不重名')
  assert.deepEqual([...files].sort(), files, '文件名按先后排序，最新的排最后')
  assert.ok(files.every((f) => existsSync(f) && !existsSync(`${f}.tmp`)), '写完没有残留的 .tmp')
  writeFileSync(join(dir, 'snapshots', `snapshot-${'9'.repeat(15)}-9999.json.tmp`), '{半截')
  const b = createBrain({ dataRoot: dir })
  const r = b.watchdog.restore()
  assert.equal(r.ok, true)
  assert.equal(r.skipped, 0, '.tmp 根本不参与')
  // 只留最近 10 份
  for (let i = 0; i < 14; i++) a.watchdog.snapshot()
  // 只留最近 10 份；增量要靠整份才能恢复，所以它们的基底整份也留着（整份每 20 份才有一份，不会越攒越多）
  const left = readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.json'))
  assert.ok(left.length >= 10 && left.length <= 11, `最近 10 份 + 基底：${left.length}`)
  assert.equal(new Set(left).size, left.length)
  const c = createBrain({ dataRoot: dir })
  assert.equal(c.watchdog.restore().ok, true, '修剪之后最新一份仍然能恢复（基底没被剪掉）')
  rmSync(dir, { recursive: true, force: true })
})

test('boot()：第一次没有快照正常启动；停机落最后一份；再 boot 自动恢复', async () => {
  const dir = root()
  const first = boot({ dataRoot: dir })
  let second = null
  try {
    assert.equal(first.restored.ok, false, '第一次启动：没有快照')
    assert.equal(first.restored.reason, 'no_snapshots')
    await grow(first.brain)
    first.stop()
    assert.ok(readdirSync(join(dir, 'snapshots')).some((f) => f.endsWith('.json')), '停机落了最后一份快照')

    second = boot({ dataRoot: dir })
    assert.equal(second.restored.ok, true, '再启动自动恢复')
    assert.equal(second.brain.tunnel.nodes.length, first.brain.tunnel.nodes.length)
    assert.ok(second.brain.tunnel.development.regions.temporal, '脑区发育回来了')
    assert.equal(second.brain.psyche.caresView().length, first.brain.psyche.caresView().length)
    assert.ok(second.brain.status().self.agency.length >= 1)
  } finally {
    first.stop()                      // 断言失败也要清掉心跳，否则测试进程不退出
    if (second) second.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('boot()：恢复期间任何异常都不让启动失败（按全新状态启动）', async () => {
  const dir = root()
  const first = boot({ dataRoot: dir })
  first.stop()
  for (const f of readdirSync(join(dir, 'snapshots'))) writeFileSync(join(dir, 'snapshots', f), 'not json')
  const second = boot({ dataRoot: dir })
  try {
    assert.equal(second.restored.ok, false)
    assert.ok(second.brain.status().emotion.dims.喜 >= 0, '照常可用')
  } finally {
    second.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('重启后时钟：关着的那段不算醒着（程序关了就是不在场），也不会因恢复崩掉', async () => {
  const dir = root()
  const a = createBrain({ dataRoot: dir })
  const snap = a.watchdog.snapshot()
  // 把快照里的「上次心跳」改到 3 小时前，模拟关机 3 小时
  const data = a.watchdog.read(snap.split('/').pop())
  data.clock.last = Date.now() - 3 * 3600e3
  writeFileSync(snap, JSON.stringify(data))      // 按旧版格式（没有 kind，直接是各子系统状态）写回——顺便覆盖旧格式兼容
  const b = createBrain({ dataRoot: dir })
  b.watchdog.restore()
  b.clock.tick()
  const c = b.clock.snapshot()
  assert.ok(c.absentMin >= 170, `关着的 3 小时记成不在场：${c.absentMin}`)
  assert.ok(c.awakeHours < 0.1, '关着的那段不算醒着')
  rmSync(dir, { recursive: true, force: true })
})

test('拒绝空壳、缺主块、超前修订、跨窗回执，按旧快照补齐已提交的经历', async (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = createBrain({ dataRoot: dir })
  const good = a.watchdog.snapshot()
  await a.receive({ windowId: 'A', eventId: 'event', payload: '今天很开心' })
  const state = a.experience.state()
  for (const modify of [
    () => ({}),
    raw => ({ ...raw, parts: { experience: state } }),
    raw => { raw.parts.experience = { ...state, head: { ...state.head, revision: 101 } }; return raw },
    raw => { raw.parts.experience = { ...state, owner: '另一个窗口' }; return raw },
  ]) {
    const file = a.watchdog.snapshot()
    writeFileSync(file, JSON.stringify(modify(JSON.parse(readFileSync(file)))))
  }
  a.store.close()
  const b = boot({ dataRoot: dir })
  t.after(() => b.stop())
  assert.equal(b.restored.skipped, 4)
  assert.ok(good.endsWith(b.restored.file))
  assert.equal(b.restored.recovered, 1)
  assert.equal(b.brain.experience.snapshot().revision, 1)
  assert.equal(b.brain.tunnel.nodes.length, 1)
})

test('快照目录不可读仍从 SQLite 检查点恢复，旧事件不能重播', async (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = createBrain({ dataRoot: dir })
  const message = { windowId: 'A', eventId: 'event', payload: '我喜欢你的画' }
  await a.receive(message)
  const state = a.experience.state()
  a.store.close()
  writeFileSync(join(dir, 'snapshots'), '阻止访问目录')
  t.mock.method(console, 'error', () => {})
  const b = boot({ dataRoot: dir })
  t.after(() => b.stop())
  assert.equal(b.restored.recovered, 1)
  assert.deepEqual(b.brain.experience.state(), state)
  assert.ok((await b.brain.receive(message)).duplicate)
  assert.equal(b.brain.experience.snapshot().revision, 1)
})

test('快照与 SQLite 检查点同时不可用时不落空状态，修复后可再启动', async (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const a = createBrain({ dataRoot: dir })
  await a.receive({ windowId: 'A', eventId: 'input', payload: '我在看下雨' })
  const read = "SELECT value FROM meta WHERE key='experience:head'"
  const update = "UPDATE meta SET value=? WHERE key='experience:head'"
  const raw = a.store.prepare(read).get().value
  a.store.close()
  for (const bad of ['{', '{}', JSON.stringify({ ...JSON.parse(raw), owner: 'mismatch' })]) {
    const b = createBrain({ dataRoot: dir })
    b.store.prepare(update).run(bad)
    b.store.close()
    assert.throws(() => {
      const unexpected = boot({ dataRoot: dir })
      t.after(() => unexpected.stop())
    }, /经历检查点/)
    assert.equal(existsSync(join(dir, 'snapshots')), false)
    const check = createBrain({ dataRoot: dir })
    assert.equal(check.store.prepare(read).get().value, bad)
    check.store.prepare(update).run(raw)
    check.store.close()
  }
  const next = boot({ dataRoot: dir })
  t.after(() => next.stop())
  assert.equal(next.brain.experience.snapshot().revision, 1)
})
