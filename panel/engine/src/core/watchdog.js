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

import { mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, unlinkSync, renameSync } from 'node:fs'
import { join } from 'node:path'

/** 数组超过这么长就切块；块越小增量越省，但文件里的块越多。 */
export const CHUNK = 256

/** 快照里不属于子系统的字段。 */
const META_KEYS = new Set(['at'])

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

/** splitParts 的逆：把块拼回子系统的状态。缺块 → 返回 undefined（这份快照不完整，不能用）。 */
export function joinParts(name, parts) {
  const main = parts[name]
  if (main === undefined) return undefined
  if (main === null || typeof main !== 'object' || Array.isArray(main) || !main.__chunks) return main
  const { __chunks, ...state } = main
  for (const [k, n] of Object.entries(__chunks)) {
    if (!Number.isInteger(n) || n < 0) return undefined
    const arr = []
    for (let i = 0; i < n; i++) {
      const c = parts[`${name}#${k}#${i}`]
      if (!Array.isArray(c)) return undefined
      arr.push(...c)
    }
    state[k] = arr
  }
  return state
}

/** 块名里的子系统名（`tunnel#nodes#3` → `tunnel`）。 */
const systemOf = (partName) => partName.split('#')[0]

export function createWatchdog({ dataRoot, brain, intervalMs = 60e3, fullEvery = 20, maxDeltaRatio = 0.5, keep = 10 } = {}) {
  let lastBeat = Date.now()
  let snapshotTimer = null
  let seq = 0     // 同一毫秒内连拍也不会重名、不会乱序

  // 当前整份的基准：块名 → 当时的 JSON 文本；以及它的文件名、之后写了几份增量
  let base = null           // { file, hashes: Map, size }
  let sinceFull = 0
  let lastStats = null

  /** 此刻各子系统的状态（和旧版快照里的字段一一对应）。 */
  function collect() {
    return {
      emotion: brain.emotion.state?.() ?? brain.emotion.snapshot(),
      neurochem: brain.neurochem.state?.() ?? brain.neurochem.snapshot(),
      clock: brain.clock.state?.() ?? brain.clock.snapshot(),
      loop: brain.loop.status(),
      experience: brain.experience?.state() ?? null,
      sleep: brain.sleep && brain.sleep.state ? brain.sleep.state() : null,
      psyche: brain.psyche && brain.psyche.state ? brain.psyche.state() : null,
      self: brain.self && brain.self.state ? brain.self.state() : null,
      tunnel: brain.tunnel && brain.tunnel.state ? brain.tunnel.state() : null,
      recaller: brain.recaller && brain.recaller.state ? brain.recaller.state() : null,
      consequence: brain.consequence && brain.consequence.state ? brain.consequence.state() : null,
      notebook: brain.notebook && brain.notebook.state ? brain.notebook.state() : null,
      voice: brain.voice && brain.voice.state ? brain.voice.state() : null,
    }
  }

  function snapshot() {
    const dir = join(dataRoot, 'snapshots')
    mkdirSync(dir, { recursive: true })
    // 时间戳要是整数：它决定文件名、文件名的字典序决定「哪份最新」。带小数的（注入的时钟、测试里）补零补不齐，会把最新一份排到最前面
    const raw = Date.now()
    const at = Number.isFinite(raw) ? Math.max(0, Math.floor(raw)) : 0
    const parts = {}
    for (const [name, state] of Object.entries(collect())) Object.assign(parts, splitParts(name, state))
    const texts = new Map(Object.entries(parts).map(([k, v]) => [k, JSON.stringify(v)]))
    const baseUsable = base && existsSync(join(dir, base.file))

    // 各块的 JSON 文本已经有了：拼文件内容时直接用它们，不再把整份重新序列化一遍
    // （原来为了比较大小，不管最后写整份还是增量都先整份序列化一次：多一次大分配，进程内存还会因碎片涨到高水位）
    const join_ = (keys) => keys.map((k) => `${JSON.stringify(k)}:${texts.get(k)}`).join(',')
    const head = (kind_, extra = '') => `{"v":2,"kind":"${kind_}"${extra},"at":${at},"parts":{`
    // 整份的大小不用真拼出来：各块文本长度 + 固定开销，足够比较
    let fullSize = head('full').length + 2
    for (const [k, text] of texts) fullSize += JSON.stringify(k).length + 2 + text.length

    let kind = 'full'
    let changed = texts.size
    let payload = null
    if (baseUsable && sinceFull < fullEvery) {
      const changedKeys = []
      for (const [k, text] of texts) if (base.hashes.get(k) !== text) changedKeys.push(k)
      const removed = [...base.hashes.keys()].filter((k) => !texts.has(k))
      const deltaSize = head('delta', `,"base":${JSON.stringify(base.file)}`).length + changedKeys.reduce((n, k) => n + JSON.stringify(k).length + 2 + texts.get(k).length, 0) + JSON.stringify(removed).length + 14
      if (deltaSize <= fullSize * maxDeltaRatio) {
        payload = `${head('delta', `,"base":${JSON.stringify(base.file)}`)}${join_(changedKeys)}},"removed":${JSON.stringify(removed)}}`
        kind = 'delta'
        changed = changedKeys.length
      }
    }
    if (payload === null) payload = `${head('full')}${join_([...texts.keys()])}}}`

    // 原子写：先写临时文件再改名。进程死在写到一半，留下的是 .tmp（恢复时不认），不是一份坏的快照
    const name = `snapshot-${String(at).padStart(15, '0')}-${String(seq++).padStart(4, '0')}.json`
    const file = join(dir, name)
    writeFileSync(`${file}.tmp`, payload)
    renameSync(`${file}.tmp`, file)
    if (kind === 'full') {
      base = { file: name, hashes: texts }
      sinceFull = 0
    } else {
      sinceFull++
    }
    lastStats = { kind, bytes: payload.length, fullBytes: fullSize, parts: texts.size, changed, file: name }
    prune(dir, keep)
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
    if (!raw || typeof raw !== 'object') return null
    if (raw.kind === undefined && raw.parts === undefined) return raw        // 旧版：整份就是各子系统的状态
    let parts
    if (raw.kind === 'full') {
      parts = raw.parts
    } else if (raw.kind === 'delta') {
      if (typeof raw.base !== 'string' || raw.base.includes('/') || raw.base.includes('\\')) return null
      let b
      try { b = JSON.parse(readFileSync(join(dir, raw.base), 'utf8')) } catch { return null }
      if (!b || b.kind !== 'full' || !b.parts || typeof b.parts !== 'object') return null
      parts = { ...b.parts, ...(raw.parts || {}) }
      for (const k of Array.isArray(raw.removed) ? raw.removed : []) delete parts[k]
    } else {
      return null
    }
    if (!parts || typeof parts !== 'object') return null
    const out = { at: raw.at }
    for (const name of new Set(Object.keys(parts).map(systemOf))) {
      if (META_KEYS.has(name)) continue
      const state = joinParts(name, parts)
      if (state === undefined) return null          // 块不全：这份不能用
      out[name] = state
    }
    return out
  }

  // 真正恢复：把快照写回各子系统。
  // 从最新的往旧的试：最新那份坏了（盘满、被截断、增量缺基底）就退到上一份，不让启动因为一份坏快照失败。
  function restore(dataRoot2 = dataRoot) {
    const dir = join(dataRoot2, 'snapshots')
    if (!existsSync(dir)) return { ok: false, reason: 'no_snapshots' }
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort().reverse()
    if (!files.length) return { ok: false, reason: 'no_snapshots' }
    let skipped = 0
    for (const file of files) {
      const snap = materialize(dir, file)
      if (!snap) {
        skipped++
        continue
      }
      // 写回各子系统（存在 loadState 才调用）
      if (snap.emotion && brain.emotion.loadState) brain.emotion.loadState(snap.emotion)
      if (snap.neurochem && brain.neurochem.loadState) brain.neurochem.loadState(snap.neurochem)
      if (snap.clock && brain.clock.loadState) brain.clock.loadState(snap.clock)
      if (snap.loop && brain.loop.loadState) brain.loop.loadState(snap.loop)
      if (snap.sleep && brain.sleep && brain.sleep.loadState) brain.sleep.loadState(snap.sleep)
      if (snap.psyche && brain.psyche && brain.psyche.loadState) brain.psyche.loadState(snap.psyche)
      if (snap.self && brain.self && brain.self.loadState) brain.self.loadState(snap.self)
      if (snap.tunnel && brain.tunnel && brain.tunnel.loadState) brain.tunnel.loadState(snap.tunnel)
      if (snap.consequence && brain.consequence && brain.consequence.loadState) brain.consequence.loadState(snap.consequence)
      if (snap.notebook && brain.notebook && brain.notebook.loadState) brain.notebook.loadState(snap.notebook)
      if (snap.voice && brain.voice && brain.voice.loadState) brain.voice.loadState(snap.voice)
      // 浮现状态（当下情境/抑制连接/话到嘴边/余温）引用精神网的节点，必须在精神网恢复之后
      if (snap.recaller && brain.recaller && brain.recaller.loadState) brain.recaller.loadState(snap.recaller)
      if (snap.experience) brain.experience?.loadState(snap.experience)
      // 旧版只留下焦点和等待条数，不能把上一条焦点当新消息。
      const recovered = brain.recoverExperiences?.(snap) ?? 0
      return { ok: true, restoredAt: snap.at, file, skipped, recovered }
    }
    return { ok: false, reason: 'all_snapshots_corrupt', skipped }
  }

  return {
    snapshot, beat, isAlive, start, stop, restore,
    /** 读出一份快照文件还原后的完整状态（测试 / 排查用）；读不出来返回 null。 */
    read: (file, dataRoot2 = dataRoot) => materialize(join(dataRoot2, 'snapshots'), file),
    /** 最近一次写快照的概况：整份还是增量、多大、整份要多大、块数、变了几块。 */
    stats: () => (lastStats ? { ...lastStats } : null),
    lastBeat: () => lastBeat,
  }
}

/**
 * 只留最近 keep 份，外加这些快照还要用的基底整份（不然增量就成了没头的）。
 * 所以目录里最多 keep + 若干整份；整份只有每 fullEvery 份才会有一份，不会越攒越多。
 */
function prune(dir, keep) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
  if (files.length <= keep) return
  const kept = new Set(files.slice(-keep))
  for (const f of [...kept]) {
    let raw
    try { raw = JSON.parse(readFileSync(join(dir, f), 'utf8')) } catch { continue }
    if (raw && raw.kind === 'delta' && typeof raw.base === 'string') kept.add(raw.base)
  }
  for (const f of files) if (!kept.has(f)) unlinkSync(join(dir, f))
}
