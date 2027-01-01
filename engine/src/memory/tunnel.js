// src/memory/tunnel.js
// 记忆精神网 —— 完整对齐虚穹枢 memory.js 的隧道模型（逐条移植核心机制）。
//
// 节点：{id, text, keep, lastActive}
// 隧道：{a, b, length, width, uses, dormant, dir, lastUsed,
//         labileLength, settled, tentative, best, peak, decay, tagged, born, grow}
//   · length：越短越深（亲和度越高越短）；labileLength：还没定型的候选深度（睡觉前掉一半）
//   · width：随使用生长，降到 minScale 就沉睡（dormant）——暗而不灭，再走一次亮回来
//   · grow：{from,start,end}：隧道还在生长过程中（影响传播带宽）
//
// 核心机制（对齐虚穹枢 _use/_wear/_compete/_point/_age/_revive/_grow/_spread）：
//   - _use(t,base,arousal)：用一次→宽度生长+深度增加（越难想起加深越多）
//   - _age(t,hours,nowMs)：按真实时间变旧（宽度随深度指数衰减，候选深度每天掉一半）
//   - _spread_map(activeMap,{dream})：多跳 BFS，dream 模式多传 2 跳 × 1.5
//   - usedTunnels Set：本轮用过的，竞争时不互相压；clearUsed() 在每轮起始调用
//
// 脑区（对齐 regions.js + systems.js）：每个节点长在某个脑区；新经历先进海马，睡眠里回放/隔开想起够了，
// 在皮层长出一份（搬家），海马那份慢慢沉默（copyOf，褪得快）；同区隧道走起来更短；
// 活跃度 vigor：用一次亮一点、不用按 7 天半衰期暗下去；先后：先后兴奋的两件事，隧道带上方向。

import { tokenize, similarity } from './tokens.js'
import { copyTone, tonesOf } from './tone.js'
import { dayKey, sameDay } from '../core/day.js'
import { partTexts } from '../core/watchdog.js'
import {
  REGIONS, REGION, VIGOR, CLS, ISOLATED, ORDER, FADE as STAB, VISUAL, SKILL,
  regionFor, productRegion, cortexFor, growStability, initialStability,
} from './regions.js'

const RULES = {
  joinAt: 0.5,       // 亲和度到这个程度，新的就「贴着」它长（集群），不再长隧道
  linkAt: 0.08,      // 亲和度阈值
  contactLength: 1.2, // 隧道缩到这么短、又这么宽，就贴合成一团（悲让它更容易）
  contactWidth: 6,
  minScale: 1,
  maxScale: 10,
  fadeDays: 30,      // 节点活跃度半衰期
  dormantAt: 1.01,   // 宽度降到这个以下就沉睡（保留，_wear 用 minScale+0.01）
}

// 对齐虚穹枢 neuro.js TUNNEL 常量
const TUNNEL_C = {
  growMs: { sprout: 60e3, co: 2.5*60e3, shortcut: 2.5*60e3, reach: 30e3, regrow: 10e3, learn: 60e3 },
  accessUp: 0.3,
  depthUp: 2,
  accessHalfDays: 1,
  depthDoublings: 10,
  shallowPerDay: 0.001,
  labileHalfLifeHours: 24,
  regrowShare: 0.5,
}
const SPROUT_C = { pruneDays: 7, links: 5 }   // links：新神经元最多伸出几条隧道（原版：最像的 2 条正式 + 试探的，共 5 条）
const SHORTCUT_AFTER = 3   // 绕路（detours）：从一头到另一头常绕道经过中间的球，绕够这么多次，两头之间直接长出捷径（对齐原版 TUNNEL.shortcutAfter）
const SCAR_KEEP = 300      // 疤最多留几条（对齐原版 scars 上限）：隧道褪断的地方留下疤，再连上时照着疤找回一部分原来的强度
const SCAR_FORGET_DAYS = 90 // 沉睡的隧道这么久没再被走过，才算真忘了：删掉，但留一条疤（不然沉睡隧道只增不减，网会单调膨胀）
const COMPETE_C = { share: 0.3 }
const ORDER_C = { bias: 0.4 }
const SURFACE_C = { minPass: 0.15, maxHops: 3, vivid: 0.5 }
const WANDER_C = { use: 0.3 }
// 捕获（对齐 neuro.js CAPTURE）：窗口几小时、至少冒出多少才算要紧事、有限的蛋白份额、定下来的深度/稳定度
const CAPTURE_C = { windowHours: 3, at: 0.05, share: 2, stability: 1 }
const GROW_REF_LENGTH = 5
const DAY = 24 * 3600e3

const clamp = (v) => Math.min(RULES.maxScale, Math.max(RULES.minScale, v))
const round = (v) => Math.round(v * 100) / 100
const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`)

// 旧版 tokens（保留原接口：chars + 整段词，确保已有测试不变）
// 按文本记住去重后的只读数组。种植时只为本次新文本建立一份查询集合。
const tokenMemo = new Map()
function tokens_old(text) {
  const key = String(text || '')
  let t = tokenMemo.get(key)
  if (!t) {
    if (tokenMemo.size > 50000) tokenMemo.clear()
    t = tokens_old_raw(key)
    tokenMemo.set(key, t)
  }
  return t
}
function tokens_old_raw(text) {
  const s = String(text || '')
  const STOP = new Set(['我','你','他','她','它','们','的','了','是','在','很','就','都','也','有','和','与','不','这','那','好'])
  const chars = (s.match(/[\u4e00-\u9fa5]/g) || []).filter((c) => !STOP.has(c))
  const words = (s.match(/[\u4e00-\u9fa5]{2,}|[A-Za-z0-9_-]{3,}/g) || []).filter((w) => !STOP.has(w))
  return [...new Set([...chars, ...words])]
}

// 亲和度：共享 token 越多越亲（对齐虚穹枢 affinity link 分）
function affinityScore(a, b) {
  return affinityWith(new Set(tokens_old(a)), b)
}
function affinityWith(ta, b) {
  const tb = tokens_old(b)
  if (!ta.size || !tb.length) return 0
  let shared = 0
  for (const t of tb) if (ta.has(t)) shared++
  return shared / Math.min(ta.size, tb.length)
}

// 亲和度 → 隧道长度（越亲越短）
function affinityToLength(aff) {
  return RULES.minScale + (1 - aff) * (RULES.maxScale - RULES.minScale)
}

// 激活传播带宽（对齐虚穹枢 transmit）
function transmit(edge) {
  if (!Number.isFinite(edge.width)) return 0.9
  return Math.sqrt(edge.width / RULES.maxScale) * Math.exp(-edge.length / 8)
}

// 隧道长到哪了（0=刚冒头，1=长通）—— 顺便清理已完成的 grow
function reachOf(t, nowMs) {
  if (!t.grow) return 1
  if (nowMs >= t.grow.end) { delete t.grow; return 1 }
  if (t.grow.start === t.grow.end) return 1
  return Math.max(0, (nowMs - t.grow.start) / (t.grow.end - t.grow.start))
}

// 邻接表：grow 中的隧道用起来像最细最长的，长通了就正常
function buildAdjacency(tunnelList, nowMs, regionOf = () => null, contactList = []) {
  const adj = new Map()
  const add = (id, e) => {
    const list = adj.get(id)
    if (list) list.push(e); else adj.set(id, [e])
  }
  for (const t of tunnelList) {
    if (t.dormant) continue
    const p = reachOf(t, nowMs)
    // 同一个脑区里的隧道走起来更短，同类的事想起来快
    const ra = regionOf(t.a)
    const same = ra && ra === regionOf(t.b)
    const length = (t.length + (RULES.maxScale - t.length) * (1 - p)) * (same ? REGION.near : 1)
    const width = RULES.minScale + (t.width - RULES.minScale) * p
    const dir = t.dir || 0
    add(t.a, { to: t.b, length, width, dir })
    add(t.b, { to: t.a, length, width, dir: -dir })
  }
  // 贴合：长度 0、宽度无限——激活传过去不损耗
  for (const [a, b] of contactList) {
    add(a, { to: b, length: 0, width: Infinity, dir: 0 })
    add(b, { to: a, length: 0, width: Infinity, dir: 0 })
  }
  return adj
}

export function createTunnel({ now = Date.now, timezone = null, pull = () => 0 } = {}) {
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null
  let nodes = []
  const nodesById = new Map()
  let tunnels = []
  // 贴合（contacts）：贴在一起的两个神经元，激活传过去不损耗（长度 0、宽度无限），彼此不再长隧道；
  // 连成一片的就是一「团」（group），同一团里的互为对手（竞争抑制时先压相似的重复）。
  let contacts = []                        // [[a, b], …]
  let contactIndex = null                  // 追加只更新两端，删除或整批替换时重建
  let scars = []                           // 疤：隧道褪断的地方留下的记录 {a,b,length,width,uses,at}；再连上时照着疤找回一部分原来的强度
  const detours = {}                       // pairKey → 从一头绕道读到另一头的次数；绕够了两头之间直接长出捷径（对齐原版 detours）
  // 只计当前实例的转变；快照仅恢复图本身。清理端点和第三次消耗都不能算作新建捷径。
  const flow = { restored:0, scarCreated:0, scarReused:0, scarEvicted:0, scarRemoved:0,
    first:0, second:0, threshold:0, removedOnes:0, removedTwos:0,
    shortcutAdded:0, shortcutRevived:0, shortcutBlocked:0 }
  function graphMetrics() {
    const counts = Object.values(detours)
    return { ...flow, scars:scars.length, ones:counts.filter(n=>n===1).length, twos:counts.filter(n=>n===2).length }
  }
  let usedTunnels = new Set()
  let firing = []                          // 最近兴奋过的（先后：隧道带方向）
  const development = { regions: {} }      // 脑区发育：{ key: { order, from, at, innate? } }，大脑的形状是长出来的

  /** 天生就有的原型区（海马、杏仁核、纹状体）：一开始就在，不等经历长出来。 */
  function innateRegions() {
    const dev = development.regions
    for (const [k, r] of Object.entries(REGIONS)) {
      if (!r.innate || dev[k]) continue
      const order = Object.keys(dev).length
      dev[k] = { order, from: order ? Object.keys(dev).find((x) => dev[x].order === 0) || null : null, at: now(), innate: true }
    }
  }
  innateRegions()

  /** 某种职责的第一个神经元出现：那块脑区从当时连着的区旁边长出来。 */
  function bornRegion(region, nearIds = []) {
    const dev = development.regions
    if (dev[region]) return
    const neighbor = nearIds.map((id) => getNode(id)).find((x) => x && x.region && x.region !== region && dev[x.region])
    const order = Object.keys(dev).length
    const from = neighbor ? neighbor.region : order ? Object.keys(dev).find((k) => dev[k].order === 0) : null
    dev[region] = { order, from, at: now() }
  }

  /** 补发育史（对齐原版 _backfillDevelopment）：旧数据里有神经元、但所在脑区没有发育记录的，补上。
   *  补出来的标 backfilled:true——那是对数据的更正，不是它经历的事。 */
  function backfillDevelopment() {
    const dev = development.regions
    const seen = [...new Set(nodes.map((n) => n.region).filter(Boolean))]
    for (const r of seen) {
      if (dev[r]) continue
      const order = Object.keys(dev).length
      dev[r] = { order, from: order ? Object.keys(dev).find((k) => dev[k].order === 0) || null : null, at: now(), backfilled: true }
    }
  }

  // ---- 节点/隧道查找 ----
  function getNode(id) { return nodesById.get(id) }
  function addNode(node) {
    nodes.push(node)
    // 旧快照可能有同名节点，保持原先按顺序取第一条的语义。
    if (!nodesById.has(node.id)) nodesById.set(node.id,node)
  }
  function getTunnel(a, b) {
    return tunnels.find((t) => (t.a === a && t.b === b) || (t.a === b && t.b === a))
  }

  // 归档或撤回要同时移掉原节点、搬家副本和所有关联。被复用的旧壳以新的 memId 为准。
  function detachMemories(ids) {
    const removed = new Set(nodes.filter(n => ids.has(n.memId || n.id)).map(n => n.id))
    if (!removed.size) return 0
    const keep = (a,b) => !removed.has(a) && !removed.has(b)
    nodes = nodes.filter(n => !removed.has(n.id))
    for (const id of removed) nodesById.delete(id)
    tunnels = tunnels.filter(t => keep(t.a,t.b))
    const before = scars.length
    scars = scars.filter(s => keep(s.a,s.b))
    flow.scarRemoved += before - scars.length
    contacts = contacts.filter(([a,b]) => keep(a,b))
    contactIndex = null
    firing = firing.filter(f => !removed.has(f.id))
    for (const key of Object.keys(detours)) if (!keep(...key.split('|'))) {
      if (detours[key] === 1) flow.removedOnes++
      else flow.removedTwos++
      delete detours[key]
    }
    for (const key of usedTunnels) if (!keep(...key.split('|'))) usedTunnels.delete(key)
    for (const id of removed) reuseHook?.(id)
    return removed.size
  }

  // ---- 贴合 ----
  function contactIdx() {
    // contacts 仍是旧接口暴露的数组，外部清空后不能沿用原有贴合。
    if (contactIndex && contactIndex.keys.size === contacts.length) return contactIndex
    const keys = new Set()
    const adj = new Map()
    const link = (x, y) => { const l = adj.get(x); if (l) l.push(y); else adj.set(x, [y]) }
    const add = (a, b) => { keys.add(pairKey(a, b)); link(a, b); link(b, a) }
    for (const [a, b] of contacts) add(a, b)
    contactIndex = { keys, adj, add, comp: null }
    return contactIndex
  }
  function contactGroups() {
    const index = contactIdx()
    if (index.comp) return index.comp
    const { adj } = index
    // 连通分量一次算好：id → 这一团（排好序的成员数组，同一团共用同一个数组）；竞争抑制里会反复问
    const comp = new Map()
    for (const start of adj.keys()) {
      if (comp.has(start)) continue
      const members = [start]
      comp.set(start, members)
      for (let i = 0; i < members.length; i++) {
        for (const o of adj.get(members[i])) if (!comp.has(o)) { comp.set(o, members); members.push(o) }
      }
      members.sort()
    }
    index.comp = comp
    return comp
  }
  /** 两个神经元贴在一起吗。 */
  function touching(a, b) { return contactIdx().keys.has(pairKey(a, b)) }
  function addContact(a, b) {
    if (a === b) return false
    const index = contactIdx()
    if (index.keys.has(pairKey(a, b))) return false
    contacts.push([a, b])
    index.add(a, b)
    index.comp = null
    return true
  }
  /** 贴成一片的这一团（含自己），按编号排；没贴着谁就只有自己。 */
  function group(id) {
    const g = contactGroups().get(id)
    return g ? [...g] : [id]
  }
  /** 两个是不是在同一团里（竞争时互为对手）。 */
  function sameGroup(a, b) {
    if (a === b) return false
    const comp = contactGroups()
    const g = comp.get(a)
    return !!g && g === comp.get(b)
  }
  /** 有没有连着东西：亮着的隧道，或贴着别的。没有任何连接的神经元褪得快、算新奇。 */
  function linkedNow(id) {
    if (contactIdx().adj.has(id)) return true
    return tunnels.some((t) => !t.dormant && (t.a === id || t.b === id))
  }

  // ---- 植入（建节点+初始隧道）----
  // emotion：{name,value} 当时带的情绪（对应 fragment.emotion，回放按情绪强度挑；杏仁核据此调稳定度）
  // practice：想记牢的意图（睡觉时优先回放）
  // origin：user/self/image（巩固时去哪块皮层）；kind/skill/semantic：加工出来的东西直接在加工它的地方
  // 内容褪光三层（对齐虚穹枢 FADE）：detail 褪到 blur 只剩要旨；gist 慢 gistSlower 倍，
  // 褪到 impression 只剩印象，褪到 gone 才算忘（变空壳）。
  const FADE_BLUR = 0.5
  const FADE_IMPRESSION = 0.2
  const FADE_GONE = 0.05
  const FADE_GIST_SLOWER = 2

  /** 大意（对齐虚穹枢 gistOf）：压缩到约 6 成，细节丢掉。 */
  function gistOf(text) {
    const chars = Array.from(String(text))
    if (chars.length <= 8) return String(text)
    const limit = Math.max(1, Math.ceil(chars.length * 0.6))
    return `${chars.slice(0, limit).join('')}…`
  }

  /** 印象（对齐虚穹枢 impressionOf）：只剩「好像和「开头」有关」。 */
  function impressionOf(text) {
    const key = Array.from(String(text)).slice(0, 8).join('')
    return `好像和「${key}」有关`
  }

  /** 空壳复用（对齐虚穹枢 _vessel）：同脑区里，旧隧道都暗了的空壳，优先和附近连得多的那个。 */
  function findShell(region, near) {
    const candidates = nodes.filter((m) => m.shell && m.region === region)
    if (!candidates.length) return null
    // 空壳的旧隧道还亮着的不能用：装进新东西会和旧的连接混在一起
    const lit = new Set()
    for (const t of tunnels) if (!t.dormant) { lit.add(t.a); lit.add(t.b) }
    const shells = candidates.filter((m) => !lit.has(m.id))
    if (!shells.length) return null
    const nearSet = new Set(near.map((o) => o.id))
    const ties = (m) => tunnels.filter((t) => (t.a === m.id && nearSet.has(t.b)) || (t.b === m.id && nearSet.has(t.a))).length
    return shells.sort((a, b) => ties(b) - ties(a) || (a.emptiedAt || 0) - (b.emptiedAt || 0))[0]
  }

  /** 把新内容装进空壳：重置可变字段，保留节点 id（神经元不消失）。返回装进去的节点和它以前装过什么。 */
  function reuseShell(shell, text, opts) {
    const { id, at, emotion, practice, origin, kind, skill, semantic, important, recordType } = opts
    const was = shell.was
    shell.text = text
    shell.at = at
    shell.keep = 1
    shell.gistKeep = 1
    shell.stage = 0
    shell.lastActive = at
    shell.origin = origin
    shell.recordType = recordType
    shell.vigor = 1
    shell.vigorAt = at
    shell.lastUsed = at
    shell.recalls = 0
    shell.replays = 0
    shell.practiceDays = 0
    shell.shell = false
    delete shell.was
    delete shell.emptiedAt
    delete shell.raw
    delete shell.kind
    delete shell.skill
    delete shell.semantic
    delete shell.practice
    delete shell.emotion
    // 旧内容留下的痕迹一律不带进新内容：旧情境、旧捕获标记、旧情绪淡化的起点、
    // 旧的习惯化计数、「放下了」的标记——装进新东西就是从头开始记（和贴合放开同理）。
    delete shell.ctx
    delete shell.captured
    delete shell.affectAt
    delete shell.reevoked
    delete shell.superseded
    delete shell.keywords
    delete shell.practiced
    delete shell.letGo
    // 记忆库关联：精神网保留神经元 id（不消失），但新内容在记忆库里的记录是另一个 id。
    // 记下 memId，消费方（浮现/召回/面板）要回记忆库取原文时用它，而不是拿神经元 id 去查。
    if (id && id !== shell.id) shell.memId = id
    else delete shell.memId
    if (kind) shell.kind = kind
    if (skill) shell.skill = true
    if (semantic) shell.semantic = true
    if (practice) shell.practice = true
    if (emotion?.name) shell.emotion = copyTone(emotion)
    shell.stability = initialStability(shell.emotion, important)
    shell.region = regionFor(shell)
    // id 还是那个 id，内容已经不是那件事了：按 id 记着旧事的地方要清掉（大脑接的外挂）。
    if (reuseHook) { try { reuseHook(shell.id) } catch { /* 外挂失败不阻断种植 */ } }
    return { shell, was }
  }

  // joinAt：亲和度到这个程度就贴着长（默认 RULES.joinAt；惊让它更容易长出新球，调用方给）
  function plant(text, { id, at = now(), emotion = null, practice = false, origin = 'user', kind = null, skill = false, semantic = false, important = false, joinAt = RULES.joinAt, recordType = kind || semantic ? 'derived' : 'speech' } = {}) {
    const opts = { id, at, emotion, practice, origin, kind, skill, semantic, important, recordType }
    const region = regionFor({ text, origin, kind, skill, semantic })
    // 和谁连（不连沉默的旧份、也不连空壳）：最像的排前面
    const near = []
    const affOf = new Map()
    const incoming = new Set(tokens_old(text))
    for (const other of nodes) {
      if (other.copyOf || other.shell) continue
      const aff = affinityWith(incoming, other.text)
      if (aff >= RULES.linkAt) { near.push(other); affOf.set(other.id, aff) }
    }
    near.sort((x, y) => affOf.get(y.id) - affOf.get(x.id))
    // 空壳复用：同脑区有可用的空壳就装进去，没有才长新的
    let m = null
    const shell = findShell(region, near)
    if (shell) {
      m = reuseShell(shell, text, opts).shell
      bornRegion(m.region, near.map((o) => o.id))   // 复用也可能把内容装进一块还没发育记录的区
    } else {
      const nid = id || `m_${nodes.length}`
      m = {
        id: nid, text, keep: 1, gistKeep: 1, stage: 0, lastActive: at, origin, at, recordType,
        vigor: 1, vigorAt: at, lastUsed: at, recalls: 0, replays: 0, practiceDays: 0,
      }
      if (kind) m.kind = kind
      if (skill) m.skill = true
      if (semantic) m.semantic = true
      if (emotion?.name) m.emotion = copyTone(emotion)
      if (practice) m.practice = true
      m.stability = initialStability(m.emotion, important)
      m.region = region
      bornRegion(m.region, near.map((o) => o.id))
      addNode(m)
    }
    // 太像的（亲和度 ≥ joinAt）：贴着它长出来，聚成集群——不长隧道（激活靠贴合直接传）。
    // 不然几百条相似的话会互相连成满网：n 条记忆 n²/2 条隧道。
    const best = near.find((o) => o.id !== m.id)
    if (best && affOf.get(best.id) >= joinAt) {          // joinAt 大于 1 就永远不贴着长（测试里用）
      addContact(best.id, m.id)
      return m
    }
    // 连隧道（复用空壳也重连）。一个神经元最多伸出 SPROUT_C.links 条，最像的优先。
    // 已存在的一对不重复长；但若是沉寂的旧隧道（空壳复用优先挑的就是和邻居有沉寂旧隧道的），
    // 要唤醒它（对齐 _grow 里的 _revive），不能跳过留断连——不然「挑中谁就和谁断连」。
    let grown = 0
    for (const other of near) {
      if (grown >= SPROUT_C.links) break
      if (other.id === m.id) continue
      if (touching(m.id, other.id)) continue
      const aff = affOf.get(other.id)
      const existing = getTunnel(m.id, other.id)
      if (existing) {
        if (existing.dormant) {
          _revive(existing, m.id, round(clamp(affinityToLength(aff))), RULES.minScale)
          grown++
        }
        continue
      }
      grown++
      tunnels.push({
        a: m.id, b: other.id,
        length: round(clamp(affinityToLength(aff))),
        width: RULES.minScale,
        uses: 0, dormant: false, dir: 0,
        lastUsed: at, born: at, settled: false,
        // 新种出的是试探性的细隧道（SPROUT）：没用上不沉寂，一周没用上才退回去；用上了就不再是试探
        tentative: true,
        labileLength: 0, tagged: at,
      })
    }
    return m
  }

  // ---- 活跃度 / 先后 / 保持度 ----

  /** 活跃度：不用就按半衰期暗下去。 */
  function vigorOf(n, at = now()) {
    if (n.copyOf) return 0
    return (n.vigor ?? 1) * 0.5 ** (Math.max(0, at - (n.vigorAt || at)) / DAY / VIGOR.halfLifeDays)
  }

  function energize(n, amount, at = now()) {
    n.vigor = Math.round(Math.min(1, vigorOf(n, at) + amount) * 100) / 100
    n.vigorAt = at
  }

  /** 先后：刚才兴奋过的、和这个连着隧道的，隧道往“先 → 后”偏一点。同一瞬间一起亮的分不出先后。 */
  function order(id, at) {
    const window = ORDER.windowMinutes * 60e3
    firing = firing.filter((f) => at - f.at < window && f.id !== id)
    for (const f of firing) {
      const gap = at - f.at
      if (gap < ORDER.minGapMs) continue
      const t = getTunnel(f.id, id)
      if (t) _point(t, f.id, ORDER.rate * (1 - gap / window))
    }
    firing.push({ id, at })
    if (firing.length > ORDER.recent) firing.shift()
  }

  /** 神经元刚兴奋过（想起/被点亮得够亮）：活跃度升、先后。 */
  function excite(n, at = now()) {
    n.lastActive = at
    energize(n, VIGOR.read, at)
    order(n.id, at)
  }

  let recollectHook = null
  /** 想起时的外挂：提取即再巩固（此刻的感受和记忆里的差多少，决定会不会改写它）。由大脑接上，精神网自己不知道感受。 */
  function onRecollect(fn) { recollectHook = typeof fn === 'function' ? fn : null }

  let reuseHook = null
  /** 空壳复用时的外挂：神经元 id 没变，装的内容换了——按 id 记着旧事的地方（话到嘴边/余温/抑制/反刍）要清掉。由大脑接上。 */
  function onReuse(fn) { reuseHook = typeof fn === 'function' ? fn : null }

  /** 想起一次照常推迟遗忘，隔开想起涨得多；海马里的长不过上限；按天记练习（隔开练才算）。 */
  function recollect(n, k = 1, at = now(), { allowRewrite = true } = {}) {
    const spaced = at - (n.lastUsed ?? at) >= STAB.spacedHours * 3600e3
    n.stability = growStability(n, { spaced, k, hippo: n.region === 'hippocampus' && !n.copyOf })
    n.lastUsed = at
    n.recalls = Math.round(((n.recalls || 0) + k) * 100) / 100
    const day = dayKey(at, resolveTimezone())          // 日界明确：默认机器本地，给了时区就按时区
    if (k >= 1 && !sameDay(day,n.practiced)) {
      n.practiced = day
      n.practiceDays = (n.practiceDays || 0) + 1
    }
    if (allowRewrite && recollectHook) recollectHook(n, k, at)
  }

  /** 这件经历巩固得怎么样：睡眠里被回放的夜数 + 隔开想起的天数。 */
  function consolidation(n) {
    return Math.max(0, n.replays || 0, n.practiceDays || 0)
  }

  // ---- 想起 ----
  function recall(query, { at = now(), boost = 0.1 } = {}) {
    const q = String(query || '')
    const seeds = nodes.filter((m) => q && !m.copyOf && !m.shell && !m.superseded && m.text.includes(q))
    for (const m of seeds) {
      m.keep = Math.min(1, m.keep + boost)
      excite(m, at)
      recollect(m, 1, at)
    }
    return seeds
  }

  // ======== 对齐虚穹枢的内部方法 ========

  /** 隧道磨损（对齐 _wear）：宽度降到底就沉寂。 */
  function _wear(t, lengthen, narrow) {
    t.length = round(clamp(t.length + lengthen))
    t.width = round(clamp(t.width - narrow))
    if (!t.dormant && !t.tentative && t.width <= RULES.minScale + 0.01) {
      t.dormant = true
    }
    return true
  }

  /** 资源竞争（对齐 _compete）：t 变宽，两头本轮没用的隧道均摊着变细。 */
  function _compete(t, wider) {
    if (!wider) return
    for (const end of [t.a, t.b]) {
      const others = tunnels.filter((o) =>
        o !== t && (o.a === end || o.b === end) && !usedTunnels.has(pairKey(o.a, o.b))
      )
      if (!others.length) continue
      const loss = (wider * COMPETE_C.share) / others.length
      for (const o of others) _wear(o, 0, loss)
    }
  }

  /** 用了一次（对齐 _use）：宽度每次升；深度越难想起升得越多。arousal = max(喜怒恐惊)。 */
  function _use(t, base, arousal = 0) {
    if (t.dormant) _revive(t)
    const nowMs = now()
    const span = RULES.maxScale - RULES.minScale
    const access = Math.max(0, (t.width - RULES.minScale) / span)
    const gain = base * (1 + arousal)
    const wider = gain * TUNNEL_C.accessUp * (RULES.maxScale - t.width)
    const deeper = gain * TUNNEL_C.depthUp * (1 - access) * Math.sqrt(Math.max(0, t.length - RULES.minScale) / span)
    t.length = round(clamp(t.length - deeper))
    t.width = round(clamp(t.width + wider))
    t.labileLength = round((t.labileLength || 0) + deeper)
    t.peak = Math.max(t.peak || 0, t.width)
    t.best = Math.min(t.best || RULES.maxScale, t.length)
    t.uses = round((t.uses || 0) + (1 - access) * (1 + arousal))
    t.lastUsed = nowMs
    t.tagged = nowMs
    delete t.tentative
    usedTunnels.add(pairKey(t.a, t.b))
    _compete(t, wider)
  }

  /** 方向调整（对齐 _point）：from → 对端偏 amount。 */
  function _point(t, from, amount) {
    const sign = t.a === from ? 1 : -1
    t.dir = round(Math.max(-1, Math.min(1, (t.dir || 0) + sign * amount)))
  }

  /** 以前连过、沉寂了：照原样快速亮回来（对齐 _revive）。 */
  function _revive(t, from, length, width) {
    if (from === undefined) from = t.a
    if (length === undefined) length = RULES.maxScale
    if (width === undefined) width = RULES.minScale
    const span = RULES.maxScale - RULES.minScale
    const kept = (t.best && t.length >= RULES.maxScale)
      ? RULES.maxScale - (RULES.maxScale - t.best) * TUNNEL_C.regrowShare
      : t.length
    t.length = round(clamp(Math.min(length, kept)))
    const depth = (RULES.maxScale - t.length) / span
    t.width = round(clamp(Math.max(width, RULES.minScale + Math.max(0.5, span * depth * TUNNEL_C.regrowShare))))
    t.uses = round((t.uses || 0) * TUNNEL_C.regrowShare)
    t.settled = true
    delete t.dormant
    delete t.tentative
    const nowMs = now()
    t.grow = { from, start: nowMs, end: nowMs + TUNNEL_C.growMs.regrow }
    return t
  }

  /** 长出一条新隧道（对齐 _grow）：从 from 那头开始伸，要过一会才长到另一头。 */
  function _grow(a, b, length, width, how = 'sprout', from = a) {
    const old = getTunnel(a, b)
    if (old && old.dormant) return _revive(old, from, length, width)
    if (a === b || old || touching(a, b)) return null
    // 疤：以前连过、褪断了的两头又要连上——照着疤先恢复成沉睡的旧隧道，再按 _revive 亮回来，
    // 找回一部分原来的深度和强度，比从零长一条快（对齐原版 scars 的恢复语义）。
    const si = scars.findIndex((s) => pairKey(s.a, s.b) === pairKey(a, b))
    if (si >= 0) {
      const scar = scars[si]
      scars.splice(si, 1)
      flow.scarReused++
      const t = {
        a, b, length: scar.length, width: RULES.minScale, uses: scar.uses || 0,
        dormant: true, best: scar.length, peak: scar.width, born: scar.at, lastUsed: scar.at,
        settled: true, labileLength: 0, tagged: now(),
      }
      tunnels.push(t)
      return _revive(t, from, length, width)
    }
    const nowMs = now()
    const growMs = TUNNEL_C.growMs[how] || TUNNEL_C.growMs.sprout
    const t = {
      a, b,
      length: round(clamp(length)),
      width: round(clamp(width)),
      born: nowMs, lastUsed: null, uses: 0, settled: false,
      labileLength: 0, tagged: nowMs,
      grow: {
        from, start: nowMs,
        end: nowMs + Math.round(growMs * clamp(length) / GROW_REF_LENGTH),
      },
    }
    tunnels.push(t)
    return t
  }

  /** 按真实时间变旧（对齐 _age）：试探的没用上就退，候选深度掉，宽度按深度指数衰减。 */
  function _age(t, hours, nowMs) {
    reachOf(t, nowMs) // 顺便处理 grow 完成
    if (t.tentative && nowMs - (t.tagged ?? t.born ?? nowMs) >= SPROUT_C.pruneDays * DAY) {
      return false // 试探连接一直没用上，退回去
    }
    const labileKeep = 0.5 ** (hours / TUNNEL_C.labileHalfLifeHours)
    const lostLength = (t.labileLength || 0) * (1 - labileKeep)
    t.labileLength = round((t.labileLength || 0) - lostLength)
    const span = RULES.maxScale - RULES.minScale
    const depth = Math.max(0, (RULES.maxScale - t.length) / span)
    const speed = t.decay || 1
    const days = hours / 24
    const half = TUNNEL_C.accessHalfDays * Math.pow(2, TUNNEL_C.depthDoublings * depth) / speed
    const narrow = Math.max(0, t.width - RULES.minScale) * (1 - 0.5 ** (days / half))
    _wear(t, lostLength + TUNNEL_C.shallowPerDay * days * speed, narrow)
    return true
  }

  /** 激活扩散（对齐 _spread）：activeMap 在原地修改，dream 模式多传 2 跳 × 1.5。 */
  function _spread_map(activeMap, { dream = false, excluded = null } = {}) {
    if (excluded) for (const id of activeMap.keys()) if (excluded.has(id)) activeMap.delete(id)
    const hops = new Map()
    const via = new Map()
    for (const id of activeMap.keys()) hops.set(id, 0)
    let frontier = [...activeMap.keys()]
    const nowMs = now()
    const regionById = new Map(nodes.map((n) => [n.id, n.region]))
    const adj = buildAdjacency(tunnels, nowMs, (id) => regionById.get(id), contacts)
    const maxHops = dream ? SURFACE_C.maxHops + 2 : SURFACE_C.maxHops
    for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
      const next = new Set()
      const reachFactor = (dream && hop > 1) ? 1.5 : 1
      for (const id of frontier) {
        const neighbors = adj.get(id) || []
        for (const e of neighbors) {
          if (excluded?.has(e.to)) continue
          const pass = (activeMap.get(id) || 0) * transmit(e) * (1 + ORDER_C.bias * e.dir) * reachFactor
          if (pass < SURFACE_C.minPass || pass <= (activeMap.get(e.to) || 0)) continue
          activeMap.set(e.to, pass)
          hops.set(e.to, hop)
          via.set(e.to, { from: id, to: e.to, hop, width: e.width })
          next.add(e.to)
        }
      }
      frontier = [...next]
    }
    return { hops, via }
  }

  /** 清空本轮使用记录（每轮对话起始/回放开始时调用）。 */
  function clearUsed() { usedTunnels.clear() }

  /**
   * 突触标记与捕获（对齐 _capture）：来了一件要紧事（多巴胺或去甲肾上腺素明显冒出基线），
   * 前几小时里被用过的隧道，候选深度被定下来；那几小时里记下、想起的事也记得更牢。
   * rise 是这次递质「感受到的水平」实际冒出基线多少（neurochem.bump 的返回值）。
   *   - rise 不到 CAPTURE.at：不算要紧事，什么都不发生
   *   - 标记随时间褪：刚用过的满额，到窗口尽头为零（离那件要紧事越远，分到的越少）
   *   - 捕获靠的蛋白是有限的一份：这几小时里用过的东西越多，每件分到的越少
   * 返回被波及的隧道和神经元个数。
   */
  function capture(rise, { at = now() } = {}) {
    if (!(rise >= CAPTURE_C.at)) return 0
    const window = CAPTURE_C.windowHours * 3600e3
    const k = Math.min(1, rise * CAPTURE_C.share)
    const near = (t) => Math.max(0, 1 - (at - t) / window)
    const tuns = []
    for (const t of tunnels) if (t.tagged != null && near(t.tagged) > 0) tuns.push([t, near(t.tagged)])
    const frags = []
    for (const n of nodes) {
      if (n.copyOf) continue
      if (n.captured && at - n.captured < window) continue          // 刚被捕获过的，不重复分
      const w = near(Math.max(n.at || 0, n.lastUsed || 0))
      if (w > 0) frags.push([n, w])
    }
    const share = (list) => 1 / Math.max(1, list.reduce((sum, [, w]) => sum + w, 0))
    let n = 0
    const tk = k * share(tuns)
    for (const [t, w] of tuns) {
      const got = tk * w
      t.labileLength = round((t.labileLength || 0) * (1 - got))
      if (got >= 0.5) delete t.tentative
      n++
    }
    const fk = k * share(frags)
    for (const [node, w] of frags) {
      const got = fk * w
      node.stability = round(Math.min(STAB.maxStability, node.stability * (1 + got * CAPTURE_C.stability)))
      if (got >= CAPTURE_C.at) node.captured = at                    // 分到的够一次捕获的量，才算被这件事带牢
      n++
    }
    return n
  }

  // ---- 对外的扩散（日常召回，对齐 WANDER）----
  // k：这次算多强的提取（走神是弱提取）；够亮（≥ vivid）的算想起了：兴奋 + 推迟遗忘；不够亮的只是路过：活跃度升一点
  function spread(seeds, { at = now(), arousal = 0, use = WANDER_C.use, k = 1 } = {}) {
    const live = seeds.filter((s) => !s.copyOf && !s.shell)   // 沉默的旧份、空壳都不浮现
    const seedIds = new Set(live.map((s) => s.id))

    // 种子间的隧道 use（同时想起两件事→强化连接）
    for (const t of tunnels) {
      if (!t.dormant && seedIds.has(t.a) && seedIds.has(t.b)) {
        _use(t, use, arousal)
      }
    }

    // 越活跃越容易被一句话点亮
    const activeMap = new Map(live.map((s) => [s.id, 1 - VIGOR.seed + VIGOR.seed * vigorOf(s, at)]))
    const { hops, via } = _spread_map(activeMap, { dream: false })

    // 对新激活的节点：更新节点状态 + use 到达隧道
    const touched = []
    for (const [id, activation] of activeMap) {
      if (seedIds.has(id)) continue
      const nd = getNode(id)
      if (!nd || nd.copyOf || nd.shell) continue            // 沉默的旧份、空壳不浮现
      nd.keep = Math.min(1, nd.keep + 0.05)
      if (activation >= SURFACE_C.vivid) {
        excite(nd, at)
        recollect(nd, k, at)
      } else {
        energize(nd, VIGOR.pass, at)
      }
      touched.push(nd)
      // 找到连接 seeds → id 的直接隧道并 use
      for (const sid of seedIds) {
        const t = getTunnel(sid, id)
        if (t && !t.dormant) _use(t, use, arousal)
      }
    }
    // 绕路：常常经过中间的球才读到另一头，两头之间直接长出捷径（对齐原版 _noteDetour）
    for (const nd of touched) {
      const hop = hops.get(nd.id) || 0
      if (hop < 2) continue
      let cur = nd.id, from = null, dist = 0, narrow = RULES.maxScale
      for (let h = hop; h > 0; h--) {
        const v = via.get(cur)
        if (!v) break
        const e = getTunnel(v.from, v.to)
        if (e) { dist += e.length; narrow = Math.min(narrow, e.width) }
        cur = v.from
        if (seedIds.has(cur)) { from = cur; break }
      }
      if (from) noteDetour(from, nd.id, { distance: dist, narrowest: narrow })
    }
    return touched
  }

  /** 绕路记一次：从 from 到 to 绕道经过中间的球，绕够 SHORTCUT_AFTER 次，两头之间直接长出捷径。 */
  function noteDetour(from, to, { distance = 0, narrowest = RULES.minScale } = {}) {
    if (!from || !to || from === to || !getNode(from) || !getNode(to)) return null
    const key = pairKey(from, to)
    detours[key] = (detours[key] || 0) + 1
    if (detours[key] < SHORTCUT_AFTER) {
      if (detours[key] === 1) flow.first++
      else flow.second++
      return null
    }
    flow.threshold++
    delete detours[key]
    const width = Number.isFinite(narrowest) ? narrowest : RULES.minScale
    const route = _grow(from, to, Math.max(RULES.minScale, distance * 0.7), width, 'shortcut')
    if (!route) flow.shortcutBlocked++
    else if (route.settled) flow.shortcutRevived++
    else flow.shortcutAdded++
    return route
  }

  // 仍让外部持有同一个隧道数组。按对象计数，等价于逐次移除首个匹配，保留幸存顺序。
  function removeTunnels(batch) {
    if (!batch.length) return
    const counts = new Map()
    for (const edge of batch) counts.set(edge, (counts.get(edge) || 0) + 1)
    let next = 0
    for (const edge of tunnels) {
      const count = counts.get(edge)
      if (count) counts.set(edge, count - 1)
      else tunnels[next++] = edge
    }
    tunnels.length = next
  }

  /**
   * 贴合（对齐 _strengthen 里的「贴合」）：隧道被用到又短又宽，两头就贴在了一起，隧道并成一次贴合。
   * 悲让贴合更容易（pull = 此刻的悲 0~1：阈值放宽）。试探的、沉睡的、还没长通的不算。
   * 放在周期性的 fade 里做，不放在 _use 里：_use 在遍历 tunnels 的循环里被调用，里面删隧道会跳过相邻的一条。
   * 返回这次贴合了几对。
   */
  function bond() {
    const p = Math.max(0, Math.min(1, Number(pull()) || 0))
    const nowMs = now()
    const merged = []
    for (const t of tunnels) {
      if (t.dormant || t.tentative) continue
      if (reachOf(t, nowMs) < 1) continue
      if (t.length <= RULES.contactLength + 1.5 * p && t.width >= RULES.contactWidth - 2 * p) merged.push(t)
    }
    if (!merged.length) return 0
    removeTunnels(merged)
    // 本批只需判重，下一次查询时再重建完整的连通分量。
    for (const { a, b } of merged) addContact(a, b)
    return merged.length
  }

  // ---- 褪色（以 _age 替换旧的简单衰减）----
  function fade(dtMin, { at = now() } = {}) {
    const hours = dtMin / 60
    const days = hours / 24

    // 节点：稳定度越高褪得越慢（杏仁核给要紧的事打的标记）；没有任何连接的褪得快；职责变了留在原处的那份褪得更快
    const linked = new Set()
    let emptied
    for (const t of tunnels) if (!t.dormant) { linked.add(t.a); linked.add(t.b) }
    for (const [a, b] of contacts) { linked.add(a); linked.add(b) }
    for (const m of nodes) {
      const speed = (linked.has(m.id) ? 1 : ISOLATED.speed) * (m.copyOf ? REGION.copyFade : 1)
      const halfDays = RULES.fadeDays * ((m.stability ?? STAB.stability) / STAB.stability) / speed
      // 视觉细节褪得快（VISUAL.detailFaster）：腹侧视觉区里的画面，细节比别的褪得快这么多倍，大意（gist）照常。
      const detailHalf = m.region === 'occipital' ? halfDays / VISUAL.detailFaster : halfDays
      m.keep = Math.max(0.05, m.keep * Math.pow(0.5, days / detailHalf))
      // 要旨（gist）比细节（detail=keep）慢 gistSlower 倍：两套保留度并行褪。
      if (m.gistKeep === undefined) m.gistKeep = m.keep
      m.gistKeep = Math.max(0.05, m.gistKeep * Math.pow(0.5, days / (halfDays * FADE_GIST_SLOWER)))
      // 三层褪光（对齐虚穹枢 _fadeFragments）：gist 褪到 gone → 空壳；gist 褪到 impression → 印象；
      // detail 褪到 blur → 要旨。神经元不消失，留作空壳复用。
      if (!m.shell && !m.copyOf) {
        if (m.gistKeep <= FADE_GONE) {
          m.shell = true
          m.was = m.raw || m.text
          m.emptiedAt = at
          m.text = '（空壳）'
          if (!emptied) emptied = new Set()
          emptied.add(m.id)
        } else {
          const stage = m.gistKeep < FADE_IMPRESSION ? 2 : m.keep < FADE_BLUR ? 1 : 0
          if (stage > (m.stage || 0)) {
            m.raw = m.raw || m.text
            m.text = stage === 2 ? impressionOf(m.text) : gistOf(m.text)
            m.stage = stage
          }
        }
      }
    }

    if (emptied) {
      const before = contacts.length
      contacts = contacts.filter(([a, b]) => !emptied.has(a) && !emptied.has(b))
      if (contacts.length !== before) contactIndex = null
    }

    // 隧道：用 _age 替换原来的简单闲置衰减
    const toRemove = []
    for (const t of tunnels) {
      const idleMs = Math.max(0, at - (t.lastUsed != null ? t.lastUsed : at))
      const idleHours = idleMs / 3600e3
      // 沉睡又很久没再被走过：真忘了，删掉留疤（再连上时照着疤找回一部分原来的强度）
      if (t.dormant && idleHours >= SCAR_FORGET_DAYS * 24) { toRemove.push(t); continue }
      const ageHours = Math.max(hours, idleHours)
      if (ageHours <= 0) continue
      const alive = _age(t, ageHours, at)
      if (!alive) toRemove.push(t)
    }
    removeTunnels(toRemove)
    for (const t of toRemove) {
      // 疤（对齐原版 scars）：长通过、又不是试探的隧道褪断了，两头之间留一条疤。
      // 以后再连上时照着疤找回一部分原来的强度（_grow），不是从零长一条全新的。
      if (t.settled && !t.tentative) {
        scars.push({ a: t.a, b: t.b, length: t.best || t.length, width: t.peak || t.width, uses: t.uses || 0, at })
        flow.scarCreated++
        if (scars.length > SCAR_KEEP) { scars.shift(); flow.scarEvicted++ }
      }
    }
    bond()
    // 空壳保留在 nodes 里供复用，但不浮现（surface/recall 靠 !m.shell 排除）
    return nodes.filter((m) => !m.shell)
  }

  /**
   * 记忆里带的情绪按真实时间自己淡：难受的淡得比好受的快（对齐 _fadeAffect）。
   * isNegative(name)：这种情绪是不是难受的；halfDays 由调用方给（AFFECT.negHalfDays / posHalfDays）。
   */
  function fadeAffect(at = now(), { isNegative = () => false, posHalfDays = 60, negHalfDays = 25, drop = 0.03, settle = null } = {}) {
    let changed = 0
    for (const n of nodes) {
      if (!n.emotion) continue
      // 重读会更新 lastActive，不应因此重新开始计算已经过去的时间。
      const since = n.affectAt ?? n.at ?? n.lastActive ?? at
      const days = (at - since) / DAY
      if (!Number.isFinite(days) || days < 0.25) continue
      const faded = tonesOf(n.emotion).map(({ name, value }) => {
        const half = isNegative(name) ? negHalfDays : posHalfDays
        return { name, value: value * .5 ** (days / half) }
      }).sort((a, b) => b.value - a.value)
      n.affectAt = at
      n.emotion = faded[0]
      if (faded[1]?.value >= drop) n.emotion.other = faded[1]
      // 内部保持原精度。一次跨过两个阈值，也应先记录放下再删除。
      if (settle) settle(n)
      if (n.emotion?.value < drop) delete n.emotion
      changed++
    }
    return changed
  }

  // ---- 搬家：内容的职责变了，在该在的脑区长出新的一份；旧的那份留在原处慢慢沉默 ----

  function move(s, region, at = now()) {
    const tokens = tokenize(s.text)
    const kin = nodes
      .filter((x) => x !== s && !x.copyOf && x.region === region)
      .map((x) => ({ x, sim: similarity({ text: s.text }, tokenize(x.text)) + similarity({ text: x.text }, tokens) }))
      .filter((k) => k.sim > 0)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, REGION.neighbors)
    bornRegion(region, kin.map((k) => k.x.id))
    const home = {
      ...s,
      id: `${s.id}>${region}`,
      memId: s.memId || s.id,
      region,
      keep: s.keep,
      emotion: s.emotion ? copyTone(s.emotion) : undefined,
    }
    delete home.copyOf
    if (!home.emotion) delete home.emotion
    addNode(home)
    s.copyOf = home.id
    s.vigor = 0
    s.vigorAt = at
    // 老路还在：新的那份先和旧的连着一条粗隧道，慢慢不用了才暗下去；和新区里最像的几个连得很近
    _grow(home.id, s.id, REGION.bridgeLength, REGION.bridgeWidth, 'learn', s.id)
    for (const { x } of kin) _grow(home.id, x.id, REGION.bridgeLength, 2, 'learn')
    return home
  }

  /**
   * 睡觉时：在很多个日子里反复用过的事练熟了（程序性记忆）。返回这次新练熟的节点。
   * 练熟后 skill=true，随后的 relocate 会把它搬去纹状体；太久没用（rustDays 天）的熟练会生疏回普通记忆。
   */
  function automate(at = now()) {
    const learned = []
    for (const n of nodes) {
      if (n.copyOf || n.shell) continue
      if (n.skill) {
        if (n.lastUsed && at - n.lastUsed > SKILL.rustDays * 86400e3) {
          n.skill = false
          n.rusty = true
          // 生疏回普通记忆：清掉练熟时的练习证据，必须重新隔开练够天数/次数才可能再熟
          n.practiceDays = 0
          n.recalls = 0
          delete n.practiced
          delete n.practice
          n.stability = initialStability(n.emotion, !!n.important)
          // 不再算纹状体里的熟练记忆：退回对应皮层（看到的→视觉区、自己想的→前额叶、别的→颞叶）
          if (n.region === 'striatum') {
            const back = cortexFor(n)
            n.region = back
            bornRegion(back, [])
          }
        }
        continue
      }
      if (n.kind || n.semantic || (n.stage || 0) > 0) continue
      if ((n.practiceDays || 0) < SKILL.days || (n.recalls || 0) < SKILL.recalls) continue
      n.skill = true
      delete n.rusty
      delete n.practice
      n.stability = STAB.maxStability
      learned.push(n)
    }
    return learned
  }

  /**
   * 睡觉时：加工出来的东西去加工它的地方；海马里巩固够了（回放夜数/隔开想起的天数 ≥ consolidateDays）的经历在皮层长出一份。
   * 够了的这一觉都搬，巩固得多的先搬。皮层里的经历不会再搬回海马。返回 [{ from, to, region, consolidated }]
   */
  function relocate({ limit = Infinity, at = now() } = {}) {
    const queue = []
    for (const n of nodes) {
      if (n.copyOf) continue
      if (!n.region) { n.region = regionFor(n); continue }
      const product = productRegion(n)
      let want = n.region
      let rank = 0
      if (product) { want = product; rank = Infinity } else if (n.region === 'hippocampus') {
        const c = consolidation(n)
        if (c >= CLS.consolidateDays) { want = cortexFor(n); rank = c }
      }
      if (want !== n.region) queue.push({ n, want, rank })
    }
    const moved = []
    for (const { n, want } of queue.sort((a, b) => b.rank - a.rank).slice(0, limit)) {
      const fromHippo = n.region === 'hippocampus'
      const home = move(n, want, at)
      moved.push({ from: n.id, to: home.id, region: want, consolidated: fromHippo })
    }
    return moved
  }

  /** 脑区一览：长出来了没、先后、从哪块旁边长出来、各自多少神经元、平均活跃度。 */
  function regionsView(at = now()) {
    return Object.entries(REGIONS).map(([key, r]) => {
      const dev = development.regions[key] || null
      const live = nodes.filter((n) => n.region === key && !n.copyOf)
      const silent = nodes.filter((n) => n.region === key && n.copyOf)
      const vigor = live.length ? live.reduce((sum, n) => sum + vigorOf(n, at), 0) / live.length : 0
      return {
        key, name: r.name, role: r.role, innate: !!r.innate,
        developed: !!dev, order: dev ? dev.order : null, from: dev ? dev.from : null, at: dev ? dev.at : null,
        // 杏仁核/扣带回不存内容：是标记和信号，不是仓库
        stores: !['amygdala', 'cingulate'].includes(key),
        count: live.length, silent: silent.length, vigor: Math.round(vigor * 100) / 100,
      }
    })
  }

  /**
   * 精神网的轻量摘要（给面板推送用）：计数 + 脑区 + 发育 + 最活跃的几个神经元。
   * 完整节点文本随记忆增长，每秒推一次不现实；要全量用 snapshot()。
   */
  function summary({ hot = 8, at = now() } = {}) {
    // 空壳不算「活着的内容」：它不浮现、不参与热榜，但节点还在（可复用）
    const live = nodes.filter((n) => !n.copyOf && !n.shell)
    const top = [...live]
      .map((n) => ({ n, v: vigorOf(n, at) * (0.3 + n.keep) }))
      .sort((a, b) => b.v - a.v)
      .slice(0, hot)
      .map(({ n }) => ({
        id: n.id, text: String(n.text).slice(0, 24), region: n.region,
        vigor: Math.round(vigorOf(n, at) * 100) / 100, emotion: n.emotion ? n.emotion.name : null,
      }))
    return {
      nodes: live.length,
      silent: nodes.filter((n) => n.copyOf).length,
      shells: nodes.filter((n) => n.shell).length,
      tunnels: tunnels.filter((t) => !t.dormant).length,
      dormant: tunnels.filter((t) => t.dormant).length,
      contacts: contacts.length,
      regions: regionsView(at),
      development: JSON.parse(JSON.stringify(development.regions)),
      hot: top,
    }
  }

  const snapshotFields = () => ({ nodes, tunnels, contacts, development: development.regions, firing, scars, detours })

  /** 对外提供独立深拷贝。落盘直接按块转成文本，避免先把整张网编码、解码再编码。 */
  function state() {
    return JSON.parse(JSON.stringify(snapshotFields()))
  }
  function snapshotTexts() {
    return partTexts('tunnel', snapshotFields())
  }

  /** 恢复。坏数据不崩：缺字段的节点/隧道丢掉，天生的脑区补回来。 */
  function loadState(s) {
    if (!s || !Array.isArray(s.nodes) || !Array.isArray(s.tunnels)) return false
    flow.restored++
    nodes = []
    nodesById.clear()
    for (const n of s.nodes) {
      if (n && typeof n.id==='string' && typeof n.text==='string') addNode(n)
    }
    const ids = nodesById
    tunnels = s.tunnels.filter((t) => t && ids.has(t.a) && ids.has(t.b) && Number.isFinite(t.length) && Number.isFinite(t.width))
    // 贴合：两头都得是已知节点、不能自己贴自己、不重复；老快照没有这个字段就是没有
    const seenPairs = new Set()
    contacts = []
    for (const c of Array.isArray(s.contacts) ? s.contacts : []) {
      if (!Array.isArray(c) || c.length !== 2) continue
      const [a, b] = c
      if (typeof a !== 'string' || typeof b !== 'string' || a === b || !ids.has(a) || !ids.has(b)) continue
      const k = pairKey(a, b)
      if (seenPairs.has(k)) continue
      seenPairs.add(k)
      contacts.push([a, b])
    }
    contactIndex = null
    for (const k of Object.keys(development.regions)) delete development.regions[k]
    Object.assign(development.regions, s.development && typeof s.development === 'object' ? s.development : {})
    innateRegions()                      // 天生的原型区一定在
    backfillDevelopment()                // 旧数据：有神经元但没发育记录的区，补上
    // 疤和绕路计数：老快照没有这两个字段就是没有（兼容）
    scars = Array.isArray(s.scars)
      ? s.scars.filter((x) => x && x.a !== x.b && ids.has(x.a) && ids.has(x.b) &&
        Number.isFinite(x.length) && x.length > 0 && Number.isFinite(x.width) && x.width > 0 &&
        (x.uses === undefined || (Number.isFinite(x.uses) && x.uses >= 0)) &&
        (x.at === undefined || Number.isFinite(x.at))).slice(-SCAR_KEEP)
      : []
    for (const k of Object.keys(detours)) delete detours[k]
    if (s.detours && typeof s.detours === 'object') {
      for (const [k, v] of Object.entries(s.detours)) {
        const [a,b,extra] = k.split('|')
        if (extra !== undefined || !ids.has(a) || !ids.has(b) || a >= b) continue
        // 旧版可读数字字符串。达到阈值的计数已消费，不能在重启后再用一次。
        const count = typeof v === 'string' && /^\d+$/u.test(v) ? Number(v) : v
        if (Number.isInteger(count) && count > 0 && count < SHORTCUT_AFTER) detours[k] = count
      }
    }
    firing = Array.isArray(s.firing) ? s.firing.filter((f) => f && ids.has(f.id)) : []
    usedTunnels = new Set()
    return true
  }

  function snapshot() {
    return {
      nodes: nodes.map((m) => ({
        id: m.id, text: m.text, keep: m.keep,
        region: m.region, copyOf: m.copyOf || null, origin: m.origin,
        vigor: Math.round(vigorOf(m) * 100) / 100, stability: m.stability,
        emotion: copyTone(m.emotion),
        replays: m.replays || 0, practiceDays: m.practiceDays || 0,
        // 三层褪光（对齐虚穹枢）：0 完整 / 1 只剩要旨 / 2 只剩印象；空壳不浮现但可以复用
        stage: m.stage || 0,
        shell: !!m.shell,
        was: m.was || null,
      })),
      tunnels: tunnels.filter((t) => !t.dormant).map((t) => ({
        a: t.a, b: t.b, length: t.length, width: t.width, uses: t.uses, dir: t.dir,
      })),
      contacts: contacts.map(([a, b]) => [a, b]),
      regions: regionsView(),
      development: JSON.parse(JSON.stringify(development.regions)),
    }
  }

  return {
    // 公开接口（backward-compatible）
    plant, recall, spread, fade, snapshot, summary, state, snapshotTexts, loadState, detachMemories,
    affinity: affinityScore,
    transmit,
    edge: getTunnel,
    node: getNode,
    touching, group, sameGroup, linked: linkedNow, bond, attach: addContact,
    clearUsed, capture, fadeAffect, noteDetour, backfillDevelopment,
    excite, energize, vigorOf, recollect, onRecollect, onReuse, consolidation, move, relocate, automate, regionsView, bornRegion,
    get development() { return development },
    RULES, clamp, round,
    // 供 sleep 回放调用的内部方法
    _use, _wear, _point, _age, _revive, _grow,
    _spread_map,
    // 状态访问（供 sleep 回放遍历）
    get tunnels() { return tunnels },
    get contacts() { return contacts },
    get nodes() { return nodes },
    get usedTunnels() { return usedTunnels },
    graphMetrics,
    get scars() { return scars },
    get detours() { return detours },
  }
}
