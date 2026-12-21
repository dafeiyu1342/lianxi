import { WIDTH, HEIGHT } from './rig.js'

// GPU 与软件路径共享顶点和 UV，避免浏览器禁用 WebGL 时角色退化成静态海报。
function hardware(gl, mesh, image) {
  let program = null, tex = null, disposed = false
  const buffers = [], shaders = []
  const cleanup = (lose = true) => {
    if (disposed) return
    disposed = true
    for (const shader of shaders) { try { gl.deleteShader(shader) } catch {} }
    for (const buffer of buffers) { try { gl.deleteBuffer(buffer) } catch {} }
    if (tex) { try { gl.deleteTexture(tex) } catch {} }
    if (program) { try { gl.deleteProgram(program) } catch {} }
    if (lose) { try { gl.getExtension('WEBGL_lose_context')?.loseContext() } catch {} }
  }
  try {
    program = gl.createProgram()
    if (!program) throw new Error('portrait program allocation')
    const compile = (type, code) => {
      const shader = gl.createShader(type)
      if (!shader) throw new Error('portrait shader allocation')
      shaders.push(shader)
      gl.shaderSource(shader, code)
      gl.compileShader(shader)
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error('portrait shader')
      gl.attachShader(program,shader)
    }
    compile(gl.VERTEX_SHADER, [
      'attribute vec2 point;', 'attribute vec2 base;', 'varying vec2 uv;', 'void main(){',
      '  vec2 size=vec2(768.0,1152.0);', '  uv=base/size;',
      '  gl_Position=vec4((point/size-0.5)*vec2(2.0,-2.0),0.0,1.0);', '}',
    ].join('\n'))
    compile(gl.FRAGMENT_SHADER, [
      'precision mediump float;', 'uniform sampler2D artwork;', 'varying vec2 uv;',
      'void main(){gl_FragColor=texture2D(artwork,uv);}',
    ].join('\n'))
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error('portrait program')
    gl.useProgram(program)
    for (const shader of shaders) gl.deleteShader(shader)
    shaders.length = 0
    function attribute(name, data, usage) {
      const buffer = gl.createBuffer()
      if (!buffer) throw new Error('portrait buffer allocation')
      buffers.push(buffer)
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer)
      gl.bufferData(gl.ARRAY_BUFFER,data,usage)
      const attr = gl.getAttribLocation(program,name)
      if (attr < 0) throw new Error('portrait attribute')
      gl.enableVertexAttribArray(attr)
      gl.vertexAttribPointer(attr,2,gl.FLOAT,false,0,0)
      return buffer
    }
    attribute('base',mesh.base,gl.STATIC_DRAW)
    attribute('point',mesh.xy,gl.DYNAMIC_DRAW)
    const indices = gl.createBuffer()
    if (!indices) throw new Error('portrait index allocation')
    buffers.push(indices)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,indices)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,mesh.indices,gl.STATIC_DRAW)
    tex = gl.createTexture()
    if (!tex) throw new Error('portrait texture allocation')
    gl.bindTexture(gl.TEXTURE_2D,tex)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image)
  } catch (error) {
    cleanup()
    throw error
  }
  return {
    mode:'webgl',
    draw() {
      if (gl.isContextLost()) return
      gl.viewport(0,0,gl.drawingBufferWidth,gl.drawingBufferHeight)
      gl.bufferSubData(gl.ARRAY_BUFFER,0,mesh.xy)
      gl.drawElements(gl.TRIANGLES,mesh.indices.length,gl.UNSIGNED_SHORT,0)
    },
    dispose() { cleanup() },
  }
}

// 四邻点插值，两个颜色通道一起处理。原图均为不含 alpha 的 JPEG。
function mix(a, b, weight) {
  const mask = 0xff00ff
  const low = (((a & mask)*(256-weight) + (b & mask)*weight) >>> 8) & mask
  const high = ((((a>>>8) & mask)*(256-weight) + ((b>>>8) & mask)*weight) >>> 8) & mask
  return low | (high<<8)
}

function software(ctx, mesh, image) {
  const { width:w, height:h } = ctx.canvas
  ctx.drawImage(image,0,0,w,h)
  const original = ctx.getImageData(0,0,w,h)
  const source = new Uint32Array(original.data.buffer)
  const output = ctx.createImageData(w,h)
  const pixels = new Uint32Array(output.data.buffer)
  const { base,xy,indices } = mesh
  const scale = w / WIDTH
  const dest = new Float32Array(xy.length)
  const uv = new Float32Array(base.length)
  for (let i=0; i<base.length; i++) uv[i]=base[i]*scale
  const { min, max, ceil } = Math

  // 逐三角形扫描。按像素中心取样，边界采用左闭右开规则，静止区域直接沿用原图。
  function triangle(a,b,c) {
    if (dest[a+1] > dest[b+1]) { const k=a; a=b; b=k }
    if (dest[b+1] > dest[c+1]) { const k=b; b=c; c=k }
    if (dest[a+1] > dest[b+1]) { const k=a; a=b; b=k }
    const x0=dest[a], y0=dest[a+1], x1=dest[b], y1=dest[b+1], x2=dest[c], y2=dest[c+1]
    const dy=y2-y0
    if (dy < 1e-4) return
    const slope=(x2-x0)/dy
    const intercept=x0 + slope*(y1-y0)
    const span=x1-intercept
    if (Math.abs(span) < 1e-4) return
    const du=(uv[c]-uv[a])/dy, dv=(uv[c+1]-uv[a+1])/dy
    const uStep=(uv[b]-uv[a]-du*(y1-y0))/span, vStep=(uv[b+1]-uv[a+1]-dv*(y1-y0))/span
    const limit=min(h,ceil(y2-.5))
    for (let y=max(0,ceil(y0-.5)); y<limit; y++) {
      const q=y+.5-y0
      const wide=x0+slope*q
      const narrow=y+.5<y1 ? x0+(x1-x0)*q/(y1-y0) : x1+(x2-x1)*(y+.5-y1)/(y2-y1)
      let x=max(0,ceil(min(wide,narrow)-.5))
      const end=min(w,ceil(max(wide,narrow)-.5))
      let u=uv[a]+du*q+uStep*(x+.5-wide)-.5
      let v=uv[a+1]+dv*q+vStep*(x+.5-wide)-.5
      for (let o=y*w+x; x<end; x++,o++,u+=uStep,v+=vStep) {
        const uu=min(w-1.001,max(0,u)), vv=min(h-1.001,max(0,v))
        const sx=uu|0, sy=vv|0, n=sy*w+sx
        const fu=((uu-sx)*256)|0, fv=((vv-sy)*256)|0
        pixels[o]=mix(mix(source[n],source[n+1],fu),mix(source[n+w],source[n+w+1],fu),fv)
      }
    }
  }
  return {
    mode:'canvas',
    draw() {
      pixels.set(source)
      for (let i=0;i<dest.length;i++) dest[i]=xy[i]*scale
      for (let i=0;i<indices.length;i+=3) {
        const a=indices[i]*2, b=indices[i+1]*2, c=indices[i+2]*2
        if (xy[a]===base[a] && xy[a+1]===base[a+1] && xy[b]===base[b] &&
            xy[b+1]===base[b+1] && xy[c]===base[c] && xy[c+1]===base[c+1]) continue
        triangle(a,b,c)
      }
      ctx.putImageData(output,0,0)
    },
    dispose() {},
  }
}

export function makeRenderer(canvas, image, mesh, forceSoftware = false) {
  const gl = !forceSoftware && canvas.getContext('webgl', {
    preserveDrawingBuffer:false, premultipliedAlpha:false, alpha:false, antialias:false,
    depth:false, stencil:false, powerPreference:'low-power',
  })
  if (gl) {
    canvas.width = WIDTH
    canvas.height = HEIGHT
    return hardware(gl, mesh, image)
  }
  const logical = canvas.clientWidth || 400
  canvas.width = Math.min(720,Math.max(320,2*Math.ceil(logical*Math.min(devicePixelRatio || 1,2)/2)))
  canvas.height = canvas.width*HEIGHT/WIDTH
  return software(canvas.getContext('2d',{ alpha:false }),mesh,image)
}
