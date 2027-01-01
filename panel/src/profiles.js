// 只向同源所有者提供。正文不放进 URL、通用状态或通知。
const statuses = new Map([
  ['stale',409],['conflict',409],['unresolved',409],['unchanged',409],['audit',409],['limit',409],['busy',409],['disabled',409],['insufficient-evidence',409],
  ['invalid-input',400],['unsafe',400],['not-found',404],['forbidden',403],
  ['budget',429],['bad-response',502],['not-connected',503],['unavailable',503],['timeout',504],['cancelled',499],
])

// 查询放在请求体，读详情时仍按当前范围和版本核对。普通 GET 保留早期宿主的返回格式。
function validBrowse(body) {
  const {kind,q,page,earlier,project,id,version}=body
  const fields=['action','scope','kind','q','page',kind==='event'?'earlier':'project']
  if (id!==undefined) {
    if (typeof id!=='string' || !id || id.length>64 || typeof version!=='string' || !/^[0-9a-f]{64}$/u.test(version)) return false
    fields.push('id','version')
  }
  return Object.keys(body).length===fields.length && fields.every(k=>Object.hasOwn(body,k)) &&
    typeof q==='string' && q.length<=100 && q.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(q) &&
    Number.isSafeInteger(page) && page>0 && (kind==='event' ? typeof earlier==='boolean' :
      ['user','project','self'].includes(kind) && typeof project==='string' && project.isWellFormed() && [...project].length<=36 && (kind==='project' || !project))
}

function compactHistory(data,{q='',project='',page=1,id,version}={}) {
  if (id && data.version!==version) return {ok:false,reason:'stale'}
  const lower=s=>s.normalize('NFKC').toLowerCase()
  const needle=lower(q.trim()), counts=new Map(), items=[]
  const limit=6
  let total=0,visible=[],last=[]
  for (const row of data.items) {
    if (row.state!=='archived' && row.state!=='ignored') { items.push(row); continue }
    counts.set(row.project,counts.has(row.project)?counts.get(row.project)+1:1)
    if (project && row.project!==project) continue
    if (needle && ![row.project,row.field,row.value].some(s=>s && lower(s).includes(needle))) continue
    if (total%limit===0) {
      last=[]
      if (total/limit+1===page) visible=last
    }
    const {value,...summary}=row
    last.push(row.id===id?row:summary)
    total++
  }
  if (!visible.length) visible=last
  if (id && !visible.some(row=>row.id===id)) return {ok:false,reason:'not-found'}
  const pages=Math.max(1,Math.ceil(total/limit))
  return {...data,items:[...items,...visible],history:{page:Math.min(page,pages),pages,total,project,
    counts:Array.from(counts,([project,count])=>({project,count}))}}
}

export function registerProfiles(ctx,{engine,apiBase,owner,sameOrigin,jsonAction,readJsonBody,sendJson,publishChange}) {
  function saveSetup(book,body,peer) {
    const {companionName,...setup}=body
    if (setup.kind!=='self' || setup.scope!=='local' || !engine.companionNames?.validCompanionName(companionName)) {
      return {ok:false,reason:'invalid-input'}
    }
    let result
    try {
      engine.saveConfig({companionName},{actor:'owner',applySelf() {
        result=book.act(setup,peer)
        if (!result.ok) throw Error('profile-setup')
      }})
    } catch (error) {
      if (result?.ok===false) return result
      throw error
    }
    return book.view('local','self',peer)
  }

  return ctx.webServer.register({
    kind:'exact',path:apiBase+'/profiles',auth:'required',
    handler:async (req,res,peer)=>{
      const fail=(status,reason)=>sendJson(res,status,{ok:false,reason})
      if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
      if (req.method!=='GET' && req.method!=='POST') return fail(405,'method-not-allowed')
      const book=engine.brain?.profiles
      if (!book) return fail(503,'unsupported')
      let params,body
      try { params=new URL(req.url,'http://localhost').searchParams }
      catch { return fail(400,'invalid-input') }
      if (req.method==='POST') {
        if (params.size) return fail(400,'invalid-input')
        if (!jsonAction(req)) return fail(415,'json-required')
        // 四项各 240 码点、名称 24 码点，加上版本和 JSON 键，兼容四字节 UTF-8。
        try { body=await readJsonBody(req,4608) }
        catch (error) { return fail(error.message==='too-large'?413:400,'invalid-input') }
        if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
      } else if (params.size && !(params.size===2 && params.has('scope') && params.has('kind'))) {
        return fail(400,'invalid-input')
      }
      const browse=body?.action==='browse'
      if (browse && !validBrowse(body)) return fail(400,'invalid-input')
      let result
      try {
        if (req.method==='GET') {
          result=params.size ? book.view(params.get('scope'),params.get('kind'),peer) : book.scopes(peer)
        } else if (browse) {
          result=book.view(body.scope,body.kind,peer,body)
          if (result.ok && body.kind==='event' && !result.pagination) return fail(503,'unsupported')
        } else if (body?.action==='self-write') {
          result=typeof book.selfWrite==='function' ? await book.selfWrite(body,peer) : {ok:false,reason:'unsupported'}
        } else if (body?.action==='setup' && Object.hasOwn(body,'companionName')) {
          result=saveSetup(book,body,peer)
        } else result=book.act(body,peer)
        if (result.ok && result.kind!=='event' && result.items && (browse || req.headers['x-lianxi-profile-pages']==='1')) {
          result=compactHistory(result,browse?body:undefined)
        }
      } catch { return fail(500,'storage-error') }
      if (!result.ok) {
        if (!statuses.has(result.reason)) return fail(500,'storage-error')
        return sendJson(res,statuses.get(result.reason),result)
      }
      if (body && !browse && body.action!=='source') publishChange('profiles')
      return sendJson(res,200,result)
    },
  })
}
