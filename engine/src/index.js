// src/index.js
// 引擎入口 —— 单实例大脑的启动点。
//
// 主循环：1 秒统一时钟（不是 100ms 忙等）：
//   - 输入在 receive 内直接提交，心跳不承担消息处理
//   - 每秒调 tickAll() 驱动情绪/神经化学/身体时钟/内循环随真实时间演化

import { pathToFileURL } from 'node:url'
import { localWeights } from './memory/embed.js'
import { prepareDataRoot } from './core/store.js'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createBrain } from './core/brain.js'
import { defaultDataRoot } from './core/config.js'

const TICK_MS = 1000

export function boot(options = {}) {
  // 单实例运行。独立锁库不占用 state.db 的写事务，进程异常退出时由系统释放。
  const root = options.dataRoot || defaultDataRoot()
  prepareDataRoot(root)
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
  // 快照坏了退到上一份；没有可用快照时仍要读取 SQLite 的经历检查点。
  let restored = { ok: false, reason: 'not_run' }
  try {
    restored = brain.watchdog.restore()
  } catch (cause) {
    restored = { ok: false, reason: 'snapshot_unavailable' }
    console.error('[boot] 快照不可用，改从已提交的经历恢复：', cause)
  }
  if (!restored.ok) {
    try {
      const recovered = brain.recoverExperiences()
      if (recovered) restored = { ...restored, recovered }
    } catch (cause) {
      try { brain.store.close() } finally { lock.close() }
      throw new Error('鲢汐经历检查点无法恢复，停止启动以免覆盖原状态', { cause })
    }
  }
  // 已安装当前型号的本地权重时提前加载。只读本地文件，不索引原文或调用云端。
  if (brain.config.engineEnabled && brain.config.embedMode === 'local' && localWeights(root, brain.config.embedLocalModel)) {
    void brain.embedder.ready()
  }
  // 定时快照（默认每分钟；记忆本体在 sqlite 里自带持久化，这里存的是随时间演化的状态）
  brain.watchdog.start()

  let stopped = false
  // 统一主循环时钟
  // 一次心跳出错不能把整个进程带走：嵌在宿主里（DSH 面板）时，未捕获异常 = 宿主退出。
  // 出错就记下来、跳过这一拍，下一拍照常。
  let heartbeatErrors = 0
  // tickAll 按实际经过时间演化。前一拍还在排队时无需追加重复的心跳。
  let ticking = false
  const heartbeat = setInterval(async () => {
    if (stopped || ticking) return
    ticking = true
    try {
      await brain.tickAll()
      if (!stopped) brain.watchdog.beat()
    } catch (cause) {
      heartbeatErrors++
      console.error('[heartbeat] tickAll 出错（不影响下一拍）：', cause)
    } finally {
      ticking = false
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
      brain.watchdog.stop()
      try {
        brain.model.disconnect()
        brain.studio?.close()
        try {
          brain.watchdog.snapshot()
          return true
        } catch (cause) {
          console.error('[boot] 停机快照写入失败，保留上一份：', cause)
          return false
        }
      } finally {
        try { brain.store.close() } finally { lock.close() }
      }
    },
  }
}

export { createBrain }

// 直接运行（`node src/index.js` / `npm start`）时独立启动；被别处 import（面板、测试）时不会自动启动。
// 收到 SIGINT / SIGTERM 时先释放写锁。末次快照未确认时返回非零退出码。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const running = boot()
  let stopping = false
  const shutdown = (signal) => {
    if (stopping) return
    stopping = true
    const saved = running.stop()
    console.log('[lianxi] 收到 ' + signal + (saved ? '：已存快照并停止' : '：已停止，未能确认停机快照'))
    process.exit(saved ? 0 : 1)
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  console.log(`[lianxi] 已启动，数据目录：${defaultDataRoot()}；${running.restored.ok ? '已从快照恢复' : running.restored.recovered ? '已从经历检查点恢复' : '没有可恢复的快照'}`)
}
