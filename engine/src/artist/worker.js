import {parentPort,workerData} from 'node:worker_threads'
import {renderDrawing} from './render.js'

if (parentPort) {
  const png=await renderDrawing(workerData.plan,workerData.seed)
  parentPort.postMessage(png)
}
