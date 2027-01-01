import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {apply} from '../panel/src/index.js'
import {EngineHost} from '../panel/src/engine.js'
import {invokeJson,TEST_OWNER} from '../panel/test/mock-http.mjs'

const endpoint='https://images.example.invalid/v1'
const imageKey='synthetic-image-key'
async function fixture(t,respond,tools) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-image-list-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({embedMode:'off',modelEnabled:false,sleepEnabled:false,
    backupEnabled:false,speakEnabled:false,chatAutoConnect:false,imageApiEndpoint:endpoint,imageModel:'manual'}))
  const routes=new Map(),effects=[],calls=[]
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    calls.push({url,init})
    assert.equal(init.method,'GET')
    assert.equal(init.redirect,'error')
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+imageKey)
    assert.ok(!init.body)
    return respond(url,init)
  })
  await apply({
    tools,webServer:{register(r){routes.set(r.path,r);return ()=>routes.delete(r.path)}},
    effect(fn){const off=fn();if(off)effects.push(off)},on(){return ()=>{}},agents:{list:()=>[]},
  },{dataRoot})
  t.after(async()=>{for(const off of effects.reverse())await off();rmSync(dataRoot,{recursive:true,force:true})})
  function call(name,body,peer=TEST_OWNER,extra={}) {
    const path='/api/lianxi/'+name
    return invokeJson(routes.get(path),new Request('http://127.0.0.1'+path,body?{
      method:'POST',headers:{'content-type':'application/json',...extra},body:JSON.stringify(body)}:{}),peer)
  }
  const config=async()=>(await call('config')).body
  const key=async(name='image',value=imageKey)=>(await call('secret',{name,value})).body.configRevision
  return {call,config,key,calls}
}

test('目录只有 /v1 可用时提示一并保存。读取不改配置，不在错误路径上盲试付费请求',async t=>{
  const {config,call,key,calls}=await fixture(t,url=>url.endsWith('/v1/models')
    ? Response.json({data:[{id:'ink'}]}) : new Response(null,{status:404}))
  const base='https://images.example.invalid/gateway'
  await call('config',{patch:{imageApiEndpoint:base}})
  const configRevision=await key()
  const list=(await call('image-models',{configRevision})).body
  assert.equal(list.useV1,true)
  assert.deepEqual(list.models,[{id:'ink'}])
  assert.doesNotMatch(JSON.stringify(list),/images\.example|synthetic-image-key/)
  assert.equal((await config()).config.imageApiEndpoint,base)
  const patch={imageApiEndpoint:base+'/v1',imageModel:'ink'}
  const saved=await call('config',{configRevision,patch})
  assert.equal(saved.status,200)
  assert.equal(saved.body.config.imageApiEndpoint,patch.imageApiEndpoint)
  assert.equal(saved.body.config.imageModel,'ink')
  assert.equal((await call('config',{configRevision,patch})).status,409)
  const direct=await call('image-models',{configRevision:saved.body.configRevision})
  assert.equal(direct.body.ok,true)
  assert.notEqual(direct.body.useV1,true)
  assert.deepEqual(calls.map(c=>c.url),[base+'/models',base+'/v1/models',base+'/v1/models'])
})

test('新保存的绘图端点拒绝带参数、锚点和反斜线，保留原有服务及私有配置',async t=>{
  const {config,call,key,calls}=await fixture(t,()=>assert.fail('不探测'))
  const configRevision=await key()
  for (const tail of ['?token=synthetic-key','#fragment','\\path','?','#']) {
    const r=await call('config',{patch:{imageApiEndpoint:endpoint+tail},configRevision})
    assert.equal(r.status,400)
    assert.doesNotMatch(JSON.stringify(r.body),/synthetic-key|images\.example/)
    assert.equal((await config()).configRevision,configRevision)
  }
  assert.equal(calls.length,0)
})

test('配置齐全但没有注册表时，所有者可区分本地画笔、服务就绪和工具登记',async t=>{
  const {call,key}=await fixture(t,()=>assert.fail('不做探针'))
  await key()
  const image=(await call('status')).body.status.tools.image
  assert.equal(image.configured,true)
  assert.equal(image.registered,false)
  assert.equal(image.localRegistered,false)
  const guest=(await call('status',undefined,{principal:{kind:'member'}})).body.status.tools.image
  assert.deepEqual(Object.keys(guest).sort(),['configured','enabled'])
})

test('凭据保存后即注册，切换来源移除画图工具并保留原本的画笔',async t=>{
  const names=new Set()
  const {call,key}=await fixture(t,()=>assert.fail('不做探针'),{register({name}){
    names.add(name)
    return ()=>names.delete(name)
  }})
  const view=async()=>(await call('status')).body.status.tools.image
  assert.equal((await view()).registered,false)
  const configRevision=await key()
  assert.equal((await view()).registered,true)
  assert.ok(names.has('lianxi_paint'))
  assert.equal((await call('config',{configRevision,patch:{imageApiEndpoint:'https://other.invalid/v1'}})).status,200)
  assert.equal((await view()).registered,false)
  assert.equal((await view()).localRegistered,true)
  assert.equal(names.has('lianxi_paint'),false)
  assert.ok(names.has('lianxi_draw'))
})

test('画图目录只从当前已保存地址拉取，使用绘图凭据，不改模型、不生图',async t=>{
  const {config,call,key,calls}=await fixture(t,()=>Response.json({data:[{id:'art-one',name:'画笔',extra:'private'},
    {id:'art-one'},'art-two','', 'x'.repeat(101),'bad\nid']}))
  const mainRevision=await key('main','test-chat-only')
  assert.equal((await call('image-models',{configRevision:mainRevision})).body.errorCode,'missing_credential')
  const configRevision=await key()
  const body={configRevision}
  assert.equal((await call('image-models',body,{principal:{kind:'member'}})).status,403)
  assert.equal((await call('image-models',body,TEST_OWNER,{origin:'https://outside.invalid'})).status,403)
  assert.equal((await call('image-models',{...body,endpoint:'https://other.invalid'})).status,400)
  assert.equal((await call('image-models',{...body,apiKey:'test-value'})).status,400)
  assert.equal((await call('image-models',{})).status,400)
  assert.equal((await call('image-models',{configRevision:mainRevision})).status,409)
  assert.equal(calls.length,0)
  const result=await call('image-models',body)
  assert.equal(result.status,200)
  assert.equal(result.body.configRevision,configRevision)
  assert.deepEqual(result.body.models.map(m=>m.id),['art-one','art-two'])
  assert.doesNotMatch(JSON.stringify(result.body),/test-chat-only|synthetic-image-key|private|images\.example/)
  assert.deepEqual(calls.map(c=>c.url),[endpoint+'/models'])
  assert.equal((await config()).config.imageModel,'manual')
  const edited=await call('config',{patch:{imageModel:'art-one'},configRevision})
  assert.equal(edited.body.config.imageModel,'art-one')
  assert.equal((await call('config',{patch:{imageModel:'stale'},configRevision})).status,409)
  const changed=await call('config',{patch:{imageApiEndpoint:'https://replacement.invalid/v1'}})
  const blocked=await call('image-models',{configRevision:changed.body.configRevision})
  assert.equal(blocked.body.errorCode,'missing_credential')
  assert.equal(calls.length,1)
})

test('切换服务会中止目录；迟到响应与同批重按都不产生新请求',async t=>{
  const started=Promise.withResolvers(),late=Promise.withResolvers()
  const {call,key,calls}=await fixture(t,(_,init)=>{started.resolve(init.signal);return late.promise})
  const input={configRevision:await key()}
  const pending=call('image-models',input)
  const signal=await Promise.race([started.promise,pending])
  assert.ok(signal instanceof AbortSignal)
  assert.equal((await call('image-models',input)).body.reason,'busy')
  await call('config',{patch:{imageApiEndpoint:'https://different.invalid'}})
  assert.equal(signal.aborted,true)
  late.resolve(new Response(null,{status:404}))
  const result=await pending
  assert.ok(!result.body.ok && !result.body.models)
  assert.equal(calls.length,1)
})

test('兼容完整绘图地址和根地址，拒绝错误来源、重定向、密钥回显和异常目录',async()=>{
  const calls=[]
  let reply
  const host=new EngineHost({fetchFn:async url=>{calls.push(url);return reply()}})
  const config={imageProtocol:'openai',imageApiEndpoint:endpoint+'/images/generations/'}
  host.brain={config,secretFor:name=>{assert.equal(name,'image');return imageKey}}
  reply=()=>Response.json({models:[{id:'cloud-only'}]})
  assert.equal((await host.fetchImageModels()).models[0].id,'cloud-only')
  assert.equal(calls[0],endpoint+'/models')
  config.imageApiEndpoint='https://images.example.invalid'
  reply=()=>calls.length===2?new Response(null,{status:404}):Response.json({data:['art']})
  assert.equal((await host.fetchImageModels()).models[0].id,'art')
  assert.deepEqual(calls.slice(1),[config.imageApiEndpoint+'/models',endpoint+'/models'])
  for (const value of [{data:[{id:imageKey}]},{data:[{id:'art',name:imageKey}]},{data:[]},{error:{message:imageKey}}]) {
    reply=()=>Response.json(value)
    const response=await host.fetchImageModels()
    assert.equal(response.ok,false)
    assert.ok(!JSON.stringify(response).includes(imageKey))
  }
  reply=()=>new Response(null,{status:302,headers:{location:'https://another.invalid'}})
  assert.equal((await host.fetchImageModels()).ok,false)
  const before=calls.length
  const credentials=new URL('https://demo.invalid')
  credentials.username='fixture'
  for(const url of ['',credentials.href,'https://demo.invalid?token=sample','https://demo.invalid#anything']) {
    config.imageApiEndpoint=url
    assert.equal((await host.fetchImageModels()).ok,false)
  }
  assert.equal(calls.length,before)
})

test('通义万相按图片生成能力查询，分页只用保存的服务和固定路径',async()=>{
  const base='https://workspace.example.invalid'
  for (const path of ['', '/api/v1/', '/api/v1/services/aigc/text2image/image-synthesis']) {
    let pages=0
    const h=new EngineHost({fetchFn:async (url,init)=>{
      const u=new URL(url)
      assert.equal(u.origin,base)
      assert.equal(u.pathname,'/api/v1/models')
      assert.equal(u.searchParams.get('capabilities'),'IG')
      assert.equal(+u.searchParams.get('page_no'),++pages)
      assert.equal(init.method,'GET')
      assert.equal(init.redirect,'error')
      return Response.json({output:{page_no:pages,page_size:1,total:2,models:[{model:'paint-'+pages,name:'画笔'}]}})
    }})
    h.brain={config:{imageApiEndpoint:base+path,imageProtocol:'dashscope'},secretFor:()=>imageKey}
    const result=await h.fetchImageModels()
    assert.equal(result.ok,true)
    assert.deepEqual(result.models.map(x=>x.id),['paint-1','paint-2'])
    assert.equal(pages,2)
  }
})

test('百炼不把展示名当做模型 ID，不允许错误页码和响应中夹带的密钥',async()=>{
  for (const output of [{models:[{name:'示例名称'}]},{models:[{model:'ink'}],page_no:2},
    {models:[{model:'ink',name:imageKey}]}]) {
    const host=new EngineHost({fetchFn:async()=>Response.json({output})})
    host.brain={config:{imageProtocol:'dashscope',imageApiEndpoint:''},secretFor:()=>imageKey}
    const result=await host.fetchImageModels()
    assert.equal(result.errorCode,'bad_response')
    assert.ok(!JSON.stringify(result).includes(imageKey))
  }
})

test('撤权中止模型目录，返回的原始异常与下一页都不能泄漏',async t=>{
  const started=Promise.withResolvers(),owner=new AbortController()
  const {call,key,calls}=await fixture(t,(_,init)=>{
    started.resolve(init.signal)
    return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Error('PRIVATE_UPSTREAM'))))
  })
  const request=call('image-models',{configRevision:await key()},{...TEST_OWNER,signal:owner.signal})
  const signal=await Promise.race([started.promise,request])
  assert.ok(signal instanceof AbortSignal)
  owner.abort()
  const result=await request
  assert.equal(result.status,403)
  assert.equal(signal.aborted,true)
  assert.doesNotMatch(JSON.stringify(result.body),/PRIVATE|synthetic-image-key/)
  assert.equal(calls.length,1)
})

test('服务未响应时按目录时限退出，未保存地址不能偷用默认对话网关',async()=>{
  let count=0
  const host=new EngineHost({fetchFn:async()=>{count++;return new Promise(()=>{})}})
  const config={imageProtocol:'openai',imageApiEndpoint:''}
  host.brain={config,secretFor:()=>imageKey}
  assert.equal((await host.fetchImageModels()).errorCode,'invalid_request')
  assert.equal(count,0)
  config.imageApiEndpoint=endpoint
  assert.equal((await host.fetchImageModels({timeoutMs:25})).errorCode,'timeout')
  assert.equal(count,1)
})
