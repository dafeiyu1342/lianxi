import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EngineHost} from '../panel/src/engine.js'
import {DEFAULT_CHAT_ENDPOINT} from '../engine/src/core/chat.js'
import {openStore,getMeta} from '../engine/src/core/store.js'
import {setSecret} from '../engine/src/core/credentials.js'

const a='https://alpha.invalid/v1', b='https://beta.invalid/v1'
const token='first-fixture-only', second='second-fixture-only'
const none={configured:false,masked:null}
async function fixture(t,config={},legacy){
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-origin-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({chatApiEndpoint:a,chatModel:'fixture',modelEnabled:true,
    chatAutoConnect:false,sleepEnabled:false,museEnabled:false,backupEnabled:false,speakEnabled:false,embedMode:'off',...config}))
  if(legacy){
    const store=openStore(dataRoot)
    setSecret(store,'main',legacy,{encrypt:false})
    store.close()
  }
  const calls=[]
  let h=new EngineHost({dataRoot,fetchFn:async(url,init)=>{
    calls.push({url,headers:new Headers(init.headers)})
    if(url.endsWith('/embeddings')) return Response.json({data:[{embedding:[.6,.8]}]})
    return Response.json(url.endsWith('/models')?{data:[{id:'fixture'}]}:{choices:[{message:{content:'ok'}}]})
  }})
  t.after(()=>{h.stop();rmSync(dataRoot,{recursive:true,force:true})})
  await h.start()
  assert.equal(h.error,null)
  return {h,calls,async restart(){
    h.stop()
    h=new EngineHost({dataRoot,fetchFn:h.fetchFn})
    await h.start()
    return h
  }}
}

test('首次打开旧库后只沿用原始同源密钥，改址、重启、切回和同源路径都按绑定判断',async t=>{
  let {h,calls,restart}=await fixture(t,{},token)
  const same='https://ALPHA.invalid:443/v2'
  assert.ok((await h.testModelCall({endpoint:same,model:'fixture'})).ok)
  assert.equal(calls.at(-1).headers.get('authorization'),'Bearer '+token)
  assert.equal((await h.testModelCall({endpoint:b,model:'fixture'})).ok,false)
  assert.equal(calls.length,1)
  await h.fetchModelsFromEndpoint({endpoint:b})
  assert.ok(calls.slice(1).every(c=>!c.headers.has('authorization')))
  h.saveConfig({chatApiEndpoint:b})
  assert.deepEqual(h.namedSecretState('main'),{...none,mismatch:true})
  assert.equal((await h.connectModel()).ok,false)
  h=await restart()
  assert.equal((await h.connectModel()).ok,false)
  assert.deepEqual(h.namedSecretState('main'),{...none,mismatch:true})
  h.saveConfig({chatApiEndpoint:same})
  assert.ok((await h.connectModel()).ok)
  assert.equal(calls.at(-1).headers.get('authorization'),'Bearer '+token)
  assert.equal(h.brain.mainKeyFor('http://alpha.invalid'),null)
  assert.equal(h.brain.mainKeyFor('https://alpha.invalid:8080'),null)
})

test('旧 host 没有主密钥归属记录时，即使残留自定义地址也不能自动配对',async t=>{
  for(const ep of ['',a]){
    const {h}=await fixture(t,{chatChannel:'host',chatHostProvider:'fake',chatApiEndpoint:ep},token)
    assert.equal(h.brain.mainKeyFor(DEFAULT_CHAT_ENDPOINT),null)
    h.saveConfig({chatChannel:'custom'})
    assert.deepEqual(h.namedSecretState('main'),{...none,mismatch:true})
    assert.equal((await h.connectModel()).ok,false)
  }
})

test('空地址等价内置服务。伪造地址、异常 URL 和携带口令的地址不能取得凭据',async t=>{
  const {secretOrigin}=await import('../engine/src/core/secret-origin.js')
  const {h}=await fixture(t,{chatApiEndpoint:''},token)
  const origin=new URL(DEFAULT_CHAT_ENDPOINT).origin
  for(const ep of ['',undefined,null,'  ',origin+'/other'])assert.equal(secretOrigin(ep,DEFAULT_CHAT_ENDPOINT),origin)
  for(const ep of [false,42,{},'file:///file','//host','http://','https://qa:pw@example.invalid','https://@alpha.invalid','https://a\\b','https://a\nb','http:///alpha.invalid'])assert.equal(secretOrigin(ep,DEFAULT_CHAT_ENDPOINT),null)
  assert.equal(h.brain.mainKeyFor(origin+'/other'),token)
  assert.equal(h.brain.mainKeyFor(b),null)
})

test('自带鉴权和本机免密不占用或泄漏其他渠道的密钥',async t=>{
  const {h,calls}=await fixture(t,{},token)
  for(const [name,endpoint] of [['Authorization',b],['X-API-KEY',b],['api-key',b],[null,'http://127.0.0.1:17777/v1']]){
    const headers=name?{[name]:second}:{}
    assert.ok((await h.testModelCall({endpoint,headers,model:'fixture'})).ok)
    h.saveConfig({chatApiEndpoint:endpoint,chatHeaders:headers})
    assert.ok((await h.connectModel()).ok)
    for(const c of calls.splice(0)){
      assert.equal(c.headers.get('authorization'),name==='Authorization'?second:null)
      if(name)assert.equal(c.headers.get(name),second)
    }
    assert.equal(h.brain.mainKeyFor(a),token)
  }
  const clean=await fixture(t,{chatApiEndpoint:b,chatHeaders:{'X-Api-Key':second}})
  assert.ok((await clean.h.connectModel()).ok)
  assert.deepEqual(clean.h.namedSecretState('main'),none)
  assert.equal(getMeta(clean.h.brain.store,'secret:main'),null)
})

test('改主密钥只有成功落库才失效，延期提交可整体回滚，正在运行的旧请求取消',async t=>{
  const {h}=await fixture(t,{},token)
  const {store,model,llm}=h.brain
  assert.ok((await h.connectModel()).ok)
  const ctrl=model.signal
  store.exec("CREATE TEMP TRIGGER deny_scope BEFORE UPDATE ON meta WHEN NEW.key='secret-origin:main' BEGIN SELECT RAISE(ABORT,'denied'); END")
  assert.throws(()=>h.writeNamedSecret('main',second,{endpoint:b}))
  assert.equal(h.brain.mainKeyFor(a),token)
  assert.equal(ctrl.aborted,false)
  store.exec('DROP TRIGGER deny_scope; BEGIN IMMEDIATE')
  h.brain.saveSecret('main',second,{endpoint:b,deferDisconnect:true})
  assert.equal(h.brain.mainKeyFor(b),second)
  store.exec('ROLLBACK')
  assert.equal(h.brain.mainKeyFor(a),token)
  assert.equal(model.connected(),true)
  const pending=Promise.withResolvers(),started=Promise.withResolvers()
  h.fetchFn=async(_,opts)=>{started.resolve(opts.signal);return pending.promise}
  const reply=llm.call('合成材料')
  const signal=await started.promise
  h.writeNamedSecret('main',second)
  assert.equal(signal.aborted,true)
  assert.equal(ctrl.aborted,true)
  assert.equal(model.connected(),false)
  pending.resolve(Response.json({choices:[{message:{content:'late'}}]}))
  assert.equal((await reply).errorCode,'aborted')
})


test('损坏、缺失、缺字段或非法旧配置不能绑定默认地址，显式空串与已保存同源地址仍可用',async t=>{
  const cases=[
    [null,null],['{broken',null],['{}',null],['[]',null],
    [{chatChannel:'custom'},null],[{chatApiEndpoint:null},null],
    [{chatApiEndpoint:'https://user:pass@example.invalid/v1'},null],
    [{chatApiEndpoint:a+'?token=synthetic'},null],[{chatApiEndpoint:a+'#target'},null],
    [{chatApiEndpoint:'ftp://alpha.invalid'},null],
    [{chatApiEndpoint:a,chatChannel:'host'},null],
    [{chatApiEndpoint:''},new URL(DEFAULT_CHAT_ENDPOINT).origin],
    [{chatApiEndpoint:DEFAULT_CHAT_ENDPOINT},new URL(DEFAULT_CHAT_ENDPOINT).origin],
    [{chatApiEndpoint:a},new URL(a).origin],
    [{chatApiEndpoint:a,chatChannel:'custom'},new URL(a).origin],
  ]
  for(const [source,expected] of cases){
    const dataRoot=mkdtempSync(join(tmpdir(),'lx-upgrade-'))
    let h
    try{
      const store=openStore(dataRoot)
      setSecret(store,'main',token,{encrypt:false})
      store.close()
      const cfg=join(dataRoot,'config.json')
      if (source!==null) writeFileSync(cfg,typeof source==='string'?source:JSON.stringify(source))
      const open=async()=>{
        h=new EngineHost({dataRoot,fetchFn:async()=>{assert.fail('迁移不应请求外部服务')}})
        await h.start()
        assert.equal(h.error,null)
      }
      await open()
      assert.equal(getMeta(h.brain.store,'secret-origin:main'),expected??'')
      for(const url of [a,DEFAULT_CHAT_ENDPOINT,b]){
        assert.equal(!!h.brain.mainKeyFor(url),!!expected&&new URL(url).origin===expected)
      }
      h.stop()
      writeFileSync(cfg,JSON.stringify({chatApiEndpoint:b,chatChannel:'custom'}))
      await open()
      assert.equal(h.brain.mainKeyFor(b),null)
      assert.deepEqual(h.namedSecretState('main'),{...none,mismatch:true})
    } finally{h?.stop();rmSync(dataRoot,{recursive:true,force:true})}
  }
})

test('已绑定的主钥切换到宿主渠道再重启仍保留原归属，切回同源才能用',async t=>{
  const {h,restart}=await fixture(t)
  h.writeNamedSecret('main',token)
  h.saveConfig({chatChannel:'host',chatHostProvider:'offline',chatApiEndpoint:b})
  const next=await restart()
  assert.equal(next.brain.mainKeyFor(a),token)
  assert.equal(next.brain.mainKeyFor(b),null)
  next.saveConfig({chatChannel:'custom',chatApiEndpoint:a})
  assert.equal((await next.connectModel()).ok,true)
})

test('切换网关时不继承自定义认证头，同源路径保留，原配置中的密钥不进新请求', async t=>{
  const {h,calls}=await fixture(t,{chatHeaders:{'X-Api-Key':token}})
  const save=patch=>h.saveConfig(patch,{actor:'owner'})
  save({chatApiEndpoint:'https://ALPHA.invalid:443/v2'})
  assert.equal((await h.connectModel()).ok,true)
  assert.equal(calls.at(-1).headers.get('x-api-key'),token)
  save({chatApiEndpoint:b})
  assert.equal((await h.connectModel()).ok,false)
  assert.equal(calls.length,1)
  save({chatHeaders:{'X-Api-Key':second}})
  assert.equal((await h.connectModel()).ok,true)
  assert.equal(calls.at(-1).headers.get('x-api-key'),second)
})

test('保存新配置和新密钥只有一次提交，密钥写失败时旧连接与旧配置可用',async t=>{
  const {h,calls,restart}=await fixture(t,{},token)
  assert.equal((await h.connectModel()).ok,true)
  const revision=h.configRevision
  const {store}=h.brain
  const count=()=>store.prepare('SELECT count(*) AS n FROM audit_log').get().n
  const before=count()
  store.exec("CREATE TRIGGER refuse_key BEFORE INSERT ON meta WHEN NEW.key='secret-origin:main' BEGIN SELECT RAISE(ABORT,'failed'); END")
  assert.throws(()=>h.saveConfig({chatApiEndpoint:b},{actor:'owner',apiKey:second}),/write-secret-failed/)
  assert.equal(h.configRevision,revision)
  assert.equal(h.brain.model.connected(),true)
  assert.equal(h.brain.config.chatApiEndpoint,a)
  assert.equal(h.brain.mainKeyFor(a),token)
  assert.equal(h.brain.mainKeyFor(b),null)
  assert.equal(count(),before)
  assert.equal(calls.length,1)
  store.exec('DROP TRIGGER refuse_key')
  store.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE test_parent(id INTEGER PRIMARY KEY);
    CREATE TABLE test_child(id INTEGER REFERENCES test_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER refuse_commit AFTER INSERT ON audit_log WHEN NEW.op='config_change'
      BEGIN INSERT INTO test_child VALUES (2); END`)
  const old=h.brain.model.signal
  assert.throws(()=>h.saveConfig({chatApiEndpoint:b},{actor:'owner',apiKey:second}),/config-save-failed/)
  assert.equal(old.aborted,false)
  assert.equal(h.brain.model.connected(),true)
  assert.equal(h.brain.mainKeyFor(a),token)
  assert.equal(count(),before)
  assert.equal(h.configRevision,revision)
  const again=await restart()
  assert.equal(again.brain.config.chatApiEndpoint,a)
  const restartedRevision=again.configRevision
  assert.notEqual(restartedRevision,revision)
  again.brain.store.exec('DROP TRIGGER refuse_commit')
  again.saveConfig({chatApiEndpoint:b},{actor:'owner',apiKey:second})
  assert.equal(again.brain.mainKeyFor(b),second)
  assert.equal(again.brain.mainKeyFor(a),null)
  assert.equal(again.configRevision,restartedRevision+1)
  assert.equal((await again.connectModel()).ok,true)
  assert.equal(calls.at(-1).headers.get('authorization'),'Bearer '+second)
})

test('云端嵌入不会把新密钥带回旧地址，旧服务的凭据也不能测试新地址',async t=>{
  const {h,calls}=await fixture(t,{embedMode:'cloud',embedApiEndpoint:a,embedModel:'vectors'})
  h.writeNamedSecret('embed',token)
  assert.equal((await h.testEmbedCall({endpoint:b,model:'vectors'})).ok,false)
  assert.equal(calls.length,0)
  const old=h.brain.embedder
  assert.equal((await h.testEmbedCall({endpoint:a,model:'vectors'})).ok,true)
  assert.equal(calls[0].headers.get('authorization'),'Bearer '+token)
  h.saveConfig({embedApiEndpoint:b},{actor:'owner'})
  assert.deepEqual(h.namedSecretState('embed'),{...none,mismatch:true})
  assert.equal(h.brain.status().embed.cloud.configured,false)
  h.writeNamedSecret('embed',second)
  assert.equal(await old.embed(['原服务的测试']),null)
  assert.equal(calls.length,1)
  assert.deepEqual(await h.brain.embedder.embed(['新服务的测试']),[[.6,.8]])
  assert.equal(calls[1].url,b+'/embeddings')
  assert.equal(calls[1].headers.get('authorization'),'Bearer '+second)
})

test('搜索密钥只供原地址使用，改址未重新认证时不把查询转交给其他服务',async t=>{
  const {h,restart}=await fixture(t,{searchProvider:'tavily',searchApiEndpoint:a})
  const requested=[]
  const fetchFn=async(url,init)=>{
    requested.push({url,init})
    return Response.json({results:[{title:'ok',url:'https://example.invalid/doc',content:'fixture'}]})
  }
  h.writeNamedSecret('search',token)
  h.saveConfig({searchApiEndpoint:b},{actor:'owner'})
  assert.equal(h.brain.status().tools.search.configured,false)
  assert.deepEqual(h.namedSecretState('search'),{...none,mismatch:true})
  const stopped=await h.brain.search('测试',{fetchFn})
  assert.equal(stopped.reached,false)
  assert.equal(requested.length,0)
  const again=await restart()
  assert.deepEqual(again.namedSecretState('search'),{...none,mismatch:true})
  again.saveConfig({searchApiEndpoint:a},{actor:'owner'})
  assert.equal((await again.brain.search('测试',{fetchFn})).reached,true)
  assert.equal(requested.length,1)
  assert.equal(requested[0].url,a)
  assert.equal(requested[0].init.redirect,'error')
  assert.equal(requested[0].init.headers.authorization,'Bearer '+token)
})

test('先存空地址的画图和嵌入密钥，只能由所有者第一次明确设置地址后绑定',async t=>{
  const {h,restart}=await fixture(t,{imageEnabled:true,imageProtocol:'openai',imageModel:'fixture',imageApiEndpoint:'',embedApiEndpoint:''})
  h.writeNamedSecret('image',token)
  h.writeNamedSecret('embed',second)
  assert.equal(h.brain.status().tools.image.configured,false)
  assert.equal((await h.testEmbedCall({endpoint:b,model:'vectors'})).ok,false)
  const again=await restart()
  assert.equal(again.namedSecretState('image').configured,true)
  const save=patch=>again.saveConfig(patch,{actor:'owner'})
  save({imageApiEndpoint:a,embedApiEndpoint:a})
  assert.equal(again.brain.status().tools.image.configured,true)
  assert.equal(again.namedSecretState('embed').configured,true)
  save({imageApiEndpoint:b,embedApiEndpoint:b})
  for(const name of ['image','embed'])assert.deepEqual(again.namedSecretState(name),{...none,mismatch:true})
  assert.equal(again.brain.status().tools.image.configured,false)
  save({imageApiEndpoint:'',imageProtocol:'dashscope'})
  assert.equal(again.brain.status().tools.image.configured,false)
  again.writeNamedSecret('image',second)
  assert.equal(again.brain.status().tools.image.configured,true)
  save({imageApiEndpoint:'https://dashscope.aliyuncs.com/v1'})
  assert.equal(again.brain.status().tools.image.configured,true)
  save({imageApiEndpoint:a})
  assert.equal(again.brain.status().tools.image.configured,false)
})

test('旧库三个辅助服务仅按各自可确认的原地址迁移，重启不把配对改给新地址',async t=>{
  for(const source of [null,'broken',{}, {imageApiEndpoint:a,embedApiEndpoint:a,searchApiEndpoint:''}]){
    const dataRoot=mkdtempSync(join(tmpdir(),'lx-upgrade-'))
    const file=join(dataRoot,'config.json')
    t.after(()=>rmSync(dataRoot,{recursive:true,force:true}))
    if(source!==null)writeFileSync(file,typeof source==='string'?source:JSON.stringify(source))
    const names=['image','embed','search']
    const store=openStore(dataRoot)
    for(const name of names)setSecret(store,name,token+'-'+name,{encrypt:false})
    store.close()
    for(const first of [true,false]){
      const h=new EngineHost({dataRoot})
      await h.start()
      try {
        assert.equal(h.error,null)
        for(const name of names){
          const matched=first && source?.[name+'ApiEndpoint']!==undefined
          assert.equal(h.namedSecretState(name).configured,matched)
          assert.equal(h.brain.secretFor(name),matched ? token+'-'+name : null)
        }
      } finally { h.stop() }
      if(first)writeFileSync(file,JSON.stringify({imageApiEndpoint:b,embedApiEndpoint:b,searchApiEndpoint:b}))
    }
  }
})

test('运行中只写原始密钥不能代替所有者配对，确认后才能连通',async t=>{
  const {h,calls}=await fixture(t)
  setSecret(h.brain.store,'main',token,{dataRoot:h.dataRoot})
  assert.deepEqual(h.namedSecretState('main'),{...none,mismatch:true})
  assert.equal((await h.connectModel()).ok,false)
  assert.equal(calls.length,0)
  h.writeNamedSecret('main',token)
  assert.equal((await h.connectModel()).ok,true)
  assert.equal(calls[0].headers.get('authorization'),'Bearer '+token)
})

test('密钥写入被静默忽略时不把旧值与新服务配对，原连接和配置保持有效',async t=>{
  const {h,calls}=await fixture(t,{},token)
  const revision=h.configRevision
  const {store,model}=h.brain
  assert.ok((await h.connectModel()).ok)
  const signal=model.signal
  store.exec("CREATE TRIGGER skip_key BEFORE INSERT ON meta WHEN NEW.key='secret:main' BEGIN SELECT RAISE(IGNORE); END")
  assert.throws(()=>h.saveConfig({chatApiEndpoint:b},{actor:'owner',apiKey:second}),/write-secret-failed/)
  assert.equal(model.connected(),true)
  assert.equal(signal.aborted,false)
  assert.equal(h.brain.mainKeyFor(b),null)
  assert.equal(h.brain.mainKeyFor(a),token)
  assert.equal(h.brain.config.chatApiEndpoint,a)
  assert.equal(h.configRevision,revision)
  assert.equal(calls.length,1)
})

test('未能登记旧密钥来源时停止启动，空地址的首次配对也要核实落库',async t=>{
  const {ensureSecretOrigin}=await import('../engine/src/core/secret-origin.js')
  const {h}=await fixture(t,{embedApiEndpoint:''})
  const {store}=h.brain
  setSecret(store,'search',token,{dataRoot:h.dataRoot})
  store.exec("CREATE TRIGGER skip_legacy BEFORE INSERT ON meta WHEN NEW.key='secret-origin:search' BEGIN SELECT RAISE(IGNORE); END")
  assert.throws(()=>ensureSecretOrigin(store,'search',null),/secret-save-failed/)
  assert.equal(getMeta(store,'secret-origin:search'),null)
  store.exec('DROP TRIGGER skip_legacy')
  ensureSecretOrigin(store,'search',null)
  assert.equal(getMeta(store,'secret-origin:search'),'')
  h.writeNamedSecret('embed',second)
  store.exec("CREATE TRIGGER skip_pending BEFORE UPDATE ON meta WHEN NEW.key='secret-origin:embed' BEGIN SELECT RAISE(IGNORE); END")
  assert.throws(()=>h.saveConfig({embedApiEndpoint:b},{actor:'owner'}),/config-save-failed/)
  assert.equal(h.brain.config.embedApiEndpoint,'')
  assert.equal(getMeta(store,'secret-origin:embed'),'pending')
  assert.equal(h.brain.secretFor('embed',b),null)
})

test('关闭并行立即取消提前判读，不打断前窗或重连；马上重开不追认旧回执',async t=>{
  const {h}=await fixture(t,{parallelJudgeEnabled:true,modelJudgeEnabled:true,feelEnabled:true},token)
  assert.ok((await h.connectModel()).connected)
  const {brain}=h
  const original=brain.model.signal
  const jobs=[]
  h.fetchFn=async (_,init)=>{
    const response=Promise.withResolvers()
    jobs.push({signal:init.signal,finish:()=>response.resolve(Response.json({choices:[{message:{
      content:JSON.stringify({feelings:{喜:.6},userFeels:{喜:.3},about:'合成材料'})},finish_reason:'stop'}]}))})
    return response.promise
  }
  const send=windowId=>brain.receive({windowId,eventId:'inbox',payload:'普通输入'})
  const first=send('first'),other=send('other')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(jobs.length,2)
  h.saveConfig({parallelJudgeEnabled:false},{actor:'owner'})
  const stopped=jobs.map(job=>job.signal.aborted)
  h.saveConfig({parallelJudgeEnabled:true},{actor:'owner'})
  for(const job of jobs)job.finish()
  const receipts=await Promise.all([first,other])
  assert.deepEqual(stopped,[false,true])
  assert.equal(brain.model.signal,original)
  assert.equal(brain.model.connected(),true)
  assert.deepEqual(receipts.map(x=>x.revision),[1,2])
  assert.equal(jobs.length,2)
  assert.equal(brain.llm.usage().used,2)
  assert.equal(brain.status().model.judge,1)
})
