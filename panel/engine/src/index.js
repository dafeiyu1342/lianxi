// src/index.js
// 引擎入口 —— 单实例大脑的启动点。
//
// 主循环：1 秒统一时钟（不是 100ms 忙等）：
//   - 输入在 receive 内直接提交，心跳不承担消息处理
//   - 每秒调 tickAll() 驱动情绪/神经化学/身体时钟/内循环随真实时间演化

import { pathToFileURL } from 'node:url'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createBrain } from './core/brain.js'
import { defaultDataRoot } from './core/config.js'

const TICK_MS = 1000

export function boot(options = {}) {
  // 单实例运行。独立锁库不占用 state.db 的写事务，进程异常退出时由系统释放。
  const root = options.dataRoot || defaultDataRoot()
  mkdirSync(root, { recursive: true })
  const lock = new DatabaseSync(join(root, '.writer.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch (cause) {
    lock.close()
    throw new Error('无法独占鲢汐数据目录，请检查是否已有运行中的引擎', { cause })
  }
  let brain
  try { brain = createBrain({ ...options, dataRoot: root }) }
  catch (cause) { lock.close(); throw cause }

  // 崩溃恢复：把上次的快照写回（情绪/神经化学/身体时钟/欲望/性格/自我/精神网）。
  // 没有快照就是第一次启动；快照坏了退到上一份；任何失败都不能让启动失败。
  let restored = { ok: false, reason: 'not_run' }
  try {
    restored = brain.watchdog.restore()
    if (!restored.ok) {
      const recovered = brain.recoverExperiences()
      if (recovered) restored = { ...restored, recovered }
    }
  } catch (cause) {
    console.error('[boot] 快照恢复失败，按全新状态启动：', cause)
  }
  // 定时快照（默认每分钟；记忆本体在 sqlite 里自带持久化，这里存的是随时间演化的状态）
  brain.watchdog.start()

  let stopped = false
  // 统一主循环时钟
  // 一次心跳出错不能把整个进程带走：嵌在宿主里（DSH 面板）时，未捕获异常 = 宿主退出。
  // 出错就记下来、跳过这一拍，下一拍照常。
  let heartbeatErrors = 0
  const heartbeat = setInterval(() => {
    try {
      const p = brain.tickAll()  // 心跳驱动（单写者串行链已排队；fire-and-forget 即可，不需要等）
      if (p && typeof p.catch === 'function') {
        p.catch((cause) => { heartbeatErrors++; console.error('[heartbeat] tickAll 出错（不影响下一拍）：', cause) })
      }
    } catch (cause) {
      heartbeatErrors++
      console.error('[heartbeat] tickAll 同步出错：', cause)
    }
  }, TICK_MS)

  return {
    brain,
    restored,
    heartbeatErrors: () => heartbeatErrors,
    stop() {
      if (stopped) return
      stopped = true
      clearInterval(heartbeat)
      brain.studio?.close()
      brain.watchdog.stop()
      try { brain.watchdog.snapshot() } catch { /* 最后一份快照写不下也不能让停机失败 */ }
      try { brain.store.close() } finally { lock.close() }
    },
  }
}

export { createBrain }

// 直接运行（`node src/index.js` / `npm start`）时独立启动；被别处 import（面板、测试）时不会自动启动。
// 收到 SIGINT / SIGTERM：停主循环、存最后一份快照、正常退出（退出码 0）。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const running = boot()
  let stopping = false
  const shutdown = (signal) => {
    if (stopping) return
    stopping = true
    running.stop()
    console.log(`[lianxi] 收到 ${signal}：已存快照并停止`)
    process.exit(0)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  console.log(`[lianxi] 已启动，数据目录：${defaultDataRoot()}；${running.restored.ok ? '已从快照恢复' : '没有可恢复的快照，按全新状态启动'}`)
}
