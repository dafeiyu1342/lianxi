// node test/portrait-resources.mjs
import { strict as assert } from 'node:assert'
import { makeRenderer } from '../src/portrait/raster.js'
import { mountPortrait } from '../src/portrait/actor.js'

function fakeGl({ failBuffer = false } = {}) {
  let bufferCount = 0
  const counts = { shaders: 0, buffers: 0, programs: 0, textures: 0, contexts: 0 }
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, ELEMENT_ARRAY_BUFFER: 6, STATIC_DRAW: 7, DYNAMIC_DRAW: 8,
    FLOAT: 9, TEXTURE_2D: 10, TEXTURE_WRAP_S: 11, TEXTURE_WRAP_T: 12,
    TEXTURE_MIN_FILTER: 13, TEXTURE_MAG_FILTER: 14, CLAMP_TO_EDGE: 15,
    LINEAR: 16, RGBA: 17, UNSIGNED_BYTE: 18, TRIANGLES: 19,
    createProgram: () => ({}), createShader: () => ({}), shaderSource() {}, compileShader() {},
    getShaderParameter: () => true, attachShader() {}, deleteShader() { counts.shaders++ },
    linkProgram() {}, getProgramParameter: () => true, useProgram() {},
    createBuffer() { bufferCount++; return failBuffer && bufferCount === 2 ? null : {} },
    deleteBuffer() { counts.buffers++ }, bindBuffer() {}, bufferData() {}, bufferSubData() {},
    getAttribLocation: () => 0, enableVertexAttribArray() {}, vertexAttribPointer() {},
    createTexture: () => ({}), deleteTexture() { counts.textures++ }, bindTexture() {}, texParameteri() {}, texImage2D() {},
    deleteProgram() { counts.programs++ }, isContextLost: () => false, viewport() {}, drawElements() {},
    getExtension: () => ({ loseContext() { counts.contexts++ } }),
    drawingBufferWidth: 768, drawingBufferHeight: 1152,
  }
  return { gl, counts }
}

const mesh = { base: new Float32Array([0,0,1,1,2,2]), xy: new Float32Array([0,0,1,1,2,2]), indices: new Uint16Array([0,1,2]) }
const failed = fakeGl({ failBuffer: true })
const failedCanvas = { getContext: (kind) => kind === 'webgl' ? failed.gl : null }
assert.throws(() => makeRenderer(failedCanvas, {}, mesh), /portrait buffer allocation/)
assert.deepEqual(failed.counts, { shaders: 2, buffers: 1, programs: 1, textures: 0, contexts: 1 })
console.log('ok   failed WebGL initialization deletes partial GPU resources and loses its context')

function canvasContext(canvas) {
  const noop = () => {}
  const gradient = { addColorStop: noop }
  const methods = new Set(['drawImage','putImageData','save','restore','beginPath','moveTo','lineTo','bezierCurveTo','quadraticCurveTo','arc','ellipse','fill','stroke','closePath','translate','rotate','scale','transform','clip','fillRect','strokeRect','clearRect'])
  return new Proxy({ canvas, globalAlpha: 1 }, { get(target, key) {
    if (key === 'getImageData') return (x,y,w,h) => ({ data: new Uint8ClampedArray(w*h*4) })
    if (key === 'createImageData') return (w,h) => ({ data: new Uint8ClampedArray(w*h*4) })
    if (key === 'createLinearGradient' || key === 'createRadialGradient') return () => gradient
    if (methods.has(key)) return noop
    return target[key]
  }, set(target,key,value) { target[key]=value; return true } })
}
const created = []
const actorGl = fakeGl()
class FakeCanvas {
  constructor(index) { this.width=0; this.height=0; this.listeners=new Map(); this.removed=false; this.index=index; this.ctx=canvasContext(this); created.push(this) }
  getContext(kind) { return kind==='webgl' && this.index===2 ? actorGl.gl : kind==='2d' ? this.ctx : null }
  addEventListener(kind,fn) { this.listeners.set(kind,fn) }
  removeEventListener(kind) { this.listeners.delete(kind) }
  remove() { this.removed=true }
}
let canvasIndex=0
const docHandlers=new Map(), winHandlers=new Map(), timers=new Map(), rafs=new Map()
let timerId=0, rafId=0
const doc={ hidden:false,
  createElement:()=>new FakeCanvas(++canvasIndex),
  addEventListener:(name,fn)=>docHandlers.set(name,fn),
  removeEventListener:(name)=>docHandlers.delete(name),
}
let ioCallback, resizeCallback, ioDisconnected=false, roDisconnected=false
class FakeIntersectionObserver { constructor(fn){ioCallback=fn} observe(){} disconnect(){ioDisconnected=true} }
class FakeResizeObserver { constructor(fn){resizeCallback=fn} observe(){} disconnect(){roDisconnected=true} }
const win={ devicePixelRatio:1,
  matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}}),
  addEventListener:(name,fn)=>winHandlers.set(name,fn), removeEventListener:(name)=>winHandlers.delete(name),
  setTimeout:(fn,ms)=>{const id=++timerId;timers.set(id,{fn,ms});return id},
  clearTimeout:(id)=>timers.delete(id),
}
globalThis.window=win; globalThis.document=doc; globalThis.IntersectionObserver=FakeIntersectionObserver
 globalThis.ResizeObserver=FakeResizeObserver; globalThis.devicePixelRatio=1
 globalThis.requestAnimationFrame=(fn)=>{const id=++rafId;rafs.set(id,fn);return id}
 globalThis.cancelAnimationFrame=(id)=>rafs.delete(id)
let frameTime=performance.now()
const runFrame=()=>{const entry=rafs.entries().next().value;assert.ok(entry,'expected one scheduled frame');rafs.delete(entry[0]);entry[1](frameTime+=80)}
const holder={clientWidth:400,dataset:{},children:[],prepend(node){node.clientWidth=this.clientWidth;this.children.unshift(node)},append(node){this.children.push(node)},getBoundingClientRect(){return {left:0,top:0,width:this.clientWidth,height:this.clientWidth*1.5}}}
const image={naturalWidth:768,naturalHeight:1152}
const actor=mountPortrait(holder,image,'03',{motion:true,active:true,asleep:false,activity:'awake',feeling:0})
assert.ok(actor)
assert.equal(actor.hit(null), null, 'no pointer coordinates must not create a pat')
actor.play({kind:'poke'})
assert.equal(rafs.size,0,'must wait for the first intersection callback')
ioCallback([{isIntersecting:true}])
assert.equal(rafs.size,1)
for(let i=0;i<20;i++) actor.update({feeling:i/20})
assert.equal(rafs.size,1,'refreshes coalesce into one pending animation frame')
runFrame()
assert.equal(holder.dataset.renderer,'webgl')
assert.equal(holder.dataset.action,'poke','a gesture before the first intersection reaches the visible actor')
const webglCanvas=created.find((canvas)=>canvas.index===2)
let prevented=false
webglCanvas.listeners.get('webglcontextlost')?.({preventDefault(){prevented=true}})
assert.equal(prevented,true)
assert.equal(rafs.size,1)
runFrame()
assert.equal(holder.dataset.renderer,'canvas','context loss falls back to software on a fresh canvas')
assert.deepEqual(actorGl.counts,{shaders:2,buffers:3,programs:1,textures:1,contexts:1})

// Move out of view and hide the document: RAF stops immediately, resources release after the grace period.
ioCallback([{isIntersecting:false}])
assert.equal(rafs.size,0)
assert.equal(timers.size,1)
const grace=[...timers.entries()].find(([,value])=>value.ms===30000)
assert.ok(grace)
grace[1].fn();timers.delete(grace[0])
assert.equal(holder.dataset.renderer,undefined)
assert.ok(created.some((canvas)=>canvas.removed),'the offscreen texture canvas is released')

ioCallback([{isIntersecting:true}])
assert.equal(rafs.size,1)
runFrame()
assert.equal(holder.dataset.renderer,'canvas')
actor.update({activity:'paused'})
runFrame()
assert.equal(holder.dataset.renderer,'still','paused activity releases the active renderer')
assert.equal(rafs.size,0)
actor.update({activity:'awake'})
runFrame()
assert.equal(holder.dataset.renderer,'canvas')
doc.hidden=true
docHandlers.get('visibilitychange')?.()
assert.equal(rafs.size,0,'background tabs stop animation immediately')
assert.equal(timers.size,1)
doc.hidden=false
docHandlers.get('visibilitychange')?.()
assert.equal(timers.size,0,'returning before the grace period keeps the existing renderer')
assert.equal(rafs.size,1)
runFrame()
// ResizeObserver debounce should schedule once; only a meaningful width change rebuilds the software surface.
holder.clientWidth=620
resizeCallback()
function flushResize() {
  const entries=[...timers.entries()].filter(([,value])=>value.ms===120)
  assert.equal(entries.length,1)
  const [[id,timer]]=entries
  timers.delete(id)
  timer.fn()
}
flushResize()
assert.equal(rafs.size,1,'resize schedules work on RAF rather than drawing synchronously')
runFrame()
assert.equal(holder.dataset.renderer,'canvas')
assert.equal(holder.children[0].width,620)

// A resize can settle while the old texture is retained off screen or in a background tab.
for (const hidden of ['offscreen','background']) {
  const setHidden = flag => {
    if (hidden==='offscreen') ioCallback([{isIntersecting:!flag}])
    else { doc.hidden=flag; docHandlers.get('visibilitychange')() }
  }
  const before=holder.children[0]
  setHidden(true)
  holder.clientWidth=hidden==='offscreen' ? 334 : 490
  resizeCallback()
  resizeCallback()
  flushResize()
  assert.equal(rafs.size,0,'no resize animation while hidden')
  assert.equal(holder.children[0],before)
  setHidden(false)
  runFrame()
  assert.equal(holder.children[0].width,holder.clientWidth,hidden+': first visible frame has the new resolution')
  assert.equal(rafs.size,1,'resume keeps a single draw loop')
}

// A new display can change pixel density without changing the element layout.
win.devicePixelRatio=globalThis.devicePixelRatio=2
runFrame()
assert.equal(holder.children[0].width,720,'software texture follows DPR and respects its resolution cap')
const atCap=holder.children[0]
win.devicePixelRatio=globalThis.devicePixelRatio=1.9
runFrame()
assert.equal(holder.children[0],atCap,'same target resolution keeps the texture')
win.devicePixelRatio=globalThis.devicePixelRatio=1
runFrame()
assert.equal(holder.children[0].width,490,'DPR can change back without a resize event')
actor.update({motion:false})
runFrame()
resizeCallback()
flushResize()
assert.equal(holder.dataset.renderer,'still')
assert.equal(rafs.size,0,'a static portrait stays idle after resize')
actor.update({motion:true})
runFrame()
actor.look({clientX:10,clientY:10})
actor.look(null)
resizeCallback()
actor.dispose()
assert.equal(rafs.size,0)
assert.equal(timers.size,0)
assert.equal(ioDisconnected,true)
assert.equal(roDisconnected,true)
assert.equal(docHandlers.has('visibilitychange'),false)
assert.equal(winHandlers.has('resize'),false,'ResizeObserver replaces the window resize listener')
assert.ok(created.every((canvas)=>canvas.removed || canvas.index===1),'all actor-owned texture canvases are removed on dispose')
globalThis.ResizeObserver=undefined
const fallbackActor=mountPortrait(holder,image,'05',{motion:true,active:true,asleep:false,activity:'awake',feeling:0})
assert.equal(winHandlers.has('resize'),true,'window resize remains the ResizeObserver fallback')
winHandlers.get('resize')()
assert.ok([...timers.values()].some((timer)=>timer.ms===120),'fallback resize also debounces for 120ms')
fallbackActor.dispose()
assert.equal(winHandlers.has('resize'),false)
console.log('ok   actor waits for intersection, coalesces refresh, falls back on context loss, debounces resize, and disposes')
