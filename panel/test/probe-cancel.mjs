import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'
import {StatusWatcher} from '../src/watch.js'
import {apply} from '../src/index.js'
import {invokeJson,TEST_OWNER} from './mock-http.mjs'

const host={channel:'host',hostProvider:'fixture',model:'echo'}
const custom={endpoint:'http://127.0.0.1:37777/v1',model:'echo',apiKey:'mock-key-do-not-return'}
async function fixture(t,modern=true,directory={}) {
  const signals=new EventEmitter()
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
    on(name,fn){signals.on(name,fn);return ()=>signals.off(name,fn)},agents:{list:()=>[]},
    webServer:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}},
    llm:{...directory,async *stream({signal}) {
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
  return {call,close,calls,fiber,routes,signals,entered:()=>entered.promise,events:routes.get('/api/lianxi/events').handler}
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

test('接通失败后仅同源所有者可读短码，状态与推送不发请求，重连成功清空',async t=>{
  const f=await fixture(t)
  const connect=()=>f.call('model-connect',{patch:{chatChannel:'custom',modelEnabled:true,
    chatApiEndpoint:custom.endpoint,chatModel:custom.model},apiKey:custom.apiKey})
  const waiting=f.entered()
  const pending=connect()
  const start=await Promise.race([waiting,pending])
  start.release(Response.json({error:'PRIVATE_FAILURE_BODY'},{status:429}))
  assert.equal((await pending).body.errorCode,'rate_limit')
  const member={principal:{kind:'member'}}
  const status=async (peer,headers={})=>{
    const path='/api/lianxi/status'
    const r=await invokeJson(f.routes.get(path),new Request('http://127.0.0.1'+path,{headers}),peer)
    assert.doesNotMatch(JSON.stringify(r.body),/PRIVATE_FAILURE_BODY|mock-key-do-not-return|37777/)
    return r.body.status.model
  }
  const firstFrame=(peer,headers={})=>{
    const frames=[]
    const req=Object.assign(new EventEmitter(),{method:'GET',headers})
    const res=Object.assign(new EventEmitter(),{writeHead(){},end(){},write(chunk){
      if (chunk.startsWith('data: ')) frames.push(JSON.parse(chunk.slice(6)).status.model)
    }})
    f.events(req,res,peer)
    req.emit('close')
    assert.equal(frames.length,1)
    return frames[0]
  }
  for (const [peer,headers,code] of [
    [TEST_OWNER,{},'rate_limit'],[member,{},undefined],[TEST_OWNER,{'sec-fetch-site':'cross-site'},undefined],
    [TEST_OWNER,{host:'panel.test',origin:'http://panel.test','sec-fetch-site':'same-origin'},'rate_limit'],
    [TEST_OWNER,{host:'panel.test',origin:'http://127.0.0.1'},undefined],
    [TEST_OWNER,{origin:'https://other.invalid'},undefined],[{...TEST_OWNER,principal:null},{},undefined],
  ]) {
    for (const m of [await status(peer,headers),firstFrame(peer,headers)]) {
      assert.equal(m.lastErrorCode,code)
      assert.ok(!m.lastError && !m.endpoint)
    }
  }
  assert.equal(f.calls.length,1)
  const next=f.entered()
  const retry=connect()
  const attempt=await Promise.race([next,retry])
  assert.equal((await status(TEST_OWNER)).lastErrorCode,undefined)
  attempt.release(Response.json({choices:[{message:{content:'正常'}}]}))
  assert.equal((await retry).body.connected,true)
  assert.equal(firstFrame(TEST_OWNER).lastErrorCode,undefined)
  assert.equal(f.calls.length,2)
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

test('没有面板订阅时零轮询，两个窗口共用采样，重连以当前值为准',t=>{
  t.mock.timers.enable({apis:['setInterval']})
  let reads=0, count=1, deliveries=0
  const bus=new EventEmitter()
  const watcher=new StatusWatcher({read:()=>{reads++;return {memory:count}},intervalMs:1000})
  const source={on(name,listener){bus.on(name,listener);return ()=>bus.off(name,listener)}}
  watcher.start(source)
  t.after(()=>watcher.stop())
  const minute=()=>t.mock.timers.tick(60_000)
  minute()
  bus.emit('window:message')
  watcher.sampleNow('config')
  assert.equal(reads,0)
  assert.equal(watcher.timer,null)
  const first=watcher.subscribe(()=>deliveries++)
  const second=watcher.subscribe(()=>deliveries++)
  assert.equal(reads,1)
  minute()
  assert.equal(reads,61)
  assert.equal(deliveries,0)
  count++
  bus.emit('experience:committed')
  assert.equal(deliveries,2)
  first()
  count++
  bus.emit('window:message')
  assert.equal(deliveries,3)
  second()
  const idle=reads
  assert.equal(watcher.lastPushed,null)
  assert.equal(watcher.timer,null)
  minute()
  count++
  bus.emit('experience:committed')
  assert.equal(reads,idle)
  const end=watcher.subscribe(()=>deliveries++)
  minute()
  assert.equal(deliveries,3)
  count++
  watcher.sampleNow()
  assert.equal(deliveries,4)
  end()
  watcher.stop()
  assert.equal(bus.eventNames().length,0)
})

test('事件流初写失败、连接失效、撤权与卸载均释放心跳和订阅',async t=>{
  const f=await fixture(t)
  let watcher
  const subscribe=StatusWatcher.prototype.subscribe
  t.mock.method(StatusWatcher.prototype,'subscribe',function(...args){
    watcher=this
    return subscribe.apply(this,args)
  })
  const ticks=new Set()
  const originalSet=globalThis.setInterval,originalClear=globalThis.clearInterval
  t.mock.method(globalThis,'setInterval',(fn,ms,...args)=>{
    const timer=originalSet(fn,ms,...args)
    if(ms===15000)ticks.add(timer)
    return timer
  })
  t.mock.method(globalThis,'clearInterval',timer=>{ticks.delete(timer);originalClear(timer)})
  const open=(failAt=Infinity)=>{
    let writes=0
    const peer=new AbortController()
    const req=Object.assign(new EventEmitter(),{method:'GET'})
    const res=Object.assign(new EventEmitter(),{
      writeHead(){},write(){if(++writes===failAt)throw Error('closed');return true},
      end(){this.writableEnded=true;this.emit('close')},
    })
    f.events(req,res,{...TEST_OWNER,signal:peer.signal})
    return {req,res,peer}
  }
  const a=open(),b=open()
  assert.equal(ticks.size,2)
  assert.equal(watcher.subscribers.size,2)
  a.req.emit('close')
  assert.equal(ticks.size,1)
  for(const n of [1,2])open(n)
  assert.equal(ticks.size,1)
  assert.equal(watcher.subscribers.size,1)
  b.peer.abort()
  assert.equal(watcher.subscribers.size,0)
  assert.equal(ticks.size,0)
  assert.equal(b.res.writableEnded,true)
  const dead=open(3)
  watcher.sampleNow('profiles')
  assert.equal(watcher.subscribers.size,0)
  assert.equal(ticks.size,0)
  assert.equal(dead.res.listenerCount('close'),0)
  const last=open()
  await f.close()
  assert.equal(ticks.size,0)
  assert.equal(watcher.subscribers.size,0)
  assert.equal(last.res.writableEnded,true)
})

test('预算写入核对读取版本，过期、额外字段与非所有者均不能动新预算',async t=>{
  const f=await fixture(t)
  const read=async()=>(await f.call('config')).body
  const before=await read()
  const update=(patch,configRevision,who)=>f.call('config',{patch,configRevision},who)
  const first=await update({dailyLimit:43},before.configRevision)
  assert.equal(first.status,200)
  const revision=first.body.configRevision
  for(const patch of [{bucketShares:{speak:.15}},{llmLimits:{sleep:11}},{dailyLimit:81},{willpowerLimit:4}]){
    const rejected=await update(patch,before.configRevision)
    assert.equal(rejected.status,409)
    assert.deepEqual(rejected.body,{ok:false,reason:'stale',configRevision:revision})
    assert.equal((await update(patch,revision,{principal:{kind:'member'}})).status,403)
  }
  assert.equal((await update({dailyLimit:88},String(revision))).status,409)
  assert.equal((await update({dailyLimit:45,workModeEnabled:true},revision)).status,400)
  assert.equal((await f.call('config',{patch:{dailyLimit:56},configRevision:revision,apiKey:'demo'})).status,400)
  assert.equal((await update({bucketShares:{muse:.45}},revision)).status,400)
  assert.deepEqual((await read()).config,first.body.config)
  assert.equal((await read()).configRevision,revision)
  const next=await update({bucketShares:{muse:.45,speak:.15}},revision)
  assert.equal(next.status,200)
  assert.deepEqual(next.body.config.bucketShares,{muse:.45,speak:.15,feel:.2,sleep:.2})
  const reset=await f.call('config',{patch:{dailyLimit:30}})
  assert.equal(reset.status,200,'旧版未传版本号仍可用')
})

test('两个窗口按相同版本同时提交预算，只接受一次',async t=>{
  const f=await fixture(t)
  const {configRevision}= (await f.call('config')).body
  const replies=await Promise.all([45,70].map(dailyLimit=>f.call('config',{configRevision,patch:{dailyLimit}})))
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,409])
  const saved=(await f.call('config')).body
  assert.equal(saved.configRevision,configRevision+1)
  assert.equal(saved.config.dailyLimit,replies.find(r=>r.status===200).body.config.dailyLimit)
})

async function openCatalog(t,selected) {
  const reads=[],frames=[]
  const f=await fixture(t,true,{
    listProviders:()=>Array.from({length:7},(_,i)=>({id:'p'+i,name:'P'+i,extra:'PRIVATE'})),
    listModels(id){const gate=Promise.withResolvers();reads.push({id,...gate});return gate.promise},
    listConfigurableProviders(){throw Error('the stream does not need full settings')},
  })
  if (selected) {
    const saved=await f.call('config',{patch:{chatChannel:'host',chatHostProvider:selected,chatModel:'fixture'}})
    assert.equal(saved.status,200)
  }
  const route=f.routes.get('/api/lianxi/models')
  const headers={accept:'text/event-stream',host:'localhost'}
  const request=new Request('http://localhost/api/lianxi/models',{headers})
  assert.equal((await invokeJson(route,request,{principal:{kind:'member'}})).status,403)
  assert.equal((await invokeJson(route,new Request(request,{headers:{...headers,origin:'https://unrelated.invalid'}}),TEST_OWNER)).status,403)
  assert.equal(reads.length,0)
  const peer=new AbortController()
  const res=Object.assign(new EventEmitter(),{
    writeHead(code,h){this.code=code;this.headers=h},
    write(s){frames.push(JSON.parse(s.slice(5)));return true},
    end(s){if(s)this.write(s);this.writableEnded=true;this.emit('close')},
  })
  route.handler({method:'GET',headers,url:'/api/lianxi/models'},res,{...TEST_OWNER,signal:peer.signal})
  assert.equal(res.code,200)
  assert.match(res.headers['content-type'],/^text\/event-stream/)
  assert.equal(frames[0].providers.length,7)
  assert.equal(frames[0].providers[6].provider,'p6')
  assert.doesNotMatch(JSON.stringify(frames),/PRIVATE/)
  assert.equal(reads.length,4)
  return {...f,peer,res,reads,frames}
}

test('先发本机渠道，快候选先到，慢查询、空列表和失败彼此独立',async t=>{
  const {reads,frames,res}=await openCatalog(t)
  const settle=()=>new Promise(resolve=>setImmediate(resolve))
  reads[2].resolve([{id:'quick',name:'立即',private:'PRIVATE'}])
  await settle()
  assert.deepEqual(frames[1],{type:'models',provider:'p2',models:[{id:'quick',name:'立即'}]})
  assert.equal(reads.length,5)
  reads[1].reject(Error('PRIVATE'))
  reads[3].resolve([])
  await settle()
  assert.equal(reads.length,7)
  assert.equal(frames.find(r=>r.provider==='p1').models,null)
  assert.deepEqual(frames.find(r=>r.provider==='p3').models,[])
  for(const r of reads.slice(4))r.resolve([{id:r.id}])
  await settle()
  assert.equal(frames.length,7)
  assert.ok(!res.writableEnded)
  reads[0].resolve([{id:'slow'}])
  await settle()
  assert.equal(frames.at(-1).reason,'complete')
  assert.equal(res.writableEnded,true)
  assert.equal(new Set(reads.map(r=>r.id)).size,7)
  assert.equal(reads.length,7)
  assert.doesNotMatch(JSON.stringify(frames),/PRIVATE/)
})

for(const reason of ['close','revoke','catalog','unload','deadline'])test('停止模型枚举后不再调度或写入 '+reason,async t=>{
  if(reason==='deadline')t.mock.timers.enable({apis:['setTimeout']})
  const f=await openCatalog(t)
  if(reason==='close'){f.res.destroyed=true;f.res.emit('close')}
  if(reason==='revoke')f.peer.abort()
  if(reason==='catalog')f.signals.emit('llm/adapters-updated')
  if(reason==='unload')await f.close()
  if(reason==='deadline')t.mock.timers.tick(15000)
  assert.ok(f.res.writableEnded||f.res.destroyed)
  for(const key of ['close','error','drain'])assert.equal(f.res.listenerCount(key),0)
  if(reason==='catalog')assert.equal(f.frames.at(-1).reason,'stale')
  if(reason==='deadline')assert.equal(f.frames.at(-1).reason,'partial')
  const count=f.frames.length
  for(const r of f.reads)r.resolve([{id:'LATE'}])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.reads.length,4)
  assert.equal(f.frames.length,count)
  assert.doesNotMatch(JSON.stringify(f.frames),/LATE/)
})

test('前四个渠道全部挂起时仍先查已选渠道，首帧顺序不变，保留四个并发上限',async t=>{
  const {reads,frames,res}=await openCatalog(t,'p6')
  assert.deepEqual(frames[0].providers.map(p=>p.provider),['p0','p1','p2','p3','p4','p5','p6'])
  assert.deepEqual(reads.map(r=>r.id),['p6','p0','p1','p2'])
  reads[0].resolve([{id:'selected'}])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(frames[1].provider,'p6')
  assert.equal(frames[1].models[0].id,'selected')
  assert.deepEqual(reads.slice(1).map(r=>r.id),['p0','p1','p2','p3'])
  res.emit('close')
  for (const r of reads.slice(1))r.resolve([])
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(reads.length,5)
})

test('独立私聊同时判读默认关闭，只有所有者可以明确更改',async t=>{
  const f=await fixture(t)
  const get=async()=>(await f.call('config')).body
  const set=(value,peer)=>f.call('config',{patch:{parallelJudgeEnabled:value}},peer)
  const first=await get()
  assert.equal(first.config.parallelJudgeEnabled,false)
  assert.equal((await set(true,{principal:{kind:'member'}})).status,403)
  assert.equal((await set('true')).status,400)
  assert.equal((await get()).configRevision,first.configRevision)
  const on=await set(true)
  assert.equal(on.status,200)
  assert.equal(on.body.config.parallelJudgeEnabled,true)
  assert.equal((await f.call('status')).body.status.config.parallelJudgeEnabled,true)
  assert.equal((await set(false)).body.config.parallelJudgeEnabled,false)
  assert.equal(f.calls.length,0)
})

test('引擎加载失败时状态接口只报短码，不发本机路径',async t=>{
  const root=mkdtempSync(join(tmpdir(),'lx-missing-')),routes=new Map(),effects=[]
  t.after(async()=>{for (const off of effects.reverse()) await off(); rmSync(root,{recursive:true,force:true})})
  await apply({
    effect(fn){const off=fn();if (typeof off==='function') effects.push(off)},
    webServer:{register(route){routes.set(route.path,route);return ()=>routes.delete(route.path)}},
  },{dataRoot:root,engineRoot:join(root,'not-present')})
  for (const peer of [TEST_OWNER,{principal:{kind:'member'}}]) {
    const path='/api/lianxi/status'
    const result=await invokeJson(routes.get(path),new Request('http://localhost'+path),peer)
    assert.deepEqual(result,{status:503,body:{ok:false,reason:'engine-unavailable'}})
  }
})
