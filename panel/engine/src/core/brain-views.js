// 面板投影与当前私聊参考共享读接口。只缓存计数，不持有已渲染的提示。
import { createVoice } from '../emotion/voice.js'
import { imageServiceBase, normalizeProtocol } from './tools.js'
import { companionNameOf } from './companion-name.js'

export function createBrainViews(brain, {
  now, activeTurns, expressionStyle, recentTurns, sleepSince, sleepStats, modelUse, affectOf,
  imageReady, lastToolError, embedStatusSnapshot, auditHealth, dialogue, background,
}) {
  const { config, experience, clock, self, emotion, memory, consequence, model, voice, psyche,
    neurochem, loop, tunnel, notebook, studio, paintings, retention, recaller, secretFor,
    cause, review, audit, llm, sleep } = brain

  // 共享身体和感受，不把全局画像、原文或其他人的关系传给当前对话。
  // 动态语气只跟本轮本人经历。另一个私聊推高的全局维度留在面板，不带进当前回复。
  function moodState(windowId) {
    const turn=activeTurns.get(windowId)
    const own=turn && !turn.blocked && !turn.localReply && !turn.turnSignal?.aborted ? turn.mood : null
    // 当前引擎已按窗检查过这三个字段。明确表示无记录，不能与旧接口缺字段混用。
    const view={at:null,nuances:[],lingering:null,...experience.view(windowId)}
    const {engineEnabled,feelEnabled,liveMoodEnabled,workModeEnabled,emotionExpression}=config
    const state={config:{engineEnabled,feelEnabled,liveMoodEnabled,workModeEnabled,emotionExpression},
      clock:clock.snapshot(),experience:view}
    const age=own && now()-own.at
    if (!own || age<0 || age>=30*60000) return state
    return {...state,irony:turn.irony,emotion:{dims:own.dims},companion:own.companion,
      experience:{...view,at:own.at,revision:own.revision,nuances:own.nuances}}
  }

  // 主动联系只需要这些字段。局部语言统计仅在旧版完整提示明确读取时构造。
  function styleState(windowId) {
    return {
      config:{workModeEnabled:config.workModeEnabled,feelEnabled:config.feelEnabled},
      experience:experience.view(windowId),quiet:experience.quiet(windowId),
      expressionStyle:expressionStyle.read(windowId),clock:clock.snapshot(),
    }
  }

  function promptState(windowId) {
    const { stateInjectEnabled, engineEnabled, feelEnabled, liveMoodEnabled, emotionExpression, emotionSensitivity, workModeEnabled, timezone } = config
    const localVoice = createVoice()
    const turn = activeTurns.get(windowId)
    if (windowId) for (const turn of recentTurns(windowId)) {
      if (turn.who === '对方') localVoice.listen(turn.text)
    }
    return {
      config: { companionName:companionNameOf(config), stateInjectEnabled, engineEnabled, feelEnabled, liveMoodEnabled, emotionExpression, emotionSensitivity, workModeEnabled, timezone },
      experience: experience.view(windowId),
      irony: turn?.irony === true && !turn.blocked && !turn.turnSignal?.aborted,
      quiet: experience.quiet(windowId),
      psyche: experience.relationship(windowId),
      expressionStyle: expressionStyle.read(windowId),
      voice: localVoice.snapshot(),
      needs: self.snapshot().needs.filter((n) => n.felt).map((n) => n.text),
      emotion: emotion.snapshot(),
      clock: clock.snapshot(),
    }
  }

  // 面板每秒刷新，避免无变更时反复遍历所有事项。仅缓存各类数量。
  let tierStats
  function memoryStats() {
    const key = JSON.stringify([memory.version(), config.archiveAfterDays, Math.floor(now()/60000)])
    if (tierStats?.key !== key) tierStats = { key, tiers:memory.tiers(), affairs:memory.affairs.counts() }
    return { memoryTiers:{...tierStats.tiers}, affairs:{...tierStats.affairs} }
  }

  function status({ compact = false,countsOnly=false } = {}) {
    const configured=imageReady()
    const issue=!configured && config.imageApiEndpoint && !imageServiceBase(config.imageApiEndpoint,config.imageProtocol)
      ? 'endpoint' : studio.lastIssue
    const current = experience.snapshot()
    const frame = emotion.snapshot()
    const clockView = clock.snapshot()
    const { privateSessionGroups, ...publicConfig } = config
    return {
      config: publicConfig,
      revision: current.revision,
      relationshipSummary: experience.summary(),
      experience: current,
      emotion: frame,
      self: self.snapshot(),
      ...(!countsOnly && {consequence:consequence.snapshot()}),
      sleeping: { asleep: clockView.asleep, sinceMs: sleepSince(), ...sleepStats, woke: { ...sleepStats.woke } },
      // model：规则 / 模型各用了几次（规矩 2.5 / 2.6 的计数），connected 是「真的接上并且在用」
      model: { ...modelUse, ...model.status() },
      voice: countsOnly ? voice.snapshot() : { ...voice.snapshot(), closeness: psyche.closeness(), prompt: voice.prompt(psyche.closeness()) },
      psyche: { ...psyche.snapshot(), coreAffect: affectOf(frame) },
      neurochem: neurochem.snapshot(),
      loop: loop.status(),
      clock: clockView,
      memory: memory.count(),
      ...memoryStats(),
      tunnel: compact ? tunnel.summary() : tunnel.snapshot(),
      // 状态流只查询数量。旧的进程内诊断接口仍可主动请求摘要。
      notebook: countsOnly ? {count:notebook.count()} : compact ? notebookSummary() : notebook.snapshot(),
      paintings: countsOnly ? studio.counts() : compact ? paintingsSummary() : paintings.snapshot(),
      retention: retention.stats(),
      recall: recaller.snapshot(),
      tools: {
        image: { enabled: !!config.imageEnabled, configured, provider: config.imageProvider, protocol: normalizeProtocol(config.imageProtocol),
          lastError: lastToolError.paint, ...(issue ? {lastIssue:issue} : {}) },
        search: { provider: config.searchProvider, configured: !!secretFor('search'), lastError: lastToolError.search },
      },
      embed: embedStatusSnapshot(),
      cause: cause.snapshot(),
      reviewPending: review.count(),
      auditCount: audit.count(),
      opsHealth: {audit:{...auditHealth()}},
      llm: llm.usage(),
      cacheUsage: { dialogue: { ...dialogue }, background: { ...background } },
      lastDeepTidy: sleep.state().lastDeepTidy,
    }
  }

  function notebookSummary(limit = 6) {
    const snap = notebook.snapshot()
    return {
      count: snap.count,
      recent: snap.pieces.slice(0, limit).map((p) => ({
        id: p.id, book: p.book, title: p.title, preview: String(p.text).slice(0, 80), chars: String(p.text).length, touched: p.touched,
      })),
    }
  }

  function paintingsSummary(limit = 6) {
    const snap = paintings.snapshot()
    return {
      count: snap.count,
      recent: snap.paintings.slice(-limit).reverse().map((p) => ({
        id: p.id, prompt: String(p.prompt).slice(0, 80), url: p.url, hasImage: p.hasImage, at: p.at, ...(p.ephemeral ? { ephemeral: true } : {}),
      })),
    }
  }

  /** 面板用的轻量状态：和 status() 同构，精神网只给摘要。 */
  function view({countsOnly=false}={}) { return status({compact:true,countsOnly}) }

  return { moodState, styleState, promptState, status, view }
}
