// src/watch.js
// 状态变化检测 —— 决定「什么时候该推一帧」。
//
// 引擎的心跳是 1 秒一次，但绝大多数心跳什么都没变（情绪在慢慢回落，
// 一帧的变化量可能只有 1e-4）。如果每秒都推，面板就是 1Hz 刷新，
// 和轮询没区别，还更费流量。
//
// 所以这里做的是：按心跳采样，但只在「可感知的变化」出现时才推。
//
// 判据是「把整帧拍平，和上一次推出去的帧逐键比，差得够不够多」：
//   - 数字：面板显示两位小数，差值 > 0.005 才算变（整数差 1 自然超过）
//   - clock.hour：按「分钟」比（面板显示 HH:MM）
//   - gapHours：差值 > 0.01 小时（36 秒）才算变——它一直在涨，不设阈值每帧都在变
//   - 配置：任何字段不同就算变（设置面板要跟着它走）
//   - 每秒都在涨的毫秒计数、时间戳：不参与比较
// 不手写「要看哪些字段」的清单：引擎新增的心境/神经化学/欲望/脑区/性格/自我都自动被看见。
//
// 为什么不用「把数值取整成桶」：桶边界会误判。0 → 0.004 在
// Math.round(x / 0.005) 下跨了桶（0 落在 0 桶，0.004 落在 1 桶），
// 于是情绪刚冒头就推一帧。改成「和上一帧比差值」就没有这个问题：
// 0 → 0.004 差 0.004 < 0.005，不推。
//
// 另外把引擎的事件总线接上：有新的感受提交、有人说话，
// 立刻采样一帧，不等下一次心跳。

/** 面板显示精度：两位小数。差值要超过半个单位才算可感知。 */
const FLOAT_TOLERANCE = 0.005

/** gapHours 的容差：0.01 小时 = 36 秒。 */
const GAP_TOLERANCE = 0.01

/**
 * 不参与比较的键：每秒都在涨的毫秒计数、时间戳、会自己翻转的窗口标记。
 * 它们不显示在面板上（或显示的是别的派生值），拿来比较只会让每帧都被当成变化。
 */
const IGNORED = /(^|\.)(awakeMs|livedMs|debtMs|slowMs|lastSeen|last|born|at|lastSatisfied|freshWindowOpen|freshWindowOpenedAt)$/

/**
 * 把一帧状态拍平成 { 路径: 值 }，只留数字、字符串、布尔、null。
 * 数组按下标展开，所以「欲望排序变了」「新增了一条不对劲」都会被看见。
 * @param {unknown} value - 要拍平的值。
 * @param {string} path - 当前路径。
 * @param {Map<string, unknown>} out - 结果。
 * @returns {Map<string, unknown>} 同 out。
 */
function flatten(value, path = '', out = new Map()) {
  if (value === null || value === undefined) {
    out.set(path, null)
  } else if (Array.isArray(value)) {
    out.set(`${path}.length`, value.length)
    value.forEach((item, index) => flatten(item, `${path}[${index}]`, out))
  } else if (typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const next = path === '' ? key : `${path}.${key}`
      if (IGNORED.test(next)) continue
      flatten(child, next, out)
    }
  } else {
    out.set(path, value)
  }
  return out
}

/**
 * 这个键的容差。
 *   - 配置：任何差别都算变（设置面板要跟着它走）。
 *   - 现在几点：按「分钟」比（面板显示到分），不是按 0.005 小时（18 秒）。
 *   - gapHours：0.01 小时（36 秒）——它一直在涨，不设阈值每帧都在变。
 *   - 其余数字：面板显示两位小数，差值超过 0.005 才算变；整数差 1 自然超过。
 * @param {string} key - 路径。
 * @returns {number} 容差。
 */
function toleranceFor(key) {
  if (key.startsWith('config.')) return 0
  if (key === 'clock.gapHours') return GAP_TOLERANCE
  return FLOAT_TOLERANCE
}

/**
 * 一个键的值变没变。
 * @param {string} key - 路径。
 * @param {unknown} a - 上一帧的值。
 * @param {unknown} b - 这一帧的值。
 * @returns {boolean} 是否有可感知的变化。
 */
function valueMoved(key, a, b) {
  if (key === 'clock.hour') {
    // 0~24 带分钟的小数小时：面板显示 HH:MM，一分钟内的差别不算。
    return Math.floor(Number(a) * 60) !== Math.floor(Number(b) * 60)
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(b - a) > toleranceFor(key)
  }
  return a !== b
}

/**
 * 这一帧和上一帧比，面板上有没有东西真的变了。
 *
 * 不再手写一份「哪些字段要看」的清单：引擎往 status() 里加了心境、神经化学、欲望、
 * 脑区、性格、自我模型，清单就得跟着改，漏一个那一块就永远不会刷新。
 * 现在是把整帧拍平，逐键按容差比较，只忽略每秒都在涨的毫秒计数和时间戳。
 *
 * @param {any} previous - 上一次推出去的帧（第一次为 null）。
 * @param {any} next - 当前帧。
 * @returns {boolean} 是否有可感知的变化。
 */
export function hasPerceptibleChange(previous, next) {
  if (next === null || next === undefined) return false
  if (previous === null || previous === undefined) return true
  // 收件开始和提交时已有明确变化。相同版本仍须核对配置、画稿等独立字段。
  if (Number.isSafeInteger(previous.revision) && Number.isSafeInteger(next.revision) &&
      previous.revision !== next.revision) return true
  if (typeof previous.experience?.processing === 'boolean' && typeof next.experience?.processing === 'boolean' &&
      previous.experience.processing !== next.experience.processing) return true
  const before = flatten(previous)
  const after = flatten(next)
  if (before.size !== after.size) return true
  for (const [key, value] of after) {
    if (!before.has(key)) return true
    if (valueMoved(key, before.get(key), value)) return true
  }
  return false
}

/**
 * 状态观察者。
 *
 * 采样引擎状态，只在可感知的变化出现时通知订阅者。
 * 采样周期跟引擎心跳对齐（1 秒），但推送是变化驱动的。
 */
export class StatusWatcher {
  /**
   * @param {object} options
   * @param {() => any} options.read - 读当前状态。
   * @param {number} [options.intervalMs] - 采样周期。
   * @param {boolean} [options.coalesce] - 只读面板收到同次提交的连续通知时合并采样。
   */
  constructor({ read, intervalMs = 1000, coalesce = false }) {
    this.read = read
    this.coalesce = coalesce
    this.pendingMessage = null
    this.intervalMs = intervalMs
    this.started = false
    /** @type {Set<(status: any, reason: string) => void>} */
    this.subscribers = new Set()
    /** @type {NodeJS.Timeout | null} */
    this.timer = null
    /** 上一次推出去的帧（不是上一次采样的帧）。 */
    this.lastPushed = null
    /** 引擎事件总线的退订函数。 */
    this.offBus = []
  }

  /**
   * 订阅变化。
   * @param {(status: any, reason: string) => void} listener - 回调。
   * @returns {() => void} 退订。
   */
  subscribe(listener, initial) {
    this.pendingMessage = null
    if (this.started && this.subscribers.size === 0) this.resume(initial)
    this.subscribers.add(listener)
    return () => {
      this.pendingMessage = null
      if (this.subscribers.delete(listener) && this.subscribers.size === 0) this.pause()
    }
  }

  /**
   * 采样一帧，有可感知的变化才推给订阅者。
   * @param {string} reason - 推送原因。
   */
  publish(reason) {
    this.pendingMessage = null
    if (!this.subscribers.size) return
    const status = this.read()
    if (status === null) return
    // 没变就不推——这是「变化驱动」的核心。
    if (reason!=='profiles' && reason!=='custom-portraits' && !hasPerceptibleChange(this.lastPushed, status)) return
    this.lastPushed = status
    for (const listener of [...this.subscribers]) {
      try {
        listener(status, reason)
      } catch (cause) {
        console.error('[lianxi-panel] 订阅者出错：', cause)
      }
    }
  }

  /**
   * 立刻采样一次（不等周期）。
   * @param {string} [reason] - 推送原因。
   */
  sampleNow(reason = 'sample') {
    this.publish(reason)
  }

  // 重连只比较新连接的首帧，不保留上次连接的数据。
  resume(initial = this.read()) {
    this.lastPushed = initial
    this.timer = setInterval(() => {
      try {
        this.publish('tick')
      } catch (cause) {
        console.error('[lianxi-panel] 采样出错：', cause)
      }
    }, this.intervalMs)
    // 采样定时器不该拖住进程退出。
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  pause() {
    this.pendingMessage = null
    clearInterval(this.timer)
    this.timer = null
    this.lastPushed = null
  }

  start(bus) {
    if (this.started) return
    this.started = true
    if (this.subscribers.size) this.resume()

    // 引擎事件：新感受提交、有人说话——立刻采样，不等心跳。
    if (bus !== undefined && bus !== null && typeof bus.on === 'function') {
      const receipt = ['experience:processing', 'experience:committed', 'window:message']
      for (const type of [...receipt, 'conflict','studio:changed']) {
        this.offBus.push(bus.on(type, event => {
          // 只认同窗、同版本且没有其他同步监听者的连续回执。任何独立采样都会断开这组通知。
          const single = this.coalesce && receipt.every(name => bus.listenerCount?.(name) === 1)
          const previous = this.lastPushed
          const pending = this.pendingMessage
          if (single && pending && !pending.committed && type === 'experience:committed' &&
              event?.source === 'human' && pending.windowId === event.windowId && pending.revision === event.revision) {
            pending.committed = true
            return
          }
          if (single && pending?.committed && type === 'experience:processing' && event?.processing === false) {
            this.pendingMessage = null
            return
          }
          this.publish(`bus:${type}`)
          // 首帧和消息帧仍同步送达。只在消息帧已包含完成状态时标记，微任务仅清标。
          if (single && type === 'window:message' && event?.windowId && previous?.experience?.processing === true &&
              this.lastPushed?.experience?.processing === false && Number.isSafeInteger(previous.revision) &&
              this.lastPushed.revision === previous.revision + 1) {
            const token = {windowId:event.windowId, revision:this.lastPushed.revision}
            this.pendingMessage = token
            queueMicrotask(() => { if (this.pendingMessage === token) this.pendingMessage = null })
          }
        }))
      }
    }
  }

  /** 停止采样并退订总线。 */
  stop() {
    this.started = false
    this.pause()
    for (const off of this.offBus) {
      try {
        off()
      } catch {
        // 退订失败不该让插件卸载失败。
      }
    }
    this.offBus = []
    this.subscribers.clear()
  }
}

/**
 * 把一帧状态包成 SSE 的一行。
 * @param {object} frame - 要发的帧。
 * @returns {string} SSE 文本。
 */
export function sseFrame(frame) {
  return `data: ${JSON.stringify(frame)}\n\n`
}
