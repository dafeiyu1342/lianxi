// 俯视池塘。以一百格为一笔的宽度，所有小笔触都跟随主体旋转。
import {mix,rgb} from './surface.js'

const {PI,sin,cos}=Math
const TAU=2*PI
const pearl=rgb('#fffdfa')
const path=(n,fn)=>Array.from({length:n+1},(_,i)=>fn(i/n))
const cubic=([a,b,c,d],t)=>[0,1].map(k=>
  (1-t)**3*a[k]+3*(1-t)**2*t*b[k]+3*(1-t)*t*t*c[k]+t**3*d[k])
const shift=([x,y],u,v)=>[x+u,y+v]

function brush(s,x,y,r,angle) {
  const scale=r/100, c=scale*cos(angle), d=scale*sin(angle)
  const at=([u,v])=>[x+c*u-d*v,y+d*u+c*v]
  return {
    fill:(pts,ink,a)=>s.poly(pts.map(at),ink,a),
    line:(pts,w,ink,a)=>s.line(pts.map(at),w*scale,ink,a),
    stroke:(pts,w,ink,a)=>s.curve(pts.map(at),w*scale,ink,a),
    dot:(p,w,h,tilt,ink,a)=>s.oval(...at(p),w*scale,h*scale,tilt+angle,ink,a),
    light:(p,w,h,ink,a)=>s.glow(...at(p),w*scale,h*scale,ink,a),
  }
}

// 水纹不画满圈，让反光在浪脊之间时断时续。
function ripple(b,p,center,rx,ry,start,end) {
  const arc=path(22,t=>{
    const a=start+(end-start)*t
    return shift(center,rx*cos(a),ry*sin(a)+.22*sin(8*a))
  })
  b.line(arc.map(q=>shift(q,0,.58)),.45,p.deep,.22)
  b.line(arc,.33,p.paper,.38)
  b.line(arc.slice(5,11),.52,pearl,.47)
}

// 两条边界曲线之间的鳍条各有不同长度，鳍膜越靠末端越透。
function fin(b,p,rim,inner,tint,n) {
  function ray(t) {
    const points=rim.map((q,i)=>mix(q,inner[i],t))
    points[3]=shift(points[3],-sin(t*PI)*(2.5+.28*cos(t*n*TAU)),0)
    return points
  }
  const membrane=u=>[...path(12,t=>cubic(rim,t*u)),...path(2*n,t=>cubic(ray(t),u)),
    ...path(12,t=>cubic(inner,(1-t)*u))]
  b.fill(membrane(1),mix(p.pale,pearl,.65),.52)
  b.fill(membrane(.78),pearl,.27)
  b.fill(membrane(.58),tint,.17)
  for (let i=0;i<=n;i++) {
    const beam=ray(i/n)
    b.stroke(beam,.52,p.deep,.18)
    b.stroke(beam.map(q=>shift(q,-.15,-.23)),i===0?.58:.27,pearl,.84)
  }
}

export function koi(s,x,y,r,angle=0,color=null) {
  const {p,rand}=s, b=brush(s,x,y,r,angle)
  const coral=color || mix(rgb('#ec4220'),p.gold,.24*rand())
  const wine=mix(coral,p.ink,.38), silver=mix(pearl,p.pale,.32)
  const swing=(rand()>.5?1:-1)*(9+7*rand())
  const spine=[[45,0],[22,-.16*swing],[1,swing],[-24,-.25*swing]]
  // 横截面始终垂直于脊线，头部圆钝，尾柄逐渐收窄。
  function section(t) {
    const q=cubic(spine,t), a=cubic(spine,t-.001), z=cubic(spine,t+.001)
    const theta=Math.atan2(z[1]-a[1],z[0]-a[0]), c=cos(theta), d=sin(theta)
    const width=14.2*Math.sqrt(1-(1-t)**6)*(1-.92*t**1.4)+1.7*t**4
    return (u,v)=>shift(q,c*u+d*width*v,d*u-c*width*v)
  }
  const fish=(t,v)=>section(t)(0,v)
  const contour=(lo,hi)=>[...path(38,t=>fish(t,lo)),...path(38,t=>fish(1-t,hi))]
  const outline=contour(-1,1)
  b.light([5,4],63,37,p.ink,.24)
  b.fill(outline.map(q=>shift(q,1,4)),p.ink,.25)
  ripple(b,p,[26,0],23,16,-.98,.86)
  ripple(b,p,[25,0],28,20,-.31,.92)
  ripple(b,p,[-27,0],29,22,2.53,3.98)
  for (const side of [-1,1]) {
    const tail=section(.98), length=24+rand()*4
    fin(b,p,[tail(-1,side*.72),tail(10,side*1.6),tail(12,side*5.2),tail(length,side*4.6)],
      [tail(-2,-side*.3),tail(6,-side*.18),tail(10,side*.9),tail(13,0)],coral,12)
    for (const t of [.29,.61]) {
      const from=section(t), width=t<.5?1:.56
      const f=(u,v)=>from(u*width,v*side)
      fin(b,p,[f(-3,.7),f(-2,1.52),f(8,2.23),f(14,1.98)],
        [f(3,.6),f(9,.82),f(13,1.22),f(17,1.34)],coral,t<.5?8:5)
    }
  }
  b.fill(outline,silver,.98)
  b.fill(contour(-.92,.48),pearl,.75)
  b.fill(contour(.65,1),p.mid,.16)
  b.fill(contour(.86,1),p.deep,.15)
  b.line(outline,.44,p.ink,.35)

  // 红白斑沿鱼身起伏，色块在两侧自然收住，留出细窄的银边。
  const sign=rand()>.5?1:-1
  function blot(t,v,dt,dv,c) {
    const seed=rand()*TAU
    const patch=path(38,u=>{
      const a=u*TAU, f=1+.125*sin(3*a+seed)+.09*cos(5*a-seed)+.08*(rand()-.5)
      return [t+dt*cos(a)*f,v+dv*sin(a)*f]
    })
    for (const [k,ink,alpha] of [[1.07,c,.38],[1,c,.96],[.79,mix(c,p.gold,.3),.34]]) {
      b.fill(patch.map(([u,h])=>fish(Math.max(.01,Math.min(.985,t+k*(u-t))),
        sign*Math.max(-.96,Math.min(.96,v+k*(h-v))))),ink,alpha)
    }
  }
  blot(.126,0,.085,.64,coral)
  blot(.32,.39,.105,.73,coral)
  blot(.48,-.36,.123,.74,coral)
  blot(.65,.44,.082,.54,mix(coral,p.gold,.17))
  blot(.8,-.07,.084,.78,coral)
  for (let i=0;i<5;i++) blot(.26+.65*rand(),1.6*rand()-.8,.014+rand()*.025,.18+rand()*.2,i<2?p.ink:wine)
  // 横向错开的半月鳞片，背鳍压在鳞纹上方。
  if (r>85) for (let j=0;j<10;j++) for (let k=-2;k<=2;k++) {
    const t=.27+(j+.5*(k%2))* .059, v=.33*k
    b.stroke([fish(t,v-.155),fish(t+.043,v-.1),fish(t+.043,v+.1),fish(t,v+.155)],
      .19,k<1?pearl:p.ink,.13+.24*rand())
  }
  const ridge=[fish(.32,-.05),fish(.46,-.3),fish(.58,-.33),fish(.76,0)]
  b.fill([...path(18,t=>cubic(ridge,t)),...path(18,t=>fish(.76-.44*t,.04))],silver,.52)
  b.stroke(ridge,.41,pearl,.77)
  b.line(path(27,t=>fish(.1+.83*t,-.74)),.61,pearl,.48)
  for (const side of [-1,1]) {
    const sideAt=(t,v)=>fish(t,v*side)
    b.stroke([sideAt(.15,.91),sideAt(.195,1),sideAt(.245,.68),sideAt(.235,.27)],.42,wine,.52)
    b.stroke([sideAt(.03,.68),[45,4*side],[45,7*side],[41,9*side]],.23,p.paper,.86)
    const eye=sideAt(.1,.885)
    b.dot(eye,1.85,1.36,-.37*side,p.gold,.96)
    b.dot(eye,1.38,1.15,-.37*side,p.ink,1)
    b.dot(shift(eye,.39,-.33),.44,.43,0,pearl,1)
  }
  b.stroke([[44,-2],[44.7,-1],[44.7,1],[44,2]],.38,wine,.58)
  b.light(fish(.14,-.48),10,6,pearl,.55)
}

// 叶缘按极角轻起伏，两端回到叶心，给叶片留一道缺口。
function pad(b,p,rand,center,rx,ry,cut,green) {
  const seed=rand()*TAU, arc=TAU-.31
  const rim=(t,f=1)=>{
    const a=cut+arc*t
    const z=f*(1+.042*cos(5*a+seed)+.026*sin(9*a-seed)+.013*sin(23*a))
    return shift(center,z*rx*cos(a),z*ry*sin(a))
  }
  const edge=path(135,t=>rim(t))
  b.fill([center,...edge].map(q=>shift(q,.6,2)),p.ink,.26)
  b.fill([center,...edge],green,.95)
  const lit=mix(green,rgb('#e0efa6'),.73)
  b.light(shift(center,-.2*rx,-.42*ry),rx,ry,lit,.45)
  b.light(shift(center,.24*rx,.31*ry),rx,ry,p.ink,.37)
  b.line(edge,.33,lit,.64)
  for (let i=0;i<17;i++) {
    const t=i/17
    b.fill([center,...path(8,u=>rim(t+u/17))],i%3===0?lit:p.deep,.035+.1*rand())
    const vein=[center,rim(t+.014,.32),rim(t-.005,.7),rim(t,.97)]
    b.stroke(vein,.31,lit,.64)
    for (const side of [-1,1]) {
      const u=.49+.16*rand()
      b.line([cubic(vein,u),rim(t+side*.018,u+.12),rim(t+side*.028,u+.29)],.17,lit,.49)
    }
  }
  b.dot(center,1.8,1.3,0,lit,.77)
  for (let i=0;i<6;i++) {
    const drop=rim(.08+.84*rand(),.3+.52*rand()), size=(.012+.036*rand())*rx
    b.dot(shift(drop,.21*size,.34*size),size,size*.84,0,p.ink,.39)
    b.dot(drop,size,size*.88,0,p.pale,.56)
    b.dot(shift(drop,-.27*size,-.32*size),.35*size,.28*size,0,pearl,.96)
  }
}

export function lotus(s,x,y,r,angle=0,color=null) {
  const {p,rand}=s, b=brush(s,x,y,r,angle)
  const jade=mix(rgb('#418977'),p.deep,.29)
  const rose=color || mix(rgb('#dc457a'),p.blush,.3)
  const bloom=[12,-8], cream=mix(pearl,p.paper,.4)
  ripple(b,p,[-2,6],51,35,1.59,3.2)
  ripple(b,p,[1,4],48,36,-.62,1.31)
  ripple(b,p,[4,4],50,40,.2,.89)
  pad(b,p,rand,[21,16],22,17,.52,mix(jade,p.mid,.33))
  pad(b,p,rand,[-14,5],34,29,2.65+rand()*.58,jade)
  b.light(shift(bloom,0,5),37,32,p.ink,.66)
  b.light(bloom,41,36,rose,.19)
  // 每一瓣是两条不对称的曲边，先晕染瓣尖，再从花心留白。
  for (const [n,radius,width,phase] of [[10,28,8,.4],[8,20,6.9,.1],[6,13,5,.46]]) {
    for (let i=0;i<n;i++) {
      const a=(i+phase)*TAU/n+.14*(rand()-.5)
      const len=radius*(.87+.23*rand()), curl=(rand()-.45)*.4
      const at=(u,v)=>shift(bloom,len*u*cos(a)-width*v*sin(a),.86*(len*u*sin(a)+width*v*cos(a)))
      const tip=at(1,curl), root=at(.07,0)
      const left=[root,at(.36,-1.41),at(.78,-.7),tip]
      const right=[root,at(.33,1.24),at(.69,1.04),tip]
      const petal=[...path(13,t=>cubic(left,t)),...path(13,t=>cubic(right,1-t))]
      const pink=mix(rose,cream,.15+.24*rand())
      b.fill(petal.map(q=>shift(q,.3,.78)),p.ink,.23)
      b.fill(petal,pink,.96)
      b.fill(petal.map(q=>mix(q,root,.13)),cream,.53)
      b.fill([...path(15,t=>cubic(left,t)),at(.63,curl*.18),root],cream,.38)
      b.stroke(right,.29,rose,.64)
      b.stroke(left,.28,pearl,.83)
      b.stroke([root,at(.32,.06),at(.78,curl+.14),tip],.24,rose,.38)
      b.light(at(.35,0),width*1.45,width*1.4,cream,.71)
    }
  }
  b.light(bloom,11,10,p.gold,.94)
  for (let i=0;i<26;i++) {
    const a=TAU*i/26, length=5.3+rand()*2.1
    const tip=shift(bloom,length*cos(a),.89*length*sin(a))
    b.line([bloom,tip],.38,p.gold,.85)
    b.dot(tip,.75,.46,a,i%3?p.gold:cream,1)
  }
  b.dot(bloom,3.95,3.22,0,mix(jade,p.gold,.69),1)
  b.dot(shift(bloom,-.27,-.56),3.66,2.76,0,mix(cream,p.gold,.62),1)
  for (let i=0;i<7;i++) {
    const a=TAU*i/6, t=i===6?0:1
    b.dot(shift(bloom,2.3*cos(a)*t,1.75*sin(a)*t-.4),.46,.38,0,jade,.82)
  }
}
