// 私聊只接受独立问句。标题、正文、画面和用户自述不参与分类。
import {createHmac} from 'node:crypto'
import {contactWindow} from './outreach.js'
import {ymdIn} from './tz.js'
import {DEFAULT_COMPANION_NAME,companionNameOf,escapeRegExp,normalizeCompanionName} from './companion-name.js'

const questions = [
  ['painting', /^画(?:了|过)(?:几|多少)(?:幅|张)画$/u, /^(?:画了(?:什么画?|哪些画)|的画有哪些)$/u],
  ['note', /^写(?:了|过)(?:几|多少)篇随笔$/u, /^(?:写了(?:什么(?:随笔)?|哪些随笔)|的随笔有哪些)$/u],
  ['both', /^(?:完成了|创作了|有)(?:几件|多少件?)作品$/u, /^(?:(?:创作了|完成了)(?:什么|哪些)作品|有哪些作品|的作品有哪些)$/u],
]
const defaultAsk=/^(?:鲢汐[，,]?)?你(?:自己)?(今天|最近|一共|总共)?(.+?)(?:呢)?[?？。]?$/u

export function creationQuery(text, name=DEFAULT_COMPANION_NAME) {
  if (typeof text!=='string' || (text.length>96 || [...text].length>48)) return null
  const who=normalizeCompanionName(name)
  const re=who===DEFAULT_COMPANION_NAME ? defaultAsk : new RegExp(`^(?:${escapeRegExp(who)}[，,]?)?你(?:自己)?(今天|最近|一共|总共)?(.+?)(?:呢)?[?？。]?$`,'u')
  const match=re.exec(text.trim())
  if (!match) return null
  const [,when,ask]=match
  const period=when==='今天'?'今天':when==='最近'?'近七天':'累计'
  for (const [type,quantity,description] of questions) {
    if (quantity.test(ask) || (period!=='累计' && description.test(ask))) return {type,period}
  }
  return null
}

function day(at, zone) {
  const {year,month,day}=ymdIn(at,zone || undefined)
  return Date.UTC(+year,+month-1,+day)/86400e3
}

// 复用工作室签名密钥。来源行只含原窗摘要、种类、作品号、原请求号和校验值。
export function createCreationSummary({store,notebook,paintings,ledger,now}) {
  const {secret}=store.prepare('SELECT secret FROM art_signing_key WHERE singleton=1').get()
  const sign=data=>createHmac('sha256',secret).update(JSON.stringify(['creation-v1',...data])).digest('hex')
  const prefix=id=>'creation:1:'+sign(['window',id])+':'
  const write=store.prepare('INSERT INTO meta(key,value) VALUES (?,?)')
  const select=store.prepare('SELECT key,value FROM meta WHERE key GLOB ? ORDER BY key')
  const remove=store.prepare('DELETE FROM meta WHERE key GLOB ?')
  const success=store.prepare("SELECT result_id FROM studio_requests WHERE request_id=? AND kind=? AND state='succeeded'")
  const seal=(key,id,p)=>sign([key,id,p.id,p.at,...(p.artist
    ? [p.artist.medium,p.artist.title,p.artist.description] : [p.source,p.kind,p.book,p.title,p.text])])

  function mark(windowId,requestId,p) {
    if (!contactWindow(windowId)) return
    const key=prefix(windowId)+(p.artist?p.artist.medium:p.kind)+':'+p.id
    if (write.run(key,requestId+':'+seal(key,requestId,p)).changes!==1) throw Error('作品来源未保存')
  }

  // 原窗摘要与档案共用签名检查。无来源的自主创作、临时作品和伪造的作者标签均不算互动。
  function verifiedWorks(scope,type,config,visible) {
    let originals
    const notes=[],images=[]
    let draftCount=0
    for (const {key,value} of select.all(scope+'*')) {
      const marker=/^creation:1:[a-f0-9]{64}:(note|draft|local|service):([np][1-9]\d*)$/u.exec(key)
      if (!marker) continue
      const [,kind,id]=marker
      const record=typeof value==='string' && /^([A-Za-z0-9_-]{16,80}):([a-f0-9]{64})$/u.exec(value)
      if (!record) continue
      const [,requestId,signature]=record
      if (kind==='note' && type==='painting') continue
      if (kind!=='note' && type==='note') continue
      let image
      if (kind==='local' || kind==='service') {
        if (kind==='local' ? config.localDrawingEnabled!==true : config.imageEnabled!==true ||
            success.get(requestId,'paint')?.result_id!==id) continue
        image=paintings.get(id)
        if (image?.artist?.medium!==kind || image.artist.draftId || image.requestId!==requestId || seal(key,requestId,image)!==signature) continue
      } else {
        if (config.creativeNotesEnabled!==true || !['note','draft'].includes(kind) ||
            success.get(requestId,'note')?.result_id!==id) continue
        const page=notebook.read(id)
        if (page?.source!=='lianxi' || page.kind!==kind || seal(key,requestId,page)!==signature) continue
        if (kind==='note') {
          if (visible(page.at)) notes.push([id,signature])
          continue
        }
        // 服务作品还须有同一原稿、已完成的审批请求和实际在册的签名图。
        const draft=ledger.draft(id)
        if (!draft) continue
        if (visible(page.at)) draftCount++
        if (config.imageEnabled!==true) continue
        if (draft.completed && draft.state==='succeeded') {
          const result=success.get(draft.lastRequest,'paint')
          if (!result?.result_id) continue
          image=paintings.get(result.result_id)
          if (image?.artist?.medium!=='service' || image.artist.draftId!==id || image.requestId!==draft.lastRequest) continue
        } else {
          if (config.localDrawingEnabled!==true || !['failed','unknown'].includes(draft.state)) continue
          const local=ledger.fallback(draft.lastRequest)
          if (!local) continue
          image=paintings.get(local.id)
        }
      }
      if (image.persisted!==true || !visible(image.at)) continue
      originals ??= ledger.originals()
      if (originals.has(image.id)) images.push([image.id,signature])
    }
    return {notes,images,draftCount}
  }

  // 只把数字交给档案。标题、正文、原窗和作品编号都留在画室。
  function authoredCounts(config) {
    const at=now()
    const {notes,images,draftCount}=verifiedWorks('creation:1:','both',config,time=>Number.isSafeInteger(time) && time<=at)
    return {noteCount:notes.length,draftCount,paintCount:images.length}
  }

  function summary(windowId,text,config) {
    const query=creationQuery(text,companionNameOf(config))
    if (!query || !contactWindow(windowId) || config?.engineEnabled!==true || config.stateInjectEnabled!==true ||
        config.auditEnabled!==true || config.workModeEnabled!==false) return null
    const scope=prefix(windowId), at=now(), today=day(at,config.timezone)
    const visible=time=>Number.isSafeInteger(time) && time<=at &&
      (query.period==='累计' || today-day(time,config.timezone)<(query.period==='今天'?1:7))
    const {notes,images}=verifiedWorks(scope,query.type,config,visible)
    if (!notes.length && !images.length) return null
    const parts=[]
    if (notes.length) parts.push(notes.length+'篇随笔')
    if (images.length) parts.push(images.length+'幅画')
    return {version:sign(['answer',scope,query,today,notes,images]),text:query.period+'在本私聊完成了'+parts.join('、')+'。'}
  }
  // 网页只在这次已完成的原窗答复下展示作品。索引中不存窗口、原文、服务链接或图片字节。
  function replyPrefix({session,turnId,turn,seq}) {
    if (!contactWindow(session) || session.length>256 || typeof turnId!=='string' || !turnId.trim() ||
        turnId.length>256 || !Number.isSafeInteger(turn) || turn<0 || !Number.isSafeInteger(seq) || seq<0) return null
    return 'creation:1:reply:'+sign(['reply',session,turnId,turn,seq])+':'
  }
  function bindTurn(scope,id) {
    const key=replyPrefix(scope)
    if (!key || !/^p[1-9]\d{0,15}$/u.test(id)) return
    const image=paintings.get(id)
    if (!image?.persisted || !ledger.originals().has(id)) return
    write.run(key+id,seal(key,image.requestId,image))
  }
  function turnPainting(scope) {
    const key=replyPrefix(scope)
    if (!key) return null
    const rows=select.all(key+'*')
    if (rows.length!==1) return null
    const id=rows[0].key.slice(key.length)
    const image=paintings.get(id)
    if (!image?.persisted || !image.artist || rows[0].value!==seal(key,image.requestId,image) ||
        !ledger.originals().has(id)) return null
    return {turnId:scope.turnId,id,local:true,source:'lianxi',title:image.artist.title,medium:image.artist.medium}
  }
  return {mark,summary,authoredCounts,bindTurn,turnPainting,forget:id=>remove.run('creation:1:*:'+id)}
}
