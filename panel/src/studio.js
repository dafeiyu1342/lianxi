// 目录、详情和图片只在所有者主动访问时读取，不并入状态帧。
const statuses = new Map([
  ['invalid',400],['not-found',404],['conflict',409],['capacity',409],['busy',409],
  ['disabled',409],['config-changed',409],['not-configured',409],['storage',503],
  ['already-drawn',409],['draft-changed',409],['not-artist',403],['read-only',409],
])
const privateHeaders = {
  'cache-control':'private, no-store', 'x-content-type-options':'nosniff',
  'cross-origin-resource-policy':'same-origin', 'referrer-policy':'no-referrer',
  'content-security-policy':"default-src 'none'; sandbox",
}
const types = {png:'image/png',jpg:'image/jpeg',webp:'image/webp',gif:'image/gif'}

export function studioAction(engine,sendJson) {
  return (_,res,peer,body) => {
    const studio=engine.brain?.studio
    if (!studio) return sendJson(res,503,{ok:false,reason:'unsupported'})
    let result
    try { result=studio.run(body) }
    catch { result=null }
    if (result?.ok) return sendJson(res,200,result)
    const reason=statuses.has(result?.reason)?result.reason:'storage'
    return sendJson(res,statuses.get(reason),{ok:false,reason})
  }
}

export function paintingResource(engine,owner) {
  return async (req,peer)=>{
    const deny=code=>new Response(null,{status:code,headers:privateHeaders})
    if (req.method!=='GET') return deny(405)
    const site=req.headers.get('sec-fetch-site')
    if (!owner(peer) || (site && !['same-origin','none'].includes(site))) return deny(403)
    const url=new URL(req.url),origin=req.headers.get('origin')
    if (origin && site!=='same-origin' && origin!==url.origin) return deny(403)
    const params=url.searchParams
    const id=params.get('id')
    if (params.getAll('id').length!==1 || !/^p[1-9]\d{0,15}$/u.test(id) ||
        [...params.keys()].some(key=>!['id','download','legacy'].includes(key)) ||
        (params.has('legacy') && (params.getAll('legacy').length!==1 || params.get('legacy')!=='1')) ||
        (params.has('download') && (params.getAll('download').length!==1 || params.get('download')!=='1'))) return deny(400)
    try {
      const file=engine.brain?.studio?.image(id,params.has('legacy'))
      if (!file || !Buffer.isBuffer(file.bytes) || !file.bytes.length ||
          !Object.hasOwn(types,file.ext) || file.mime!==types[file.ext]) return deny(404)
      if (!owner(peer)) return deny(403)
      const mode=params.has('download')?'attachment':'inline'
      return new Response(file.bytes,{headers:{...privateHeaders,
        'content-type':file.mime,'content-length':String(file.bytes.length),
        'content-disposition':mode+'; filename="lianxi-'+id+'.'+file.ext+'"',
      }})
    } catch { return deny(404) }
  }
}
