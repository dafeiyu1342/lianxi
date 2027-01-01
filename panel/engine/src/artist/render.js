import {surface,rgb} from './surface.js'
import {landscape,wash} from './landscape.js'
import {blossom,petals} from './brushes.js'
import {validatePlan} from './plan.js'

const dimensions={portrait:[840,1120],landscape:[1120,840],square:[960,960]}

export async function renderDrawing(plan,seed,progress) {
  if (!validatePlan(plan)) throw new Error('无效的本地画稿')
  const [w,h]=dimensions[plan.paper]
  const s=surface(w,h,plan.palette,seed,progress)
  wash(s,plan)
  progress?.()
  for (const layer of plan.layers) {
    s.setOpacity(layer.opacity??1)
    const x=w*layer.x/100, y=h*layer.y/100
    const r=Math.min(w,h)*(layer.size??.5)/100
    const angle=(layer.angle||0)*Math.PI/180
    const c=layer.color ? rgb(layer.color) : null
    switch(layer.brush) {
      case 'fill':
      case 'stroke': {
        const points=[]
        for(let j=0;j<layer.points.length;j+=2) points.push([w*layer.points[j]/100,h*layer.points[j+1]/100])
        if (layer.brush==='fill') s.poly(points,c||s.p.deep,1)
        else s.line(points,r,c||s.p.ink,1)
        break
      }
      case 'dot':s.oval(x,y,r/2,r/2,0,c||s.p.ink);break
      case 'blossom':blossom(s,x,y,r,angle,c);break
      case 'petals':petals(s,x,y,r,angle,c);break
      case 'koi':
      case 'lotus': {
        const pond=await import('./pond.js')
        pond[layer.brush](s,x,y,r,angle,c)
        break
      }
      default:landscape(s,layer,x,y,r,angle,c)
    }
    progress?.()
  }
  return s.finish()
}
