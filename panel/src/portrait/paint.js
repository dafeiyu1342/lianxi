import { clamp, WIDTH, HEIGHT } from './rig.js'
import { paintScenery } from './scenery.js'

const TAU = Math.PI * 2
const { min, sin, cos, PI } = Math

function dot(ctx,x,y,r,col,alpha=1) {
  ctx.save()
  ctx.globalAlpha *= alpha
  ctx.fillStyle = col
  ctx.beginPath()
  ctx.arc(x,y,r,0,TAU)
  ctx.fill()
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
    const [x,y] = f.point(cx + f.side*rx*.8,cy + ry*.23)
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

// 只在主动触碰期间绘制心形、点心或场景反馈。表情始终由原生画面提供。
export function paintClipFeedback(ctx,f) {
  ctx.clearRect(0,0,WIDTH,HEIGHT)
  if (f.reduced || !f.kind) return
  if (f.kind === 'ambient' || f.kind === 'special') paintScenery(ctx,f)
  else feedback(ctx,f)
}
