// 仅这三类睡眠请求和判读可选择辅助服务。不能根据同一预算桶推断调用许可。
import { createChatProvider } from './chat.js'

const purposeOf = purpose => {
  if (purpose === 'judge') return 'judge'
  if (['retell','generalize','reframe'].includes(purpose)) return 'sleep'
  if (['spontaneous','speak'].includes(purpose)) return 'speak'
  if (['muse','drift'].includes(purpose)) return 'muse'
  return 'other'
}
const field = kind => kind === 'judge' ? 'auxJudge' : 'auxSleep'
const validLimit = n => Number.isSafeInteger(n) && n >= 1 && n <= 999

// 目录标识可用于请求与本机统计，不保存任意配置串、端点或头部。
export function modelId(value, length) {
  return typeof value === 'string' && value.length <= length &&
    /^[\p{L}\p{N}][\p{L}\p{N}_:.+@/-]*$/u.test(value) &&
    !value.includes('://') && !/^(?:sk-|Bearer|ghp_|github_pat_|AKIA)/i.test(value)
}

export function createAuxModel({config,hostLlm}) {
  const slots = new Map()
  const rows = new Map()

  function available(settings) {
    if (!modelId(settings.auxHostProvider,80) || !modelId(settings.auxModel,100) ||
        !Number.isInteger(settings.auxMaxTokens) || settings.auxMaxTokens < 16 || settings.auxMaxTokens > 32000 ||
        typeof hostLlm?.stream !== 'function') return false
    // DSH 的 listProviders 只读本机注册表。发送前不探测、不请求模型目录。
    try { return hostLlm.listProviders().some(p => p.id === settings.auxHostProvider) }
    catch { return false }
  }
  function reset(kind,forget = true) {
    const slot = slots.get(kind)
    slots.delete(kind)
    if (forget) rows.delete(kind)
    slot?.controller.abort()
  }
  function clearMain() {
    for (const [key,row] of rows) if (!row.auxiliary) rows.delete(key)
  }
  function catalogChanged(provider) {
    for (const [key,row] of rows) if (row.channel === 'host' && (!provider || row.provider===provider)) rows.delete(key)
  }

  function selected(kind) {
    if (kind !== 'judge' && kind !== 'sleep') return null
    const key = field(kind)
    if (config[key+'Enabled'] !== true) return null
    const {auxHostProvider:provider,auxModel:model,auxMaxTokens:maxTokens,modelTimeoutMs:timeoutMs}=config
    const limit = config[key+'Limit']
    const prior=slots.get(kind)
    if (prior && prior.provider===provider && prior.model===model && prior.maxTokens===maxTokens &&
        prior.timeoutMs===timeoutMs && prior.limit===limit) return prior
    if (prior) reset(kind,prior.provider!==provider || prior.model!==model)
    const controller = new AbortController()
    const permitted = () => !controller.signal.aborted && config.engineEnabled === true && config.modelEnabled === true &&
      config[key+'Enabled'] === true && config.auxHostProvider === provider && config.auxModel === model &&
      config.auxMaxTokens === maxTokens && config.modelTimeoutMs === timeoutMs && config[key+'Limit'] === limit &&
      validLimit(limit) && (kind === 'judge' ? config.feelEnabled && config.modelJudgeEnabled : config.sleepEnabled) &&
      available(config)
    const slot={kind,provider,model,maxTokens,timeoutMs,limit,controller,signal:controller.signal,
      configured:permitted,connected:permitted,ensureConnected:permitted,
      invoke:createChatProvider({hostLlm,config:{modelEnabled:true,chatChannel:'host',chatHostProvider:provider,
        chatModel:model,modelMaxTokens:maxTokens,modelTimeoutMs:timeoutMs}})}
    slots.set(kind,slot)
    return slot
  }

  // 每种用途只保留当前渠道的一行。旧请求只能更新已经脱离视图的旧对象。
  function begin(purpose, slot) {
    const key = purposeOf(purpose)
    const host = !!slot || config.chatChannel === 'host'
    const name = host && (slot ? slot.provider : config.chatHostProvider)
    const model = slot ? slot.model : config.chatModel
    const channel = host ? 'host' : 'custom'
    const provider = modelId(name,80) ? name : ''
    const label = modelId(model,100) ? model : ''
    let row = rows.get(key)
    if (!row || row.auxiliary!==!!slot || row.provider!==provider || row.model!==label || row.channel!==channel) {
      row={purpose:key,channel,auxiliary:!!slot,provider,model:label,
        calls:0,reported:0,input:0,cached:0,timeout:0,truncated:0}
      rows.set(key,row)
    }
    row.calls++
    return (result,sample,signal) => {
      if (result.errorCode==='timeout' || (result.errorCode==='aborted' && signal?.reason?.name==='TimeoutError')) row.timeout++
      if (result.truncated===true) row.truncated++
      if (sample && Number.isSafeInteger(row.input+sample.input)) {
        row.reported++
        row.input+=sample.input
        row.cached+=sample.cached
      }
    }
  }
  function usage(day,used) {
    const summary=kind=>{
      const key=field(kind)
      const limit=config[key+'Limit']
      return {enabled:config[key+'Enabled']===true,used:used[kind],limit:validLimit(limit)?limit:null}
    }
    const routes=Array.from(rows.values(),row=>({...row,unreported:row.calls-row.reported}))
    return {day,judge:summary('judge'),sleep:summary('sleep'),routes}
  }
  return {available,selected,reset,clearMain,catalogChanged,begin,usage,
    forPurpose:purpose=>selected(purposeOf(purpose))}
}
