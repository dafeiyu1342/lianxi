// src/core/rolling-backup.js
// 三格滚动全量备份（规格 v1.3 Q4）。
//
// 把整个 dataRoot 目录（state.db、config.json、快照、凭据……）复制成三个滚动槽位，
// 12h 一次（频率由接线方决定），原子写，崩溃最多丢 12h——这是「灾难恢复」层，
// 比 watchdog 的分钟级状态快照更粗但覆盖更全（连 sqlite 一起带走）。
//
// 槽位放在 dataRoot 外面（`<dataRoot>.backup/`），避免复制时把自己套进去。
// 零依赖：用 node:fs 的 cpSync 递归复制；sqlite 走 WAL，备份前先 checkpoint 让 db 落盘完整。

import { cpSync, mkdirSync, rmSync, existsSync, renameSync, writeFileSync, readFileSync,
  closeSync, constants, lstatSync, openSync, readSync } from 'node:fs'
import { join } from 'node:path'

// 轻量巡检不打开 SQLite，不创建目录、WAL 或临时文件。完整性与审计另由离线 CLI 核验。
function inspectSlot(dir, outer, slot) {
  const result = { slot, at: null, ok: false, valid: false, dir }
  function metadata(path) {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) return null
    const value = JSON.parse(readFileSync(path, 'utf8'))
    return value?.slot === slot && Number.isSafeInteger(value.slots) && value.slots > slot &&
      Number.isSafeInteger(value.at) && value.at >= 0 && value.at <= 8.64e15 ? value : null
  }
  try {
    result.ok = lstatSync(dir).isDirectory()
    if (!result.ok) return result
    const meta = metadata(outer)
    if (!meta) return result
    result.at = meta.at
    const inner = metadata(join(dir, '.backup-meta.json'))
    if (inner?.at !== meta.at || inner.slots !== meta.slots) return result
    const file = join(dir, 'state.db'), stat = lstatSync(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 100) return result
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const header = Buffer.alloc(16)
      result.valid = readSync(fd, header, 0, 16, 0) === 16 && header.toString() === 'SQLite format 3\0'
    } finally { closeSync(fd) }
  } catch { /* 单个文件丢失或损坏不妨碍列出其他槽位。 */ }
  return result
}

export function createRollingBackup({ dataRoot, slots = 3, checkpoint = null, now = Date.now } = {}) {
  const backupRoot = `${dataRoot}.backup`
  let cursor = 0   // 下一个要写的槽位序号（0..slots-1 循环）
  const resolveSlots = () => {
    const raw = typeof slots === 'function' ? slots() : slots
    const n = Number(raw)
    return Number.isSafeInteger(n) && n >= 1 ? n : 3
  }

  function slotDir(i) {
    return join(backupRoot, `slot-${i}`)
  }

  function metaFile(i) {
    return join(backupRoot, `slot-${i}.meta.json`)
  }

  /**
   * 备份一次：checkpoint 后把整个 dataRoot 复制到下一个槽位（滚动覆盖最旧的）。
   * 原子写：先复制到 .tmp，再 rename 成正式槽位——进程死在半路留下的是 .tmp，不算数。
   * @returns {{ slot: number, at: number, file: string }}
   */
  function backup() {
    if (!existsSync(dataRoot)) throw new Error(`dataRoot 不存在：${dataRoot}`)
    mkdirSync(backupRoot, { recursive: true })

    // 备份前把 WAL 里的数据落进 state.db，让复制出的 db 是完整可用的
    if (typeof checkpoint === 'function') {
      try { checkpoint() } catch { /* checkpoint 失败不阻断备份（WAL 三个文件一起复制，仍可恢复） */ }
    }

    const slotCount = resolveSlots()
    const i = cursor % slotCount
    const target = slotDir(i)
    const tmp = `${target}.tmp`
    rmSync(tmp, { recursive: true, force: true })
    cpSync(dataRoot, tmp, { recursive: true })

    const at = now()
    writeFileSync(join(tmp, '.backup-meta.json'), JSON.stringify({ at, slot: i, slots: slotCount }))

    // 原子切换：旧的槽位删掉，tmp 改名上位
    rmSync(target, { recursive: true, force: true })
    renameSync(tmp, target)
    writeFileSync(metaFile(i), JSON.stringify({ at, slot: i, slots: slotCount }))

    cursor += 1
    return { slot: i, at, file: target }
  }

  /** ok 表示存在槽位目录，valid 表示元数据与数据库文件初检通过。 */
  function list() {
    const slotCount = resolveSlots()
    const root = lstatSync(backupRoot, { throwIfNoEntry: false })
    const out = []
    for (let i = 0; i < slotCount; i++) {
      out.push(root?.isDirectory() ? inspectSlot(slotDir(i), metaFile(i), i)
        : {slot:i, at:null, ok:false, valid:false, dir:slotDir(i)})
    }
    return out
  }

  /**
   * 从某个槽位恢复整个 dataRoot（破坏性：覆盖当前 dataRoot）。
   * @returns {{ ok: boolean, reason?: string, from: number }}
   */
  function restore(slot) {
    const i = Number(slot)
    if (!Number.isInteger(i) || i < 0 || i >= resolveSlots()) return { ok: false, reason: 'bad_slot' }
    if (!existsSync(slotDir(i))) return { ok: false, reason: 'missing_slot' }
    rmSync(dataRoot, { recursive: true, force: true })
    cpSync(slotDir(i), dataRoot, { recursive: true })
    return { ok: true, from: i }
  }

  return { backup, list, restore, backupRoot: () => backupRoot }
}
