#!/usr/bin/env node
// scripts/refactor-replay.mjs
// 鲢汐重构（情绪系统 / 移除舞台）的离线合成回放。
//
//   --root <dir>  基线模式：从指定仓库副本导入 engine/src/core/brain.js，记录旧版与重构契约的客观差异。
//   不带 --root   新版模式：从当前项目 engine/src/core/brain.js 导入，按重构契约断言；不通过退出码 1。
//
// 约束：
//   - 只用临时数据目录（结束时删除），不碰线上配置、真实数据、panel/engine。
//   - 固定注入 now（虚拟时钟），judged 由脚本模拟，modelEnabled=false / embedMode=off，chatFetch 只计数并抛错。
//   - 旧版按需调用 brain.step()；新版 receive({windowId, eventId, payload, judged}) 直接写入、不调用 step/stage。
//   - 新版尚未实现时本脚本不会伪造通过；断言结果如实打印 / 退出码反映。
//
// 用法见 bench/REFACTOR-REPLAY.md。

import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = resolve(HERE, '..')
const START_NOW = Date.parse('2026-03-02T10:00:00+08:00')

// 离线、确定性的最小配置：不接模型、不加载嵌入、不备份、不自动睡眠、不走写闸审批。
const SAFE_CONFIG = {
  engineEnabled: true,
  feelEnabled: true,
  modelEnabled: false,
  embedMode: 'off',
  backupEnabled: false,
  sleepEnabled: false,
  museEnabled: false,
  speakEnabled: false,
  selfEvolutionEnabled: false,
  workModeEnabled: false,
  writeGate: 'off',
  reviewEnabled: false,
  auditEnabled: false,
  retentionEnabled: false,
  imageEnabled: false,
  searchProvider: 'free',
  timezone: 'Asia/Shanghai',
  quietStart: '23:59',
  quietEnd: '23:59',
}

function parseArgs(argv) {
  const out = { root: null, json: null, strict: false, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--root') {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error('--root 需要一个仓库根目录参数')
      out.root = v
    } else if (a === '--json') {
      const v = argv[++i]
      if (!v || v.startsWith('--')) throw new Error('--json 需要一个输出文件路径')
      out.json = v
    } else if (a === '--strict') out.strict = true
    else if (a === '--help' || a === '-h') out.help = true
    else throw new Error('未知参数：' + a)
  }
  return out
}

const USAGE = `用法：
  node scripts/refactor-replay.mjs --root <原始仓库副本目录>   基线模式（记录旧版客观差异）
  node scripts/refactor-replay.mjs                            新版模式（默认从当前项目引擎导入，执行断言）
可选：
  --json <文件>   把完整报告写成 JSON
  --strict        基线模式下有差异时也退出非零
  --help
`

async function loadEngine(root) {
  const brainFile = join(root, 'engine', 'src', 'core', 'brain.js')
  if (!existsSync(brainFile)) throw new Error('找不到引擎入口：' + brainFile)
  const mod = await import(pathToFileURL(brainFile).href)
  if (typeof mod.createBrain !== 'function') throw new Error('引擎入口没有导出 createBrain：' + brainFile)
  return { mod, brainFile }
}

function makeClock(start = START_NOW) {
  return { now: start, advance(ms) { this.now += ms } }
}

function dimsOf(brain) {
  const d = brain?.emotion?.snapshot?.()?.dims
  return d && typeof d === 'object' ? { ...d } : {}
}

function topDim(dims) {
  const entries = Object.entries(dims).filter(([, v]) => Number.isFinite(Number(v)))
  if (!entries.length) return null
  entries.sort((a, b) => Number(b[1]) - Number(a[1]))
  const [name, v] = entries[0]
  return Number(v) > 0.05 ? { name, value: Number(v) } : null
}

function dimsEqual(a, b, eps = 1e-6) {
  const names = new Set([...Object.keys(a), ...Object.keys(b)])
  for (const n of names) if (Math.abs(Number(a[n] ?? 0) - Number(b[n] ?? 0)) > eps) return false
  return true
}

function briefDims(dims) {
  return Object.fromEntries(
    Object.entries(dims)
      .filter(([, v]) => Number.isFinite(Number(v)) && Math.abs(Number(v)) > 0.001)
      .map(([k, v]) => [k, Number(Number(v).toFixed(4))]),
  )
}

function rawNodes(brain) {
  return Array.isArray(brain?.tunnel?.nodes) ? brain.tunnel.nodes : []
}

function liveNodes(brain) {
  return rawNodes(brain).filter((n) => n && !n.shell)
}

function nodesFor(brain, needle) {
  return liveNodes(brain).filter((n) => typeof n.text === 'string' && n.text.includes(needle))
}

function memoryRecordsFor(brain, needle) {
  let rows = []
  try {
    rows = typeof brain?.memory?.all === 'function'
      ? brain.memory.all()
      : (typeof brain?.memory?.list === 'function' ? brain.memory.list({ limit: 500 }) : [])
  } catch { rows = [] }
  return rows.filter((r) => String(r?.content ?? '').includes(needle))
}

function sessionFor(brain, needle) {
  const r = memoryRecordsFor(brain, needle)[0]
  return r ? (r.session ?? null) : null
}

function readRevision(brain) {
  for (const fn of ['view', 'status']) {
    try {
      const v = typeof brain?.[fn] === 'function' ? brain[fn]() : null
      if (v && v.revision !== undefined && v.revision !== null) return v.revision
    } catch { /* 读不到就继续试下一个 */ }
  }
  return null
}

function asleepOf(brain) {
  try { return !!brain?.clock?.snapshot?.()?.asleep } catch { return null }
}

function tryStep(brain) {
  if (typeof brain?.step !== 'function') return null
  try { return brain.step() } catch { return null }
}

async function withScenario(engine, baseline, mode, name, title, fn) {
  const dataRoot = mkdtempSync(join(tmpdir(), `lianxi-replay-${name}-`))
  mkdirSync(dataRoot, { recursive: true })
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify(SAFE_CONFIG, null, 2))
  const calls = { chat: 0 }
  const brains = []
  const clock = makeClock()

  const ctx = {
    engine,
    baseline,
    mode,
    dataRoot,
    calls,
    clock,
    brains,
    newBrain(root = dataRoot) {
      const b = engine.mod.createBrain({
        dataRoot: root,
        now: () => clock.now,
        chatFetch: async () => { calls.chat++; throw new Error('replay: 禁止外网') },
        chatSleep: async () => { calls.chat++; throw new Error('replay: 禁止外网') },
      })
      brains.push(b)
      return b
    },
  }

  const out = { name, title, checks: [], observations: {} }
  try {
    const r = await fn(ctx)
    if (r) {
      out.checks = r.checks ?? []
      out.observations = r.observations ?? {}
    }
  } catch (err) {
    out.error = String(err?.stack ?? err)
    out.checks.push({ id: 'scenario_ran', ok: false, detail: String(err?.message ?? err) })
  } finally {
    out.checks.push({
      id: 'no_network_calls',
      ok: calls.chat === 0,
      detail: `chatFetch/chatSleep 调用 ${calls.chat} 次（应为 0）`,
    })
    for (const b of brains) {
      try { b?.store?.close?.() } catch { /* 清理失败不覆盖结果 */ }
    }
    rmSync(dataRoot, { recursive: true, force: true })
  }
  return out
}

/** 旧版：receive 后调用 step 才处理舞台；新版：receive 直接提交，不调用 step。 */
async function send(ctx, brain, event) {
  const res = await brain.receive(event)
  if (ctx.baseline) tryStep(brain)
  return res
}

function check(checks, id, ok, detail) {
  checks.push({ id, ok: !!ok, detail })
}

// 1. 连发且情绪相反：第一句记忆必须绑定第一句接收时的情绪，不能等第二句进来后一起读当前情绪。
async function scenarioConsecutiveOpposite(ctx) {
  const clock = ctx.clock
  const brain = ctx.newBrain()
  const t0 = clock.now
  const a = {
    windowId: 'dsh-web', eventId: 'opp-1', payload: '你走吧，我不想理你了',
    judged: { feelings: { 悲: 0.25 }, about: '被推开' },
  }
  const b = {
    windowId: 'dsh-web', eventId: 'opp-2', payload: '对不起，刚才是我话说重了',
    judged: { feelings: { 喜: 0.25, 感激: 0.15 }, about: '被道歉' },
  }
  const resA = await brain.receive(a)
  const dimsA = dimsOf(brain)
  clock.advance(200)
  const resB = await brain.receive(b)
  const dimsB = dimsOf(brain)
  const stepped = []
  if (ctx.baseline) {
    for (let i = 0; i < 2; i++) {
      const item = tryStep(brain)
      if (item) stepped.push(item.payload)
    }
  }
  const topA = topDim(dimsA)
  const topB = topDim(dimsB)
  const nodeA = nodesFor(brain, '你走吧')[0]
  const nodeB = nodesFor(brain, '对不起')[0]
  const checks = []
  check(checks, 'first_memory_binds_receipt_emotion',
    !!(nodeA && topA && nodeA.emotion && nodeA.emotion.name === topA.name),
    `第一句收到时最强情绪=${topA?.name ?? '无'}，记忆里绑定=${nodeA?.emotion?.name ?? '无'}`)
  check(checks, 'second_memory_binds_receipt_emotion',
    !!(nodeB && topB && nodeB.emotion && nodeB.emotion.name === topB.name),
    `第二句收到时最强情绪=${topB?.name ?? '无'}，记忆里绑定=${nodeB?.emotion?.name ?? '无'}`)
  check(checks, 'each_event_written_once',
    nodesFor(brain, '你走吧').length === 1 && nodesFor(brain, '对不起').length === 1,
    `写入计数 第一句=${nodesFor(brain, '你走吧').length} 第二句=${nodesFor(brain, '对不起').length}`)
  check(checks, 'memory_time_uses_injected_now',
    nodeA?.at === t0 && nodeB?.at === t0 + 200,
    `注入 now=${t0}/${t0 + 200}，记忆时间=${nodeA?.at ?? '无'}/${nodeB?.at ?? '无'}`)
  check(checks, 'revision_advances',
    !!(resA && resB && resA.revision !== undefined && resB.revision !== undefined && resA.revision !== resB.revision),
    `第一句 revision=${resA?.revision ?? '无'}，第二句 revision=${resB?.revision ?? '无'}`)
  return {
    checks,
    observations: {
      injectedNow: { first: t0, second: t0 + 200 },
      dimsAfterFirst: briefDims(dimsA),
      dimsAfterSecond: briefDims(dimsB),
      expectedEmotion: { first: topA, second: topB },
      storedEmotion: { first: nodeA?.emotion ?? null, second: nodeB?.emotion ?? null },
      storedAt: { first: nodeA?.at ?? null, second: nodeB?.at ?? null },
      revisions: { first: resA?.revision ?? null, second: resB?.revision ?? null },
      oldSteps: ctx.baseline ? stepped : null,
    },
  }
}

// 2. 从网页切到 QQ：同一个脑实例，跨窗口延续刚才的情绪；不是两份状态。
async function scenarioWebToQQ(ctx) {
  const clock = ctx.clock
  const brain = ctx.newBrain()
  const web = {
    windowId: 'dsh-web', eventId: 'switch-1', payload: '刚才我话说重了',
    judged: { feelings: { 悲: 0.25 }, about: '被说重话' },
  }
  const resW = await send(ctx, brain, web)
  const dimsW = dimsOf(brain)
  clock.advance(30_000)
  const dimsBeforeQQ = dimsOf(brain)
  const qq = {
    windowId: 'qq-private', eventId: 'switch-2', payload: '在吗',
    judged: { feelings: {}, userFeels: {}, about: '', cues: [] },
  }
  const resQ = await send(ctx, brain, qq)
  const dimsQ = dimsOf(brain)
  const checks = []
  check(checks, 'emotion_continues_across_windows',
    Number(dimsQ.悲 ?? 0) > 0.05 && Number(dimsQ.悲 ?? 0) >= Number(dimsW.悲 ?? 0) * 0.5,
    `网页后 悲=${Number(dimsW.悲 ?? 0).toFixed(4)}，切到 QQ 后 悲=${Number(dimsQ.悲 ?? 0).toFixed(4)}`)
  check(checks, 'two_windows_share_one_emotion_state',
    dimsEqual(dimsBeforeQQ, dimsW) && liveNodes(brain).length === 2 && ctx.brains.length === 1,
    `切窗前后情绪一致=${dimsEqual(dimsBeforeQQ, dimsW)}，活节点=${liveNodes(brain).length}，脑实例=${ctx.brains.length}`)
  check(checks, 'both_windows_written_once',
    nodesFor(brain, '刚才我话说重了').length === 1 && nodesFor(brain, '在吗').length === 1,
    `记忆计数 网页=${nodesFor(brain, '刚才我话说重了').length} QQ=${nodesFor(brain, '在吗').length}`)
  check(checks, 'window_ids_preserved',
    sessionFor(brain, '刚才我话说重了') === 'dsh-web' && sessionFor(brain, '在吗') === 'qq-private',
    `记忆 session 网页=${sessionFor(brain, '刚才我话说重了')} QQ=${sessionFor(brain, '在吗')}`)
  check(checks, 'revision_advances_across_windows',
    !!(resW && resQ && resW.revision !== undefined && resQ.revision !== undefined && resW.revision !== resQ.revision),
    `网页 revision=${resW?.revision ?? '无'}，QQ revision=${resQ?.revision ?? '无'}`)
  return {
    checks,
    observations: {
      dimsAfterWeb: briefDims(dimsW),
      dimsBeforeQQ: briefDims(dimsBeforeQQ),
      dimsAfterQQ: briefDims(dimsQ),
      sessions: { web: sessionFor(brain, '刚才我话说重了'), qq: sessionFor(brain, '在吗') },
      revisions: { web: resW?.revision ?? null, qq: resQ?.revision ?? null },
    },
  }
}

// 3. 不同窗口：共享同一个脑状态，但每段经历按自己的 windowId 落库，互不覆盖。
async function scenarioDifferentWindows(ctx) {
  const clock = ctx.clock
  const brain = ctx.newBrain()
  const web = {
    windowId: 'dsh-web', eventId: 'win-1', payload: '明天我偷偷去看展',
    judged: { feelings: { 悲: 0.1 }, about: '明天的展' },
  }
  const resW = await send(ctx, brain, web)
  clock.advance(1000)
  const group = {
    windowId: 'qq-group', eventId: 'win-2', payload: '刚才聊了什么？',
    judged: { feelings: {}, userFeels: {}, about: '', cues: [] },
  }
  const resG = await send(ctx, brain, group)
  const dimsAfter = dimsOf(brain)
  const checks = []
  check(checks, 'web_memory_survives_group_window',
    nodesFor(brain, '明天我偷偷去看展').length === 1,
    `网页记忆计数=${nodesFor(brain, '明天我偷偷去看展').length}`)
  check(checks, 'group_window_written_once',
    nodesFor(brain, '刚才聊了什么？').length === 1,
    `群窗口记忆计数=${nodesFor(brain, '刚才聊了什么？').length}`)
  check(checks, 'per_window_sessions',
    sessionFor(brain, '明天我偷偷去看展') === 'dsh-web' &&
      sessionFor(brain, '刚才聊了什么？') === 'qq-group',
    `session 网页=${sessionFor(brain, '明天我偷偷去看展')} 群=${sessionFor(brain, '刚才聊了什么？')}`)
  check(checks, 'shared_state_single_brain',
    liveNodes(brain).length === 2 && Number(dimsAfter.悲 ?? 0) > 0.01,
    `活节点数=${liveNodes(brain).length}，网页带来的悲仍保留=${Number(dimsAfter.悲 ?? 0).toFixed(4)}`)
  check(checks, 'revision_advances_across_windows',
    !!(resW && resG && resW.revision !== undefined && resG.revision !== undefined && resW.revision !== resG.revision),
    `网页 revision=${resW?.revision ?? '无'}，群窗口 revision=${resG?.revision ?? '无'}`)
  return {
    checks,
    observations: {
      dimsAfter: briefDims(dimsAfter),
      sessions: {
        web: sessionFor(brain, '明天我偷偷去看展'),
        group: sessionFor(brain, '刚才聊了什么？'),
      },
      liveNodeCount: liveNodes(brain).length,
      revisions: { web: resW?.revision ?? null, group: resG?.revision ?? null },
    },
  }
}

// 4. 自动化不干扰：不进情绪、不写记忆、不把睡着的她叫醒；之后真人消息照常生效。
async function scenarioAutomation(ctx) {
  const clock = ctx.clock
  const brain = ctx.newBrain()
  let slept = null
  if (typeof brain.forceAsleep === 'function') {
    brain.forceAsleep()
    slept = asleepOf(brain)
  } else if (typeof brain.goToSleep === 'function') {
    await brain.goToSleep()
    slept = asleepOf(brain)
  }
  const dimsBefore = dimsOf(brain)
  const liveBefore = liveNodes(brain).length
  const memBefore = typeof brain.memory?.count === 'function' ? brain.memory.count() : null
  const revBefore = readRevision(brain)
  const auto = {
    windowId: 'scheduler', eventId: 'auto-1', payload: '定时任务：检查日志',
    source: 'automation', judged: { feelings: { 悲: 0.25 }, about: '定时任务' },
  }
  const resAuto = await brain.receive(auto)
  const autoStep = ctx.baseline ? tryStep(brain) : null
  const dimsAfter = dimsOf(brain)
  const liveAfter = liveNodes(brain).length
  const memAfter = typeof brain.memory?.count === 'function' ? brain.memory.count() : null
  const revAfter = readRevision(brain)
  const asleepAfter = asleepOf(brain)

  clock.advance(1000)
  const human = {
    windowId: 'dsh-web', eventId: 'auto-2', payload: '你在吗',
    judged: { feelings: { 喜: 0.2 }, about: '被问候' },
  }
  const resHuman = await send(ctx, brain, human)
  const dimsHuman = dimsOf(brain)
  const checks = []
  check(checks, 'automation_no_emotion_change',
    dimsEqual(dimsBefore, dimsAfter),
    `自动化前后情绪是否相同=${dimsEqual(dimsBefore, dimsAfter)}`)
  check(checks, 'automation_no_memory_write',
    nodesFor(brain, '定时任务：检查日志').length === 0 &&
      liveBefore === liveAfter && (memBefore === null || memBefore === memAfter),
    `自动化节点=${nodesFor(brain, '定时任务：检查日志').length} 活节点 ${liveBefore}→${liveAfter} 记忆 ${memBefore}→${memAfter}`)
  check(checks, 'automation_does_not_wake',
    slept === true && asleepAfter === true,
    `自动化前睡着=${slept} 自动化后睡着=${asleepAfter}`)
  check(checks, 'automation_revision_unchanged',
    revBefore !== null && revAfter === revBefore,
    `自动化前 revision=${revBefore ?? '无'} 自动化后 revision=${revAfter ?? '无'}`)
  check(checks, 'human_still_works_after_automation',
    nodesFor(brain, '你在吗').length === 1 && !dimsEqual(dimsAfter, dimsHuman),
    `真人节点=${nodesFor(brain, '你在吗').length} 情绪变化=${!dimsEqual(dimsAfter, dimsHuman)}`)
  return {
    checks,
    observations: {
      dimsBefore: briefDims(dimsBefore),
      dimsAfterAutomation: briefDims(dimsAfter),
      dimsAfterHuman: briefDims(dimsHuman),
      counts: { liveBefore, liveAfter, memBefore, memAfter, autoNodes: nodesFor(brain, '定时任务：检查日志').length },
      asleep: { before: slept, after: asleepAfter },
      revisions: { before: revBefore, after: revAfter, human: resHuman?.revision ?? null },
      automationResult: resAuto ?? null,
      oldStepReturned: autoStep ? (autoStep.payload ?? autoStep.source ?? 'item') : null,
    },
  }
}

// 5. 重复投递：同一 eventId 重放不重复写记忆、不二次增益情绪，返回同一结果/revision。
async function scenarioDuplicate(ctx) {
  const clock = ctx.clock
  const brain = ctx.newBrain()
  const ev = {
    windowId: 'dsh-web', eventId: 'dup-1', payload: '重复投递的这句话',
    judged: { feelings: { 悲: 0.25 }, about: '重复测试' },
  }
  const res1 = await send(ctx, brain, ev)
  const dims1 = dimsOf(brain)
  const rev1 = readRevision(brain)
  const nodes1 = nodesFor(brain, '重复投递的这句话').length
  const records1 = memoryRecordsFor(brain, '重复投递的这句话').length
  clock.advance(100)
  const res2 = await send(ctx, brain, ev)
  const dims2 = dimsOf(brain)
  const rev2 = readRevision(brain)
  const nodes2 = nodesFor(brain, '重复投递的这句话').length
  const records2 = memoryRecordsFor(brain, '重复投递的这句话').length
  const checks = []
  check(checks, 'duplicate_single_memory',
    nodes2 === 1 && records2 === 1,
    `节点 1→${nodes2}，记忆记录 1→${records2}`)
  check(checks, 'duplicate_no_extra_emotion',
    dimsEqual(dims1, dims2),
    `第一次后=${JSON.stringify(briefDims(dims1))} 重复后=${JSON.stringify(briefDims(dims2))}`)
  check(checks, 'duplicate_reuses_result_revision',
    !!(res1 && res2 && res1.revision !== undefined && res2.revision !== undefined && res1.revision === res2.revision),
    `第一次 revision=${res1?.revision ?? '无'}，重复 revision=${res2?.revision ?? '无'}`)
  check(checks, 'duplicate_view_revision_unchanged',
    rev1 !== null && rev2 === rev1,
    `第一次 view/status revision=${rev1 ?? '无'}，重复后=${rev2 ?? '无'}`)
  return {
    checks,
    observations: {
      nodes: { afterFirst: nodes1, afterDuplicate: nodes2 },
      memoryRecords: { afterFirst: records1, afterDuplicate: records2 },
      dims: { afterFirst: briefDims(dims1), afterDuplicate: briefDims(dims2) },
      revisions: {
        resultFirst: res1?.revision ?? null,
        resultDuplicate: res2?.revision ?? null,
        viewFirst: rev1,
        viewDuplicate: rev2,
      },
    },
  }
}

// 6. 睡眠唤醒：睡着时收到真人消息会醒来，并照常产生感受与记忆。
async function scenarioSleepWake(ctx) {
  const clock = ctx.clock
  const brain = ctx.newBrain()
  let slept = null
  if (typeof brain.forceAsleep === 'function') {
    brain.forceAsleep()
    slept = asleepOf(brain)
  } else if (typeof brain.goToSleep === 'function') {
    await brain.goToSleep()
    slept = asleepOf(brain)
  }
  clock.advance(5 * 60 * 1000)
  const ev = {
    windowId: 'dsh-web', eventId: 'wake-1', payload: '醒醒，我回来了',
    judged: { feelings: { 喜: 0.25 }, about: '被叫醒' },
  }
  const res = await send(ctx, brain, ev)
  const asleepAfter = asleepOf(brain)
  const dimsAfter = dimsOf(brain)
  const checks = []
  check(checks, 'asleep_before_message', slept === true, `消息前 asleep=${slept}`)
  check(checks, 'woken_by_human_message',
    asleepAfter === false,
    `消息后 asleep=${asleepAfter}`)
  check(checks, 'memory_written_after_wake',
    nodesFor(brain, '醒醒，我回来了').length === 1,
    `节点计数=${nodesFor(brain, '醒醒，我回来了').length}`)
  check(checks, 'emotion_applied_after_wake',
    Number(dimsAfter.喜 ?? 0) > 0.05,
    `喜=${Number(dimsAfter.喜 ?? 0).toFixed(4)}`)
  check(checks, 'revision_present',
    res && res.revision !== undefined && res.revision !== null,
    `revision=${res?.revision ?? '无'}`)
  return {
    checks,
    observations: {
      asleep: { before: slept, after: asleepAfter },
      dimsAfter: briefDims(dimsAfter),
      nodes: nodesFor(brain, '醒醒，我回来了').length,
      revision: res?.revision ?? null,
    },
  }
}

// 7. 重启：快照 + sqlite 恢复情绪与记忆；新 version 的 revision 也要连续。
async function scenarioRestart(ctx) {
  const clock = ctx.clock
  const brainA = ctx.newBrain()
  const ev1 = {
    windowId: 'dsh-web', eventId: 'restart-1', payload: '重启前记住的事',
    judged: { feelings: { 悲: 0.25 }, about: '重启前的事' },
  }
  const res1 = await send(ctx, brainA, ev1)
  const rev1 = res1?.revision ?? readRevision(brainA)
  const dimsBeforeSnap = dimsOf(brainA)
  const countBefore = nodesFor(brainA, '重启前记住的事').length
  let snap = null
  try { snap = brainA.watchdog?.snapshot?.() ?? null } catch (err) { snap = null; ctx.snapErr = String(err?.message ?? err) }

  const brainB = ctx.newBrain()
  let restoreRes = null
  try { restoreRes = brainB.watchdog?.restore?.() ?? null } catch (err) { restoreRes = { ok: false, reason: String(err?.message ?? err) } }
  const dimsAfterRestore = dimsOf(brainB)
  const nodeAfter = nodesFor(brainB, '重启前记住的事')[0]
  const countAfterRestore = nodesFor(brainB, '重启前记住的事').length
  const revRestored = readRevision(brainB)

  clock.advance(5 * 60 * 1000)
  const ev2 = {
    windowId: 'qq-private', eventId: 'restart-2', payload: '重启后继续',
    judged: { feelings: { 喜: 0.15 }, about: '重启后再见' },
  }
  const res2 = await send(ctx, brainB, ev2)
  const nodeNew = nodesFor(brainB, '重启后继续')[0]
  const checks = []
  check(checks, 'snapshot_written', !!snap, `快照=${snap ?? '无'}`)
  check(checks, 'restore_ok', restoreRes?.ok === true, `restore=${JSON.stringify(restoreRes)}`)
  check(checks, 'memory_persists_across_restart',
    countBefore === 1 && countAfterRestore === 1 && !!nodeAfter,
    `重启前=${countBefore}，恢复后=${countAfterRestore}`)
  check(checks, 'emotion_restored',
    dimsEqual(dimsBeforeSnap, dimsAfterRestore),
    `快照前=${JSON.stringify(briefDims(dimsBeforeSnap))} 恢复后=${JSON.stringify(briefDims(dimsAfterRestore))}`)
  check(checks, 'revision_restored',
    rev1 !== null && revRestored !== null && revRestored === rev1,
    `重启前 revision=${rev1 ?? '无'}，恢复后 revision=${revRestored ?? '无'}`)
  check(checks, 'revision_continues_after_restart',
    !!(res1 && res2 && res1.revision !== undefined && res2.revision !== undefined && res2.revision !== res1.revision),
    `重启前 revision=${res1?.revision ?? '无'}，重启后新消息 revision=${res2?.revision ?? '无'}`)
  check(checks, 'new_memory_after_restart',
    !!nodeNew,
    `重启后新节点=${nodeNew ? '有' : '无'}`)
  return {
    checks,
    observations: {
      snapshot: snap,
      restore: restoreRes,
      dims: { beforeSnapshot: briefDims(dimsBeforeSnap), afterRestore: briefDims(dimsAfterRestore) },
      nodes: { before: countBefore, afterRestore: countAfterRestore, newAfterRestart: !!nodeNew },
      revisions: {
        before: res1?.revision ?? null,
        restoredView: revRestored,
        afterRestartResult: res2?.revision ?? null,
      },
    },
  }
}

const SCENARIOS = [
  ['consecutive-opposite', '连发且情绪相反', scenarioConsecutiveOpposite],
  ['web-to-qq', '网页切到 QQ 同一脑情绪延续', scenarioWebToQQ],
  ['different-windows', '不同窗口', scenarioDifferentWindows],
  ['automation', '自动化不干扰', scenarioAutomation],
  ['duplicate', '重复投递', scenarioDuplicate],
  ['sleep-wake', '睡眠唤醒', scenarioSleepWake],
  ['restart', '重启', scenarioRestart],
]

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(USAGE.trim()); return 0 }
  const baseline = args.root !== null
  const root = baseline ? resolve(args.root) : PROJECT_ROOT
  const mode = baseline ? 'baseline' : 'new'
  let engine
  try {
    engine = await loadEngine(root)
  } catch (err) {
    console.error(err?.message ?? err)
    return 2
  }

  const report = {
    mode,
    enginePath: engine.brainFile,
    startNow: START_NOW,
    baselineRoot: baseline ? root : null,
    scenarios: [],
  }
  console.log(`鲢汐重构合成回放 · ${mode} · ${engine.brainFile}`)
  console.log(`注入时钟基准=${new Date(START_NOW).toISOString()}；离线：不调用模型/外网；数据目录=临时目录`)

  for (const [name, title, fn] of SCENARIOS) {
    const result = await withScenario(engine, baseline, mode, name, title, fn)
    report.scenarios.push(result)
    const diffs = result.checks.filter((c) => !c.ok)
    const mark = result.error ? 'ERROR' : (diffs.length ? 'DIFF' : 'PASS')
    console.log(`\n[${mark}] ${name} — ${title}`)
    if (result.error) console.log('  error: ' + result.error.split('\n')[0])
    for (const c of result.checks) {
      console.log(`  ${c.ok ? 'PASS' : 'DIFF'} ${c.id}${c.detail ? ' — ' + c.detail : ''}`)
    }
    if (result.observations && Object.keys(result.observations).length) {
      console.log('  observations: ' + JSON.stringify(result.observations))
    }
  }

  const pass = report.scenarios.reduce((n, s) => n + s.checks.filter((c) => c.ok).length, 0)
  const fail = report.scenarios.reduce((n, s) => n + s.checks.filter((c) => !c.ok).length, 0)
  const errors = report.scenarios.filter((s) => s.error).length
  console.log(`\n汇总：${report.scenarios.length} 个场景，${pass} 项契约断言通过，${fail} 项有差异/失败，${errors} 个场景报错。`)
  if (baseline) console.log('基线模式：以上为旧版与重构契约的客观差异记录；--strict 时差异会以非零退出。')
  else console.log(fail === 0 && errors === 0 ? '新版断言全部通过。' : '新版断言未全部通过（退出码 1）。')

  if (args.json) {
    writeFileSync(resolve(args.json), JSON.stringify(report, null, 2) + '\n')
    console.log(`报告已写入：${resolve(args.json)}`)
  }

  if (errors > 0) return 1
  if (baseline) return args.strict && fail > 0 ? 1 : 0
  return fail > 0 ? 1 : 0
}

main().then((code) => { process.exitCode = code }).catch((err) => {
  console.error(err?.stack ?? err)
  process.exitCode = 1
})
