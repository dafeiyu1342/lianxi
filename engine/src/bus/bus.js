// src/bus/bus.js
// 事件总线 —— 跨窗口实时感知的通道。
//
// 引擎负责一次性处理每条经历，订阅者只接收通知，不负责再次写入。

export function createBus() {
  const listeners = new Map()  // type -> Set<fn>

  function on(type, fn) {
    if (!listeners.has(type)) listeners.set(type, new Set())
    listeners.get(type).add(fn)
    return () => listeners.get(type)?.delete(fn)
  }

  function emit(type, payload) {
    const set = listeners.get(type)
    if (!set) return
    for (const fn of [...set]) {
      try {
        fn(payload)
      } catch (e) {
        console.error(`[bus] listener error on "${type}":`, e)
      }
    }
  }

  function once(type, fn) {
    const off = on(type, (p) => { off(); fn(p) })
    return off
  }

  function listenerCount(type) {
    return listeners.get(type)?.size ?? 0
  }

  return { on, once, emit, listenerCount }
}
