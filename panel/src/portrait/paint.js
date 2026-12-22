import { clamp, WIDTH, HEIGHT } from './rig.js'
import { paintScenery } from './scenery.js'

const TAU = Math.PI * 2
const { abs, max, min, sin, cos, PI } = Math

// 把局部绘制坐标系固定在网格上。用两侧采样抵消瞳孔自身的小幅移动。
function local(ctx, f, x, y, degrees = 0, span = 32) {
  const u = f.point(x-span,y), v=f.point(x+span,y)
  const a = f.point(x,y-span), b=f.point(x,y+span)
  const k = 1/(2*span)
  ctx.save()
  ctx.transform((v[0]-u[0])*k,(v[1]-u[1])*k,(b[0]-a[0])*k,(b[1]-a[1])*k,
    (u[0]+v[0]+a[0]+b[0])*.25,(u[1]+v[1]+a[1]+b[1])*.25)
  ctx.rotate(degrees*PI/180)
}

function dot(ctx,x,y,r,col,alpha=1) {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.fillStyle = col
  ctx.beginPath()
  ctx.arc(x,y,r,0,TAU)
  ctx.fill()
  ctx.restore()
}

function blush(ctx, f, eye, index) {
  const [, ,r,x,y,,height,angle] = eye
  const affected = (index === 0 ? -1 : 1) === f.side
  const amount = f.happy*.16 + f.pat*.36 + f.eat*.16 + f.chew*.21 + (affected ? f.surprise*.52 : 0)
  if (amount < .01) return
  local(ctx,f,x,y,angle)
  ctx.translate(!index && f.id==='01' ? 19 : (index ? 3 : 0),height*.74)
  ctx.scale(r*1.72,r*.96)
  const wash = ctx.createRadialGradient(0,0,.03,0,0,1.25)
  wash.addColorStop(0,'#f4557f')
  wash.addColorStop(.5,'#fe7489a3')
  wash.addColorStop(1,'#ff589400')
  ctx.globalAlpha = amount
  ctx.fillStyle = wash
  ctx.fillRect(-1.4,-1.4,2.8,2.8)
  ctx.strokeStyle = '#c83873'
  ctx.lineCap = 'round'
  ctx.lineWidth = .055
  for (let i=0;i<3;i++) {
    ctx.beginPath()
    ctx.moveTo(-.13+i*.21,-.24)
    ctx.lineTo(-.34+i*.21,.21)
    ctx.stroke()
  }
  ctx.restore()
}

// 眼睑从上向下，碰一边脸只眨对应的眼睛。闭眼后保留睫毛、眼尾和皮肤阴影。
function eyeLid(ctx, f, eye, index) {
  const [px,py,r,x,y,w,h,angle] = eye
  const close = f.eyelids[index]
  if (close < .95 && !f.reduced) {
    const [ix,iy] = f.point(px,py)
    const gleam = (.69 + .27*sin(f.t*2.8))*(1-close)
    dot(ctx,ix-.17*r,iy-.4*r,r*.174,'#fffefa',gleam)
    dot(ctx,ix+.42*r,iy+.25*r,r*.074,'#fff6d8',gleam)
  }
  if (close < .015) return
  local(ctx,f,x,y,angle,36)
  ctx.scale(w*.5,h*.5)
  if (!index) ctx.scale(-1,1)
  const endY = -.54 + close*.68
  const mid = -.96 + close*(1.62 - f.smile*1.19)
  ctx.save()
  if (close < .99) {
    ctx.beginPath()
    ctx.moveTo(-1.3,-1.5)
    ctx.lineTo(-1.3,endY+close*.87)
    ctx.quadraticCurveTo(0,mid+close*.68,1.3,endY+close*.87)
    ctx.lineTo(1.3,-1.5)
    ctx.closePath()
    ctx.clip()
  }
  // 边缘柔化，靠发丝一侧逐渐加深，贴近原画的腮红。
  const skin = f.id==='09' ? '#f4c8c2' : f.id==='08' ? '#f6c6c4' : '#ffdadf'
  const shade = ctx.createRadialGradient(0,0,.08,0,.05,1.43)
  shade.addColorStop(0,f.face.skin)
  shade.addColorStop(.57,skin)
  shade.addColorStop(.72,skin)
  shade.addColorStop(.81,skin+'aa')
  shade.addColorStop(1,skin+'00')
  ctx.fillStyle = shade
  ctx.fillRect(-1.48,-1.48,2.96,2.96)
  const flush = ctx.createRadialGradient(.48,.53,.06,.6,.66,1.2)
  flush.addColorStop(0,'#fa7b9e36')
  flush.addColorStop(1,'#fe809a00')
  ctx.fillStyle = flush
  ctx.fillRect(-1.5,-1.5,3,3)
  ctx.restore()
  if (!index && ['01','10'].includes(f.id)) ctx.rotate(.38)
  ctx.globalAlpha = min(1,close*2.8)
  ctx.lineCap = 'round'
  ctx.strokeStyle = '#b4617252'
  ctx.lineWidth = .035
  ctx.beginPath()
  ctx.moveTo(-.62,-.53)
  ctx.quadraticCurveTo(.03,-.84,.58,-.48)
  ctx.stroke()
  // 手描弧线向眼角收细，外侧再带两根短睫毛。
  const lash = ctx.createLinearGradient(-.88,0,.92,0)
  lash.addColorStop(0,'#b46b76')
  lash.addColorStop(.58,'#743747')
  lash.addColorStop(1,'#944059')
  ctx.fillStyle = lash
  ctx.beginPath()
  ctx.moveTo(-.79,endY-.04)
  ctx.quadraticCurveTo(.1,mid-.14,.71,endY-.1)
  ctx.lineTo(.92,endY-.25)
  ctx.quadraticCurveTo(.88,endY+.03,.64,endY+.095)
  ctx.quadraticCurveTo(.07,mid+.19,-.79,endY-.04)
  ctx.fill()
  ctx.strokeStyle = '#763951'
  ctx.lineWidth = .045
  for (let i=0;i<3;i++) {
    ctx.beginPath()
    const px=.45+i*.095
    const py=endY+.02+(mid-endY)*(.32-i*.095)
    ctx.moveTo(px,py)
    ctx.quadraticCurveTo(px+.12,py+.02,px+.19,py-.1+i*.078)
    ctx.stroke()
  }
  ctx.restore()
}

function mouth(ctx, f) {
  const [x,y,width,angle] = f.face.mouth
  const open = min(1,f.bite + .33*f.surprise + .18*f.chew)
  const smile = f.smile
  const quiet = f.low*(1-f.pat)*(1-f.surprise)*(1-f.eat)*(1-f.chew)
  const relax = f.asleep && ['01','02'].includes(f.id)
  if (!relax && max(open,smile,quiet) < .02) return
  local(ctx,f,x,y,angle,20)
  ctx.scale(width/24,width/24)
  const mask = ctx.createRadialGradient(0,0,8,0,0,26)
  mask.addColorStop(0,f.face.skin)
  mask.addColorStop(.63,f.face.skin)
  mask.addColorStop(1,f.face.skin+'00')
  ctx.globalAlpha = relax ? 1 : min(1,max(smile,open,quiet)*3)
  ctx.fillStyle = mask
  ctx.fillRect(-23,-23,46,46)
  ctx.translate(0,1.6*f.chew)
  const half = 9 + smile*4 - f.surprise*3 - f.chew*4
  const curve = 5.8*smile + 3.7 - 8.2*quiet
  ctx.strokeStyle = '#a95263'
  ctx.lineWidth = 1.15
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(-half,0)
  ctx.quadraticCurveTo(0,curve-14*open,half,0)
  if (open>.01) {
    ctx.quadraticCurveTo(0,curve+19*open,-half,0)
    const lip = ctx.createLinearGradient(0,-6,0,10)
    lip.addColorStop(0,'#8d354d')
    lip.addColorStop(.6,'#d35471')
    lip.addColorStop(1,'#ffa8a8')
    ctx.fillStyle = lip
    ctx.fill()
  }
  ctx.stroke()
  ctx.restore()
}

function heart(ctx,x,y,r,theta,opacity) {
  ctx.save()
  ctx.translate(x,y)
  ctx.rotate(theta)
  ctx.scale(r,r)
  ctx.globalAlpha *= opacity
  const shade = ctx.createLinearGradient(0,-1,0,1)
  shade.addColorStop(0,'#ffa9cb')
  shade.addColorStop(1,'#d94681')
  ctx.fillStyle = shade
  ctx.beginPath()
  ctx.moveTo(0,1)
  ctx.bezierCurveTo(-2,-.4,-.55,-1.46,0,-.58)
  ctx.bezierCurveTo(.55,-1.46,2,-.4,0,1)
  ctx.strokeStyle = '#fff5fc'
  ctx.lineWidth = .1
  ctx.stroke()
  ctx.fill()
  dot(ctx,-.51,-.44,.16,'#fff',.84)
  ctx.restore()
}

function treat(ctx,f) {
  const dt = f.elapsed
  const [tx,ty] = f.point(f.mx,f.my)
  const u = clamp(dt/.8), k = u*u*(3-2*u)
  const side = f.mx>470 ? -1 : 1
  if (dt<.84) {
    const size = (1-.99*clamp((dt-.57)/.27))*clamp(dt/.12)
    ctx.save()
    ctx.translate(tx+side*202*(1-k),ty+241*(1-k)-110*sin(PI*k))
    ctx.scale(size,size)
    ctx.rotate(side*(.62-k*.8))
    ctx.strokeStyle='#b56e4b'
    ctx.lineWidth=2
    ctx.shadowColor='#6b35542f'
    ctx.shadowBlur=14
    if (['02','05','08'].includes(f.id)) {
      // 莓果马卡龙，夹心和两片饼壳分别着色。
      for (const [y,r,color] of [[9,19,'#db6c86'],[0,12,'#fff4e7'],[-8,18,'#f397ae']]) {
        ctx.fillStyle=color
        ctx.beginPath()
        ctx.ellipse(0,y,30,r,0,0,TAU)
        ctx.fill()
        ctx.strokeStyle='#bc5c7e'
        ctx.stroke()
      }
      dot(ctx,-12,-16,4,'#fff8ee',.93)
      dot(ctx,-2,-20,2.4,'#ffe8e4',.9)
    } else {
      const star = ['03','06','09'].includes(f.id)
      const baked = ctx.createLinearGradient(0,-31,0,31)
      baked.addColorStop(0,'#ffecbc')
      baked.addColorStop(1,'#e79d50')
      ctx.fillStyle=baked
      ctx.lineJoin='round'
      ctx.beginPath()
      if (star) {
        for(let i=0;i<10;i++) {
          const a=i*PI/5-PI/2, r=i%2===0?36:23
          ctx.lineTo(cos(a)*r,sin(a)*r)
        }
      } else ctx.arc(0,0,30,0,TAU)
      ctx.fill()
      ctx.stroke()
      for (const [x,y] of [[-14,-9],[3,-18],[14,-2],[-9,14],[10,14],[-1,1]]) {
        dot(ctx,x,y,3.7,star?'#fff9eb':'#ae6853')
      }
    }
    ctx.restore()
  }
  if (dt>.71 && dt<1.4) {
    const q = (dt-.71)/.69
    for (let i=0;i<7;i++) {
      const vx=(i-3)*14, vy=-33-(i%3)*27
      dot(ctx,tx+vx*q,ty+vy*q+100*q*q,3*(1-q)+1,i%2?'#efad62':'#fffbde',1-q*q)
    }
  }
}

function feedback(ctx,f) {
  if (!f.kind || f.reduced) return
  const dt = f.elapsed
  const [cx,cy,rx,ry] = f.pose.head
  const [hx,hy] = f.point(cx,cy)
  if (f.kind==='feed') treat(ctx,f)
  if (f.kind==='pat' || f.kind==='feed') {
    const start = f.kind==='pat' ? .04 : .78
    for(let i=0;i<4;i++) {
      const q = (dt-start-i*.15)/1.29
      if (q<=0 || q>=1) continue
      const side = i%2 ? -1 : 1
      const x = hx + side*(rx*.88 + sin(PI*q)*36 + i*4)
      const y = hy + ry*.42 - q*(ry+.6*ry) + i*15
      heart(ctx,x,y,(i%2?12:19)*min(1,q*7),side*(.18+.13*sin(PI*q)),min(1,(1-q)*2))
    }
  }
  if (f.kind==='poke') {
    const eye = f.face.eyes[f.side>0 ? 1 : 0]
    const [x,y] = f.point(eye[0]+f.side*18,eye[1]+21)
    for(let i=0;i<3;i++) {
      const q = clamp((dt-.026*i)/.64)
      if (q>=1) continue
      const a = -.68+i*.62
      ctx.save()
      ctx.translate(x,y)
      ctx.scale(f.side,1)
      ctx.rotate(a)
      ctx.strokeStyle='#fb7f9d'
      ctx.lineWidth=4
      ctx.lineCap='round'
      ctx.globalAlpha=(1-q)**.65
      ctx.beginPath()
      ctx.moveTo(37+q*51,0)
      ctx.lineTo(37+q*51+25*sin(q*PI),0)
      ctx.stroke()
      ctx.restore()
    }
  }
}

// 短片已包含表情。只有进入睡眠、底层切回静态原画时才绘制闭眼。
export function paintClipFeedback(ctx,f) {
  ctx.clearRect(0,0,WIDTH,HEIGHT)
  if (f.asleep && !f.playing) f.face.eyes.forEach((eye,i) => eyeLid(ctx,f,eye,i))
  if (f.reduced || !f.kind) return
  if (f.kind === 'ambient' || f.kind === 'special') paintScenery(ctx,f)
  else feedback(ctx,f)
}

export function paintFace(ctx,f) {
  ctx.clearRect(0,0,WIDTH,HEIGHT)
  if (!f.reduced) paintScenery(ctx,f)
  for (let i=0;i<2;i++) {
    const eye = f.face.eyes[i]
    blush(ctx,f,eye,i)
    eyeLid(ctx,f,eye,i)
  }
  mouth(ctx,f)
  feedback(ctx,f)
}
