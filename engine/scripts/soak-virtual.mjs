#!/usr/bin/env node
// scripts/soak-virtual.mjs
// 虚拟快进浸泡测试：用注入的时钟把几周的「真实生活」在几分钟里跑完，看长期运行才会暴露的问题。
//
// 抓的是代码层的长期问题：情绪卡在峰值 / 恒为 0、内存 / 快照 / 数据库 / 数据目录体积失控、每次心跳越来越慢、
// 推送帧随记忆增长、某个队列无限涨、抛错。它**抓不到环境问题**（Node 版本、真时钟、文件系统、DSH 集成）——
// 那些要靠真实时钟的独立进程（soak-live.mjs）和真装机。
//
// 用法：
//   node scripts/soak-virtual.mjs [--days 30] [--seed 1] [--tick-min 1] [--out <目录>] [--keep]
//   --days      虚拟几天（默认 30）
//   --seed      随机种子（默认 1；同一个种子结果可复现）
//   --tick-min  心跳间隔，虚拟分钟（默认 1，和真实一样每分钟一次，真实是每秒，这里按分钟）
//   --out       数据目录 + 报告输出处（默认一个临时目录）；--keep 跑完不删
// 输出：每天一行 JSON（stdout 最后会打印汇总表），报告写到 <out>/soak-report.json
//
// 注意：这个脚本在创建大脑之前整体替换了 Date.now 和 Math.random。

import { mkdirSync, writeFileSync, readdirSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import { dateIn } from '../src/core/tz.js'
import { join } from 'node:path'

process.env.TZ = 'Asia/Shanghai'

// ---------- 参数 ----------
const argv = process.argv.slice(2)
const arg = (name, dflt) => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : dflt
}
const DAYS = Number(arg('days', 30))
const SEED = Number(arg('seed', 1))
const TICK_MIN = Number(arg('tick-min', 1))
const KEEP = argv.includes('--keep')
const OUT = arg('out', null) || mkdtempSync(join(tmpdir(), 'lianxi-soak-'))
const DATA = join(OUT, 'data')
mkdirSync(DATA, { recursive: true })

// ---------- 虚拟时间 + 种子随机 ----------
const START = Date.parse('2026-12-10T00:00:00+08:00')
let V = START
Date.now = () => V
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
// 合成输入、回复和引擎各自消耗随机数。改动内部联想的次数不能改变下一天的测试问题。
const rnd = mulberry32(SEED)
const responses = mulberry32(SEED ^ 0x5ca17)
Math.random = mulberry32(SEED ^ 0x61af4)
const inputHash = createHash('sha256')
const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
const between = (a, b) => a + rnd() * (b - a)

// 配置：时区固定上海
writeFileSync(join(DATA, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai' }))

const { createBrain } = await import('../src/core/brain.js')

// ---------- 对话语料 ----------
const SAY = {
  affection: ['我爱你呀', '想你了', '抱抱', '你真好', '今天也想和你说说话', '么么'],
  good: ['我考上了！', '今天特别开心', '终于搞定了这个项目', '升职了！！', '拿到了好消息'],
  sad: ['我今天好难过', '心情很低落', '又被老板骂了，好难过', '我想哭', '最近有点崩溃'],
  vent: ['烦死了，又加班', '真是气死我了', '好烦啊今天', '这个破系统讨厌死了'],
  fear: ['我怕炉子烫', '好怕明天的考试', '有点担心我妈的身体', '又怕炉子烫着了手', '真的好怕黑'],
  thanks: ['谢谢你', '谢谢你，辛苦了', '多亏了你'],
  insult: ['你真笨', '你错了，不是这样', '你是不是不爱我了', '你怎么又搞错了'],
  comfort: ['别难过', '别担心，没事的', '会好的'],
  tired: ['有点累，晚安', '困了，要睡了', '好累啊想休息'],
  bored: ['好无聊啊', '没意思'],
  surprise: ['真的假的？居然这样', '没想到'],
  praise: ['你真厉害', '你好聪明啊', '干得好'],
  lonely: ['好孤单啊', '今天一个人，有点寂寞', '没人理我'],
  chat: ['今天吃了鱼汤，很好喝', '周末想去公园放风筝', '我家的猫又在打翻东西了', '最近在看一部老电影', '早上地铁人好多', '中午吃了面条', '我在想要不要换工作', '今天天气不错', '路过一家新开的咖啡店', '昨晚做了个奇怪的梦', '想学点新东西', '楼下的花开了', '朋友约我周六吃饭'],
  short: ['嗯', '好的', '哦', '行', '哈哈', '？', '收到'],
  question: ['你觉得我该怎么办？', '今天有什么新鲜事吗？', '你还记得我昨天说的吗？', '你喜欢什么？', '你在想什么呢'],
  code: ['看看这段：\n```js\nconst a = 1\nconsole.log(a)\n```\n为什么输出不对', '```\n' + 'x'.repeat(600) + '\n```'],
  english: ['good morning', 'I am so tired today lol', 'thanks a lot!', 'what are you doing'],
  emoji: ['😂😂😂', '😭', '❤️', '🙂'],
  long: ['我想了很久这件事，其实一直都没想明白，也不知道该怎么跟别人说起，总觉得说出来会让人觉得我很矫情，可是不说又憋得难受，你说我是不是想太多了呢。'.repeat(2)],
}
const DAY_WEIGHTS = [['chat', 24], ['short', 12], ['question', 8], ['affection', 6], ['good', 4], ['sad', 6], ['vent', 5], ['fear', 8], ['thanks', 4], ['insult', 3], ['comfort', 3], ['tired', 3], ['bored', 2], ['surprise', 2], ['praise', 3], ['lonely', 3], ['code', 2], ['english', 2], ['emoji', 2], ['long', 1]]
const NIGHT_WEIGHTS = [['tired', 8], ['sad', 6], ['fear', 5], ['chat', 5], ['bored', 4], ['short', 6], ['lonely', 4]]
function sample(weights) {
  const total = weights.reduce((s, [, w]) => s + w, 0)
  let x = rnd() * total
  for (const [k, w] of weights) { x -= w; if (x <= 0) return k }
  return weights[0][0]
}
const REPLIES = ['嗯嗯，我在听。', '抱抱你，辛苦了。', '我建议你先休息一下，其实应该慢慢来。', '哈哈，真有你的！', '抱歉，我刚才弄错了。', '1. 先深呼吸\n2. 再想想\n3. 然后做决定', '你觉得呢？', '我有点难过，也有点想你。', '不太确定，我记不清了。', '好家伙，笑死我了', '这个问题很有意思。', '嗯']

// ---------- 事件表 ----------
const HOUR = 3600e3, DAY = 24 * HOUR, MIN = 60e3
function planDay(dayStart) {
  const ev = []
  const sessions = Math.floor(between(2, 6))
  for (let s = 0; s < sessions; s++) {
    const startH = between(8.5, 23.2)
    let t = dayStart + startH * HOUR
    const n = Math.floor(between(4, 26))
    // 每次对话主要围绕 1~2 个话题，让「同一件事换个说法」真的发生
    const themes = [sample(DAY_WEIGHTS), sample(DAY_WEIGHTS)]
    for (let i = 0; i < n; i++) {
      const kind = rnd() < 0.55 ? pick(themes) : sample(DAY_WEIGHTS)
      ev.push({ at: t, kind, text: pick(SAY[kind]) })
      t += between(15, 120) * 1000
    }
  }
  if (rnd() < 0.2) {                                     // 偶尔深夜失眠
    let t = dayStart + between(0.2, 3.2) * HOUR
    for (let i = Math.floor(between(2, 8)); i > 0; i--) {
      const kind = sample(NIGHT_WEIGHTS)
      ev.push({ at: t, kind, text: pick(SAY[kind]) })
      t += between(30, 300) * 1000
    }
  }
  return ev.sort((a, b) => a.at - b.at)
}

// ---------- 度量 ----------
const dirSize = (dir) => {
  let n = 0
  const walk = (d) => {
    let ents
    try { ents = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else { try { n += statSync(p).size } catch { /* 被改名了 */ } }
    }
  }
  walk(dir)
  return n
}
const fileSize = (p) => { try { return statSync(p).size } catch { return 0 } }
const q = (arr, p) => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const mb = (b) => Math.round(b / 1048.576) / 1000

const brain = createBrain({ dataRoot: DATA })
const DIMS = Object.keys(brain.emotion.snapshot().dims)

const errors = { count: 0, first: null, byWhere: {} }
const noteError = (where, e) => {
  errors.count++
  errors.byWhere[where] = (errors.byWhere[where] || 0) + 1
  if (!errors.first) errors.first = { where, at: new Date(V).toISOString(), message: String(e && e.stack || e).slice(0, 800) }
}
const hr = () => Number(process.hrtime.bigint()) / 1e6

const days = []
let totalReceived = 0, replies = 0
const t0Real = Date.now ? hr() : 0
console.error(`[soak] 数据目录 ${DATA}；虚拟 ${DAYS} 天，种子 ${SEED}，心跳 ${TICK_MIN} 分钟`)

for (let d = 0; d < DAYS; d++) {
  const dayStart = START + d * DAY
  const events = planDay(dayStart)
  let ei = 0
  const tickMs = []
  const recvMs = []
  const sampled = Object.fromEntries(DIMS.map((k) => [k, { min: 1, max: 0, sum: 0, hi: 0, zero: 0 }]))
  let samples = 0
  let nan = false
  let asleepMin = 0, sleepStarts = [], wakeTimes = [], wasAsleep = false
  let sleeps = 0, lastSleptAt = brain.sleep.state().sleptAt, pressMax = 0, pressSum = 0, blockedMin = 0
  let moodMin = 1, moodMax = -1
  let snapBytes = 0, snapFull = 0, snapDelta = 0, snapMs = 0, snaps = 0

  for (let m = 0; m < 1440; m += TICK_MIN) {
    const tickAt = dayStart + (m + TICK_MIN) * MIN
    // 这一个心跳之前到点的对话
    while (ei < events.length && events[ei].at <= tickAt) {
      const e = events[ei++]
      const reply = responses() < 0.85 ? REPLIES[Math.floor(responses() * REPLIES.length)] : null
      const takeNote = responses() < 0.02
      inputHash.update(JSON.stringify([e.at, e.text, reply, takeNote]))
      V = Math.max(V, Math.round(e.at))
      try {
        const t = hr()
        const turnSignal=new AbortController().signal
        const eventId='input-'+d+'-'+ei, turnId='reply-'+d+'-'+ei
        const receipt=await brain.receive({ windowId:'soak',payload:e.text,eventId,turnSignal })
        if (receipt.source!=='human' || receipt.duplicate || !receipt.ok) throw Error('虚拟输入未提交')
        recvMs.push(hr() - t)
        totalReceived++
        V = Math.round(V) + 3000
        if (reply) {
          brain.noteReply(reply,{windowId:'soak',eventId:turnId,excludeId:receipt.memoryId})
          replies++
        }
        await brain.endTurn('soak',reply ? {turnId} : null,turnSignal)
        if (takeNote) brain.notebook.write(`记一笔：${e.text.slice(0, 20)}`, { title: '随手' })
      } catch (err) { noteError('receive', err) }
    }
    V = Math.max(Math.round(V), tickAt)
    try {
      const t = hr()
      await brain.tickAll({ at: V })
      tickMs.push(hr() - t)
      // 分段整理在事件循环的下一轮继续。只等待微任务会把第一次闹钟挂到整场模拟结束。
      await yieldTurn()
    } catch (err) { noteError('tick', err) }

    // 采样（每 10 虚拟分钟）
    if (m % 10 === 0) {
      const s = brain.emotion.snapshot()
      if (!Number.isFinite(s.mood)) nan=true
      for (const k of DIMS) {
        const v = s.dims[k]
        if (!Number.isFinite(v)) nan=true
        const a = sampled[k]
        a.min = Math.min(a.min, v); a.max = Math.max(a.max, v); a.sum += v
        if (v >= 0.95) a.hi++
        if (v <= 0.001) a.zero++
      }
      moodMin = Math.min(moodMin, s.mood); moodMax = Math.max(moodMax, s.mood)
      samples++
      try {
        const t = hr()
        brain.watchdog.snapshot()
        snapMs += hr() - t
        const st = brain.watchdog.stats()
        snaps++; snapBytes += st.bytes
        if (st.kind === 'full') snapFull++; else snapDelta++
      } catch (err) { noteError('snapshot', err) }
    }
    {
      const c = brain.clock.snapshot()
      if (!Number.isFinite(c.pressure) || !Number.isFinite(c.debtHours)) nan=true
      pressMax = Math.max(pressMax, c.pressure); pressSum += c.pressure
      if (c.sleepBlocked) blockedMin += TICK_MIN
      const st = brain.sleep.state().sleptAt
      if (st !== lastSleptAt) { sleeps++; lastSleptAt = st }
      if (c.asleep) asleepMin += TICK_MIN
      if (c.asleep && !wasAsleep) sleepStarts.push(Math.round(((V - dayStart) / HOUR) * 10) / 10)
      if (!c.asleep && wasAsleep) wakeTimes.push(Math.round(((V - dayStart) / HOUR) * 10) / 10)
      wasAsleep = c.asleep
    }
  }

  // 一天结束：各种体积和计数
  if (typeof globalThis.gc === 'function') globalThis.gc()
  const mem = process.memoryUsage()
  const sum = brain.tunnel.summary()
  let panelBytes = 0
  try {
    // JSON 会把非有限数写成 null，要在序列化前检查。尚未打开的情绪窗口用 -Infinity 标记。
    const json=JSON.stringify(brain.status({compact:true}),(key,value)=>{
      if (typeof value==='number' && !Number.isFinite(value) &&
          !(key==='freshWindowOpenedAt' && value===-Infinity)) nan=true
      return value
    })
    panelBytes=Buffer.byteLength(json)
  } catch (err) { noteError('status',err) }
  if (nan) noteError('numeric',Error('采样发现无效数值'))
  let rows = {}
  try {
    for (const t of ['events', 'audit_log', 'pending', 'cause_evidence']) {
      try { rows[t] = brain.store.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c } catch { /* 没这张表 */ }
    }
  } catch { /* 忽略 */ }
  // 稳在高位：日均 ≥ 0.6，或者全天最低 ≥ 0.3 且最高 ≥ 0.9（一整天没有真正平静过）；或者超过一半的时间 ≥ 0.95
  const stuckHigh = DIMS.filter((k) => samples && (sampled[k].sum / samples >= 0.6 || (sampled[k].min >= 0.3 && sampled[k].max >= 0.9) || sampled[k].hi / samples > 0.5))
  const stuckZero = DIMS.filter((k) => samples && sampled[k].zero === samples)
  const row = {
    day: d + 1,
    date: dateIn(dayStart, 'Asia/Shanghai'),
    msgs: events.length,
    tickMs: { avg: Math.round(tickMs.reduce((s, x) => s + x, 0) / (tickMs.length || 1) * 100) / 100, p99: Math.round(q(tickMs, 0.99) * 100) / 100, max: Math.round(Math.max(0, ...tickMs) * 100) / 100 },
    recvMsAvg: Math.round(recvMs.reduce((s, x) => s + x, 0) / (recvMs.length || 1) * 100) / 100,
    rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576),
    graph: brain.tunnel.graphMetrics(),
    nodes: sum.nodes, silent: sum.silent, shells: sum.shells, tunnels: sum.tunnels, dormant: sum.dormant, contacts: sum.contacts,
    cares: brain.psyche.caresView(99).length, desires: brain.status().loop.desires.length,
    habits: brain.consequence.habits().length, lessons: brain.consequence.lessons().length, notes: brain.notebook.list().length,
    speakQueue: brain.pendingSpeak(),
    experience: (() => { const s = brain.status().experience; return { revision: s.revision, source: s.source, processing: s.processing } })(),
    dbMB: mb(fileSize(join(DATA, 'state.db')) + fileSize(join(DATA, 'state.db-wal'))),
    snapshotsMB: mb(dirSize(join(DATA, 'snapshots'))),
    dataMB: mb(dirSize(DATA)),
    snapAvgKB: snaps ? Math.round(snapBytes / snaps / 1024) : 0, snapFull, snapDelta, snapMs: snaps ? Math.round(snapMs / snaps * 10) / 10 : 0,
    panelKB: Math.round(panelBytes / 102.4) / 10,
    asleepH: Math.round(asleepMin / 6) / 10, sleepAt: sleepStarts, wakeAt: wakeTimes, woke: { ...brain.status().sleeping.woke }, sleeps, pressure: [Math.round(pressSum / (1440 / TICK_MIN) * 100) / 100, Math.round(pressMax * 100) / 100], blockedMin, debtH: Math.round(brain.clock.snapshot().debtHours * 10) / 10,
    mood: [Math.round(moodMin * 100) / 100, Math.round(moodMax * 100) / 100],
    emo: Object.fromEntries(DIMS.map((k) => [k, [Math.round(sampled[k].min * 100) / 100, Math.round(sampled[k].max * 100) / 100, Math.round(sampled[k].sum / (samples || 1) * 100) / 100]])),
    moodLow: moodMax < -0.3, stuckHigh, stuckZero, nan, rows,
    errors: errors.count,
  }
  days.push(row)
  console.error(`[soak] 第 ${row.day} 天 ${row.date}  msgs=${row.msgs} 节点=${row.nodes} 隧道=${row.tunnels} 贴合=${row.contacts} tick=${row.tickMs.avg}ms(p99 ${row.tickMs.p99}) rss=${row.rssMB}MB 数据=${row.dataMB}MB 快照均=${row.snapAvgKB}KB 睡着=${row.asleepH}h(入睡${row.sleepAt.join('/')}时 醒${row.wakeAt.join('/')}时) 债=${row.debtH}h 整理=${row.sleeps}次 压力均=${row.pressure[0]}/峰=${row.pressure[1]}${stuckHigh.length ? ' 卡峰值:' + stuckHigh.join(',') : ''}${stuckZero.length ? ' 恒零:' + stuckZero.join(',') : ''}${errors.count ? ' 错误=' + errors.count : ''}`)
}

// ---------- 收尾：崩溃恢复 + 汇总 ----------
let restore = null
try {
  brain.watchdog.snapshot()
  const nodes=brain.tunnel.nodes.map(n=>n.id)
  const contacts=JSON.stringify(brain.tunnel.contacts)
  const habits=JSON.stringify(brain.consequence.state())
  const scars=JSON.stringify(brain.tunnel.scars)
  const detours=JSON.stringify(brain.tunnel.detours)
  brain.studio.close()
  brain.store.close()
  const t = hr()
  const fresh = createBrain({ dataRoot: DATA })
  const r = fresh.watchdog.restore()
  restore = {
    ok: r.ok, ms: Math.round((hr() - t) * 10) / 10, skipped: r.skipped,
    sameNodes: fresh.tunnel.nodes.length===nodes.length && fresh.tunnel.nodes.every((n,i)=>n.id===nodes[i]),
    sameContacts: JSON.stringify(fresh.tunnel.contacts) === contacts,
    sameHabits: JSON.stringify(fresh.consequence.state()) === habits,
    sameScars: JSON.stringify(fresh.tunnel.scars) === scars,
    sameDetours: JSON.stringify(fresh.tunnel.detours) === detours,
  }
  fresh.studio.close()
  fresh.store.close()
  if (!r.ok || r.skipped || !restore.sameNodes || !restore.sameContacts || !restore.sameHabits || !restore.sameScars || !restore.sameDetours) {
    noteError('restore',Error('最后一份快照未通过恢复核对'))
  }
} catch (err) { noteError('restore', err); restore = { ok: false, error: String(err).slice(0, 200) } }

const first = days[0], last = days[days.length - 1]
const growth = (k) => (last && first ? last[k] - first[k] : 0)
const everStuckHigh = [...new Set(days.flatMap((x) => x.stuckHigh))]
const everStuckZero = [...new Set(days.flatMap((x) => x.stuckZero))]
// 恒零要看整段时间：某个维度 N 天里每一天都恒零才算「一直没起来过」
const neverMoved = DIMS.filter((k) => days.every((x) => x.emo[k][1] <= 0.001))
const summary = {
  days: DAYS, seed: SEED, inputHash: inputHash.digest('hex'), received: totalReceived, replies, realSeconds: Math.round((hr() - t0Real) / 100) / 10,
  errors,
  emotion: { moodLowDays: days.filter((x) => x.moodLow).length, stuckHighDims: everStuckHigh, stuckHighDays: days.filter((x) => x.stuckHigh.length).length, neverMovedDims: neverMoved, moodRange: [Math.min(...days.map((x) => x.mood[0])), Math.max(...days.map((x) => x.mood[1]))] },
  growthPerDay: {
    dataMB: Math.round(growth('dataMB') / Math.max(1, days.length - 1) * 100) / 100,
    dbMB: Math.round(growth('dbMB') / Math.max(1, days.length - 1) * 100) / 100,
    rssMB: Math.round(growth('rssMB') / Math.max(1, days.length - 1) * 10) / 10,
    nodes: Math.round(growth('nodes') / Math.max(1, days.length - 1)),
  },
  sleeps: { total: days.reduce((s, x) => s + x.sleeps, 0), daysWithNone: days.filter((x) => x.sleeps === 0).length, maxDebtH: Math.max(...days.map((x) => x.debtH)), maxPressure: Math.max(...days.map((x) => x.pressure[1])) },
  tickMsFirst: first && first.tickMs.avg, tickMsLast: last && last.tickMs.avg, tickP99Last: last && last.tickMs.p99,
  panelKBFirst: first && first.panelKB, panelKBLast: last && last.panelKB,
  anyNaN: days.some((x) => x.nan),
  restore,
}
writeFileSync(join(OUT, 'soak-report.json'), JSON.stringify({ summary, days }, null, 2))
console.log(JSON.stringify(summary, null, 2))
console.error(`[soak] 报告：${join(OUT, 'soak-report.json')}`)
if (!KEEP && !argv.includes('--out')) { try { rmSync(OUT, { recursive: true, force: true }) } catch { /* 临时目录，留着也无所谓 */ } }
process.exit(errors.count ? 1 : 0)
