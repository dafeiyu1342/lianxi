// 数据入口与模型工具分开。只有宿主所有者可以浏览、改写和提交外部画图。
// lianxi_jot 只能向此模块添加当前轮的本地原创新条目。
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { NOTEBOOK_LIMITS } from '../memory/notebook.js'
import { MAX_PAINTINGS } from '../memory/paintings.js'
import { ensureStudioSchema } from './studio-store.js'
import { decodeBase64, imageFormat } from './painting-image.js'

const fail = reason => ({ok:false,reason})
const ok = data => ({ok:true,...data})
const obj = x => x !== null && typeof x==='object' && !Array.isArray(x)
const exact = (body,fields) => obj(body) && Object.keys(body).every(k=>fields.includes(k))
const validRequest = id => typeof id==='string' && /^[A-Za-z0-9_-]{16,80}$/u.test(id)
const validVersion = n=>Number.isSafeInteger(n) && n>0
const validText = (v,limit)=>typeof v==='string' && v.length<=limit && v.isWellFormed()
  && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(v)
const validId = (id,kind)=>typeof id==='string' && id[0]===kind &&
  /^[np][1-9]\d{0,15}$/u.test(id) && Number.isSafeInteger(Number(id.slice(1)))
const hash = fields=>createHash('sha256').update(JSON.stringify(fields)).digest('hex')
const preview = text=>Array.from(text.replace(/\s+/gu,' ').trim()).slice(0,80).join('')
const noteFields=['book','title','text','pinned','favorite']
const sizes=['1024x1024','1024x1536','1536x1024']

function normalize(fields) {
  const copy = {...fields}
  if (typeof copy.book==='string' && !copy.book.trim()) copy.book='默认'
  if (typeof copy.title==='string' && !copy.title.trim()) copy.title=''
  return copy
}

function noteView(row,full=false) {
  const {id,book,title,text,at,touched,pinned,favorite,version,source,kind}=row
  return {id,book,title,at,touched,pinned,favorite,version,source,kind,chars:text.length,
    ...(full ? {text} : {preview:preview(text)})}
}
function noteResult(row) {
  if (!row) return fail('not-found')
  if (row.error) return fail(row.code || 'storage')
  return ok({note:noteView(row,true)})
}

// 文件路径、外部签名链接、完整输入和图片字节不会出现在目录。
function paintingView(row,full=false) {
  const {id,at,ext,version}=row
  const text=String(row.prompt || '')
  return {id,at,local:row.local===true,ephemeral:!!row.ephemeral,persisted:row.persisted!==false,
    ...(row.imported===true ? {imported:true}:{}),
    favorite:row.favorite===true,version,ext:ext||null,...(full?{prompt:text}:{preview:preview(text)})}
}

function jobView(row) {
  if (!row) return null
  const {request_id:requestId,state,result_id:paintingId,reason,created,updated}=row
  return {requestId,state,created,updated,...(paintingId?{paintingId}:{}),...(reason?{reason}:{})}
}

export function createStudio({store,notebook,paintings,now=Date.now,setup,paint,notify=()=>{}}) {
  ensureStudioSchema(store)
  const seed=randomBytes(32)
  let active=null, closed=false, pendingResult=null
  const read=store.prepare('SELECT * FROM studio_requests WHERE request_id=?')
  const imported=store.prepare('SELECT * FROM studio_imports WHERE request_id=?')
  const reserve=store.prepare('INSERT INTO studio_imports(request_id,fingerprint,created) VALUES(?,?,?)')
  const associate=store.prepare('UPDATE studio_imports SET painting_id=? WHERE request_id=? AND painting_id IS NULL')
  const latest=store.prepare("SELECT * FROM studio_requests WHERE kind='paint' ORDER BY created DESC,rowid DESC LIMIT 1")
  const insert=store.prepare('INSERT INTO studio_requests(request_id,kind,fingerprint,state,result_id,created,updated) VALUES (?,?,?,?,?,?,?)')
  const finish=store.prepare("UPDATE studio_requests SET state=?,result_id=?,reason=?,updated=? WHERE request_id=? AND state='running'")
  const tick=()=>Math.trunc(now())
  const signal=()=>{try { notify() } catch { /* 推送失败不重做写入 */ }}
  function record(...args) {
    if (insert.run(...args).changes!==1) throw new Error('请求登记失败')
  }

  // 重启后先对照画册。只有已落盘作品能证明生成完毕。其余中断任务保留待核对状态，不再发送。
  for (const row of store.prepare("SELECT request_id FROM studio_requests WHERE state='running'").all()) {
    const saved=paintings.list().find(p=>p.requestId===row.request_id)
    finish.run(saved?'succeeded':'unknown',saved?.id || null,saved?null:'unknown',tick(),row.request_id)
  }

  function addPage(fields,requestId,source) {
    if (imported.get(requestId)) return fail('conflict')
    const data=normalize(fields)
    const fingerprint=hash([source,data.kind||'note',...noteFields.map(key=>data[key])])
    const prior=read.get(requestId)
    if (prior) {
      if (prior.kind!=='note' || prior.fingerprint!==fingerprint) return fail('conflict')
      return noteResult(notebook.read(prior.result_id))
    }
    store.exec('SAVEPOINT studio_write')
    try {
      const row=notebook.write(data.text,{...data,source})
      if (row && !row.error) record(requestId,'note',fingerprint,'succeeded',row.id,tick(),tick())
      store.exec('RELEASE studio_write')
      if (row && !row.error) signal()
      return noteResult(row)
    } catch (err) {
      store.exec('ROLLBACK TO studio_write; RELEASE studio_write')
      throw err
    }
  }

  // 手机或外部工具绘制的成品可直接归入画册。只接收文件字节，不跟随 URL，不请求画图。
  function importImage(body) {
    if (!exact(body,['requestId','confirmed','prompt','b64']) || body.confirmed!==true ||
        !validRequest(body.requestId) || !validText(body.prompt,4000)) return fail('invalid')
    const {requestId,prompt,b64}=body
    const bytes=decodeBase64(b64)
    const ext=imageFormat(bytes)
    if (!ext) return fail('bad-image')
    const fingerprint=hash([prompt,createHash('sha256').update(bytes).digest('hex')])
    if (read.get(requestId)) return fail('conflict')
    const prior=imported.get(requestId)
    if (prior) {
      if (prior.fingerprint!==fingerprint) return fail('conflict')
      const saved=prior.painting_id ? paintings.get(prior.painting_id) : paintings.list().find(p=>p.requestId===requestId)
      if (saved?.imported && saved.requestId===requestId) return ok({painting:paintingView(saved,true)})
      return fail(prior.painting_id?'not-found':'storage')
    }
    if (active) return fail('busy')
    if (paintings.count()>=MAX_PAINTINGS) return fail('capacity')
    if (reserve.run(requestId,fingerprint,tick()).changes!==1) return fail('storage')
    const image=paintings.add({requestId,prompt,b64,ext,imported:true})
    if (!image?.id || !image.local) return fail('storage')
    try { associate.run(image.id,requestId) } catch { /* 重试时也可以从画册元数据核对编号 */ }
    signal()
    return ok({painting:paintingView(image,true)})
  }

  // 只将确认所需的域名和模型投影到界面。切换账号、端点、模型或协议后旧确认立即失效。
  function quote() {
    const {enabled,protocol,model,endpoint,secret}=setup()
    let target=''
    try {
      const u=new URL(endpoint)
      if (['http:','https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash) target=u.origin
    } catch { /* 未配置 */ }
    const ready=!!(enabled && model && secret && target)
    const configToken=createHmac('sha256',seed)
      .update(JSON.stringify([enabled,protocol,model,endpoint,secret])).digest('hex')
    return {enabled,ready,model,protocol,target,configToken}
  }
  function currentJob(row) {
    if (row?.kind!=='paint') return null
    return jobView(pendingResult?.request_id===row.request_id ? {...row,...pendingResult}:row)
  }
  const getJob=id=>currentJob(read.get(id))
  // 作品与任务回执在不同存储中。回执写盘失败时只重试登记，不能重新发送绘图请求。
  function flush() {
    if (!pendingResult) return true
    const {state,result_id,reason,updated,request_id}=pendingResult
    try {
      const result=finish.run(state,result_id,reason,updated,request_id)
      if (!result.changes && read.get(request_id)?.state!==state) return false
      pendingResult=null
      return true
    } catch { return false }
  }
  function complete(task,state,paintingId,reason) {
    if (closed || active!==task) return
    pendingResult={request_id:task.id,state,result_id:paintingId||null,reason:reason||null,updated:tick()}
    flush()
    active=null
    signal()
  }
  async function generate(task,prompt,size) {
    let reason='failed'
    const onError=(_,code)=>{
      if (['timeout','image-unavailable','cancelled','storage'].includes(code)) reason=code
    }
    try {
      const image=await paint(prompt,{ requestId:task.id, paintOpts:{size,download:true,signal:task.controller.signal},onError })
      if (task.controller.signal.aborted) return complete(task,'cancelled',null,'cancelled')
      if (!image?.id) return complete(task,'failed',null,reason)
      complete(task,'succeeded',image.id,image.persisted===false?'storage':image.local?null:'image-unavailable')
    } catch {
      if (task.controller.signal.aborted) complete(task,'cancelled',null,'cancelled')
      else complete(task,'unknown',null,'unknown')
    }
  }
  function start(body) {
    const {requestId,confirmed,configToken,size,prompt}=body
    if (!exact(body,['action','prompt','requestId','confirmed','configToken','size']) ||
        !validRequest(requestId) || !validText(prompt,4000) || !prompt.trim() ||
        !sizes.includes(size) || !validText(configToken,128) || confirmed!==true) return fail('invalid')
    const fingerprint=hash([prompt,size,configToken])
    if (imported.get(requestId)) return fail('conflict')
    const prior=read.get(requestId)
    if (prior) return prior.kind==='paint' && prior.fingerprint===fingerprint
      ? ok({job:currentJob(prior)}) : fail('conflict')
    if (active) return fail('busy')
    if (!flush()) return fail('storage')
    const current=quote()
    if (!current.enabled) return fail('disabled')
    if (!current.ready) return fail('not-configured')
    if (current.configToken!==configToken) return fail('config-changed')
    if (current.protocol==='dashscope' && prompt.length>800) return fail('invalid')
    if (paintings.count()>=MAX_PAINTINGS) return fail('capacity')
    // 先写回执再调用服务。开始之后只有显式新确认才能发起下一笔。
    const task={id:requestId, controller:new AbortController()}
    record(requestId,'paint',fingerprint,'running',null,tick(),tick())
    active=task
    void generate(task,prompt,current.protocol==='dashscope'?size.replace('x','*'):size)
    return ok({job:getJob(requestId)})
  }

  function run(body) {
    if (closed) return fail('disabled')
    if (!obj(body) || typeof body.action!=='string') return fail('invalid')
    const {action,id,expectedVersion,requestId}=body
    const match=(...keys)=>exact(body,['action',...keys])
    const isNote=validId(id,'n'), isPainting=validId(id,'p')
    if (action==='notes.list' || action==='paintings.list') {
      const {q='',favorite=false,book='',kind}=body
      if (!validText(q,NOTEBOOK_LIMITS.q) || typeof favorite!=='boolean') return fail('invalid')
      if (action==='notes.list') {
        if (!match('q','book','favorite','kind') || !validText(book,NOTEBOOK_LIMITS.book)
          || (kind!==undefined && !['note','draft'].includes(kind))) return fail('invalid')
        const {pieces,count,total,totalChars,books,limits}=notebook.snapshot({q,book:book||undefined,
          favorite:favorite || undefined,kind})
        return ok({items:pieces.map(p=>noteView(p)),count,total,totalChars,books,limits})
      }
      if (!match('q','favorite')) return fail('invalid')
      const all=paintings.list()
      const needle=q.trim().toLowerCase()
      const items=all.reverse().filter(p=>(!favorite || p.favorite) && String(p.prompt).toLowerCase().includes(needle))
        .map(p=>paintingView(p))
      const last=currentJob(latest.get())
      // 仍保留已受理的任务编号用于防重。已删除或重启丢失的临时作品不再给出查看入口。
      const missing=last?.paintingId && !all.some(p=>p.id===last.paintingId && p.requestId===last.requestId)
      return ok({items,count:items.length,total:all.length,limit:MAX_PAINTINGS,...quote(),
        active:active?getJob(active.id):null,latest:missing?null:last})
    }
    if (action==='notes.get' && isNote && match('id')) return noteResult(notebook.read(id))
    if (action==='notes.create' && validRequest(requestId) && match(...noteFields,'kind','requestId')) {
      const {action:ignored,requestId:unused,...fields}=body
      return addPage(fields,requestId,'owner')
    }
    if (action==='notes.update' && isNote && validVersion(expectedVersion) && match('id','patch','expectedVersion')
      && exact(body.patch,noteFields)) {
      const result=noteResult(notebook.update(id,normalize(body.patch),expectedVersion))
      if (result.ok) signal()
      return result
    }
    if (action==='notes.remove' && isNote && validVersion(expectedVersion) && match('id','expectedVersion')) {
      const result=notebook.remove(id,expectedVersion)
      if (result!==true) return fail(result?.code||'not-found')
      signal()
      return ok()
    }
    if (action==='paintings.get' && isPainting && match('id')) {
      const p=paintings.get(id)
      return p?ok({painting:paintingView(p,true)}):fail('not-found')
    }
    if (isPainting && validVersion(expectedVersion)) {
      const star=action==='paintings.favorite' && match('id','favorite','expectedVersion') && typeof body.favorite==='boolean'
      if (star || (action==='paintings.remove' && match('id','expectedVersion'))) {
        const result=star ? paintings.setFavorite(id,body.favorite,expectedVersion) : paintings.remove(id,expectedVersion)
        if (!result.ok) return fail(result.reason==='storage-failed'?'storage':result.reason)
        signal()
        return ok(star?{painting:paintingView(result.painting,true)}:{})
      }
    }
    if (action==='paint.start') return start(body)
    if (['paint.status','paint.cancel'].includes(action) && validRequest(requestId) && match('requestId')) {
      const job=getJob(requestId)
      if (!job) return fail('not-found')
      if (action==='paint.cancel' && active?.id===requestId) {
        active.controller.abort()
        complete(active,'cancelled',null,'cancelled')
        return ok({job:getJob(requestId)})
      }
      return ok({job})
    }
    return fail('invalid')
  }

  function close() {
    if (closed) return
    flush()
    closed=true
    // 进程离开后上游有可能已受理，保留 running 供下次启动核对，严禁自动重提。
    active?.controller.abort()
    active=null
  }
  return {
    run(body) { try { return run(body) } catch { return fail('storage') } },
    importImage(body) {
      if (closed) return fail('disabled')
      try { return importImage(body) } catch { return fail('storage') }
    },
    jot(fields,requestId) {
      if (closed || !validRequest(requestId) || !exact(fields,['text','kind','title','book'])) return fail('invalid')
      try {
        const result=addPage(fields,requestId,'lianxi')
        return result.ok ? ok() : fail(result.reason)
      } catch { return fail('storage') }
    },
    image(id) { return !closed && validId(id,'p') ? paintings.read(id) : null },
    close,
  }
}
