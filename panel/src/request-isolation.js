// DSH 0.3.0-rc.4 和 0.4.0-rc.1 在 llm/stream 前冻结请求。仅适配已验证的实例方法，
// 不改原型、磁盘、会话事件或适配器。独立副本的 buildRequest 不匹配，仍走它自己的 slot。
import { createHash } from 'node:crypto'
import { preparing, requestBrief, withoutPrevious } from './lianxi-request.mjs'

const signatures = {
  buildRequest: ['7833829fbcb6fbcfef27c2d771e3adbdcdecf89a3ef7837f71185fad08128f42'],
  step: [
    'f3306a96bfe56b70eab5c6bb7523a8e60a4918ec60e55e97c6a080f209b65f96',
    '563a439fc859b22c8a6a19fa9c7760d5aced9dd605283353ac0dcc6c74979a61',
  ],
  summarize: [
    '3554bfe576defb0522e5674602c5c8539c79e97f8ebe67c25b0fc3e84e7b8d96',
    'fddbef71e54ac626f5317a097ea95857c9726fa0a7998a24ca995c37b6f38449',
  ],
}

function original(target, name) {
  if (!target || !Object.isExtensible(target) || Object.hasOwn(target, name)) return
  const fn = Object.getPrototypeOf(target)?.[name]
  if (typeof fn !== 'function') return
  if (signatures[name].includes(createHash('sha256').update(Function.prototype.toString.call(fn)).digest('hex'))) return fn
}

function install(target, name, method) {
  Object.defineProperty(target, name, { value:method, writable:true, configurable:true })
  return () => {
    if (Object.getOwnPropertyDescriptor(target, name)?.value === method) delete target[name]
  }
}

// 仅在构造此请求的同步调用内提供会话视图。append 等事件方法仍作用于真实会话。
function projectedAgent(agent, project) {
  const view = new Proxy(agent.session, {
    get(session, name) {
      if (name === 'deriveMessages') return () => project(session.deriveMessages(), session.surface.contentGeneration)
      const value = session[name]
      return typeof value === 'function' ? value.bind(session) : value
    },
  })
  return new Proxy(agent, {
    get(target, name) { return name === 'session' ? view : target[name] },
  })
}

export function isolateRequests(ctx, logger) {
  if (!ctx.agents?.list || !ctx.on) return
  let warned = false
  const bindings = new Map()
  const cleanup = []
  function attach(agent) {
    if (!agent || bindings.has(agent)) return
    const build = original(agent, 'buildRequest')
    if (!build || !original(agent, 'step') || agent.buildRequest !== build) return
    const state = {}
    function buildRequest(...args) {
      const current = state.ticket
      state.ticket = undefined
      if (this !== agent || !bindings.has(agent)) return build.apply(this, args)
      const position = args[3]
      const project = current && current.signal === args[5] && current.session === agent.session &&
        current.turn === position.turn && current.step === position.step
        ? current.brief.project : withoutPrevious
      return build.apply(projectedAgent(agent, project), args)
    }
    state.remove = install(agent, 'buildRequest', buildRequest)
    state.method = buildRequest
    bindings.set(agent, state)
  }

  function detach(agent) {
    const binding = bindings.get(agent)
    if (!binding) return
    bindings.delete(agent)
    binding.ticket = undefined
    binding.remove()
  }
  function dispose() {
    for (const agent of bindings.keys()) detach(agent)
    return Promise.all(cleanup.splice(0).reverse().map(off => off?.()))
  }

  try {
    cleanup.push(ctx.on('agent/created', ({agent}) => attach(agent)))
    cleanup.push(ctx.on('agent/disposed', ({agent}) => detach(agent)))
    for (const agent of ctx.agents.list()) attach(agent)
    if (ctx.get && ctx.inject) {
      const watcher = ctx.inject(['compaction'], scope => {
        const compaction = scope.compaction
        const summarize = original(compaction, 'summarize')
        if (!summarize) return
        scope.effect(() => install(compaction, 'summarize', function (input, ...rest) {
          const messages = withoutPrevious(input.messages)
          return summarize.call(this, messages === input.messages ? input : { ...input, messages }, ...rest)
        }))
      })
      cleanup.push(() => watcher.dispose())
    }
  } catch (error) {
    dispose()
    throw error
  }

  return {
    dispose,
    slot({ agent, session, signal, toolStep }) {
      const state = bindings.get(agent)
      if (!state || agent.buildRequest !== state.method) {
        // 未受测或被其他插件接管的循环不允许回落到持久快照。
        if (!agent?.buildRequest) return
        if (!warned) logger?.warn?.('[lianxi-panel] 请求入口不兼容，暂停动态参考')
        warned = true
        return false
      }
      // refreshContext 只刷新准入的注册项。受抑制、已撤权和过时的回合没有票据。
      state.ticket = undefined
      if (agent.session !== session || agent.phase?.kind !== 'running' ||
          !signal || signal.aborted || agent.phase.abort.signal !== signal) return false
      if (toolStep) return preparing
      const { turn, step } = agent.phase
      const brief = requestBrief(session.id, { signal, turn })
      const ticket = { session, signal, turn, step, brief }
      state.ticket = ticket
      // 此版本在同一同步栈内构造请求。被中止的刷新不得流入下一次重试。
      queueMicrotask(() => { if (state.ticket === ticket) state.ticket = undefined })
      return brief.slot
    },
  }
}
