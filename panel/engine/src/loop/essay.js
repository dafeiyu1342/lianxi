import { createHash, randomInt, randomUUID } from 'node:crypto'
import { ensureStudioSchema } from '../core/studio-store.js'

const minute = 60_000
const day = 1440 * minute
const maxWait = 30_000
const minChars = 12
const fail = reason => ({ ok:false, reason })
const hash = text => createHash('sha256').update(text).digest('hex')
const themes = ['风里的小船','花瓣的影子','云的背面','雨停后的颜色','纸上长出的树','未拆的春天','水里的月光','一颗安静的星']

// 不向模型传回调对象、窗口、原话、笔记内容、原始时钟或情绪数值。
function prompt({hour,mood},limit) {
  const time = hour<5 ? '夜深' : hour<11 ? '早上' : hour<14 ? '午间' : hour<18 ? '下午' : '夜晚'
  const tone = mood>.15 ? '轻快' : mood<-.15 ? '低落' : '平静'
  return [
    '我是鲢汐，正在自己的《随想》里写一篇全新的中文随笔。这页只写给自己。',
    '此刻是'+time+'，心绪'+tone+'。从“'+themes[randomInt(themes.length)]+'”展开想象，给一个小细节留一点余味。',
    '以“我”开头，只写我的想象、感受或愿望。不声称现实中发生了什么，不编造见闻、聊天、承诺、他人言行或身份。',
    '不用对话、称呼、问候、落款、网址、工具指令或 Markdown。只输出 JSON 对象，title 是 1 至 32 字的单行标题，text 是 '+minChars+' 至 '+limit+' 字的正文。',
  ].join('\n')
}

function parsePage(raw,limit) {
  if (typeof raw!=='string' || raw.length>3000) return null
  let page
  try { page=JSON.parse(raw) } catch { return null }
  if (!page || typeof page.title!=='string' || typeof page.text!=='string' || Object.keys(page).length!==2) return null
  const title=page.title.trim(), text=page.text.trim()
  if (!title || title.length>32 || /[\r\n\t\u2028\u2029]/u.test(title) ||
      !text.startsWith('我') || text.length<minChars || text.length>limit) return null
  const prose=title+'\n'+text
  if (!prose.isWellFormed() || /[\p{Cf}\x00-\x09\x0b-\x1f\x7f<>@]|https?:|www\.|[\[\]{}]|[“”「」]|[你您妳]|我们|咱们|主人|用户|(?<!无)聊|私信|对话|通话|交谈|消息|来信|发来|告诉我|提到过|答应过|(?:他|她|有人|朋友|我)说/u.test(prose)) return null
  return { title, text }
}

export function createEssayWriter({store,notebook,artistKey,config,model,llm,now=Date.now,frame,notify}) {
  ensureStudioSchema(store)
  const started=now()
  let pen=null, closed=false
  // 冒号不在普通工作室的外部编号字母表内。查询只取本次回执和原页身份。
  const prior=store.prepare("SELECT state,result_id FROM studio_requests WHERE request_id=? AND kind='note'")
  const exists=store.prepare("SELECT 1 FROM notebook_entries WHERE 'n'||seq=? AND source='lianxi' AND kind='note'")
  const expired=store.prepare("UPDATE studio_requests SET state='unknown',updated=? WHERE kind='note' AND state='running' AND request_id GLOB 'essay:*' AND updated<=?")
  // 独立进程间复用 studio_running 的唯一约束。失败和中断也保留尝试时间，禁止自动补扣。
  const reserve=store.prepare("INSERT INTO studio_requests(request_id,kind,fingerprint,state,created,updated) " +
    "SELECT ?, 'note', ?, 'running', ?, ? WHERE ? OR NOT EXISTS(SELECT 1 FROM studio_requests " +
    "WHERE kind='note' AND request_id GLOB 'essay:auto:*' AND created>?) ON CONFLICT DO NOTHING")
  const done=store.prepare("UPDATE studio_requests SET state=?,result_id=?,fingerprint=?,updated=? WHERE request_id=? AND kind='note' AND state='running'")
  const repeated=store.prepare("SELECT 1 FROM studio_requests WHERE kind='note' AND state='succeeded' AND request_id GLOB 'essay:*' AND fingerprint=? LIMIT 1")

  function enabled(auto) {
    return !closed && store.isOpen!==false && typeof artistKey==='symbol' && config.engineEnabled===true && config.creativeNotesEnabled===true &&
      (!auto || (config.autoEssayEnabled===true && config.museEnabled===true))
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
      expired.run(at,at-2*maxWait)
      if (reserve.run(id,hash(id),at,at,Number(!auto),at-day).changes!==1) return fail('busy')
    } catch { return fail('storage') }

    const current=pen=new AbortController()
    const signal=outer ? AbortSignal.any([outer,current.signal]) : current.signal
    let stateAfter='failed'
    try {
      const result=await llm.call(prompt(state,limit),{purpose:'muse',gate:'daily',timeoutMs,signal})
      const elapsed=now()-at
      if (!enabled(auto) || !ready(frame(),auto) || !model.connected() || signal.aborted || elapsed>=timeoutMs || elapsed<0) {
        stateAfter='cancelled'
        return fail('cancelled')
      }
      if (!result.ok) return fail(result.errorCode==='budget'?'budget':'failed')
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
    interrupt() { pen?.abort() },
    close() { closed=true; pen?.abort() },
  }
}
