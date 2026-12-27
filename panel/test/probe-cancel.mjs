import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {apply} from '../src/index.js'
import {invokeJson,TEST_OWNER} from './mock-http.mjs'

const host={channel:'host',hostProvider:'fixture',model:'echo'}
const custom={endpoint:'http://127.0.0.1:37777/v1',model:'echo',apiKey:'mock-key-do-not-return'}
async function fixture(t,modern=true) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-probes-')),routes=new Map(),effects=[]
  const fiber=new AbortController()
  const calls=[]
  let entered=Promise.withResolvers()
  function begin(signal){
    calls.push(signal)
    const done=Promise.withResolvers()
    entered.resolve({signal,release:done.resolve})
    entered=Promise.withResolvers()
    signal?.addEventListener('abort',()=>done.reject(Error('mock-private-error')),{once:true})
    return done.promise
  }
  t.mock.method(globalThis,'fetch',(_,options)=>begin(options.signal))
  await apply({
    ...(modern?{fiber:{signal:fiber.signal}}:{}),
    effect(fn){const dispose=fn();if(typeof dispose==='function')effects.push(dispose);return dispose},
    on:()=>()=>{},agents:{list:()=>[]},
    webServer:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}},
    llm:{async *stream({signal}) {
      await begin(signal)
      yield {type:'text-delta',text:'OK'}
      yield {type:'finish',reason:{kind:'stop'}}
    }},
  },{dataRoot})
  const close=async()=>{for(const off of effects.splice(0).reverse())await off()}
  t.after(async()=>{await close();rmSync(dataRoot,{recursive:true,force:true})})
  function call(name,body,peer=TEST_OWNER) {
    const path='/api/lianxi/'+name
    const init=body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{}
    return invokeJson(routes.get(path),new Request('http://127.0.0.1'+path,init),peer)
  }
  return {call,close,calls,fiber,entered:()=>entered.promise}
}

test('已进入卸载的宿主不启动探针，且先前撤权只回拒绝',async t=>{
  const f=await fixture(t)
  f.fiber.abort()
  const revoked={...TEST_OWNER,signal:AbortSignal.abort()}
  assert.equal((await f.call('model-test',host,revoked)).status,403)
  const started=f.entered()
  const result=f.call('model-test',host)
  const race=await Promise.race([started,result])
  race.release?.()
  const r=await result
  assert.equal(f.calls.length,0)
  assert.equal(r.body.reason,'test-call-failed')
  assert.equal(r.body.errorCode,'aborted')
  assert.equal(r.body.dispatch,'not-started')
})

for(const [name,input] of [['model-test',host],['model-test',custom],['model-models',custom],['embed-test',custom]]){
  test(name+' 撤回授权中止一次调用，不回显上游信息 '+(input.channel?'host':'custom'),async t=>{
    const f=await fixture(t),owner=new AbortController()
    const started=f.entered()
    const result=f.call(name,input,{...TEST_OWNER,signal:owner.signal})
    const {signal,release}=await Promise.race([started,result])
    owner.abort()
    release?.(Response.json({error:'mock-private-error'},{status:403}))
    const r=await result
    assert.equal(signal.aborted,true)
    assert.equal(f.calls.length,1)
    assert.deepEqual(r,{status:403,body:{ok:false,reason:'forbidden'}})
  })
}

for(const modern of [true,false])test('宿主卸载释放在途测试，不声称上游尚未收到 '+(modern?'0.4':'0.3'),async t=>{
  const f=await fixture(t,modern),started=f.entered()
  const result=f.call('model-test',host)
  const {signal,release}=await Promise.race([started,result])
  if(modern)f.fiber.abort()
  else await f.close()
  release?.()
  const {body}=await result
  assert.equal(signal.aborted,true)
  assert.equal(f.calls.length,1)
  assert.equal(body.reason,'test-call-failed')
  assert.equal(body.errorCode,'aborted')
  assert.equal(body.dispatch,'unconfirmed')
  assert.ok(!('reply' in body)&&!('saved' in body))
})

test('授权后已启动的保存操作不受探针取消牵连，不会双发',async t=>{
  const f=await fixture(t),owner=new AbortController(),started=f.entered()
  const result=f.call('model-connect',{patch:{modelEnabled:true,chatChannel:'host',chatHostProvider:'fixture',chatModel:'echo'}},
    {...TEST_OWNER,signal:owner.signal})
  const {signal,release}=await Promise.race([started,result])
  owner.abort()
  assert.equal(signal.aborted,false)
  release()
  assert.equal((await result).status,403)
  assert.equal((await f.call('config')).body.config.chatHostProvider,'fixture')
  assert.equal((await f.call('status')).body.status.model.connected,true)
  assert.equal(f.calls.length,1)
})
