import {Worker} from 'node:worker_threads'
import {randomBytes} from 'node:crypto'
import {imagine,validatePlan} from './plan.js'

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

const DAY=86400e3
export function createArtist({studio,artistKey,config,now,frame,onPaint}) {
  let brush=null, closed=false, retryAt=0
  const enabled=()=>!closed && config.engineEnabled===true && config.localDrawingEnabled===true
  async function paint(plan,valid,signal,origin) {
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
      const result=studio.saveLocal(author,bytes,artistKey,origin?.())
      if (!result.ok) return result.reason==='busy'?'busy':result.reason==='capacity'?'capacity':'failed'
      onPaint()
      return result.persisted===true ? 'drawn' : 'temporary'
    } catch { return current.signal.aborted?'unavailable':'failed' }
    finally {
      signal?.removeEventListener('abort',cancel)
      if (brush===current) brush=null
    }
  }
  const started=now()
  function muse() {
    if (!enabled() || brush || !config.museEnabled || config.workModeEnabled ||
        now()<retryAt || now()-started<20*60000) return
    const last=studio.lastLocal()
    if (last!=null && now()-last<DAY) return
    const awake=()=>!config.workModeEnabled && config.museEnabled && frame().ready
    const f=frame()
    if (!f.ready) return
    retryAt=now()+30*60000
    void paint(imagine(f),awake).catch(()=>{})
  }
  return {paint,muse,close(){ closed=true;brush?.abort() }}
}
