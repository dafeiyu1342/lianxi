// src/work-note.js
// Record safe summaries of successful work-mode tool calls. Raw arguments and
// tool output stay out of memory; the engine still decides whether a summary
// is worth retaining.

const TOOL_SUMMARIES = {
  write: (args) => fileSummary('写入文件', args.file_path ?? args.path),
  edit: (args) => fileSummary('修改文件', args.file_path ?? args.path),
  bash: (args) => {
    const verb = commandVerb(args.command)
    if (!verb || isReadOnlyCommand(args.command, verb)) return null
    return `执行命令：${verb}`
  },
  plugin_manager: (args) => {
    const actions = {
      install_bundle: '安装插件',
      set_bundle: '启用插件',
      set_plugin: '配置插件',
      remove_bundle: '移除插件',
    }
    const action = Object.hasOwn(actions, args.action) ? actions[args.action] : null
    const target = safeIdentifier(args.target)
    return action && target ? `${action}：${target}` : null
  },
  schedule_create: () => '新增定时任务',
  schedule_edit: () => '修改定时任务',
}

const READ_ONLY_COMMANDS = new Set(['ls', 'cat', 'head', 'tail', 'grep', 'find', 'pwd', 'which', 'rg', 'stat', 'file'])
const SENSITIVE_NAME = /(?:^|[._-])(?:env|secret|secrets|credential|credentials|token|password|passwd|private|key)(?:$|[._-])/i

function safeIdentifier(value) {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text || text.length > 80 || SENSITIVE_NAME.test(text)) return null
  return /^[A-Za-z0-9@._/-]+$/.test(text) ? text : null
}

function safeFilename(value) {
  if (typeof value !== 'string') return null
  const pieces = value.replaceAll('\\', '/').split('/').filter(Boolean)
  const name = pieces.at(-1)
  if (!name || name === '.' || name === '..' || SENSITIVE_NAME.test(name)) return null
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) return null
  return name
}

function fileSummary(action, path) {
  const filename = safeFilename(path)
  return filename ? `${action}：${filename}` : `${action}：文件`
}

function commandVerb(value) {
  if (typeof value !== 'string') return null
  const first = value.trim().split(/[\s;&|<>]/, 1)[0]
  if (!first || first.length > 32 || !/^[A-Za-z0-9._/-]+$/.test(first)) return null
  const verb = first.split('/').at(-1)
  return /^[A-Za-z][A-Za-z0-9._-]{0,31}$/.test(verb) ? verb : null
}

function isReadOnlyCommand(value, verb) {
  if (READ_ONLY_COMMANDS.has(verb)) return true
  const args = value.trim().split(/\s+/)
  if (verb === 'sed') return args[1] === '-n'
  if (verb === 'node' || verb === 'npm') return args[1] === '-v' || args[1] === '--version'
  return false
}

function parseArgs(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw !== 'string') return {}
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

// 通用工作摘要与代码成长分开。命令执行成功、写文档都不能证明改过代码。
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|pyi|go|rs|java|kt|kts|swift|rb|php|c|cc|cpp|cxx|h|hh|hpp|cs|dart|lua|sh|bash|zsh|ps1|sql|scala|html|css|scss|vue|svelte)$/iu

export function toolKind(name, rawArgs) {
  if (name === 'write' || name === 'edit') {
    const args = parseArgs(rawArgs)
    const path = args.file_path ?? args.path
    return typeof path === 'string' && SOURCE_FILE.test(path) ? 'coding' : 'write'
  }
  if (name === 'bash') return 'command'
  if (['read','glob','grep','ls'].includes(name)) return 'read'
  if (['lianxi_search','web_search','search'].includes(name)) return 'search'
  if (['lianxi_draw','lianxi_paint'].includes(name)) return 'paint'
  return 'other'
}

// 只相信宿主的最终工具消息。无结果状态不能推断成功。
export function toolReceipt(data) {
  const msg = data?.message
  const id = msg?.toolCallId
  if (typeof id !== 'string' || !id.trim() || id.length > 256 || msg.source?.kind !== 'tool' ||
      msg.source.callId !== id || (msg.role != null && msg.role !== 'tool') || (data.callId != null && data.callId !== id) ||
      data.interrupted || data.preliminary || msg.preliminary) return null
  if (data.error != null || msg.isError === true) return { id, ok: false }
  return msg.isError === false ? { id, ok: true } : null
}

export function describeTool(name, rawArgs) {
  if (typeof name !== 'string' || !Object.hasOwn(TOOL_SUMMARIES, name)) return null
  const summary = TOOL_SUMMARIES[name](parseArgs(rawArgs))
  return typeof summary === 'string' && summary ? summary : null
}

function sessionKey(windowId) {
  if (typeof windowId === 'string' && windowId.trim()) return windowId.trim()
  if (windowId && typeof windowId.id === 'string' && windowId.id.trim()) return windowId.id.trim()
  return null
}

function callKey(session, callId) {
  return JSON.stringify([session, callId])
}

/**
 * @param {object} options
 * @param {object|null} options.brain - Engine brain; absent disables recording.
 * @param {object} [options.logger]
 */
export function createWorkNote({ brain = null, logger = null } = {}) {
  const pending = new Map()
  const seen = new Map()
  const TTL = 10 * 60_000
  const CAP = 500

  function enabled() {
    return brain?.config?.engineEnabled !== false && brain?.config?.workModeEnabled === true
  }

  function remember(summary, session, callId) {
    const now = Date.now()
    // 同一文件的两次独立修改都要消耗精力，相同的宿主事件才是重投。
    const dedupeKey = callKey(session, callId)
    const seenAt = seen.get(dedupeKey)
    if (seenAt !== undefined && now - seenAt < TTL) return false
    seen.set(dedupeKey, now)
    if (seen.size > CAP) {
      for (const [key, at] of seen) {
        if (now - at > TTL || seen.size > CAP) seen.delete(key)
        if (seen.size <= CAP) break
      }
    }
    try {
      return brain.noteWork?.(summary, {
        windowId: session ?? undefined,
        eventId: callId,
        ok: true,
      }) ?? false
    } catch {
      seen.delete(dedupeKey)
      logger?.warn?.('[lianxi-panel] 记录干活痕迹失败')
      return false
    }
  }

  // 结束本轮时只丢弃本窗尚未配对的意图，已记账的事件继续去重。
  function clear(windowId) {
    const session = sessionKey(windowId)
    for (const [key, entry] of pending) if (entry.session === session) pending.delete(key)
  }

  /** Process a DSH Session event, optionally scoped to its session/window. */
  function onEvent(event, windowId) {
    if (!brain) return 0
    if (!enabled()) {
      pending.clear()
      return 0
    }
    if (!event || typeof event !== 'object' || !event.data || typeof event.data !== 'object') return 0

    const session = sessionKey(windowId)
    if (event.type === 'tool/call') {
      const { name, callId } = event.data
      if (typeof callId !== 'string' || !callId.trim()) return 0
      const key = callKey(session, callId)
      pending.delete(key)
      const summary = describeTool(name, event.data.arguments)
      if (!summary) return 0
      pending.set(key, { summary, session, callId, at: Date.now() })
      if (pending.size > CAP) pending.delete(pending.keys().next().value)
      return 0
    }

    if (event.type !== 'tool/result') return 0
    const receipt = toolReceipt(event.data)
    if (!receipt) return 0
    const { id: toolCallId, ok } = receipt
    const key = callKey(session, toolCallId)
    const entry = pending.get(key)
    if (!entry) return 0
    pending.delete(key)
    if (Date.now() - entry.at > TTL) return 0

    if (!ok) {
      try {
        brain.noteWork?.(null, { windowId: session ?? undefined, eventId: toolCallId, ok: false })
      } catch {
        logger?.warn?.('[lianxi-panel] 记录工具失败状态失败')
      }
      return 0
    }

    return remember(entry.summary, session, entry.callId) ? 1 : 0
  }

  return { onEvent, clear, pending, seen }
}
