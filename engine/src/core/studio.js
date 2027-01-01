// 所有者通过工作室浏览、整理及提交历史画稿。引擎直接绘画只接收本次新建的画意。
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { dirname, join } from 'node:path'
import { getMeta, iterateRows, setMeta } from './store.js'
import { NOTEBOOK_LIMITS } from '../memory/notebook.js'
import { MAX_PAINTINGS } from '../memory/paintings.js'
import { ensureStudioSchema } from './studio-store.js'
import { imageFormat } from './painting-image.js'
import { imageServiceBase } from './tools.js'
import { createArtLedger } from './art-ledger.js'
import { createCreationSummary } from './creation-summary.js'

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

// 旧客户端没有 page，仍可读原目录。新面板先筛选全目录，只生成本页的摘要。
function catalog(rows,page,size,view,meta) {
  const count=rows.length
  if (page===undefined) return ok({...meta,count,items:rows.map(view)})
  const pages=Math.max(1,Math.ceil(count/size))
  const current=Math.min(page,pages)
  const start=(current-1)*size
  return ok({...meta,count,items:rows.slice(start,start+size).map(view),page:current,pages})
}

function newest(rows) {
  let item
  for (const row of rows) {
    if (!item || row.at>item.at || (row.at===item.at && Number(row.id.slice(1))>Number(item.id.slice(1)))) item=row
  }
  return item
}

// 文件路径、外部签名链接、完整输入和图片字节不会出现在目录。
function paintingView(row,full=false,legacy=false) {
  const {id,at,ext,version}=row
  const text=String(row.prompt || '')
  return {id,at,local:row.local===true,ephemeral:!!row.ephemeral,persisted:row.persisted!==false,
    ...(!legacy && row.artist ? {title:row.artist.title,medium:row.artist.medium,
      ...(full ? {description:row.artist.description}:{}),source:'lianxi'} : {}),
    ...(row.imported===true ? {imported:true}:{}),
    favorite:row.favorite===true,version,ext:ext||null,...(full?{prompt:text}:{preview:preview(text)})}
}

// 沿用原有 reason 列。只持久化固定分类，旧回执和工具仍读取原来的粗粒度状态。
const paintIssues=new Set(['auth','access','policy','quota','rate_limit','endpoint','model','size',
  'invalid_request','network','timeout','upstream','bad_response','download','storage'])
function jobView(row,draftId) {
  if (!row) return null
  const {request_id:requestId,state,result_id:paintingId,created,updated}=row
  const issue=paintIssues.has(row.reason) ? row.reason : undefined
  const reason=!issue || issue==='timeout' || issue==='storage' ? row.reason : issue==='download' ? 'image-unavailable' : state
  return {requestId,draftId,state,created,updated,...(paintingId?{paintingId}:{}),...(reason?{reason}:{}),...(issue?{issue}:{})}
}

export function createStudio({store,notebook,paintings,now=Date.now,setup,paint,artistKey,notify=()=>{},onClose,fallback,onPaint,safeDraft}) {
  ensureStudioSchema(store)
  const ledger=createArtLedger(store,notebook,paintings)
  const creations=createCreationSummary({store,notebook,paintings,ledger,now})
  const seed=randomBytes(32)
  const confirmationRevision='studio:approval-revision'
  let active=null, closed=false, pendingResult=null
  let lastIssue
  const read=store.prepare('SELECT * FROM studio_requests WHERE request_id=?')
  const uncertainScene=store.prepare("SELECT 1 FROM studio_requests WHERE kind='paint' AND fingerprint=? AND updated>? AND updated<=? AND (state IN ('unknown','cancelled') OR reason='storage') LIMIT 1")
  const imported=store.prepare('SELECT * FROM studio_imports WHERE request_id=?')
  const latest=store.prepare(`SELECT s.* FROM studio_requests s JOIN art_intents a ON s.request_id=a.request_id
    WHERE s.kind='paint' ORDER BY s.created DESC,s.rowid DESC LIMIT 1`)
  const insert=store.prepare('INSERT INTO studio_requests(request_id,kind,fingerprint,state,result_id,created,updated) VALUES (?,?,?,?,?,?,?)')
  const finish=store.prepare("UPDATE studio_requests SET state=?,result_id=?,reason=?,updated=? WHERE request_id=? AND state='running'")
  const tick=()=>Math.trunc(now())
  const signal=()=>{try { notify() } catch { /* 推送失败不重做写入 */ }}
  function record(...args) {
    if (insert.run(...args).changes!==1) throw new Error('请求登记失败')
  }
  function transaction(fn) {
    store.exec('SAVEPOINT studio_decision')
    try {
      const result=fn()
      store.exec('RELEASE studio_decision')
      return result
    } catch (error) {
      store.exec('ROLLBACK TO studio_decision; RELEASE studio_decision')
      throw error
    }
  }

  // 直接创建大脑时没有 boot 的单写者锁。单独锁住外部请求，不阻塞主库的聊天事务。
  const running=store.prepare("SELECT request_id FROM studio_requests WHERE kind='paint' AND state='running'")
  const {file}=store.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get()
  function claimService() {
    const lock=new DatabaseSync(file==='' ? ':memory:' : join(dirname(file),'.studio.sqlite'))
    try {
      lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
      return lock
    } catch (error) {
      lock.close()
      if (error.errcode===5) return null // SQLITE_BUSY，另一实例仍在绘制
      throw error
    }
  }
  // 只有取得锁才能判定上次任务已中断。仅文件和已签回执均可核对时恢复成功。
  const interrupted=running.get()
  if (interrupted) {
    const lock=claimService()
    if (lock) {
      try {
        const id=interrupted.request_id
        const originals=ledger.originals()
        const saved=paintings.albumEntries().find(p=>p.requestId===id && p.persisted && originals.has(p.id))
        finish.run(saved?'succeeded':'unknown',saved?.id || null,saved?null:'unknown',tick(),id)
      } finally { lock.close() }
    }
  }

  function addPage(fields,requestId,source,size,windowId,localOnly) {
    if (imported.get(requestId)) return fail('conflict')
    const data=normalize(fields)
    const identity=[source,data.kind||'note',...noteFields.map(key=>data[key])]
    if (data.kind==='draft') identity.push(size)
    // 本子会裁掉首尾空白。新署名随笔按落盘值核对，旧请求仍能凭当时提交的原值重放。
    const signedNote=source==='lianxi' && data.kind==='note'
    const fingerprint=hash(signedNote ? identity.map(x=>typeof x==='string'?x.trim():x) : identity)
    const prior=read.get(requestId)
    if (prior) {
      if (prior.kind!=='note' || (prior.fingerprint!==fingerprint && (!signedNote || prior.fingerprint!==hash(identity)))) return fail('conflict')
      return noteResult(notebook.read(prior.result_id))
    }
    store.exec('SAVEPOINT studio_write')
    try {
      const row=notebook.write(data.text,{...data,source},source==='lianxi' ? artistKey : undefined)
      if (row && !row.error) {
        record(requestId,'note',fingerprint,'succeeded',row.id,tick(),tick())
        if (row.kind==='draft') ledger.mark(row,requestId,size,localOnly)
        if (source==='lianxi') creations.mark(windowId,requestId,row)
      }
      store.exec('RELEASE studio_write')
      if (row && !row.error) signal()
      return noteResult(row)
    } catch (err) {
      store.exec('ROLLBACK TO studio_write; RELEASE studio_write')
      throw err
    }
  }

  // 只将确认所需的域名和模型投影到界面。切换账号、端点、模型或协议后旧确认立即失效。
  function quote(page,direct=false) {
    const {enabled,protocol,model,endpoint,secret}=setup()
    const base=imageServiceBase(endpoint,protocol)
    const target=base ? new URL(base).origin : ''
    const ready=!!(enabled && model && secret && target)
    const configToken=(page || direct) && createHmac('sha256',seed)
      .update(JSON.stringify([getMeta(store,confirmationRevision),enabled,protocol,model,endpoint,secret,
        ...(direct ? ['direct'] : [page.id,page.version,page.size,page.text,page.lastRequest,page.state])])).digest('hex')
    return {enabled,ready,model,protocol,target,...(configToken ? {configToken}:{})}
  }
  // 入队时只保留对应当前服务的短期凭据。不能拿它提交或读取任何已有画稿。
  function paintPermit() {
    if (closed || store.isOpen===false) return null
    const current=quote(null,true)
    return current.ready ? current.configToken : null
  }
  function canMuse() {
    if (closed || active || running.get()) return false
    const last=ledger.lastDrawing()
    return last===null || tick()-last>=86400e3
  }
  function jobInfo(page) {
    const last=page ? (page.lastRequest ? getJob(page.lastRequest) : null) : currentJob(latest.get())
    const missing=last?.paintingId && !ledger.originals().has(last.paintingId)
    const activeId=active?.id ?? running.get()?.request_id
    const job=activeId && getJob(activeId)
    return {...quote(page),active:job?.state==='running'?job:null,latest:missing?null:last}
  }
  function currentJob(row) {
    if (row?.kind!=='paint') return null
    const job=jobView(row.state==='running' && pendingResult?.request_id===row.request_id ? {...row,...pendingResult}:row,ledger.draftId(row.request_id))
    if (job.state==='failed' || job.state==='unknown') {
      const image=ledger.fallback(job.requestId)
      if (image) job.fallbackPaintingId=image.id
    }
    return job
  }
  const getJob=id=>currentJob(read.get(id))
  const currentDraft=row=>row?.state==='running' && pendingResult && row.lastRequest===pendingResult.request_id
    ? {...row,state:pendingResult.state} : row
  // 作品与任务回执在不同存储中。回执写盘失败时只重试登记，不能重新发送绘图请求。
  function flush() {
    if (!pendingResult) return true
    // 外层事务可能回滚。仅在回执真正落盘后才能清掉待补写结果。
    if (store.isTransaction) return false
    const {state,result_id,reason,updated,request_id}=pendingResult
    try {
      const result=finish.run(state,result_id,reason,updated,request_id)
      if (!result.changes && read.get(request_id)?.state!==state) return false
      pendingResult=null
      return true
    } catch { return false }
  }
  // 一件创作只按能核对的最终落盘结果反馈一次。回执补写、页面查询与重启不重复记账。
  function feedback(saved,localFallback=false) {
    try { onPaint?.(saved,localFallback) }
    catch { console.warn('[studio] 绘画反馈未完成') }
  }
  function complete(task,state,paintingId,reason) {
    if (closed || active!==task) return
    if (!task.stale) lastIssue=paintIssues.has(reason) ? reason : undefined
    pendingResult={request_id:task.id,state,result_id:paintingId||null,reason:reason||null,updated:tick()}
    flush()
    task.lock.close()
    active=null
    if (state!=='cancelled') {
      const local=task.fallbackSaved===true
      feedback(local || (state==='succeeded' && !!paintingId && reason!=='storage'),local)
    }
    signal()
  }
  async function generate(task,page) {
    let reason='failed', noFallback=false, issue
    const uncertain=['timeout','image-unavailable','unknown']
    const onError=(_,code,blocked,category)=>{
      if (blocked) noFallback=true
      if (uncertain.includes(code) || code==='cancelled' || code==='storage') reason=code
      if (paintIssues.has(category)) issue=category
      else if (code==='image-unavailable') issue='download'
      else if (code==='unknown') issue='bad_response'
    }
    try {
      const image=await paint(page.text,{requestId:task.id,artist:task.artist,valid:task.valid,
        paintOpts:{size:task.size,download:true,signal:task.signal},onError})
      if (task.signal.aborted || reason==='cancelled' || (task.valid && !task.valid())) return complete(task,'cancelled',null,'cancelled')
      if (!image?.id) {
        // 不能把本地成功写成服务成功。保留同一把锁，原任务只允许本地补画一次。
        const state=uncertain.includes(reason)?'unknown':'failed'
        if (task.fallback && !noFallback) {
          task.upstream={state,reason:issue || reason}
          const valid=()=>active===task && !closed && task.permit===paintPermit() && (!task.valid || task.valid())
          await task.fallback({reason,valid,signal:task.signal,requestId:task.id,windowId:task.windowId})
        }
        return complete(task,state,null,issue || reason)
      }
      if (!ledger.attest(image.id,task.id)) return complete(task,'unknown',null,'image-unavailable')
      if (task.windowId && image.persisted===true) markOrigin(task.windowId,task.id,image)
      complete(task,'succeeded',image.id,image.persisted===false?'storage':null)
    } catch {
      if (task.upstream) return complete(task,task.upstream.state,null,task.upstream.reason)
      if (task.signal.aborted) complete(task,'cancelled',null,'cancelled')
      else complete(task,'unknown',null,'unknown')
    }
  }

  // 单独选择已存画稿时只能照原稿提交。直接绘图不走这个所有者接口。
  function start(body) {
    const {requestId,confirmed,configToken,draftId,expectedVersion}=body
    if (!exact(body,['action','draftId','requestId','expectedVersion','confirmed','configToken']) ||
        !validRequest(requestId) || !validId(draftId,'n') || !validVersion(expectedVersion) ||
        !validText(configToken,128) || confirmed!==true) return fail('invalid')
    return submit(body,hash([draftId,expectedVersion,configToken]))
  }
  async function paintOwn({requestId,title,prompt,size='1024x1024',permit,windowId,signal,valid,scene},key) {
    if (closed || typeof artistKey!=='symbol' || key!==artistKey || signal?.aborted || !permit ||
        store.isTransaction || !valid()) return fail('unavailable')
    if (!validRequest(requestId) || !sizes.includes(size) || !validText(title,80) || !title.trim() ||
        !validText(prompt,4000) || !prompt.trim()) return fail('invalid')
    const direct={page:{title,text:prompt,size},windowId,signal,scene,valid:()=>valid() && permit===paintPermit()}
    return submit({requestId},ledger.sceneKey(windowId,prompt),direct)
  }
  function submit(body,fingerprint,direct) {
    const {requestId}=body
    if (imported.get(requestId)) return fail('conflict')
    const prior=read.get(requestId)
    if (direct && prior) return fail('limit')
    if (prior) return prior.kind==='paint' && prior.fingerprint===fingerprint && ledger.hasTicket(requestId)
      ? ok({job:currentJob(prior)}) : fail('conflict')
    if (ledger.hasTicket(requestId) || paintings.albumEntries().some(p=>p.requestId===requestId)) return fail('conflict')
    if (active) return fail('busy')
    if (!flush()) return fail('storage')
    if (running.get()) return fail('busy')
    const lock=claimService()
    if (!lock) return fail('busy')
    let decision
    try { decision=prepare(body,fingerprint,lock,direct) }
    finally { if (!active) lock.close() }
    if (!decision.ok) return decision
    const done=generate(active,decision.page)
    if (direct) {
      signal()
      return done.then(()=>{
        if (closed || store.isOpen===false) return fail('cancelled')
        const job=getJob(requestId)
        if (job.fallbackPaintingId) return ok({id:job.fallbackPaintingId,persisted:paintings.get(job.fallbackPaintingId).persisted,
          fallback:job.state})
        return job.state==='succeeded' ? ok({id:job.paintingId,persisted:job.reason!=='storage'}) : fail(job.state)
      })
    }
    return ok({job:getJob(requestId)})
  }
  function prepare({requestId,draftId,expectedVersion,configToken},fingerprint,lock,direct) {
    const page=direct ? direct.page : ledger.draft(draftId)
    if (!page) return fail('not-artist')
    if (page.state==='succeeded' || page.completed) return fail('already-drawn')
    if (!direct && expectedVersion!==page.version) return fail('draft-changed')
    const current=quote(direct ? null : page)
    if (!current.enabled) return fail('disabled')
    if (!current.ready) return fail('not-configured')
    if (direct ? !direct.valid() : current.configToken!==configToken) return fail('config-changed')
    if (!direct?.windowId && (page.localOnly || (safeDraft && !safeDraft(page)))) return fail('privacy')
    // 同一私聊结果未明时，换消息号、标题、画幅也不自动重提。手动核对后重画另走画室。
    const at=tick()
    if (direct?.windowId && uncertainScene.get(fingerprint,at-600000,at)) return fail('recent')
    // 取得共用锁后复查。主动绘图的失败或结果未知也占用本周期，重启不重复提交。
    if (direct && !direct.windowId && !canMuse()) return fail('limit')
    if (page.text.length>(current.protocol==='dashscope'?800:4000)) return fail('invalid')
    if (ledger.originals().size>=MAX_PAINTINGS) return fail('capacity')
    const artist={medium:'service',title:page.title,description:page.text}
    if (!direct) Object.assign(artist,{draftId,draftVersion:page.version})
    const controller=new AbortController()
    const task={id:requestId,controller,artist,lock,windowId:direct?.windowId,valid:direct?.valid,
      permit:paintPermit(),fallback:fallback?.(page,direct?.scene),
      signal:direct?.signal ? AbortSignal.any([direct.signal,controller.signal]) : controller.signal,
      size:current.protocol==='dashscope'?page.size.replace('x','*'):page.size}
    // 先持久化任务和创作意图，确认写入后才发到服务端。
    transaction(()=>{
      record(requestId,'paint',fingerprint,'running',null,tick(),tick())
      ledger.plan(requestId,artist,tick())
    })
    active=task
    return ok({page})
  }

  function markOrigin(windowId,requestId,image) {
    // 作品已保存，来源标记暂时写不进去也不能因此重发绘制请求。
    try { creations.mark(windowId,requestId,image) }
    catch { console.warn('[studio] 作品已保存，原窗来源未登记') }
  }
  // 仅由引擎自己的画笔提交。此通道无法调用模型、使用服务密钥或读用户上传的图片。
  function saveLocal(artist,bytes,key,windowId,parent) {
    if (closed || typeof artistKey!=='symbol' || key!==artistKey || artist?.medium!=='local') return fail('invalid')
    if (parent ? active?.id!==parent || !active.upstream || active.signal.aborted : active || running.get()) return fail('busy')
    if (ledger.originals().size>=MAX_PAINTINGS) return fail('capacity')
    if (imageFormat(bytes)!=='png') return fail('bad-image')
    const requestId=parent ? ledger.fallbackKey(parent) : randomUUID()
    ledger.plan(requestId,artist,tick())
    const image=paintings.add({requestId,prompt:artist.description,b64:bytes.toString('base64'),ext:'png',artist},artistKey)
    if (!image?.id || !ledger.attest(image.id,requestId)) return fail('storage')
    if (image.persisted===true) markOrigin(windowId,requestId,image)
    if (parent) active.fallbackSaved=image.persisted===true
    else { feedback(image.persisted===true); signal() }
    return ok({id:image.id,persisted:image.persisted})
  }

  // 本子有两种写作回执。旧版署名页、损坏或丢失回执不能仅凭 source 打包。
  function originalNotes() {
    if (closed) throw Error('disabled')
    const pages=notebook.list({kind:'note'})
    if (!pages.length) return []
    const receipts=new Map()
    const check=store.prepare("SELECT request_id,fingerprint,result_id FROM studio_requests WHERE kind='note' AND state='succeeded' AND result_id IN (SELECT 'n'||seq FROM notebook_entries WHERE kind='note')")
    for (const r of iterateRows(check)) receipts.set(r.result_id,receipts.has(r.result_id)?null:r)
    return pages.flatMap(row=>{
      if (row.source!=='lianxi') return []
      const receipt=receipts.get(row.id)
      if (!receipt) return []
      if (receipt.request_id.startsWith('essay:')) {
        return createHash('sha256').update(row.text.replace(/\s+/gu,'')).digest('hex')===receipt.fingerprint ? [row] : []
      }
      const matches=title=>hash(['lianxi','note',row.book,title,row.text,null,null])===receipt.fingerprint
      if (matches(row.title)) return [row]
      // 只对确实省略了标题的原始回执兼容旧版截断在空格上的情形，不回写原件。
      if (!matches('')) return []
      const oldTitle=Array.from(row.text.replace(/\s+/gu,' ')).slice(0,12).join('')
      const title=oldTitle.trimEnd()
      return row.title===oldTitle || row.title===title ? [{...row,title}] : []
    })
  }

  function run(body) {
    if (closed) return fail('disabled')
    if (!obj(body) || typeof body.action!=='string') return fail('invalid')
    const {action,id,expectedVersion,requestId}=body
    const match=(...keys)=>exact(body,['action',...keys])
    const isNote=validId(id,'n'), isPainting=validId(id,'p')
    const legacy=action.startsWith('materials.')
    if (action==='preview' && match()) {
      const note=newest(originalNotes())
      const ids=ledger.originals()
      const painting=newest(paintings.list().filter(p=>p.local && ids.has(p.id)))
      return ok({note:note ? noteView(note) : null,painting:painting ? paintingView(painting) : null})
    }
    if (['notes.list','paintings.list','materials.list','drafts.list'].includes(action)) {
      const {q='',favorite=false,book='',kind,page}=body
      if (page!==undefined && !validVersion(page)) return fail('invalid')
      if (!validText(q,NOTEBOOK_LIMITS.q) || typeof favorite!=='boolean') return fail('invalid')
      if (action==='notes.list') {
        if (!match('q','book','favorite','kind','page') || !validText(book,NOTEBOOK_LIMITS.book)
          || (kind!==undefined && !['note','draft'].includes(kind))) return fail('invalid')
        const {pieces,total,totalChars,books,limits}=notebook.snapshot({q,book:book||undefined,favorite,kind})
        return catalog(pieces,page,6,p=>noteView(p),{total,totalChars,books,limits})
      }
      const needle=q.trim().toLowerCase()
      if (action==='drafts.list') {
        if (!match('q','page')) return fail('invalid')
        flush()
        const all=ledger.drafts().map(currentDraft)
        const rows=all.filter(p=>[p.title,p.text].some(x=>x.toLowerCase().includes(needle)))
        return catalog(rows,page,6,({id,title,text,at,version,size,state})=>
          ({id,title,preview:preview(text),at,version,size,state}),{total:all.length,...jobInfo()})
      }
      if (!match('q','favorite','page')) return fail('invalid')
      const ids=ledger.originals()
      const all=paintings.list().filter(p=>ids.has(p.id)!==legacy)
      const rows=all.reverse().filter(p=>(!favorite || p.favorite) &&
        (legacy?[p.prompt]:[p.artist.title,p.artist.description,p.prompt])
          .some(x=>typeof x==='string' && x.toLowerCase().includes(needle)))
      return catalog(rows,page,8,p=>paintingView(p,false,legacy),{total:all.length,limit:MAX_PAINTINGS})
    }
    if (action==='drafts.get' && isNote && match('id')) {
      flush()
      const row=currentDraft(ledger.draft(id))
      if (!row) return fail('not-artist')
      if (row.state==='succeeded' || row.completed) return fail('already-drawn')
      return ok({draft:{...noteView(row,true),size:row.size,state:row.state},...jobInfo(row)})
    }
    if (action==='notes.get' && isNote && match('id')) return noteResult(notebook.read(id))
    if (action==='notes.create' && validRequest(requestId) && match(...noteFields,'kind','requestId')) {
      if (body.kind!==undefined && body.kind!=='note') return fail('invalid')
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
      if (pendingResult && ledger.draftId(pendingResult.request_id)===id) flush()
      if (active?.artist?.draftId===id || ledger.draft(id)?.state==='running') return fail('busy')
      const result=transaction(()=>{
        const removed=notebook.remove(id,expectedVersion)
        if (removed===true) { ledger.forget(id); creations.forget(id) }
        return removed
      })
      if (result!==true) return fail(result?.code||'not-found')
      signal()
      return ok()
    }
    if (isPainting && (legacy || action.startsWith('paintings.'))) {
      const p=paintings.get(id)
      if (!p || ledger.originals().has(id)===legacy) return fail('not-found')
      if (['paintings.get','materials.get'].includes(action) && match('id')) {
        return ok({painting:paintingView(p,true,legacy)})
      }
      if (!validVersion(expectedVersion)) return fail('invalid')
      const star=action==='paintings.favorite' && match('id','favorite','expectedVersion') && typeof body.favorite==='boolean'
      if (star || (['paintings.remove','materials.remove'].includes(action) && match('id','expectedVersion'))) {
        const result=star ? paintings.setFavorite(id,body.favorite,expectedVersion) : paintings.remove(id,expectedVersion)
        if (!result.ok) return fail(result.reason==='storage-failed'?'storage':result.reason)
        signal()
        if (!star && !legacy) {
          // 文件已移除。读摘要时还会核对在册原件，旧凭据不能替代作品。
          try { creations.forget(id) } catch { console.warn('[studio] 画作已移除，来源标记未清理') }
        }
        return ok(star?{painting:paintingView(result.painting,true)}:{})
      }
    }
    if (action==='paint.start') return start(body)
    if (['paint.status','paint.cancel'].includes(action) && validRequest(requestId) && match('requestId')) {
      if (pendingResult?.request_id===requestId) flush()
      const job=getJob(requestId)
      if (!job || !ledger.hasTicket(requestId)) return fail('not-found')
      if (action==='paint.cancel' && active?.id===requestId) {
        active.controller.abort()
        if (active.upstream) complete(active,active.upstream.state,null,active.upstream.reason)
        else complete(active,'cancelled',null,'cancelled')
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
    onClose?.()
    // 进程离开后上游有可能已受理，保留 running 供下次启动核对，严禁自动重提。
    active?.controller.abort()
    active?.lock.close()
    active=null
  }
  return {
    run(body) { try { return run(body) } catch { return fail('storage') } },
    authoredCounts:creations.authoredCounts, counts:ledger.counts, lastLocal:ledger.lastLocal, saveLocal, paintPermit, paintOwn, canMuse,
    get drawing() { return active!==null },
    get lastIssue() { return lastIssue },
    originalNotes,
    hasRoom:()=>!closed && ledger.originals().size<MAX_PAINTINGS,
    revokeFallback() { if (active) active.fallback=null },
    invalidateQuotes({keepManual=false,defer=false}={}) {
      setMeta(store,confirmationRevision,randomUUID())
      // 中断请求无法回滚，必须先提交设置。
      const release=()=>{
        lastIssue=undefined
        if (active) active.stale=true
        if (active && (!keepManual || active.valid)) active.controller.abort()
      }
      if (defer) return release
      release()
    },
    bindTurn(scope,id,key) {
      if (closed || typeof artistKey!=='symbol' || key!==artistKey) return
      creations.bindTurn(scope,id)
    },
    turnPainting(scope) { return closed ? null : creations.turnPainting(scope) },
    creationSummary(windowId,text,config,key) {
      if (closed || typeof artistKey!=='symbol' || key!==artistKey) return null
      return creations.summary(windowId,text,config)
    },
    jot(fields,requestId,key,size='1024x1024',windowId,localOnly=false) {
      if (closed || typeof artistKey!=='symbol' || key!==artistKey || !sizes.includes(size) ||
        !validRequest(requestId) || !exact(fields,['text','kind','title','book'])) return fail('invalid')
      try {
        const result=addPage(fields,requestId,'lianxi',size,windowId,localOnly)
        return result.ok ? ok() : fail(result.reason)
      } catch { return fail('storage') }
    },
    image(id,legacy=false) {
      if (closed || !validId(id,'p') || ledger.originals().has(id)===legacy) return null
      return paintings.read(id)
    },
    close,
  }
}
