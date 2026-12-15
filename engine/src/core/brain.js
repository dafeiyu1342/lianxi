// src/core/brain.js
// 单实例大脑 —— 把所有能力串成一个实例（集成版）。
//
// 链路：窗口消息 → 事件总线 → 舞台（注意力）→ 情绪反应 → 记忆写入（过写闸+审计）→ 内循环
// 一个进程、一个 brain，所有窗口共享同一份状态。

import { join } from 'node:path'
import { loadConfig } from './config.js'
import { openStore, getMeta, setMeta } from './store.js'
import { getOrCreateAuditSecret, getSecret, setSecret, secretState as readSecretState } from './credentials.js'
import { paint as paintTool, search as searchTool, normalizeProtocol, DASHSCOPE_BASE } from './tools.js'
import { createBus } from '../bus/bus.js'
import { createStage, normalizeSource } from '../stage/stage.js'
import { createMemory } from '../memory/memory.js'
import { createTunnel } from '../memory/tunnel.js'
import { createNotebook } from '../memory/notebook.js'
import { createPaintings } from '../memory/paintings.js'
import { createLearn } from '../memory/learn.js'
import { createEmbedder } from '../memory/embed.js'
import { createCognition } from '../cognition.js'
import { createCause } from '../memory/cause.js'
import { createConsequence } from '../memory/consequence.js'
import { createAudit } from '../governance/audit.js'
import { createReview } from '../governance/review.js'
import { checkWrite } from '../governance/write-gate.js'
import { createEmotion, AROUSAL, AFFECT, RUMINATE, BODY, HOLD, MAX_DELTA, REEVOKE_BRAKE } from '../emotion/emotion.js'
import { createSelf, FORESEE } from '../self/self.js'
import { createRecall } from '../memory/recall.js'
import { reconsolidate, settleIfLight } from '../memory/reconsolidate.js'
import { createPsyche, coreAffect } from '../emotion/psyche.js'
import { createVoice } from '../emotion/voice.js'
import { appraiseText, normalizeJudged } from '../emotion/appraise.js'
import { tokenize, similarity } from '../memory/tokens.js'
import { createNeurochem } from '../emotion/neurochem.js'
import { createLoop } from '../loop/loop.js'
import { BORED } from '../loop/boredom.js'
import { createSleep } from '../loop/sleep.js'
import { createSleepLlm, createSleepReframe } from '../loop/sleep-llm.js'
import { createClock } from './clock.js'
import { createLLM } from './llm.js'
import { createModel } from './model.js'
import { createJudge } from '../emotion/judge.js'
import { createWatchdog } from './watchdog.js'
import { createRetention } from './retention.js'
import { migrate, SCHEMA_VERSION } from './version.js'
import { dayKey } from './day.js'
import { createSerial } from './serial.js'
import { createWillpower } from './willpower.js'
import { createRollingBackup } from './rolling-backup.js'

// 图片消息（宿主/QQ 把图片转成文字描述放进 payload）：这类经历算「看到的」，巩固后去腹侧视觉区
const IMAGE_TEXT = /\[图片(?:内容)?[：:]|\[图片\]/
function isImagePayload(text) {
  return IMAGE_TEXT.test(String(text || ''))
}

export function createBrain({ dataRoot, chatFetch = undefined, chatSleep = undefined, now = Date.now, embedLoad = undefined } = {}) {
  const config = loadConfig(dataRoot)
  const root = dataRoot || process.env.LIANXI_DATA_ROOT || `${process.env.HOME}/.lianxi-engine`
  const store = openStore(root)

  // 单写者串行链（规格 v1.3 Q3）：receive / tickAll 两个入口排进同一条链，
  // 保证同一时刻只有一个在写状态/库。见 serial.js。
  const serial = createSerial()

  // 意志力（规格 v1.3 §3.4 铁律①）：否决权的每日配额，落库不清零。
  const willpower = createWillpower({ limit: config.willpowerLimit, store, timezone: config.timezone })

  // 三格滚动全量备份（规格 v1.3 Q4）：整个 dataRoot 每 12h 备份一次，三个槽位滚动。
  const rollingBackup = createRollingBackup({
    dataRoot: root,
    slots: config.backupSlots,
    checkpoint: () => { try { store.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* 不阻断备份 */ } },
  })
  let lastBackupAt = Date.now()   // 上次全量备份的时刻（ms）；初始 = 启动时刻，第一次备份在 12h 后

  // 说话意图队列（规格 v1.3 §3.2）：脑想说的话排进这里，神经层通过 speakIntent 取出、经否决闸后 followup。
  const speakQueue = []
  let consecutiveSpeakVetos = 0   // speakIntent 连续否决计数（铁律③：连续 2 次，第 3 次放行）

  // 版本迁移（升级兜底）
  migrate(store, root)

  // 审计密钥：从凭据库/环境变量取，绝不硬编码
  const secret = getOrCreateAuditSecret(store)

  const bus = createBus()
  const stage = createStage()
  const memory = createMemory(store)
  // 悲让贴合更容易（隧道又短又宽就并成贴合，悲时阈值放宽）；emotion 在后面才建，调用时早已就绪
  const tunnel = createTunnel({ now, timezone: config.timezone, pull: () => emotion.snapshot().dims.悲 || 0 })   // 日界跟着配置的时区，不跟机器
  const notebook = createNotebook()
  const paintings = createPaintings({ dir: join(root, 'paintings') })   // 每张画单独存一个文件，不走快照
  const audit = createAudit(store, secret)
  const review = createReview(store, audit)
  const emotion = createEmotion()
  const neurochem = createNeurochem()
  const psyche = createPsyche({ timezone: config.timezone })   // 聊天天数按配置时区分界

  // 画图 / 搜索最近一次出的问题（面板看得到「为什么没画出来 / 搜不到」；成功了就清掉）
  const lastToolError = { paint: null, search: null }

  // 睡着的这一段（P2 浸泡测试里发现：原来 sleepCycle 入睡后立刻醒来，睡着的时间约等于 0，睡眠债永远还不掉——
  // 两天后压力涨到 3.5、债 32 小时，每小时一次无效的睡觉）。自动睡眠（困到撑不住）整理完保持睡着，
  // 睡到「困意退到 wakeAt 以下」或睡满 maxHours 才自然醒；用户发消息会把她叫醒（原版：被叫醒只按睡了多少恢复一部分）
  let sleepSince = null                                    // 这一觉从什么时候开始睡着的；没在自动睡眠里就是 null
  const sleepStats = { slept: 0, woke: { rested: 0, max: 0, called: 0 } }
  // 各条通路用的是规则还是模型（规格 2.5 / 2.6）：没接模型时 model.* 全是 0，面板据此显示「未接模型」
  const modelUse = { rules: 0, judge: 0, related: 0, meaning: 0, retell: 0, reframe: 0 }
  const voice = createVoice()                                  // 量用户说话的样子（亲近度在 psyche 里，不重复算）
  const loop = createLoop({ now, timezone: config.timezone })       // 每日 musing 计数按配置时区清零；时间基准和大脑其余部分一致（测试可拨钟）
  const clock = createClock({ timezone: config.timezone, now })
  // 自我模型（能动感/利害/知不知道）+ 扣带回的“不对劲”：感受和精神网通过回调接上
  // now 跟随时钟注入（测试可拨钟）：预料自己的下达/到点核对用同一份时间，不另走真实墙钟。
  const self = createSelf({
    now,
    onSurprise: (amount) => emotion.stir('惊', amount),
    // 多巴胺只跟着「比预期好多少」走；意外时去甲升起。明显冒出基线 = 要紧事 → 捕获
    onOutcome: ({ error, surprise }) => {
      capture(neurochem.bump('da', CHEM_FX.daPerError * error / 2))
      if (surprise > 0) capture(neurochem.bump('ne', CHEM_FX.nePerSurprise * surprise))
    },
    // 扣带回发出「不对劲」：广播出去，同时递上舞台去争（有人说话时让人先；没人等着就轮到它，上台后她会想一想，见 attendSelf）
    onConflict: (c) => {
      tunnel.bornRegion('cingulate', [])                     // 第一次「不对劲」：扣带回长出来（不存内容，只打标记/发信号）
      neurochem.bump('cortisol', HORMONE_FX.cortisolPerConflict)   // 冲突/不对劲是压力源：皮质醇慢激素抬一点
      bus.emit('conflict', c)
      stage.offer({ key: c.label, kind: 'conflict', label: c.label, pull: c.pull })
    },
    pullMood: (amount) => emotion.pullMood(amount),
    seedScore: (text) => {
      const probe = String(text || '')
      let best = 0
      for (const n of tunnel.nodes) {
        if (n.copyOf) continue
        const v = similarity({ text: probe }, tokenize(n.text))
        if (v > best) best = v
      }
      return best
    },
    selves: () => memory.list({ layer: 'self', limit: 3 }).map((m) => ({
      text: String(m.content || '').split('\n').map((l) => l.replace(/^[#·\s]+/, '').trim()).find(Boolean) || '',
      confidence: Number(m.importance) || 0.5,
    })),
  })
  // 预算双闸 + 落库（规格 v1.3 Q2）：日常 / 睡眠各自计数，重启后接着用当天额度
  const llm = createLLM({
    limits: { daily: config.dailyLimit, ...(config.llmLimits || {}) },
    store,
    timezone: config.timezone,
    bucketShares: config.bucketShares,
  })
  llm.hydrate()
  // 别名：sleepCycle 的参数也叫 llm（复述/重评的模型函数），会遮住外面这个预算闸实例；
  // 睡眠整理要拿它造 createSleepLlm，用别名引到。
  const llmCore = llm

  // 真实模型（规格 2.5 / 2.6）：把 OpenAI 兼容的模型接到 llm 的 provider 上。
  // 没配好就什么都不挂，一切照旧走规则版——「接了模型」这件事由真调通说话，不由配置说话。
  // 密钥只从凭据库读，读出来的明文不出这个闭包。
  const model = createModel({
    getConfig: () => config,
    getApiKey: () => getSecret(store, 'main'),
    llm,
    ...(chatFetch === undefined ? {} : { fetchFn: chatFetch }),
    ...(chatSleep === undefined ? {} : { sleep: chatSleep }),
  })

  // 情绪来源的模型版（规格 2.5）：接上模型就让它读这句话的言外之意（反话、试探、阴阳），
  // 读不出来（没接 / 超时 / 回废话）就返回 null，reactTo 退回规则版。它只递判定，不直接动情绪。
  const judge = createJudge({
    ask: async (prompt) => {
      // 走日常闸：这是「读一句话」的正经用途，和对话、反思共用同一本账
      const r = await llm.call(prompt, { purpose: 'judge', gate: 'daily' })
      if (!r.ok) throw new Error(r.reason)
      return r.text
    },
  })

  // 学习/整理/嵌入/因果：之前只写了模块没接进大脑，这里全接上
  const sleep = createSleep({ memory, audit, config, tunnel, desire: loop.desire, emotion })
  // fail-open：模型装不上返回 null，recall 退字面。
  // embedMode=off 时干脆不建（省掉加载模型的几百 MB）；门槛走函数，面板/配置改了下一次召回就用新的。
  // 向量持久化：从 sqlite vectors 表读回已有向量（重启不丢），saveVector 落盘。
  // 向量覆盖【全库】，召回才限制条数——这里只负责存/取，不设条数上限。
  let embedder = null
  if (config.embedMode !== 'off') {
    const savedVectors = {}
    try {
      for (const row of store.prepare('SELECT node_id, h, q, s, t FROM vectors').all()) {
        savedVectors[row.node_id] = { h: row.h, q: row.q, s: row.s, t: row.t }
      }
    } catch { /* 表不存在 / 读失败都当没有旧向量 */ }
    embedder = createEmbedder({
      root,
      load: embedLoad,
      floor: () => config.embedFloor,
      vectors: savedVectors,
      saveVector: (id, row) => {
        try {
          store.prepare(
            'INSERT INTO vectors (node_id, h, q, s, t) VALUES (?, ?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET h=excluded.h, q=excluded.q, s=excluded.s, t=excluded.t'
          ).run(id, row.h, row.q, row.s, row.t)
        } catch { /* 存失败不阻断建向量 */ }
        return Promise.resolve()
      },
    })
  }
  const learn = createLearn({ memory, audit, writeGate: config.writeGate, now, embedder })
  let pendingIndexes = Promise.resolve()
  function indexMemories(items) {
    pendingIndexes = pendingIndexes.then(() => learn.buildIndex(items)).catch(() => 0)
    return pendingIndexes
  }
  // 「鲢汐此刻」：每轮喂给模型的那段状态 + 记忆。面板把它接到系统提示词上；
  // 引擎自己不知道宿主长什么样，只负责算出一段话。
  const cognition = createCognition({ brain: null })
  const cause = createCause({ db: store, audit, review, config })
  const retention = createRetention({ store, audit, config, dataRoot: root })   // 定期清理长期积累的无用记录
  // 浮现引擎：听到一句话，哪些记忆会自己浮上来（IDF 字面 + 联想 + 情境 + 心境 + 活跃度 + 清晰度 + 注意力 + 话到嘴边 + 去甲增益 + 竞争抑制）
  const recaller = createRecall({
    tunnel,
    now,
    focus: () => clock.focus(),
    neLevel: () => neurochem.level('ne'),
    feeling: () => {
      const top = Object.entries(emotion.snapshot().dims).sort((a, b) => b[1] - a[1])[0]
      return top && top[1] > 0.05 ? { name: top[0], value: top[1] } : null
    },
    moodFit: (tone) => emotion.moodFit(tone),
    arousal: () => arousalNow(),
  })
  // 提取即再巩固：想起一件事，此刻的感受和记忆里的差多少，决定会不会改写它（窗口 6 小时，睡觉时复述/重评/关窗）
  tunnel.onRecollect((node, k, at) => {
    const top = Object.entries(emotion.snapshot().dims).sort((a, b) => b[1] - a[1])[0]
    const feeling = top && top[1] >= 0.2 ? { name: top[0], value: top[1] } : null      // 最强的感受够明显才算
    reconsolidate(node, feeling, emotion.NATURE, at)
  })
  // 空壳复用：神经元 id 没变、装的内容换了——按 id 记着旧事的地方要清掉：
  // 浮现引擎的话到嘴边/余温/竞争抑制/当下情境，情绪里正反刍的那件。
  // 不清的话，新内容会顶着旧内容的「快想起来了」冒出来，或被旧对手莫名压住、拿旧怨继续想。
  tunnel.onReuse((id) => {
    recaller.forget(id)
    emotion.forget(id)
  })
  let lastDeepTidy = null   // 深度整理日闸（每天只跑一次；闹钟兜底）
  let lastSleepAt = null    // 上次睡醒的时间：刚醒不会立刻又睡（规格 v1.3 G2）
  let lastSelfReflectAt = 0 // 上次睡前自我反思的时刻：只拿这之后的新证据，不重复反思同一批
  let lastSelfMaterial = '' // 上次睡前反思用的自我材料：没有新变化时不重复写同一条
  let lastForeseeAt = 0     // 上次生成「预料自己」的时刻：节流，不是每拍都下判断
  let lastSpokeAt = 0       // 上次主动说话的时刻：冷却，不频繁打扰
  let lastSpeakTryAt = 0    // 上次尝试主动说话（含失败）：失败了也别每拍重试
  let promisedThing = null  // 答应过的事（最近一条命中共约定信号的话）：主动说话优先做它
  let sleeping = false      // 正在睡（防止心跳重入，async 的 sleepCycle 期间为 true）
  let lastReplyAt = 0       // 上次说话的时间（对方的反应算后果）

  // 最近几句对话（给情绪判断当上下文：反话、试探要连着上文才读得出来）。只存文字，不存别的东西。
  const recentTurnsRing = []
  const MAX_RECENT_TURNS = 8
  function recentTurns() {
    return recentTurnsRing.map((r) => ({ who: r.who, text: r.text }))
  }
  function rememberTurn(who, text) {
    const t = String(text ?? '').trim()
    if (!t) return
    recentTurnsRing.push({ who, text: t.slice(0, 200) })
    if (recentTurnsRing.length > MAX_RECENT_TURNS) recentTurnsRing.shift()
  }

  // 后果学习（规格 2.3）：记下「这一句是怎么做的」，等对方紧接着的反应来定后果
  const consequence = createConsequence({
    timezone: config.timezone,
    onSurprise: (amount) => emotion.stir('惊', amount),
  })

  // watchdog 引用这几个已创建的子系统（brain 完整对象最后才 return）
  const subsystems = { emotion, neurochem, clock, loop, stage, sleep, psyche, self, tunnel, recaller, consequence, notebook, voice }
  const watchdog = createWatchdog({ dataRoot: root, brain: subsystems })

  // 递质对「要紧事」的系数（对齐 neuro.js CHEM）
  const CHEM_FX = { daPerError: 0.25, daSatisfy: 0.15, nePerSurprise: 0.3 }
  // 慢激素的事件系数：威胁/难受 → 皮质醇；温暖/亲近 → 催产素；冲突/压力 → 皮质醇
  const HORMONE_FX = {
    cortisolPerThreat: 0.12,
    cortisolPerConflict: 0.1,
    cortisolPerPressureHour: 0.04,
    oxytocinPerWarm: 0.1,
    oxytocinPerContact: 0.015,
  }

  /** 要紧事：递质明显冒出基线（rise），前几小时用过的隧道候选深度被定下来、那段时间记下想起的事记得更牢。 */
  function capture(rise) { return tunnel.capture(rise) }

  // 情绪起来时的身体背景：精神（累了难受来得更猛）、血清素（高则难受来得慢）。缺省中性。
  function feelCtx() {
    const load = clock.load()
    const energy = Math.max(0, Math.min(1, (BODY.emptyAt - load) / (BODY.emptyAt - BODY.fullUntil)))   // 有没有精神：醒得久了就没劲
    // 皮质醇（压力）高时，血清素样作用被压低一点：负面感受来得更猛（基线 stress=0，不改原有行为）
    const stress = neurochem.effects().stress
    return { energy, ht: Math.max(0, neurochem.level('ht') - stress * 0.15) }
  }

  // 情绪起来 + 它对身体的反馈：激动的推高去甲、难受的压低血清素；强烈的感受也耗神（EFFORT.feelAt/feel）
  //   hold: true = 它决定不流露：难受的大部分压进心里，压得住多少看前额叶的力气（注意力）：越累越压不住
  function feel(delta, opts = {}) {
    const o = { ...opts }
    if (o.hold === true) o.hold = HOLD * clock.focus()
    const r = emotion.apply(delta, { ...feelCtx(), ...o })
    // 激动的情绪推高去甲、难受的压低血清素；去甲明显冒出基线 = 要紧事 → 捕获。
    // 尺度：原版一句话的感受强度是 0~1（模型判断）；这里情绪每次变化封顶 MAX_DELTA，
    // 所以把 gain 按封顶归一化回 0~1 再反馈给递质，否则「很强烈」的事件也到不了捕获的门槛。
    const scaled = Object.fromEntries(Object.entries(r.gains).map(([name, g]) => [name, Math.min(1, g / MAX_DELTA)]))
    capture(neurochem.fromFeelings(scaled, emotion.NATURE, AROUSAL).ne)
    // 慢激素：威胁/难受推高皮质醇；温暖/好受推高催产素（越亲近越明显）
    let cortisol = 0
    let oxytocin = 0
    for (const [name, gain] of Object.entries(scaled)) {
      const v = emotion.NATURE[name]?.v ?? 0
      const a = AROUSAL[name] || 0
      if (v < 0) cortisol += HORMONE_FX.cortisolPerThreat * gain * (0.5 + a)
      else if (v > 0) oxytocin += HORMONE_FX.oxytocinPerWarm * gain * (0.5 + psyche.closeness())
    }
    if (cortisol > 0) neurochem.bump('cortisol', Math.min(0.25, cortisol))
    if (oxytocin > 0) neurochem.bump('oxytocin', Math.min(0.25, oxytocin))
    for (const gain of Object.values(r.gains)) if (gain >= 0.3) clock.exert(0.05 * gain)
    return r
  }

  // 收到一句话，读出它带来的感受；返回 { delta, valence, total, care, judged }
  //   judged：{ feelings, userFeels, about, cues, hold, … }（原版里由大模型判断）。传了就用它（模型/宿主），
  //   没传就走规则版（emotion/appraise.js）。两者形状一样，下游不分谁判的。
  //   delta：判出的感受；真正起来的量要过「在乎」（越在乎越强：乘 0.5 + 在乎）和「习惯化/敏感化」（同类事接连来，越来越淡）
  function reactTo(payload, { vetoFeel = null, judged = null } = {}) {
    const text = String(payload ?? '')
    const external = normalizeJudged(judged)             // 外面传进来的不可信：只认已知情绪名、夹到 0~1
    const j = external || appraiseText(text)
    // 情绪开关（设置 feelEnabled）：关着不对消息产生情绪反应——判定照样给下游（感染/联想用），但不动情绪。
    if (config.feelEnabled === false) {
      return { delta: {}, valence: 0, total: 0, care: null, judged: j, about: String(j.about || '') }
    }
    if (external) modelUse.judge++; else modelUse.rules++
    const delta = { ...j.feelings }
    // 模型说「难受的我想藏着」：用现成的否决通路压抑难受的那几维（要花意志力，最低保留 30%，见下）
    if (!vetoFeel && j.hold) vetoFeel = (d) => Object.keys(d).filter((n) => (emotion.NATURE[n]?.v ?? 0) < 0)
    // 感受否决（G6 第二时机 + 铁律③：最低保留 30% gain）。
    //   脑可以压抑某些感受（vetoFeel 返回要压抑的维度名或数组），但不能压到 0——至少保留 30%。
    //   压抑消耗意志力；意志力耗尽（铁律①）就不压抑，全量感受（V16：反转被 suppress 住）。
    if (typeof vetoFeel === 'function' && Object.keys(delta).length > 0) {
      const suppress = vetoFeel({ ...delta })
      const names = Array.isArray(suppress) ? suppress : (suppress ? [suppress] : [])
      for (const name of names) {
        if (!(name in delta)) continue
        const spent = willpower.spend()
        if (spent.ok) delta[name] = Number((delta[name] * 0.3).toFixed(4))   // 至少保留 30%
      }
    }
    let valence = 0
    for (const [dim, step] of Object.entries(delta)) valence += (emotion.NATURE[dim]?.v ?? 0) * step
    valence = Math.max(-1, Math.min(1, valence))
    const total = Object.values(delta).reduce((sum, v) => sum + Math.abs(v), 0)
    let care = null
    if (total > 0) {
      const about = String(j.about || j.why || text.trim()).slice(0, 60)   // 这句话碰到了什么事（规则版是提取的主题，不是整句话）
      care = psyche.careFor(about)
      const key = care ? care.text : about
      const k = (care ? 0.5 + care.w : 1) * (key ? psyche.habituate(key, Math.max(...Object.values(delta))) : 1)
      const r = feel(Object.fromEntries(Object.entries(delta).map(([n, x]) => [n, x * k])))
      // 为要紧的事起的情绪，退得慢
      if (care) for (const name of Object.keys(r.gains)) emotion.care(name, care.w)
      psyche.careAbout(about, total, valence)    // 动了情：记进在乎的事，动得越多越在乎
    }
    return { delta, valence, total, care, judged: j, about: String(j.about || '') }
  }

  // 窗口消息进来
  // userFeels：它觉得用户此刻是什么情绪（{情绪: 0~1}），那份情绪会传过来一点，越熟传得越多
  async function receive(opts) {
    const receivedAt = now()
    return serial.run(() => _receive({ ...opts, receivedAt }))
  }
  async function _receive({ windowId, type = 'window:message', payload, source, receivedAt, userFeels = null, vetoFeel = null, judged = null, meaning = null }) {
    // 总开关（设置 engineEnabled）：关着大脑停摆——消息不进脑、不感受、不记（宿主 DSH 照常）。
    if (config.engineEnabled === false) return { ok: true, disabled: true }
    // 来源分流（P2）：自动化的输入不是「有人在跟她说话」，不上舞台、不引起任何感受 / 说话习惯 / 亲近度 / 后果结算，
    // 也不把她叫醒——它进自己的通道（stage.lane('automation')），与真人对话分开。没标来源就是真人（兼容）；标错的按自动化处理。
    const src = normalizeSource(source)
    if (src.source !== 'human') {
      const r = stage.push({ windowId, type, payload, source })
      bus.emit('automation:input', { windowId, payload })
      return { ok: true, source: r.source, routed: r.lane, ...(r.invalid ? { invalid: true } : {}) }
    }
    bus.emit(type, { windowId, payload })
    wakeUpNow('called')                            // 睡着时用户发来消息：把她叫醒（睡了多久就恢复多少，债照旧欠着）
    stage.push({ windowId, type, payload, source: 'human', receivedAt })
    psyche.meet()                                  // 聊过的日子和来回，越多越熟
    voice.listen(payload)                          // 听用户怎么说话：每句只往平均值挪一点
    self.needContact()                             // 对方说话：和人说话的量往上推
    self.resolvePending(true)                      // 主动找对方说话的，对方回了就算成
    neurochem.bump('oxytocin', HORMONE_FX.oxytocinPerContact * (0.5 + psyche.closeness()))   // 和人说话/亲近：催产素慢慢上来
    // 情绪来源（规格 2.5）：宿主没给判定时，接了模型就问模型。
    // 只问「有人跟她说话」这一类（自动化的已经在上面分流走了）；模型读不出来就交给规则版。
    // 惰性接通：配好了但还没接上，就先 ensureConnected()（探针真调一次，失败 30 秒内不重试）。
    let judgedByModel = judged
    if (judgedByModel === null || judgedByModel === undefined) {
      if (model.configured() && !model.connected()) {
        await model.ensureConnected()
      }
      if (model.connected()) {
        try {
          judgedByModel = await judge(payload, { context: recentTurns(), closeness: psyche.closeness() })
        } catch {
          judgedByModel = null      // judge 自己不会抛；这里是最后一道保险，绝不能因为读情绪把她弄崩
        }
      }
    }
    // 情绪反应（每个窗口消息都让大脑"感受到"）
    const { delta, valence, total, judged: j, about } = reactTo(payload, { vetoFeel, judged: judgedByModel })
    // 记下这一句（下一条消息判断情绪时，它就成了「上一句」的上下文）
    rememberTurn('她', payload)
    // 用户此刻的情绪传过来一点（越熟越多）：宿主明确给的优先，否则用判断（规则或模型）读出来的
    const uf = userFeels || j.userFeels
    if (config.feelEnabled !== false && uf && Object.keys(uf).length) {
      // 催产素高时更容易被对方情绪感染（bonding 基线 1，不改原有行为）
      const got = psyche.contagion(uf)
      const bonding = neurochem.effects().bonding
      feel(Object.fromEntries(Object.entries(got).map(([k, v]) => [k, v * bonding])))
    }
    // 刚说完话对方的反应：被接住的程度（好受的反应 = 接住了）
    if (lastReplyAt && Date.now() - lastReplyAt <= 3600e3) {
      self.needUnderstood(valence)
      if (valence > 0) neurochem.bump('oxytocin', HORMONE_FX.oxytocinPerWarm * Math.min(1, valence) * 0.5)   // 被接住：催产素再抬一点
    }
    // 后果学习：对方这句话就是它上一句做法的后果（valence 正 = 好受，负 = 难受）
    // 中性或好坏抵消的反应没有后果可学，但这次做法要放掉：只有「紧接着」的那句算，不挂着等后面不相干的话
    if (total > 0 && valence !== 0) consequence.consequence(valence)
    else consequence.drop()
    // 因果层：情绪价（好受/难受加权）落证据；当场不动因果边
    if (valence !== 0) cause.fromText(payload, { value: valence, origin: 'user' })
    // 因果预激活：见起因自动想到结果 —— 只落躯体标记（忧 stir / 多巴胺），不执行行为
    const { markers } = cause.preactivateFor(payload)
    for (const m of markers) {
      if (m.feel === '忧') feel({ 忧: 0.05 })
      else neurochem.apply({ da: 0.05 })
    }
    // 新一轮开始：本轮用过的隧道记录清空（竞争只在同一轮里分摊）
    tunnel.clearUsed()
    // 意思相近（规格 2.6）：宿主显式给了 meaning 就用它；否则本地嵌入装好了就现算——
    // near() 回的是记忆库 id → 相近度，映到精神网节点上（id 相同，或空壳复用留下的 memId 关联）。
    // 算不出来（没装/失败）就退回字面起点，fail-open，绝不因为语义把浮现弄挂。
    let semantic = meaning
    if (!semantic && embedder) {
      try {
        await pendingIndexes
        const near = await embedder.near(String(payload ?? ''))
        if (near && near.size) {
          const byMem = new Map()
          for (const n of tunnel.nodes) if (!n.shell && !n.copyOf) byMem.set(n.memId || n.id, n.id)
          const mapped = new Map()
          for (const [memId, score] of near) {
            const nid = byMem.get(memId)
            if (nid) mapped.set(nid, score)
          }
          if (mapped.size) semantic = mapped
        }
      } catch { semantic = null }
    }
    // 听到一句话：哪些记忆自己浮上来；没聊到正在反刍的那件事，有一半机会被打断
    hear(payload, { related: j.cues, meaning: semantic })       // 联想由模型判定给；意思相近有本地嵌入兜底
    // 用户说话 = 见面，重置 gap 时间感知
    clock.meet()
    const fx = neurochem.effects()
    // 受生爱：感受够深（≥ bornFrom）才生出欲望，好受的想再要、难受的想避开；想要靠多巴胺
    //   想要的是「那件事」（提取出的主题），不是整句话：同一件事换个说法才会对到同一个欲望上
    loop.desire.feel(about || String(payload ?? '').trim().slice(0, 60), total, valence, { wanting: fx.wanting })
    // 模型判出的「这句话让我想要什么 / 让我之前想要的实现了」（规则版给不出，留空）
    for (const t of j.wants || []) loop.desire.want(t, { amount: 0.6, wanting: fx.wanting })
    for (const t of j.got || []) satisfyWant(t)
    return { ok: true, source: 'human', routed: 'human' }
  }

  /**
   * 自己的念头上了舞台（没人在等的空档才轮得到）。
   * 扣带回的「不对劲」：她想一想——以它为种子走神（弱提取，沿着相关的记忆想），这股不对劲消解一部分，
   * restless 随之降下来（不然它一直挂着，把走神越催越频繁）。专注着想事也耗一点神。
   * **不写记忆**：扣带回不存内容；自己想的也绝不能被当成用户说过的话（sleep.consolidate 的来源铁律）。
   */
  function attendSelf(item) {
    if (item.kind !== 'conflict') return item
    const topic = String(item.label || '').replace(/^不对劲：/, '')
    const left = self.settleConflict(item.label)
    clock.exert(0.01)
    try { drift({ about: topic }) } catch (cause) { console.error('[stage] 想一想「不对劲」失败（不影响舞台）：', cause) }
    bus.emit('conflict:attended', { label: item.label, left })
    return { ...item, attended: true, left }
  }

  // 主循环：舞台调度 + 记忆写入（过写闸+审计）
  function step() {
    const item = stage.step({ asleep: clock.snapshot().asleep })   // 睡着时舞台只处理真人，自己的念头不上台
    if (!item) return null  // 稳态或空台：无新事件
    bus.emit('stage:focus', item)
    if (item.source === 'self') return attendSelf(item)

    // 情景层写入：默认放行（tier 0），但也要走审计
    const verdict = checkWrite('contextual', [], config.writeGate)
    if (verdict.allow) {
      const at = item.receivedAt ?? item.ts
      const r = memory.add({ layer: 'contextual', content: `[${item.windowId}] ${item.payload}`, session: item.windowId, createdAt: at, tags: ['origin:user', 'record:speech'] })
      audit.record('write', { nodeId: r.id, payload: { layer: 'contextual', verdict } })
      // 记忆精神网：新经历种下节点（与已有记忆按亲和度建隧道）；带上此刻最强的情绪，供睡觉回放按情绪挑
      const dims = emotion.snapshot().dims
      const top = Object.entries(dims).sort((a, b) => b[1] - a[1])[0]
      // 惊：更容易长出新球（亲和度要更高才贴着旧的长）；原版 joinAt = min(0.95, 0.5 + 0.4 × 惊)
      // 图片消息是「看到的」：种成 origin:'image'，巩固后去腹侧视觉区（别的用户经历去颞叶）
      const node = tunnel.plant(item.payload, { id: r.id, at, origin: isImagePayload(item.payload) ? 'image' : 'user', emotion: top && top[1] > 0.05 ? { name: top[0], value: top[1] } : null, joinAt: Math.min(0.95, 0.5 + 0.4 * (dims.惊 || 0)) })
      recaller.stampContext(node)          // 记下时带着当下情境：以后情境越像越容易想起
      recaller.noteExcited(node.id)        // 新记下的事，也进入当下情境
      clock.exert(0.01)   // 处理一件事费一点脑子
      // 和什么都不像的新事：新奇感升、乙酰胆碱升（高时偏向记新的）
      // 用种出来的节点 id 查（空壳复用时神经元保留旧 id，和记忆库的 r.id 不同——拿 r.id 查会永远查无此节点）
      if (!tunnel.linked(node.id)) {                  // 没有隧道、也没贴着谁：和什么都不像
        self.noteNovel()
        neurochem.apply({ ach: 0.05 })
      }
      // 学习层：值得记的碎片进 jot（寒暄不记；当场不动因果边/心智模型）
      const retained = learn.retain(item.payload, { windowId: item.windowId })
      // 答应过的事：命中共约定信号（答应/约定/别忘了/记得…）→ 内循环优先做它（主动说话时先说这件）。
      if (retained && (retained.reasons || []).includes('约定过的事')) {
        promisedThing = String(item.payload).slice(0, 120)
        loop.setPromised(true)
      }
      // 增量建向量：新记忆立即可语义召回（不等睡眠全量建）。单条失败不连累。
      if (retained?.id && embedder) {
        try {
          void embedder.index([{ id: retained.id, content: retained.content }])
        } catch { /* 建不上就等睡眠全量 */ }
      }
    }
    return item
  }

  // 统一主循环时钟：驱动所有随时间演化的子系统（情绪/神经化学/身体/内循环/记忆网）
  let lastTickAt = Date.now()
  /**
   * 心跳一步。
   * @param {{ at?: number }} [options] at = 本步的时刻（ms），默认取真实时间。
   *   可以显式传入是为了让「同一毫秒内被调用」这种情形能被测试确定地复现——
   *   它过去只能靠运气（贴着创建时间调用时是否落在同一毫秒），CI 上因此偶发失败过。
   */
  async function tickAll(opts = {}) {
    return serial.run(() => _tickAll(opts))
  }
  function _tickAll({ at = Date.now() } = {}) {
    const nowMs = at
    const dtMin = Math.max(0, (nowMs - lastTickAt) / 60e3)
    lastTickAt = nowMs
    // 总开关（设置 engineEnabled）：关着整个大脑停摆——不驱动任何子系统演化。
    // 宿主 DSH 照常；神经接线层也按它停止转发（两层都守，这里兜底）。
    if (config.engineEnabled === false) return null
    // 心绪乱度是由当前状态算出的**瞬时值**，不随时间累积，所以放在「没有 elapsed 就不往下走」那道闸之前：
    // 否则同一毫秒内被调用（进程刚起、测试紧贴创建）整段跳过，restless 永远停在旧值——面板和走神节奏都会拿到脏值。
    // 心绪乱不乱：最强的情绪、察觉到的缺/满、没平息的“不对劲”，越强走神越频繁
    const emoMax = Math.max(0, ...Object.values(emotion.snapshot().dims))
    const needPull = Math.max(0, ...self.needCandidates().map((c) => c.pull))
    const conflictPull = Math.max(0, ...self.conflicts().filter((c) => Date.now() - c.at < 3600e3).map((c) => c.pull))
    loop.setRestless(1 - (1 - emoMax) * (1 - needPull) * (1 - conflictPull))

    if (dtMin <= 0) return null
    const clk = clock.snapshot()
    emotion.tick(dtMin, { asleep: clk.asleep, load: clk.load })
    psyche.step(dtMin / 60)                          // 在乎慢慢淡，习惯化的次数淡忘
    neurochem.tick(dtMin, { asleep: clk.asleep })
    // 慢激素皮质醇：一直熬着/欠着觉（压力大）时慢慢抬一点，睡着时靠 tick 回落（基线不变）
    if (!clk.asleep && clk.pressure > 0.6) {
      const hours = Math.min(dtMin, 120) / 60
      neurochem.bump('cortisol', HORMONE_FX.cortisolPerPressureHour * Math.min(2, clk.pressure - 0.6) * hours)
    }
    clock.tick(dtMin)
    maybeWake(nowMs)                                 // 睡着的：睡够了 / 睡满了就醒
    // 挡睡计时：困了却睡不着时记下起点。clock 自己算不出唤醒度和去甲水平，所以每跳从外面喂进去
    clock.noteSleepPressure({ arousal: arousalNow(), ne: neurochem.level('ne') })
    // 利害：设定点慢慢跟上过去几天的样子，偏离了难受；醒着时才走
    if (!clk.asleep) {
      self.needsStep()
      self.resolvePending(false)
    }
    // 无聊的「被抓住」喂进去（原来 setEngagement 生产没人调，无聊只涨不退）：
    // 有人跟她说话（距上次见面越久越淡，10 分钟半衰）、舞台上有事等着、多巴胺比平时高。
    // 多巴胺基线就是 0.5，只算冒出基线的那截——平时不算被抓住，无聊才长得起来。
    const gapMin = Math.max(0, clock.snapshot().gapHours * 60)
    const contact = 0.9 * 0.5 ** (gapMin / 10)
    const st = stage.snapshot()
    const busy = (st.current || st.pending > 0 || st.lanes.self > 0) ? 0.6 : 0
    const daLift = Math.max(0, neurochem.level('da') - 0.5) * 2
    loop.boredom.setEngagement(Math.min(1, Math.max(contact, busy, daLift)))
    const r = loop.tick({ asleep: clock.snapshot().asleep })   // 欲望按真实时间：求不得/放下/长回来；睡着不长无聊
    if (r && r.reason === 'urge' && !clock.snapshot().asleep && r.action) {
      // 无聊驱动的「找点新鲜的」走 drift 的找新鲜路径：只从非负面活节点里挑新鲜的想，不翻负面旧账。
      // 没有非负面活节点可想时 drift 返回 null → 安静待着（不然无聊会一直把难受记忆翻出来，
      // 情绪被自己的回想顶住落不下去，stability 回归守护的回路）。心绪乱的走神不在此限。
      const novelty = r.action.label === BORED.want
      const museOn = config.museEnabled !== false
      if (r.action.type === 'promised' || r.action.type === 'desire') {
        // 答应过的事 / 被欲望牵着走：先试主动开口（模型接通 + 可说话窗口 + 冷却到了才真说）；
        // 说不出（没接模型/不在窗口/冷却中）就退回去走神想想，这股 urge 不白来。
        const took = maybeSpeak(r.action)
        const mused = !took && museOn ? (novelty ? muse(null, { novelty: true }) : muse(r.action.label || null)) : null
        if (took || mused) loop.boredom.relief()   // 真做了件事（说了/想了）：无聊退一截
        loop.rest(took || mused || !novelty ? 30 * (5 / 30) ** loop.status().restless : 5)
      } else if (r.action.type === 'muse' && museOn) {
        // 内循环开关（设置 museEnabled）：关着不再自主走神，只被动响应用户
        const mused = novelty ? muse(null, { novelty: true }) : muse(null)
        if (mused) loop.boredom.relief()
        loop.rest(mused ? 30 * (5 / 30) ** loop.status().restless : 5)   // 走神的节奏由心绪长出来：平静 30 分钟一次，最乱 5 分钟
      } else {
        loop.rest(5)   // 没什么可做 / 走神关着：安静待一会儿，别每秒都掷一次骰子
      }
    }
    try { retention.maybeRun() } catch (cause) { console.error('[retention] 清理失败（不影响主循环）：', cause) }   // 到点（一天一次）才真的跑
    tunnel.fade(dtMin)                                 // 记忆网褪色（久不用沉睡）
    tunnel.fadeAffect(nowMs, { isNegative: (n) => (emotion.NATURE[n]?.v ?? 0) < 0, ...AFFECT, settle: (n) => settleIfLight(n, emotion.NATURE) })   // 记忆里的情绪也会自己淡
    // 预料自己（规格 2.4）：到点的判断按真实状态核对，对了强化准头，错了会吃惊。
    // 「有没有去做」按经历流核对：那之后种下的神经元里，有一件和它说的事够像，就算做了（对齐原版 stream.since）。
    self.checkForesee({
      tired: () => clock.tired(),
      feelLevel: (name) => emotion.snapshot().dims[name] || 0,
      wants: () => loop.desire.snapshot(),
      did: (text, since) => {
        const probe = String(text || '')
        if (!probe.trim()) return false
        return tunnel.nodes.some((n) => !n.copyOf && !n.shell && (n.at || 0) >= since
          && similarity({ text: probe }, tokenize(n.text)) >= FORESEE.sameAt)
      },
    })
    maybeForesee(nowMs)   // 有信号才下新的判断（节流），不是每拍都预料
    maybeSleep()        // 困了撑不住就睡（主要驱动）
    maybeDeepTidy()     // 一整天都没睡成，按闹钟兜底整理一次
    // 三格滚动全量备份（规格 v1.3 Q4）：12h 一次，覆盖整个 dataRoot（连 sqlite 一起带走）
    if (config.backupEnabled && nowMs - lastBackupAt >= (config.backupIntervalHours ?? 12) * 3600e3) {
      try { rollingBackup.backup(); lastBackupAt = nowMs } catch (cause) { console.error('[backup] 全量备份失败（不阻断心跳）：', cause) }
    }
    return null     // 心跳不需要状态快照（面板自己按变化取 view()）
  }

  /** 睡着的这段结束，醒来。reason：rested 睡够了 / max 睡满了 / called 被叫醒。 */
  function wakeUpNow(reason) {
    if (!clock.snapshot().asleep) { sleepSince = null; return false }
    clock.wakeUp()
    sleepSince = null
    if (sleepStats.woke[reason] !== undefined) sleepStats.woke[reason]++
    return true
  }

  /**
   * 手动入睡：用户说睡就睡（比如道晚安），不过自动睡眠的「困到 1.5」闸。
   * 整理完保持睡着（stayAsleep），由 maybeWake 在睡够 / 睡满时叫醒。
   * @returns {Promise<boolean>} 是否真的入睡了（已经在睡 / 整理出错都会返回 false）
   */
  function goToSleep() {
    if (clock.snapshot().asleep) return Promise.resolve(false)
    if (sleeping) return Promise.resolve(false)
    sleeping = true
    return sleepCycle({ reason: 'manual', stayAsleep: true })
      .catch((e) => {
        audit.record('sleep_error', { payload: { message: String(e.message || e), reason: 'manual' } })
        return null
      })
      .finally(() => { sleeping = false })
      .then((r) => r !== null && clock.snapshot().asleep)
  }

  /** 手动叫醒（用户起来了，她不用再睡）。@returns {boolean} 是否从睡着变成了醒着 */
  function wakeUp() {
    return wakeUpNow('called')
  }

  /**
   * 纯入睡：只把身体置成睡着，不跑整理链。
   * 给「工作模式 = 睡着」的启动初始化用——重启时 workMode 本来就是 true，没有「变化」，
   * saveConfig 的联动不触发；这里补上，保证「工作模式开着就该睡着」。
   * 不跑整理：整理（碎片升华/情绪退到三成/因果提边）是「睡这一觉」的加工，不该每次开工作模式都来一遍。
   * @returns {boolean} 是否从醒着变成了睡着
   */
  function forceAsleep() {
    if (clock.snapshot().asleep) return false
    clock.fallAsleep()
    if (sleepSince === null) sleepSince = Date.now()
    return true
  }

  /** 睡着时每个心跳看一眼：睡够了（困意退到 wakeAt 以下）或睡满了就醒。 */
  function maybeWake(nowMs) {
    if (!clock.snapshot().asleep) { sleepSince = null; return false }
    // 工作模式：用户在写代码，她强制睡着、听不到——睡够了也不自己醒，
    // 等用户关工作模式再叫醒（那时走 setWorkMode → wakeUp）。否则写着写着她又自己醒了。
    if (config.workModeEnabled === true) return false
    if (sleepSince === null) sleepSince = nowMs        // 重启后恢复出来就是睡着的：从这一刻起算
    if (clock.restedEnough()) return wakeUpNow('rested')
    if (nowMs - sleepSince >= clock.SLEEP.maxHours * 3600e3) return wakeUpNow('max')
    return false
  }

  // 此刻的唤醒度：喜怒恐惊里最强的那个（激动时，用一次隧道记得更牢）
  function arousalNow() {
    const dims = emotion.snapshot().dims
    return Math.max(...['喜', '怒', '恐', '惊'].map((n) => dims[n] || 0))
  }

  // 想起一段带情绪的记忆，那份情绪被重新唤起一点（REEVOKE）。k 是这次提取的强度（走神弱）；放下了的事不再把难受带回来
  function reevokeFrom(nodes, k = 1) {
    const at = Date.now()
    for (const n of nodes) {
      if (!n || !n.emotion || n.letGo) continue
      // 习惯化：同一条记忆短时间里被反复想起，每次唤起的量递减（反复暴露又没有新威胁，本来就该淡）
      const r = n.reevoked
      const recent = r ? r.n * 0.5 ** (Math.max(0, at - r.at) / (REEVOKE_BRAKE.habitHours * 3600e3)) : 0
      emotion.reevoke(n.emotion.name, n.emotion.value, k, feelCtx(), 1 / (1 + recent))
      n.reevoked = { n: Math.round((recent + 1) * 1000) / 1000, at }
    }
  }

  // 主动想起：字面命中的记忆被唤起，带情绪的重新唤起，联想沿隧道传出去；不在反刍的那件事上，就有机会打断反刍
  function recall(query) {
    psyche.noteTool('recall')                        // 先去翻记忆：这是它的一种做法
    const fok = self.feelingOfKnowing(query)         // 碰到时先有个“我好像知道/不知道”的感觉
    const seeds = tunnel.recall(query)
    self.noteKnowing(query, fok, seeds.length > 0)   // 再看实际想不想得起来；猜错了修正偏差
    if (!seeds.length) return { seeds: [], touched: [] }
    reevokeFrom(seeds)
    const touched = tunnel.spread(seeds, { arousal: arousalNow() })
    const rum = emotion.snapshot().rumination
    if (rum && !seeds.some((n) => n.id === rum)) emotion.interrupt()
    return { seeds, touched }
  }

  /**
   * 听到一句话，哪些记忆会自己浮上来（对齐 surface）：字面（IDF 加权）+ 联想 + 情境 + 心境 + 活跃度 + 清晰度 + 注意力，
   * 沿隧道扩散，去甲增益，竞争抑制。想得起内容的算一次回忆（兴奋、推迟遗忘、重新唤起带的情绪）；
   * 差一点没点亮的「话到嘴边」，过一阵会自己冒出来；没浮上来的话题能打断正在反刍的事。
   * cue < 1：是它自己的念头勾起的联想，比听到别人的话弱。
   */
  function hear(message, { cue = 1, related = [], meaning = null, random = Math.random } = {}) {
    if (Array.isArray(related) && related.length) modelUse.related++
    if (meaning) modelUse.meaning++
    const r = recaller.surface(String(message ?? ''), { cue, related, meaning })
    for (const { node, k } of r.vivid) reevokeFrom([node], k)
    const rum = emotion.snapshot().rumination
    if (cue === 1 && rum && !r.items.some((i) => i.id === rum)) emotion.interrupt(random)   // 聊到别的话题：有一半机会被打断
    return r
  }

  /**
   * 走神：一段记忆自己冒出来（对齐 drift）。
   * 起点优先：刚才卡在嘴边、现在冒出来的（话到嘴边）→ 话题（about）→ 被最强的欲望牵着走；
   * 都没有就看反刍：正在反刍的接着想（耗神、压低血清素）；否则按情绪强度、清晰度、心境合不合随机挑一个。
   * 然后和听到一句话一样：扩散 → 去甲增益 → 竞争（只读不学）→ 最多 3 件。
   * 走神也是提取，只是弱一些（WANDER.recall=0.5）；反刍那件是真的在想。压着的情绪积多了，会在这时漏出来。
   * novelty（无聊驱动的「找点新鲜的」）：不反刍、不翻负面旧账，只从非负面情绪的活节点里挑新鲜的想；
   * 没有非负面活节点可想就返回 null（不走神）。这是内循环的无聊出口，不是把难受的记忆反复翻出来。
   */
  function drift({ random = Math.random, about = null, novelty = false } = {}) {
    const nodes = tunnel.nodes.filter((n) => !n.copyOf && !n.shell)      // 职责变了留在原处的旧份、褪光的空壳，都很难再被想起
    if (!nodes.length) return null
    const WEAK = 0.5                                          // WANDER.recall
    const fx = neurochem.effects()
    const ht = Math.max(0, neurochem.level('ht') - fx.stress * 0.15)   // 皮质醇高（压力大）时血清素样作用被压低一点，更容易陷进反刍
    const exists = (id) => { const n = tunnel.node(id); return !!n && !n.copyOf && !n.shell }
    const tone = (n) => (n.emotion ? { name: n.emotion.name, strength: Math.min(1, n.emotion.value) } : null)
    // 刚才卡在嘴边的，过了一阵自己冒出来（找新鲜不走这条：那是旧内容，不是新鲜）
    const ripe = about || novelty ? null : recaller.ripeTip()
    const pulled = !about && !novelty && !ripe ? loop.desire.pulled(random) : null
    const thought = about || (pulled ? pulled.text : null)
    let active = ripe ? new Map([[ripe.id, 1]]) : thought ? recaller.seedFromText(tokenize(thought)) : new Map()
    emotion.releaseIfLight({ ht, exists })                    // 心里不沉了、或那件事不在了：放下
    let ruminating = null
    if (!active.size) {
      if (novelty) {
        // 找点新鲜的：只从非负面情绪的活节点里挑，优先近期没怎么被反复想起的（新鲜）；
        // 不反刍、不 fixate。脑子里没有非负面活节点可想（如全是恐惧记忆）→ 不走神。
        const fresh = nodes.filter((n) => !(n.emotion && (emotion.NATURE[n.emotion.name]?.v ?? 0) < 0))
        if (!fresh.length) return null
        const weigh = (n) => (0.3 + recaller.clarity(n)) / (1 + (n.reevoked?.n || 0))
        let pick = random() * fresh.reduce((sum, n) => sum + weigh(n), 0)
        const seed = fresh.find((n) => (pick -= weigh(n)) <= 0) || fresh[fresh.length - 1]
        active = new Map([[seed.id, 1]])
      } else {
        const rum = emotion.ruminate({ random, ht, exists })
        if (rum) {
          // 又想起那件事：这次是真的在想，越想越清楚，也越难受
          ruminating = rum
          active = new Map([[rum, 1]])
          clock.exert(RUMINATE.strain)                          // 反刍耗神，也慢慢压低血清素
          neurochem.ruminate(RUMINATE.ht)
        } else {
          const feeling = Object.entries(emotion.snapshot().dims).sort((a, b) => b[1] - a[1])[0]
          const weigh = (n) => {
            const t = tone(n)
            const mood = feeling && feeling[1] > 0 && t && t.name === feeling[0] ? 1 + 2 * feeling[1] : 1
            return (0.2 + (t ? t.strength : 0)) * (0.3 + recaller.clarity(n)) * mood * emotion.moodFit(t)
          }
          let pick = random() * nodes.reduce((sum, n) => sum + weigh(n), 0)
          const seed = nodes.find((n) => (pick -= weigh(n)) <= 0) || nodes[nodes.length - 1]
          active = new Map([[seed.id, 1]])
          const t = tone(seed)
          if (t && (emotion.NATURE[t.name]?.v ?? 0) < 0 && !seed.letGo) emotion.fixate(seed.id, { ht })   // 心里沉，又想到难受的事：陷进去
        }
      }
    }
    const seeds = new Set(active.keys())
    // 走神也是提取，只是弱一些；反刍那件是真的在想
    const r = recaller.resolve(active, {
      limit: 3, learn: false, edgeUse: 0.15 * 0.3 * WEAK / WEAK, kFor: (id) => (id === ruminating ? 1 : WEAK),
    })
    if (ripe && r.items[0] && r.items[0].id === ripe.id) r.items[0].popped = ripe.cue
    if (ruminating && r.items[0] && r.items[0].id === ruminating) r.items[0].ruminating = true
    for (const { node, k } of recaller.touch(r.items)) reevokeFrom([node], k)
    const leaked = emotion.leak(random)
    return {
      seed: r.items.map((i) => i.id), items: r.items, ruminating: !!ruminating,
      touched: r.items.filter((i) => !seeds.has(i.id)).map((i) => i.id), leaked,
    }
  }

  // 内循环的走神：走一遍并把「想了什么」广播出去——内循环的活动要可观察，
  // 不是只有面板上几个数字在跳（面板/e2e 据此确认它真在想，不是空转）。
  // novelty：无聊驱动的「找点新鲜的」，走 drift 的找新鲜路径（不翻负面旧账）。
  function muse(about = null, { novelty = false } = {}) {
    const d = drift(novelty ? { novelty: true } : about ? { about } : {})
    if (d) bus.emit('muse', { about, novelty, seed: d.seed, ruminating: d.ruminating, items: d.items.length })
    return d
  }

  // ---- 预料自己（规格 2.4）：有信号才下判断，节流；到点由 checkForesee 核对 ----
  const FORESEE_COOLDOWN_MS = 2 * 3600e3   // 两次新判断之间至少隔这么久（不是每拍都预料）
  function maybeForesee(nowMs) {
    if (clock.snapshot().asleep) return
    if (nowMs - lastForeseeAt < FORESEE_COOLDOWN_MS) return
    const dims = emotion.snapshot().dims
    const topFeel = Object.entries(dims).sort((a, b) => b[1] - a[1])[0]
    const topWant = loop.desire.snapshot().filter((d) => d.strength > 0).sort((a, b) => b.strength - a.strength)[0]
    const sleepiness = clock.snapshot().sleepiness
    // 挑此刻信号最强的那一种下判断；都没信号就不预料（不为预料而硬猜）。把握 = 信号强度。
    let p = null
    if (topWant && topWant.strength >= 0.35) {
      p = self.foresee({ kind: 'want', text: topWant.text, hours: 3, sure: Math.min(0.9, topWant.strength), yes: true })
    } else if (topFeel && topFeel[1] >= 0.4) {
      p = self.foresee({ kind: 'feel', emotion: topFeel[0], hours: 1, sure: Math.min(0.9, topFeel[1]), yes: true })
    } else if (sleepiness >= 0.4) {
      p = self.foresee({ kind: 'tired', hours: 2, sure: Math.min(0.9, sleepiness), yes: true })
    }
    if (p) { lastForeseeAt = nowMs; bus.emit('foresee', p) }
  }

  // ---- 主动说话（设置 speakEnabled / speakStart / speakEnd / 免打扰时段）----
  // 原来这条通路只有「出口」（speakQueue → speakIntent → followup）没有「来源」：
  // enqueueSpeak 生产路径从没人调，她永远不会主动开口。这里补上来源：
  // 答应过的事 / 被欲望牵着走，且模型真接通、在可说话窗口、冷却到了，才生成一句自然的话排进去。
  const SPEAK_COOLDOWN_MS = 4 * 3600e3   // 主动说过一次，至少隔这么久再说下一次（不频繁打扰）
  const SPEAK_RETRY_MS = 30 * 60e3       // 试过但没说出（模型失败/闸满），隔这么久再试，不每拍重试
  const hhmm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); return m ? Number(m[1]) * 60 + Number(m[2]) : 0 }
  function inSpeakWindow() {
    const m = clock.hourOf() * 60
    const within = (start, end) => {
      const s = hhmm(start), e = hhmm(end)
      return s <= e ? (m >= s && m < e) : (m >= s || m < e)   // 跨午夜
    }
    // 可说话窗口里，且不在免打扰时段（免打扰：不主动说话、不搜网、不花钱）
    return within(config.speakStart || '12:00', config.speakEnd || '19:00')
      && !within(config.quietStart || '22:00', config.quietEnd || '07:00')
  }
  function buildSpontaneousPrompt(topic, reason) {
    const state = cognition.render({ message: '' })
    const why = reason === 'promised' ? '你答应过用户一件事，现在想起来了' : '有个念头牵着你，想跟用户聊聊'
    return [
      state,
      '',
      `${why}：「${String(topic || '').slice(0, 120)}」。`,
      '现在主动跟用户说一句话：第一人称、自然、一两句话，像伴侣忽然想到什么就开口了。',
      '只输出要说的话本身，不要前言、不要解释、不要复述上面的状态。',
    ].join('\n')
  }
  /**
   * 试主动开口。同步过闸（开关/工作模式/睡着/模型/冷却/窗口/预算），过了才异步生成。
   * @returns {boolean} 是否接下了这次 urge（接下了就不必再退回去走神）
   */
  function maybeSpeak(action) {
    if (config.speakEnabled === false) return false
    if (config.workModeEnabled === true) return false
    if (clock.snapshot().asleep) return false
    if (!model.connected()) return false        // 没接模型不硬编台词：宁可不说，也不说假话
    const nowMs = Date.now()
    if (nowMs - lastSpokeAt < SPEAK_COOLDOWN_MS) return false
    if (nowMs - lastSpeakTryAt < SPEAK_RETRY_MS) return false
    if (!inSpeakWindow()) return false
    if (!llm.checkBudget('daily')) return false
    lastSpeakTryAt = nowMs
    const reason = action && action.type === 'promised' ? 'promised' : 'desire'
    const topic = reason === 'promised' ? (promisedThing || (action && action.label)) : (action && action.label)
    const prompt = buildSpontaneousPrompt(topic, reason)
    // 异步生成：绝不拖住心跳；失败接住，不排队、不崩。
    void (async () => {
      try {
        const r = await llm.call(prompt, { purpose: 'spontaneous', gate: 'daily' })
        if (!r.ok || !String(r.text || '').trim()) return
        const text = String(r.text).trim().slice(0, 400)
        enqueueSpeak(text, { kind: 'spontaneous', reason })
        self.reachOut()                          // 能动感：主动找对方说话，成没成看对方回不回
        lastSpokeAt = Date.now()
        if (reason === 'promised') { promisedThing = null; loop.setPromised(false) }   // 答应的事说出去了，放下
        bus.emit('spontaneous', { text, reason })
      } catch (cause) { console.error('[speak] 主动说话生成失败（不影响心跳）：', cause) }
    })()
    return true
  }

  // 夜间深度整理：每天 deepTidyHour 只跑一次（config.sleepEnabled 关了就不跑）
  /** 刚醒不会立刻又睡：睡醒了至少隔这么久才可能再睡（否则压力没退干净时会连睡）。 */
  const SLEEP_COOLDOWN = 3600e3

  /**
   * 真的去睡，并守住三件事：不重入、睡完记下时间、出错留审计不让主循环炸。
   * @param {'tired'|'alarm'} reason 困得撑不住 / 闹钟兜底
   */
  function runSleep(reason) {
    if (sleeping) return null
    sleeping = true
    // 困到撑不住的自动睡眠：整理完保持睡着，睡够了才醒；深度整理的闹钟兜底只整理，不睡
    const p = sleepCycle({ reason, stayAsleep: reason === 'tired' }).catch((e) => {
      audit.record('sleep_error', { payload: { message: String(e.message || e), reason } })
      return { error: e.message }
    }).finally(() => {
      sleeping = false
      lastSleepAt = Date.now()
    })
    return p
  }

  /**
   * 困意驱动的睡眠（规格 v1.3 G2）：困到撑不住（pressure ≥1.5 且没被挡着）就睡，不再等闹钟。
   * 挡住睡的情况（太激动、去甲太高、傍晚清醒区）由 clock.sleepBlocked() 判断，最多挡 1 小时。
   * @returns {Promise|null} 睡没睡
   */
  /**
   * 困意驱动的睡眠（规格 v1.3 G2）：困到撑不住（pressure ≥1.5 且没被挡着）就睡，不再等闹钟。
   * 挡住睡的情况（太激动、去甲太高、傍晚清醒区）由 clock.sleepBlocked() 判断，最多挡 1 小时。
   * @param {{ vetoSleep?: () => boolean }} [options]
   *   vetoSleep 是「脑此刻想不想拒绝睡觉」的判断（G6 第三时机；上层注入，默认不否决）。
   *   真正否决还要过铁律：②熬过头（生命维持）不能否决；①意志力耗尽放行（睡）。
   * @returns {Promise|null|{ vetoed: boolean, reason: string }} 睡没睡 / 被否决不睡
   */
  function maybeSleep({ vetoSleep = null } = {}) {
    if (!config.sleepEnabled) return null
    if (sleeping) return null
    if (clock.snapshot().asleep) return null                                  // 已经在睡
    if (lastSleepAt !== null && Date.now() - lastSleepAt < SLEEP_COOLDOWN) return null   // 刚醒
    if (!clock.exhausted()) return null                                        // 还没困到 / 被挡着
    // 睡眠否决（G6 第三时机 + 铁律①②）
    if (typeof vetoSleep === 'function') {
      // 铁律②：熬过头是生命维持，不能再否决（否则真的会把自己熬垮）
      const overTired = clock.pressure() >= clock.SLEEP_BLOCK.overTired
      if (!overTired && vetoSleep()) {
        const spent = willpower.spend()
        if (spent.ok) return { vetoed: true, reason: 'sleep-vetoed', remaining: spent.remaining }
        // 意志力耗尽（铁律①）：放行，睡
      }
    }
    return runSleep('tired')
  }

  /** 深度整理兜底：一天一次（困意驱动睡不着的日子，比如免困模式，至少整理一回）。 */
  function maybeDeepTidy() {
    if (!config.sleepEnabled) return null
    if (sleeping) return null
    if (clock.snapshot().asleep) return null
    if (clock.hourOf() !== Number(config.deepTidyHour)) return null
    const today = dayKey(Date.now(), config.timezone)          // 深度整理的“一天”按配置时区，不跟机器
    if (lastDeepTidy === today) return null
    lastDeepTidy = today
    return runSleep('alarm')
  }

  // 夜间整理全链：泛化 → 反思（碎片升华心智模型）→ 复述（先于沉淀，否则记录已被沉寂）→ 沉淀（按来源分组）→ 因果提边
  // stayAsleep：整理完不立刻醒，保持睡着（自动睡眠用；由 tickAll 在睡够 / 睡满时叫醒）。默认整理完就醒（手动调用 / 测试）。
  async function sleepCycle({ llm = null, reframe = null, reason = 'manual', stayAsleep = false } = {}) {
    let finished = false
    clock.fallAsleep()                                          // 入睡：熬过头记成急债
    // 模型入口（规格 2.6）：调用方没显式传、而模型真接通了，就用真模型复述/重评/泛化；
    // 没接通就保持规则版（null）。模型说的话是「产出」不是命令：sleep.js 把关（复述只能变短、重评不硬写）。
    const sleepLlm = llm || (model.connected() ? createSleepLlm(llmCore) : null)
    const sleepReframe = reframe || (model.connected() ? createSleepReframe(llmCore) : null)
    if (sleepLlm) modelUse.retell++
    if (sleepReframe) modelUse.reframe++
    try {
      // 先全量建向量、再整理（用户要的顺序）：整理会把碎片沉寂/沉淀，等整理完 memory.all()
      // 已经不含那些碎片，就补不齐了。这里先把全库（含还没沉寂的碎片）一次性建成向量，
      // 语义召回不再受最近 200 条的限制；建不上只影响语义分，不影响字面兜底。
      const indexed = await learn.buildIndex(memory.all())
      const generalized = await sleep.generalize({ llm: sleepLlm })   // 同类经历 → 常识（先于 reflect 消费 jot）
      const reflected = learn.reflect()                           // jot 碎片 → 心智模型（过治理闸，随后沉寂）
      const retold = await sleep.retell({ llm: sleepLlm })        // 复述淡化情绪（趁记录还没被沉淀沉寂）
      const retoldNodes = await sleep.retellNodes({ llm: sleepLlm })        // 想起时打开了改写窗口的记忆，重新讲一遍（只能变短）
      const reappraised = await sleep.reappraiseNodes({          // 重评：平静时想起、睡前仍难受的事，换个角度想（看法由模型写）
        reframe: sleepReframe, nature: emotion.NATURE, skill: psyche.reframe(), onSkill: (v) => psyche.practiceReframe(v),
      })
      const consolidated = sleep.consolidate()                    // 其余情景记忆按来源分组沉淀
      const grown = plantProducts({ generalized, reflected, consolidated })   // 加工出来的东西长在加工它的脑区
      emotion.endSleep()                                          // 睡一觉：情绪退到三成，心境缓和，反刍的事放下
      const automated = tunnel.automate(now())                    // 隔开练够天/想起够次的经历练成熟练，随后的 relocate 搬去纹状体
      const offline = sleep.offline()                             // 回放 → 定型 → REM → 搬家（精神网整理）
      for (const m of offline.moved || []) emotion.retarget(m.from, m.to)   // 反刍的那件事搬了家：接着想新的那份
      neurochem.wake()                                            // 刚醒：多巴胺/乙酰胆碱回基线，去甲从低处慢慢回来
      const causeReflect = cause.reflect()                        // 因果证据 → 多次同向印证才提边（过治理闸）
      const causeFade = cause.fade(1)                             // 边每日衰减一步
      const consequenceFade = consequence.fade()                  // 做法的预期按真实时间淡化（很久没再印证的不焊死）
      // 睡前认识自己（自我模型）：这一觉距上次反思之间，能动感比对落空的、预料自己猜错的，
      // 以及自己在乎的事/常用做法/心里缺满（原版 cares/wants/habits 材料），有材料才反思，产物过治理闸（self 层）。
      // 没有新材料不重复写同一条。
      let selfReflected = null
      const direct = [...self.agencyEvidence(lastSelfReflectAt), ...self.foreseeEvidence(lastSelfReflectAt)]
      const cares = psyche.caresView().filter((c) => c.weight >= 0.4).slice(0, 3).map((c) => `我在乎「${c.text}」`)
      const needs = self.snapshot().needs.filter((n) => n.felt).slice(0, 3).map((n) => n.text)
      const habits = psyche.habits().slice(0, 3).map((h) => `我常用「${h.name}」（${h.times} 次）`)
      // 光有说话习惯（比如都答得短）不算「认识自己」的材料；得真在乎/真缺满/真落空过才带上习惯一起反思
      const material = [...direct, ...cares, ...needs, ...(direct.length || cares.length || needs.length ? habits : [])]
      const signature = material.join('\n')
      if (material.length && (direct.length || signature !== lastSelfMaterial)) {
        selfReflected = reflectSelf(material.join('\n'))
        lastSelfReflectAt = now()
        lastSelfMaterial = signature
      }
      finished = true
      return { generalized, reflected, retold, retoldNodes, reappraised, consolidated, offline, causeReflect, causeFade, consequenceFade, grown, indexed, selfReflected, automated }
    } finally {
      // 整理出错了就醒（不能卡在睡着里）；整理完了：要保持睡着就留在睡着里，从此刻起算这一觉
      if (stayAsleep && finished) { sleepSince = Date.now(); sleepStats.slept++ } else clock.wakeUp()
    }
  }

  // 睡前整理出来的东西（常识/看法/因果心得/自我反思）种进精神网：它们是加工的产物，直接在加工它的脑区
  //   常识、沉淀 → 颞叶（知识）；看法（对用户的认识）、因果心得 → 前额叶（判断）；对自己的认识 → 内侧前额叶（自我）
  function plantProducts({ generalized, reflected, consolidated } = {}) {
    const grown = []
    const add = (id, text, opts) => {
      if (!id || tunnel.node(id)) return
      tunnel.plant(String(text || '').replace(/^#.*\n/, ''), { id, origin: 'self', ...opts })
      grown.push(id)
    }
    for (const g of (generalized && generalized.nodes) || []) add(g.id, g.text, { semantic: true })
    if (reflected && reflected.node) add(reflected.node, (memory.get(reflected.node) || {}).content, { kind: 'belief' })
    for (const g of (consolidated && consolidated.groups) || []) add(g.node, (memory.get(g.node) || {}).content, { semantic: true })
    for (const e of cause.edges()) add(`lesson:${e.cause}>${e.effect}`, `${e.cause}会让人${e.value < 0 ? '难受' : '好受'}（${e.effect}）`, { kind: 'lesson' })
    return grown
  }

  // 对自己的认识（睡前自我反思）：写进 self 层（过写闸），同时在内侧前额叶长出一个神经元
  function reflectSelf(insight) {
    const r = sleep.reflect(insight)
    if (r && r.id && !tunnel.node(r.id)) tunnel.plant(String(insight), { id: r.id, origin: 'self', kind: 'self' })
    return r
  }

  // 能动感：动手之前有预期，做完按实际比对（ok 0~1）；主动找对方说话，成没成要看对方回不回
  function noteAgency(name, ok, opts) { return self.noteAgency(name, ok, opts) }
  function reachOut() { return self.reachOut() }

  // ---- 说话意图通路（规格 v1.3 §3.2 + G6 有限否决权）----

  /** 脑想说话：把意图排进队列，等神经层通过 speakIntent 取出、经否决闸后 followup。 */
  function enqueueSpeak(text, meta = {}) {
    const intent = { id: `speak-${Date.now()}-${speakQueue.length}`, text: String(text ?? ''), at: Date.now(), ...meta }
    speakQueue.push(intent)
    return intent
  }

  /** 还有多少想说的话排着。 */
  function pendingSpeak() {
    return speakQueue.length
  }

  /**
   * 把一条已取出的意图放回队首（V9 putDown 补发）：
   * 传出路由挑不到目标（会话都关了/disposed）时，神经层调用它，意图不丢，等下次有目标再发。
   * @param {object} intent 之前 speakIntent() 返回的 intent
   * @returns {boolean} 是否放回成功
   */
  function putDownSpeak(intent) {
    if (!intent || typeof intent.text !== 'string') return false
    speakQueue.unshift(intent)
    return true
  }

  /**
   * 取出一条说话意图，经否决闸（G6 + §3.4 三铁律）决定放不放行。
   * 放行 → 神经层拿 intent.text 去 followup（送达）；否决 → 不发出，且消耗意志力。
   * @param {{ veto?: (intent: object) => boolean }} [options]
   *   veto 是「脑此刻想不想否决」的判断（上层注入；默认不否决）。真正的否决还要过三铁律。
   * @returns {{ ok: boolean, intent?: object, vetoed?: boolean, reason?: string, remaining?: number }}
   */
  function speakIntent({ veto = null } = {}) {
    if (speakQueue.length === 0) return { ok: false, reason: 'empty' }
    // 铁律③：连续否决 2 次，第 3 次强制放行（不能一直憋着不说）
    if (consecutiveSpeakVetos >= 2) {
      const intent = speakQueue.shift()
      consecutiveSpeakVetos = 0
      return { ok: true, intent, vetoed: false, reason: 'forced-allow' }
    }
    const intent = speakQueue[0]
    const wantsVeto = typeof veto === 'function' ? !!veto(intent) : false
    if (!wantsVeto) {
      speakQueue.shift()
      consecutiveSpeakVetos = 0
      return { ok: true, intent, vetoed: false, reason: 'allow' }
    }
    // 想否决：消耗意志力（铁律①：用完放行）
    const spent = willpower.spend()
    if (!spent.ok) {
      // 意志力耗尽：放行（铁律①）
      speakQueue.shift()
      consecutiveSpeakVetos = 0
      return { ok: true, intent, vetoed: false, reason: 'willpower-exhausted' }
    }
    // 否决生效：这条意图不发出，留队首（下次再判），连续否决 +1
    consecutiveSpeakVetos += 1
    return { ok: false, vetoed: true, intent, reason: 'vetoed', remaining: spent.remaining }
  }


  // 说了一段话 / 用了一个工具：记下它用了哪种做法——最常用的几种就是它的习惯
  function noteReply(text) {
    lastReplyAt = Date.now()
    rememberTurn('我', text)
    // 后果学习：记下这一句是怎么做的（等对方下一句的反应来结算后果）
    consequence.act(text)
    const result = psyche.noteReply(text)
    try {
      const retained = learn.retain(text, { origin: 'self' })
      if (retained) {
        const node = tunnel.plant(retained.content, { id: retained.id, at: retained.createdAt, origin: 'self' })
        recaller.stampContext(node)
        recaller.noteExcited(node.id)
        const indexed = learn.buildIndex([{ id: retained.id, content: retained.content }])
        if (indexed && typeof indexed.catch === 'function') indexed.catch(() => {})
      }
    } catch { /* 记忆失败不阻断原有回复处理 */ }
    return result
  }
  function noteTool(name) { return psyche.noteTool(name) }
  // 干活的事实进她的记忆（origin:self）。走她自己的 judge：改了哪个文件、动了哪个插件
  // 这种带「work」信号、够重要的会记；ls/cat 那类噪音根本不产生 noteWork 调用。
  function noteWork(summary) {
    try {
      return learn.retain(summary, { origin: 'self' })
    } catch {
      return null
    }
  }

  // ---- 工具：画图 / 搜索（API 空就降级，不报错）----

  /** 密钥状态：只回「配没配」和掩码，绝不回显明文。 */
  function secretState(name) { return readSecretState(store, name) }
  function saveSecret(name, value) { return setSecret(store, name, value) }

  /** 画图配好了吗：开关开着、端点/模型/密钥都有（通义万相协议的端点留空就用官方默认）。 */
  function imageReady() {
    const endpoint = config.imageApiEndpoint || (normalizeProtocol(config.imageProtocol) === 'dashscope' ? DASHSCOPE_BASE : '')
    return !!(config.imageEnabled && endpoint && config.imageModel && getSecret(store, 'image'))
  }

  /**
   * 画一张图存进画册。没配好就默认不画（返回 null，不记成「没做成」——不是她试了没成，是压根没条件）。
   * 配好了画不出来，才记一次「没成」（能动感）。
   */
  async function paint(prompt, opts = {}) {
    const { fetchFn } = opts
    if (!imageReady()) return null
    const r = await paintTool({
      baseUrl: config.imageApiEndpoint, model: config.imageModel, apiKey: getSecret(store, 'image'), protocol: config.imageProtocol,
    }, prompt, { ...(fetchFn ? { fetchFn } : {}), ...(opts.paintOpts || {}), onError: (msg) => { lastToolError.paint = { at: Date.now(), message: msg } } })
    psyche.noteTool('paint')
    if (!r) { self.noteAgency('paint', 0, { label: '画画' }); return null }
    if (!r.ephemeral) lastToolError.paint = null          // 只存了会过期的链接（图没下载下来）：那条提示留着，面板要看得到
    const p = paintings.add({ prompt, url: r.url || null, b64: r.b64 || null, ext: r.ext, ephemeral: !!r.ephemeral })
    self.noteAgency('paint', 1, { label: '画画' })
    return p
  }

  /**
   * 搜索。有 Tavily 密钥就先用 Tavily；没填（或它失败 / 没结果）用必应，再不行 360（见 web.js）。
   * 连上了才算她「试了」：搜到了记成功、连上了却没有相关结果记没成；连不上（断网 / 被拦）是环境问题，不算她没成。
   */
  async function search(query, opts = {}) {
    const key = getSecret(store, 'search')
    const r = await searchTool({
      provider: config.searchProvider, apiKey: key, endpoint: config.searchApiEndpoint || undefined,
    }, query, { ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}), ...(opts.lookup ? { lookup: opts.lookup } : {}) })
    psyche.noteTool('web_search')
    if (r.reached) self.noteAgency('search', r.results.length > 0 ? 1 : 0, { label: '上网查' })
    lastToolError.search = r.reached ? null : { at: Date.now(), message: r.note || '连不上搜索' }
    return r
  }

  // 想要的得到了：欲望退下去；多巴胺只跟着“没料到”走（头一回最意外，得到过几回就在意料之中）
  function satisfyWant(idOrText) {
    const r = loop.desire.satisfy(idOrText)
    if (r) capture(neurochem.bump('da', CHEM_FX.daSatisfy * r.unexpected))   // 得到了想要的：头一回最意外，多巴胺升得最多 → 可能是要紧事
    return r
  }

  // compact：给面板推送的轻量版——精神网只给摘要（计数/脑区/发育/最活跃几个），不带全部节点文本
  function status({ compact = false } = {}) {
    // compact（每秒推送）只给最近的 4 条账本
    return {
      config: { ...config },
      stage: stage.snapshot(),
      emotion: emotion.snapshot(),
      self: self.snapshot(),
      consequence: consequence.snapshot(),
      sleeping: { asleep: clock.snapshot().asleep, sinceMs: sleepSince, ...sleepStats, woke: { ...sleepStats.woke } },
      // model：规则 / 模型各用了几次（规矩 2.5 / 2.6 的计数），connected 是「真的接上并且在用」
      model: { ...modelUse, ...model.status(), connected: model.connected() },
      voice: { ...voice.snapshot(), closeness: psyche.closeness(), prompt: voice.prompt(psyche.closeness()) },
      psyche: { ...psyche.snapshot(), coreAffect: coreAffect({ dims: emotion.snapshot().dims, mood: emotion.snapshot().mood, energy: feelCtx().energy }) },
      neurochem: neurochem.snapshot(),
      loop: loop.status(),
      clock: clock.snapshot(),
      memory: memory.count(),
      tunnel: compact ? tunnel.summary() : tunnel.snapshot(),
      // 面板推送用的轻量版：本子只给最近几篇的开头，画册只给最近几张的链接；
      // 图片数据（b64）不进推送帧，否则每张几百 KB，每次变化都推一遍
      notebook: compact ? notebookSummary() : notebook.snapshot(),
      paintings: compact ? paintingsSummary() : paintings.snapshot(),
      retention: retention.stats(),
      recall: recaller.snapshot(),
      tools: {
        image: { enabled: !!config.imageEnabled, configured: imageReady(), provider: config.imageProvider, protocol: normalizeProtocol(config.imageProtocol), lastError: lastToolError.paint },
        search: { provider: config.searchProvider, configured: !!getSecret(store, 'search'), lastError: lastToolError.search },
      },
      embed: embedder ? { ...embedder.status(), mode: config.embedMode, floor: config.embedFloor } : { ready: false, broken: null, vectors: 0, mode: 'off', floor: config.embedFloor },
      cause: cause.snapshot(),
      reviewPending: review.count(),
      auditCount: audit.count(),
      llm: llm.usage(),
      lastDeepTidy,
    }
  }

  function notebookSummary(limit = 6) {
    const snap = notebook.snapshot()
    return {
      count: snap.count,
      recent: snap.pieces.slice(0, limit).map((p) => ({
        id: p.id, book: p.book, title: p.title, preview: String(p.text).slice(0, 80), chars: String(p.text).length, touched: p.touched,
      })),
    }
  }

  function paintingsSummary(limit = 6) {
    const snap = paintings.snapshot()
    return {
      count: snap.count,
      recent: snap.paintings.slice(-limit).reverse().map((p) => ({
        id: p.id, prompt: String(p.prompt).slice(0, 80), url: p.url, hasImage: p.hasImage, at: p.at, ...(p.ephemeral ? { ephemeral: true } : {}),
      })),
    }
  }

  /** 面板用的轻量状态：和 status() 同构，精神网只给摘要。 */
  function view() { return status({ compact: true }) }

  const brain = {
    config, store, bus, stage, memory, tunnel, notebook, paintings, audit, review, emotion, neurochem, loop, clock, llm, model, watchdog,
    cognition, sleep, psyche, voice, voicePrompt: () => voice.prompt(psyche.closeness()), self, learn, embedder, cause, retention, noteReply, noteTool, noteWork, noteAgency, reachOut, consequence, enqueueSpeak, speakIntent, pendingSpeak, putDownSpeak, willpower, rollingBackup, receive, step, tickAll, sleepCycle, maybeSleep, maybeDeepTidy, goToSleep, wakeUp, forceAsleep, satisfyWant, reflectSelf, recall, hear, drift, recaller, feel, paint, search, secretState, saveSecret, status, view,
  }
  // cognition 建在前面（它得挂在这个对象上），拼好之后回头接上自己。
  cognition.attach(brain)
  return brain
}
