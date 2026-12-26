import { WIDTH, HEIGHT, POSES, FACES, hitRegion } from './rig.js'
import { paintClipFeedback } from './paint.js'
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
    timeout = null
    if (frame !== null) video.cancelVideoFrameCallback?.(frame)
    frame = null
    video.onplaying = video.onerror = video.onwaiting = video.onpause = video.ontimeupdate = null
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
    // 滚出视口时保留已经显示的帧，回到原处继续播放。
    if (next === 'pause' && current && holder.dataset.renderer === 'video') return pause(current)
    if (next !== 'play') return release()
    const resume = !!current
    const video = current || document.createElement('video')
    if (!resume) {
      current = video
      video.muted = video.defaultMuted = video.loop = video.playsInline = true
      for (const name of ['muted','playsinline','webkit-playsinline']) video.setAttribute?.(name,'')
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
      if (frame !== null) video.cancelVideoFrameCallback?.(frame)
      frame = null
      if (!video.videoWidth || !video.videoHeight) return
      if (video.videoWidth !== width || video.videoHeight !== height) return fail()
      window.clearTimeout(timeout)
      timeout = null
      if (holder.dataset.renderer === 'video') return
      holder.dataset.renderer = 'video'
      onChange(true)
    }
    video.onerror = fail
    video.onwaiting = wait
    video.onpause = () => { if (video.paused && !document.hidden) fail() }
    // 某些移动 WebView 暴露了帧回调却不触发。只有播放时间确实推进时才使用此信号。
    video.ontimeupdate = () => {
      if (timeout !== null && !video.paused && video.readyState >= 2 && video.currentTime > 0) reveal()
    }
    video.onplaying = () => {
      if (stale() || frame !== null) return
      if (!video.requestVideoFrameCallback) return reveal()
      try { frame = video.requestVideoFrameCallback(reveal) }
      catch { reveal() }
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
  // 正式界面使用与短片同构图的首帧。图片加载或解码慢不应阻止视频先播放。
  const poster = initial.poster === true
  if (!poster && (image.naturalWidth !== width || image.naturalHeight !== height)) return null
  let options = initial
  const clip = clipUrl && CLIPS[id] ? clipPlayer(holder, clipUrl, CLIPS[id], ok => {
    options.onClipFailure?.(!ok)
    refresh()
  }) : null
  const [sx, sy, dx, dy] = clipViews[id] || centerCrop
  const toVideo = (x, y) => [x * sx + dx, y * sy + dy]
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  const paper = document.createElement('canvas')
  paper.width = WIDTH
  paper.height = HEIGHT
  let ctx = null
  try { ctx = paper.getContext('2d') } catch { /* 禁用画布时仍能播放原片。 */ }
  let ended = false, inView = typeof IntersectionObserver !== 'function' ? true : null, observer
  let timer = 0, motion = null
  const soft = () => !options.motion || reduce?.matches ||
    options.activity === 'paused' || options.activity === 'offline'
  const visible = () => !ended && inView && !document.hidden && options.active
  const canPlay = () => options.active && !soft() && (!options.asleep || id === '09')
  function draw(now) {
    timer = 0
    if (!visible()) return
    if (motion && (soft() || now - motion.started >= 2600)) motion = null
    holder.dataset.action = motion?.kind || (options.asleep ? 'sleep' : 'idle')
    if (!ctx || !motion) {
      ctx?.clearRect(0,0,WIDTH,HEIGHT)
      return
    }
    const [mx,my] = FACES[id].mouth
    const frame = {
      id, pose:POSES[id], mx,my, t:now/1000, activity:options.activity, asleep:options.asleep, ...motion,
      elapsed:Math.max(0,(now-motion.started)/1000),
    }
    const useVideoView = poster || holder.dataset.renderer === 'video'
    frame.point = useVideoView ? toVideo : (x,y) => [x,y]
    if (useVideoView) [frame.x,frame.y] = toVideo(frame.x,frame.y)
    paintClipFeedback(ctx,frame)
    timer = requestAnimationFrame(draw)
  }
  function refresh() {
    if (ended) return
    if (!holder.dataset.renderer) holder.dataset.renderer = 'still'
    clip?.(!canPlay() ? 'off' : visible() ? 'play' : 'pause')
    if (!visible() || soft()) {
      if (inView !== null || soft()) motion = null
      if (timer) cancelAnimationFrame(timer)
      timer = 0
      ctx?.clearRect(0,0,WIDTH,HEIGHT)
      holder.dataset.action = options.asleep ? 'sleep' : 'idle'
      return
    }
    if (!timer) timer = requestAnimationFrame(draw)
  }
  const pointer = (event) => {
    const box = holder.getBoundingClientRect()
    if (!event || !box.width || !box.height || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null
    const x = (event.clientX-box.left)/box.width*WIDTH, y = (event.clientY-box.top)/box.height*HEIGHT
    return poster || holder.dataset.renderer === 'video' ? [(x - dx) / sx, (y - dy) / sy] : [x,y]
  }

  if (ctx) holder.append(paper)
  if (typeof IntersectionObserver === 'function') {
    observer = new IntersectionObserver(items => {
      if (ended) return
      const next = !!items[items.length-1]?.isIntersecting
      if (next !== inView) { inView=next; refresh() }
    })
    observer.observe(holder)
  }
  if (reduce?.addEventListener) reduce.addEventListener('change',refresh)
  else reduce?.addListener?.(refresh)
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
        merged.active!==before.active || merged.activity!==before.activity
      options = merged
      if (merged.asleep !== before.asleep || !merged.active || !merged.motion || merged.activity==='paused' || merged.activity==='offline') {
        motion=null
      }
      if (changed) refresh()
    },
    hit(event) {
      const pos = pointer(event)
      if (!pos) return null
      const [x,y] = pos, eyes = FACES[id].eyes
      const side = x < (eyes[0][0]+eyes[1][0])*.5 ? -1 : 1
      // 横向画幅里尾叶会越过原稿右缘，仍然只触发本地涟漪。
      const tail = id === '10' && (poster || holder.dataset.renderer === 'video') && x > 475 && y > 380 && y < 1080
      const kind = options.asleep ? 'ambient' : tail ? 'special' : hitRegion(id,x,y)
      return { kind, x,y,side }
    },
    play(input) {
      // 首个可见性通知可能晚于解码完成，先记住这次动作，等真正可见再绘制。
      if (!ctx || ended || inView === false || document.hidden || !options.active || soft()) return
      const { kind,x=POSES[id].point[0],y=POSES[id].point[1],side=1 } = input
      motion = { kind:options.asleep ? 'ambient' : kind, x,y,side,started:performance.now() }
      refresh()
    },
    dispose() {
      ended=true
      if (timer) cancelAnimationFrame(timer)
      observer?.disconnect()
      document.removeEventListener('visibilitychange',refresh)
      if (reduce?.removeEventListener) reduce.removeEventListener('change',refresh)
      else reduce?.removeListener?.(refresh)
      clip?.('off')
      paper.remove()
      delete holder.dataset.action
      delete holder.dataset.renderer
    },
  }
}
