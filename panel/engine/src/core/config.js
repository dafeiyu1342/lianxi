// src/core/config.js
// 配置模块（U1 铁律：配置与代码分离）
//
// 规则：
//   1. 配置存在 <dataRoot>/config.json，代码升级永不覆盖它
//   2. 缺配置项时用 DEFAULT 补齐，但不写回覆盖用户已有值
//   3. 精确字段合并（浅合并），绝不做「整段截断重写」
//   4. 敏感值（密钥）只存凭据库，不进 config.json

import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'

export const DEFAULT_CONFIG = {
  engineEnabled: true,
  museEnabled: true,
  speakEnabled: true,
  sleepEnabled: true,
  feelEnabled: true,
  stateInjectEnabled: true,
  selfEvolutionEnabled: false,   // 持续进化：默认关，需用户拍板（高危）
  quietStart: '22:00',
  quietEnd: '07:00',
  speakStart: '12:00',
  speakEnd: '19:00',
  deepTidyHour: 4,
  dailyLimit: 30,               // 日常闸（对话/反思/整理）
  // 另一个独立闸（规格 v1.3 Q2）。0 = 不限。睡眠整理不占鲢汐的日常额度
  llmLimits: { sleep: 10 },
  // 真实模型（规格 2.5 / 2.6）：接上一个 OpenAI 兼容的 /chat/completions。
  //   modelEnabled  开关；关着就一律走规则版，不调任何接口
  //   chatApiEndpoint 留空 = 用内置默认端点（见 core/chat.js 的 DEFAULT_CHAT_ENDPOINT）
  //   chatModel     模型名，空 = 不算接上（各家模型名不同，猜不出来，必须填）
  //   密钥不在这里：存凭据库（secret:main）
  modelEnabled: true,
  chatApiEndpoint: '',
  chatModel: '',
  modelTimeoutMs: 60000,
  modelMaxTokens: 800,
  // temperature：null = 不发（交给模型默认）。claude-sonnet-5.5 等新模型弃用了它，默认发 0.7 会 400。
  modelTemperature: null,
  // 工作模式（面板总开关）：开着时她「放假」——神经接线不再把 user/message 转进脑，
  // 这些对话不进她的情绪、记忆、性格，她也不主动说话；DSH 的 agent 照常写代码。
  workModeEnabled: false,
  // 意志力每日上限（规格 v1.3 §3.4 铁律①）：否决权一天最多否这么多次，用完放行。0 = 永不否决
  willpowerLimit: 3,
  // 三格滚动全量备份（规格 v1.3 Q4）：整个 dataRoot 每 backupIntervalHours 小时备份一次，三个槽位滚动。
  // 崩溃最多丢 backupIntervalHours 的数据（接受 12h）。
  backupEnabled: true,
  backupIntervalHours: 12,
  backupSlots: 3,
  bucketShares: { muse: 0.4, speak: 0.2, sleep: 0.2, feel: 0.2 },
  // 嵌入（语义召回）：local / cloud / off。cloud 目前和 local 一样走本地 bge——
  // 云端嵌入这条路从来没实现过，写 cloud 会让人以为有另一条路。off = 只用字面+关键词检索。
  embedMode: 'local',
  // 语义召回门槛：余弦相似度低于这个算意思不沾边（实测 0.55 附近，宁可多亮两件）
  embedFloor: 0.55,
  timezone: null,               // null = 系统时区；IANA 名覆盖
  writeGate: 'warn',            // warn | enforce | off
  reviewEnabled: true,
  auditEnabled: true,
  encryptionEnabled: true,
  // 日志清理：实时显示、主循环每秒写审计，长期会让数据库膨胀。每类单独设保留天数，0 = 这一类永不清理。
  // 审计链是「压缩」不是删除（先追加已签名的检查点再删前缀，链不断）；知识层/自我层/锚点层/结构层一律不碰。
  retentionEnabled: true,
  retentionDays: { events: 30, evidence: 30, review: 90, audit: 180, contextual: 90 },
  // 画图：API 空 → 默认不画（fail-open）。API 密钥不在这里：存凭据库（secret:image）
  //   imageProtocol  openai    OpenAI 兼容的 /images/generations（OpenAI / 硅基流动 / 智谱等多数都兼容），同步
  //                  dashscope 阿里百炼的通义万相（文生图 V1 / V2，wan2.5 及以下），异步提交 + 轮询；
  //                            imageApiEndpoint 留空就用 https://dashscope.aliyuncs.com；结果链接 24 小时失效，会立刻下载转存
  imageEnabled: true,
  imageProvider: 'openai',      // openai | custom（只是换个名字标记）
  imageProtocol: 'openai',      // openai | dashscope
  imageApiEndpoint: '',
  imageModel: '',
  // 搜索：有 Tavily 密钥就先用 Tavily；没填（或它失败 / 没结果）就用必应，必应给不出相关的再试 360（免费，抓网页）。
  // 独立配置，不跟主对话模型共用密钥。'free' = 不用 Tavily。
  searchProvider: 'tavily',     // tavily | free
  searchApiEndpoint: '',
}

export function defaultDataRoot() {
  // 数据根目录：与代码目录分离（U2 铁律：数据与代码分离）
  // 优先环境变量，否则 ~/.lianxi-engine
  return process.env.LIANXI_DATA_ROOT || join(homedirSafe(), '.lianxi-engine')
}

function homedirSafe() {
  return process.env.HOME || process.env.USERPROFILE || '/tmp'
}

export function loadConfig(dataRoot = defaultDataRoot()) {
  const file = join(dataRoot, 'config.json')
  if (!existsSync(file)) {
    // 首次运行：写出默认配置（只写一次，此后永不覆盖）
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(DEFAULT_CONFIG, null, 2))
    return { ...DEFAULT_CONFIG }
  }
  let user = {}
  try {
    user = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // 配置损坏：不覆盖、不崩溃，用默认兜底并告警
    console.error(`[config] 配置损坏（${file}），用默认值兜底，不覆盖原文件`)
    return { ...DEFAULT_CONFIG }
  }
  // 浅合并：用户值优先，缺失项用默认补（但绝不写回）
  return { ...DEFAULT_CONFIG, ...user }
}

/**
 * 有一层嵌套的配置：改其中一个子字段时，其余子字段必须留着。
 * 浅合并（`{...current, ...patch}`）会把整个字典换掉，等于没声没响地丢了别的子字段。
 * 这里只对登记过的键做一层合并（它们的子字段是「各自独立的设置」）；别的字段仍是浅合并。
 */
export const NESTED_CONFIG = {
  retentionDays: null,        // 本身就是一层字典：{ 类别: 天数 }，合并即可
}

/** 把 patch 里那几个嵌套字段和现在的值合起来（只合并一层，只认登记过的键）。 */
export function mergeNested(current, patch) {
  const out = { ...patch }
  for (const key of Object.keys(NESTED_CONFIG)) {
    const pv = patch[key]
    if (pv === undefined || pv === null || typeof pv !== 'object' || Array.isArray(pv)) continue   // 不是对象：交给调用方自己的校验去拦
    const cv = current[key] && typeof current[key] === 'object' && !Array.isArray(current[key]) ? current[key] : {}
    out[key] = { ...cv, ...pv }
  }
  return out
}

export function saveConfig(patch, dataRoot = defaultDataRoot()) {
  // 精确字段合并，绝不整段重写（U1 铁律的落地）；嵌套的几项按 mergeNested 只合并一层
  const file = join(dataRoot, 'config.json')
  const current = loadConfig(dataRoot)
  const next = { ...current, ...mergeNested(current, patch) }
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(next, null, 2))
  return next
}
