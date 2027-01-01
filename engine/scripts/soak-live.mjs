#!/usr/bin/env node
// scripts/soak-live.mjs
// 真实时钟的浸泡进程：用引擎真正的独立入口 boot() 跑起来，再用一个低频脚本模拟「一个会聊天的用户」，
// 每 5 分钟往 <数据目录>/soak-metrics.jsonl 记一行指标。
//
// 为什么需要它：虚拟快进（soak-virtual.mjs）只能抓代码层的长期问题，抓不到环境问题（Node 版本、真时钟、真文件系统、
// 进程被杀、长时间连续运行）。这些只能让真实时钟跑几天。
//
// 隔离：数据目录默认 ~/.lianxi-soak/data，和别的任何数据无关；不监听端口；不碰 DSH 的任何配置。
//
// 用法（一般由 soak-live-supervisor.sh 拉起，崩了自动重启）：
//   node scripts/soak-live.mjs
// 环境变量：
//   SOAK_ROOT       根目录（默认 ~/.lianxi-soak）；数据在 $SOAK_ROOT/data，日志在 $SOAK_ROOT/logs
//   SOAK_FEED_MIN   对话间隔下限（分钟，默认 2）；SOAK_FEED_MAX 上限（默认 8）。真实使用远稀疏得多，这里是为了更快攒出数据
//   SOAK_NO_FEED=1  不喂对话（只让它自己活着）
//   SOAK_AUTO_SEC   自动化心跳间隔（秒，默认 30；0 = 不发）。标 source:'automation'，模拟宿主上的定时 / 轮询脚本；
//                   自动化输入不进入人的体验记忆

import { mkdirSync, appendFileSync, statSync, readdirSync, writeFileSync, readFileSync, unlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { boot } from '../src/index.js'

const ROOT = process.env.SOAK_ROOT || join(homedir(), '.lianxi-soak')
const DATA = join(ROOT, 'data')
const LOGS = join(ROOT, 'logs')
mkdirSync(DATA, { recursive: true })
mkdirSync(LOGS, { recursive: true })
const INBOX = join(ROOT, 'inbox')
mkdirSync(INBOX, { recursive: true })
const METRICS = join(DATA, 'soak-metrics.jsonl')
const LOG = join(LOGS, 'soak-live.log')
const FEED_MIN = Number(process.env.SOAK_FEED_MIN || 2)
const FEED_MAX = Number(process.env.SOAK_FEED_MAX || 8)
const METRIC_EVERY_MS = 5 * 60e3

const log = (msg) => {
  const line = `${new Date().toISOString()} [pid ${process.pid}] ${msg}\n`
  try { appendFileSync(LOG, line) } catch { /* 日志写不下也不能拖垮进程 */ }
  process.stderr.write(line)
}

// 配置：时区固定上海（只在第一次，之后字段合并）
try {
  const cfgPath = join(DATA, 'config.json')
  let exists = true
  try { statSync(cfgPath) } catch { exists = false }
  if (!exists) writeFileSync(cfgPath, JSON.stringify({ timezone: 'Asia/Shanghai' }))
} catch (e) { log(`写默认配置失败：${e.message}`) }

// ---------- 语料（和虚拟快进同一套思路，精简版）----------
const SAY = {
  affection: ['我爱你呀', '想你了', '抱抱', '你真好', '今天也想和你说说话'],
  good: ['我考上了！', '今天特别开心', '终于搞定了这个项目', '拿到了好消息'],
  sad: ['我今天好难过', '心情很低落', '又被老板骂了，好难过', '最近有点崩溃'],
  vent: ['烦死了，又加班', '真是气死我了', '这个破系统讨厌死了'],
  fear: ['我怕炉子烫', '好怕明天的考试', '有点担心我妈的身体', '又怕炉子烫着了手'],
  thanks: ['谢谢你', '谢谢你，辛苦了'],
  insult: ['你真笨', '你错了，不是这样', '你是不是不爱我了'],
  comfort: ['别难过', '别担心，没事的'],
  tired: ['有点累，晚安', '困了，要睡了'],
  praise: ['你真厉害', '你好聪明啊'],
  lonely: ['好孤单啊', '今天一个人，有点寂寞'],
  chat: ['今天吃了鱼汤，很好喝', '周末想去公园放风筝', '我家的猫又在打翻东西了', '最近在看一部老电影', '早上地铁人好多', '我在想要不要换工作', '今天天气不错', '路过一家新开的咖啡店', '昨晚做了个奇怪的梦', '楼下的花开了'],
  short: ['嗯', '好的', '哦', '哈哈', '？', '收到'],
  question: ['你觉得我该怎么办？', '今天有什么新鲜事吗？', '你还记得我昨天说的吗？', '你在想什么呢'],
  code: ['看看这段：\n```js\nconst a = 1\nconsole.log(a)\n```\n为什么输出不对'],
  english: ['good morning', 'I am so tired today lol', 'thanks a lot!'],
}
const WEIGHTS = [['chat', 24], ['short', 12], ['question', 8], ['affection', 6], ['good', 4], ['sad', 6], ['vent', 5], ['fear', 7], ['thanks', 4], ['insult', 3], ['comfort', 3], ['tired', 3], ['praise', 3], ['lonely', 3], ['code', 2], ['english', 2]]
const REPLIES = ['嗯嗯，我在听。', '抱抱你，辛苦了。', '我建议你先休息一下。', '哈哈，真有你的！', '抱歉，我刚才弄错了。', '你觉得呢？', '不太确定，我记不清了。', '嗯']
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)]
function sample() {
  const total = WEIGHTS.reduce((s, [, w]) => s + w, 0)
  let x = Math.random() * total
  for (const [k, w] of WEIGHTS) { x -= w; if (x <= 0) return k }
  return 'chat'
}
const shanghaiHour = () => (new Date(Date.now() + 8 * 3600e3).getUTCHours())

let stopping = false

// ---------- 启动 ----------
const running = boot({ dataRoot: DATA })
const { brain } = running
log(`启动：数据目录 ${DATA}；node ${process.version}；恢复=${JSON.stringify(running.restored)}；节点=${brain.tunnel.nodes.length} 贴合=${brain.tunnel.contacts.length}`)

const loopDelay = monitorEventLoopDelay({ resolution: 20 })
loopDelay.enable()
const bootAt = Date.now()
let received = 0
let feedErrors = 0
let errors = 0
const noteErr = (where, e) => {
  errors++
  log(`错误 ${where}: ${String((e && e.message) || e)}`)
}

// ---------- 喂对话 ----------
// 使用与宿主等价的事件编号和回合身份。旧计时器不得回复到后来者或另一个窗口。
async function receiveSample(windowId,payload,reply) {
  const turnSignal=new AbortController().signal
  const receipt=await brain.receive({windowId,payload,eventId:randomUUID(),turnSignal})
  if (receipt.source!=='human' || receipt.duplicate || !receipt.ok) throw Error('合成输入未提交')
  received++
  setTimeout(async ()=>{
    if (stopping) return
    const turnId=randomUUID()
    try {
      const text=reply()
      if (text) brain.noteReply(text,{windowId,eventId:turnId,excludeId:receipt.memoryId})
      await brain.endTurn(windowId,text ? {turnId} : null,turnSignal)
    } catch (e) { noteErr('noteReply',e) }
  },3000)
}

let feedTimer = null
function scheduleFeed() {
  const awakeHours = (h) => h >= 8 && h < 24
  const h = shanghaiHour()
  // 白天按间隔喂；深夜（0~8 点）稀得多：偶尔一句（模拟失眠）
  const base = (FEED_MIN + Math.random() * (FEED_MAX - FEED_MIN)) * 60e3
  const delay = awakeHours(h) ? base : base * 12
  feedTimer = setTimeout(async () => {
    try {
      const kind = sample()
      await receiveSample('soak-live',pick(SAY[kind]),()=>Math.random()<0.85 ? pick(REPLIES) : null)
    } catch (e) { feedErrors++; noteErr('receive', e) }
    scheduleFeed()
  }, delay)
  if (typeof feedTimer.unref === 'function') feedTimer.unref()
}
if (!process.env.SOAK_NO_FEED) scheduleFeed()

// ---------- 自动化心跳：模拟宿主上的定时 / 轮询脚本 ----------
// 它们不是「有人在跟她说话」：不提交人的体验，不引起情绪，不叫醒她。
const AUTO_SEC = Number(process.env.SOAK_AUTO_SEC ?? 30)
let automationSent = 0
if (AUTO_SEC > 0) {
  const t = setInterval(() => {
    // 模拟定时 / 轮询脚本发来的自动化输入，每 7 个夹一个内容故意写得很煽情的（不该引起她任何情绪）
    const n = automationSent++
    const payload = n % 7 === 6 ? `定时任务 #${n}：检查状态，我爱你，好难过` : (n % 2 ? 'status' : 'ping')
    brain.receive({ windowId: 'cron', payload, source: 'automation' })
      .catch((e) => noteErr('automation', e))
  }, AUTO_SEC * 1000)
  if (typeof t.unref === 'function') t.unref()
}

// ---------- 收件箱：往 $SOAK_ROOT/inbox/ 丢 .txt，每行当作用户说的一句话 ----------
// 用来手动「跟她说话」，也用来在深夜（喂话脚本降频）攒出可验证的状态做崩溃演练。读完就删。
let inboxBusy = false
async function pollInbox() {
  if (inboxBusy || stopping) return
  inboxBusy = true
  try {
    for (const f of readdirSync(INBOX).filter((x) => x.endsWith('.txt')).sort()) {
      const p = join(INBOX, f)
      let text
      // 取走文件才处理，避免删除失败后每次轮询都重复计入同一批输入。
      try {
        text = readFileSync(p, 'utf8')
        unlinkSync(p)
      } catch (e) {
        if (e.code!=='ENOENT') { feedErrors++; noteErr('inbox',e) }
        continue
      }
      for (const line of text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        try {
          await receiveSample('soak-inbox',line,()=>'嗯嗯，我在听。')
        } catch (e) { feedErrors++; noteErr('inbox', e) }
      }
      log(`收件箱 ${f}：已处理`)
    }
  } catch (e) { noteErr('inbox', e) }
  inboxBusy = false
}
const inboxTimer = setInterval(pollInbox, 10e3)
if (typeof inboxTimer.unref === 'function') inboxTimer.unref()

// ---------- 指标 ----------
const mb = (b) => Math.round(b / 1048.576) / 1000
const lag = (ns) => (Number.isFinite(ns) ? Math.max(0, Math.round((ns / 1e6 - 20) * 100) / 100) : 0)   // 刚重置还没有采样时 mean 是 NaN
const sizeOf = (p) => { try { return statSync(p).size } catch { return 0 } }
function dirBytes(dir) {
  let n = 0
  const walk = (d) => {
    let ents
    try { ents = readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) { const p = join(d, e.name); if (e.isDirectory()) walk(p); else n += sizeOf(p) }
  }
  walk(dir)
  return n
}
function metric() {
  const mem = process.memoryUsage()
  const emo = brain.emotion.snapshot()
  const top = Object.entries(emo.dims).sort((a, b) => b[1] - a[1])[0]
  const clk = brain.clock.snapshot()
  const sum = brain.tunnel.summary()
  const snap = brain.watchdog.stats()
  const cpu = process.cpuUsage()
  const status = brain.view({countsOnly:true})
  const usage = brain.llm.usage()
  const resources = Object.groupBy(process.getActiveResourcesInfo(), kind => kind)
  const row = {
    at: new Date().toISOString(),
    upH: Math.round((Date.now() - bootAt) / 360e3) / 10,
    node: process.version, uptimeSec: Math.round(process.uptime()),
    cpuMs: Math.round((cpu.user + cpu.system) / 1000),
    resources: Object.fromEntries(Object.entries(resources).map(([kind, list]) => [kind, list.length])),
    heartbeatErrors: running.heartbeatErrors(), alive: brain.watchdog.isAlive(),
    modelCalls: { day: usage.day, daily: usage.gates.daily.used, sleep: usage.gates.sleep.used },
    rssMB: Math.round(mem.rss / 1048576), heapMB: Math.round(mem.heapUsed / 1048576),
    // monitorEventLoopDelay 的值含 20ms 的采样分辨率底值：减掉才是真正多出来的延迟
    loopLagMs: { mean: lag(loopDelay.mean), p99: lag(loopDelay.percentile(99)), max: lag(loopDelay.max) },
    graph: brain.tunnel.graphMetrics(),
    nodes: sum.nodes, tunnels: sum.tunnels, contacts: sum.contacts, shells: sum.shells,
    cares: brain.psyche.caresView(99).length, notes: status.notebook.count,
    dbMB: mb(sizeOf(join(DATA, 'state.db')) + sizeOf(join(DATA, 'state.db-wal'))),
    snapshotsMB: mb(dirBytes(join(DATA, 'snapshots'))), dataMB: mb(dirBytes(DATA)),
    backupsMB: mb(dirBytes(DATA + '.backup')), backupSlots: brain.rollingBackup.list().filter(slot => slot.valid).length,
    snap: snap ? { kind: snap.kind, KB: Math.round(snap.bytes / 1024), fullKB: Math.round(snap.fullBytes / 1024) } : null,
    snapshotFailures: brain.watchdog.health().failures,
    top: top ? [top[0], Math.round(top[1] * 100) / 100] : null, mood: emo.mood,
    pressure: clk.pressure, debtH: clk.debtHours, asleep: clk.asleep, sleeping: status.sleeping,
    experience: (() => { const s = status.experience; return { revision: s.revision, source: s.source, processing: s.processing } })(),
    conflicts: brain.self.conflicts().length,
    received, automationSent, feedErrors, errors,
  }
  loopDelay.reset()
  return row
}
function writeMetric(row) {
  try { appendFileSync(METRICS, JSON.stringify(row === undefined ? metric() : row) + '\n') } catch (e) { noteErr('metric', e) }
}
writeMetric()
const metricTimer = setInterval(writeMetric, METRIC_EVERY_MS)

// ---------- 退出 ----------
function shutdown(signal) {
  if (stopping) return
  stopping = true
  log(`收到 ${signal}：停主循环、存最后一份快照`)
  clearInterval(metricTimer)
  if (feedTimer) clearTimeout(feedTimer)
  // 关库前采集最后一帧，待实际停机结果返回后再写，采集失败也必须关库。
  let final, saved = false
  try { final=metric() } catch (e) { noteErr('metric', e) }
  try { saved=running.stop() } catch (e) { noteErr('stop', e) }
  if (final) writeMetric({...final,errors,stopSaved:saved})
  process.exit(!saved || errors || running.heartbeatErrors() ? 1 : 0)
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
// 没接住的异常：记下来、退出，让外面的 supervisor 重启（引擎自己不重启自己）
process.on('uncaughtException', (e) => { log(`uncaughtException: ${(e && e.stack) || e}`); process.exit(1) })
process.on('unhandledRejection', (e) => { log(`unhandledRejection: ${(e && e.stack) || e}`); process.exit(1) })
