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

for(const [name,body] of [['model-test',host],['model-models',custom],['embed-test',custom],
  ['model-connect',{patch:{modelEnabled:true,chatChannel:'host',chatHostProvider:'fixture',chatModel:'echo'}}]]){
  test(name+' 同时重复提交只发一次，迟到的回执注明原来的配置版本',async t=>{
    const f=await fixture(t)
    const started=f.entered()
    const result=f.call(name,body)
    const first=await Promise.race([started,result])
    assert.ok(first.signal)
    const revision=(await f.call('config')).body.configRevision
    const again=f.entered()
    const duplicate=f.call(name,Object.fromEntries(Object.entries(body).reverse()))
    const second=await Promise.race([again,duplicate])
    const saved=await f.call('config',{patch:{dailyLimit:43}})
    assert.equal(saved.status,200)
    assert.equal(saved.body.configRevision,revision+1)
    second.release?.(Response.json({}))
    first.release(Response.json({}))
    const [r,d]=await Promise.all([result,duplicate])
    assert.equal(f.calls.length,1)
    assert.equal(d.status,409)
    assert.equal(d.body.reason,'busy')
    assert.equal(r.body.configRevision,revision)
    assert.equal((await f.call('config')).body.config.dailyLimit,43)
    const next=f.entered()
    const fresh=f.call(name,body)
    const {release}=await Promise.race([next,fresh])
    release?.(Response.json({}))
    await fresh
    assert.equal(f.calls.length,2)
  })
}

test('密钥与连接写入核对配置版本和当前目的地址，旧标签页不覆盖新设置',async t=>{
  const f=await fixture(t)
  const endpoint='https://one.invalid/v1',value=custom.apiKey
  const first=await f.call('config',{patch:{embedApiEndpoint:endpoint}})
  const configRevision=first.body.configRevision
  const update={name:'embed',value,endpoint,configRevision}
  for(const stale of [{...update,endpoint:'https://two.invalid/v1'},{...update,configRevision:null}]){
    const r=await f.call('secret',stale)
    assert.equal(r.status,409)
    assert.equal(r.body.reason,'stale')
  }
  assert.equal((await f.call('config')).body.secrets.embed.configured,false)
  const put=await f.call('secret',update)
  assert.equal(put.status,200)
  assert.equal(put.body.configRevision,configRevision+1)
  assert.equal((await f.call('secret',update)).status,409)
  const patch={modelEnabled:false,chatApiEndpoint:endpoint}
  for(const v of [configRevision,configRevision+2,'1',-1,null]){
    const r=await f.call('model-connect',{patch,apiKey:value,configRevision:v})
    assert.equal(r.status,409)
    assert.equal(r.body.reason,'stale')
    assert.ok(!JSON.stringify(r.body).includes(value))
  }
  const r=await f.call('model-connect',{patch,apiKey:value,configRevision:configRevision+1})
  assert.equal(r.status,200)
  assert.equal(r.body.configRevision,configRevision+2)
  assert.equal((await f.call('config')).body.secret.configured,true)
  assert.equal(f.calls.length,0)
})

test('新连接替换未结束的旧连接，旧回执仍明确说明本次没有接通',async t=>{
  const f=await fixture(t)
  const connect=model=>f.call('model-connect',{patch:{modelEnabled:true,chatChannel:'host',chatHostProvider:'fixture',chatModel:model}})
  const entered=f.entered()
  const old=connect('previous')
  const first=await Promise.race([old,entered])
  const second=f.entered()
  const fresh=connect('latest')
  const next=await Promise.race([fresh,second])
  next.release()
  first.release()
  const [{body:a},{body:b}]=await Promise.all([old,fresh])
  assert.equal(first.signal.aborted,true)
  assert.equal(a.saved,true)
  assert.equal(a.ok,false)
  assert.equal(a.connected,false)
  assert.equal(a.reason,'stale')
  assert.equal(a.configRevision+1,b.configRevision)
  assert.equal(b.connected,true)
  assert.equal((await f.call('status')).body.status.model.connected,true)
  assert.equal(f.calls.length,2)
})

test('宿主目录变更只查本地渠道。清单过期、成员及撤权时不提供候选',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-models-')),events=new Map(),routes=new Map(),effects=[]
  const first=Promise.withResolvers(), release=Promise.withResolvers()
  let providers=['a','b'],reads=0,enumerated=0
  await apply({
    effect(fn){const off=fn();if(typeof off==='function') effects.push(off);return off},
    on(name,fn){events.set(name,fn);return ()=>events.delete(name)},
    agents:{list:()=>[]},webServer:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}},
    llm:{
      listProviders(){reads++;return providers.map(id=>({id,name:id+' name',extra:'DO_NOT_EXPOSE'}))},
      listModels(){enumerated++;first.resolve();return release.promise},
    },
  },{dataRoot})
  const close=async()=>{for(const off of effects.splice(0).reverse())await off()}
  t.after(async()=>{await close();rmSync(dataRoot,{recursive:true,force:true})})
  function read(path,peer=TEST_OWNER,headers={}) {
    const request=new Request('http://localhost/api/lianxi/'+path,{headers})
    return invokeJson(routes.get(new URL(request.url).pathname),request,peer)
  }
  const member={principal:{kind:'member'}}
  const names='models?providers=1'
  for(const peer of [member,{...TEST_OWNER,signal:AbortSignal.abort()}])assert.equal((await read(names,peer)).status,403)
  assert.equal((await read(names,TEST_OWNER,{origin:'https://other.invalid'})).status,403)
  assert.equal(reads,0)
  const old=read('models')
  await first.promise
  providers=['b']
  events.get('llm/adapters-updated')()
  events.get('llm/models-updated')('b')
  release.resolve([{id:'OLD'}])
  const prior=await old
  assert.equal(prior.status,409)
  assert.equal(prior.body.reason,'stale')
  const fresh=await read(names)
  assert.deepEqual(fresh.body.providers,[{provider:'b',displayName:'b name'}])
  assert.equal(fresh.body.modelCatalogRevision,2)
  assert.equal((await read('status')).body.status.modelCatalogRevision,2)
  assert.equal((await read('status',member)).body.status.modelCatalogRevision,undefined)
  providers=[]
  events.get('llm/adapters-updated')()
  assert.deepEqual((await read(names)).body.providers,[])
  assert.equal(enumerated,1)
  await close()
  assert.equal(events.has('llm/adapters-updated'),false)
  assert.equal(events.has('llm/models-updated'),false)
})
