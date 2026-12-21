// src/loop/boredom.js
// 无聊 —— 内循环的「没事找事」驱动（对齐虚穹枢 boredom.js 语义）。
//
// 机制：
//   - engagement（被抓住的程度 0~1）：正在处理事情 / 有新鲜事 → 高，不无聊
//   - 无聊：没被抓住就涨（每小时 +perHour），被抓住就退（reliefHalfMin 退一半）
//   - 到 wantAt → 生出欲望「找点新鲜的」
//   - 到顶 → 注意力松动，处理当前事情时惯性打折
//
// 这是她「闲着没事会自己找事做」的来源，让 urge 真正活起来。

export const BORED = {
  engagedAt: 0.35,    // 被抓住到这个程度就不无聊
  perHour: 0.5,       // 完全没被抓住时，一小时长这么多
  reliefHalfMin: 5,   // 被抓住之后，无聊这么多分钟退一半
  wantAt: 0.3,        // 无聊到这个程度，开始想找点新鲜的
  want: '找点新鲜的',
  reliefAct: 0.5,     // 自己真做了件事（走神/开口）：无聊立刻退这么多（找着事做了）
}

export function createBoredom({ now = Date.now, emotion = null } = {}) {
  let bored = 0          // 无聊程度 0~1
  let lastStepAt = now() // 上一次步进时间

  // 被抓住的程度：由外部喂（当前事情/新刺激/多巴胺）
  let engagement = 0

  function setEngagement(v) {
    engagement = Math.max(0, Math.min(1, Number(v) || 0))
  }

  // 时间走一步：没被抓住就涨，被抓住就退
  function tick({ asleep = false } = {}) {
    const t = now()
    const gapMin = (t - lastStepAt) / 60e3
    if (!(gapMin > 0)) return bored
    lastStepAt = t
    if (asleep) return bored
    // 正常累计真实时间（隔太久也算，只是我们按真实小时数涨）
    const hours = gapMin / 60

    if (engagement < BORED.engagedAt) {
      // 没被抓住 → 无聊涨
      bored = Math.min(1, bored + BORED.perHour * (1 - engagement / BORED.engagedAt) * hours)
    } else {
      // 被抓住 → 无聊退（reliefHalfMin 退一半）
      bored = bored * Math.pow(0.5, gapMin / BORED.reliefHalfMin)
    }
    return bored
  }

  // 无聊到阈值 → 想找点新鲜的
  function wantsNovelty() {
    return bored >= BORED.wantAt
  }

  // 自己真做了件事（走神想了想 / 主动开口）：找着事做了，无聊立刻退一截。
  // 和「被抓住就退」是两条路：那条靠外部刺激持续喂 engagement，这条是一次性的结算。
  function relief(k = BORED.reliefAct) {
    const x = Math.max(0, Math.min(1, Number(k) || 0))
    bored = Math.max(0, bored * (1 - x))
    return bored
  }

  function level() {
    return bored
  }

  function snapshot() {
    return { bored, engagement, wantsNovelty: wantsNovelty() }
  }

  // 兼容旧的数值快照。离线期间没有在等待新鲜事，从恢复时开始计时。
  function loadState(state) {
    const level = typeof state === 'number' ? state : state?.bored
    bored = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0
    setEngagement(Number.isFinite(state?.engagement) ? state.engagement : 0)
    lastStepAt = now()
  }

  return { tick, setEngagement, wantsNovelty, relief, level, snapshot, loadState }
}
