// src/core/rolling-backup.js
// 三格滚动全量备份（规格 v1.3 Q4）。
//
// 把整个 dataRoot 目录（state.db、config.json、快照、凭据……）复制成三个滚动槽位，
// 默认目标间隔为 12h，实际回退窗口取决于最近一次成功备份。这是「灾难恢复」层，
// 比 watchdog 的分钟级状态快照更粗但覆盖更全（连 sqlite 一起带走）。
//
// 槽位放在 dataRoot 外面（`<dataRoot>.backup/`），避免复制时把自己套进去。
// SQLite 用 VACUUM INTO 取一致快照；文件复制不能碰正在持锁的数据库与锁文件。

import { cpSync, mkdirSync, rmSync, existsSync, renameSync, writeFileSync, readFileSync,
  chmodSync, mkdtempSync, closeSync, constants, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'

// 轻量巡检不打开 SQLite，不创建目录、WAL 或临时文件。完整性与审计另由离线 CLI 核验。
export function inspectBackupSlot(dir, outer, slot, {strict=false}={}) {
  const result = { slot, at: null, ok: false, valid: false, dir }
  function metadata(path) {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096) return null
    const bytes = readFileSync(path)
    if (bytes.length!==stat.size) throw new Error('备份元数据读取不完整')
    const value = JSON.parse(bytes.toString('utf8'))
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
    for (const suffix of ['-wal','-journal']) {
      const journal = lstatSync(file+suffix, {throwIfNoEntry:false})
      if (journal && (!journal.isFile() || journal.size !== 0)) return result
    }
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const header = Buffer.alloc(16)
      if (readSync(fd, header, 0, 16, 0)!==16) throw new Error('数据库头读取不完整')
      result.valid = header.toString() === 'SQLite format 3\0'
    } finally { closeSync(fd) }
  } catch (error) {
    if (error instanceof SyntaxError || error.code==='ENOENT' || error.code==='ENOTDIR') return result
    // 暂时无法读取不等于空槽或坏槽。只读巡检可继续，轮换和补记必须停止。
    if (strict) throw error
    result.valid=false
    result.unreadable=true
  }
  return result
}

// 只为即将轮换的完整暂存登记目录身份与文件清单，不读取正文。重命名不改变 inode 和 mtime。
function treeStamp(path) {
  const hash=createHash('sha256')
  function visit(file,name) {
    const stat=lstatSync(file,{bigint:true})
    if (!stat.isDirectory() && !(stat.isFile() && stat.nlink===1n)) throw Error('暂存包含异常文件')
    hash.update(JSON.stringify([name,String(stat.dev),String(stat.ino),String(stat.size),String(stat.mtimeNs)]))
    if (stat.isDirectory()) for (const part of readdirSync(file).sort()) visit(join(file,part),join(name,part))
  }
  visit(path,'.')
  return hash.digest('hex')
}

// 只收回本轮开始前、同槽、同目录名、清单仍吻合的中断任务。旧版本、额外文件或链接留给人工检查。
function reclaim(root,dirs,slot) {
  for (const entry of dirs) {
    if (!entry.isDirectory() || !/^\.writing-[a-zA-Z0-9]{6}$/.test(entry.name)) continue
    try {
      const dir=join(root,entry.name), mark=join(dir,'.rotation-v1')
      if (!lstatSync(dir).isDirectory()) continue
      const stat=lstatSync(mark,{throwIfNoEntry:false})
      if (!stat?.isFile() || stat.nlink!==1 || stat.size>1024) continue
      const receipt=JSON.parse(readFileSync(mark,'utf8'))
      if (receipt.slot!==slot || receipt.job!==entry.name ||
          ![receipt.next,receipt.meta].every(token=>typeof token==='string' && /^[0-9a-f]{64}$/.test(token))) continue
      if (readdirSync(dir).every(name=>name==='.rotation-v1' ||
          (['previous','next','meta'].includes(name) && treeStamp(join(dir,name))===receipt[name]))) {
        rmSync(dir,{recursive:true})
      }
    } catch { /* 不确定时保留，清理失败不撤销已发布的新备份。 */ }
  }
}

export function createRollingBackup({ dataRoot, slots = 3, store = null, checkpoint = null, now = Date.now } = {}) {
  dataRoot = resolve(dataRoot)
  if (dirname(dataRoot) === dataRoot) throw new Error('备份目录不能是文件系统根目录')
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
   * 先用空槽，再替换最旧的快照，重启后仍按磁盘上的时间选择。
   * 新槽位完整写入后才切换，切换失败时保留上一份。
   * @returns {{ slot: number, at: number, file: string, cleanupPending?: boolean }}
   */
  function backup({beforePublish}={}) {
    if (!lstatSync(dataRoot).isDirectory()) throw new Error('无效数据目录')
    mkdirSync(backupRoot, { recursive:true, mode:0o700 })
    if (!lstatSync(backupRoot).isDirectory()) throw new Error('无效备份目录')
    if (typeof checkpoint === 'function') checkpoint()
    const rows = list({strict:true})
    const ordered = rows.slice(cursor).concat(rows.slice(0,cursor))
    const {slot:i} = ordered.find(row=>!row.ok) || ordered.find(row=>!row.valid) ||
      ordered.sort((a,b)=>a.at-b.at)[0]
    const target = slotDir(i)
    const dirs = readdirSync(backupRoot,{withFileTypes:true})
    const temp = mkdtempSync(join(backupRoot,'.writing-'))
    const next = join(temp,'next'), previous = join(temp,'previous'), meta = join(temp,'meta')
    let published = null
    try {
      // 即使只读打开再关闭同一 inode，也可能释放本进程持有的 POSIX 文件锁。
      const exclude = /^(?:state\.db|\.writer\.sqlite|\.studio\.sqlite)(?:-wal|-shm|-journal)?$/u
      cpSync(dataRoot,next,{recursive:true,filter:path=>{
        const name = path.slice(dataRoot.length + 1)
        if (exclude.test(name) || name === '.backup-meta.json') return false
        const s = lstatSync(path)
        if (!s.isDirectory() && !(s.isFile() && s.nlink === 1)) throw new Error('备份中存在异常文件')
        return true
      }})
      chmodSync(next,0o700)
      const dest = join(next,'state.db')
      if (store) store.prepare('VACUUM INTO ?').run(dest)
      else {
        // 独立旧调用没有提供连接，隔离读取，绝不在本进程另开或直接复制主库。
        const source = join(dataRoot,'state.db')
        if (!lstatSync(source).isFile()) throw new Error('无效数据库')
        const result = spawnSync(process.execPath,['--input-type=module','-e',
          "import {DatabaseSync} from 'node:sqlite'; const db=new DatabaseSync(process.argv[1],{readOnly:true}); db.prepare('VACUUM INTO ?').run(process.argv[2]); db.close()",
          source,dest],{env:{},stdio:'ignore',timeout:60000})
        if (result.status !== 0) throw new Error('独立数据库备份失败')
      }
      chmodSync(dest,0o600)
      const at = now()
      const json = JSON.stringify({at,slot:i,slots:rows.length})
      writeFileSync(join(next,'.backup-meta.json'),json)
      writeFileSync(meta,json)
      if (!inspectBackupSlot(next,meta,i,{strict:true}).valid) throw new Error('备份初检失败')
      const receipt = {slot:i,job:basename(temp),next:treeStamp(next),meta:treeStamp(meta),
        previous:existsSync(target)?treeStamp(target):null}
      writeFileSync(join(temp,'.rotation-v1'),JSON.stringify(receipt),{flag:'wx',mode:0o600})
      // 仅自动任务在本库登记本次准备发布的两项文件身份。记录失败则保留原槽。
      beforePublish?.({slot:i,at,next:receipt.next,meta:receipt.meta})
      if (existsSync(target)) renameSync(target,previous)
      try {
        renameSync(next,target)
        renameSync(meta,metaFile(i))
        published = {slot:i,at,file:target}
      } catch (error) {
        if (!existsSync(next)) renameSync(target,next)
        if (existsSync(previous)) renameSync(previous,target)
        throw error
      }
      if (inspectBackupSlot(target,metaFile(i),i).valid) reclaim(backupRoot,dirs,i)
      cursor = (i+1)%rows.length
      return published
    } finally {
      if (published) {
        // 两次改名都已完成。清理失败不能把成功轮换伪装成需要再次复制的失败。
        try { rmSync(temp,{recursive:true,force:true}) }
        catch { published.cleanupPending=true }
      } else if (!existsSync(previous)) rmSync(temp,{recursive:true,force:true})
    }
  }

  // 只在上次发布与时间记账之间中断时调用。单看时间和槽号不能证明是同一次轮换。
  function confirms(receipt) {
    const i=receipt?.slot
    if (!Number.isInteger(i) || i<0 || i>=resolveSlots() || !Number.isSafeInteger(receipt.at) ||
        !lstatSync(backupRoot,{throwIfNoEntry:false})?.isDirectory()) return false
    const dir=slotDir(i),meta=metaFile(i)
    const row=inspectBackupSlot(dir,meta,i,{strict:true})
    return row.valid && row.at===receipt.at && treeStamp(meta)===receipt.meta && treeStamp(dir)===receipt.next
  }

  /** ok 表示存在槽位目录，valid 表示元数据与数据库文件初检通过。 */
  function list({strict=false}={}) {
    const slotCount = resolveSlots()
    let root
    try { root=lstatSync(backupRoot,{throwIfNoEntry:false}) }
    catch (error) {
      if (strict) throw error
      return Array.from({length:slotCount},(_,slot)=>({slot,at:null,ok:false,valid:false,dir:slotDir(slot),unreadable:true}))
    }
    const out = []
    let pending
    for (let i = 0; i < slotCount; i++) {
      let entry=root?.isDirectory() ? inspectBackupSlot(slotDir(i),metaFile(i),i,{strict})
        : {slot:i, at:null, ok:false, valid:false, dir:slotDir(i)}
      // 轮换中断时仅承认与正式外部回执匹配的上一份，从不采用未提交的 next。
      if (!entry.valid && !entry.unreadable && root?.isDirectory()) {
        if (pending===undefined) {
          try {
            pending=readdirSync(backupRoot,{withFileTypes:true}).filter(e=>
              e.isDirectory() && /^\.writing-[a-zA-Z0-9]{6}$/.test(e.name))
          } catch (error) {
            if (strict) throw error
            pending=null
          }
        }
        if (pending===null) entry.unreadable=true
        else for (const e of pending) {
          const old=inspectBackupSlot(join(backupRoot,e.name,'previous'),metaFile(i),i,{strict})
          if (old.valid || old.unreadable) {entry=old;break}
        }
      }
      out.push(entry)
    }
    return out
  }

  // 独立调用只能还原到显式指定的新目录。切换已有目录必须经过停机校验。
  function restore(slot, destination) {
    const i = Number(slot)
    if (!Number.isInteger(i) || i < 0 || i >= resolveSlots()) return { ok: false, reason: 'bad_slot' }
    if (!destination || resolve(destination)===dataRoot || existsSync(destination)) {
      return {ok:false,reason:'new_directory_required'}
    }
    const source=list()[i]
    if (!source.valid) return {ok:false,reason:'invalid_slot'}
    mkdirSync(destination,{mode:0o700})
    for (const name of readdirSync(source.dir)) {
      cpSync(join(source.dir,name),join(destination,name),{recursive:true,force:false,errorOnExist:true})
    }
    return { ok: true, from: i }
  }

  // 运行中的引擎绝不暴露旧版覆盖接口。停机恢复走显式离线命令。
  return { backup, list, confirms, ...(!store ? {restore} : {}), backupRoot: () => backupRoot }
}
