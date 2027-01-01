// 只供原私聊已经开始的回复使用。候选、回执和时间不进入提示或持久化队列。
import {sessionKey} from './experience.js'
import {contactWindow} from './outreach.js'
import {hourIn} from './tz.js'
import {memoryMetadata,localWork} from '../memory/memory.js'
import {sourceText,validSource} from '../memory/reply.js'
import {DEFAULT_COMPANION_NAME,companionNameOf,escapeRegExp,normalizeCompanionName} from './companion-name.js'

const HOUR=3600e3
export const REUNION_MS=72*HOUR
const welcome='Welcome them back warmly. No time estimates, guesses, reminders or follow-up questions.'
const update='Acknowledge their update gently. No guesses, probing, reminders or revisiting older details.'

// 只认整句。带转述、限定、问句、工作要求或任意自由文本时让当前对话自行决定。
const greeting=/^(?:鲢汐[，, ]*)?(?:我(?:又)?(?:回来|来)(?:了|啦|咯)|好久不见|嗨|哈[喽啰]|你好|早(?:上好|安)|晚上好|午安)(?:呀|啊|啦)?[！!。~～]*$/u
const progress=/^(?:我(?:来|想和你|想跟你)报个近况|(?:我(?:最近|这阵子|这几天)|(?:最近|这阵子|这几天)我)(?:过得)?(?:还好|挺好|不错|挺顺利)|(?:上次|之前)(?:说的|提到的)?那件事(?:终于)?(?:有结果了|办好了|解决了)|我(?:终于|刚)?忙完了)(?:呀|啊|啦)?[！!。~～]*$/u
const daily=/^(?:我(?:最近|这几天|这阵子|今天|这段时间)?(?:(?:一直在|刚|正在|在|准备|打算|刚开始|开始)?(?:练琴|看书|读书|画画|学画画|拼拼图|学吉他|练吉他|学做饭|去散步|做饭|种花|养花|出门|回家)|(?:有点|比较|挺)?忙)|我先去忙了|回头聊|下次见|明天见|晚安)(?:了|啦|呀|啊)?[！!。~～]*$/u
function greetingPattern(name) {
  const who=normalizeCompanionName(name)
  if (who===DEFAULT_COMPANION_NAME) return greeting
  return new RegExp(`^(?:${escapeRegExp(who)}[，, ]*)?(?:我(?:又)?(?:回来|来)(?:了|啦|咯)|好久不见|嗨|哈[喽啰]|你好|早(?:上好|安)|晚上好|午安)(?:呀|啊|啦)?[！!。~～]*$`,'u')
}
function intent(text,name=DEFAULT_COMPANION_NAME) {
  if (typeof text!=='string' || (text.length>96 || [...text].length>48)) return null
  const line=text.trim()
  if (greetingPattern(name).test(line)) return welcome
  if (progress.test(line)) return update
  return null
}

function outsideQuiet(config,at) {
  const {quietStart,quietEnd}=config
  if (![quietStart,quietEnd].every(s=>/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(s))) return false
  const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3))
  const start=minutes(quietStart),end=minutes(quietEnd)
  const minute=Math.round(hourIn(at,config.timezone || undefined)*60)
  return start<=end ? minute<start || minute>=end : minute>=end && minute<start
}

export function createContinuity({store,config,experience,memory,now}) {
  // 只按主键核对紧邻的两份回执，不扫描内容，不跨过其他窗口补找看似合适的证据。
  const receipt=store.prepare("SELECT memory_id AS id, at FROM experiences WHERE revision=? AND session_hash=? AND source='human' AND event_key IS NOT NULL AND day IS NOT NULL AND memory_id IS NOT NULL")
  // 唯一的持久记录是原收件事务中获准的一个整数。首见、旧库与没有证据时不猜。
  const evidence=store.prepare("SELECT value FROM meta WHERE key='continuity:revision'")
  const remember=store.prepare("INSERT INTO meta(key,value) VALUES ('continuity:revision',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
  let grants=new WeakMap()
  function revoke() { grants=new WeakMap() }
  function clearEvidence() {
    store.exec("DELETE FROM meta WHERE key='continuity:revision'")
    if (evidence.get()) throw new Error('未能清除衔接回执')
  }
  function permitted(id,at) {
    return store.isOpen!==false && config.engineEnabled===true && config.stateInjectEnabled===true &&
      config.feelEnabled===true && config.liveMoodEnabled===true && config.auditEnabled===true &&
      config.workModeEnabled===false && contactWindow(id) && Number.isSafeInteger(at) &&
      outsideQuiet(config,at) && !experience.quiet(id)
  }
  function capture(id,text,at) {
    const hint=intent(text,companionNameOf(config))
    if (!hint && (typeof text!=='string' || (text.length>96 || [...text].length>48) || !daily.test(text.trim()))) return null
    if (at===undefined) at=now()
    if (!permitted(id,at)) return null
    const {revision,source}=experience.snapshot()
    const scope=sessionKey(id)
    const ready=hint && source==='human' && evidence.get()?.value===String(revision) && receipt.get(revision,scope)
    const ticket={}
    grants.set(ticket,{revision,at,scope,hint:ready ? hint : null})
    return ticket
  }
  function commit(ticket,id,at,revision) {
    const grant=grants.get(ticket)
    if (!grant || grant.scope!==sessionKey(id) || at<grant.at || at-grant.at>=30_000 || !permitted(id,at)) return
    remember.run(String(revision))
  }
  function original(id,row) {
    if (!row) return null
    const record=memory.getForReply(row.id,[id])
    if (!record || record.layer!=='contextual' || record.session!==id || record.createdAt!==row.at ||
        record.protected || !['internal','public'].includes(record.sensitivity) ||
        record.tags.some(tag=>/^(?:jot$|media:|corrects:|replaces:|bound-|source-id:|derived-from:)/u.test(tag)) ||
        localWork(record) || !validSource(record,memory,[id])) return null
    const meta=memoryMetadata(record)
    return meta.origin==='user' && meta.recordType==='speech' ? sourceText(record).trim() : null
  }
  function render(ticket,id,currentId,onOffer) {
    const grant=grants.get(ticket)
    if (!grant?.hint || !currentId || typeof onOffer!=='function') return ''
    const {revision,at,hint}=grant
    const live=now()
    const scope=sessionKey(id)
    const current=scope===grant.scope && permitted(id,live) && live>=at && live-at<30_000 &&
      experience.snapshot().revision===revision+1 && evidence.get()?.value===String(revision+1) &&
      receipt.get(revision+1,scope)
    // 入队时间只管许可有效期。两端都用真正的收件时间，避免队列等待跨过时间边界。
    const previous=current && receipt.get(revision,scope)
    const gap=previous && current.at-previous.at
    const who=companionNameOf(config)
    if (previous && Number.isSafeInteger(gap) && (hint===welcome ? gap>=REUNION_MS : gap>=2*HOUR && gap<=7*24*HOUR) &&
        current.id===currentId && current.at>=at && current.at<=live && intent(original(id,current),who)===hint) {
      const prior=original(id,previous)
      if (prior && prior.length<=96 && [...prior].length<=48 && (daily.test(prior) || (hint===welcome && intent(prior,who)))) {
        onOffer(()=>grants.delete(ticket))
        return hint
      }
    }
    grants.delete(ticket)
    return ''
  }
  return {capture,commit,render,revoke,clearEvidence}
}
