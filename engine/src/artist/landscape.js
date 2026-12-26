import {mix,rgb} from './surface.js'

const TAU=Math.PI*2
const pop=(s,lo,hi)=>lo+s.rand()*(hi-lo)

export function wash(s,plan) {
  const {w,h,p,rand}=s
  const light=plan.layers.find(l=>l.brush==='moon')
  const cx=(light?.x??50)*w/100
  const line=(plan.horizon??60)/100
  const lake=plan.background==='lake' || (!plan.background && plan.layers.some(l=>l.brush==='boat'))
  const edge=line*h
  if (plan.background==='plain') return s.gradient([[0,p.paper],[1,p.paper]])
  if (!lake) {
    s.gradient([[0,p.sky],[.38,mix(p.mid,p.water,.22)],[.77,p.water],[1,p.ink]])
    s.glow(cx,.15*h,w*.96,h*.93,p.pale,.58)
    for(let i=0;i<85;i++) s.glow(w*rand(),h*rand(),w*pop(s,.04,.35),h*pop(s,.03,.23),i%2?p.pale:p.ink,pop(s,.035,.12))
    return
  }
  s.gradient([[0,p.sky],[line*.53,mix(p.sky,p.mid,.6)],[line*.95,p.pale],[line,mix(p.pale,p.paper,.38)],
    [line+.001,mix(p.pale,p.mid,.17)],[line+(1-line)*.32,p.mid],[1,p.water]])
  s.glow(cx,edge*.73,w*.85,edge*.9,p.pale,.55)
  s.glow(cx,edge,w*.42,edge*.6,p.gold,.36)
  const distance=h-edge
  s.glow(cx,edge+.1*distance,.28*w,1.2*distance,p.paper,.5)
  for (let i=0;i<2600;i++) {
    const z=rand()**1.3, y=edge+distance*z, x=rand()*w
    const width=pop(s,.0007,.045)*w*(.29+z)
    s.oval(x,y,width,pop(s,.3,1.6)*(.4+z),.015*(rand()-.5),rand()<.55?p.paper:p.ink,.03+.16*rand())
  }
  if (light) for(let j=0;j<520;j++) {
    const z=rand()**1.7, x=cx+(rand()+rand()+rand()-1.5)*w*(.06+z*.14)
    const y=edge+distance*z
    s.oval(x,y,pop(s,.8,18)*(1-.28*z),pop(s,.48,1.8),0,j%3?p.paper:p.gold,pop(s,.18,.88)*(1-.68*z))
  }
}
function ridge(s,x,y,r,ink,island) {
  const {p,rand,w}=s
  const n=288
  const freq=Array.from({length:7},()=>rand()*TAU)
  const top=[]
  for(let i=0;i<=n;i++){
    const t=i/n
    let z=.12
    for(let j=0;j<freq.length;j++) z+=Math.cos(freq[j]+(j===0?1.15:2**j)*t*TAU)*.042/(1.68**j)
    const height=Math.max(.01,z)*r*Math.sin(t*Math.PI)**.8*(island?.42:1)
    top.push([x+(t-.5)*r*1.4,y-height])
  }
  s.poly([...top,[top[n][0],y],[top[0][0],y]],ink,.97)
  for(let i=1;i<n;i++) {
    const [tx,ty]=top[i]
    if (tx<-5 || tx>w+5) continue
    const a=top[i-1][1]<ty
    s.poly([[tx,ty],top[i-1],[tx+(.01+rand()*.06)*r,ty+(y-ty)*pop(s,.4,1)]],a?p.pale:p.ink,pop(s,.02,.09))
    if (island && rand()<.38) {
      const ht=pop(s,.003,.044)*r
      s.poly([[tx-ht*.16,ty+4],[tx,ty-ht],[tx+ht*.16,ty+3]],ink,.91)
    }
  }
  if (island) {
    s.poly(top.map(([tx,ty])=>[tx,y+(y-ty)*.68]),ink,.25)
    for (let i=0;i<115;i++) s.oval(x+(rand()-.5)*r,y+rand()*r*.064,rand()*r*.106,rand()*1.2+.3,0,i%2?ink:p.pale,.26)
  } else s.glow(x,y,r*.77,r*.124,p.pale,.54)
}

function pine(s,x,y,r,c) {
  const {p,rand}=s
  const lean=(rand()-.5)*r*.22
  s.poly([[x-r*.017,y],[x+lean,y-r],[x+r*.017,y]],c,1)
  for (let j=0;j<29;j++) {
    const t=(j+1)/32, root=x+lean*(1-t), py=y-r*(1-t), side=j%2===0?-1:1
    const width=t**.7*r*pop(s,.14,.28), height=width*.26
    const tip=root+side*width
    s.line([[root,py],[tip,py-height]],r*.006,c,.96)
    for (let k=0;k<24;k++) {
      const f=rand(), a=root+side*width*f,b=py-height*(.35+f)+height*(rand()-.5)
      s.oval(a,b,r*pop(s,.009,.044),r*pop(s,.004,.022),side*-.4,k%7?c:mix(c,p.mid,.27),pop(s,.58,.94))
    }
  }
}

function boat(s,x,y,r,c) {
  const {p}=s
  const pt=(a,b)=>[x+r*a,y+r*b]
  for(let j=0;j<6;j++) s.oval(x,y+r*(.017+.019*j),r*(.57-.05*j),r*.008,0,j%2?p.pale:c,.34)
  s.poly([pt(-.54,-.09),pt(-.36,-.062),pt(.34,-.062),pt(.55,-.125),pt(.36,.014),pt(-.39,.014)],c,.97)
  s.line([pt(-.46,-.062),pt(.26,-.045),pt(.48,-.086)],r*.011,p.gold,.75)
  s.poly([pt(-.21,-.07),pt(-.2,-.189),pt(.15,-.189),pt(.2,-.07)],p.gold,.99)
  for (const t of [-.2,-.11,-.025,.06,.14,.18]) s.line([pt(t,-.19),pt(t,-.069)],r*.012,c,.92)
  s.poly([pt(-.27,-.17),pt(-.17,-.232),pt(.12,-.232),pt(.22,-.169)],c,.99)
  s.line([pt(-.27,-.17),pt(-.17,-.234),pt(.12,-.234),pt(.22,-.169)],r*.014,p.pale,.83)
  s.line([pt(.32,-.068),pt(.32,-.343),pt(.21,-.343)],r*.012,c,.9)
  s.line([pt(.21,-.343),pt(.21,-.28)],r*.005,c,.98)
  s.glow(...pt(.21,-.27),r*.19,r*.19,p.gold,.75)
  s.oval(...pt(.21,-.268),r*.028,r*.036,0,p.paper,1)
  s.glow(...pt(.07,-.11),r*.38,r*.16,p.gold,.56)
  for (let i=0;i<17;i++) s.oval(x+pop(s,-.04,.2)*r,y+r*(.03+s.rand()*.2),r*pop(s,.01,.07),r*.004,0,p.gold,.66)
}

export function landscape(s,l,x,y,r,a,custom) {
  const {p,rand}=s
  switch(l.brush) {
    case 'stars':
    case 'fireflies': {
      const stars=l.brush==='stars'
      for(let i=0;i<(stars?180:38);i++){
        const t=TAU*rand(),d=Math.sqrt(rand())*r
        const cx=x+Math.cos(t)*d,cy=y+Math.sin(t)*d*.5
        const radius=pop(s,.45,stars?1.5:2.6),c=custom || (stars?p.pale:p.gold)
        s.glow(cx,cy,radius*6,radius*6,c,.4)
        s.oval(cx,cy,radius,radius,0,p.paper,pop(s,.4,1))
        if (i%11===0) {
          s.oval(cx,cy,radius*4,.6,0,c,.88)
          s.oval(cx,cy,.65,radius*5,0,c,.88)
        }
      }
      return
    }
    case 'moon':
      s.glow(x,y,r*2.2,r*2.2,p.gold,.38)
      s.glow(x,y,r*.85,r*.85,p.paper,.36)
      s.oval(x,y,r/2,r/2,0,custom||p.paper,.98)
      for(let i=0;i<95;i++){
        const t=rand()*TAU,d=Math.sqrt(rand())*r*.38
        s.glow(x+d*Math.cos(t),y+d*Math.sin(t),r*.13,r*.11,p.gold,.04)
      }
      return
    case 'mist':
      for(let j=0;j<10;j++) s.glow(x+(rand()-.5)*r,y+pop(s,-.04,.04)*r,r*pop(s,.11,.52),r*pop(s,.014,.064),custom||p.paper,pop(s,.2,.52))
      return
    case 'ridge':return ridge(s,x,y,r,custom||p.deep,false)
    case 'island':return ridge(s,x,y,r,custom||p.ink,true)
    case 'pine':return pine(s,x,y,r,custom||p.ink)
    case 'boat':return boat(s,x,y,r,custom||p.ink)
    case 'birds':
      for(let i=0;i<6;i++){
        const cx=x+r*pop(s,-.65,.65),cy=y+r*pop(s,-.22,.22),d=r*pop(s,.032,.084)
        const wing=pop(s,-.17,.7)*d
        for(const k of [-1,1]) s.curve([[cx,cy],[cx+k*d*.17,cy-d*.33],[cx+k*d*.64,cy-wing],[cx+k*d,cy-wing*.75]],
          Math.max(.75,d*.13),custom||p.ink,.86)
      }
      return
    case 'lantern': {
      const b=custom||rgb('#ff9152')
      s.glow(x,y,r*2.4,r*2.1,b,.52)
      s.poly([[x-r*.4,y-r*.55],[x+r*.4,y-r*.55],[x+r*.31,y+r*.39],[x-r*.31,y+r*.39]],b,.98)
      s.glow(x,y+r*.15,r*.67,r*.77,p.paper,.94)
      for(const cy of [-.55,.39])s.oval(x,y+cy*r,r*(cy>0?.32:.4),r*.065,0,p.ink,.8)
      for(let i=1;i<=15;i++)s.oval(x+pop(s,-.31,.31)*r,y+r*(.51+i*.078),r*pop(s,.05,.29),r*.022,0,i%2?p.paper:b,1-i/17)
      return
    }
    case 'reeds':
      for(let i=0;i<62;i++) {
        const dx=x+r*pop(s,-.45,.45),z=r*pop(s,.09,.58),dr=r*pop(s,-.4,.4)
        const c=custom || (i%5?p.ink:p.deep)
        s.curve([[dx,y],[dx,y-z*.24],[dx+.44*dr,y-z*.92],[dx+dr,y-z]],r*.0038,c,.91)
        if (i%3===0) s.oval(dx+dr,y-z,r*.033,r*.006,-Math.PI/2+dr/r*2,i%2?c:p.gold,.8)
      }
      return
    default:return false
  }
}
