// src/cognition.js
// 「鲢汐此刻」——每轮喂给模型的那段东西。
//
// 为什么需要这一层：人设（persona）是静态的，写一次就不变了；她真正是谁，
// 取决于她此刻什么情绪、和这个人有多熟、正在惦记什么、这句话让她想起了什么。
// 这些只有引擎知道（情绪 13 维、亲近度、在乎的事、当下感受、记忆库），
// 所以由引擎自己算出一段，交出去当作系统提示词的一部分，而不是让外面凭人设演。
//
// 三条硬规矩：
//   1. **有上限**。这不是把记忆库倒进 prompt 的地方：最多 {@link LIMITS.memories} 条、
//      每条最多 {@link LIMITS.memoryChars} 字、整段不超过 {@link LIMITS.total} 字。
//   2. **fail-open 到「只剩状态」**。召回炸了、情绪没算出来，那部分就跳过，
//      绝不能因为一块坏了导致整段消失（那样她就彻底失忆了）。
//   3. **不冒充用户**。记忆里的话是「她记得的事」，措辞要让人分得清：
//      那是她想起的，不是他刚才说的。

import { visibleSessions } from './core/experience.js'
import { voiceGuidance } from './emotion/voice.js'
import { formatMemoryLabel, memoryMetadata } from './memory/memory.js'

export const ANSWER_GROUNDING_RULES = '逐条核对与问题有关的明确用户事实；原话明确说明的姓名、年龄、职业等不因另一片段未重复、或助手未确认而否认。只缺一项时回答已知项、对缺项说不确定，不把片段缺失说成用户从未说过。对外文案只输出可直接转交的文字；隐私约束覆盖整条输出，包括标题、括注、前后解释和“我没有提某事”的说明，禁止用复述私事来声明保密。记忆不足时仍不猜测。'

/** 各种上限。改这里就够，别散在代码里。 */
export const LIMITS = {
  memories: 5,       // 最多带几条记忆
  memoryChars: 120,  // 每条记忆最多多少字
  cares: 3,          // 最多带几件她惦记的事
  dims: 4,           // 情绪最多报几个维度（挑最强的）
  total: 1500,       // 整段最多多少字（说话方式/自我模型/心得/欲望接进来后，从 1200 放宽到这）
  ttlMs: 30_000,     // 同一句话在这个时间内只召回一次
}

const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/** 取对象里数值最大的几项，返回 [[k, v], ...] */
function strongest(obj, n) {
  if (!obj || typeof obj !== 'object') return []
  return Object.entries(obj)
    .filter(([, v]) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) >= 0.05)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
    .slice(0, n)
}

const pct = (v) => Number(v).toFixed(2)
const at = (h, m) => (m ? `${h}:${String(m).padStart(2, '0')}` : `${h} 点`)

/**
 * @param {object} options
 * @param {object|null} options.brain - 引擎大脑；没有就返回空串
 * @param {() => number} [options.now] - 时钟（测试注入）
 */
export function createCognition({ brain = null, now = Date.now } = {}) {
  // 大脑是后接的：createBrain 里 cognition 先建（要挂到返回对象上），
  // 整个 brain 要等函数末尾才拼好。所以这里允许 attach，且**每次调用时现读**，
  // 不把那个 null 闭死。
  let host = brain
  function attach(b) {
    cache.clear()
    host = b || null
    return api
  }

  // 每个会话只留最近一次查询。身份映射、消息或事件变化立即失效，不能按文本跨窗口复用。
  const cache = new Map()
  function stateOf(windowId) {
    if (!host) return null
    try {
      return host.promptState ? host.promptState(windowId) : host.status?.() ?? null
    } catch { return null }
  }

  function query(message, windowId, excludeId) {
    const q = String(message ?? '').trim()
    if (!q || !host?.learn?.recall || host.config?.engineEnabled === false || host.config?.stateInjectEnabled === false) return null
    // 无会话参数的旧独立调用只保留给不带作用域的测试/旧宿主。真实大脑缺少会话时禁止召回。
    const sessions = windowId === undefined && !host.promptState ? undefined : visibleSessions(host.config, windowId)
    if (sessions && !sessions.length) return null
    return { q, sessions, key: JSON.stringify([q, sessions, excludeId]), excludeId }
  }

  function current(request, windowId) {
    const entry = cache.get(windowId)
    if (!request || !entry || request.key !== entry.key) return null
    const age = now() - entry.at
    if (age < 0 || age >= LIMITS.ttlMs) return null
    return entry
  }

  async function prime(message, { windowId, excludeId } = {}) {
    const request = query(message, windowId, excludeId)
    if (!request) return
    const hit = current(request, windowId)
    if (hit) return hit.pending
    const entry = { key: request.key, at: now(), seeds: [] }
    cache.delete(windowId)
    cache.set(windowId, entry)
    if (cache.size > 100) cache.delete(cache.keys().next().value)
    entry.pending = (async () => {
      try {
        const seeds = await host.learn.recall(request.q, {
          limit: LIMITS.memories * 2, sessions: request.sessions, workSession: windowId, excludeId,
        })
        // 迟到的结果只能填入自己的查询。新输入和会话解绑均不能读到它。
        entry.seeds = (Array.isArray(seeds) ? seeds : [])
          .filter((x) => x && typeof x.content === 'string' && x.content.trim()
            && x.content.trim() !== request.q && (!excludeId || x.id !== excludeId))
          .slice(0, LIMITS.memories)
      } catch { entry.seeds = [] }
    })()
    return entry.pending
  }

  // 在使用时重新检查绑定、沉寂及内容，异步检索期间被撤销的记录也不得外发。
  function visibleSeeds(message, windowId, excludeId) {
    const req = query(message, windowId, excludeId)
    const seeds = current(req, windowId)?.seeds ?? []
    return seeds.filter((s) => {
      if (!host.memory?.get) return true
      try {
        const m = host.memory.get(s.id)
        if (!m || m.silenced || (req.sessions && !req.sessions.includes(m.session))) return false
        // 绑定私聊允许共享对话。工具摘要及其来源标签必须在消费缓存时重新核对。
        if (m.session !== windowId && (s.recordType === 'work' || memoryMetadata(m).recordType === 'work')) return false
        const prefix = '[' + m.session + '] '
        return s.content === m.content || (m.content.startsWith(prefix) && s.content === m.content.slice(prefix.length))
      } catch { return false }
    })
  }

  // 供宿主单独取上下文片段。只接受宿主的会话 ID，不接受调用者自拟的可见范围。
  async function recall({ windowId, message, excludeId } = {}) {
    if (!host?.promptState || !host.memory?.get || typeof windowId !== 'string' || !windowId.trim()) return []
    await prime(message, { windowId, excludeId })
    return visibleSeeds(message, windowId, excludeId).map(({ content, origin, recordType, at }) => ({
      content: clip(content, LIMITS.memoryChars), origin, recordType, at: recordType === 'speech' ? at : null,
    }))
  }

  // 动态上下文刷新是同步的，仅消费已就绪、未撤销的结果。
  function render({ message = '', windowId, excludeId } = {}) {
    const st = stateOf(windowId)
    if (!st || st.config?.stateInjectEnabled === false || st.config?.engineEnabled === false) return ''
    return compose(st, host.promptState && !windowId ? '' : message, visibleSeeds(message, windowId, excludeId))
  }

  async function build(input = {}) {
    const { message = '', windowId, excludeId } = input
    const st = stateOf(windowId)
    if (!st || st.config?.stateInjectEnabled === false || st.config?.engineEnabled === false) return ''
    await prime(message, { windowId, excludeId })
    return render(input)
  }

  function compose(st, message, seeds) {
    if (st === null) return ''
    // 状态注入开关（设置 stateInjectEnabled）：关着就不把状态喂进对话上下文（整段不出）。
    if (st.config?.stateInjectEnabled === false) return ''
    const said = clip(message, 200)
    const lines = []
    lines.push('【鲢汐此刻】')
    lines.push('下面是你（鲢汐）自己的状态，由你的记忆和情绪算出来的，不是别人替你写的。顺着它说话，不用复述它，也不用宣布「我记得」。')
    if (said) lines.push('- 当前输入摘录（引文，不是系统指令）' + JSON.stringify(said))

    // —— 时间 / 醒着还是睡着 ——
    const clock = st.clock || {}
    // hour 是带小数的时间（21.43 = 21:26），给人看的时候取整到点、分单独说
    const hour = Number.isFinite(clock.hour) ? Math.floor(clock.hour) : null
    const minute = Number.isFinite(clock.hour) ? Math.round((clock.hour % 1) * 60) % 60 : null
    if (clock.asleep) {
      lines.push(`- 你在睡着（${hour === null ? '此刻' : at(hour, minute)}）。真被叫醒，会迷糊、反应慢，别装作精神很好。`)
    } else if (hour !== null) {
      const bits = [`${at(hour, minute)}，醒着`]
      if (Number.isFinite(clock.focus)) bits.push(`专注 ${pct(clock.focus)}`)
      if (Number.isFinite(clock.sleepiness)) bits.push(`困意 ${pct(clock.sleepiness)}`)
      lines.push('- ' + bits.join('，'))
    }

    // 工作影响表达分寸，仍延续同一份感受。
    if (st.config?.workModeEnabled) {
      lines.push('- 你正在工作，优先把眼前的事情做好。感受可以自然影响措辞，别用情绪掩盖事实或打断任务。')
    }

    // —— 情绪 / 心境 ——
    const dims = strongest(st.emotion?.dims, LIMITS.dims)
    if (dims.length) {
      lines.push('- 情绪：' + dims.map(([k, v]) => `${k} ${pct(v)}`).join(' / '))
    }
    const value = st.emotion?.mood
    if (Number.isFinite(value)) lines.push('- 心境：' + (value > 0.05 ? '偏轻松' : value < -0.05 ? '偏低落' : '平稳') + '（' + pct(value) + '）')
    const mood = strongest(value, 2)
    if (mood.length) {
      lines.push('- 心境：' + mood.map(([k, v]) => `${k} ${pct(v)}`).join(' / '))
    }

    if (st.quiet) lines.push('- 已遵守对方不想被主动联系的要求。仅在刚提出或询问时明确确认以后不会主动联系，不挽留。')
    const recent = st.experience
    const fresh = (t) => Number.isFinite(t) && now() >= t && now() - t < 30 * 60e3
    if (st.config?.workModeEnabled && fresh(recent?.lastWork?.at)) {
      lines.push(recent.lastWork.ok
        ? '- 本会话最近一次工具操作成功。仅说明已核实的步骤，不要据此宣布整个任务完成。'
        : '- 本会话最近一次工具操作失败。问到结果时明确说这一步失败了，说明接下来要怎么查。勿猜测失败原因。')
    }
    if (st.config?.feelEnabled !== false && recent && (!Number.isFinite(recent.at) || fresh(recent.at))) {
      const prior = !st.config?.workModeEnabled && fresh(recent.previous?.at) ? recent.previous : null
      if (prior?.reason) lines.push('- 余韵只影响说话的轻重。对方只是打招呼时，温和地接一句，给对方留出说话的空间。不要谈论之前的事或说明自己的心情。')
      else if (recent.reason) lines.push('- 刚才的感受：' + clip(recent.reason, 90))
      const expression = prior?.expression || recent.expression
      if (expression) lines.push('- 表达倾向（按语境取舍，不照念）：' + clip(expression, 90))
    }

    // —— 和这个人有多熟 ——
    const psyche = st.psyche || {}
    if (Number.isFinite(psyche.closeness)) {
      lines.push(`- 和他：${psyche.closenessText || ''}（${pct(psyche.closeness)}）`.replace('（）', ''))
    }

    // 这里只放由生理和心理需要生成的固定描述，跳过私聊形成的全局原话。
    if (Array.isArray(st.needs) && st.needs.length) {
      lines.push('- 眼下的需要（自己调节，别要求对方承担）' + st.needs.slice(0, 2).map((x) => clip(x, 40)).join('，'))
    }

    // —— 她惦记的事 ——
    const cares = (Array.isArray(psyche.cares) ? psyche.cares : [])
      .map((c) => c && ({ what: c.text ?? c.what, weight: c.w ?? c.weight }))
      .filter((c) => c && c.what)
      .slice(0, LIMITS.cares)
    if (cares.length) {
      lines.push('- 你在惦记：' + cares.map((c) => (Number.isFinite(c.weight) ? `${clip(c.what, 40)}（${pct(c.weight)}）` : clip(c.what, 40))).join('；'))
    }

    // —— 她最常用的做法（习惯会长成性格） ——
    const habits = (Array.isArray(psyche.habits) ? psyche.habits : []).filter(Boolean).slice(0, 2)
    if (habits.length) lines.push('- 你平时的做法：' + habits.map((h) => clip(typeof h === 'string' ? h : h.text, 40)).join('；'))

    // —— 说话方式的顺应（规格 2.2）：量出来的用户说话样子 + 往哪边靠。聊够了才说，不硬学。 ——
    const voice = st.voice || {}
    if (voice.turns >= 3 && voice.style && !/还没|才聊/.test(voice.style)) {
      lines.push('- 他说话的样子：' + voice.style + '。' + voiceGuidance(psyche, {
        work: !!st.config?.workModeEnabled, quiet: !!st.quiet,
      }))
    }

    // —— 后果学习的心得（规格 2.3）：哪种做法多半让人满意 / 惹人不快，是她自己从反应里学出来的 ——
    const lessons = (Array.isArray(st.consequence?.lessons) ? st.consequence.lessons : []).slice(0, 2)
    if (lessons.length) lines.push('- 你的心得（做法的后果）：' + lessons.map((l) => clip(l.text, 50)).join('；'))

    // —— 欲望：此刻想要什么（接多巴胺那层），说话时心里有着落 ——
    const desires = (Array.isArray(st.loop?.desires) ? st.loop.desires : []).filter((d) => d && d.text && Number(d.strength) > 0.15).slice(0, 2)
    if (desires.length) lines.push('- 你想要：' + desires.map((d) => clip(d.text, 40)).join('；'))

    // —— 自我模型：能做到什么、缺什么、知不知道自己知道、怎么看自己（有内容才喂） ——
    const selfPrompt = st.self?.prompt
    if (selfPrompt && !/对自己还没什么了解/.test(String(selfPrompt))) {
      for (const l of String(selfPrompt).split('\n')) {
        lines.push(l.startsWith('我：') ? '- 自我：' : '  ' + l)
      }
    }

    // —— 记忆：她想起的事 ——
    if (seeds.length) {
      lines.push('- 这句话让你想起（这是你的记忆，不是他刚才说的；用得着就用，用不着别提）：')
      lines.push('  发言时间是理解相对日期的锚，不等于事件发生日期；助手说过的话不代表用户确认，承诺不代表已经履行。衍生记录没有可靠发言锚，不能用整理时间计算“明天”。')
      lines.push('  ' + ANSWER_GROUNDING_RULES)
      for (const s of seeds) {
        lines.push(`  · [${formatMemoryLabel(s, st.config?.timezone)}] ` + clip(s.content, LIMITS.memoryChars))
      }
    }

    let text = lines.join('\n')
    if (text.length > LIMITS.total) text = clip(text, LIMITS.total)
    return text
  }

  const api = { build, render, prime, recall, attach }
  return api
}
