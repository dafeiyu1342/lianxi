// 独立的所有者通道。请求不能提交草稿正文、文件路径、样本或分数。
const codes = new Map([
  ['superseded',409],['related-changed',409],['review-required',409],['model',409],['busy',409],
  ['limit',429],['budget',429],['invalid-limit',409],['clock',409],
  ['forbidden',403],['invalid',400],['disabled',409],['stale',409],['bad-state',409],
  ['withdrawn',409],['regression',409],['unsafe-draft',409],['integrity',409],['verification-failed',409],
])

export function registerSkillEvolution(ctx,{engine,apiBase,owner,sameOrigin,jsonAction,readJsonBody,sendJson}) {
  return ctx.webServer.register({
    kind:'exact',path:apiBase+'/skill-evolution',auth:'required',
    handler:async (req,res,peer)=>{
      const fail=(code,reason)=>sendJson(res,code,{ok:false,reason})
      if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
      if (!['GET','POST'].includes(req.method)) return fail(405,'method-not-allowed')
      const api=engine.brain?.skillEvolution
      if (!api) return fail(503,'unsupported')
      let params
      try { params=new URL(req.url,'http://localhost').searchParams }
      catch { return fail(400,'invalid') }
      const readPage=key=>{
        const values=params.getAll(key)
        if (!values.length) return 1
        if (values.length!==1 || !/^[1-9]\d*$/u.test(values[0])) return null
        return Math.min(Number(values[0]),Number.MAX_SAFE_INTEGER)
      }
      const page=readPage('page'), progressPage=readPage('progressPage')
      if (!page || !progressPage) return fail(400,'invalid')
      let body
      if (req.method==='POST') {
        if (!jsonAction(req)) return fail(415,'json-required')
        try { body=await readJsonBody(req,1024) }
        catch (error) {return error.message==='too-large' ? fail(413,'too-large') : fail(400,'invalid')}
        if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
      }
      try {
        const result=req.method==='GET' ? api.overview(peer,page,progressPage) : api.act(body,peer,page,progressPage)
        if (result.ok) return sendJson(res,200,result)
        return codes.has(result.reason) ? fail(codes.get(result.reason),result.reason) : fail(500,'verification-failed')
      } catch { return fail(500,'verification-failed') }
    },
  })
}
