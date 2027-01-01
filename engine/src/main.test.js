// src/main.test.js
// 独立运行入口：`node src/index.js` 真的会启动并一直跑，收到信号存快照后正常退出；
// 被 import 时不会自动启动。用子进程测，因为入口依赖 process.argv[1]。

import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ENTRY = join(import.meta.dirname, 'index.js')
const waitFor = (fn, ms = 8000) => new Promise((resolve, reject) => {
  const t0 = Date.now()
  const tick = () => { if (fn()) return resolve(); if (Date.now() - t0 > ms) return reject(new Error('等待超时')); setTimeout(tick, 50) }
  tick()
})

function launch(dir) {
  const child = spawn(process.execPath, [ENTRY], { env: { ...process.env, LIANXI_DATA_ROOT: dir }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { out += d })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  return { child, exited, output: () => out }
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-main-'))
  const processes = []
  t.after(async () => {
    // 启动超时或中途断言失败时，仍要收回本用例启动的常驻进程。
    for (const { child, exited } of processes) {
      if (child.exitCode === null && child.signalCode === null && child.kill('SIGKILL')) await exited
    }
    rmSync(dir, { recursive: true, force: true })
  })
  function start() {
    const app = launch(dir)
    processes.push(app)
    return app
  }
  return { dir, start }
}

test('直接运行：启动后一直跑（不会立刻退出），数据目录被建出来', async t => {
  const { dir, start } = fixture(t)
  const p = start()
  await waitFor(() => p.output().includes('已启动'))
  await waitFor(() => existsSync(join(dir, 'state.db')))
  await new Promise((r) => setTimeout(r, 1500))
  assert.equal(p.child.exitCode, null, '1.5 秒后还在跑')
  p.child.kill('SIGTERM')
  await p.exited
})

test('SIGTERM：存最后一份快照后正常退出（退出码 0）；下次启动从快照恢复', async t => {
  const { dir, start } = fixture(t)
  const a = start()
  await waitFor(() => a.output().includes('已启动'))
  assert.match(a.output(), /没有可恢复的快照/)
  a.child.kill('SIGTERM')
  const r = await a.exited
  assert.equal(r.code, 0, '收到 SIGTERM 正常退出')
  assert.match(a.output(), /已存快照并停止/)
  assert.ok(readdirSync(join(dir, 'snapshots')).some((f) => f.endsWith('.json')), '停机落了快照')

  const b = start()
  await waitFor(() => b.output().includes('已启动'))
  assert.match(b.output(), /已从快照恢复/)
  b.child.kill('SIGINT')
  assert.equal((await b.exited).code, 0, 'SIGINT 同样正常退出')
})

test('被 import 时不会自动启动（面板和测试都靠这点）', t => {
  const { dir } = fixture(t)
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify('file://' + ENTRY)}); console.log('imported')`], {
    env: { ...process.env, LIANXI_DATA_ROOT: dir }, encoding: 'utf8', timeout: 8000,
  })
  assert.equal(r.status, 0)
  assert.match(r.stdout, /imported/)
  assert.doesNotMatch(r.stdout, /已启动/)
  assert.equal(existsSync(join(dir, 'state.db')), false, '没有建数据库：没有启动')
})
