import {mix,rgb} from './surface.js'

export function petals(s,x,y,r,angle,color) {
  const {rand,p}=s
  for(let n=0;n<88;n++) {
    const size=(.002+rand()**3*.011)*r
    const dx=x+(rand()-.5)*r,dy=y+(rand()-.5)*r
    s.oval(dx,dy,size,size*.39,angle+rand()*3,mix(color||p.blush,p.paper,rand()),rand()*.55+.45)
  }
}

export function blossom(s,x,y,r,angle,color) {
  const {rand,p}=s
  const petal=color||rgb('#ea7091'), bark=mix(p.ink,rgb('#6f314d'),.27)
  const flowers=[]
  function twig(x,y,a,length,width,depth) {
    let X=x,Y=y
    for (let j=0;j<6;j++) {
      a+=(rand()-.5)*.38
      const u=X+Math.cos(a)*length/6,v=Y+Math.sin(a)*length/6
      s.line([[X,Y],[u,v]],Math.max(.9,width*(1-j*.105)),bark,.99)
      if (depth>1) s.line([[X,Y-width*.37],[u,v-width*.32]],Math.max(.7,width*.16),p.mid,.7)
      if (depth>0 && (j===2 || j===5)) {
        const dir=rand()>.5?1:-1
        twig(u,v,a+dir*(.28+rand()*.86),length*(.24+rand()*.37),width*.49,depth-1)
        if (j===5) twig(u,v,a-dir*(.37+rand()*.51),length*.42,width*.32,depth-1)
      }
      if (depth<2 && rand()>.43) {
        const k=(rand()-.5)*length*.41
        flowers.push([u-Math.sin(a)*k,v+Math.cos(a)*k,r*(.006+rand()*.018)])
      }
      X=u;Y=v
    }
  }
  twig(x,y,angle,r*.54,r*.03,3)
  for(const [u,v,z] of flowers){
    const t=rand()*6
    const c=mix(petal,p.paper,.15+rand()*.66)
    s.oval(u+z*.7,v-z,z*1.35,z*.37,t+.46,mix(p.deep,rgb('#4b8074'),.5),.76)
    for(let i=0;i<5;i++) {
      const a=t+i*1.2566, X=u+Math.cos(a)*z*.72, Y=v+Math.sin(a)*z*.72
      s.oval(X,Y,z*.85,z*.55,a,c,.97)
      s.oval(X-Math.sin(a)*.15*z,Y+Math.cos(a)*.15*z,z*.68,z*.32,a,p.paper,.4)
    }
    s.glow(u,v,z*.95,z*.95,petal,.89)
    for(let i=0;i<6;i++)s.oval(u+z*.38*Math.cos(i),v+z*.38*Math.sin(i),.85,.85,0,p.gold,1)
    s.oval(u,v,z*.18,z*.18,0,paperCenter,.96)
  }
}
const paperCenter=rgb('#fff1ad')
