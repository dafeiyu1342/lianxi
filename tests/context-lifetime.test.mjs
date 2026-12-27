// 纯传输和轮次边界检查。假服务只计次数，无记忆库、向量候选或外部请求。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEmbedder } from '../engine/src/memory/embed.js'
import { createSection } from '../panel/src/cognition.js'

function transport() {
  let calls=0, credential='fixture-key', reject=false
  const embedder=createEmbedder({mode:'cloud',endpoint:'https://embedding.invalid/v1',model:'fixture',
    getApiKey:()=>credential,dimensions:64,fetchFn:async()=>{
      calls++
      if (reject) return Response.json({data:[]})
      return Response.json({data:[{embedding:Array(64).fill(.1)}]})
    }})
  return {embedder,calls:()=>calls,rotate(){credential='rotated-key'},setReject(value){reject=value}}
}

test('一次收件与一次回复预取共用成功编码，换输入、凭据、撤销和失败均不得借用',async()=>{
  for (const kind of ['same','separate','changed','rotate','forget','failure','cancel','no-key']) {
    const f=transport()
    const ticket=kind==='no-key'?undefined:{}
    const signal=kind==='cancel'?AbortSignal.abort():undefined
    f.setReject(kind==='failure')
    const got=await f.embedder.near('synthetic input',{signal,prepare:ticket})
    if (kind==='failure'||kind==='cancel') assert.equal(got,null)
    else assert.deepEqual(got,new Map())
    if (kind==='rotate') f.rotate()
    if (kind==='forget') f.embedder.forget(['synthetic'])
    f.setReject(false)
    const text=kind==='changed'?'new input':'synthetic input'
    const reuse=kind==='separate'?{}:ticket
    assert.deepEqual(await f.embedder.near(text,{reuse}),new Map())
    assert.equal(f.calls(),kind==='same'||kind==='cancel'?1:2,kind)
    if (kind==='separate') {
      await f.embedder.near(text,{reuse:ticket})
      assert.equal(f.calls(),2,'其他输入不能消耗本次授权')
    }
    const previous=f.calls()
    await f.embedder.near(text,{reuse:ticket})
    assert.equal(f.calls(),previous+1,'不可在第三次调用重用 '+kind)
  }
})

test('确有宿主回合的工具续步超过 30 秒仍按当时状态渲染，中断后与旧宿主保留过期保护',async t=>{
  let at=1000
  t.mock.method(Date,'now',()=>at)
  const presented=[]
  const cognition={prime:async()=>{},renderBrief:()=>'',renderMood:({windowId})=>{
    presented.push(windowId)
    return '此刻的心境'+at
  }}
  const sec=createSection({cognition})
  const active=new AbortController()
  const step=new AbortController()
  await sec.prime('a','fixture','id-a',step.signal,active.signal)
  await sec.prime('b','fixture','id-b')
  await sec.prime('c','fixture',undefined,step.signal,active.signal)
  assert.match(sec.render('a'),/1000/)
  at+=31000
  assert.equal(sec.render('a',new AbortController().signal),'')
  assert.equal(sec.render('a'),'')
  assert.match(sec.render('a',step.signal),/32000/)
  assert.equal(sec.render('b'),'')
  assert.equal(sec.render('c'),'')
  active.abort()
  assert.equal(sec.render('a',step.signal),'')
  assert.deepEqual(presented,['a','a'])
})

test('编码与复用采用本次实际发出的同一份凭据，切换后不串用',async()=>{
  const requests=[]
  let identity='first'
  const embedder=createEmbedder({
    mode:'cloud',model:'fixture',getApiKey:()=>identity,dimensions:64,endpoint:'https://embedding.invalid/v1',
    fetchFn:async (_url,options)=>{
      requests.push(new Headers(options.headers).get('authorization'))
      return Response.json({data:[{embedding:Array(64).fill(.1)}]})
    },
  })
  const ticket={}
  const pending=embedder.near('same',{prepare:ticket})
  identity='second'
  await pending
  identity='first'
  await embedder.near('same',{reuse:ticket})
  assert.equal(requests.at(-1),'Bearer first')
  assert.equal(requests.length,requests[0]==='Bearer first'?1:2)
})
