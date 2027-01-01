import {parentPort,workerData} from 'node:worker_threads'
import {renderDrawing} from './render.js'

if (parentPort) {
  let next=performance.now()+2000
  function progress() {
    const at=performance.now()
    if (at<next) return
    next=at+2000
    parentPort.postMessage('progress')
  }
  const png=await renderDrawing(workerData.plan,workerData.seed,workerData.progress ? progress : undefined)
  parentPort.postMessage(png)
}
