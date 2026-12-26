// node --test panel/test/portrait-video-player.mjs
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { mountPortrait } from '../src/portrait/actor.js'

const src = '/ui/api/lianxi/portrait/03.1234567890abcdef.mp4'
const image = { naturalWidth: 768, naturalHeight: 1152 }
const pointer = (x, y) => ({ clientX: 24 + x / 2, clientY: -50 + y / 2 })

// Simulate a cropped portrait. A play promise, the playing event, and the first
// composited video frame are deliberately independent signals.
function scene(t, { reject = false, frameCallback = true, canvas = true, initial = {}, id = '03', art = image, clip = src } = {}) {
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const media = Object.assign(new EventTarget(), { matches: false })
  const win = Object.assign(new EventTarget(), { matchMedia: () => media })
  const children = [], videos = [], rafs = new Map(), timers = new Map()
  const stats = { starts: 0, ink: 0, raster: 0 }
  const holder = {
    dataset: {}, children, clientWidth: 384,
    append: node => children.push(node), prepend: node => children.unshift(node),
    getBoundingClientRect: () => ({ left: 24, top: -50, width: 384, height: 384 * art.naturalHeight / art.naturalWidth }),
  }
  let io, seq = 0, now = 0
  class Observer {
    constructor(callback) { io = callback }
    observe(node) { assert.equal(node, holder) }
    disconnect() { io = null }
  }
  const schedule = map => fn => { map.set(++seq, fn); return seq }
  const flush = map => {
    const pending = [...map.values()]
    map.clear()
    for (const fn of pending) fn(now, { mediaTime: 0 })
  }
  const tick = (ms = 80) => { now += ms; flush(rafs) }
  win.setTimeout = (fn, ms) => { timers.set(++seq, { fn, ms }); return seq }
  win.clearTimeout = id => timers.delete(id)
  const timeout = () => {
    assert.equal(timers.size, 1)
    const [{ fn, ms }] = timers.values()
    assert.equal(ms, 12_000)
    timers.clear()
    fn()
  }
  doc.createElement = tag => {
    const node = Object.assign(new EventTarget(), {
      tagName: tag.toUpperCase(),
      removeAttribute(name) { delete this[name] },
      remove() { const i = children.indexOf(this); if (i !== -1) children.splice(i, 1) },
      emit(name) { const e = new Event(name); this.dispatchEvent(e); this['on' + name]?.(e) },
    })
    if (tag === 'video') {
      const frames = new Map()
      videos.push(node)
      return Object.assign(node, {
        paused: true, readyState: 0, videoWidth: 0, videoHeight: 0, frames,
        async play() {
          stats.starts++
          if (reject) throw new DOMException('Muted playback refused', 'NotAllowedError')
          this.paused = false
        },
        pause() { this.paused = true },
        load() { this.readyState = 0 },
        ...(frameCallback && {
          requestVideoFrameCallback: schedule(frames),
          cancelVideoFrameCallback: id => frames.delete(id),
        }),
      })
    }
    assert.equal(tag, 'canvas')
    const ctx = new Proxy({
      canvas: node, globalAlpha: 1,
      drawImage() { stats.raster++ }, putImageData() { stats.raster++ },
      fill() { stats.ink++ }, stroke() { stats.ink++ },
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    }, { get: (target, key) => target[key] ?? (() => {}) })
    node.getContext = kind => { if (kind === '2d') return canvas ? ctx : null; stats.raster++; return null }
    return node
  }
  const globals = { document: doc, window: win, IntersectionObserver: Observer, performance: { now: () => now },
    requestAnimationFrame: schedule(rafs), cancelAnimationFrame: id => rafs.delete(id) }
  for (const [name, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name])
    globalThis[name] = value
  }
  const actor = mountPortrait(holder, art, id,
    { motion: true, active: true, asleep: false, activity: 'awake', feeling: 0, ...initial }, clip)
  assert.ok(actor)
  const visible = flag => { io([{ isIntersecting: flag }]); tick() }
  const background = flag => { doc.hidden = flag; doc.dispatchEvent(new Event('visibilitychange')); tick() }
  const reduce = flag => { media.matches = flag; media.dispatchEvent(new Event('change')); tick() }
  const update = patch => { actor.update(patch); tick() }
  const video = () => { assert.ok(videos.length, 'expected a local clip'); return videos.at(-1) }
  const playing = (width = 768, height = 1152) => {
    const v = video()
    Object.assign(v, { videoWidth: width, videoHeight: height, readyState: 4 })
    v.emit('loadedmetadata')
    v.emit('playing')
    tick()
  }
  const frame = () => { flush(video().frames); tick() }
  const stopped = () => assert.ok(videos.every(v => v.paused), 'no decoder left playing')
  const dispose = () => {
    actor.dispose()
    stopped()
    assert.equal(io, null)
    assert.equal(getEventListeners(doc, 'visibilitychange').length, 0)
    assert.equal(getEventListeners(media, 'change').length, 0)
    assert.ok(videos.every(v => !v.src && !v.frames.size))
    assert.equal(children.length + timers.size + rafs.size, 0)
    assert.equal(stats.raster, 0, 'no WebGL or software image warp alongside a clip')
  }
  return { actor, stats, children, rafs, timeout, timers, data: holder.dataset, visible, background, reduce,
    update, tick, video, playing, frame, stopped, dispose }
}

test('show the clip only after its first frame, preserve fixed touch regions and local effects', async t => {
  const s = scene(t)
  assert.equal(s.stats.starts, 0)
  s.visible(true)
  const v = s.video()
  assert.equal(v.src, src)
  assert.ok(v.muted && v.loop && v.playsInline)
  await Promise.resolve()
  assert.notEqual(s.data.renderer, 'video')
  s.playing()
  assert.notEqual(s.data.renderer, 'video')
  assert.equal(v.frames.size, 1)
  s.frame()
  assert.equal(s.data.renderer, 'video')
  assert.equal(s.stats.ink, 0, 'the idle clip supplies its own face')
  assert.equal(s.rafs.size, 0, 'native video playback needs no JS draw loop')
  assert.equal(s.actor.hit(null), null)
  for (const [x,y,kind,side] of [[355,179,'pat',-1], [341,254,'poke',-1],
    [423,201,'poke',1], [216,154,'special',-1], [600,600,'ambient',1]]) {
    assert.deepEqual(s.actor.hit(pointer(x,y)), { x, y, kind, side })
  }
  for (const kind of ['pat','poke','feed','special']) {
    const before = s.stats.ink
    s.actor.play({ kind, side: 1 })
    s.tick()
    assert.equal(s.data.action, kind)
    assert.ok(s.stats.ink > before, kind + ' should paint a local effect')
    assert.equal(s.data.renderer, 'video')
    assert.deepEqual(s.children.map(node => node.tagName), ['VIDEO', 'CANVAS'])
  }
  s.tick(2600)
  assert.equal(s.data.action, 'idle')
  assert.equal(s.rafs.size, 0)
  s.update({ feeling: -.3 })
  assert.equal(s.stats.starts, 1, 'status refreshes and gestures do not restart playback')
  s.dispose()
})

test('respect visibility, motion, activity, and sleep, resuming only while active', t => {
  const s = scene(t, { initial: { active: false } })
  s.visible(true)
  assert.equal(s.stats.starts, 0)
  s.update({ active: true })
  for (const [stop, resume] of [
    [() => s.visible(false), () => s.visible(true)],
    [() => s.background(true), () => s.background(false)],
    [() => s.update({ active: false }), () => s.update({ active: true })],
  ]) {
    s.playing(); s.frame()
    stop(); s.stopped()
    assert.equal(s.rafs.size, 0)
    resume()
    assert.equal(s.video().paused, false)
  }
  for (const patch of [{ motion: false }, { activity: 'offline' }, { activity: 'paused' },
    { asleep: true, activity: 'asleep' }]) {
    s.playing(); s.frame()
    s.update(patch); s.stopped()
    assert.equal(s.data.renderer, 'still')
    assert.equal(s.rafs.size, 0)
    if (patch.asleep) {
      assert.equal(s.data.action, 'sleep')
      assert.equal(s.stats.ink,0,'no artificial eyelids on a paused poster')
      assert.equal(s.actor.hit(pointer(341,254)).kind, 'ambient')
      s.actor.play({ kind: 'poke' })
      s.tick()
      assert.equal(s.data.action, 'ambient')
    }
    s.update({ motion: true, activity: 'awake', asleep: false })
    assert.equal(s.video().paused, false)
  }
  s.playing()
  const late = [...s.video().frames.values()]
  s.reduce(true); s.stopped()
  for (const callback of late) callback(performance.now(), {})
  s.tick()
  assert.equal(s.data.renderer, 'still')
  assert.equal(s.rafs.size, 0)
  s.reduce(false)
  s.playing()
  s.dispose()
})

for (const failure of ['rejected play','decode error','wrong aspect ratio','first frame timeout','stall']) {
  test(failure + ' returns to still artwork and retains touch support', async t => {
    const s = scene(t, { reject: failure === 'rejected play' })
    s.visible(true)
    if (failure === 'decode error') { s.playing(); s.frame(); s.video().emit('error') }
    if (failure === 'wrong aspect ratio') { s.playing(1152,768); s.frame() }
    if (failure === 'first frame timeout') { s.playing(); s.timeout() }
    if (failure === 'stall') { s.playing(); s.frame(); s.video().emit('waiting'); s.timeout() }
    await new Promise(resolve => setImmediate(resolve))
    s.tick()
    s.stopped()
    assert.equal(s.data.renderer, 'still')
    assert.equal(s.actor.hit(pointer(355,179)).kind, 'pat')
    s.update({ feeling: .5 })
    s.actor.play({ kind: 'poke' })
    s.tick()
    assert.equal(s.data.action, 'poke')
    assert.ok(s.stats.ink > 0)
    assert.equal(s.stats.starts, 1, 'do not retry on every status or gesture')
    s.visible(false); s.visible(true)
    assert.equal(s.stats.starts, 2, 'becoming visible again allows a fresh attempt')
    s.dispose()
  })
}

test('offscreen 10 keeps its frame and source without triggering an aspect ratio loop', t => {
  let requests = 0
  const s = scene(t, { id:'10', art:{ naturalWidth:853, naturalHeight:1280 },
    clip: () => { requests++; return 'blob:local-test' } })
  s.reduce(true)
  s.visible(true)
  assert.equal(requests, 0, 'no decode for reduced motion')
  s.reduce(false)
  s.playing(864,720)
  s.frame()
  const video = s.video(), staleError = video.onerror
  video.currentTime = 3.25
  for (let i=0; i<5; i++) {
    s.visible(false)
    s.stopped()
    assert.equal(s.timers.size, 0)
    assert.equal(s.data.renderer, 'video')
    s.visible(true)
    s.playing(864,720)
    s.frame()
    staleError()
    assert.equal(s.video(), video)
    assert.equal(video.currentTime, 3.25)
    assert.equal(video.paused, false)
  }
  assert.equal(requests, 1)
  s.visible(false)
  s.update({active:false})
  assert.ok(!video.src, 'switching away releases even an offscreen clip')
  s.dispose()
})

test('a deliberate retry follows failed playback without affecting the motion preference', t => {
  let available = false, reads = 0
  const reports = []
  const s = scene(t, { initial:{ onClipFailure: failed => reports.push(failed) },
    clip: () => { reads++; return available ? src : '' } })
  s.visible(true)
  assert.deepEqual(reports,[true])
  s.update({ feeling:.8 })
  assert.equal(reads, 1)
  available = true
  s.actor.retry()
  s.actor.retry()
  s.playing()
  s.frame()
  assert.deepEqual(reports, [true,false])
  assert.equal(s.data.renderer, 'video')
  s.reduce(true)
  s.actor.retry()
  assert.equal(reads, 2, 'retry cannot override reduced motion')
  s.dispose()
})

test('09 plays its sleeping clip without painting a second pair of eyelids', t => {
  const s = scene(t, { id:'09', initial:{ asleep:true, activity:'asleep' } })
  s.visible(true)
  assert.equal(s.stats.starts, 1)
  const before = s.stats.ink
  s.playing(720,1280)
  const beforeReveal = s.stats.ink
  s.frame()
  assert.equal(s.data.renderer, 'video')
  assert.equal(s.data.action, 'sleep')
  assert.equal(before,0,'decoding leaves the original closed-eye frame untouched')
  assert.equal(beforeReveal,0,'playing alone cannot trigger eye overlays')
  assert.equal(s.stats.ink, beforeReveal, 'the film already has closed eyelids')
  assert.equal(s.actor.hit(pointer(508,552)).kind, 'ambient')
  s.actor.play({ kind:'pat' })
  s.tick()
  assert.equal(s.data.action, 'ambient')
  s.reduce(true)
  s.stopped()
  assert.equal(s.data.renderer, 'still')
  s.dispose()
})

test('wide 10 and its portrait fallback have distinct touch coordinates', t => {
  const s = scene(t, { id:'10', art:{ naturalWidth:853, naturalHeight:1280 } })
  s.visible(true)
  s.playing(864,720)
  s.frame()
  assert.equal(s.data.renderer,'video')
  const hit = (x,y) => s.actor.hit({clientX:24+x/2,clientY:-50+y/1152*384*1280/853}).kind
  for (const [x,y,kind] of [[164,120,'pat'],[142,145,'poke'],[202,68,'special'],[680,560,'special']]) {
    assert.equal(hit(x,y),kind)
  }
  s.reduce(true)
  assert.equal(hit(268,109),'pat')
  s.dispose()
})

test('without video frame callbacks, playing is sufficient', t => {
  const s = scene(t, { frameCallback: false })
  s.visible(true)
  assert.notEqual(s.data.renderer, 'video')
  s.playing()
  assert.equal(s.data.renderer, 'video')
  s.video().emit('waiting')
  assert.equal(s.timers.size, 1)
  s.playing()
  assert.equal(s.timers.size, 0, 'resuming cancels the stall timeout')
  s.dispose()
})

test('time progress in a mobile WebView replaces a missing frame notification', t => {
  const s = scene(t)
  s.visible(true)
  s.playing()
  s.video().emit('timeupdate')
  assert.equal(s.data.renderer,'still')
  s.video().currentTime=.13
  s.video().emit('timeupdate')
  assert.equal(s.data.renderer,'video')
  assert.equal(s.video().frames.size,0)
  assert.equal(s.timers.size,0)
  s.dispose()
})

test('native playback and user retry work while poster and canvas are unavailable', t => {
  const failures=[]
  const s=scene(t,{canvas:false,art:{naturalWidth:0,naturalHeight:0},initial:{poster:true,onClipFailure:v=>failures.push(v)}})
  s.visible(true)
  s.playing();s.frame()
  assert.equal(s.data.renderer,'video')
  assert.deepEqual(s.children.map(n=>n.tagName),['VIDEO'])
  s.video().pause();s.video().emit('pause')
  assert.equal(s.data.renderer,'still')
  assert.deepEqual(failures,[false,true])
  s.actor.retry()
  s.playing();s.frame()
  assert.equal(s.data.renderer,'video')
  assert.deepEqual(failures,[false,true,false])
  s.dispose()
})

test('the sleeping fallback never paints a face, including rejection and reduced motion', async t=>{
  const s=scene(t,{id:'09',reject:true,initial:{poster:true,asleep:true,activity:'asleep'}})
  s.visible(true)
  await new Promise(resolve=>setImmediate(resolve))
  s.tick()
  assert.equal(s.data.renderer,'still')
  assert.equal(s.stats.ink,0)
  s.reduce(true)
  s.actor.play({kind:'poke'})
  s.tick()
  assert.equal(s.stats.ink,0)
  assert.equal(s.stats.raster,0)
  s.dispose()
})

test('first-frame posters and playing 10 use exactly the same touch geometry',t=>{
  const s=scene(t,{id:'10',art:{naturalWidth:864,naturalHeight:720},initial:{poster:true}})
  s.visible(true)
  const hit=(x,y)=>s.actor.hit({clientX:24+x/2,clientY:-50+y/1152*384*720/864})
  const before=[[164,120],[142,145],[202,68],[420,745]].map(([x,y])=>hit(x,y))
  assert.deepEqual(before.map(p=>p.kind),['pat','poke','special','special'])
  s.playing(864,720);s.frame()
  for(const p of before){
    const result=hit(p.x*.565+13,p.y*.96+27)
    assert.equal(result.kind,p.kind)
    assert.ok(Math.abs(result.x-p.x)<.00001 && Math.abs(result.y-p.y)<.00001)
  }
  s.dispose()
})


// The new stills have different aspect ratios. Exercise native image sizes and
// a cropped, scaled element without a decoder or the original deformable mesh.
for (const [id, naturalWidth, naturalHeight, points] of [
  ['10', 853, 1280, [[268, 109, 'pat'], [229, 120, 'poke'], [334, 44, 'special'],
    [552, 626, 'special'], [604, 750, 'special']]],
  ['11', 720, 1280, [[269, 216, 'pat'], [251, 280, 'poke'], [158, 218, 'special']]],
]) test('still ' + id + ' maps screen touches to local feedback without image warping', t => {
  const s = scene(t, { id, art: { naturalWidth, naturalHeight }, clip: '' })
  s.visible(true)
  assert.equal(s.data.renderer, 'still')
  assert.equal(s.rafs.size, 0)
  assert.equal(s.stats.ink, 0)
  assert.deepEqual(s.children.map(node => node.tagName), ['CANVAS'])
  for (const [x, y, kind] of points) {
    const clientX = 24 + x / 2
    const clientY = -50 + y / 1152 * (384 * naturalHeight / naturalWidth)
    const hit = s.actor.hit({ clientX, clientY })
    assert.equal(hit.kind, kind, id + ' at ' + x + ',' + y)
    assert.ok(Math.abs(hit.x - x) < 1e-5 && Math.abs(hit.y - y) < 1e-5)
    const before = s.stats.ink
    s.actor.play(hit)
    s.tick(220)
    assert.equal(s.data.action, kind)
    assert.ok(s.stats.ink > before, 'touch should paint feedback on ' + id)
    s.tick(2600)
    assert.equal(s.data.action, 'idle')
    assert.equal(s.rafs.size, 0)
  }
  s.reduce(true)
  const quiet = s.stats.ink
  s.actor.play({ kind: 'special' })
  s.tick()
  assert.equal(s.stats.ink, quiet)
  assert.equal(s.stats.starts, 0)
  assert.equal(s.stats.raster, 0)
  s.dispose()
})
