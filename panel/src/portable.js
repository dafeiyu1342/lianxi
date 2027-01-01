import {createHmac,randomBytes} from 'node:crypto'
import {setImmediate as yieldTurn} from 'node:timers/promises'
import {cleanPng,encodeTransfer,ITEM_LIMIT,MAX_TRANSFER_BYTES,PROFILE_LIMIT,safeHeading,safeNote,safeProfile} from './portable-format.js'

const names={user:'个人档案',project:'项目档案',self:'自我档案'}
const formats={
  keepsake:['lianxi-keepsake.html','text/html'],
  transfer:['lianxi-transfer.json','application/json'],
}
const printDate=at=>new Date(at).toISOString().slice(0,10)
const listedTime=at=>new Date(at).toISOString().slice(0,19).replace('T',' ')+' UTC'
const profileLabel=row=>[names[row.kind],row.project,row.field,row.value].filter(s=>s!==null).join(' · ')
const escape=text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')

function keepsake(records, companionName = '鲢汐') {
  const who = escape(String(companionName || '鲢汐').trim() || '鲢汐')
  const cards=records.map(row=>{
    if (row.type==='profile') {
      const name=row.kind==='project' ? row.project : names[row.kind]
      return '<article><small>'+escape(name)+'</small><h2>'+escape(row.field)+'</h2><p>'+escape(row.value)+'</p></article>'
    }
    const date=printDate(row.at)+' UTC'
    if (row.type==='note') return '<article><small>'+escape(row.book)+' · '+date+'</small><h2>'+escape(row.title)+
      '</h2><p>'+escape(row.text)+'</p></article>'
    return '<figure><img alt="'+who+'的画作" src="data:image/png;base64,'+row.png+'"><figcaption>画作 · '+date+'</figcaption></figure>'
  })
  return Buffer.from('<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
    '<title>'+who+' · 私人留念</title><style>'+
    '*{box-sizing:border-box}body{margin:auto;padding:clamp(20px,6vw,64px);max-width:840px;color:#15213a;background:white;font:17px/1.85 system-ui;overflow-wrap:anywhere}'+
    'header,article,figure{margin:0 0 2em;padding-bottom:1.5em;border-bottom:1px solid #d9e3f2}header{border-color:#4066a5}'+
    'h1,h2{font-family:serif;line-height:1.35;margin:.25em 0}h1{font-size:clamp(32px,8vw,56px);letter-spacing:.06em}'+
    'small,figcaption{color:#31598d;font-size:14px}p{white-space:pre-wrap;margin:.6em 0 0}img{display:block;max-width:100%;height:auto;margin:auto auto .7em}'+
    'figure{break-inside:avoid}h2{break-after:avoid}@media screen and (prefers-reduced-motion:no-preference){body{animation:appear .24s ease-out}@keyframes appear{from{opacity:0;transform:translateY(4px)}}}'+
    '</style><body><header><small>LIANXI · 私人留念</small><h1>'+who+'</h1>珍藏 '+cards.length+' 件</header>'+
    '<main>'+cards.join('')+'</main></body></html>')
}

function request(body) {
  if (body.action==='list') return Object.keys(body).length===1
  const {format,keys}=body
  return body.action==='export' && body.confirmed===true && Object.keys(body).length===4 &&
    typeof format==='string' && Object.hasOwn(formats,format) && Array.isArray(keys) && keys.length>0 &&
    keys.length<=ITEM_LIMIT && keys.every(k=>typeof k==='string' && /^[0-9a-f]{64}$/u.test(k)) && new Set(keys).size===keys.length
}

// 内存中只保留本次请求的候选。选择码随宿主重启失效，不允许反查原库编号。
function inventory(brain,peer,secret) {
  const cards=brain.profiles.localCards(peer)
  const works=brain.studio.run({action:'paintings.list'})
  if (!cards.ok || !works.ok) throw Error('unavailable')
  const entries=new Map()
  const labels=new Set()
  const add=(id,revision,caption,row)=>{
    // 按列表与确认框实际显示的文字编号，包内仍保留原文和标题。
    const name=caption.replace(/\s+/gu,' ').trim()
    let label=name
    for (let n=2;labels.has(label);n++) label=name+' · '+n
    labels.add(label)
    const key=createHmac('sha256',secret).update(JSON.stringify([id,revision,label,row])).digest('hex')
    entries.set(key,{id,label,row})
  }
  for (const {id,revision,...fields} of cards.items) {
    const row={type:'profile',...fields}
    if (safeProfile(row)) add(id,revision,profileLabel(row),row)
  }
  for (const {id,version,book,title,text,pinned,favorite,at} of brain.studio.originalNotes()) {
    const row={type:'note',book,title,text,pinned,favorite,at}
    if (safeNote(row)) add(id,version,book+' · '+title+' · '+listedTime(at),row)
  }
  // 工作室先核对签名与回执。下载只从受校验的本机文件取像素，不解析或请求远程地址。
  for (const p of works.items) {
    if (!p.persisted || !p.local || p.ephemeral || p.ext!=='png' || p.source!=='lianxi') continue
    const title=safeHeading(p.title,80) ? p.title+' · ' : ''
    add(p.id,p.version,title+listedTime(p.at),{type:'painting',at:p.at,favorite:p.favorite})
  }
  const total=cards.items.length+brain.notebook.count()+brain.paintings.count()
  return {entries,total}
}

export function portableAction(engine,owner,sendJson) {
  const secret=randomBytes(32)
  let busy=false
  return async (_req,res,peer,body)=>{
    const fail=(status,reason)=>sendJson(res,status,{ok:false,reason})
    if (!request(body)) return fail(400,'invalid')
    const brain=engine.brain
    if (!brain?.profiles?.localCards || !brain.studio?.originalNotes) return fail(503,'unavailable')
    if (busy) return fail(409,'busy')
    busy=true
    try {
      const {entries,total}=inventory(brain,peer,secret)
      const listing=body.action==='list'
      const keys=listing ? Array.from(entries.keys()) : body.keys
      const items=[],records=[]
      let bytes=0,profiles=0,paused=false
      for (const key of keys) {
        const entry=entries.get(key)
        if (!entry) return fail(409,'stale')
        const {row,id,label}=entry
        if (row.type==='painting') {
          await yieldTurn()
          paused=true
          if (!owner(peer)) return fail(403,'forbidden')
          if (engine.brain!==brain) return fail(503,'unavailable')
          const image=brain.paintings.read(id)
          const png=image && cleanPng(image.bytes)
          if (!png) {
            if (listing) continue
            return fail(409,'stale')
          }
          row.png=png.toString('base64')
        }
        const size=Buffer.byteLength(JSON.stringify(row))
        if (listing) {
          items.push({key,label,type:row.type,size})
          entries.delete(key)
        } else {
          bytes+=size
          if (bytes>MAX_TRANSFER_BYTES || (row.type==='profile' && ++profiles>PROFILE_LIMIT)) return fail(413,'too-large')
          records.push(row)
        }
      }
      if (!owner(peer)) return fail(403,'forbidden')
      if (paused) {
        const current=inventory(brain,peer,secret)
        if (keys.some(key=>!current.entries.has(key))) return fail(409,'stale')
      }
      if (listing) return sendJson(res,200,{ok:true,items,excluded:total-items.length})
      const file=body.format==='transfer' ? encodeTransfer(records) : keepsake(records, brain.companionName?.() || brain.config?.companionName)
      if (file.length>MAX_TRANSFER_BYTES) return fail(413,'too-large')
      const [name,mime]=formats[body.format]
      res.writeHead(200,{'content-type':mime+'; charset=utf-8','content-length':file.length,
        'content-disposition':'attachment; filename="'+name+'"','cache-control':'private, no-store',
        'cross-origin-resource-policy':'same-origin','x-content-type-options':'nosniff',
        'content-security-policy':"default-src 'none'; sandbox",'referrer-policy':'no-referrer'})
      res.end(file)
    } catch (e) {
      if (e?.message==='too-large') return fail(413,'too-large')
      return fail(503,'storage')
    } finally { busy=false }
  }
}
