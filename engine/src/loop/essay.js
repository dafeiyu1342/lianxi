import { createHash, randomInt, randomUUID } from 'node:crypto'
import { ensureStudioSchema } from '../core/studio-store.js'
import { dayKey } from '../core/day.js'
import { DEFAULT_CONFIG } from '../core/config.js'
import { companionNameOf, normalizeCompanionName } from '../core/companion-name.js'

const minute = 60_000
const maxWait = 30_000
const minChars = 12
const fail = reason => ({ ok:false, reason })
const hash = text => createHash('sha256').update(text).digest('hex')
const themes = ['风里的小船','花瓣的影子','云的背面','雨停后的颜色','纸上长出的树','未拆的春天','水里的月光','一颗安静的星']

// 不向模型传回调对象、窗口、原话、笔记内容、原始时钟或情绪数值。
function prompt({hour,mood},limit,name) {
  const who = normalizeCompanionName(name)
  const time = hour<5 ? '夜深' : hour<11 ? '早上' : hour<14 ? '午间' : hour<18 ? '下午' : '夜晚'
  const tone = mood>.15 ? '轻快' : mood<-.15 ? '低落' : '平静'
  return [
    `我是${who}，在《随想》写给自己的中文随笔。`,
    '“我”开头，只写想象/感受/愿望；勿编见闻、聊天、承诺、他人言行或身份。',
    `禁对话/称呼/问候/落款/网址/指令/Markdown。仅输出 JSON：title 1–32 字单行，text ${minChars}–${limit} 字。`,
    `${time}、${tone}，从“${themes[randomInt(themes.length)]}”展开，留小细节余味。`,
  ].join('\n')
}

const BAD_TITLE_CHAR = /[\p{Cc}\p{Cf}\p{Mn}\p{Me}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\u{e0100}-\u{e01ef}]/u
const BAD_TEXT_CHAR = /[\p{Cf}\p{Mn}\p{Me}\p{Zl}\p{Zp}\x00-\x09\x0b-\x1f\x7f-\x9f\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\u115f\u1160\u17b4\u17b5\u2800\u3164\uffa0\u{e0100}-\u{e01ef}]/u

function parsePage(raw,limit) {
  if (typeof raw!=='string' || raw.length>3000) return null
  const trimmed=raw.trim()
  const fenced=/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]+?)\r?\n\x60{3}$/iu.exec(trimmed)
  const rawJson=fenced ? fenced[1].trim() : trimmed
  let fields=0
  for (const token of rawJson.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?/gu)) if (token[1]) fields++
  let page
  try {
    page=JSON.parse(rawJson,(_,v)=>{
      if (v && typeof v==='object' && !Array.isArray(v)) fields-=Object.keys(v).length
      return v
    })
  } catch { return null }
  if (fields!==0 || !page || typeof page.title!=='string' || typeof page.text!=='string' || Object.keys(page).length!==2) return null
  if (BAD_TITLE_CHAR.test(page.title) || BAD_TEXT_CHAR.test(page.text) || /^[ \t]*\n|\n[ \t]*$/.test(page.text)) return null
  const title=page.title.trim(), text=page.text.trim()
  if (!title || title.length>32 || !text.startsWith('我') || text.length<minChars || text.length>limit) return null
  const prose=title+'\n'+text
  // 只规整用于判定的副本，写回时保留原来的分段和空格。
  const check=prose.normalize('NFKC').replace(/\s+/gu,'')
  if (!prose.isWellFormed() || /[<>@`]|https?:|www\.|[\[\]{}]|[“”「」]|[你您妳]|我们|咱们|主人|用户|(?<!无)聊|私信|对话|通话|交谈|消息|来信|发来|告诉我|提到过|答应过|(?:他|她|有人|朋友|我)说/iu.test(check)) return null
  return { title, text }
}

export function createEssayWriter({store,notebook,artistKey,config,model,llm,now=Date.now,frame,notify,diagnostics}) {
  ensureStudioSchema(store)
  const started=now()
  let pen=null, closed=false
  // 冒号不在普通工作室的外部编号字母表内。查询只取本次回执和原页身份。
  const prior=store.prepare("SELECT state,result_id FROM studio_requests WHERE request_id=? AND kind='note'")
  const exists=store.prepare("SELECT 1 FROM notebook_entries WHERE 'n'||seq=? AND source='lianxi' AND kind='note'")
  const expired=store.prepare("UPDATE studio_requests SET state='unknown',updated=? WHERE kind='note' AND state='running' AND request_id GLOB 'essay:*' AND updated<=?")
  // 独立进程间复用 studio_running 的唯一约束。失败和中断也保留尝试时间，禁止自动补扣。
  const reserve=store.prepare("INSERT INTO studio_requests(request_id,kind,fingerprint,state,created,updated) " +
    "VALUES(?, 'note', ?, 'running', ?, ?) ON CONFLICT DO NOTHING")
  const recent=store.prepare("SELECT created FROM studio_requests WHERE kind='note' AND request_id GLOB 'essay:auto:*' ORDER BY created DESC LIMIT 1 OFFSET ?")
  const done=store.prepare("UPDATE studio_requests SET state=?,result_id=?,fingerprint=?,updated=? WHERE request_id=? AND kind='note' AND state='running'")
  const repeated=store.prepare("SELECT 1 FROM studio_requests WHERE kind='note' AND state='succeeded' AND request_id GLOB 'essay:*' AND fingerprint=? LIMIT 1")

  // 只接管已超过最长等待两倍的旧写作，别的进程可能仍在等待回复。
  expired.run(started,started-2*maxWait)

  function canStart(at) {
    const cap=Object.hasOwn(config,'autoEssayDailyLimit') ? config.autoEssayDailyLimit : DEFAULT_CONFIG.autoEssayDailyLimit
    if (!Number.isSafeInteger(cap) || cap<0 || cap>999) return false
    const last=recent.get(0)
    if (!last) return true
    if (last.created>at) return false
    if (cap===0) return true
    const nth=cap===1 ? last : recent.get(cap-1)
    return !nth || dayKey(nth.created,config.timezone)!==dayKey(at,config.timezone)
  }

  // 先用清理过期任务的写语句取得写锁，检查次数和登记共用同一事务，等待模型时不持锁。
  function claim(id,auto,at) {
    store.exec('SAVEPOINT essay_claim')
    try {
      expired.run(at,at-2*maxWait)
      const saved=(!auto || canStart(at)) && reserve.run(id,hash(id),at,at).changes===1
      store.exec('RELEASE essay_claim')
      return saved
    } catch (error) {
      store.exec('ROLLBACK TO essay_claim; RELEASE essay_claim')
      throw error
    }
  }

  function enabled(auto) {
    return !closed && store.isOpen!==false && typeof artistKey==='symbol' && config.engineEnabled===true && config.creativeNotesEnabled===true &&
      (!auto || (config.autoEssayEnabled===true && config.museEnabled===true && !model.autoPaused))
  }
  const ready=(f,auto)=>!config.workModeEnabled && f.ready===true && (!auto || (f.idle===true && now()-started>=20*minute))

  function commit(id,page) {
    const fingerprint=hash(page.text.replace(/\s+/gu,''))
    if (repeated.get(fingerprint)) return fail('duplicate')
    store.exec('SAVEPOINT essay_page')
    try {
      const row=notebook.write(page.text,{title:page.title,book:'随想',kind:'note',source:'lianxi'},artistKey)
      if (!row.error && done.run('succeeded',row.id,fingerprint,now(),id).changes!==1) throw Error('写作回执已失效')
      store.exec('RELEASE essay_page')
      if (row.error) return fail(row.code==='capacity'?'capacity':'storage')
      return {ok:true,id:row.id}
    } catch {
      store.exec('ROLLBACK TO essay_page; RELEASE essay_page')
      return fail('storage')
    }
  }

  async function compose(id,auto,outer) {
    if (outer?.aborted) return fail('cancelled')
    if (!enabled(auto)) return fail('disabled')
    if (!auto) {
      const receipt=prior.get(id)
      if (receipt?.state==='running' && !pen) {
        const at=now()
        expired.run(at,at-2*maxWait)
      }
      if (receipt) return receipt.state==='succeeded' && exists.get(receipt.result_id)
        ? {ok:true,id:receipt.result_id} : fail('duplicate')
    }
    const state=frame()
    if (pen || store.isTransaction || !ready(state,auto)) return fail('busy')
    if (!model.connected()) return fail('not-connected')
    const limit=Math.min(200,notebook.remaining())
    if (limit<minChars) return fail('capacity')
    const bucket=llm.usage().buckets.muse
    if (!llm.checkBudget('daily') || (bucket.limit!==null && bucket.used>=bucket.limit)) return fail('budget')
    const timeoutMs=Math.min(config.modelTimeoutMs,maxWait)
    if (!Number.isFinite(timeoutMs) || timeoutMs<=0) return fail('disabled')
    const at=now()
    try {
      if (!claim(id,auto,at)) return fail('busy')
    } catch { return fail('storage') }

    const current=new AbortController()
    pen={id,auto,controller:current}
    const signal=AbortSignal.any([outer,current.signal,model.signal].filter(Boolean))
    let stateAfter='failed'
    try {
      const topic=prompt(state,limit,companionNameOf(config))
      let result=null
      for (let attempt=0; attempt<2; attempt++) {
        const spent=now()-at
        const remainingMs=timeoutMs-spent
        if (!enabled(auto) || !ready(frame(),auto) || !model.connected() || signal.aborted || spent<0 || remainingMs<=0) {
          stateAfter='cancelled'
          return fail('cancelled')
        }
        if (attempt>0) {
          const b=llm.usage().buckets.muse
          if (!llm.checkBudget('daily') || (b.limit!==null && b.used>=b.limit)) {
            diagnostics?.count('essay','retryBudget')
            return fail('budget')
          }
        }
        result=await llm.call(topic,{purpose:'muse',gate:'daily',timeoutMs:remainingMs,signal,includeMeta:true})
        const elapsed=now()-at
        if (!enabled(auto) || !ready(frame(),auto) || !model.connected() || signal.aborted || elapsed>=timeoutMs || elapsed<0) {
          stateAfter='cancelled'
          return fail('cancelled')
        }
        if (attempt && result?.errorCode==='budget') diagnostics?.count('essay','retryBudget')
        if (result?.truncated===true && (result.ok===true || result.errorCode==='bad_response')) {
          diagnostics?.count('essay','truncated')
          if (attempt===0) continue
          return fail('bad_response')
        }
        break
      }
      if (!result?.ok) return fail(result?.errorCode==='budget'?'budget':'failed')
      const page=parsePage(result.text,limit)
      if (!page) return fail('bad_response')
      const outcome=commit(id,page)
      if (!outcome.ok) return outcome
      stateAfter='succeeded'
      try { notify() } catch { /* 通知失败不重写已落盘的页 */ }
      return outcome
    } finally {
      pen=null
      if (stateAfter!=='succeeded' && store.isOpen!==false) done.run(stateAfter,null,hash(id),now(),id)
    }
  }

  return {
    async write(requestId,signal) {
      if (typeof requestId!=='string' || !/^[A-Za-z0-9_-]{16,80}$/u.test(requestId) ||
          (signal!=null && !(signal instanceof AbortSignal))) return fail('invalid')
      return compose('essay:manual:'+hash(requestId),false,signal)
    },
    muse() { return compose('essay:auto:'+randomUUID(),true) },
    get writing() { return pen!==null },
    interrupt({autoOnly=false}={}) { if (pen && (!autoOnly || pen.auto)) pen.controller.abort() },
    close() {
      if (closed) return
      closed=true
      if (!pen) return
      pen.controller.abort()
      if (store.isOpen!==false) done.run('cancelled',null,hash(pen.id),now(),pen.id)
    },
  }
}
