import test from 'node:test'
import assert from 'node:assert/strict'
import {fallbackPlan,shouldUseLocal} from '../engine/src/artist/fallback.js'
import {validatePlan} from '../engine/src/artist/plan.js'

const frame={hour:21,mood:.2,dims:{喜:.28}}
const plan=(prompt,size,random)=>fallbackPlan({title:'雨后',prompt,size},frame,random)

test('本地补画只接受可恢复的服务结果',()=>{
  for (const code of ['failed','unknown','timeout','image-unavailable','budget','quota']) {
    assert.equal(shouldUseLocal(code),true)
  }
  for (const code of ['cancelled','privacy','disabled','config-changed','storage','invalid','forbidden',null]) {
    assert.equal(shouldUseLocal(code),false)
  }
})

test('荷塘构图尊重画意中明确的一至三条鱼与一至三朵莲花',()=>{
  for (const [text,fish,flowers] of [
    ['浅青色水面，一条红色锦鲤从两朵莲花间游过，俯视水彩。',1,2],
    ['两尾锦鲤，水面有一朵睡莲。',2,1],
    ['3 条鱼从三朵荷花之间游过。',3,3],
  ]) {
    const scene=plan(text,'1024x1536',()=>.25)
    assert.equal(scene.layers.filter(l=>l.brush==='koi').length,fish)
    assert.equal(scene.layers.filter(l=>l.brush==='lotus').length,flowers)
    assert.equal(scene.paper,'portrait')
  }
})

test('画材组合在三种画幅和随机边界下都合法，本地说明不复制整段画意',()=>{
  for (const [size,paper] of [['1536x1024','landscape'],['1024x1536','portrait'],['1024x1024','square']]) {
    for (const text of ['暖色抽象拼贴','荷塘有鱼、花、萤火虫、灯笼和芦苇，落着细雨','墨色峡谷，飞鸟、星与月、松树、小舟、萤火与流灯','微风吹拂樱花枝','夜雨中，远山有灯火']) {
      for (const value of [0,.24,.5,.75,.999999]) {
        const scene=plan(text,size,()=>value)
        assert.ok(validatePlan(scene))
        assert.equal(scene.paper,paper)
        assert.ok(!scene.description.includes(text))
      }
    }
  }
})
