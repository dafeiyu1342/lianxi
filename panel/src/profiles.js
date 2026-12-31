// 只向同源所有者提供。正文不放进 URL、通用状态或通知。
const statuses = new Map([
  ['stale',409],['conflict',409],['unchanged',409],['audit',409],['limit',409],['busy',409],['disabled',409],['insufficient-evidence',409],
  ['invalid-input',400],['unsafe',400],['not-found',404],['forbidden',403],
  ['budget',429],['bad-response',502],['not-connected',503],['unavailable',503],['timeout',504],['cancelled',499],
])

export function registerProfiles(ctx,{engine,apiBase,owner,sameOrigin,jsonAction,readJsonBody,sendJson,publishChange}) {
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
        try { body=await readJsonBody(req,4096) }
        catch (error) { return fail(error.message==='too-large'?413:400,'invalid-input') }
        if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
      } else if (params.size && !(params.size===2 && params.has('scope') && params.has('kind'))) {
        return fail(400,'invalid-input')
      }
      let result
      try {
        result=req.method==='POST'
          ? (body?.action==='self-write'
              ? (typeof book.selfWrite==='function' ? await book.selfWrite(body,peer) : {ok:false,reason:'unsupported'})
              : book.act(body,peer))
          : params.size ? book.view(params.get('scope'),params.get('kind'),peer) : book.scopes(peer)
      } catch { return fail(500,'storage-error') }
      if (!result.ok) {
        if (!statuses.has(result.reason)) return fail(500,'storage-error')
        return sendJson(res,statuses.get(result.reason),result)
      }
      if (body && body.action!=='source') publishChange('profiles')
      return sendJson(res,200,result)
    },
  })
}
