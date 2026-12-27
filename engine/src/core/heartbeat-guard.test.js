// src/core/heartbeat-guard.test.js
// 心跳护栏：一次心跳出错不能把整个进程带走。
//
// 为什么重要：这个引擎被嵌在 DSH 面板里跑（进程是宿主的）。Node 里定时器回调抛出 =
// 未捕获异常 = **宿主直接退出**。所以 tickAll() 出错只能记下来、跳过这一拍。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot } from '../index.js'

// 轮询等条件满足，而不是固定 sleep 一段时长。
// 固定 sleep 依赖真实墙钟时序：CI 慢机器上 2.3s 内心跳可能只跑 1 拍，`calls >= 2` 偶发失败（v1.2.0 首推就撞上过）。
// 轮询更快（条件一满足就返回）也更稳（最多等到 deadline）。
async function waitFor(cond, { deadline = 5000, step = 50, what = 'condition' } = {}) {
  const t0 = Date.now()
  for (;;) {
    if (cond()) return
    if (Date.now() - t0 >= deadline) throw new Error(`等不到 ${what}（${deadline}ms 超时）`)
    await new Promise((resolve) => setTimeout(resolve, step))
  }
}

test('心跳不再调用 step，tickAll 抛错后下一拍照常跑', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-heartbeat-'))
  const origError = console.error
  const logged = []
  console.error = (...args) => { logged.push(args.join(' ')) }
  let running = null
  try {
    running = boot({ dataRoot: dir })
    assert.equal(running.heartbeatErrors(), 0)
    let calls = 0
    assert.equal(running.brain.step, undefined)
    running.brain.tickAll = () => { calls++; throw new Error('tick 炸了') }
    // 等至少两拍（TICK_MS = 1s）
    await waitFor(() => calls >= 2, { what: '心跳跑满两拍' })
    assert.ok(running.heartbeatErrors() >= 2, `错误被记下：${running.heartbeatErrors()}`)
    assert.ok(logged.some((x) => x.includes('tick 炸了')), '日志里有原因')
  } finally {
    console.error = origError
    if (running) running.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tickAll() 返回的 Promise 拒绝：算错误但不退出（不能让未处理的拒绝冒到宿主）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-heartbeat2-'))
  const origError = console.error
  console.error = () => {}
  let running = null
  try {
    running = boot({ dataRoot: dir })
    running.brain.tickAll = () => Promise.reject(new Error('tickAll 炸了'))
    await waitFor(() => running.heartbeatErrors() >= 1, { what: '拒绝被接住并记下' })
    assert.ok(running.heartbeatErrors() >= 1, `拒绝被接住并记下：${running.heartbeatErrors()}`)
  } finally {
    console.error = origError
    if (running) running.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tickAll() 同步抛错：同样不退出', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-heartbeat3-'))
  const origError = console.error
  console.error = () => {}
  let running = null
  try {
    running = boot({ dataRoot: dir })
    running.brain.tickAll = () => { throw new Error('同步炸了') }
    await waitFor(() => running.heartbeatErrors() >= 1, { what: '同步抛错被接住' })
    assert.ok(running.heartbeatErrors() >= 1, String(running.heartbeatErrors()))
  } finally {
    console.error = origError
    if (running) running.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('上一拍未完成不积压，只有成功完成的心跳能续期，关停后不再续期', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-heartbeat-pending-'))
  let pulse
  t.mock.method(globalThis, 'setInterval', (fn, ms) => {
    if (ms === 1000) pulse = fn
    return { unref() {} }
  })
  t.mock.method(console, 'error', () => {})
  const running = boot({ dataRoot: dir })
  t.after(() => { running.stop(); rmSync(dir, { recursive: true, force: true }) })
  const { brain } = running
  let now = brain.watchdog.lastBeat() + 181_000
  t.mock.method(Date, 'now', () => now)
  const wait = Promise.withResolvers()
  let calls = 0
  brain.tickAll = () => { calls++; return wait.promise }
  const first = pulse()
  for (let i = 0; i < 180; i++) pulse()
  assert.equal(calls, 1)
  assert.equal(brain.watchdog.isAlive(), false)
  wait.reject(new Error('卡住的心跳失败'))
  await first
  assert.equal(running.heartbeatErrors(), 1)
  assert.equal(brain.watchdog.isAlive(), false)
  brain.tickAll = async () => {}
  await pulse()
  assert.equal(brain.watchdog.lastBeat(), now)
  const last = pulse()
  running.stop()
  now += 181_000
  await last
  await pulse()
  assert.equal(brain.watchdog.isAlive(), false)
})

test('关停后排在单写队列中的任务不再触碰已关闭的库', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-heartbeat-stop-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const running = boot({ dataRoot: dir })
  const { brain } = running
  const message = brain.receive({ windowId: 'A', payload: '我还在这里', eventId: 'queued' })
  const touch = brain.interact('pat', { eventId: 'queued-pat' })
  const tick = brain.tickAll()
  running.stop()
  assert.equal(brain.store.isOpen, false)
  assert.equal((await message).disabled, true)
  assert.equal((await touch).reason, 'engine-disabled')
  assert.equal(await tick, null)
  const next = boot({ dataRoot: dir })
  t.after(() => next.stop())
  assert.equal(next.brain.experience.snapshot().revision, 0)
})

test('人工入睡与自动整理中途关停，取消待处理索引，迟到任务不写已关的审计库', async (t) => {
  for (const automatic of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'lianxi-tidy-stop-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const running = boot({ dataRoot: dir })
    const { brain } = running
    brain.config.embedMode = 'local'
    brain.config.sleepEnabled = true
    brain.config.deepTidyHour = brain.clock.hourOf()
    const task = Promise.withResolvers()
    let active
    brain.embedder.index = (_items, { signal } = {}) => { active = signal; return task.promise }
    const work = automatic ? brain.maybeDeepTidy() : brain.goToSleep()
    assert.ok(work)
    running.stop()
    task.resolve(0)
    const result = await work
    assert.ok(active?.aborted)
    assert.equal(automatic ? result.interrupted : result, automatic)
    assert.equal(brain.store.isOpen, false)
  }
})

test('关停中子系统清理异常也释放写锁', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-stop-lock-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const running = boot({ dataRoot: dir })
  running.brain.studio.close = () => { throw new Error('写作回执未能落盘') }
  assert.throws(() => running.stop(), /写作回执/)
  assert.equal(running.brain.store.isOpen, false)
  const next = boot({ dataRoot: dir })
  next.stop()
})
