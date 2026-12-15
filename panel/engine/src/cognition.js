// src/cognition.js
// 「鲢汐此刻」——每轮喂给模型的那段东西。
//
// 为什么需要这一层：人设（persona）是静态的，写一次就不变了；她真正是谁，
// 取决于她此刻什么情绪、和这个人有多熟、正在惦记什么、这句话让她想起了什么。
// 这些只有引擎知道（情绪 13 维、亲近度、在乎的事、舞台、记忆库），
// 所以由引擎自己算出一段，交出去当作系统提示词的一部分，而不是让外面凭人设演。
//
// 三条硬规矩：
//   1. **有上限**。这不是把记忆库倒进 prompt 的地方：最多 {@link LIMITS.memories} 条、
//      每条最多 {@link LIMITS.memoryChars} 字、整段不超过 {@link LIMITS.total} 字。
//   2. **fail-open 到「只剩状态」**。召回炸了、情绪没算出来，那部分就跳过，
//      绝不能因为一块坏了导致整段消失（那样她就彻底失忆了）。
//   3. **不冒充用户**。记忆里的话是「她记得的事」，措辞要让人分得清：
//      那是她想起的，不是他刚才说的。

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
    host = b || null
    return api
  }

  // 同一句话在 TTL 内只召回一次：一轮里提示词可能被组装多次（重试、多步），
  // 每步都去算一遍语义召回既慢又没意义。
  let cache = { key: null, at: 0, seeds: [] }

  async function recallFor(message) {
    const q = String(message || '').trim()
    if (!q || !host?.learn?.recall) return []
    const t = now()
    if (cache.key === q && t - cache.at < LIMITS.ttlMs) return cache.seeds
    let seeds = []
    try {
      seeds = await host.learn.recall(q, { limit: LIMITS.memories * 2 })
    } catch {
      seeds = []
    }
    const rows = (Array.isArray(seeds) ? seeds : [])
      .filter((x) => x && typeof x.content === 'string' && x.content.trim())
      .slice(0, LIMITS.memories)
    cache = { key: q, at: t, seeds: rows }
    return rows
  }

  /**
   * 只出「状态」那半段，同步、不碰记忆。
   *
   * 为什么要有这个：系统提示词的 section 组装是**同步**的（`text` 是个返回字符串的
   * 函数，不能 await），而语义召回是异步的。所以这里出同步版，记忆那半段走
   * {@link prime} 预取——消息进来时先 prime，组装时 render 读缓存。
   * 缓存没热就只有状态，不会拖慢首轮，也不会编一条假记忆出来。
   *
   * @param {{ message?: string }} [input]
   * @returns {string}
   */
  function render({ message = '' } = {}) {
    const st = stateOf()
    const seeds = cache.key === String(message || '').trim() ? cache.seeds : []
    return compose(st, message, seeds)
  }

  /** 状态快照；读不出来就当空对象（不许因为读状态把整段弄没）。 */
  function stateOf() {
    if (!host || typeof host.status !== 'function') return null
    try {
      return host.status() || {}
    } catch {
      return {}
    }
  }

  /**
   * 组装的完整版：状态 + 记忆。异步，会把召回结果缓进 render 用的那份里。
   * @param {{ message?: string }} [input]
   * @returns {Promise<string>}
   */
  async function build({ message = '' } = {}) {
    const st = stateOf()
    if (st === null) return ''
    const seeds = await recallFor(message)
    return compose(st, message, seeds)
  }

  /**
   * 预取：消息进来了先算一次，组装时就能直接读到记忆。
   * 失败就算了——render 照样只出状态。
   * @param {string} message
   */
  async function prime(message) {
    try {
      await recallFor(message)
    } catch {
      // 预取失败不影响任何东西
    }
  }

  function compose(st, message, seeds) {
    if (st === null) return ''
    // 状态注入开关（设置 stateInjectEnabled）：关着就不把状态喂进对话上下文（整段不出）。
    if (st.config?.stateInjectEnabled === false) return ''
    const said = clip(message, 200)
    const lines = []
    lines.push('【鲢汐此刻】')
    lines.push('下面是你（鲢汐）自己的状态，由你的记忆和情绪算出来的，不是别人替你写的。顺着它说话，不用复述它，也不用宣布「我记得」。')
    if (said) lines.push('- 现在这句话：' + said)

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

    // —— 工作模式：干活的地方和闲聊分开 ——
    if (st.config?.workModeEnabled) {
      lines.push('- 你在工作模式：这里是写代码、改文件的地方，不在闲聊，也不把自己的情绪往这上面带。')
    }

    // —— 情绪 / 心境 ——
    const dims = strongest(st.emotion?.dims, LIMITS.dims)
    if (dims.length) {
      lines.push('- 情绪：' + dims.map(([k, v]) => `${k} ${pct(v)}`).join(' / '))
    }
    const mood = strongest(st.emotion?.mood, 2)
    if (mood.length) {
      lines.push('- 心境：' + mood.map(([k, v]) => `${k} ${pct(v)}`).join(' / '))
    }

    // —— 和这个人有多熟 ——
    const psyche = st.psyche || {}
    if (Number.isFinite(psyche.closeness)) {
      lines.push(`- 和他：${psyche.closenessText || ''}（${pct(psyche.closeness)}）`.replace('（）', ''))
    }

    // —— 她惦记的事 ——
    const cares = (Array.isArray(psyche.cares) ? psyche.cares : [])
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
      lines.push('- 他说话的样子：' + voice.style + '。越熟越自然地贴近他的节奏、长短、语气词和分寸，不要一下子硬学，也不要学他的粗口。')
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

    // —— 舞台上此刻浮着的东西（感受 / 身体 / 没整理的念头） ——
    const stageItems = (Array.isArray(st.stage?.items) ? st.stage.items : []).filter((i) => i && i.text)
    if (stageItems.length) lines.push('- 此刻心里浮着的：' + stageItems.slice(0, 3).map((i) => clip(i.text, 60)).join('；'))

    // —— 记忆：她想起的事 ——
    if (seeds.length) {
      lines.push('- 这句话让你想起（这是你的记忆，不是他刚才说的；用得着就用，用不着别提）：')
      lines.push('  发言时间是理解相对日期的锚，不等于事件发生日期；助手说过的话不代表用户确认，承诺不代表已经履行。')
      const dates = new Intl.DateTimeFormat('zh-CN', {
        timeZone: st.config?.timezone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
        weekday: 'long', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      })
      for (const s of seeds) {
        const source = s.origin === 'user' ? '用户发言' : s.origin === 'self' ? '助手发言' : '来源未知'
        const date = Number.isFinite(s.at) ? new Date(s.at) : null
        const time = date && Number.isFinite(date.getTime()) ? dates.format(date) : '时间未知'
        lines.push(`  · [${source}；发言时间：${time}] ` + clip(s.content, LIMITS.memoryChars))
      }
    }

    let text = lines.join('\n')
    if (text.length > LIMITS.total) text = clip(text, LIMITS.total)
    return text
  }

  const api = { build, render, prime, attach }
  return api
}
