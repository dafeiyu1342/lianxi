import { WIDTH, HEIGHT, POSES, FACES, hitRegion, makeMesh, poseFrame, clamp } from './rig.js'
import { makeRenderer } from './raster.js'
import { paintFace, paintClipFeedback } from './paint.js'
import { CLIPS } from './clips.js'
export { clipName } from './clips.js'

// 各段视频的取景不同。触点逆向映射到原画，投喂和轻触反馈沿同一映射返回画面。
// 坐标单位均为 768×1152 的标定坐标；播放器本身保持每条视频的宽高比。
const clipViews = {
  '03': [1, 1, 0, 0],
  '09': [1.49, 1.26, -345, -193],
  '10': [.565, .96, 13, 27],
  '11': [1, 1, 0, 0],
}
const centerCrop = [WIDTH / 648, 1, -60 * WIDTH / 648, 0]

// 仅加载面板给出的已审核地址。画面就绪前一直露出底图，拒播时不会切回变形动画。
function clipPlayer(holder, src, { width, height }, onChange) {
  let current = null, state = 'off', generation = 0, frame = null, timeout = null
  function pause(video) {
    window.clearTimeout(timeout)
    if (frame !== null) video.cancelVideoFrameCallback?.(frame)
    frame = null
    video.onplaying = video.onerror = video.onwaiting = null
    video.pause()
  }
  function release() {
    holder.dataset.renderer = 'still'
    const video = current
    if (!video) return
    current = null
    pause(video)
    video.removeAttribute('src')
    video.load()
    video.remove()
  }
  return (next, retry = false) => {
    if (next === state && !(retry && !current && next === 'play')) return
    state = next
    const index = ++generation
    // 横片与竖版原画高度不同。滚出视口时保留已显示的帧，防止缩放触发反复加载。
    if (next === 'pause' && current && holder.dataset.renderer === 'video') return pause(current)
    if (next !== 'play') return release()
    const resume = !!current
    const video = current || document.createElement('video')
    if (!resume) {
      current = video
      video.muted = video.defaultMuted = video.loop = video.playsInline = true
      video.disablePictureInPicture = true
      video.tabIndex = -1
      holder.prepend(video)
    }
    const stale = () => current !== video || generation !== index
    const fail = () => {
      if (stale()) return
      release()
      onChange(false)
    }
    const wait = () => {
      if (stale()) return
      window.clearTimeout(timeout)
      timeout = window.setTimeout(fail, 12000)
    }
    const reveal = () => {
      if (stale()) return
      frame = null
      if (video.videoWidth !== width || video.videoHeight !== height) return fail()
      window.clearTimeout(timeout)
      holder.dataset.renderer = 'video'
      onChange(true)
    }
    video.onerror = fail
    video.onwaiting = wait
    video.onplaying = () => {
      if (stale() || frame !== null) return
      if (video.requestVideoFrameCallback) frame = video.requestVideoFrameCallback(reveal)
      else reveal()
    }
    wait()
    try {
      if (!resume) {
        const url = typeof src === 'function' ? src() : src
        if (!url) return fail()
        video.src = url
      }
      video.play()?.catch(fail)
    } catch { fail() }
  }
}

// 只接收最小展示状态和可选的同源短片，不读写配置、聊天内容和存储。
export function mountPortrait(holder, image, id, initial, clipUrl = '') {
  if (!Object.hasOwn(POSES, id)) return null
  const [width, height] = POSES[id].original || [WIDTH, HEIGHT]
  if (image.naturalWidth !== width || image.naturalHeight !== height) return null
  const clip = clipUrl && CLIPS[id] ? clipPlayer(holder, clipUrl, CLIPS[id], ok => {
    options.onClipFailure?.(!ok)
    refresh()
  }) : null
  const [sx, sy, dx, dy] = clipViews[id] || centerCrop
  const toVideo = (x, y) => [x * sx + dx, y * sy + dy]
  // 新原画与短片只叠加触碰反馈，不变形。每张原画保留自己的尺寸。
  const mesh = clip || initial.stillArt || POSES[id].original ? null : makeMesh(id)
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
  const canPlay = () => options.active && !soft() && (!options.asleep || id === '09')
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
    if (!mesh) {
      // 待机交给原生播放器。只在触摸期间逐帧绘制反馈，眼睛和嘴不重复绘制。
      if (motion && (reduced || now - motion.started >= 2600)) motion = null
      const frame = poseFrame(id, now / 1000, {
        activity: options.activity, asleep: options.asleep, reduced,
        ...motion, elapsed: motion ? Math.max(0, (now - motion.started) / 1000) : 0,
      })
      frame.playing = holder.dataset.renderer === 'video'
      frame.point = frame.playing ? toVideo : (x, y) => [x, y]
      if (frame.playing && motion) [frame.x, frame.y] = toVideo(frame.x, frame.y)
      paintClipFeedback(ctx, frame)
      holder.dataset.action = motion?.kind || (options.asleep ? 'sleep' : 'idle')
      if (motion) timer = requestAnimationFrame(draw)
      return
    }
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
    if (!mesh) {
      // 09 只含熟睡片段。固定其他场景时，一入睡就停止清醒短片。
      clip?.(!canPlay() ? 'off' : visible() ? 'play' : 'pause')
      if (!visible() || soft()) {
        if (inView !== null || soft()) motion = null
        ctx.clearRect(0, 0, WIDTH, HEIGHT)
      }
      if (visible() && !holder.dataset.renderer) holder.dataset.renderer = 'still'
    }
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
    const x = (event.clientX-box.left)/box.width*WIDTH, y = (event.clientY-box.top)/box.height*HEIGHT
    if (holder.dataset.renderer === 'video') return [(x - dx) / sx, (y - dy) / sy]
    return mesh ? mesh.locate(x,y) : [x,y]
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
  if (mesh && typeof ResizeObserver === 'function') {
    resizeObserver = new ResizeObserver(scheduleResize)
    resizeObserver.observe(holder)
  } else if (mesh) window.addEventListener('resize',scheduleResize)
  reduce?.addEventListener?.('change',refresh)
  document.addEventListener('visibilitychange',refresh)
  refresh()

  return {
    id,
    retry() {
      // 由明确的点击直接触发，手机浏览器禁用自动播放时也能拿到用户手势。
      if (visible() && canPlay()) clip?.('play', true)
    },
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
      if (!mesh) return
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
      // 横向画幅里尾叶会越过原稿右缘，仍然只触发本地涟漪。
      const tail = id === '10' && holder.dataset.renderer === 'video' && x > 475 && y > 380 && y < 1080
      const kind = options.asleep ? 'ambient' : tail ? 'special' : hitRegion(id,x,y)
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
      if (mesh && !resizeObserver) window.removeEventListener('resize',scheduleResize)
      reduce?.removeEventListener?.('change',refresh)
      clip?.('off')
      release()
      paper.remove()
      delete holder.dataset.action
    },
  }
}
