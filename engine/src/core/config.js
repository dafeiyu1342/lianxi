// src/core/config.js
// 配置模块（U1 铁律：配置与代码分离）
//
// 规则：
//   1. 配置存在 <dataRoot>/config.json，代码升级永不覆盖它
//   2. 缺配置项时用 DEFAULT 补齐，但不写回覆盖用户已有值
//   3. 精确字段合并（浅合并），绝不做「整段截断重写」
//   4. 敏感值（密钥）只存凭据库，不进 config.json

import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { basename, join, dirname } from 'node:path'
import { DEFAULT_CHAT_ENDPOINT } from './chat.js'
import { secretOrigin } from './secret-origin.js'

export const DEFAULT_CONFIG = {
  companionName: '鲢汐',         // 陪伴角色显示与自称名称（1–24 字，留空默认「鲢汐」）
  engineEnabled: true,
  museEnabled: true,
  speakEnabled: true,
  sleepEnabled: true,
  feelEnabled: true,
  liveMoodEnabled: true,
  perspectiveHintEnabled: false, // 由所有者显式启用固定的换位提示。
  emotionExpression: 'vivid',    // restrained | natural | vivid
  emotionSensitivity: 1.35,      // 0.5 ~ 2.0：情绪敏感度倍率（非工作模式）
  parallelJudgeEnabled: false,  // 仅允许相互独立的私聊并行等待判读，最多两条
  modelJudgeEnabled: true,       // 启用已连接对话模型读取潜台词/反话/吃醋
  stateInjectEnabled: true,
  selfSenseEnabled: true,        // 模型可按需读取当前感受。独立于历史记忆参考。
  creativeNotesEnabled: true,    // 仅允许当前私聊新增本地想法或画稿，不授权读本子或请求画图。
  autoEssayEnabled: false,       // 允许她在空闲时用走神额度写一篇随笔。
  autoEssayDailyLimit: 1,        // 按配置时区计算自动写作次数。0 只取消篇数限制，模型预算仍然有效。
  localDrawingEnabled: true,     // 鲢汐的离线画笔，与外部绘图服务独立。
  // 自动沉淀与按需翻档分别控制。旧数据不会仅因时间过去就成为已完成的事项。
  archiveEnabled: true,
  archiveAfterDays: 30,
  archiveRecallEnabled: true,
  selfEvolutionEnabled: false,   // 持续进化：默认关，需用户拍板（高危）
  skillAutoAdoptEnabled: false,  // 仅在原私聊采用通过固定回测的表达规则。
  skillModelReviewEnabled: false, // 本人单独授权后才允许已连接模型复核脱敏片段。
  skillDailyLimit: 30,           // 整理、起草、回测和采纳共享。0 暂停推进。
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
  // 辅助渠道仅使用 DSH 已注册服务。用途分别授权，日额另受原总预算约束。
  auxHostProvider: '',
  auxModel: '',
  auxMaxTokens: 800,
  auxJudgeEnabled: false,
  auxSleepEnabled: false,
  auxJudgeLimit: 30,
  auxSleepLimit: 10,
  // temperature：null = 不发（交给模型默认）。claude-sonnet-5.5 等新模型弃用了它，默认发 0.7 会 400。
  modelTemperature: null,
  // 工作时仍然感受、记忆和消耗脑力，暂停自主发言。
  workModeEnabled: false,
  // 管理员核实为同一人的私聊会话才可放在一组。缺省只共享心境，不共享对话。
  privateSessionGroups: [],
  // 意志力每日上限（规格 v1.3 §3.4 铁律①）：否决权一天最多否这么多次，用完放行。0 = 永不否决
  willpowerLimit: 3,
  // 三格滚动全量备份（规格 v1.3 Q4）：整个 dataRoot 每 backupIntervalHours 小时备份一次，三个槽位滚动。
  // 崩溃最多丢 backupIntervalHours 的数据（接受 12h）。
  backupEnabled: true,
  backupIntervalHours: 12,
  backupSlots: 3,
  bucketShares: { muse: 0.4, speak: 0.2, sleep: 0.2, feel: 0.2 },
  // 嵌入（语义召回）：local / cloud / off，本地与云端配置可并存并随时切换。
  //   local：本地 transformers 模型（默认 1024 维 Xenova/bge-large-zh-v1.5，无网免费）
  //   cloud：OpenAI 兼容 /embeddings 接口（独立密钥 secret:embed；未配齐时 fail-open 退回字面检索）
  //   off：只用字面+关键词检索
  embedMode: 'local',
  // 语义召回门槛：余弦相似度低于这个算意思不沾边（实测 0.55 附近，宁可多亮两件）
  embedFloor: 0.55,
  embedLocalModel: 'Xenova/bge-large-zh-v1.5',
  embedApiEndpoint: '',
  embedModel: '',
  embedDimensions: null,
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

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const PENDING = '.config.pending'
const ZERO = '0'.repeat(64)
const digest = bytes => bytes === null ? null : createHash('sha256').update(bytes).digest('hex')
const validHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const validName = value => typeof value === 'string' &&
  /^\.config-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.tmp$/.test(value)

function syncDirectory(dir) {
  if (process.platform === 'win32') return
  const fd = openSync(dir, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function readBytes(file) {
  let stat
  try {
    stat = lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  if (!stat.isFile()) throw new Error('invalid-config')
  return readFileSync(file)
}

function parse(bytes) {
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!object(data)) throw new Error('invalid-config')
  return data
}

function discard(path) {
  if (path) try { unlinkSync(path) } catch { /* 仅清理本次独占创建的临时文件 */ }
}

function stage(file, bytes) {
  const temp = join(dirname(file), '.config-' + randomUUID() + '.tmp')
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, bytes)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    return temp
  } catch {
    discard(temp)
    throw new Error('config-save-failed')
  }
}

function markerInfo(bytes) {
  if (!bytes || bytes.length > 1024) throw new Error('pending')
  const info = parse(bytes)
  const { prepared, backup, oldHash, newHash, recordHash, prevHash } = info
  if (Object.keys(info).length !== 6 || !validName(prepared) || !validHash(newHash) ||
      !validHash(recordHash) || !validHash(prevHash) || recordHash === ZERO || recordHash === prevHash ||
      (oldHash === null ? backup !== null : !validHash(oldHash) || !validName(backup) || backup === prepared)) {
    throw new Error('pending')
  }
  return info
}

// 标记完整落盘后才能发布配置。已存在的标记不允许被另一笔保存覆盖。
function mark(root, bytes) {
  const file = join(root, PENDING)
  const temp = stage(file, bytes)
  try { linkSync(temp, file) } finally { discard(temp) }
}

function finish(root, marker, committed, beforeCleanup) {
  const file = join(root, 'config.json')
  const pending = join(root, PENDING)
  const { prepared, backup, oldHash, newHash } = markerInfo(marker)
  const draft = join(root, prepared)
  const copy = backup && join(root, backup)
  const old = copy ? readBytes(copy) : null
  const next = readBytes(draft)
  const current = readBytes(file)
  if (digest(old) !== oldHash || !readBytes(pending)?.equals(marker)) throw new Error('pending')
  if (old !== null) parse(old)
  let action = 'cleanup'
  if (next !== null) {
    // 已有标记、尚未改名，或原来没有配置且已把新文件移回临时名。
    if (committed || digest(next) !== newHash || digest(current) !== oldHash) throw new Error('pending')
  } else if (!committed && copy && current?.equals(old) && lstatSync(file).ino === lstatSync(copy).ino) {
    // 回滚刚刚完成、标记尚未清除时再次中断。只认可与私有前像同一文件的原值。
    action = 'rollback'
  } else {
    if (digest(current) !== newHash) throw new Error('pending')
    parse(current)
    if (!committed) {
      if (copy) {
        // 用前像的硬链接原子替换，保留前像到标记清除为止。
        const restore = join(root, '.config-' + randomUUID() + '.tmp')
        linkSync(copy, restore)
        try { renameSync(restore, file) } finally { discard(restore) }
      } else renameSync(file, draft)
      syncDirectory(root)
      action = 'rollback'
    }
  }
  beforeCleanup?.()
  unlinkSync(pending)
  syncDirectory(root)
  discard(copy)
  discard(draft)
  return { recovered: true, action }
}

// 启动时须在 loadConfig 之前调用。旧库没有待恢复标记时不创建审计实例，不改变迁移顺序。
export function recoverConfig(root, store, auditOrFactory) {
  let opened = false
  try {
    const path = join(root, PENDING)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return { recovered: false }
    if (!stat.isFile() || stat.size > 1024 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw new Error('pending')
    store.exec('BEGIN IMMEDIATE')
    opened = true
    const marker = readBytes(path)
    const { recordHash, prevHash } = markerInfo(marker)
    const audit = typeof auditOrFactory === 'function' ? auditOrFactory() : auditOrFactory
    const verified = audit.verify()
    const last = store.prepare('SELECT op, record_hash, prev_hash, payload FROM audit_log ORDER BY id DESC LIMIT 1').get()
    if (verified?.ok !== true || verified.count !== store.prepare('SELECT count(*) AS n FROM audit_log').get().n ||
        audit.lastHash() !== (last?.record_hash ?? null)) throw new Error('audit')
    const tip = last?.record_hash ?? ZERO
    const committed = tip === recordHash
    if (committed ? last.op !== 'config_change' || last.prev_hash !== prevHash ||
        JSON.parse(last.payload)?.op !== 'config_change' : tip !== prevHash) throw new Error('audit')
    // 工厂初始化审计时可能需要补表，提交成功前不能丢弃恢复证据。
    return finish(root, marker, committed, () => {
      store.exec('COMMIT')
      opened = false
    })
  } catch {
    if (opened) try { store.exec('ROLLBACK') } catch {}
    throw new Error('config-recovery-failed')
  }
}

function withDefaults(saved,defaults=DEFAULT_CONFIG) {
  const current={...structuredClone(defaults),...saved}
  // 旧版明确关闭过状态注入的用户，升级时也默认关闭自省。之后分别控制。
  if (Object.hasOwn(defaults,'selfSenseEnabled') && !Object.hasOwn(saved,'selfSenseEnabled') &&
      saved.stateInjectEnabled === false) current.selfSenseEnabled=false
  return current
}

export function loadConfig(dataRoot = defaultDataRoot()) {
  return loadConfigWithSource(dataRoot).config
}

// 迁移密钥只看确实读出的旧字段。缺文件时允许先封存未配对的旧密钥，再创建默认配置。
export function loadConfigWithSource(dataRoot = defaultDataRoot(), {deferCreate=false}={}) {
  if (lstatSync(join(dataRoot, PENDING), { throwIfNoEntry: false })) throw new Error('config-recovery-failed')
  const file = join(dataRoot, 'config.json')
  let bytes = readBytes(file)
  if (bytes === null) {
    if (deferCreate) return {config:structuredClone(DEFAULT_CONFIG),stored:null,missing:true}
    // 首次创建也只发布完整的私有文件。另一个进程先创建成功时，读取它的版本。
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    const temp = stage(file, JSON.stringify(DEFAULT_CONFIG, null, 2))
    try {
      linkSync(temp, file)
      return {config:structuredClone(DEFAULT_CONFIG),stored:null}
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      bytes = readBytes(file)
    } finally { discard(temp) }
  }
  try {
    const stored = parse(bytes)
    return {config:withDefaults(stored),stored}
  } catch {
    console.error('[config] 配置损坏，使用默认值，保留原文件')
    return {config:structuredClone(DEFAULT_CONFIG),stored:null}
  }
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

// 允许宿主把发布动作放入同步审计事务。先备妥原始字节，事务失败时回滚不依赖再次分配磁盘空间。
export function commitConfig(patch, dataRoot = defaultDataRoot(), transaction, defaults = DEFAULT_CONFIG) {
  let prepared, backup, marker, installed = false, committed = false
  const file = join(dataRoot, 'config.json')
  try {
    if (!object(patch) || lstatSync(join(dataRoot, PENDING), { throwIfNoEntry: false })) throw new Error('invalid-config')
    const original = readBytes(file)
    // 保存必须直接读取磁盘；不能把 loadConfig 的损坏兜底值当作有效配置覆盖。
    const current = withDefaults(original === null ? {} : parse(original),defaults)
    const update = mergeNested(current, patch)
    // 部分更新只改网关时，自定义请求头（包括认证头）不能跟随到其他服务。
    if (Object.hasOwn(update,'chatApiEndpoint') && !Object.hasOwn(update,'chatHeaders') && current.chatHeaders) {
      const target = secretOrigin(update.chatApiEndpoint,DEFAULT_CHAT_ENDPOINT)
      if (!target || target !== secretOrigin(current.chatApiEndpoint,DEFAULT_CHAT_ENDPOINT)) update.chatHeaders = {}
    }
    for (const key of ['bucketShares', 'llmLimits']) {
      if (object(update[key]) && object(current[key])) update[key] = { ...current[key], ...update[key] }
    }
    const bytes = Buffer.from(JSON.stringify({ ...current, ...update }, (_, value) => {
      if (['undefined', 'function', 'symbol'].includes(typeof value) ||
          (typeof value === 'number' && !Number.isFinite(value))) throw new Error('invalid-config')
      return value
    }, 2))
    const next = parse(bytes)
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    prepared = stage(file, bytes)
    if (transaction && original !== null) backup = stage(file, original)
    const publish = receipt => {
      if (!readBytes(prepared)?.equals(bytes) || (backup && !readBytes(backup)?.equals(original))) {
        throw new Error('config-readback-failed')
      }
      const previous = readBytes(file)
      if (original === null ? previous !== null : !previous?.equals(original)) throw new Error('config-changed')
      if (transaction) {
        const bytesToMark = Buffer.from(JSON.stringify({
          prepared: basename(prepared), backup: backup ? basename(backup) : null,
          oldHash: digest(original), newHash: digest(bytes), recordHash: receipt?.recordHash, prevHash: receipt?.prevHash,
        }))
        markerInfo(bytesToMark)
        mark(dataRoot, bytesToMark)
        marker = bytesToMark
        syncDirectory(dataRoot)
        if (digest(readBytes(file)) !== digest(original) || !readBytes(join(dataRoot, PENDING))?.equals(marker)) {
          throw new Error('config-changed')
        }
      }
      renameSync(prepared, file)
      prepared = null
      installed = true
      if (transaction) syncDirectory(dataRoot)
    }
    if (transaction) transaction(current, next, publish)
    else publish()
    if (!installed) throw new Error('config-save-failed')
    committed = true
    if (marker) {
      finish(dataRoot, marker, true)
      marker = null
    }
    return next
  } catch {
    if (marker && !committed) {
      try {
        finish(dataRoot, marker, false)
        marker = null
      } catch {
        console.error('[config] 配置恢复待核查，保留标记与原始材料')
      }
    }
    throw new Error('config-save-failed')
  } finally {
    if (!marker) {
      discard(prepared)
      discard(backup)
    }
  }
}

export function saveConfig(patch, dataRoot = defaultDataRoot()) {
  return commitConfig(patch, dataRoot)
}
