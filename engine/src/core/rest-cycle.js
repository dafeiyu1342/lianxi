// 手动休息、自然睡醒与闹钟整理共用一个可中断任务。只有完整结算才登记完成日。
import { isDeepStrictEqual } from 'node:util'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { createSleepLlm, createSleepReframe, guardSleepCalls } from '../loop/sleep-llm.js'
import { getMeta, setMeta } from './store.js'
import { superseded } from '../memory/corrections.js'
import { dayKey, sameDay } from './day.js'

export function createRestCycle({
  store, config, now, lifetime, clock, experience, queuedInputs, sleep, auxiliary, model, llmCore,
  memory, learn, audit, willpower, tunnel, self, psyche, emotion, neurochem, cause, consequence,
  modelUse, settleOldMemories, pauseCreation,
}) {
  // 睡着的这一段（P2 浸泡测试里发现：原来 sleepCycle 入睡后立刻醒来，睡着的时间约等于 0，睡眠债永远还不掉——
  // 两天后压力涨到 3.5、债 32 小时，每小时一次无效的睡觉）。自动睡眠（困到撑不住）整理完保持睡着，
  // 睡到「困意退到 wakeAt 以下」或睡满 maxHours 才自然醒；用户发消息会把她叫醒（原版：被叫醒只按睡了多少恢复一部分）
  let sleepSince = null                                    // 这一觉从什么时候开始睡着的；没在自动睡眠里就是 null
  const sleepStats = { slept: 0, woke: { rested: 0, max: 0, called: 0 } }

  // 当日尝试只在本进程限次，跨重启只认已完成的闹钟整理。
  let attemptedTidy = null, activeTidy = null, sleepTask = null
  // 闹钟只整理，不改身体睡态。中止时同时撤销本轮已发请求。
  function leaveTidy() {
    if (!activeTidy) return false
    activeTidy = null
    sleepTask?.abort()
    return true
  }
  function interruptSleep({alarmOnly = false} = {}) {
    if (!alarmOnly) waitingBedtime = null
    if (leaveTidy() || alarmOnly || !sleepTask || sleepTask.signal.aborted) return
    sleepTask.abort()
    if (clock.snapshot().asleep) clock.wakeUp()
  }
  lifetime.signal.addEventListener('abort', interruptSleep, { once:true })
  let lastSleepAt = null    // 上次睡醒的时间：刚醒不会立刻又睡（规格 v1.3 G2）
  let lastSelfReflectAt = 0 // 上次睡前自我反思的时刻：只拿这之后的新证据，不重复反思同一批
  let lastSelfMaterial = '' // 上次睡前反思用的自我材料：没有新变化时不重复写同一条
  let sleeping = null       // 正在整理的任务，避免心跳和手动请求重入
  let waitingBedtime = null // 旧任务释放后到晚安回调执行前，仍可被唤醒取消

  // 批次先落 SQLite，定时快照可能尚未覆盖它。只记录位置，不缓存任何正文。
  const productFloor = 'alarm_products_after'
  const completedDay = 'alarm_completed_day'
  // 清理策略会删除到期的 contextual 行，其 rowid 可以重用。只看不会被它删除的产物层。
  const highWater = store.prepare("SELECT COALESCE(MAX(rowid),0) AS n FROM nodes WHERE layer IN ('knowledge','self')")
  const savedSleep = () => ({ ...sleep.state(), productThrough:highWater.get().n })

  function restoreDay() {
    const completed = getMeta(store, completedDay)
    if (completed !== null) sleep.completeTidy(completed)
    // 大图可能早于一次撤回或归档。恢复时以数据库中的原件状态为准。
  }
  function productsSinceSnapshot(snap) {
    const floor = getMeta(store, productFloor)
    if (floor === null) return []
    const start = Number(floor)
    const after = snap?.tunnel ? snap.sleep?.productThrough ?? start : start
    if (!/^\d+$/u.test(floor) || !Number.isSafeInteger(start) || !Number.isSafeInteger(after) || after < 0) {
      throw new Error('无效的整理位置')
    }
    return store.prepare(`SELECT n.rowid AS seq, n.id FROM nodes n WHERE n.rowid > ? AND n.silenced=0
      AND n.layer IN ('self','knowledge') AND EXISTS (SELECT 1 FROM memory_sources s WHERE s.child=n.id)
      ORDER BY n.rowid`).all(Math.max(start, after))
  }

  // 同分近邻按先到顺序贴合。把已提交的新摘要与后续经历按数据库写入顺序交错恢复。
  /** 睡着的这段结束，醒来。reason：rested 睡够了 / max 睡满了 / called 被叫醒。 */
  function wakeUpNow(reason) {
    waitingBedtime = null
    if (leaveTidy()) return true
    sleep.clearManualRest()
    if (!clock.snapshot().asleep) { sleepSince = null; return false }
    sleepTask?.abort()
    clock.wakeUp()
    experience.clearLingering?.()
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
    if (!config.engineEnabled || lifetime.signal.aborted || store.isOpen === false) return Promise.resolve(false)
    // 晚安可能刚好打断一批整理。等旧任务释放后再入睡，后来的唤醒和新消息优先。
    if (sleeping?.reason === 'alarm') {
      leaveTidy()
      const prior = sleeping
      // 排队只保留旧许可的信号，开关秒切不能让这次晚安借新许可补发原文。
      const request = { signal:auxiliary.selected('sleep')?.signal,day:attemptedTidy }
      waitingBedtime = request
      return prior.done.then(() => {
        if (waitingBedtime !== request) return false
        waitingBedtime = null
        return !queuedInputs.size && !experience.snapshot().processing && startManualSleep(request)
      })
    }
    return startManualSleep()
  }
  function startManualSleep(handoff) {
    if (!config.engineEnabled || lifetime.signal.aborted || store.isOpen===false) return Promise.resolve(false)
    if (clock.snapshot().asleep || sleeping || sleepTask) return Promise.resolve(false)
    sleeping = { reason:'manual',tidyDay:handoff?.day }
    return sleepCycle({ reason: 'manual', stayAsleep: true, auxPermit:handoff?.signal })
      .catch((e) => {
        if (lifetime.signal.aborted || store.isOpen === false) return null
        audit.record('sleep_error', { payload: { message: String(e.message || e), reason: 'manual' } })
        return null
      })
      .finally(() => { sleeping = null })
      .then((r) => r !== null && !r.interrupted && clock.snapshot().asleep)
  }

  /** 手动叫醒（用户起来了，她不用再睡）。@returns {boolean} 是否从睡着变成了醒着 */
  function wakeUp() {
    return wakeUpNow('called')
  }

  /**
   * 纯入睡：只把身体置成睡着，不跑整理链。
   * 供明确要求只休息、不做睡眠整理的调用方使用。
   * @returns {boolean} 是否从醒着变成了睡着
   */
  function forceAsleep() {
    if (clock.snapshot().asleep) return false
    leaveTidy()
    pauseCreation()
    clock.fallAsleep()
    if (sleepSince === null) sleepSince = now()
    return true
  }

  /** 睡着时每个心跳看一眼：睡够了（困意退到 wakeAt 以下）或睡满了就醒。 */
  function maybeWake(nowMs) {
    // 整理完成后再计自然醒。真人收件和主动叫醒仍直接走 wakeUpNow。
    if (sleepTask) return false
    if (!clock.snapshot().asleep) { sleepSince = null; return false }
    if (sleepSince === null) sleepSince = nowMs        // 重启后恢复出来就是睡着的：从这一刻起算
    if (!sleep.manualRestActive(nowMs) && clock.restedEnough()) return wakeUpNow('rested')
    if (nowMs - sleepSince >= clock.SLEEP.maxHours * 3600e3) return wakeUpNow('max')
    return false
  }

  // 记忆联想对激动度敏感。累到精力不足时减弱联想的强化作用。
  // 夜间深度整理：每天 deepTidyHour 只跑一次（config.sleepEnabled 关了就不跑）
  /** 刚醒不会立刻又睡：睡醒了至少隔这么久才可能再睡（否则压力没退干净时会连睡）。 */
  const SLEEP_COOLDOWN = 3600e3

  /**
   * 真的去睡，并守住三件事：不重入、睡完记下时间、出错留审计不让主循环炸。
   * @param {'tired'|'alarm'} reason 困得撑不住 / 闹钟兜底
   */
  function runSleep(reason) {
    if (sleeping) return null
    sleeping = { reason }
    // 困到撑不住的自动睡眠：整理完保持睡着，睡够了才醒；深度整理的闹钟兜底只整理，不睡
    sleeping.done = sleepCycle({ reason, stayAsleep: reason === 'tired' }).catch((e) => {
      if (lifetime.signal.aborted || store.isOpen === false) return { interrupted: true }
      audit.record('sleep_error', { payload: { message: String(e.message || e), reason } })
      return { error: e.message }
    }).finally(() => {
      sleeping = null
      lastSleepAt = now()
    })
    return sleeping.done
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
    if (sleeping || sleepTask) return null
    if (clock.snapshot().asleep) return null                                  // 已经在睡
    if (lastSleepAt !== null && now() - lastSleepAt < SLEEP_COOLDOWN) return null   // 刚醒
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
    if (!config.sleepEnabled || !config.engineEnabled || lifetime.signal.aborted || store.isOpen === false) return null
    if (sleeping || sleepTask) return null
    if (clock.snapshot().asleep) return null
    if (clock.hourOf() !== Number(config.deepTidyHour)) return null
    const today = dayKey(now(), config.timezone)          // 深度整理的“一天”按配置时区，不跟机器
    if (sameDay(today,sleep.state().lastDeepTidy) || sameDay(today,attemptedTidy) ||
        queuedInputs.size || experience.snapshot().processing) return null
    attemptedTidy = today
    return runSleep('alarm')
  }

  // 夜间整理全链：泛化 → 反思（碎片升华心智模型）→ 复述（先于沉淀，否则记录已被沉寂）→ 沉淀（按来源分组）→ 因果提边
  // stayAsleep：整理完不立刻醒，保持睡着（自动睡眠用；由 tickAll 在睡够 / 睡满时叫醒）。默认整理完就醒（手动调用 / 测试）。
  async function sleepCycle({ llm = null, reframe = null, reason = 'manual', stayAsleep = false, auxPermit } = {}) {
    if (sleepTask || !config.engineEnabled || lifetime.signal.aborted || store.isOpen===false) return { interrupted:true }
    let finished = false
    pauseCreation()
    const tidyOnly = reason === 'alarm' && !stayAsleep
    if (tidyOnly) clock.tick()
    const alarm = tidyOnly ? { day:dayKey(now(),config.timezone) } : null
    // 手动入睡也可在两个会话的归纳之间被打断。首次开始时保存位置，重试不向前挪。
    if (getMeta(store,productFloor)===null) {
      const start=String(highWater.get().n)
      setMeta(store,productFloor,start)
      if (getMeta(store,productFloor)!==start) throw new Error('整理起点未写入')
    }
    if (alarm) activeTidy = alarm
    else clock.fallAsleep()                                          // 入睡：熬过头记成急债
    // 模型入口（规格 2.6）：调用方没显式传、而模型真接通了，就用真模型复述/重评/泛化；
    // 没接通就保持规则版（null）。模型说的话是「产出」不是命令：sleep.js 把关（复述只能变短、重评不硬写）。
    sleepTask = new AbortController()
    const { signal } = sleepTask
    const current = () => !signal.aborted && config.engineEnabled && !lifetime.signal.aborted && store.isOpen !== false && (alarm
      ? alarm === activeTidy && config.sleepEnabled && !clock.snapshot().asleep &&
        !queuedInputs.size && !experience.snapshot().processing
      : clock.snapshot().asleep)
    // 让步和模型等待都可能遇到原话撤回。用等待前的版本复核，失败回执也不能跳过检查。
    async function waitForTidy(task) {
      if (!alarm) return task()
      const revision = memory.version()
      try { return await task() }
      finally {
        if (current() && !isDeepStrictEqual(revision, memory.version())) leaveTidy()
      }
    }
    const pause = alarm && (async () => {
      if (!current()) return false
      await waitForTidy(yieldTurn)
      return current()
    })
    const aux = auxiliary.selected('sleep')
    const target = aux ?? model
    // 已授权的辅助服务不可用也走暂缓路径，不能把同一份材料转给其他服务。
    const online = !!aux || (!target.autoPaused && target.connected())
    const connection = target.signal
    const guard = guardSleepCalls(() => current() && !auxPermit?.aborted &&
      (!online || (!connection?.aborted && !target.autoPaused && target.connected())), !!aux)
    const session = { call:(prompt, opts) => llmCore.call(prompt,{...opts,signal}) }
    const protect = call => guard(alarm && call ? input => waitForTidy(() => call(input)) : call)
    const sleepLlm = protect(llm || (online ? createSleepLlm(session) : null))
    const sleepReframe = protect(reframe || (online ? createSleepReframe(session) : null))
    if (sleepLlm) modelUse.retell++
    if (sleepReframe) modelUse.reframe++
    try {
      // 先全量建向量、再整理（用户要的顺序）：整理会把碎片沉寂/沉淀，等整理完 memory.all()
      // 已经不含那些碎片，就补不齐了。这里先把全库（含还没沉寂的碎片）一次性建成向量，
      // 语义召回不再受最近 200 条的限制；建不上只影响语义分，不影响字面兜底。
      settleOldMemories(true)
      const indexed = config.embedMode === 'off' ? 0 : await waitForTidy(() => learn.buildIndex(memory.all(),signal))
      if (!current() || (pause && !await pause())) return { interrupted: true }
      const pending = new Set()
      const products = sleepProducts()
      // 所有入睡路径都在本组提交后立即关联产物，下一组等待时才允许用户叫醒。
      const plant = products.plant
      const generalized = await sleep.generalize({ llm: sleepLlm, pending, pause, plant })   // 同类经历 → 常识（先于 reflect 消费 jot）
      if (!current()) return { interrupted: true }
      const reflected = pause ? await learn.reflectInTurns({ pending, pause, plant }) : learn.reflect({ pending, plant })
      if (!current()) return { interrupted:true }
      const retry = { pending, requireRetell:!!aux }
      const retold = await sleep.retell({ llm: sleepLlm, pause, ...retry })
      if (!current() || (pause && !await pause())) return { interrupted:true }
      const retoldNodes = await sleep.retellNodes({ llm: sleepLlm, current, ...retry })        // 想起时打开了改写窗口的记忆，重新讲一遍（只能变短）
      if (!current()) return { interrupted: true }
      const reappraised = await sleep.reappraiseNodes({          // 重评：平静时想起、睡前仍难受的事，换个角度想（看法由模型写）
        reframe: sleepReframe, current, ...retry, nature: emotion.NATURE, skill: psyche.reframe(), onSkill: (v) => psyche.practiceReframe(v),
      })
      if (!current()) return { interrupted: true }
      // 只有兜底闹钟分段。手动和自然入睡沿用整批提交的约定。
      let consolidated
      if (pause) {
        consolidated = await sleep.consolidateInTurns({ pause, plant, ...retry })
        if (!consolidated || !await pause()) return { interrupted:true }
      } else {
        consolidated = memory.transaction(() => sleep.consolidate(retry))
        for (const item of consolidated.groups ?? []) products.plant(item.node)
      }
      const grown = products.finish()
      emotion.endSleep()                                          // 睡一觉：情绪退到三成，心境缓和，反刍的事放下
      const automated = tunnel.automate(now())                    // 隔开练够天/想起够次的经历练成熟练，随后的 relocate 搬去纹状体
      const offline = sleep.offline({ pending })                             // 回放 → 定型 → REM → 搬家（精神网整理）
      for (const m of offline.moved || []) emotion.retarget(m.from, m.to)   // 反刍的那件事搬了家：接着想新的那份
      neurochem.wake()                                            // 刚醒：多巴胺/乙酰胆碱回基线，去甲从低处慢慢回来
      // 睡前认识自己（自我模型）：这一觉距上次反思之间，能动感比对落空的、预料自己猜错的，
      // 以及自己在乎的事/常用做法/心里缺满（原版 cares/wants/habits 材料），有材料才反思，产物过治理闸（self 层）。
      // 没有新材料不重复写同一条。
      const direct = [...self.agencyEvidence(lastSelfReflectAt), ...self.foreseeEvidence(lastSelfReflectAt)]
      const cares = psyche.caresView().filter((c) => c.weight >= 0.4).slice(0, 3).map((c) => `我在乎「${c.text}」`)
      const needs = self.snapshot().needs.filter((n) => n.felt).slice(0, 3).map((n) => n.text)
      const habits = psyche.habits().slice(0, 3).map((h) => `我常用「${h.name}」（${h.times} 次）`)
      // 光有说话习惯（比如都答得短）不算「认识自己」的材料；得真在乎/真缺满/真落空过才带上习惯一起反思
      const material = [...direct, ...cares, ...needs, ...(direct.length || cares.length || needs.length ? habits : [])]
      const signature = material.join('\n')
      const reflect = material.length && (direct.length || signature !== lastSelfMaterial)
      // 只有接手被打断闹钟的晚安继承原日。普通手动休息不预占当日定时任务。
      const tidyDay=alarm?.day ?? sleeping?.tidyDay
      // 因果证据、衰减和完成日期一起提交。整批失败不能提前报完成，重试也不能再衰减一次。
      const { causeReflect, causeFade, consequenceFade, selfReflected } = memory.transaction(() => {
        const causeReflect = cause.reflect()
        const causeFade = cause.fade(1)
        if (tidyDay) {
          setMeta(store, completedDay, tidyDay)
          if (getMeta(store, completedDay) !== tidyDay) throw new Error('整理日结回执未写入')
        }
        return { causeReflect, causeFade, consequenceFade:consequence.fade(), selfReflected:reflect ? reflectSelf(signature) : null }
      })
      if (reflect) {
        lastSelfReflectAt = now()
        lastSelfMaterial = signature
      }
      if (tidyDay) sleep.completeTidy(tidyDay)
      finished = true
      return { generalized, reflected, retold, retoldNodes, reappraised, consolidated, offline, causeReflect, causeFade, consequenceFade, grown, indexed, selfReflected, automated }
    } finally {
      sleepTask = null
      // 整理出错了就醒（不能卡在睡着里）；整理完了：要保持睡着就留在睡着里，从此刻起算这一觉
      if (alarm) {
        if (activeTidy === alarm) leaveTidy()
      } else if (stayAsleep && finished) {
        sleepSince = now()
        if (reason === 'manual') sleep.protectManualRest(sleepSince)
        sleepStats.slept++
      }
      else if (!signal.aborted && clock.snapshot().asleep) clock.wakeUp()
    }
  }

  // 睡前整理出来的东西（常识/看法/因果心得/自我反思）种进精神网：它们是加工的产物，直接在加工它的脑区
  //   常识、沉淀 → 颞叶（知识）；看法（对用户的认识）、因果心得 → 前额叶（判断）；对自己的认识 → 内侧前额叶（自我）
  function sleepProducts() {
    const grown = new Map()
    const add = (id, text, opts) => {
      if (!id || tunnel.node(id)) return
      const node = tunnel.plant(text.replace(/^#.*\n/, ''), { id, origin: 'self', ...opts })
      grown.set(id, node)
    }
    // 异步的下一阶段可能已经撤回原文，不能从旧回执把失效内容重新种回网络。
    const plant = id => {
      const row = memory.get(id)
      if (!row || !['knowledge','self'].includes(row.layer) || row.silenced || row.archived || row.verificationState==='rejected' ||
          superseded(row) || !memory.validParents(row)) return
      const belief = row.layer === 'self'
      if (belief ? !row.tags.includes('record:reflection') :
          !row.tags.includes('record:summary') && !row.tags.includes('record:generalization')) return
      add(id, row.content, belief ? { kind:'belief',at:row.createdAt } : { semantic:true,at:row.createdAt })
    }
    const finish = () => {
      for (const e of cause.edges()) add(`lesson:${e.cause}>${e.effect}`, `${e.cause}会让人${e.value < 0 ? '难受' : '好受'}（${e.effect}）`, { kind:'lesson' })
      // 已撤回的产物会被摘掉，复用空壳时引用的是 memId 而不是旧神经元编号。
      return [...grown].filter(([id,n]) => tunnel.node(n.id) === n && (n.memId || n.id) === id).map(([id]) => id)
    }
    return { plant, finish }
  }

  // 对自己的认识（睡前自我反思）：写进 self 层（过写闸），同时在内侧前额叶长出一个神经元
  function reflectSelf(insight) {
    const r = sleep.reflect(insight)
    if (r && r.id && !tunnel.node(r.id)) tunnel.plant(String(insight), { id: r.id, origin: 'self', kind: 'self' })
    return r
  }

  return {
    get tidying() { return activeTidy!==null },
    get waiting() { return waitingBedtime!==null },
    get busy() { return sleeping!==null },
    get alarm() { return sleeping?.reason==='alarm' },
    sleepSince:()=>sleepSince, sleepStats, savedSleep, restoreDay, productsSinceSnapshot, sleepProducts,
    onInput() { waitingBedtime=null; leaveTidy() },
    interruptSleep, leaveTidy, maybeWake, wakeUp, forceAsleep, goToSleep,
    maybeSleep, maybeDeepTidy, sleepCycle, reflectSelf,
  }
}
