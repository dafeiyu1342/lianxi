// 只接收已核实终答的原窗证据。工具结果是布尔值，不保留参数、文件名、错误或聊天正文。
import {reviewScore,reviewSignal,triage,suggestedMethod} from './skill-signals.js'
import {sessionKey} from './experience.js'
import {validMethod} from './skill-method.js'

const day=86400e3
export const suggestionLifetime=7*day
export const dismissalCooldown=day

export function createSkillDiscovery({store,sign,canRead,now}) {
  const traces=new Map()
  const receipt=store.prepare("SELECT e.session_hash,e.memory_id,x.session,x.content FROM experiences e "+
    "JOIN nodes x ON x.id=e.memory_id JOIN observed_replies r ON r.event_key=? "+
    "WHERE e.revision=? AND e.source='human' AND e.event_key IS NOT NULL AND x.layer='contextual' "+
    "AND (x.silenced=0 OR EXISTS(SELECT 1 FROM memory_settled s WHERE s.id=x.id AND s.reason='consolidated')) "+
    "AND x.sensitivity IN ('internal','public') AND x.verification_state IS NOT 'rejected'")
  function proof(scope,revision,reply) {
    const row=receipt.get(reply,revision)
    if (!row || row.session_hash!==scope || sessionKey(row.session)!==scope ||
        !canRead(row.memory_id,row.session,true)) return null
    return sign(['observed-method',scope,revision,reply,row.memory_id,row.content])
  }
  const supported=origin=>!origin || (origin.refs.length>0 && origin.refs.every(ref=>
    ref.seal===proof(origin.scope,ref.revision,ref.reply)))

  function observe(windowId,revision,reply,question,answer,tools,permission) {
    const scope=sessionKey(windowId), at=now()
    const previous=traces.get(scope)
    const recent=previous && at>=previous.at && at-previous.at<30*60000 ? previous : null
    const prior=recent?.last && supported({scope,refs:recent.refs}) ? recent.last : null
    const signal=reviewSignal(question,answer,tools,prior)
    const totals=recent?.totals ?? {turns:0,length:0,tools:[]}
    totals.turns++
    totals.length+=question.length
    totals.tools=[...totals.tools,...tools].slice(-24)
    const score=reviewScore(totals.turns,totals.length,totals.tools)
    const next={at,totals,last:signal}
    if (!signal) {
      if (score>=5) traces.delete(scope)
      else remember(scope,next)
      return null
    }
    const seal=proof(scope,revision,reply)
    if (!seal) return null
    const ref={revision,reply,at,seal,steps:2+tools.length,signals:signal.signals,permission}
    const same=prior?.topic===signal.topic && prior.steps.join()===signal.steps.join() &&
      (!prior.unconfirmed || signal.signals.includes('success'))
    const refs=same ? [...recent.refs,ref].slice(-3) : [ref]
    remember(scope,{...next,refs})
    if (signal.unconfirmed) return null
    // 一次性的分步请求只留本轮信号。明确的长期要求、对做法的肯定、失败后换方法才单独成候选。
    const strong=signal.signals.some(s=>['directive','success','recovery'].includes(s))
    if (!strong && (!same || score<5)) return null
    const value=suggestedMethod(signal)
    if (!validMethod(value)) return null
    return {scope,topic:signal.topic,signals:signal.signals,value,refs,at,score}
  }
  function remember(scope,next) {
    traces.delete(scope)
    traces.set(scope,next)
    if (traces.size>80) traces.delete(traces.keys().next().value)
  }
  function combine(prior,incoming) {
    const refs=new Map()
    for (const ref of [...(prior?.refs ?? []),...incoming.refs]) {
      if (incoming.at-ref.at<suggestionLifetime && ref.at<=incoming.at) refs.set(ref.revision,ref)
    }
    const evidence=Array.from(refs.values()).slice(-8)
    const signals=[...new Set(evidence.flatMap(ref=>ref.signals))]
    // 本地证据强度只负责排序。是否采纳由独立的同题回测决定。
    const base=signals.includes('directive') ? .8 : signals.includes('success') ? .75 : .6
    const confidence=Math.min(.95,base+.05*(evidence.length-1)+.05*(signals.length-1))
    return {...incoming,signals,refs:evidence,confidence:Math.round(confidence*100)/100}
  }
  function describe(idea) {
    return {...triage(idea.refs,idea.confidence),title:idea.value.title,method:idea.value.method,
      confidence:idea.confidence,signals:idea.signals,score:idea.score,at:idea.at,
      evidence:idea.refs.map(({steps,at})=>({steps,at}))}
  }
  function authorized(idea,permission) {
    if (!permission) return null
    const refs=idea.refs.filter(r=>r.permission===permission)
    if (refs.length<3) return null
    const latest=combine(null,{...idea,refs})
    return describe(latest).level==='durable' ? latest : null
  }
  return {observe,supported,combine,describe,authorized,reset:()=>traces.clear(),forget:windowId=>traces.delete(sessionKey(windowId))}
}
