// 画稿签明作者和原始内容，作品再核对实际图片。星标和置顶不改变来处。
import {createHash,createHmac,randomBytes} from 'node:crypto'
import {ensureArtistSchema} from './studio-store.js'
import {iterateRows} from './store.js'

const fields=a=>[a.medium,a.title,a.description,a.draftId||null,a.draftVersion||null]
export function createArtLedger(db,notebook,paintings) {
  ensureArtistSchema(db)
  const lookup=db.prepare('SELECT secret FROM art_signing_key WHERE singleton=1')
  const signer=lookup.get()
  const secret=signer?.secret || randomBytes(32)
  const sign=parts=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex')
  const proof=db.prepare('SELECT * FROM art_drafts WHERE note_id=?')
  const insert=db.prepare('INSERT INTO art_drafts(note_id,source_request,size,seal) VALUES (?,?,?,?)')
  const ticket=db.prepare('SELECT * FROM art_intents WHERE request_id=?')
  const stage=db.prepare('INSERT INTO art_intents(request_id,medium,note_id,note_version,created,ticket) VALUES (?,?,?,?,?,?)')
  const posted=db.prepare('UPDATE art_intents SET painting_id=?,receipt=? WHERE request_id=? AND receipt IS NULL')
  const history=db.prepare(`SELECT r.* FROM art_intents a JOIN studio_requests r ON r.request_id=a.request_id
    WHERE a.note_id=? ORDER BY r.rowid DESC LIMIT 1`)
  const attempts=db.prepare(`SELECT a.request_id,a.created,a.note_version,a.ticket FROM art_intents a
    JOIN studio_requests r ON r.request_id=a.request_id
    WHERE a.note_id=? AND a.medium='service' AND r.kind='paint' AND r.state IN ('failed','unknown') ORDER BY r.rowid`)
  const waiting=db.prepare(`SELECT d.note_id FROM art_drafts d
    WHERE NOT EXISTS(SELECT 1 FROM art_intents a JOIN studio_requests r ON a.request_id=r.request_id
      WHERE a.note_id=d.note_id AND (a.receipt IS NOT NULL OR r.state='succeeded')) ORDER BY d.rowid DESC`)
  const detach=db.prepare('DELETE FROM art_drafts WHERE note_id=?')
  const issued=db.prepare(`SELECT max(created) AS at FROM art_intents WHERE medium='local' AND receipt IS NOT NULL`)
  const last=db.prepare("SELECT max(created) AS at FROM art_intents WHERE (medium='local' AND receipt IS NOT NULL) OR (medium='service' AND note_id IS NULL)")
  function pageSeal(row,id,size) {
    return sign(['draft',id,size,row.id,row.source,row.kind,row.book,row.title,row.text,row.at])
  }
  function mark(row,id,size,localOnly=false) {
    const seal=pageSeal(row,id,size)
    if (row.source!=='lianxi' || row.kind!=='draft' ||
        insert.run(row.id,id,size,localOnly ? sign(['local-only',seal]) : seal).changes!==1) throw new Error('无法核对画稿')
  }
  // 旧版允许手改署名稿。仅当已有的原始工具提交摘要可逐字核对时才承接，
  // 其余记录仍留在本子，不以来源字段单独授权。升级检查只运行一次。
  if (!signer) {
    db.exec('SAVEPOINT art_backfill')
    try {
      db.prepare('INSERT INTO art_signing_key VALUES (1,?)').run(secret)
      const rows=db.prepare(`SELECT request_id,fingerprint,result_id FROM studio_requests
        WHERE kind='note' AND state='succeeded' AND result_id IS NOT NULL`).all()
      for (const r of rows) {
        const n=notebook.read(r.result_id)
        if (!n || n.kind!=='draft' || n.source!=='lianxi' || n.book!=='画稿' || proof.get(n.id)) continue
        const auto=Array.from(n.text.trim().replace(/\s+/gu,' ')).slice(0,12).join('')
        const titles=n.title===auto?[n.title,'']:[n.title]
        if (titles.some(t=>createHash('sha256').update(JSON.stringify(['lianxi','draft','画稿',t,n.text,null,null])).digest('hex')===r.fingerprint)) {
          mark(n,r.request_id,'1024x1024')
        }
      }
      db.exec('RELEASE art_backfill')
    } catch (e) { db.exec('ROLLBACK TO art_backfill; RELEASE art_backfill'); throw e }
  }
  function draft(id) {
    const p=proof.get(id)
    if (!p) return null
    const row=notebook.read(id)
    if (!row || row.kind!=='draft' || row.source!=='lianxi') return null
    // 只把不可外发的判定绑定到原稿，无须另存私聊原文。旧稿继续逐字核对原签名。
    const seal=pageSeal(row,p.source_request,p.size)
    const localOnly=seal!==p.seal
    if (localOnly && sign(['local-only',seal])!==p.seal) return null
    const last=history.get(id)
    return {...row,size:p.size,localOnly,state:last?.state||'pending',lastRequest:last?.request_id,
      completed:!!last && !!ticket.get(last.request_id)?.receipt}
  }
  const drafts=()=>waiting.all().map(({note_id})=>draft(note_id)).filter(Boolean)
  const account=(id,artist,at)=>sign(['intent',id,at,...fields(artist)])
  function plan(id,artist,at) {
    if (stage.run(id,artist.medium,artist.draftId||null,artist.draftVersion||null,at,account(id,artist,at)).changes!==1) {
      throw new Error('无法登记画作意图')
    }
  }
  function match(row) {
    const c=row?.artist
    if (!c || !row.local || !row.requestId || row.imported || !row.hash) return null
    const t=ticket.get(row.requestId)
    if (!t || t.medium!==c.medium || t.note_id!==(c.draftId||null) || t.note_version!==(c.draftVersion||null) ||
        t.ticket!==account(row.requestId,c,t.created)) return null
    return {t,mac:sign(['work',row.id,row.requestId,row.hash,t.ticket])}
  }
  function attest(id,requestId) {
    const row=paintings.albumEntries().find(p=>p.id===id && p.requestId===requestId)
    const m=match(row)
    if (!m || paintings.digest(id)!==row.hash) return false
    if (m.t.receipt) return m.t.painting_id===id && m.t.receipt===m.mac
    return posted.run(id,m.mac,requestId).changes===1
  }
  function originals() {
    const ids=new Set()
    for (const p of paintings.albumEntries()) {
      const m=match(p)
      if (m && m.t.painting_id===p.id && m.t.receipt===m.mac) ids.add(p.id)
    }
    return ids
  }
  // 本地补画有自己的作者签名。由上游请求号派生唯一编号，避免把其他画作误认为这次补画。
  const fallbackKey=id=>sign(['fallback',id])
  function fallback(id) {
    const requestId=fallbackKey(id)
    const intent=ticket.get(requestId)
    if (intent?.medium!=='local' || !intent.receipt) return null
    const image=paintings.albumEntries().find(p=>p.requestId===requestId && p.id===intent.painting_id)
    const signed=match(image)
    return signed && signed.mac===intent.receipt ? image : null
  }
  // 画稿卡片只显示最近的任务，但重绘不应抹掉此前已签收的本地作品。
  function* draftFallbacks(page) {
    for (const row of iterateRows(attempts,page.id)) {
      const local=fallback(row.request_id)
      if (!local) continue
      const artist={medium:'service',title:page.title,description:page.text,draftId:page.id,draftVersion:row.note_version}
      if (row.ticket===account(row.request_id,artist,row.created)) yield local.id
    }
  }
  const changes=db.prepare('SELECT total_changes() AS n')
  const revision=db.prepare('PRAGMA data_version')
  let draftCount, lastChange, lastRevision
  function counts() {
    const count=originals().size
    const n=changes.get().n, rev=revision.get().data_version
    if (n!==lastChange || rev!==lastRevision) {
      draftCount=drafts().length
      lastChange=n
      lastRevision=rev
    }
    return {count,legacy:paintings.count()-count,drafts:draftCount}
  }
  return {mark,draft,drafts,plan,attest,originals,counts,fallbackKey,fallback,draftFallbacks,
    sceneKey:(windowId,prompt)=>sign(['scene',windowId,prompt.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu,'')]),
    forget:id=>detach.run(id),lastLocal:()=>issued.get().at,lastDrawing:()=>last.get().at,
    draftId:id=>ticket.get(id)?.note_id,
    hasTicket:id=>!!ticket.get(id)}
}
