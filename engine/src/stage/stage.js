// src/stage/stage.js
// 舞台（全局工作空间）——单实例大脑的注意力焦点。
//
// 三条通道（P2：舞台 source 分流）。原来是纯 FIFO、不分来源：宿主跑自动化任务脚本时，脚本输入和真人对话进同一个队列，
// 自动化任务会把舞台占满，真人说话被挤到队尾，她自己的自发行为永远轮不到。现在按来源分：
//
//   human       真人说的话。先进先出；**最高优先**，有人在等就一定先处理他。
//   self        她自己冒出来的念头（扣带回的「不对劲」是其中一种）。按拉力去争，**只在没有人等着的空档上台**。
//               拉力随时间淡下去（半衰 selfHalfMin），淡到 minPull 以下就算了；
//               上过台的同一件有「腻」的不应期（refractoryMin），不会反复占着舞台（原版的「越占越腻」）。
//   automation  自动化任务（定时 / 心跳 / 看门狗 / 轮询）的输入。**永远不上舞台**——它不是「另一个想法」，
//               是外部系统对大脑的调用。存在自己的通道里，与真人对话分开。
//
// 一次只处理一件（串行）：step() 每次取一件上台、返回它，处理完即下台，**绝不重复返回同一件**。
// 来源由调用方标；没标就是 human（兼容原来所有的调用）。标错 / 不认识的来源按 automation 处理（宁可不打扰她，
// 也不让一个拼错的标签冒充真人），并计数 invalidSource，不静默。
//
// 有界：每条通道都有上限，满了丢最旧的并计数（dropped），**不静默丢弃**。
//
// 注意：虚穹枢的「注意力竞争」（惯性、广播、注意图式、预料自己）比这精细得多；这里只做了「来源优先级 + 自己的念头按拉力争空档
// + 不应期」。惯性（正占着的更难被拉走）在这里没有意义——我们是离散的「一次处理一件」，没有「占着」的时长。

export const SOURCES = ['human', 'self', 'automation']

export const STAGE = {
  selfHalfMin: 10,      // 自己冒出的念头，拉力几分钟减半
  minPull: 0.1,         // 拉力降到这个以下就淡了，不再上台
  refractoryMin: 10,    // 同一件上过台，这么多分钟内不再上（越占越腻）
  maxSelf: 20,          // 自己的候选最多留几件
  maxHuman: 1000,       // 真人通道最多排几件（真人说话不会这么多；多了说明有东西在刷）
  maxAutomation: 200,   // 自动化通道最多留几件
}

const MIN = 60e3

/**
 * 把调用方给的来源标签规整成 human / automation（push 用；self 不走 push，走 offer）。
 * 没标 → human（兼容）；human / automation → 原样；其他一律 automation，并告诉调用方这是个无效标签。
 * @returns {{ source: 'human'|'automation', invalid: boolean }}
 */
export function normalizeSource(source) {
  if (source === undefined || source === null || source === '') return { source: 'human', invalid: false }
  if (source === 'human' || source === 'automation') return { source, invalid: false }
  return { source: 'automation', invalid: true }
}

export function createStage({ now = Date.now, limits = {} } = {}) {
  const cap = { ...STAGE, ...limits }
  let current = null        // 当前正在处理的一件
  let human = []            // 真人通道（FIFO）
  let automation = []       // 自动化通道（不上舞台，与真人对话分开）
  const offers = new Map()  // 自己的候选：key → { key, kind, label, pull, at, data }
  const refractory = new Map()   // key → 到什么时候之前不再上
  const dropped = { human: 0, self: 0, automation: 0 }
  const staged = { human: 0, self: 0 }
  const refused = { weak: 0, refractory: 0 }
  let invalidSource = 0

  const bounded = (list, max, which) => {
    while (list.length > max) { list.shift(); dropped[which]++ }
  }

  /**
   * 窗口输入。source：human（默认）/ automation。
   * @returns {{ ok: true, lane: 'human'|'automation', source: string, invalid?: true }}
   */
  function push(candidate) {
    const c = candidate && typeof candidate === 'object' ? candidate : {}   // null / 非对象：当作空输入，不抛
    const { source, invalid } = normalizeSource(c.source)
    if (invalid) invalidSource++
    const item = { ...c, source, ts: now() }
    if (source === 'automation') {
      automation.push(item)
      bounded(automation, cap.maxAutomation, 'automation')
    } else {
      human.push(item)
      bounded(human, cap.maxHuman, 'human')
    }
    return { ok: true, lane: source, source, ...(invalid ? { invalid: true } : {}) }
  }

  /**
   * 自己冒出来一个念头，去争舞台（扣带回的「不对劲」就是这样来的）。
   * key 相同的只留一份（拉力取新的）；拉力太弱、或者刚上过台还腻着，就不收。
   * @returns {{ ok: boolean, reason?: 'weak'|'refractory'|'invalid' }}
   */
  function offer(arg) {
    const { key, kind = 'thought', label = '', pull = 0, data = null } = arg && typeof arg === 'object' ? arg : {}
    const k = String(key ?? '').trim()
    const p = Number(pull)
    if (!k || !Number.isFinite(p)) return { ok: false, reason: 'invalid' }
    const t = now()
    if (p < cap.minPull) { refused.weak++; return { ok: false, reason: 'weak' } }
    if ((refractory.get(k) || 0) > t) { refused.refractory++; return { ok: false, reason: 'refractory' } }
    offers.delete(k)                                   // 换成最新的（也排到最后）
    offers.set(k, { key: k, kind, label: String(label).slice(0, 80), pull: Math.min(1, p), at: t, data })
    while (offers.size > cap.maxSelf) {
      // 满了：丢拉力最弱的（不是最旧的——刚冒出来的强念头不该因为先到的弱念头占位被挤掉）
      let weakest = null
      for (const o of offers.values()) if (!weakest || effective(o, t) < effective(weakest, t)) weakest = o
      offers.delete(weakest.key)
      dropped.self++
    }
    return { ok: true }
  }

  /** 候选此刻的拉力：随时间按半衰期淡下去。 */
  function effective(o, t = now()) {
    return o.pull * 0.5 ** (Math.max(0, t - o.at) / MIN / cap.selfHalfMin)
  }

  /** 淡到不值得上台的，清掉。 */
  function expire(t = now()) {
    for (const [k, o] of offers) if (effective(o, t) < cap.minPull) offers.delete(k)
    for (const [k, until] of refractory) if (until <= t) refractory.delete(k)
  }

  /**
   * 舞台走一步：取一件上台、返回它（没有就返回 null）。
   * 优先级：真人 > 自己的念头（拉力最大的）；自动化永远不上。睡着时（asleep）只处理真人，自己的念头不上台。
   */
  function step({ asleep = false } = {}) {
    const t = now()
    if (human.length) {
      const next = human.shift()
      current = { ...next, kind: next.kind || 'message', since: t }
      staged.human++
      return current
    }
    if (!asleep) {
      expire(t)
      let best = null
      for (const o of offers.values()) if (!best || effective(o, t) > effective(best, t)) best = o
      if (best) {
        offers.delete(best.key)
        refractory.set(best.key, t + cap.refractoryMin * MIN)   // 上过台了，腻一会儿
        current = { source: 'self', kind: best.kind, key: best.key, label: best.label, pull: Math.round(effective(best, t) * 1000) / 1000, data: best.data, ts: best.at, since: t }
        staged.self++
        return current
      }
    }
    current = null
    return null
  }

  function currentItem() {
    return current
  }

  /** 插到真人通道队首（下一件优先处理它）；来源是自动化的不能借此插队，照旧进自动化通道。 */
  function interrupt(arg) {
    const item = arg && typeof arg === 'object' ? arg : {}
    const { source, invalid } = normalizeSource(item.source)
    if (invalid) invalidSource++
    if (source === 'automation') return push({ ...item, source })
    human.unshift({ ...item, source, ts: now() })
    bounded(human, cap.maxHuman, 'human')
    return { ok: true, lane: 'human', source }
  }

  /** 真人通道里排着几件（和原来的 pending 同义）。 */
  function pending() {
    return human.length
  }

  /** 看一条通道（不取走）。 */
  function lane(name) {
    if (name === 'human') return human.map((x) => ({ ...x }))
    if (name === 'automation') return automation.map((x) => ({ ...x }))
    if (name === 'self') return [...offers.values()].map((o) => ({ ...o, pull: Math.round(effective(o) * 1000) / 1000 }))
    throw new Error(`没有这条通道：${name}（只有 ${SOURCES.join(' / ')}）`)
  }

  function snapshot() {
    expire()
    return {
      current: current ? { ...current } : null,
      pending: human.length,
      lanes: { human: human.length, self: offers.size, automation: automation.length },
      staged: { ...staged },
      dropped: { ...dropped },
      refused: { ...refused },
      invalidSource,
    }
  }

  return { push, offer, step, currentItem, interrupt, pending, lane, snapshot }
}
