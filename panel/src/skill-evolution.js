// 仅作者稿接收表单。原纠正通道不接收正文，两条通道都不接收文件路径或回测分数。
const codes = new Map([
  ['skill-conflict',409],['skill-storage',503],
  ['superseded',409],['related-changed',409],['review-required',409],['model',409],['busy',409],
  ['limit',429],['budget',429],['invalid-limit',409],['clock',409],
  ['forbidden',403],['invalid',400],['disabled',409],['stale',409],['bad-state',409],
  ['withdrawn',409],['regression',409],['unsafe-draft',409],['integrity',409],['verification-failed',409],
  ['duplicate',409],['unchanged',409],['cancelled',409],['incomplete',400],['unavailable',503],
  ['not-connected',409],['timeout',504],['bad-response',502],
])

// DSH 0.4 的公开失效句柄由注册表发放。目录和正文仍由宿主文件提供方按各自的预设与项目解析。
export function watchSkillPublication(ctx,api) {
  if (typeof api?.watchPublication!=='function') return
  function attach(scope) {
    if (typeof scope.skills?.registerProvider!=='function') return
    scope.effect(()=>{
      let control,dispose
      try {
        dispose=scope.skills.registerProvider(handle=>{
          control=handle
          return {name:'lianxi-publication',list:async()=>[],get:async()=>undefined}
        })
        const {signal,invalidate}=control
        if (typeof invalidate!=='function' || typeof signal?.addEventListener!=='function') throw Error('unsupported')
        const off=api.watchPublication(()=>{if (!signal.aborted) invalidate()})
        signal.addEventListener('abort',off,{once:true})
        return dispose
      } catch {
        dispose?.()
        scope.logger?.warn?.('[lianxi-panel] 无法主动刷新 DSH 技能目录，可能需要重新加载技能')
      }
    },'lianxi-panel: DSH 技能目录刷新')
  }
  if (typeof ctx.inject==='function') ctx.inject(['skills'],attach)
  else attach(ctx)
}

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
      const author=params.has('author')
      if (author && (req.method!=='POST' || params.getAll('author').length!==1 || params.get('author')!=='1')) return fail(400,'invalid')
      if (author && !api.author) return fail(503,'unsupported')
      let body
      if (req.method==='POST') {
        if (!jsonAction(req)) return fail(415,'json-required')
        try { body=await readJsonBody(req,author?12288:1024) }
        catch (error) {return error.message==='too-large' ? fail(413,'too-large') : fail(400,'invalid')}
        if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
      }
      try {
        let result
        if (author) {
          const client=new AbortController()
          const stop=()=>client.abort()
          req.on('aborted',stop)
          res.on('close',stop)
          if (req.aborted || res.destroyed) return
          const signal=peer.signal ? AbortSignal.any([peer.signal,client.signal]) : client.signal
          result=await api.author(body,{
            get principal(){return owner(peer) && sameOrigin(req) ? peer.principal : null},
            signal,
          },page,progressPage)
          if (client.signal.aborted || res.destroyed) return
          if (!owner(peer) || !sameOrigin(req)) return fail(403,'forbidden')
        } else result=req.method==='GET' ? api.overview(peer,page,progressPage) : api.act(body,peer,page,progressPage)
        if (result.ok) return sendJson(res,200,result)
        return codes.has(result.reason) ? fail(codes.get(result.reason),result.reason) : fail(500,'verification-failed')
      } catch { return fail(500,'verification-failed') }
    },
  })
}
