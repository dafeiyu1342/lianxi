// src/loop/loop.js
// 内循环 —— 完整闭环（借鉴虚穹枢 musing.js + desire.js + boredom.js 语义）。
//
// 闭环：
//   urge → 概率醒来 → 规则选事做 → 累了歇 → 睡眠整理 → 再醒
//
// urge 的四种来源：
//   - restless：心绪乱/念头多
//   - promised：答应过用户的事
//   - desire：  想要什么（欲望）
//   - boredom：无聊
// 精力、压力和心情只调低自主活动。承诺仍按原规则优先。

import { createDesire, initiative } from './desire.js'
import { createBoredom, BORED } from './boredom.js'
import { dayKey, sameDay } from '../core/day.js'

const URGE_THRESHOLD = 0.3   // urge 超过这个值，才"有可能"醒来
const MAX_STEPS = 12         // 一段空闲时间最多做的事（对齐虚穹枢）

export function createLoop({ now = Date.now, random = Math.random, timezone = null, regulation = () => ({}) } = {}) {
  const resolveTimezone = () => (typeof timezone === 'function' ? timezone() : timezone) || null
  let restless = 0
  let promised = 0
  let due
  let resting = false
  let dueAtRest = false
  let nextWake = 0
  let lastMuseDay = ''
  let museCalls = 0
  let seekingNovelty = false
  const desire = createDesire({ now, regulation })
  const boredom = createBoredom({ now })

  // 四输入合成 urge：心绪 + 答应的事 + 欲望 + 无聊
  const ready = () => promised && (!due || due()) ? 1 : 0
  function urge(frame = regulation(), pull = desire.level(frame), priority = ready()) {
    const k = initiative(frame)
    return 1 - (1 - restless * k) * (1 - priority) * (1 - pull) * (1 - boredom.level() * k)
  }

  function setRestless(v) { restless = clamp(v, 0, 1) }
  function setPromised(v, isDue) { promised = v ? 1 : 0; due = isDue }

  // 想做的事：让欲望动起来（opts.wanting 是多巴胺的想要倍率，neurochem.effects().wanting）
  function want(text, opts) { return desire.want(text, opts) }

  function rest(minutes) {
    resting = true
    dueAtRest = !!ready()
    nextWake = now() + minutes * 60e3
    return { resting, nextWake }
  }

  // 醒来之后，用规则选一件要做的事（LLM 接上后走 llm 分支）
  function chooseAction(frame, priority) {
    // 优先级：答应过的事 > 被最强的欲望牵着走（机会 = 强度 × drift） > 走神（restless）
    if (priority) return { type: 'promised', label: '答应过的事' }
    const d = desire.pulled(random, frame)
    // 低落时不主动开口。约定尚未到期时也只走神，避免临时问候抢占发送冷却。
    if (d && (promised || frame.valence < 0 || (d.text === BORED.want && !seekingNovelty))) {
      return { type: 'muse', label: d.text === BORED.want ? BORED.want : '安静想想' }
    }
    if (d) return { type: 'desire', label: d.text, desire: d }
    if (restless > 0.5) return { type: 'muse', label: '心里有事，走神想想' }
    // 无聊到想找新鲜：这也是走神的一种——带着「找点新鲜的」这个念头去想，
    // 不是干坐着（原来无聊把 urge 顶上来，醒来却选了 idle，这股 urge 白来）。
    if (boredom.wantsNovelty()) return { type: 'muse', label: BORED.want }
    return { type: 'idle', label: '安静待着' }
  }

  // 主循环一步：判断要不要醒来、醒来做什么。
  // asleep：睡着只推进时间（无聊不长、欲望的求不得/放下照常），不掷骰子、不选动作、不累加 museCalls。
  function tick({ asleep = false, pauseActions = false } = {}) {
    // 每日 musing 计数（对齐虚穹枢 noteMuse）
    const today = dayKey(now(), resolveTimezone())
    if (!sameDay(today,lastMuseDay)) { lastMuseDay = today; museCalls = 0 }

    // 无聊随真实时间走一步（没被抓住就涨；睡着不长）
    boredom.tick({ asleep })
    desire.tick()

    // 睡着：到此为止。原来睡着也掷 urge 骰子，museCalls 空转狂涨还返回 awake/urge。
    if (asleep) return { state: 'asleep', urge: urge() }

    // 「找点新鲜的」闭环：被抓住（engagement 够高）或无聊退到阈值以下 → 这欲望算满足了，
    // 别留着虚抬 desire.level/urge（原来只生不满足，无聊退了欲望还挂着、甚至在求不得窗口越长越高）。
    const engaged = boredom.snapshot().engagement >= BORED.engagedAt
    const seeking = !engaged && boredom.wantsNovelty()
    // 同一段无聊只结算一次。从忙碌到忙碌的每次心跳并不是新的满足。
    if (!seeking && seekingNovelty) desire.satisfy(BORED.want)
    if (seeking && !desire.has(BORED.want)) {
      desire.want(BORED.want, { amount: 0.5 })
    }
    seekingNovelty = seeking
    const frame = regulation()
    const priority = ready()
    const drive = urge(frame, desire.level(frame), priority)

    // 只让休整期间刚到期的约定提前唤醒，已检查过的约定仍遵守下一次复查时间。
    if (resting && !pauseActions && priority && !dueAtRest) resting = false
    if (resting) {
      if (now() >= nextWake) {
        resting = false
        return { state: 'awake', urge: drive, action: null, reason: 'wake-up' }
      }
      return { state: 'resting', nextWake, urge: drive }
    }

    // 醒着：urge 超过阈值 + 概率命中，才"起身做事"
    if (!pauseActions && drive > URGE_THRESHOLD && random() < drive) {
      museCalls++
      const action = chooseAction(frame, priority)
      return { state: 'awake', urge: drive, action, museCalls, reason: 'urge' }
    }

    return { state: 'awake', urge: drive, action: null, museCalls, reason: 'idle' }
  }

  function status() {
    const frame = regulation()
    const pull = desire.level(frame)
    return {
      resting, nextWake,
      urge: urge(frame, pull), restless, promised,
      desire: pull,
      desires: desire.snapshot(),
      desireState: { ...desire.state(), seekingNovelty },
      boredom: boredom.snapshot(),
      museCalls,
    }
  }

  function loadState(s) {
    if (!s) return status()
    restless = clamp(Number(s.restless) || 0, 0, 1)
    promised = s.promised ? 1 : 0
    resting = !!s.resting
    if (Number.isFinite(Number(s.nextWake))) nextWake = Number(s.nextWake)
    if (s.desireState) desire.loadState(s.desireState)
    if (s.boredom != null) boredom.loadState(s.boredom)
    seekingNovelty = s.desireState?.seekingNovelty ??
      (boredom.wantsNovelty() && boredom.snapshot().engagement < BORED.engagedAt && desire.has(BORED.want))
    return status()
  }

  return { urge, setRestless, setPromised, want, desire, boredom, rest, tick, status, loadState }
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}
