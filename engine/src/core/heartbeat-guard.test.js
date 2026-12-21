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
