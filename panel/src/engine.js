// src/engine.js
// 引擎宿主 —— 在 DSH 进程里把鲢汐跑起来，并把它的能力收敛成一份
// 「面板可以调用」的窄接口。
//
// 分工（刻意不把引擎对象整个交出去）：
//   - 状态面板只读：只有 status() 一条路，读的是内存快照，不碰磁盘。
//   - 设置面板写：只有 saveConfig(patch) 一条路，走引擎自己的
//     saveConfig()（精确字段合并，绝不整段重写）。
//   - 密钥：只暴露「配没配」和掩码，不回显明文；明文走单独一条写入口。
//
// 面板优先从包内的 engine/ 加载，宿主可显式指定 engineRoot（见 docs/DETAIL.md）。
// 加载失败时引擎保持 null，面板照常渲染，
// 只是每块都显示「引擎未加载」，不会把整个面板打成白屏。

import { join, dirname, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomInt } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createCustomPortraits } from './custom-portrait.js'

/** 引擎入口文件的相对路径。 */
const ENGINE_ENTRY = 'src/index.js'
// 与 DSH 的用户级技能目录保持一致。只接受宿主环境，前端和模型均不能指定文件路径。
export function userSkillRoot(home=process.env.DSH_HOME) {
  const base=home?.trim() ? home : join(homedir(),'.dsh')
  const expanded=base==='~' ? homedir() : /^~[\\/]/u.test(base) ? join(homedir(),base.slice(2)) : base
  return resolve(expanded,'skills')
}
const protocols = () => import('../engine/src/core/providers.js')

/** 本面板包的目录（src/ 的上一层）。 */
const PACKAGE_DIR = dirname(dirname(fileURLToPath(import.meta.url)))

// 只登记固定字段名。模型、渠道、端点、自定义请求头等一律不写入值，未知字段名也不得写入。
const MODEL_SETTINGS = ['modelEnabled', 'chatApiEndpoint', 'chatModel', 'chatChannel', 'chatHostProvider',
  'chatHeaders', 'modelTimeoutMs', 'modelMaxTokens', 'modelTemperature']
const AUX_KEYS = ['auxHostProvider','auxModel','auxMaxTokens','auxJudgeEnabled','auxSleepEnabled','auxJudgeLimit','auxSleepLimit']
const AUDIT_FIELDS = [
  ...AUX_KEYS,
  'companionName',
  'engineEnabled', 'museEnabled', 'speakEnabled', 'sleepEnabled', 'feelEnabled', 'liveMoodEnabled',
  'emotionExpression', 'emotionSensitivity', 'modelJudgeEnabled', 'parallelJudgeEnabled', 'perspectiveHintEnabled', 'stateInjectEnabled',
  'selfEvolutionEnabled', 'skillDailyLimit', 'skillAutoAdoptEnabled', 'skillModelReviewEnabled', 'autoEssayEnabled', 'autoEssayDailyLimit', 'quietStart', 'quietEnd', 'speakStart', 'speakEnd', 'deepTidyHour',
  'dailyLimit', 'llmLimits', 'bucketShares', 'embedMode', 'embedFloor', 'embedLocalModel',
  'embedApiEndpoint', 'embedModel', 'embedDimensions', 'timezone', 'writeGate',
  'reviewEnabled', 'auditEnabled', 'encryptionEnabled', 'imageEnabled', 'imageProvider', 'imageProtocol',
  'imageApiEndpoint', 'imageModel', 'searchProvider', 'searchApiEndpoint', 'retentionEnabled',
  'retentionDays', 'workModeEnabled', 'chatChannelName', 'chatChannels', 'chatDiscoveredModels',
  'archiveEnabled', 'archiveAfterDays', 'archiveRecallEnabled', 'selfSenseEnabled',
  'willpowerLimit', 'backupEnabled', 'backupIntervalHours', 'backupSlots',
  'creativeNotesEnabled', 'localDrawingEnabled',
  'chatAutoConnect', ...MODEL_SETTINGS,
]

function governanceValues(config, patch) {
  const result = {}
  for (const key of ['auxJudgeEnabled','auxSleepEnabled','selfEvolutionEnabled', 'skillAutoAdoptEnabled', 'skillModelReviewEnabled', 'autoEssayEnabled', 'reviewEnabled', 'auditEnabled', 'encryptionEnabled', 'retentionEnabled',
    'backupEnabled', 'archiveEnabled', 'archiveRecallEnabled', 'selfSenseEnabled', 'liveMoodEnabled', 'modelJudgeEnabled', 'parallelJudgeEnabled', 'perspectiveHintEnabled',
    'creativeNotesEnabled', 'localDrawingEnabled']) {
    if (Object.hasOwn(patch, key) && typeof config[key] === 'boolean') result[key] = config[key]
  }
  if (Object.hasOwn(patch, 'emotionExpression') && ['restrained', 'natural', 'vivid'].includes(config.emotionExpression)) {
    result.emotionExpression = config.emotionExpression
  }
  if (Object.hasOwn(patch, 'emotionSensitivity') && Number.isFinite(config.emotionSensitivity)
    && config.emotionSensitivity >= 0.5 && config.emotionSensitivity <= 2.0) {
    result.emotionSensitivity = config.emotionSensitivity
  }
  if (Object.hasOwn(patch, 'writeGate') && ['warn', 'enforce', 'off'].includes(config.writeGate)) result.writeGate = config.writeGate
  if (Object.hasOwn(patch, 'embedMode') && ['local', 'cloud', 'off'].includes(config.embedMode)) result.embedMode = config.embedMode
  if (Object.hasOwn(patch, 'imageProtocol') && ['openai', 'dashscope'].includes(config.imageProtocol)) result.imageProtocol = config.imageProtocol
  if (Object.hasOwn(patch, 'embedFloor') && Number.isFinite(config.embedFloor)
    && config.embedFloor >= 0.2 && config.embedFloor <= 0.95) result.embedFloor = config.embedFloor
  if (Object.hasOwn(patch, 'embedDimensions') && (config.embedDimensions === null
    || (Number.isSafeInteger(config.embedDimensions) && config.embedDimensions >= 64 && config.embedDimensions <= 4096))) {
    result.embedDimensions = config.embedDimensions
  }
  const budget = n => Number.isSafeInteger(n) && n >= 0 && n <= 1_000_000
  for (const key of ['auxJudgeLimit','auxSleepLimit','auxMaxTokens']) {
    if (Object.hasOwn(patch,key) && Number.isSafeInteger(config[key])) result[key]=config[key]
  }
  if (Object.hasOwn(patch, 'dailyLimit') && budget(config.dailyLimit)) result.dailyLimit = config.dailyLimit
  if (Object.hasOwn(patch, 'skillDailyLimit') && budget(config.skillDailyLimit) && config.skillDailyLimit <= 300) result.skillDailyLimit = config.skillDailyLimit
  if (Object.hasOwn(patch, 'autoEssayDailyLimit') && budget(config.autoEssayDailyLimit) && config.autoEssayDailyLimit <= 999) result.autoEssayDailyLimit = config.autoEssayDailyLimit
  if (Object.hasOwn(patch, 'willpowerLimit') && Number.isSafeInteger(config.willpowerLimit)
    && config.willpowerLimit >= 0 && config.willpowerLimit <= 100) result.willpowerLimit = config.willpowerLimit
  if (Object.hasOwn(patch, 'backupIntervalHours') && Number.isSafeInteger(config.backupIntervalHours)
    && config.backupIntervalHours >= 1 && config.backupIntervalHours <= 168) result.backupIntervalHours = config.backupIntervalHours
  if (Object.hasOwn(patch, 'backupSlots') && Number.isSafeInteger(config.backupSlots)
    && config.backupSlots >= 1 && config.backupSlots <= 10) result.backupSlots = config.backupSlots
  if (Object.hasOwn(patch, 'archiveAfterDays') && Number.isSafeInteger(config.archiveAfterDays)
    && config.archiveAfterDays >= 1 && config.archiveAfterDays <= 3650) result.archiveAfterDays = config.archiveAfterDays
  for (const [key, members, valid] of [
    ['llmLimits', ['sleep'], budget],
    ['bucketShares', ['muse', 'speak', 'sleep', 'feel'], n => Number.isFinite(n) && n >= 0 && n <= 1],
    ['retentionDays', ['events', 'evidence', 'review', 'audit', 'contextual'], n => budget(n) && n <= 3650],
  ]) {
    const values = {}
    for (const sub of members) {
      if (Object.hasOwn(patch[key] ?? {}, sub) && valid(config[key]?.[sub])) values[sub] = config[key][sub]
    }
    if (Object.keys(values).length) result[key] = values
  }
  return result
}

function auditConfig(brain, actor, patch, current, next) {
  const { store, audit } = brain
  const op = 'config_change'
  const payload = { op, actor, fields: AUDIT_FIELDS.filter(key => Object.hasOwn(patch, key)),
    before: governanceValues(current, patch), after: governanceValues(next, patch) }
  const expected = JSON.stringify(payload)
  const prior = audit.verify()
  const tip = audit.lastHash() ?? '0'.repeat(64)
  if (prior?.ok !== true || !Number.isSafeInteger(prior.count) ||
      prior.count !== store.prepare('SELECT count(*) AS n FROM audit_log').get().n) throw new Error('audit')
  const receipt = audit.record(op, { payload })
  const checked = audit.verify()
  const row = store.prepare('SELECT op, node_id, prev_hash, record_hash, payload FROM audit_log ORDER BY id DESC LIMIT 1').get()
  if (checked?.ok !== true || checked.count !== prior.count + 1 || row?.op !== op ||
      row.node_id !== null || row.payload !== expected || !receipt?.recordHash || row.record_hash !== receipt.recordHash ||
      row.prev_hash !== tip || receipt.prevHash !== tip || audit.lastHash() !== receipt.recordHash) {
    throw new Error('audit')
  }
  return receipt
}

// 其他子系统长期持有这个配置对象。就地替换数据属性，保留对象身份并避免调用继承的 setter。
function replaceConfig(live, values) {
  for (const key of Object.keys(live)) if (!Object.hasOwn(values, key)) delete live[key]
  Object.defineProperties(live, Object.getOwnPropertyDescriptors(values))
}

/**
 * 没有显式配置引擎目录时去哪里找。按顺序，第一个里面有 src/index.js 的就用：
 *   1. 面板包内的 engine/    —— 对外发布的形态：引擎内嵌在面板包里（panel/engine/），装完即用
 *   2. 面板包同级的 engine/   —— 本仓库的布局（engine/ 和 panel/ 并列）
 *   3. 面板包同级的 repo/     —— 开发工作区的布局
 *   4. <工作目录>/lianxi-engine-src —— 旧约定：把引擎拷到 DSH 启动目录下
 * 都没有就回到第 4 项（加载时会给出「引擎目录里没有 src/index.js：<路径>」，路径里能看出找的是哪儿）。
 * 装到 DSH 里后「工作目录」不可控，所以不能只靠第 4 项。
 *
 * @param {{ cwd?: string, packageDir?: string }} [options] packageDir 只给测试用：假装面板装在别处
 * @returns {string}
 */
export function defaultEngineRoot({ cwd = process.cwd(), packageDir = PACKAGE_DIR } = {}) {
  const candidates = [
    join(packageDir, 'engine'),
    join(packageDir, '..', 'engine'),
    join(packageDir, '..', 'repo'),
    join(cwd, 'lianxi-engine-src'),
  ]
  return candidates.find((dir) => existsSync(join(dir, ENGINE_ENTRY))) ?? candidates[candidates.length - 1]
}

/** 免密或宿主渠道桥接时的占位密钥（满足引擎 isModelReady 非空校验，但发 HTTP 请求时不当作 Bearer 发送）。 */
export const NO_KEY_PLACEHOLDER = 'auth-via-header-or-host'

/** 默认模型网关端点（与引擎 chat.js 保持一致）。 */
export const DEFAULT_CHAT_ENDPOINT = 'https://api.modelgo.ai/v1'

/** Private-session authorization is configured offline by an administrator. */
function publicConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return config
  const { privateSessionGroups: _privateSessionGroups, ...visible } = config
  return visible
}

function statusConfig(config) {
  const visible = publicConfig(config)
  if (!visible || typeof visible !== 'object' || Array.isArray(visible)) return visible
  // Status only carries known typed display settings. Profile metadata, free
  // strings, endpoints, private bindings, and future ad hoc config stay on /config.
  const safe = {}
  for (const key of [
    'engineEnabled', 'museEnabled', 'speakEnabled', 'sleepEnabled', 'feelEnabled', 'liveMoodEnabled', 'modelJudgeEnabled', 'parallelJudgeEnabled', 'perspectiveHintEnabled', 'stateInjectEnabled', 'selfEvolutionEnabled',
    'skillAutoAdoptEnabled', 'skillModelReviewEnabled', 'autoEssayEnabled', 'modelEnabled', 'workModeEnabled', 'reviewEnabled', 'auditEnabled', 'encryptionEnabled', 'retentionEnabled',
    'backupEnabled', 'imageEnabled', 'archiveEnabled', 'archiveRecallEnabled', 'selfSenseEnabled', 'creativeNotesEnabled','localDrawingEnabled',
  ]) if (typeof visible[key] === 'boolean') safe[key] = visible[key]
  for (const key of [
    'deepTidyHour', 'dailyLimit', 'skillDailyLimit', 'autoEssayDailyLimit', 'modelTimeoutMs', 'modelMaxTokens', 'modelTemperature', 'willpowerLimit',
    'backupIntervalHours', 'backupSlots', 'embedFloor', 'archiveAfterDays', 'emotionSensitivity',
  ]) if (Number.isFinite(visible[key])) safe[key] = visible[key]
  if (visible.embedDimensions === null || Number.isFinite(visible.embedDimensions)) safe.embedDimensions = visible.embedDimensions
  for (const key of ['quietStart', 'quietEnd', 'speakStart', 'speakEnd']) {
    if (typeof visible[key] === 'string' && /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(visible[key])) safe[key] = visible[key]
  }
  for (const [key, values] of Object.entries({
    embedMode: ['local', 'cloud', 'off'], writeGate: ['warn', 'enforce', 'off'],
    emotionExpression: ['restrained', 'natural', 'vivid'],
    imageProvider: ['openai', 'custom'], imageProtocol: ['openai', 'dashscope'], searchProvider: ['tavily', 'free'],
  })) if (values.includes(visible[key])) safe[key] = visible[key]
  for (const [key, members] of Object.entries({ llmLimits: ['sleep'], bucketShares: ['muse', 'speak', 'sleep', 'feel'], retentionDays: ['events', 'evidence', 'review', 'audit', 'contextual'] })) {
    const value = visible[key]
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const picked = Object.fromEntries(members.filter((name) => Number.isFinite(value[name])).map((name) => [name, value[name]]))
    if (Object.keys(picked).length) safe[key] = picked
  }
  return safe
}

const EXPERIENCE_REASON_BASES = [
  '感到开心与愉悦', '感到被在意与温暖', '感到有些欣慰与踏实', '心里有些恼火', '心里有些难受和低落',
  '心里有些牵挂和担心', '感到有些不安和紧张', '有些不好意思和自省', '心里有些愧疚', '心里有些孤单，想被陪着',
  '有些提不起劲', '有些意外', '陷入思索，节奏放慢', '情绪略有波动',
]
const SAFE_EXPERIENCE_REASONS = new Set([
  '收到图片', '收到表情包', '收到表情',
  '轻柔互动让低落稍稍缓和', '感到被温柔对待，心里暖了一点', '轻戳带来一点新鲜感',
  '留意到轻柔互动，心绪稍微松开', '轻轻一戳带来一点意外', '收到一份贴心照顾，低落稍缓',
  '收到贴心照顾，觉得满足又温暖', '接连几次互动，心情没再起多少波澜',
  '又被摸了摸头，这次的反应轻了一些', '又被轻轻戳了一下，已经不太意外了', '又收到一份点心，惊喜淡了一些',
  '有些困了，被摸头时只想安静一会儿', '有些困了，轻戳让注意力回来了片刻', '有些困了，仍能感到这份照顾',
  '摸头时有种熟悉的安心感', '轻轻一戳，觉得熟悉又有点好笑', '这份照顾让人觉得熟悉又温暖',
  ...EXPERIENCE_REASON_BASES,
  ...EXPERIENCE_REASON_BASES.map((reason) => `${reason}，并主动克制了一部分波动`),
  ...EXPERIENCE_REASON_BASES.map((reason) => `${reason}，也受到对方情绪牵动`),
  ...EXPERIENCE_REASON_BASES.filter((reason) => reason !== '心里有些牵挂和担心').map((reason) => `${reason}，心里还带一点隐忧`),
  '情绪反应已关闭', '工作进展喜忧参半，仍有待收口之处', '工作推进顺利，先前的紧绷有所缓和',
  '工作进展顺利，先前的紧绷有所缓和',
  '工作进展顺利，保持克制心态', '工作进展顺利', '工作受阻，先压住焦躁情绪', '工作遇到挫折，心里有些发紧',
  '工作处理中，情绪平稳', '对方表达歉意，心里的余怒未完全散去，但已松了一些',
  '对方放软态度表达歉意，委屈还在，但心里松了一口气', '收到歉意后心里松了些，先前的低落还未完全散去',
  '好受与难受同时涌上来，并克制了一部分情绪', '好受与难受同时涌上来，心情有些复杂',
  '先前的难受还未散去，新来的暖意让心情缓和了一些', '原本心情不错，但眼下添了些顾虑或失落',
  '正负情绪同时在场，心里有些复杂', '对方表达歉意，心里更踏实了一些', '受到对方复杂情绪的牵动',
  '感受到对方情绪低落或紧绷，心里跟着牵挂起来', '感受到对方情绪不错，心里也跟着暖了一点',
  '联想到过往类似情形，心里隐约有些担心', '眼下没有新波动，延续刚才的情绪余韵', '情绪平稳，没有明显波动',
  '心里泛起一股酸意和占有欲', '兴奋得有点按捺不住', '心里一阵发软，很心疼对方',
  '被对方哄住了，心里的气散了大半',
])
const SAFE_EXPERIENCE_EXPRESSIONS = new Set([
  '语气柔和下来，慢慢放松', '语气柔和温暖，带着一点愉快', '语气轻快些，带点小小惊讶',
  '语气缓下来，仍保留一点安静', '语气略带惊讶，很快放松下来', '语气温和些，安稳地接住这份心意',
  '语气轻快温和，带着满足感',
  '轻轻回应，保留原来的心情', '带着困意，轻声简短地回应', '语气自然亲切，带着一点熟悉的默契',
  '语气轻快温暖，自然流露好心情', '语气温柔和缓，真诚接住这份善意', '语气大方从容，带着一点满足感',
  '语气偏硬但留有分寸，直接说出介意的点', '语气偏轻偏慢，不硬撑着装没事', '语气带着关切与提醒，保持安稳',
  '语气谨慎偏收，先确认眼下的安全与边界', '态度坦诚收敛，直接认下不敷衍', '语气温和诚恳，表达在意并及时补救',
  '语气柔软，带一点想靠近的意味', '语气随性松弛，顺着找点有意思的聊', '语气略带惊讶，先确认来龙去脉',
  '语气沉静从容，不急着下结论', '语气自然平稳', '保持平稳中性，不带额外情绪',
  '语气平稳务实，先肯定进展再冷静指出未解决项', '略松一口气，保持简洁务实，继续稳步推进',
  '有些欣慰和踏实，语气简洁务实', '收住急躁，冷静说明问题并推进排查', '略显凝重但保持克制，专注定位原因',
  '保持专注平和，直接回应要点', '带着一点余怒和释然，态度缓和但不必立刻假装没事',
  '仍有几分委屈与释然并存，愿意缓和下来好好说话', '语气比刚才柔和，仍留有一点保留与余绪',
  '语气克制而真诚，允许复杂感受并存', '带着余绪与松缓，语气自然柔和但不过度热情',
  '兴致回落，语气温和偏收，如实流露顾虑', '语气自然克制，不强行偏向单一情绪',
  '语气温和体谅，自然接住对方', '放慢节奏，细心倾听并温和回应', '放柔语气，多留一些耐心和关心',
  '语气轻快温和，顺着对方的好心情回应', '语气略带谨慎和提醒，不过度渲染焦虑',
  '把情绪往里收了收，语气尽量平稳克制', '心里有波澜但表现克制，语气温和',
  '语气略带余绪，自然收着一点', '保持温和轻快的余韵', '语气平稳沉静', '自然平和地回应',
  '带着点醋意和别扭，酸溜溜试探又不肯直接服软', '语气雀跃上扬，兴致勃勃多说几句',
  '语气放软又护短，急切关心对方的情况', '火气退下去心也软了，带着点别扭顺坡下驴',
])
const SAFE_NUANCES = new Set(['jealous', 'possessive', 'excited', 'pity', 'furious', 'sulking', 'flustered'])
const SAFE_LINGERING_KINDS = new Set(['angry', 'hurt', 'jealous', 'sulking', 'excited'])

// 错误原文可能包含上游请求或账户信息，只有已知分类可以出现在所有者的界面上。
const MODEL_FAILURES = new Set(['auth','rate_limit','budget','timeout','aborted','network','bad_response',
  'missing_model','missing_credential','unavailable','invalid_request','empty_response','truncated'])
export function modelFailureCode(result) {
  if (result.truncated === true) return 'truncated'
  if (MODEL_FAILURES.has(result.errorCode)) return result.errorCode
}

function publicStatus(status) {
  if (!status || typeof status !== 'object' || Array.isArray(status)) return status
  // 新增的内部字段不自动进入 /status 和 SSE。面板没有可用于绑定联系人的会话身份。
  const out = { config: statusConfig(status.config) }
  const health=status.opsHealth?.audit
  if (health && typeof health.ok==='boolean' && Number.isSafeInteger(health.checked) &&
      Number.isSafeInteger(health.checkedAt) && (health.firstBadId===null || Number.isSafeInteger(health.firstBadId))) {
    const {ok,checked,checkedAt,firstBadId}=health
    out.opsHealth={audit:{ok,checked,checkedAt,firstBadId}}
  }
  for (const key of ['revision', 'sleeping', 'neurochem', 'clock', 'memory', 'retention', 'recall',
    'reviewPending', 'auditCount', 'llm', 'lastDeepTidy']) {
    if (Object.hasOwn(status, key)) out[key] = status[key]
  }
  // 只公布各层数量和事项分类，不转发记录、窗口、主题或来源。
  for (const [key, fields] of [
    ['memoryTiers',['identity','rules','knowledge','recent','archive']],
    ['affairs',['open','stale','done','cancelled']],
  ]) {
    const data = status[key]
    if (data && fields.every(k => Number.isSafeInteger(data[k]) && data[k] >= 0)) {
      out[key] = Object.fromEntries(fields.map(k => [k,data[k]]))
    }
  }
  const usage = status.cacheUsage
  const fields = ['reported', 'unreported', 'input', 'cached']
  const scopes = ['dialogue', 'background']
  if (usage && scopes.every(name => {
    const row = usage[name]
    return row && fields.every(k => Number.isSafeInteger(row[k]) && row[k] >= 0) &&
      row.cached <= row.input && Number.isSafeInteger(row.reported + row.unreported) && (row.reported > 0 || row.input === 0)
  })) {
    out.cacheUsage = Object.fromEntries(scopes.map(name =>
      [name, Object.fromEntries(fields.map(k => [k, usage[name][k]]))]))
  }
  const summary = status.relationshipSummary
  if (summary && typeof summary === 'object' && !Array.isArray(summary)) {
    const { chatDays, visits, turns } = summary
    if ([chatDays, visits, turns].every(n => Number.isSafeInteger(n) && n >= 0)) {
      out.relationshipSummary = { chatDays, visits, turns }
    }
  }
  if (status.experience && typeof status.experience === 'object') {
    const input = status.experience
    out.experience = {
      revision: Number.isSafeInteger(input.revision) && input.revision >= 0 ? input.revision : 0,
      at: Number.isFinite(input.at) ? input.at : null,
      source: ['human', 'work', 'self', 'interaction'].includes(input.source) ? input.source : null,
      processing: input.processing === true,
      reason: SAFE_EXPERIENCE_REASONS.has(input.reason) ? input.reason : '',
      expression: SAFE_EXPERIENCE_EXPRESSIONS.has(input.expression) ? input.expression : '',
      automation: Number.isSafeInteger(input.automation) && input.automation >= 0 ? input.automation : 0,
      invalidSource: Number.isSafeInteger(input.invalidSource) && input.invalidSource >= 0 ? input.invalidSource : 0,
      legacyPending: Number.isSafeInteger(input.legacyPending) && input.legacyPending >= 0 ? input.legacyPending : 0,
      nuances: Array.isArray(input.nuances) ? [...new Set(input.nuances.filter((x) => SAFE_NUANCES.has(x)))].slice(0, 3) : [],
      ...(input.lingering && typeof input.lingering === 'object' && SAFE_LINGERING_KINDS.has(input.lingering.kind)
        && Number.isFinite(input.lingering.level) ? {
        lingering: {
          kind: input.lingering.kind,
          level: Math.max(0, Math.min(1, Number(input.lingering.level))),
          soothed: input.lingering.soothed === true,
        },
      } : {}),
    }
  }
  if (status.emotion && typeof status.emotion === 'object') {
    // The original rumination is held in the tunnel. Keep only the fact that
    // something is being revisited; never include its memory ID in the stream.
    const { dims, freshWindowOpen, freshWindowOpenedAt, mood, moodText, moodBase, drift, pent, stake, blends, rumination } = status.emotion
    out.emotion = { dims, freshWindowOpen, freshWindowOpenedAt, mood, moodText, moodBase, drift, pent, stake, blends, rumination: rumination ? true : null }
  }
  if (status.self && typeof status.self === 'object') {
    // know.last.text 是上一次检索的原话。面板只展示判断次数与准确度。
    const { know, novelty, pending, calib } = status.self
    out.self = {
      novelty, pending, calib,
      know: know && { bias: know.bias, n: know.n, right: know.right },
      prompt: '',
      agency: Array.isArray(status.self.agency) ? status.self.agency.map((item, index) => ({
        key: `action-${index}`, exp: item.exp, n: item.n, hit: item.hit, label: `行动 ${index + 1}`,
      })) : [],
      needs: Array.isArray(status.self.needs) ? status.self.needs.map(({ text: _text, ...item }) => item) : [],
      conflicts: [], conflictsCount: Array.isArray(status.self.conflicts) ? status.self.conflicts.length : 0,
      evidence: [], foresee: [],
    }
  }
  if (status.psyche && typeof status.psyche === 'object') {
    // 未指定评价主题时，habituated[].key 和 cares[].text 都可能来自原话。
    const { reframeSkill, coreAffect } = status.psyche
    out.psyche = {
      reframeSkill,
      coreAffect: coreAffect && { valence: coreAffect.valence, arousal: coreAffect.arousal, energy: coreAffect.energy, text: coreAffect.text },
      cares: Array.isArray(status.psyche.cares) ? status.psyche.cares.map(({ weight, valence, n }) => ({ weight, valence, n })) : [],
      habits: Array.isArray(status.psyche.habits) ? status.psyche.habits.map((item, index) => ({ key: `habit-${index}`, times: item.times })) : [],
    }
  }
  if (status.voice && typeof status.voice === 'object') {
    const { turns, avg, style } = status.voice
    const marks = ['length', 'laugh', 'emoji', 'exclaim', 'tilde', 'ellipsis', 'particle', 'question', 'polite', 'swear', 'english']
    out.voice = { turns, style, avg: avg && Object.fromEntries(marks.filter(k => Number.isFinite(avg[k])).map(k => [k, avg[k]])) }
  }
  if (status.loop && typeof status.loop === 'object') {
    // desireState 是引擎恢复用的完整记录，包含 wants[].text。
    const { resting, nextWake, urge, restless, promised, desire, boredom, museCalls } = status.loop
    out.loop = {
      resting, nextWake, urge, restless, promised, desire, boredom, museCalls,
      desires: Array.isArray(status.loop.desires) ? status.loop.desires.map(({ sign, strength }) => ({ sign, strength })) : [],
    }
  }
  if (status.tunnel && typeof status.tunnel === 'object') {
    out.tunnel = {
      ...status.tunnel,
      hot: Array.isArray(status.tunnel.hot) ? status.tunnel.hot.map(({ region, vigor }) => ({ region, vigor })) : [],
    }
    // 没有 view() 的旧引擎会返回完整节点、边和关联 ID。
    for (const key of ['nodes', 'tunnels', 'contacts']) {
      if (Array.isArray(out.tunnel[key])) out.tunnel[key] = out.tunnel[key].length
    }
  }
  if (status.notebook && typeof status.notebook === 'object') {
    out.notebook = { count: Number(status.notebook.count) || 0, recent: [] }
  }
  if (status.paintings && typeof status.paintings === 'object') {
    out.paintings = { count: Number(status.paintings.count) || 0, recent: [] }
    for (const key of ['drafts','legacy']) {
      const value=status.paintings[key]
      if (Number.isSafeInteger(value) && value>=0) out.paintings[key]=value
    }
  }
  if (status.tools && typeof status.tools === 'object') {
    out.tools = Object.fromEntries(Object.entries(status.tools).map(([key, value]) => [
      key, value && typeof value === 'object' ? { ...value, lastError: null } : value,
    ]))
  }
  if (status.embed && typeof status.embed === 'object') {
    const { local, cloud } = status.embed
    out.embed = {
      ready: !!status.embed.ready,
      broken: null,
      vectors: Number(status.embed.vectors) || 0,
      dim: Number.isFinite(status.embed.dim) ? status.embed.dim : null,
      mode: ['local', 'cloud', 'off'].includes(status.embed.mode) ? status.embed.mode : 'local',
      floor: Number.isFinite(status.embed.floor) ? status.embed.floor : undefined,
      ...(local && typeof local === 'object' ? {
        local: { ready: !!local.ready, broken: null, vectors: Number(local.vectors) || 0, dim: Number.isFinite(local.dim) ? local.dim : null },
      } : {}),
      ...(cloud && typeof cloud === 'object' ? {
        cloud: {
          configured: !!cloud.configured,
          ready: !!cloud.ready,
          broken: null,
          vectors: Number(cloud.vectors) || 0,
          dim: Number.isFinite(cloud.dim) ? cloud.dim : null,
          dimensions: Number.isFinite(cloud.dimensions) ? cloud.dimensions : null,
        },
      } : {}),
    }
  }
  if (status.model && typeof status.model === 'object') {
    const lastErrorCode = status.model.connected === false
      ? modelFailureCode({errorCode:status.model.lastErrorCode}) : undefined
    out.model = { ...status.model, lastError: null, lastErrorCode, endpoint: undefined }
  }
  return out
}

/**
 * 把用户配置的自定义请求头规范化成普通键值对象（过滤空键与换行符）。
 * @param {any} raw
 * @returns {Record<string, string>}
 */
export function normalizeCustomHeaders(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k ?? '').trim()
    if (!key || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) continue
    const val = String(v ?? '').replace(/[\r\n]+/g, ' ').trim()
    out[key] = val
  }
  return out
}

/**
 * 合并基础请求头与自定义请求头（不区分大小写去重，自定义请求头优先）。
 * @param {Record<string, string>} baseHeaders
 * @param {Record<string, string>} customHeaders
 * @returns {Record<string, string>}
 */
export function mergeHttpHeaders(baseHeaders = {}, customHeaders = {}) {
  const map = new Map()
  for (const [k, v] of Object.entries(baseHeaders)) {
    if (v === undefined || v === null || v === '') continue
    map.set(k.toLowerCase(), [k, String(v)])
  }
  for (const [k, v] of Object.entries( normalizeCustomHeaders(customHeaders) )) {
    map.set(k.toLowerCase(), [k, String(v)])
  }
  const merged = {}
  for (const [origKey, val] of map.values()) merged[origKey] = val
  return merged
}

/**
 * 清洗用户填的端点 Base URL：去掉尾部斜杠，若误填了末尾的 /chat/completions 或 /models 也一并剥离。
 * @param {string} endpoint
 * @returns {string}
 */
export function normalizeEndpointBase(endpoint) {
  const raw = String(endpoint || DEFAULT_CHAT_ENDPOINT).trim() || DEFAULT_CHAT_ENDPOINT
  return raw
    .replace(/\/+$/, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/+$/, '')
}

/**
 * 引擎宿主。
 *
 * 只做三件事：加载引擎、驱动主循环、提供窄接口。引擎自己怎么实现情绪、
 * 记忆、治理，本包一概不碰——面板看到的是引擎给的状态，不是一份复刻。
 */
export class EngineHost {
  /**
   * @param {object} options
   * @param {string} [options.engineRoot] - 引擎源码目录。
   * @param {string} [options.dataRoot] - 引擎数据目录（配置/记忆/审计）。
   * @param {number} [options.tickMs] - 主循环周期。
   * @param {any} [options.hostLlm] - 宿主 DSH 的 ctx.llm（可选，用于宿主渠道桥接与模型列表发现）。
   * @param {Function} [options.fetchFn] - 自定义 fetch（可选，测试可注入）。
   */
  constructor({ engineRoot = defaultEngineRoot(), dataRoot, tickMs = 1000, hostLlm = null, fetchFn = null, hostSkillRoot } = {}) {
    this.engineRoot = engineRoot
    this.hostSkillRoot = hostSkillRoot
    this.dataRoot = dataRoot
    this.tickMs = tickMs
    this.hostLlm = hostLlm
    this.fetchFn = fetchFn
    /** @type {any} 引擎模块；加载成功前为 null。 */
    this.engineModule = null
    /** @type {any} brain 实例；加载成功前为 null。 */
    this.brain = null
    /** @type {any} 神经路由模块（引擎的 nerve-route.js）；没有就 null（旧引擎）。 */
    this.nerveRoute = null
    /** @type {any} 凭据模块（引擎的 credentials.js）。 */
    /** @type {Error | null} 加载或运行失败的原因。 */
    this.error = null
    /** @type {NodeJS.Timeout | null} */
    this.timer = null
    /** 密钥掩码缓存：明文只在写入时经过这里，读取时只给出掩码。 */
    this.secretMask = null
    this.configRevision = 0
  }

  /** 引擎目录看起来像一份可用的引擎吗？ */
  get enginePresent() {
    return existsSync(join(this.engineRoot, ENGINE_ENTRY))
  }

  /**
   * 加载引擎并启动主循环。重复调用是安全的：已经加载就直接返回。
   * @returns {Promise<void>}
   */
  async start(appReady) {
    if (this.brain !== null) return
    if (!this.enginePresent) {
      this.error = new Error(`引擎目录里没有 ${ENGINE_ENTRY}：${this.engineRoot}`)
      return
    }
    try {
      // 动态 import：引擎路径是配置项，不是打包期依赖。
      const url = pathToFileURL(join(this.engineRoot, ENGINE_ENTRY)).href
      this.engineModule = await import(url)
      const boot = this.engineModule.boot
      if (typeof boot !== 'function') {
        throw new Error('引擎模块没有导出 boot()')
      }
      const bootOpts = {
        ...(this.dataRoot === undefined ? {} : { dataRoot: this.dataRoot }),
        ...(this.hostSkillRoot ? { hostSkillRoot:this.hostSkillRoot } : {}),
        chatFetch: this.chatFetch.bind(this),
        hostLlm: this.hostLlm,
        ...(this.fetchFn ? { embedFetch:this.fetchFn } : {}),
      }
      const instance = boot(bootOpts)
      this.brain = instance.brain
      // 跨进程旧表单不能复用重启后的第 0 次配置。单次运行仍按每次成功保存递增。
      this.configRevision=randomInt(2**32,2**47)
      // 引擎自己的 1 秒心跳已经在 src/index.js 里跑着了；这里不再重复驱动，
      // 避免两个循环把情绪回落和内循环各推两倍。
      // 但 boot() 只返回 stop()，心跳在 index.js 内部启动，插件卸载时需要它停。
      this.stopEngine = instance.stop

      // 引擎的 boot() 只导出 boot/createBrain，saveConfig 住在
      // src/core/config.js 里。直接用引擎自己的那个模块写配置——它才是
      // 「精确字段合并，绝不整段重写」那条规则的实现处。
      const configUrl = pathToFileURL(join(this.engineRoot, 'src/core/config.js')).href
      try { this.configModule = await import(configUrl) }
      catch (error) {
        if (error.code !== 'ERR_MODULE_NOT_FOUND' || existsSync(new URL(configUrl))) throw error
        this.configModule = null
      }
      const names = join(this.engineRoot, 'src/core/companion-name.js')
      this.companionNames = existsSync(names) ? await import(pathToFileURL(names).href) : null
      const resolvedRoot = this.dataRoot || this.configModule?.defaultDataRoot?.()
      this.customPortraits = resolvedRoot ? createCustomPortraits({ dataRoot: resolvedRoot }) : null

      // 神经路由（可选，规格 v1.3 G3/G5）：旧引擎没有 nerve-route.js 时跳过，神经接线不启用。
      try {
        const routeUrl = pathToFileURL(join(this.engineRoot, 'src/core/nerve-route.js')).href
        this.nerveRoute = await import(routeUrl)
      } catch {
        this.nerveRoute = null
      }

      // 宿主渠道等 DSH 完成启动再探测一次。卸载或换渠道后不补发旧探针。
      if (this.brain?.config?.chatAutoConnect === true && this.brain?.model?.configured?.()) {
        const { model, config } = this.brain
        const { chatChannel, chatHostProvider, chatModel } = config
        let requested = false
        const connect = () => {
          if (requested || !this.stopEngine || !config.chatAutoConnect || config.chatChannel !== chatChannel ||
              config.chatHostProvider !== chatHostProvider || config.chatModel !== chatModel) return
          requested = true
          if (model.ensureConnected) void model.ensureConnected({ startup:true }).catch(() => {})
          else if (config.engineEnabled !== false && !config.workModeEnabled && model.configured()) void model.connect().catch(() => {})
        }
        if (chatChannel === 'host' && typeof appReady?.onReady === 'function') {
          const cancel = appReady.onReady(connect)
          this.stopEngine = () => { cancel(); return instance.stop() }
        } else connect()
      }
    } catch (cause) {
      this.stop() // boot 后若加载配置模块失败，仍需释放心跳与写锁。
      this.error = cause instanceof Error ? cause : new Error(String(cause))
      this.brain = null
    }
  }

  /** 停掉引擎主循环。 */
  stop() {
    if (this.timer !== null) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (typeof this.stopEngine === 'function') {
      try {
        this.stopEngine()
      } catch {
        // 停不掉也不能让插件卸载失败。
      }
      this.stopEngine = undefined
    }
  }

  /**
   * 引擎状态的只读快照。这正是 docs/panel-spec.md 里约定的唯一数据源。
   * @returns {any | null} 引擎没加载时返回 null。
   */
  status() {
    if (this.brain === null) return null
    // 优先用引擎给面板准备的轻量版 view()：精神网只给摘要，不带全部节点文本，
    // 否则帧会随记忆增长、每次变化都推一大坨。老引擎没有 view() 就退回 status()。
    const status = typeof this.brain.view === 'function' ? this.brain.view({countsOnly:true}) : this.brain.status()
    const view=publicStatus(status)
    if (this.companionNames && view.config) view.config.companionName = this.companionNames.companionNameOf(status.config)
    if (view.paintings && typeof this.brain.studio?.drawing==='boolean') view.paintings.drawing=this.brain.studio.drawing
    return { ...view, configRevision:this.configRevision, studio:!!this.brain.studio,
      selfProfileSetup:this.brain.profiles?.setupPending?.(),
      customPortraits:this.customPortraits?.summary() ?? null,
      auxUsage:this.brain.llm?.auxUsage?.(), skillRevision:this.brain.skillEvolution?.sequence }
  }

  /** Owner-only configuration view. Never use this in /status or SSE. */
  ownerConfig() {
    return this.brain === null ? null : publicConfig(this.brain.config)
  }

  /**
   * 写配置：精确字段合并。
   *
   * 使用引擎的原子配置发布接口。旧引擎缺少启动恢复能力时拒绝写入。
   *
   * @param {Record<string, unknown>} patch - 只包含要改的字段。
   * @param {{ actor?: 'owner'|'authenticated' }} [options] - 由宿主根据已认证身份传入。
   * @returns {any} 合并后的完整配置。
   */
  saveConfig(patch, options = {}) {
    let savingKey = false
    try {
      const { actor = 'authenticated', apiKey } = options
      if (apiKey !== undefined && (actor !== 'owner' || typeof apiKey !== 'string')) throw new Error('config')
      if (!['owner', 'authenticated'].includes(actor) || !patch || typeof patch !== 'object' ||
          Array.isArray(patch) || Object.hasOwn(patch, 'privateSessionGroups')) throw new Error('config')
      if (Object.hasOwn(patch, 'companionName')) {
        if (actor !== 'owner' || !this.companionNames?.validCompanionName(patch.companionName)) throw new Error('config')
        patch = { ...patch, companionName: this.companionNames.normalizeCompanionName(patch.companionName) }
      }
      const { config: live, store, model } = this.brain
      if (!Object.isExtensible(live) || !store || store.isOpen === false ||
          Object.values(Object.getOwnPropertyDescriptors(live)).some(d => !d.configurable || !d.writable)) throw new Error('config')
      const commit = this.configModule?.commitConfig
      if (typeof commit !== 'function' || typeof this.configModule.recoverConfig !== 'function') throw new Error('config')
      const root = this.dataRoot || this.configModule?.defaultDataRoot?.()
      const original = { ...live }
      if (AUX_KEYS.some(k=>Object.hasOwn(patch,k))) {
        if (actor !== 'owner' || !this.brain.auxAvailable || !Object.keys(patch).every(k=>AUX_KEYS.includes(k))) {
          throw new Error('invalid-aux')
        }
        // 尚未授权时也不能把网址、密钥或任意参数当成渠道和型号落盘。
        for (const [key,limit] of [['auxHostProvider',80],['auxModel',100]]) {
          if (Object.hasOwn(patch,key) && patch[key]!=='' && !this.brain.auxModelId?.(patch[key],limit)) throw new Error('invalid-aux')
        }
        patch = { ...patch }
        // 换目的地不能沿用旧的勾选。允许清除不可用渠道的授权。
        const changed = ['auxHostProvider','auxModel'].some(k=>Object.hasOwn(patch,k) && patch[k]!==live[k])
        for (const key of ['auxJudgeEnabled','auxSleepEnabled']) {
          if (changed && !Object.hasOwn(patch,key)) patch[key]=false
        }
        if ((patch.auxJudgeEnabled===true || patch.auxSleepEnabled===true) &&
            !this.brain.auxAvailable({...live,...patch})) throw new Error('invalid-aux')
      }
      let committed = false, keyChanged = false, releaseModel, releasePaint, resetContinuity
      commit(patch, root, (current, next, publish) => {
        // 不能嵌入另一个可随时回滚的事务，文件替换无法跟随外层事务撤销。
        store.exec('BEGIN IMMEDIATE')
        let changed = false
        try {
          // 先用原名核对档案版本，再一起提交。配置回执仍是审计末条，供重启恢复核验。
          if (options.applySelf) {
            if (actor !== 'owner' || !Object.hasOwn(patch, 'companionName') ||
                this.companionNames.companionNameOf(current) !== this.companionNames.companionNameOf(live)) throw new Error('config')
            options.applySelf()
          }
          const receipt = auditConfig(this.brain, actor, patch, current, next)
          resetContinuity=['engineEnabled','stateInjectEnabled','feelEnabled','liveMoodEnabled','workModeEnabled',
            'auditEnabled','quietStart','quietEnd','timezone'].some(k=>original[k]!==next[k])
          if (resetContinuity) this.brain.clearContinuityEvidence?.()
          if (!next.engineEnabled || !next.speakEnabled || next.workModeEnabled) this.brain.revokeSpeak?.()
          if (Object.hasOwn(patch, 'encryptionEnabled') || original.encryptionEnabled !== next.encryptionEnabled) {
            this.brain.syncSecretEncryption?.(next.encryptionEnabled === true)
          }
          // 已确认的手动画稿沿用提交时的型号。关闭服务或变更目的地须立即停止旧请求。
          const revokeService=['engineEnabled','imageEnabled','imageProvider','imageProtocol','imageApiEndpoint']
            .some(key=>next[key]!==original[key])
          if (revokeService || next.imageModel!==original.imageModel || next.workModeEnabled!==original.workModeEnabled)
            releasePaint=this.brain.studio?.invalidateQuotes?.({keepManual:!revokeService,defer:true})
          if (actor === 'owner') this.brain.bindPendingSecrets?.(next,patch)
          if (apiKey?.trim() && next.chatChannel !== 'host') {
            savingKey = true
            this.brain.saveSecret('main',apiKey,{endpoint:next.chatApiEndpoint,deferDisconnect:true,encrypt:next.encryptionEnabled===true})
            savingKey = false
            keyChanged = true
          }
          publish(receipt)
          changed = true
          replaceConfig(live, next)
          if (keyChanged || MODEL_SETTINGS.some(k => Object.hasOwn(patch, k))) {
            releaseModel = model?.disconnect?.({defer:true})
          }
          store.exec('COMMIT')
          committed = true
        } catch (error) {
          try { store.exec('ROLLBACK') } catch { /* 触发器可能已完成回滚 */ }
          if (changed) replaceConfig(live, original)
          throw error
        }
      }, this.configModule?.DEFAULT_CONFIG ?? live)
      if (!committed) throw new Error('config')
      releasePaint?.()
      if (typeof releaseModel === 'function') releaseModel()
      for (const kind of ['Judge','Sleep']) {
        const key='aux'+kind
        if (!original[key+'Enabled'] && !live[key+'Enabled']) continue
        const forget = [key+'Enabled','auxHostProvider','auxModel'].some(k=>original[k]!==live[k])
        const changed = [key+'Limit','auxMaxTokens','modelTimeoutMs','modelEnabled','engineEnabled','workModeEnabled',
          ...(kind==='Sleep'?[]:['modelJudgeEnabled','feelEnabled'])].some(k=>original[k]!==live[k])
        if (forget || changed) this.brain.interruptAux?.(kind.toLowerCase(),forget)
        else if (kind==='Sleep' && original.sleepEnabled!==live.sleepEnabled) {
          // 自动开关只撤销原模型许可。下方仍按原规则停止闹钟，保留手动晚安。
          this.brain.interruptAux?.('sleep',false,{requestOnly:true})
        }
      }
      if ((original.engineEnabled && !live.engineEnabled) || original.embedMode!==live.embedMode ||
          (live.embedMode==='local' && original.embedLocalModel!==live.embedLocalModel) ||
          (live.embedMode==='cloud' && ['embedApiEndpoint','embedModel','embedDimensions'].some(k=>original[k]!==live[k]))) {
        this.brain.interruptEmbedding?.({resumeLocal:original.embedMode!=='local' && live.embedMode==='local'})
      }
      if ((releaseModel && !live.auxJudgeEnabled) || original.workModeEnabled!==live.workModeEnabled ||
          original.companionName!==live.companionName ||
          ['engineEnabled','feelEnabled','modelJudgeEnabled'].some(k=>original[k] && !live[k])) {
        this.brain.interruptJudge?.()
      }
      if (!live.engineEnabled) this.brain.interruptSleep?.()
      else if (original.sleepEnabled && !live.sleepEnabled) this.brain.interruptSleep?.({alarmOnly:true})
      if (!live.engineEnabled || !live.speakEnabled || live.workModeEnabled) {
        this.brain.interruptSpeak?.({revoked:typeof this.brain.revokeSpeak==='function'})
      }
      if (['engineEnabled','workModeEnabled','auditEnabled','museEnabled','companionName','creativeNotesEnabled',
        'localDrawingEnabled','imageEnabled',...MODEL_SETTINGS].some(k=>original[k]!==live[k])) {
        this.brain.profiles?.interruptSelfWrite?.()
      }
      if (!live.engineEnabled || !live.creativeNotesEnabled || live.workModeEnabled ||
          MODEL_SETTINGS.some(k=>Object.hasOwn(patch,k))) this.brain.interruptEssay?.()
      else if ((original.autoEssayEnabled && !live.autoEssayEnabled) || (original.museEnabled && !live.museEnabled)) {
        this.brain.interruptEssay?.({autoOnly:true})
      }
      if (['engineEnabled','feelEnabled','modelJudgeEnabled','parallelJudgeEnabled'].some(k=>original[k] && !live[k])) {
        this.brain.interruptParallelJudge?.()
      }
      if (['engineEnabled','stateInjectEnabled','archiveRecallEnabled','auditEnabled'].some(k=>original[k] && !live[k])) {
        this.brain.revokeReferences?.()
      } else if (resetContinuity) {
        this.brain.revokeContinuity?.()
      }
      if (['engineEnabled','museEnabled','localDrawingEnabled'].some(k=>original[k] && !live[k]) ||
          (!original.workModeEnabled && live.workModeEnabled)) this.brain.interruptDrawing?.()
      if (['creativeNotesEnabled','localDrawingEnabled','imageEnabled','workModeEnabled','timezone']
        .some(k=>original[k]!==live[k])) this.brain.revokeCreationReferences?.()
      if (live.engineEnabled === false || live.stateInjectEnabled === false) this.brain.turnMemory?.clear()
      if (['skillModelReviewEnabled','skillAutoAdoptEnabled','selfEvolutionEnabled','reviewEnabled','auditEnabled',
        'engineEnabled','workModeEnabled',...MODEL_SETTINGS].some(k=>original[k]!==live[k])) this.brain.resetSkillReview?.()
      this.configRevision++
      return publicConfig(live)
    } catch (error) {
      if (error.message==='invalid-aux') throw error
      throw new Error(savingKey ? 'write-secret-failed' : 'config-save-failed')
    }
  }

  /**
   * 仅限服务端内部读取具名密钥明文（用于面板「获取模型列表」「测试调用」时免重复粘贴已存密钥，绝不对外返回明文）。
   * @param {string} [name='main']
   * @returns {string | null}
   */
  readNamedSecret(name = 'main', endpoint) {
    if (!this.brain?.secretFor) return null
    return this.brain.secretFor(name,endpoint)
  }

  /**
   * 通过宿主 DSH 的 ctx.llm.stream 调用已配置的宿主渠道与模型。
   * @param {{ provider: string, model: string, messages?: Array<any>, system?: string, maxTokens?: number, temperature?: number|null, signal?: AbortSignal }} opts
   * @returns {Promise<{ ok: true, text: string } | { ok: false, reason: string }>}
   */
  async callHostLlm({ provider, model, messages = [], system, maxTokens = 800, temperature = null, signal, timeoutMs } = {}) {
    const { generateText, providerReason } = await protocols()
    const result = await generateText({
      provider:'host', hostLlm:this.hostLlm, hostProvider:provider, model, maxTokens, temperature, signal, timeoutMs,
      messages: system ? [{ role:'system', content:system }, ...messages] : messages,
    })
    return result.ok ? { ok:true, text:result.text } : { ...result, reason:providerReason(result) }
  }

  // 新引擎直接使用 hostLlm。旧版引擎仍可经过此兼容入口调用宿主，宿主失联时不得外发。
  async chatFetch(rawUrl, init = {}, protect) {
    const cfg = this.brain?.config || {}
    if (cfg.chatChannel === 'host') {
      let body
      try { body = JSON.parse(init.body) }
      catch { return Response.json({error:{code:'bad_response'}}, {status:400}) }
      const r = await this.callHostLlm({
        provider:cfg.chatHostProvider, model:body.model, messages:body.messages,
        maxTokens:body.max_tokens, temperature:body.temperature, signal:init.signal, timeoutMs:cfg.modelTimeoutMs,
      })
      if (!r.ok) return Response.json({error:{code:r.errorCode}}, {status:r.status ?? 502})
      return Response.json({choices:[{ message:{ role:'assistant', content:r.text } }]})
    }
    const base = { ...init.headers }
    for (const [key, value] of Object.entries(base)) {
      if (key.toLowerCase() === 'authorization' && value === 'Bearer ' + NO_KEY_PLACEHOLDER) delete base[key]
    }
    const doFetch = this.fetchFn || globalThis.fetch
    const headers = mergeHttpHeaders(base, cfg.chatHeaders)
    if (protect) {
      const { echoedSecret } = await protocols()
      protect(text => echoedSecret(text, {headers}))
    }
    init.signal?.throwIfAborted()
    return doFetch(rawUrl, { ...init, redirect:'error', headers })
  }

  // 画图密钥只跟随已保存的绘图地址，不接受浏览器另传服务地址或凭据。
  async fetchImageModels({ signal, timeoutMs = 15000 } = {}) {
    const revision=this.configRevision
    const [{listModels},{imageServiceBase}]=await Promise.all([protocols(),import('../engine/src/core/tools.js')])
    if (signal?.aborted || revision!==this.configRevision) return {ok:false,errorCode:'aborted'}
    const {imageProtocol,imageApiEndpoint}=this.brain.config
    const endpoint=imageServiceBase(imageApiEndpoint,imageProtocol)
    if (!endpoint) return {ok:false,errorCode:'invalid_request'}
    const apiKey=this.readNamedSecret('image')
    if (!apiKey) return {ok:false,errorCode:'missing_credential'}
    const result=await listModels({
      provider:imageProtocol==='dashscope'?'dashscope-image':'openai-compatible',
      apiKey,endpoint,signal,timeoutMs,fetchFn:this.fetchFn || globalThis.fetch,
    })
    if (signal?.aborted || revision!==this.configRevision) return {ok:false,errorCode:'aborted'}
    if (!result.ok) return result
    const models=result.models.filter(({id})=>id.length<=100 && id.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(id))
      .map(({id})=>({id}))
    if (!models.length) return {ok:false,errorCode:'bad_response'}
    // 只有目录 GET 可以探测 /v1。选择型号时由所有者一起保存路径，不对付费 POST 试错。
    return result.endpoint===endpoint+'/v1' ? {ok:true,models,useV1:true} : {ok:true,models}
  }

  // 模型探测和真实调用使用相同协议。只有自定义渠道才需要读取自定义凭据。
  async fetchModelsFromEndpoint({ channel = 'custom', hostProvider = '', endpoint = '', apiKey = '', headers = {}, timeoutMs = 15000, signal } = {}) {
    const { listModels, providerReason } = await protocols()
    const host = channel === 'host'
    const key = host ? null : apiKey.trim() || this.readNamedSecret('main',endpoint)
    const result = await listModels({
      provider:host ? 'host' : 'openai-compatible', hostProvider, hostLlm:this.hostLlm,
      endpoint:normalizeEndpointBase(endpoint), timeoutMs, signal, fetchFn:this.fetchFn || globalThis.fetch,
      headers:host ? undefined : mergeHttpHeaders(key ? {authorization:'Bearer '+key} : {}, headers),
    })
    return result.ok ? result : { ...result, reason:providerReason(result) }
  }

  /**
   * 真实测试一次模型对话调用（验证端点、密钥、自定义请求头和模型名是否真能调通）。
   * @param {{ channel?: string, hostProvider?: string, endpoint?: string, model?: string, apiKey?: string, headers?: Record<string, string>, timeoutMs?: number, maxTokens?: number, temperature?: number|null, prompt?: string }} [opts]
   * @returns {Promise<{ ok: true, reply: string, latencyMs: number, model: string, endpoint: string } | { ok: false, reason: string, latencyMs: number }>}
   */
  async testModelCall({
    channel = 'custom',
    hostProvider = '',
    endpoint = '',
    model = '',
    apiKey = '',
    headers = {},
    timeoutMs = 30000,
    signal,
    maxTokens,
    temperature = null,
    prompt = '在吗？请简短回复“连接正常”四个字。',
  } = {}) {
    const t0 = Date.now()
    const cleanModel = String(model ?? '').trim()
    if (!cleanModel) {
      return { ok: false, errorCode:'missing_model', reason: '请先选择或填写模型名称', latencyMs: 0 }
    }
    if (cleanModel.length > 100 || /[\r\n]/.test(cleanModel)) {
      return { ok: false, errorCode:'invalid_request', reason: '模型名最长 100 个字符，不能换行', latencyMs: 0 }
    }

    // 推理可能先消耗输出额度。测试和实际连接沿用同一组上下限和默认值。
    const { normalizeModelConfig, permitsChatWithoutKey } = await import('../engine/src/core/chat.js')
    const { modelMaxTokens } = normalizeModelConfig({ modelMaxTokens:maxTokens ?? this.brain?.config?.modelMaxTokens })
    if (channel === 'host') {
      const r = await this.callHostLlm({
        provider: hostProvider,
        model: cleanModel,
        messages: [{ role: 'user', content: prompt }],
        maxTokens: modelMaxTokens,
        temperature, timeoutMs, signal,
      })
      const latencyMs = Math.max(1, Date.now() - t0)
      if (!r.ok) return { ...r, latencyMs }
      return { ok: true, reply: r.text, latencyMs, model: cleanModel, endpoint: endpoint || `host:${hostProvider}` }
    }

    const rawEp = typeof endpoint === 'string' ? endpoint.trim() : ''
    if (rawEp !== '' && (!/^https?:\/\/[^\s]+$/i.test(rawEp) || rawEp.length > 300)) {
      return { ok: false, errorCode:'invalid_request', reason: '端点必须是 http(s):// 开头、不含空白的地址', latencyMs: 0 }
    }
    const base = normalizeEndpointBase(rawEp)
    const effectiveKey = typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : this.readNamedSecret('main',rawEp)
    const customHdrs = normalizeCustomHeaders(headers)
    if (!effectiveKey && !permitsChatWithoutKey(base,customHdrs)) {
      return { ok: false, errorCode:'missing_credential', reason: '未填写 API 密钥（也可在自定义请求头中配置鉴权头）', latencyMs: 0 }
    }

    const { generateText, providerReason } = await protocols()
    const result = await generateText({
      endpoint:base, model:cleanModel, messages:[{ role:'user', content:prompt }],
      maxTokens:modelMaxTokens,
      temperature, timeoutMs, signal, fetchFn:this.fetchFn || globalThis.fetch,
      headers:mergeHttpHeaders(effectiveKey ? { authorization:'Bearer '+effectiveKey } : {}, customHdrs),
    })
    const latencyMs = Math.max(1, Date.now() - t0)
    if (!result.ok) return { ...result, reason:providerReason(result), latencyMs }
    return { ok:true, reply:result.text.slice(0, 200), latencyMs, model:cleanModel, endpoint:base }
  }

  /**
   * 真实测试一次云端嵌入调用（OpenAI 兼容 /embeddings）。
   * @param {{ endpoint?: string, model?: string, apiKey?: string, dimensions?: number|null, timeoutMs?: number }} [opts]
   * @returns {Promise<{ ok: true, dim: number, latencyMs: number, model: string, endpoint: string } | { ok: false, reason: string, latencyMs: number }>}
   */
  async testEmbedCall({ endpoint = '', model = '', apiKey = '', dimensions = null, timeoutMs = 15000, signal } = {}) {
    const t0 = Date.now()
    const rawEp = typeof endpoint === 'string' ? endpoint.trim() : ''
    if (!rawEp || rawEp.length > 300 || !/^https?:\/\/[^\s]+$/i.test(rawEp)) {
      return { ok: false, reason: '请填写有效的 http(s):// 云端嵌入端点', latencyMs: 0 }
    }
    try {
      const parsedUrl = new URL(rawEp)
      if (!parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
        return { ok: false, reason: '端点必须包含主机名且不能包含登录信息', latencyMs: 0 }
      }
    } catch {
      return { ok: false, reason: '端点地址无效', latencyMs: 0 }
    }
    const cleanModel = String(model ?? '').trim()
    if (!cleanModel || cleanModel.length > 100 || /[\r\n]/.test(cleanModel)) {
      return { ok: false, reason: '请先填写合法的云端嵌入模型名', latencyMs: 0 }
    }
    const validDim = dimensions === null || dimensions === undefined || dimensions === ''
      ? null
      : (Number.isInteger(Number(dimensions)) && Number(dimensions) >= 64 && Number(dimensions) <= 4096 ? Number(dimensions) : NaN)
    if (Number.isNaN(validDim)) {
      return { ok: false, reason: '向量维度必须是 64~4096 的整数或留空', latencyMs: 0 }
    }
    const savedKey = this.readNamedSecret('embed',rawEp)
    const effectiveKey = typeof apiKey === 'string' && apiKey.trim().length > 0
      ? apiKey.trim()
      : (savedKey || '')
    if (!effectiveKey) {
      return { ok: false, reason: '请先配置云端嵌入密钥', latencyMs: 0 }
    }
    const base = rawEp.replace(/\/+$/, '')
    const url = /\/embeddings$/i.test(base) ? base : `${base}/embeddings`
    const { embed, providerReason } = await protocols()
    const result = await embed({ endpoint:base, model:cleanModel, apiKey:effectiveKey, dimensions:validDim,
      input:['ping'], signal, timeoutMs, fetchFn:this.fetchFn || globalThis.fetch })
    const latencyMs = Math.max(1, Date.now() - t0)
    if (!result.ok) return { ...result, reason:providerReason(result), latencyMs }
    return { ok:true, dim:result.vectors[0].length, latencyMs, model:cleanModel, endpoint:url }
  }

  /**
   * 立即触发引擎的真实模型接通（执行探针并挂载 provider 到 brain.llm）。
   * @returns {Promise<{ ok: boolean, connected: boolean, reason: string | null, latencyMs: number, modelStatus: any }>}
   */
  async connectModel() {
    if (this.brain === null) throw new Error('引擎未加载')
    const t0 = Date.now()
    const connected = (await this.brain.model?.connect?.()) === true
    const latencyMs = Math.max(1, Date.now() - t0)
    const modelStatus = this.brain.model?.status?.() ?? null
    return {
      ok: connected,
      connected,
      reason: connected ? null : (modelStatus?.lastError || '模型接通失败'),
      ...(!connected && {errorCode:modelStatus?.lastErrorCode}),
      latencyMs,
      modelStatus,
    }
  }

  /**
   * 断开引擎当前挂载的模型 provider，退回纯规则版。
   */
  disconnectModel() {
    if (this.brain === null) return false
    this.brain.interruptJudge?.()
    return this.brain.model?.disconnect?.() ?? false
  }

  /**
   * 手动入睡 / 叫醒。用户说晚安，她同步睡；用户起来了，她不用再睡。
   * @param {boolean} [asleep=true] true=入睡（整理完保持睡着）；false=叫醒。
   * @returns {Promise<any>} 入睡/叫醒后的状态快照。
   */
  sleep(asleep = true) {
    if (this.brain === null) throw new Error('引擎未加载')
    if (asleep) {
      const p = typeof this.brain.goToSleep === 'function'
        ? this.brain.goToSleep()
        : Promise.resolve(false)
      return p.then(() => this.status())
    }
    if (typeof this.brain.wakeUp === 'function') this.brain.wakeUp()
    return Promise.resolve(this.status())
  }

  /**
   * 具名密钥（主对话 / 画图 / 搜索）：都存引擎的凭据库（meta 表），不进 config.json、不进推送帧。
   * 模型密钥（secret:main）也从这里读——所以主密钥和画图/搜索走同一条路，不再分叉。
   * @param {string} name - 'main' | 'image' | 'search'。
   * @returns {{ configured: boolean, masked: string | null }}
   */
  namedSecretState(name) {
    if (this.brain === null) return { configured: false, masked: null }
    return this.brain.secretState(name)
  }

  /**
   * 写具名密钥。明文只往里走，出来的是掩码。
   * @param {string} name - 'main' | 'image' | 'search'。
   * @param {string} value - 明文。
   * @returns {{ configured: boolean, masked: string | null }}
   */
  writeNamedSecret(name, value, options) {
    if (this.brain === null) throw new Error('引擎未加载')
    const state=this.brain.saveSecret(name, value, options)
    this.configRevision++
    return state
  }

  // ---- 下面是旧的「主密钥存 secret.key 文件」那套，现已不用 ----
  // 模型接入后，主密钥统一走凭据库（namedSecretState/writeNamedSecret 的 'main'），
  // 下面的 secretState / writeSecret / readSecret 是遗留，index.js 不再调用。
  // 保留是为了不破坏任何仍指向它们的旧代码；新的都别再用。

  /**
   * 密钥状态：只回「配没配」和掩码，绝不回显明文。
   * @returns {{ configured: boolean, masked: string | null }}
   */
  secretState() {
    const raw = this.readSecret()
    if (raw === null || raw.length === 0) {
      return { configured: false, masked: null }
    }
    if (this.secretMask === null) {
      // 掩码：只留头尾，中间固定长度星号，长度信息也不泄露。
      const head = raw.slice(0, 3)
      const tail = raw.slice(-2)
      this.secretMask = `${head}${'*'.repeat(8)}${tail}`
    }
    return { configured: true, masked: this.secretMask }
  }

  /**
   * 写密钥：明文落进引擎的数据目录（不写进 config.json）。
   * @param {string} value - 明文。
   * @returns {{ configured: boolean, masked: string | null }}
   */
  writeSecret(value) {
    if (this.brain === null) throw new Error('引擎未加载')
    const secretPath = join(this.dataRoot ?? '', 'secret.key')
    // 目录不存在时先建；权限 0700，只有本人可读。
    mkdirSync(dirname(secretPath), { recursive: true, mode: 0o700 })
    writeFileSync(secretPath, value, { encoding: 'utf8', mode: 0o600 })
    this.secretMask = null
    return this.secretState()
  }

  /**
   * 读密钥明文（仅供引擎自身使用；面板的 HTTP 接口永远不会调用它）。
   * @returns {string | null}
   */
  readSecret() {
    if (this.brain === null) return null
    const path = join(this.dataRoot ?? '', 'secret.key')
    if (!existsSync(path)) return null
    try {
      return readFileSync(path, 'utf8')
    } catch {
      return null
    }
  }
}
