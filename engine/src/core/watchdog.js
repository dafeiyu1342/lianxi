// src/core/watchdog.js
// 看门狗 + 快照 —— 崩溃防护（S8）。
//
// 快照：把大脑的可恢复状态（情绪/神经化学/身体时钟/内循环/经历/精神网…）落盘。
// 恢复：restore() 真正把这些状态写回 brain（不只读回来返回）。
// 记忆在 sqlite 里自带持久化，不需要快照。
// 真正的进程重启由 systemd/pm2 这类 supervisor 做（代码不自己重启自己）。
//
// 增量（P2）：以前每分钟把整个精神网（几百条记忆就是几 MB，大头是隧道）整份写一遍。现在：
//   - 每个子系统的状态先拆成「块」：小对象一块；长度超过 CHUNK 的数组按 CHUNK 个一块切开
//   - 第一次（或每 fullEvery 份、或增量比整份还大一半）写**整份**（kind:'full'，带全部块）
//   - 其余只写**相对于整份有变化的块**（kind:'delta'，指明 base 是哪一份整份）。
//     增量是「相对整份的累计」不是「相对上一份」，所以恢复只要读 整份 + 最新一份增量，链不会越拖越长
//   - 恢复遇到增量：基底整份缺了/坏了就当这一份坏的，退到上一份（和原来「坏快照退上一份」同一条路）
//   - 旧版本写的整份快照（没有 kind 字段，直接是各子系统状态）照样能读

import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, unlinkSync, renameSync, lstatSync,
  openSync, readSync, closeSync, fstatSync, constants } from 'node:fs'
import { join } from 'node:path'

/** 数组超过这么长就切块；块越小增量越省，但文件里的块越多。 */
export const CHUNK = 256

/** 快照里不属于子系统的字段。 */
const META_KEYS = new Set(['at'])
const SNAPSHOT = /^snapshot-(\d{15})-(\d{4,})\.json$/
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const CORE = ['emotion', 'neurochem', 'clock', 'loop']
// 浮现引用精神网，必须后加载。本子的旧版迁移可能写 SQLite，放到最后。
const SYSTEMS = [...CORE, 'sleep', 'psyche', 'self', 'tunnel', 'consequence', 'voice', 'recaller', 'experience', 'notebook']

/** 把一个子系统的状态拆成块：{ 块名: 值 }。大数组切开，其余留在主块里。 */
export function splitParts(name, state) {
  if (state === null || state === undefined) return {}
  if (typeof state !== 'object' || Array.isArray(state)) return { [name]: state }
  const rest = {}
  const parts = {}
  const chunks = {}
  for (const [k, v] of Object.entries(state)) {
    if (Array.isArray(v) && v.length > CHUNK) {
      const n = Math.ceil(v.length / CHUNK)
      chunks[k] = n
      for (let i = 0; i < n; i++) parts[`${name}#${k}#${i}`] = v.slice(i * CHUNK, (i + 1) * CHUNK)
    } else {
      rest[k] = v
    }
  }
  if (Object.keys(chunks).length) rest.__chunks = chunks
  parts[name] = rest
  return parts
}

// 写盘时只把序列化文本交给增量比较和下一份基底，不保留数组和节点引用。
export function partTexts(name, state) {
  return Object.entries(splitParts(name, state)).map(([key, value]) => [key, JSON.stringify(value)])
}

/** splitParts 的逆：把块拼回子系统的状态。缺块 → 返回 undefined（这份快照不完整，不能用）。 */
export function joinParts(name, parts) {
  const main = parts[name]
  if (main === undefined) return undefined
  if (main === null || typeof main !== 'object' || Array.isArray(main) || !main.__chunks) return main
  const { __chunks, ...state } = main
  for (const [k, n] of Object.entries(__chunks)) {
    if (!Number.isSafeInteger(n) || n <= 0) return undefined
    const arr = []
    for (let i = 0; i < n; i++) {
      const c = parts[`${name}#${k}#${i}`]
      if (!Array.isArray(c) || !c.length || c.length > CHUNK) return undefined
      arr.push(...c)
    }
    state[k] = arr
  }
  return state
}

/** 块名里的子系统名（`tunnel#nodes#3` → `tunnel`）。 */
const systemOf = (partName) => partName.split('#')[0]

// 运行检查只给可操作的分类，不带文件名、目录或底层异常。
export function storageProblem(error) {
  // node:sqlite 用扩展结果码，低八位是主码。整库备份的 VACUUM INTO 也可能先报空间或权限问题。
  if (error?.code==='ERR_SQLITE_ERROR' && Number.isInteger(error.errcode)) {
    const primary=error.errcode & 255
    if (primary===13) return 'space' // SQLITE_FULL
    if (primary===8 || primary===3) return 'access' // SQLITE_READONLY、SQLITE_PERM
  }
  if (error?.code==='ENOSPC' || error?.code==='EDQUOT') return 'space'
  if (['EACCES','EPERM','EROFS'].includes(error?.code)) return 'access'
  return 'write'
}

export function createWatchdog({ dataRoot, brain, intervalMs = 60e3, fullEvery = 20, maxDeltaRatio = 0.5, keep = 10 } = {}) {
  let lastBeat = Date.now()
  let snapshotTimer = null
  // 只缓存保留窗口内由本写者发布的基底名，避免每分钟重读多份完整精神网。
  const dependencies = new Map()

  // 当前整份的基准：块名 → 当时的 JSON 文本；以及它的文件名、之后写了几份增量
  let base = null           // { file, hashes: Map, stat }
  let sinceFull = 0
  let lastStats = null
  let lastSavedAt=null, problem=null, failures=0

  /** 此刻各子系统的状态（和旧版快照里的字段一一对应）。 */
  function collect(write = false) {
    return {
      emotion: brain.emotion.state?.() ?? brain.emotion.snapshot(),
      neurochem: brain.neurochem.state?.() ?? brain.neurochem.snapshot(),
      clock: brain.clock.state?.() ?? brain.clock.snapshot(),
      loop: brain.loop.status(),
      experience: brain.experience?.state() ?? null,
      sleep: brain.sleep && brain.sleep.state ? brain.sleep.state() : null,
      psyche: brain.psyche && brain.psyche.state ? brain.psyche.state() : null,
      self: brain.self && brain.self.state ? brain.self.state() : null,
      tunnel: write && brain.tunnel?.snapshotTexts ? brain.tunnel.snapshotTexts() : brain.tunnel?.state?.(),
      recaller: write && brain.recaller?.snapshotTexts ? brain.recaller.snapshotTexts() : brain.recaller?.state?.(),
      consequence: brain.consequence && brain.consequence.state ? brain.consequence.state() : null,
      notebook: brain.notebook && brain.notebook.state ? brain.notebook.state() : null,
      voice: brain.voice && brain.voice.state ? brain.voice.state() : null,
    }
  }

  function snapshot() {
    try {
      return writeSnapshot()
    } catch (error) {
      failures++
      problem={at:Date.now(),reason:storageProblem(error)}
      throw error
    }
  }

  function writeSnapshot() {
    const dir = join(dataRoot, 'snapshots')
    mkdirSync(dir, { recursive: true })
    // 时间戳要是整数：它决定文件名、文件名的字典序决定「哪份最新」。带小数的（注入的时钟、测试里）补零补不齐，会把最新一份排到最前面
    const raw = Date.now()
    const at = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0
    const texts = new Map()
    for (const [name, state] of Object.entries(collect(true))) {
      const entries = (name==='tunnel' || name==='recaller') && brain[name]?.snapshotTexts ? state : partTexts(name,state)
      for (const [key, text] of entries) texts.set(key, text)
    }
    const current = base && lstatSync(join(dir, base.file), { throwIfNoEntry: false, bigint: true })
    const baseUsable = current && current.ino === base.stat.ino && current.size === base.stat.size &&
      current.ctimeNs === base.stat.ctimeNs

    // 保留原有的字符数比较规则。写入时按实际 UTF-8 字节数一次分配，避免拼接并转码整张网。
    const fullHead = `{"v":2,"kind":"full","at":${at},"parts":{`
    const parts = [], updates = []
    const compare = baseUsable && sinceFull < fullEvery
    let fullSize = fullHead.length + 2, deltaSize = 0
    let fullBytes = fullHead.length + (texts.size ? 1 : 2), deltaBytes = 0
    for (const [k, text] of texts) {
      const key = JSON.stringify(k)
      const size = key.length + 2 + text.length
      const bytes = Buffer.byteLength(key) + 2 + Buffer.byteLength(text)
      const pair = [key,text]
      parts.push(pair)
      fullSize += size
      fullBytes += bytes
      if (compare && base.hashes.get(k)!==text) {
        updates.push(pair)
        deltaSize += size
        deltaBytes += bytes
      }
    }

    let kind = 'full'
    let head=fullHead, body=parts, tail='}}', bytes=fullBytes
    if (compare) {
      const prefix=`{"v":2,"kind":"delta","base":${JSON.stringify(base.file)},"at":${at},"parts":{`
      const removed=JSON.stringify([...base.hashes.keys()].filter(k=>!texts.has(k)))
      if (prefix.length + deltaSize + removed.length + 14 <= fullSize * maxDeltaRatio) {
        kind = 'delta'
        head=prefix
        body=updates
        tail=`},"removed":${removed}}`
        bytes=head.length + deltaBytes + Buffer.byteLength(tail) - (body.length ? 1 : 0)
      }
    }
    const payload=Buffer.alloc(bytes)
    let offset=payload.write(head)
    for (const [key,text] of body) {
      offset+=payload.write((offset===head.length ? '' : ',')+key+':',offset)
      offset+=payload.write(text,offset)
    }
    offset+=payload.write(tail,offset)
    if (offset!==bytes) throw Error('快照长度不符')

    // 原子写：先写临时文件再改名。进程死在写到一半，留下的是 .tmp（恢复时不认），不是一份坏的快照
    const entries = readdirSync(dir)
    const files = entries.filter(f => SNAPSHOT.test(f)).sort()
    // 文件名只表示发布先后，正文 at 仍是真实时间。跨重启、回拨和同毫秒连拍都要严格递增。
    const last = SNAPSHOT.exec(files.at(-1))
    let stamp = at, seq = 0
    if (last && Number(last[1]) >= at) {
      stamp = Number(last[1])
      seq = Number(last[2]) + 1
    }
    let name
    do {
      if (seq > 9999) { stamp++; seq = 0 }
      name = 'snapshot-' + String(stamp).padStart(15, '0') + '-' + String(seq++).padStart(4, '0') + '.json'
    } while (entries.includes(name + '.tmp'))
    const file = join(dir, name)
    const tmp = file + '.tmp'
    try {
      writeFileSync(tmp, payload, { flag: 'wx', mode: 0o600 })
      renameSync(tmp, file)
    } catch (cause) {
      if (cause.code !== 'EEXIST' && existsSync(tmp)) unlinkSync(tmp)
      throw cause
    }
    dependencies.set(name, kind === 'delta' ? base.file : null)
    if (kind === 'full') {
      base = { file: name, hashes: texts, stat: lstatSync(file, { bigint: true }) }
      sinceFull = 0
    } else {
      sinceFull++
    }
    lastStats = { kind, bytes, fullBytes, parts: texts.size, changed:body.length, file: name }
    lastSavedAt=at
    problem=null
    // 仅清理旧文件失败时仍返回刚发布的路径，避免停机误报本次保存失败。
    try {
      prune(dir, [...files, name], keep, dependencies)
      for (const entry of entries) {
        if (entry < name && entry.endsWith('.tmp') && SNAPSHOT.test(entry.slice(0, -4))) {
          const leftover = join(dir, entry)
          if (lstatSync(leftover, { throwIfNoEntry: false })?.isFile()) unlinkSync(leftover)
        }
      }
    } catch {
      problem={at:Date.now(),reason:'cleanup'}
      console.error('[watchdog] 快照已保存，旧文件清理未完成')
    }
    return file
  }

  function beat() {
    lastBeat = Date.now()
  }

  function isAlive() {
    return Date.now() - lastBeat < intervalMs * 3
  }

  function start() {
    if (snapshotTimer) return { ok: true }
    snapshotTimer = setInterval(() => {
      try { snapshot() } catch (cause) { console.error('[watchdog] 快照失败：', cause) }
    }, intervalMs)
    if (typeof snapshotTimer.unref === 'function') snapshotTimer.unref()   // 快照定时器不该拖住进程退出
    return { ok: true }
  }

  function stop() {
    if (snapshotTimer) clearInterval(snapshotTimer)
    snapshotTimer = null
  }

  /**
   * 读出一份快照，还原成「各子系统状态」的完整对象（和旧版快照同形）。
   * 读不出来（坏了、截断、增量的基底缺了/坏了、块不全）返回 null。
   */
  function materialize(dir, file) {
    let raw
    try { raw = JSON.parse(readFileSync(join(dir, file), 'utf8')) } catch { return null }
    if (!record(raw) || !Number.isFinite(raw.at)) return null
    if (raw.kind === undefined && raw.parts === undefined) {
      // 早期只保存部分子系统，也有只保存焦点队列的快照。
      return [...SYSTEMS, 'stage'].some(k => record(raw[k]) && Object.keys(raw[k]).length) ? raw : null
    }
    if (raw.v !== 2 || !record(raw.parts)) return null
    let parts
    if (raw.kind === 'full') {
      parts = raw.parts
    } else if (raw.kind === 'delta') {
      if (typeof raw.base !== 'string' || !SNAPSHOT.test(raw.base) || !Array.isArray(raw.removed)) return null
      let b
      try { b = JSON.parse(readFileSync(join(dir, raw.base), 'utf8')) } catch { return null }
      if (b?.v !== 2 || b.kind !== 'full' || !record(b.parts)) return null
      parts = { ...b.parts, ...raw.parts }
      for (const k of raw.removed) {
        if (typeof k !== 'string') return null
        delete parts[k]
      }
    } else {
      return null
    }
    if (!CORE.every(k => record(parts[k]) && Object.keys(parts[k]).length)) return null
    if (!record(parts.experience) && !record(parts.stage)) return null
    const out = { at: raw.at }
    for (const name of new Set(Object.keys(parts).map(systemOf))) {
      if (META_KEYS.has(name) || !SYSTEMS.includes(name) && name !== 'stage') continue
      const state = joinParts(name, parts)
      if (state === undefined) return null          // 块不全：这份不能用
      out[name] = state
    }
    return out
  }

  function apply(snap) {
    for (const key of SYSTEMS) {
      if (snap[key]) brain[key]?.loadState?.(snap[key])
    }
  }

  // 真正恢复：把快照写回各子系统。
  // 从最新的往旧的试：最新那份坏了（盘满、被截断、增量缺基底）就退到上一份，不让启动因为一份坏快照失败。
  function restore(dataRoot2 = dataRoot) {
    const dir = join(dataRoot2, 'snapshots')
    if (!existsSync(dir)) return { ok: false, reason: 'no_snapshots' }
    const files = readdirSync(dir).filter(f => SNAPSHOT.test(f)).sort().reverse()
    if (!files.length) return { ok: false, reason: 'no_snapshots' }
    let skipped = 0
    let initial
    for (const file of files) {
      const snap = materialize(dir, file)
      if (!snap || (snap.experience && brain.experience?.matchesReceipt?.(snap.experience) === false) ||
          (snap.tunnel && (!Array.isArray(snap.tunnel.nodes) || !Array.isArray(snap.tunnel.tunnels)))) {
        skipped++
        continue
      }
      // 语法有效的文件也可能在某个子系统解码时出错。下一份旧快照未必含全部子系统。
      initial ??= collect()
      try {
        apply(snap)
      } catch {
        apply(initial)
        skipped++
        continue
      }
      const recovered = brain.recoverExperiences?.(snap) ?? 0
      return { ok: true, restoredAt: snap.at, file, skipped, recovered }
    }
    return { ok: false, reason: 'all_snapshots_corrupt', skipped }
  }

  return {
    snapshot, beat, isAlive, start, stop, restore,
    health:()=>({lastSavedAt,problem:problem && {...problem},failures}),
    /** 读出一份快照文件还原后的完整状态（测试 / 排查用）；读不出来返回 null。 */
    read: (file, dataRoot2 = dataRoot) => materialize(join(dataRoot2, 'snapshots'), file),
    /** 最近一次写快照的概况：整份还是增量、多大、整份要多大、块数、变了几块。 */
    stats: () => (lastStats ? { ...lastStats } : null),
    lastBeat: () => lastBeat,
  }
}

// 只在重启后首次修剪时需要。写入器在 parts 前写完所有依赖信息；恢复仍完整读取并验证。
function baseOf(file) {
  const fd=openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const prefix=Buffer.alloc(128)
    const size=readSync(fd,prefix,0,prefix.length,null)
    const header=prefix.toString('latin1',0,size)
    if (/^\{"v":2,"kind":"full","at":\d+,"parts":\{/.test(header)) return null
    const match=/^\{"v":2,"kind":"delta","base":"([^"]+)","at":\d+,"parts":\{/.exec(header)
    if (match && SNAPSHOT.test(match[1])) return match[1]
    // 旧文件沿用同一描述符顺序读取，拼回字节后再解码，避免截断多字节字符。
    const data=Buffer.concat([prefix.subarray(0,size),readFileSync(fd)])
    if (data.length!==fstatSync(fd).size) throw Error('快照依赖读取不完整')
    let raw
    try { raw=JSON.parse(data.toString('utf8')) }
    catch (error) {
      if (error instanceof SyntaxError) return null
      throw error
    }
    return raw?.kind==='delta' && typeof raw.base==='string' && SNAPSHOT.test(raw.base) ? raw.base : null
  } finally { closeSync(fd) }
}

/**
 * 只留最近 keep 份，外加这些快照还要用的基底整份（不然增量就成了没头的）。
 * 所以目录里最多 keep + 若干整份；整份只有每 fullEvery 份才会有一份，不会越攒越多。
 */
function prune(dir, files, keep, dependencies) {
  if (files.length <= keep && dependencies.size <= keep) return
  const kept = new Set(files.slice(-keep))
  for (const name of dependencies.keys()) if (!kept.has(name)) dependencies.delete(name)
  for (const f of [...kept]) {
    if (!dependencies.has(f)) dependencies.set(f,baseOf(join(dir,f)))
    const base = dependencies.get(f)
    if (typeof base === 'string') kept.add(base)
  }
  for (const f of files) if (!kept.has(f)) unlinkSync(join(dir, f))
}
