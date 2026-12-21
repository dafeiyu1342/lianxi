import { WIDTH, HEIGHT, POSES, FACES, hitRegion, makeMesh, poseFrame, clamp } from './rig.js'
import { makeRenderer } from './raster.js'
import { paintFace } from './paint.js'

// 只接收最小展示状态。该模块不读写配置、网络、聊天内容和存储。
export function mountPortrait(holder, image, id, initial) {
  if (!POSES[id] || image.naturalWidth !== WIDTH || image.naturalHeight !== HEIGHT) return null
  const mesh = makeMesh(id)
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const paper = document.createElement('canvas')
  paper.width = WIDTH
  paper.height = HEIGHT
  const ctx = paper.getContext('2d')
  if (!ctx) return null
  let options = initial
  let renderer = null, texture = null, ended = false, inView = typeof IntersectionObserver !== 'function' ? true : null, observer, resizeObserver
  let timer = 0, releaseTimer = 0, resizeTimer = 0, last = 0, time = .03, motion = null, fps = 30
  let canvasRatio = 0
  let aim = null, gaze = null, feeling = initial.feeling || 0
  const soft = () => !options.motion || reduce?.matches ||
    options.activity === 'paused' || options.activity === 'offline'
  const visible = () => !ended && inView && !document.hidden && options.active
  const stop = () => {
    cancelAnimationFrame(timer)
    timer = 0
    last = 0
  }
  const deferRelease = () => {
    if (!renderer || releaseTimer) return
    releaseTimer = window.setTimeout(() => {
      releaseTimer = 0
      if (!visible()) release()
    }, 30000)
  }
  const cancelRelease = () => {
    if (releaseTimer) window.clearTimeout(releaseTimer)
    releaseTimer = 0
  }
  const release = () => {
    if (texture) texture.removeEventListener('webglcontextlost',lost)
    try { renderer?.dispose() } catch { /* A lost context may reject cleanup calls. */ }
    renderer = null
    texture?.remove()
    texture = null
    last = 0
    delete holder.dataset.renderer
  }
  function init(cpu) {
    release()
    if (!visible()) return
    texture = document.createElement('canvas')
    holder.prepend(texture)
    try {
      renderer = makeRenderer(texture, image, mesh, cpu)
      if (renderer.mode === 'webgl') texture.addEventListener('webglcontextlost',lost)
    } catch {
      release()
      if (!cpu && visible()) init(true)
    }
  }
  function lost(event) {
    event.preventDefault()
    release()
    if (!ended && visible()) {
      init(true)
      refresh()
    }
  }
  function draw(now) {
    timer = 0
    if (!visible()) { deferRelease(); return }
    cancelRelease()
    const reduced = soft()
    if (last && now-last < 1000/fps-2 && !reduced) {
      timer = requestAnimationFrame(draw)
      return
    }
    const begin = performance.now()
    // 离屏时可能已完成旋转，换屏也可能只改变像素密度。仅在恢复、尺寸或密度变化时读取布局。
    if (!reduced && renderer?.mode === 'canvas') {
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      if (!last || canvasRatio !== ratio) {
        canvasRatio = ratio
        const needed = clamp(holder.clientWidth * ratio, 320, 720)
        if (Math.abs(needed - texture.width) > 72) init(true)
      }
    }
    const dt = last ? Math.min(.08,(now-last)/1000) : 1/60
    last = now
    if (!reduced) time += dt
    if (motion && (now-motion.started > 2600 || reduced)) motion = null
    if (aim && !options.asleep && !reduced) {
      if (!gaze) gaze = [aim[0],aim[1],0]
      const k = 1-Math.exp(-dt*10)
      gaze[0] += (aim[0]-gaze[0])*k
      gaze[1] += (aim[1]-gaze[1])*k
      gaze[2] += ((now-aim[2]<1450 ? 1 : 0)-gaze[2])*k
      if (now-aim[2] >= 1450 && gaze[2] < .001) { gaze=null; aim=null }
    } else gaze = null
    feeling += ((options.feeling || 0)-feeling)*(reduced ? 1 : 1-Math.exp(-dt*2.6))
    const frame = poseFrame(id,time,{
      activity:options.activity,asleep:options.asleep,reduced,gaze,feeling,
      ...motion, elapsed:motion ? Math.max(0,(now-motion.started)/1000) : 0,
    })
    if (!reduced && !renderer) init(false)
    if (reduced && renderer) release()
    if (renderer || reduced) {
      mesh.move(frame)
      frame.point = mesh.point
      renderer?.draw()
      paintFace(ctx,frame)
      holder.dataset.renderer = renderer?.mode || 'still'
      const action = motion?.kind || (options.asleep ? 'sleep' : 'idle')
      if (holder.dataset.action !== action) holder.dataset.action = action
    }
    if (renderer && !reduced) {
      // 软件渲染在慢设备上让出主线程。动作按时间采样，不用帧数做时钟。
      if (renderer.mode === 'canvas') {
        const cost = performance.now()-begin
        if (cost>26) fps=16
        else if (cost>17) fps=22
        else if (cost<11) fps=30
      }
      timer = requestAnimationFrame(draw)
    }
  }
  function refresh() {
    if (ended) return
    if (!visible()) {
      stop()
      if (!options.active) release()
      else deferRelease()
      return
    }
    cancelRelease()
    if (!timer) timer = requestAnimationFrame(draw)
  }
  const scheduleResize = () => {
    if (resizeTimer) window.clearTimeout(resizeTimer)
    // 留到下一次实际绘制时重建，避免在两帧之间先撤掉旧画布。
    resizeTimer = window.setTimeout(() => { resizeTimer=0; canvasRatio=0 },120)
  }
  const pointer = (event) => {
    const box = holder.getBoundingClientRect()
    if (!event || !box.width || !box.height || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null
    return mesh.locate((event.clientX-box.left)/box.width*WIDTH,(event.clientY-box.top)/box.height*HEIGHT)
  }

  holder.append(paper)
  if (typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(items => {
      if (ended) return
      const next = !!items[items.length-1]?.isIntersecting
      if (next !== inView) { inView=next; refresh() }
    })
    observer.observe(holder)
  }
  if (typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(scheduleResize)
    resizeObserver.observe(holder)
  } else window.addEventListener('resize',scheduleResize)
  reduce?.addEventListener?.('change',refresh)
  document.addEventListener('visibilitychange',refresh)
  refresh()

  return {
    id,
    update(next) {
      const before = options
      const merged = { ...options, ...next }
      const changed = merged.asleep!==before.asleep || merged.motion!==before.motion ||
        merged.active!==before.active || merged.activity!==before.activity || merged.feeling!==before.feeling
      options = merged
      if (merged.asleep !== before.asleep || !merged.active || !merged.motion || merged.activity==='paused' || merged.activity==='offline') {
        motion=null; aim=null; gaze=null
      }
      if (changed) refresh()
    },
    look(event) {
      if (!event) { aim=null; gaze=null; refresh(); return }
      if (soft() || options.asleep || !visible()) return
      const xy = pointer(event)
      if (xy) aim = [xy[0],xy[1],performance.now()]
    },
    hit(event) {
      const pos = pointer(event)
      if (!pos) return null
      const [x,y] = pos, eyes = FACES[id].eyes
      const side = x < (eyes[0][0]+eyes[1][0])*.5 ? -1 : 1
      const kind = options.asleep ? 'ambient' : hitRegion(id,x,y)
      return { kind, x,y,side }
    },
    play(input) {
      // 首个可见性通知可能晚于解码完成，先记住这次动作，等真正可见再绘制。
      if (ended || inView === false || document.hidden || !options.active || soft()) return
      const { kind,x=POSES[id].point[0],y=POSES[id].point[1],side=1 } = input
      motion = { kind:options.asleep ? 'ambient' : kind, x,y,side,started:performance.now() }
      refresh()
    },
    dispose() {
      ended=true
      stop()
      cancelRelease()
      if (resizeTimer) window.clearTimeout(resizeTimer)
      resizeTimer=0
      observer?.disconnect()
      resizeObserver?.disconnect()
      document.removeEventListener('visibilitychange',refresh)
      if (!resizeObserver) window.removeEventListener('resize',scheduleResize)
      reduce?.removeEventListener?.('change',refresh)
      release()
      paper.remove()
      delete holder.dataset.action
    },
  }
}
