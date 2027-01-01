// 独立 CPU 画布。只绘制坐标与色彩，不解析 SVG，也不需要浏览器、字体或外部文件。
import {crc32,deflateSync} from 'node:zlib'

export const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16))
export const mix=(a,b,t)=>a.map((v,i)=>v+(b[i]-v)*t)
const clamp=t=>Math.max(0,Math.min(1,t))
const inks={
  indigo:['#182345','#263e72','#637eaa','#b9d4e6','#fff8dc','#f9b674','#ed8d9e','#112753','#17415f'],
  dawn:['#343458','#5c517e','#9484a8','#facabb','#fff9de','#ffb563','#e57589','#677db0','#46618c'],
  jade:['#12394a','#1a5b65','#428987','#b6dbce','#fffce9','#ffbf6b','#f18a8d','#407d92','#176571'],
  peach:['#503458','#805173','#bf8295','#fed6c9','#fff9e1','#ffb160','#ed608d','#b89ac4','#7a638d'],
  ink:['#172b37','#36535c','#749394','#cedcd7','#fff8e4','#dc9d59','#d8685a','#748586','#3d646b'],
}
function colors(name) {
  const [ink,deep,mid,pale,paper,gold,blush,sky,water]=inks[name].map(rgb)
  return {ink,deep,mid,pale,paper,gold,blush,sky,water}
}
export function randomSeed(n) {
  let x=n>>>0
  return ()=>{
    x=(x+0x6d2b79f5)>>>0
    let z=Math.imul(x^(x>>>15),x|1)
    z^=z+Math.imul(z^(z>>>7),z|61)
    return ((z^(z>>>14))>>>0)/4294967296
  }
}

export function surface(w,h,palette,seed,progress) {
  const data=new Uint8ClampedArray(w*h*3)
  const rows=Buffer.from(data.buffer)
  const rand=randomSeed(seed)
  const p=colors(palette)
  let opacity=1
  function pixel(i,c,a) {
    data[i]+=a*(c[0]-data[i])
    data[i+1]+=a*(c[1]-data[i+1])
    data[i+2]+=a*(c[2]-data[i+2])
  }
  function span(y,left,right,c,a) {
    left=Math.max(0,left)
    right=Math.min(w,right)
    if (y<0 || y>=h || left>=right) return
    const lo=Math.floor(left), hi=Math.ceil(right)-1
    let i=(w*y+lo)*3
    if (lo===hi) return pixel(i,c,a*(right-left))
    pixel(i,c,a*(lo+1-left))
    for (let x=lo+1; x<hi; x++) pixel(i+=3,c,a)
    pixel(i+3,c,a*(right-hi))
  }
  function oval(x,y,rx,ry,angle,c,a=1) {
    if (!(rx>0 && ry>0)) return
    const cos=Math.cos(angle),sin=Math.sin(angle)
    const yy=rx*rx*sin*sin+ry*ry*cos*cos
    const reach=Math.sqrt(yy), shift=(rx*rx-ry*ry)*sin*cos/yy
    const widest=rx*ry/reach, alpha=clamp(a)*opacity
    for (let j=Math.max(0,Math.floor(y-reach));j<Math.min(h,Math.ceil(y+reach));j++) {
      const dy=j+.5-y
      const half=widest*Math.sqrt(Math.max(0,1-dy*dy/yy)), center=x+shift*dy
      span(j,center-half,center+half,c,alpha)
    }
  }
  const drift=new Float64Array(w)
  function glow(x,y,rx,ry,c,a=1) {
    const alpha=clamp(a)*opacity
    // 低于半个色阶的变化在 Uint8ClampedArray 中必然舍回原值，略留浮点余量。
    const threshold=Math.cbrt(.49/(255*alpha))
    for (let k=Math.max(0,Math.floor(x-rx));k<Math.min(w,x+rx);k++) drift[k]=((k+.5-x)/rx)**2
    for (let j=Math.max(0,Math.floor(y-ry));j<Math.min(h,y+ry);j++) {
      const fall=1-((j+.5-y)/ry)**2
      if (fall<=threshold) continue
      const length=rx*Math.sqrt(fall-threshold)
      for(let k=Math.max(0,Math.floor(x-length));k<Math.min(w,x+length);k++){
        const t=fall-drift[k]
        if(t>0) pixel((w*j+k)*3,c,alpha*t*t*t)
      }
    }
    progress?.()
  }
  function poly(points,c,a=1) {
    let low=h, high=-1
    for (const [,y] of points) {low=Math.min(low,y);high=Math.max(high,y)}
    const alpha=clamp(a)*opacity
    const hits=[]
    for(let j=Math.max(0,Math.floor(low));j<Math.min(h,high);j++) {
      const y=j+.5
      hits.length=0
      let [x0,y0]=points.at(-1)
      for (let i=0;i<points.length;i++) {
        const x1=points[i][0],y1=points[i][1]
        if ((y0<=y)!==(y1<=y)) hits.push(x0+(y-y0)*(x1-x0)/(y1-y0))
        x0=x1; y0=y1
      }
      if (hits.length===2) {
        span(j,Math.min(hits[0],hits[1]),Math.max(hits[0],hits[1]),c,alpha)
        continue
      }
      hits.sort((a,b)=>a-b)
      for(let k=1;k<hits.length;k+=2) span(j,hits[k-1],hits[k],c,alpha)
    }
  }
  function line(points,width,c,a=1) {
    if (width<=0 || points.length<2) return
    const alpha=clamp(a)*opacity
    const r=width/2
    let [x0,y0]=points[0]
    for (let j=1;j<points.length;j++) {
      const [x,y]=points[j],dx=x-x0,dy=y-y0
      const length2=dx*dx+dy*dy || 1
      const vert=Math.abs(dy)>Math.abs(dx)
      const low=Math.max(0,Math.floor((vert?Math.min(y,y0):Math.min(x,x0))-r-1))
      const high=Math.min(vert?h:w,Math.ceil((vert?Math.max(y,y0):Math.max(x,x0))+r+1))
      const first=vert?y0:x0, second=vert?x0:y0
      for(let v=low; v<high; v++) {
        const pivot=second+clamp((v+.5-first)/((vert?dy:dx)||1))*(vert?dx:dy)
        const end=Math.min(vert?w:h,Math.ceil(pivot+1.5*r+1))
        for(let u=Math.max(0,Math.floor(pivot-1.5*r-1));u<end;u++) {
          const px=vert?u:v,py=vert?v:u
          const X=px+.5-x0,Y=py+.5-y0
          const t=clamp((dx*X+dy*Y)/length2)
          const dist=Math.sqrt((X-dx*t)**2+(Y-dy*t)**2)
          const q=Math.min(width,r+.5-dist)
          if(q>0) pixel((py*w+px)*3,c,alpha*clamp(q))
        }
      }
      x0=x;y0=y
    }
  }
  function curve([a,b,c,d],width,color,alpha=1) {
    const span=Math.hypot(a[0]-d[0],a[1]-d[1])+Math.hypot(b[0]-c[0],b[1]-c[1])
    const n=Math.max(6,Math.min(90,Math.ceil(span/5)))
    const points=[]
    for (let i=0;i<=n;i++) {
      const t=i/n,u=1-t
      points.push([0,1].map(k=>u**3*a[k]+3*u*u*t*b[k]+3*u*t*t*c[k]+t**3*d[k]))
    }
    line(points,width,color,alpha)
  }
  function gradient(stops) {
    let j=0
    for(let y=0;y<h;y++){
      const t=y/h
      while(stops[j+1][0]<t) j++
      const [from,a]=stops[j], [to,b]=stops[j+1]
      const c=mix(a,b,(t-from)/(to-from))
      rows.fill(new Uint8ClampedArray(c),y*w*3,(y+1)*w*3)
    }
    progress?.()
  }
  function finish() {
    const pixels=Buffer.alloc((3*w+1)*h)
    for(let y=0;y<h;y++){
      let k=y*(3*w+1)
      pixels[k++]=1
      for(let x=0;x<w;x++) {
        const grain=(rand()+rand()-1)*6.5
        const i=(y*w+x)*3
        for(let c=0;c<3;c++){
          data[i+c]+=grain
          pixels[k++]=data[i+c]-(x?data[i+c-3]:0)
        }
      }
    }
    progress?.()
    const header=Buffer.alloc(13)
    header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=2
    const chunk=(name,content)=>{
      const out=Buffer.alloc(12+content.length)
      out.writeUInt32BE(content.length)
      out.write(name,4,4,'ascii')
      content.copy(out,8)
      out.writeUInt32BE(crc32(out.subarray(4,-4)),out.length-4)
      return out
    }
    return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
      chunk('IDAT',deflateSync(pixels,{level:4})),chunk('IEND',Buffer.alloc(0))])
  }
  return {w,h,p,rand,oval,glow,poly,line,curve,gradient,finish,setOpacity:v=>{opacity=clamp(v)}}
}
