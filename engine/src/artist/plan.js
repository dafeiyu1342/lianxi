// 本地画笔只接受有限的纸面、颜色、笔触和几何坐标。画稿没有资源路径、脚本或网络输入。
export const PALETTES = ['indigo','dawn','jade','peach','ink']
export const PAPERS = ['square','portrait','landscape']
export const BRUSHES = ['stroke','fill','dot','moon','stars','mist','ridge','island','pine','boat',
  'birds','fireflies','lotus','blossom','petals','koi','lantern','reeds']
const object=o=>o!==null && typeof o==='object' && !Array.isArray(o) &&
  [Object.prototype,null].includes(Object.getPrototypeOf(o))
const only=(o,keys)=>object(o)&&Object.keys(o).every(k=>keys.includes(k))
const ranged=(n,a,b)=>Number.isFinite(n)&&n>=a&&n<=b
const text=(s,n)=>typeof s==='string' && /[^\s\p{Cf}]/u.test(s) && s.isWellFormed() && s.length<=n &&
  !/[\x00-\x1f\x7f\u2028\u2029]/u.test(s)
export function validatePlan(p) {
  if (!only(p,['title','description','palette','paper','background','horizon','layers']) ||
      !text(p.title,80) || !text(p.description,320) || !PALETTES.includes(p.palette) || !PAPERS.includes(p.paper)
      || !['wash','lake','plain'].includes(p.background??'wash') ||
      !ranged(p.horizon??60,25,85) || !Array.isArray(p.layers) || p.layers.length<1 || p.layers.length>36) return false
  let effort=0
  for (const l of p.layers) {
    if (!only(l,['brush','x','y','size','color','points','angle','opacity']) || !BRUSHES.includes(l.brush) ||
        !ranged(l.opacity??1,.08,1) || !ranged(l.angle??0,-180,180) ||
        (l.color!==undefined && (typeof l.color!=='string' || !/^#[0-9a-f]{6}$/iu.test(l.color)))) return false
    if (l.brush==='stroke' || l.brush==='fill') {
      if (!ranged(l.size??.5,.06,10) || !Array.isArray(l.points) ||
          l.points.length<(l.brush==='stroke'?4:6) || l.points.length>128 || l.points.length%2 ||
          !l.points.every(v=>ranged(v,0,100))) return false
      effort+=1+l.points.length/20
    } else {
      if (!ranged(l.x,0,100)||!ranged(l.y,0,100)||!ranged(l.size,.1,130)||l.points!==undefined) return false
      effort+=['blossom','mist','pine','lotus','koi','fireflies'].includes(l.brush)?5:1
    }
  }
  return effort<=100
}

// 自发创作仅使用时间、当前身心的数值和独立随机源，不读聊天、笔记、图库或冷档。
export function imagine({hour,mood,dims},rand=Math.random) {
  const pick=xs=>xs[Math.floor(rand()*xs.length)]
  const range=(lo,hi)=>Math.round(lo+rand()*(hi-lo))
  const night=hour<6 || hour>=19
  const quiet=mood<-.12 || (dims.思||0)>.24
  const bright=mood>.13 || (dims.喜||0)>.22
  const palette=night?'indigo':quiet?'ink':bright?pick(['dawn','peach']):pick(['jade','dawn','peach'])
  const paper=pick(['landscape','portrait','square'])
  const horizon=range(48,63)
  const layers=[]
  const put=(brush,x,y,size,opts={})=>layers.push({brush,x,y,size,...opts})
  const left=rand()<.5
  const x=left?range(23,39):range(61,77)
  const y=range(18,32)
  const sky=night?'月色':quiet?'雾色':'天光'
  const kind=pick(bright?['pond','bloom','crossing']:['crossing','bloom','pines','pond'])
  if (kind==='pond') {
    put('lotus',left?83:17,26,range(28,40),{angle:left?-25:27})
    put('koi',x,range(35,49),range(23,32),{angle:left?52:125})
    put('koi',100-x,range(55,68),range(22,29),{angle:left?-119:-51})
    put('lotus',left?16:84,85,range(32,47),{angle:range(-30,30)})
    put('petals',50,53,84)
    put('fireflies',48,53,60)
    return {title:pick(['两尾小小的风','水纹写成的信','水面下的花期']),description:'我让两尾鱼顺着相反的水纹游，荷叶间留一道光。',palette:night?'indigo':'jade',paper,background:'wash',layers}
  }
  if (night) put('stars',49,22,64)
  put('moon',x,y,range(10,18))
  put('mist',range(30,72),y+6,range(42,79),{opacity:.42})
  for (let j=0;j<3;j++) {
    put('ridge',j%2===0?range(20,42):range(58,80),horizon-7+j*3,range(87,126),{opacity:.33+j*.17})
    put('mist',50,horizon-7+j*3,100,{opacity:.22})
  }
  put('birds',100-x,range(19,38),range(11,23))
  put('island',left?89:11,horizon+4,range(33,52))
  put('boat',x+range(-8,8),horizon+range(6,15),range(14,23))
  if (kind==='bloom') {
    put('blossom',left?99:1,range(3,12),range(60,83),{angle:left?165:13})
    put('petals',50,46,85)
    put('lotus',left?83:17,87,29)
  } else if (kind==='pines') {
    for (let n=0;n<4;n++) put('pine',left?range(78,98):range(2,22),horizon+2,range(16,39))
    put('reeds',left?7:93,100,47)
  } else {
    put('reeds',left?10:90,99,42)
    for (let i=0;i<3;i++) put('lantern',range(18,82),range(78,94),range(3,7))
  }
  put('fireflies',left?72:28,72,45)
  const titles={bloom:['春风泊岸','花枝下的小舟','落在水里的春天'],crossing:['借一盏微光','渡口有灯','晚风寄来的信'],pines:['松间渡','青山把声音藏起来','等风的岸']}
  const scene={bloom:'花瓣从枝头飘下来，快要碰到水了',crossing:'想让几盏小灯陪船过河',pines:'我把松影画得深一些，好让远处的山显得更轻'}
  return {title:pick(titles[kind]),description:scene[kind]+'。我在船边留了一片'+sky+'。',palette,paper,background:'lake',horizon,layers}
}
