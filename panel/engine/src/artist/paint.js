import {Worker} from 'node:worker_threads'
import {randomBytes,randomUUID} from 'node:crypto'
import {imagine,validatePlan} from './plan.js'
import {fallbackPlan,shouldUseLocal} from './fallback.js'

// 绘图与心跳分线程，画布不接收密钥、真实对话、文件、地址或可执行代码。
function render(plan,signal) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./worker.js',import.meta.url),{
      workerData:{plan,seed:randomBytes(4).readUInt32BE()},env:{},execArgv:[],
      resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:12},
    })
    let done=false
    const stop=()=>finish()
    const timer=setTimeout(stop,15000)
    function finish(bytes) {
      if (done) return
      done=true
      clearTimeout(timer)
      signal.removeEventListener('abort',stop)
      void worker.terminate().catch(()=>{})
      if (bytes) resolve(Buffer.from(bytes))
      else reject(new Error('本地绘制中断'))
    }
    worker.once('message',finish)
    worker.once('error',stop)
    worker.once('exit',stop)
    signal.addEventListener('abort',stop,{once:true})
    if (signal.aborted) stop()
  })
}

export function createArtist({studio,artistKey,config,now,frame}) {
  let brush=null, closed=false, retryAt=0
  const enabled=()=>!closed && config.engineEnabled===true && config.localDrawingEnabled===true
  async function paint(plan,valid,signal,origin,onSaved,serviceId) {
    if (!enabled() || !valid() || signal?.aborted) return 'unavailable'
    if (!validatePlan(plan)) return 'invalid'
    if (brush) return 'busy'
    if (!studio.hasRoom()) return 'capacity'
    const current=brush=new AbortController()
    const cancel=()=>current.abort()
    signal?.addEventListener('abort',cancel,{once:true})
    try {
      const input=structuredClone(plan)
      const bytes=await render(input,current.signal)
      if (!enabled() || !valid() || current.signal.aborted || signal?.aborted) return 'unavailable'
      const author={medium:'local',title:input.title.trim(),description:input.description.trim()}
      const result=studio.saveLocal(author,bytes,artistKey,origin?.(),serviceId)
      if (!result.ok) return result.reason==='busy'?'busy':result.reason==='capacity'?'capacity':'failed'
      onSaved?.(result.id)
      return result.persisted===true ? 'drawn' : 'temporary'
    } catch { return current.signal.aborted?'unavailable':'failed' }
    finally {
      signal?.removeEventListener('abort',cancel)
      if (brush===current) brush=null
    }
  }
  function fallback(idea,scene,{requestId,reason,signal,valid,windowId}) {
    if (!shouldUseLocal(reason) || !enabled() || !valid() || signal.aborted) return
    const plan=scene ?? fallbackPlan(idea,frame())
    return paint(plan,valid,signal,()=>windowId,undefined,requestId)
  }
  const started=now()
  function muse() {
    if (closed || !config.engineEnabled || brush || !config.museEnabled || config.workModeEnabled ||
        now()<retryAt || now()-started<20*60000) return
    const f=frame()
    if (!f.ready || !studio.canMuse()) return
    const permit=studio.paintPermit()
    if (!permit && !enabled()) return
    retryAt=now()+30*60000
    const scene=imagine(f)
    const awake=()=>!closed && config.engineEnabled && !config.workModeEnabled && config.museEnabled
    if (permit) {
      // 只发本地想象出的场景。外部失败时，本地画笔复用当时的画面，不重新构思或重发。
      const size={square:'1024x1024',portrait:'1024x1536',landscape:'1536x1024'}[scene.paper]
      void studio.paintOwn({requestId:randomUUID(),title:scene.title,prompt:scene.description,size,permit,valid:awake,scene},artistKey)
        .catch(()=>console.warn('[studio] 自主绘制未完成'))
    } else {
      void paint(scene,()=>awake() && frame().ready).catch(()=>{})
    }
  }
  return {paint,muse,fallback,get busy(){return !!brush},close(){ closed=true;brush?.abort() }}
}
