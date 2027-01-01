import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../engine/src/core/brain.js'
import * as configModule from '../engine/src/core/config.js'
import {EngineHost} from '../panel/src/engine.js'
import * as route from '../engine/src/core/nerve-route.js'
import {createNerve} from '../panel/src/nerve.js'
import {registerPaint} from '../panel/src/paint.js'
import {registerJot} from '../panel/src/jot.js'
import {RENDER_LIMIT_MS} from '../engine/src/artist/paint.js'

const png=readFileSync(new URL('../assets/icon-180.png',import.meta.url))
const image=()=>Response.json({data:[{b64_json:png.toString('base64')}]})
const idea={title:'岸边',prompt:'细雨落在荷叶上，一只白鹭站在浅滩，青绿水彩。',size:'1536x1024'}
const sid='web:artist-fixture'
const local={title:'水上',description:'小船停在月色里。',palette:'jade',paper:'square',layers:[{brush:'boat',x:50,y:60,size:8}]}

function fixture(t,respond=image,options={}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-direct-'))
  let at=Date.UTC(2026,8,1,12)
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    imageEnabled:true,imageApiEndpoint:'https://art.example.com/v1',imageModel:'test-canvas',
    modelEnabled:false,speakEnabled:false,backupEnabled:false,sleepEnabled:false,embedMode:'off',timezone:'UTC',
    privateSessionGroups:[[sid,'web:other']],...options,
  }))
  const calls=[]
  const open=()=>createBrain({dataRoot,now:()=>at,paintFetch(url,init){
    calls.push({url,method:init.method,body:init.method==='GET'?undefined:JSON.parse(init.body),signal:init.signal})
    return respond(url,init)
  },chatFetch:()=>assert.fail('unexpected text model request')})
  let brain=open()
  brain.saveSecret('image','synthetic-service-only')
  const close=()=>{brain.studio.close();brain.store.close()}
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true})})
  const tool=registerPaint({tools:{register:t=>t}},brain)
  const receive=(payload='帮我画一只白鹭',extra={})=>brain.receive({windowId:sid,eventId:randomUUID(),payload,...extra})
  const ask=(args=idea,id=sid,signal)=>tool.execute(args,{agent:{session:{id}},signal})
  const run=(action,data={})=>brain.studio.run({action,...data})
  return {get brain(){return brain},open,calls,tool,receive,ask,run,dataRoot,
    restart(){close();brain=open()},advance:minutes=>{at+=minutes*60000}}
}

test('私聊直接创作一幅签名服务作品，回执只在保存后返回，旧画稿原样保留',async t=>{
  const f=fixture(t)
  assert.equal(f.tool.name,'lianxi_paint')
  assert.equal(f.tool.parameters.additionalProperties,false)
  assert.equal(await f.ask(),'Unavailable')
  await f.receive()
  assert.equal(f.brain.jotIdea(sid,{kind:'draft',text:'草稿不提交'}),'saved')
  const response=await f.ask()
  assert.match(response,/saved/i)
  assert.doesNotMatch(response,/web:|https?:|synthetic|p[0-9]|草稿不提交|白鹭/u)
  assert.equal(f.calls.length,1)
  assert.deepEqual(f.calls[0].body,{model:'test-canvas',prompt:idea.prompt,size:idea.size,n:1})
  assert.equal(f.run('notes.list').total,1)
  assert.equal(f.run('drafts.list').total,1)
  assert.equal(f.run('drafts.list').latest.state,'succeeded')
  assert.equal(f.run('drafts.list').latest.draftId,null)
  assert.equal(f.run('materials.list').total,0)
  assert.match(await f.ask(),/already/i)
  assert.equal(await f.brain.drawOwn(sid,local),'limit')
  f.brain.endTurn(sid)
  const art=f.run('paintings.list').items[0]
  assert.equal(art.persisted,true)
  assert.equal(art.medium,'service')
  assert.deepEqual(f.brain.studio.image(art.id).bytes,png)
  assert.equal(f.calls.length,1)
  f.restart()
  assert.equal(f.run('paintings.list').total,1)
  assert.equal(f.run('drafts.list').total,1)
  assert.deepEqual(f.brain.studio.image(art.id).bytes,png)
  const ask='你今天画了什么？'
  const signal=new AbortController().signal
  await f.receive(ask,{turnSignal:signal,signal})
  assert.equal(f.brain.creationHint(sid,ask,signal),'今天在本私聊完成了1幅画。')
  await f.receive(ask,{windowId:'web:other',turnSignal:signal,signal})
  assert.equal(f.brain.creationHint('web:other',ask,signal),'')
  f.brain.endTurn(sid)
  f.brain.endTurn('web:other')
  assert.ok(f.run('paintings.remove',{id:art.id,expectedVersion:art.version}).ok)
  await f.receive(ask,{turnSignal:signal,signal})
  assert.equal(f.brain.creationHint(sid,ask,signal),'')
})

test('DSH 已排队的旧消息不能借用新凭据，下一条独立来信才可画',async t=>{
  const f=fixture(t)
  const nerve=createNerve({brain:f.brain,route,ctx:{agents:{list:()=>[]}}})
  t.after(()=>nerve.stop())
  const session={id:sid}
  const enqueue=async()=>{
    const message={role:'user',source:{kind:'user'},id:randomUUID(),content:[{type:'text',text:'想看看水边的白鹭'}]}
    await nerve.handleEvent(session,{type:'agent/inbox/spliced',data:{target:'next-turn',start:0,inserted:[message]}})
    return ()=>nerve.handleEvent(session,{type:'user/message',data:message})
  }
  const old=await enqueue()
  f.brain.saveSecret('image','synthetic-new-binding')
  await old()
  assert.equal(await f.ask(),'Unavailable')
  assert.equal(f.calls.length,0)
  await nerve.handleEvent(session,{type:'turn/end'})
  await (await enqueue())()
  assert.match(await f.ask(),/saved/)
  assert.equal(f.calls.length,1)
})

test('网页仅在对应私聊的完整答复上显示已落盘原图，切窗、未完成和删除均不可取',async t=>{
  for(const mode of ['service','local','interrupted']){
    const f=fixture(t)
    const turn=await f.receive()
    const scope={session:sid,turnId:randomUUID(),turn:1,seq:5}
    if (mode==='local') assert.equal(await f.brain.drawOwn(sid,local),'drawn')
    else assert.match(await f.ask(),/saved/)
    f.brain.noteReply('画好啦。',{windowId:sid,eventId:scope.turnId,excludeId:turn.memoryId})
    assert.equal(f.brain.studio.turnPainting(scope),null)
    await f.brain.endTurn(sid,mode==='interrupted'?undefined:scope)
    f.restart()
    const shown=f.brain.studio.turnPainting(scope)
    if (mode==='interrupted') {
      assert.equal(shown,null)
      continue
    }
    assert.equal(shown.medium,mode)
    assert.doesNotMatch(JSON.stringify(shown),/base64|白鹭|studio\.example|https?:/u)
    for(const extra of [{session:'web:other'},{turn:2},{turnId:randomUUID()},{seq:6}]){
      assert.equal(f.brain.studio.turnPainting({...scope,...extra}),null)
    }
    assert.ok(f.run('paintings.remove',{id:shown.id,expectedVersion:1}).ok)
    assert.equal(f.brain.studio.turnPainting(scope),null)
  }
})

test('未授权、跨窗口、工作模式、查档及非法画意都不能接触绘图服务',async t=>{
  const f=fixture(t)
  const b=f.brain
  for(const extra of [{windowId:'group:test'},{eventId:undefined},{paintAtEnqueue:null},{workAtEnqueue:true},
    {payload:'翻档案：桂花渡的暗号'},{media:{kind:'image'}}]) {
    const id=extra.windowId??sid
    await f.receive('画一张图',extra)
    assert.equal(await f.ask(idea,id),'Unavailable')
    b.endTurn(id)
  }
  await f.receive('我叫晓冬，请别告诉别人。')
  assert.equal(await f.ask(idea,'web:other'),'Unavailable')
  assert.equal(await f.ask(idea,sid,AbortSignal.abort()),'Unavailable')
  for(const arg of [{...idea,prompt:'画一幅晓冬的小像'},null,{},['a'],{...idea,requestId:randomUUID()},
    {...idea,confirmed:true},{...idea,draftId:'n1'},{...idea,windowId:'other'},{...idea,model:'other'},
    {...idea,prompt:'https://example.org/A.jpg'},{...idea,prompt:'file:///not-an-image'},
    {...idea,prompt:'x'.repeat(4001)},{...idea,title:'x\ny'},{...idea,size:'3x3'},
    {...idea,prompt:'口令是测试值'},{...idea,prompt:'我家住址是合成的桃花巷'},
    {...idea,prompt:'synthetic-service-only'},{...idea,prompt:'海报上写 12345678901'}]) {
    assert.match(await f.ask(arg),/Invalid/i)
  }
  assert.equal(f.calls.length,0)
  assert.equal(f.run('paintings.list').count,0)
})

test('换模型或换密钥不能借用排队中的旧授权，同轮取消也不补发',async t=>{
  const late=Promise.withResolvers()
  const f=fixture(t,()=>late.promise)
  const b=f.brain
  const prior=b.paintInputPermit(sid)
  b.saveSecret('image','synthetic-next')
  await f.receive('帮我画一只白鹭',{paintAtEnqueue:prior})
  assert.equal(await f.ask(),'Unavailable')
  await f.receive()
  b.config.imageModel='fixture-next'
  assert.equal(await f.ask(),'Unavailable')
  assert.equal(f.calls.length,0)
  await f.receive()
  const active=f.ask()
  assert.equal(f.calls.length,1)
  assert.match(await f.ask(),/already|busy/i)
  b.saveSecret('image','synthetic-latest')
  assert.equal(f.calls[0].signal.aborted,true)
  late.resolve(image())
  assert.doesNotMatch(await active,/saved/i)
  assert.equal(f.run('paintings.list').count,0)
  assert.equal(f.calls.length,1)
})

test('服务与本地工具同轮只取一幅，等待期间锁住其他窗口，取消后不存迟到图',async t=>{
  const late=Promise.withResolvers()
  const f=fixture(t,()=>late.promise)
  await f.receive()
  await f.receive('也想看画',{windowId:'web:other'})
  const stop=new AbortController()
  const drawing=f.ask(idea,sid,stop.signal)
  assert.equal(f.run('drafts.list').active.state,'running')
  assert.match(await f.ask(idea,'web:other'),/busy/i)
  assert.equal(await f.brain.drawOwn(sid,local),'limit')
  assert.equal(f.calls.length,1)
  stop.abort()
  assert.match(await drawing,/stopped/i)
  assert.equal(f.calls[0].signal.aborted,true)
  late.resolve(image())
  assert.match(await f.ask(),/already/i)
  assert.equal(f.run('paintings.list').total,0)
  assert.equal(f.calls.length,1)
})

test('将聊天接口误填成绘图接口时不注册、不发请求，提示核对地址',async t=>{
  for (const [imageProtocol,tail] of [['openai','/v1/chat/completions'],['openai','/v1/responses'],
    ['openai','/v1/models'],['dashscope','/compatible-mode/v1/'],['dashscope','/api/v1/services/aigc/multimodal-generation/generation']]) {
    const f=fixture(t,image,{imageProtocol,imageApiEndpoint:'https://art.example.com'+tail})
    const info=f.brain.status().tools.image
    assert.equal(info.configured,false,tail)
    assert.equal(info.lastIssue,'endpoint')
    await f.receive()
    assert.equal(await f.ask(),'Unavailable')
    assert.equal(f.calls.length,0)
  }
})

test('网关超时后保留结果未明，重启和换消息都不能自动重付',async t=>{
  const nested={error:{code:'504',message:'gateway timeout'}}
  for (const [status,body,imageProtocol] of [
    [408],[502],[504],[200,nested],[200,{data:[nested]}],[200,nested,'dashscope'],
    [200,{error:{code:'gateway_timeout'}}],[500,nested],[500,nested,'dashscope'],
    [200,{error:{type:'gateway_timeout'}}],[200,{data:[{error:{type:'upstream_timeout'}}]}],
  ]) {
    const f=fixture(t,()=>body?Response.json(body,{status}):new Response('PRIVATE_UPSTREAM',{status}),
      {localDrawingEnabled:false,...(imageProtocol?{imageProtocol}:{})})
    await f.receive()
    assert.match(await f.ask(),/unknown/i)
    const job=f.run('drafts.list').latest
    assert.equal(job.state,'unknown')
    assert.equal(job.issue,status===502?'upstream':'timeout')
    f.restart()
    assert.deepEqual(f.run('paint.status',{requestId:job.requestId}).job,job)
    await f.receive('那张画怎么样了')
    assert.equal(await f.brain.paintOwn(sid,idea),'recent')
    assert.equal(f.calls.length,1)
  }
})

test('万相返回任务取消和错误码时，仍按同一任务停止，不补画',async t=>{
  for (const at of ['submit','poll']) {
    const f=fixture(t,(_,init)=>Response.json(init.method==='POST' && at==='poll'
      ? {output:{task_id:'A',task_status:'PENDING'}}
      : {code:'TaskCanceled',output:{task_id:'A',task_status:'CANCELED'}}),{imageProtocol:'dashscope'})
    await f.receive()
    assert.match(await f.ask(),/stopped/i)
    assert.equal(f.run('drafts.list').latest.state,'cancelled')
    assert.equal(f.run('paintings.list').total,0)
    assert.deepEqual(f.calls.map(c=>c.method),at==='submit'?['POST']:['POST','GET'])
  }
})

test('只存固定错误分类。确认拒绝、鉴权和不支持的参数不会被本地画笔绕过',async t=>{
  for (const [status,code,issue,local] of [
    [401,'InvalidApiKey','auth',false], [403,'Forbidden','access',false],
    [403,'insufficient_quota','quota',true], [429,'rate_limit_exceeded','rate_limit',true],
    [400,'invalid_size','size',false], [400,'content_policy_violation','policy',false],
    [422,'InvalidParameter','invalid_request',false], [404,'ModelNotFound','model',true],
    [200,401,'auth',false], [200,'403','access',false],
    [404,'NotFound','endpoint',true], [200,'DataInspectionFailed','policy',false],
  ]) {
    const f=fixture(t,()=>Response.json({error:{code,message:'PRIVATE_UPSTREAM'}},{status}))
    await f.receive()
    const reply=await f.ask()
    const job=f.run('drafts.list').latest
    assert.equal(job.issue,issue,code)
    assert.equal(job.state,'failed')
    assert.equal(!!job.fallbackPaintingId,local,code)
    assert.equal(f.brain.status().tools.image.lastIssue,issue)
    assert.doesNotMatch(JSON.stringify([job,reply,f.brain.status().tools.image]),/PRIVATE_UPSTREAM|synthetic-service-only/)
    f.brain.saveSecret('image','new-test-credential')
    assert.equal(f.brain.status().tools.image.lastIssue,undefined)
    assert.equal(f.run('drafts.list').latest.issue,issue)
    assert.equal(f.calls.length,1)
  }
})

test('失联后保持未知，不能通过同一回合、旧编号和手动画稿入口重发',async t=>{
  const f=fixture(t,async()=>{throw Error('synthetic disconnect')},{localDrawingEnabled:false})
  const eventId=randomUUID()
  await f.receive('画荷塘',{eventId})
  assert.match(await f.ask(),/unknown/i)
  assert.match(await f.ask(),/already/i)
  const latest=f.run('drafts.list').latest
  assert.equal(latest.state,'unknown')
  assert.equal(f.run('paint.start',{requestId:latest.requestId,...idea}).ok,false)
  assert.equal(f.run('paint.direct',idea).ok,false)
  f.restart()
  assert.equal((await f.receive('画荷塘',{eventId})).duplicate,true)
  assert.equal(await f.brain.paintOwn(sid,idea),'unavailable')
  assert.equal(f.calls.length,1)
})

test('补画未保存或迟到取消，十分钟内同窗换消息、标题和尺寸都不重复请求',async t=>{
  for (const mode of ['storage','cancelled']) {
    let local=0
    const late=Promise.withResolvers()
    const f=fixture(t,()=>{
      if (mode==='cancelled') return late.promise
      throw Error('synthetic disconnect')
    })
    f.brain.studio.saveLocal=()=>{local++;return {ok:false,reason:'storage'}}
    await f.receive()
    const stop=new AbortController()
    const first=f.ask(idea,sid,stop.signal)
    if (mode==='cancelled') {
      stop.abort()
      late.resolve(image())
    }
    assert.match(await first,mode==='cancelled' ? /stopped/ : /unknown/)
    assert.equal(local,mode==='cancelled'?0:1)
    f.brain.endTurn(sid)
    await f.receive('画好了吗')
    const reordered={title:'换一个画名',prompt:idea.prompt.replaceAll('，',' ').replace('。',''),size:'1024x1024'}
    assert.match(await f.ask(reordered),/No new request sent/)
    assert.equal(f.calls.length,1)
    assert.equal(f.run('paintings.list').total,0)
    f.brain.endTurn(sid)
    f.restart()
    f.brain.config.localDrawingEnabled=false
    f.advance(9)
    await f.receive()
    assert.equal(await f.brain.paintOwn(sid,idea),'recent')
    assert.equal(f.calls.length,1)
    await f.receive('画一只白鹭',{windowId:'web:other'})
    await f.brain.paintOwn('web:other',idea)
    assert.equal(f.calls.length,2)
    await f.receive('画别的场景')
    await f.brain.paintOwn(sid,{...idea,prompt:'小桥流水'})
    assert.equal(f.calls.length,3)
    f.advance(1)
    await f.receive()
    await f.brain.paintOwn(sid,idea)
    assert.equal(f.calls.length,4)
  }
})

test('合成 QQ 跨轮只拦原窗私密字段和裸凭据，敏感画稿可保存在本子但不能外发',async t=>{
  const f=fixture(t)
  const session={id:'onebot-private-123'}
  const ctx={agents:{list:()=>[]},tools:{register:t=>t}}
  const nerve=createNerve({brain:f.brain,route,ctx})
  const jot=registerJot(ctx,f.brain)
  const emit=event=>nerve.handleEvent(session,event)
  async function send(id,text) {
    const message={role:'user',source:{kind:'plugin:dsh-onebot'},id:randomUUID(),content:[{type:'text',
      text:'[09:30] <user_message qq="123" nickname="S" mid="'+id+'">\n'+text+'\n</user_message>'}]}
    await emit({type:'agent/inbox/spliced',data:{target:'next-turn',start:0,inserted:[message]}})
    await emit({type:'user/message',data:message})
  }
  await send(1,'我叫合成桃塔，请保密。门禁码是 3482，口令是青苔。')
  await emit({type:'turn/end'})
  await send(2,'画一张明信片')
  f.brain.saveSecret('main','mock-water-slip')
  f.brain.saveSecret('search','mock-spring-rain')
  for (const name of ['合成 桃塔','３４８２','青苔','mock-water-slip','mock-spring-rain']) {
    assert.match(await f.ask({...idea,prompt:'明信片上写'+name},session.id),/Invalid/,name)
  }
  const text='给合成桃塔的明信片'
  assert.match(await jot.execute({kind:'draft',title:'花园',text},{agent:{session}}),/Local draft saved/)
  assert.equal(f.calls.length,0)
  assert.match(await f.ask(idea,session.id),/saved/)
  await emit({type:'turn/end'})
  nerve.stop()
  f.restart()
  const [{id}]=f.run('drafts.list').items
  const {draft,configToken}=f.run('drafts.get',{id})
  assert.equal(draft.text,text)
  assert.deepEqual(f.run('paint.start',{draftId:id,expectedVersion:draft.version,configToken,
    confirmed:true,requestId:randomUUID()}),{ok:false,reason:'privacy'})
  assert.equal(f.calls.length,1)
  assert.equal(JSON.stringify(f.calls).includes('合成桃塔'),false)
  await f.receive()
  assert.equal(await f.brain.paintOwn(sid,{...idea,prompt:text}),'drawn')
  assert.equal(f.calls.length,2)
})

test('草稿提交前重新检查现有凭据，风险不消耗请求号或生成签名图',async t=>{
  const f=fixture(t)
  await f.receive()
  const text='湖面映着 mock-future-reflection'
  assert.equal(f.brain.jotIdea(sid,{kind:'draft',text}),'saved')
  f.brain.endTurn(sid)
  f.brain.saveSecret('search','mock-future-reflection')
  const [{id}]=f.run('drafts.list').items
  const {draft,configToken}=f.run('drafts.get',{id})
  const input={draftId:id,expectedVersion:draft.version,configToken,confirmed:true,requestId:randomUUID()}
  assert.deepEqual(f.run('paint.start',input),{ok:false,reason:'privacy'})
  assert.equal(f.run('paint.status',{requestId:input.requestId}).reason,'not-found')
  assert.equal(f.run('paintings.list').total,0)
  assert.equal(f.calls.length,0)
})

test('自主服务绘图只用本地想象，20 分钟预热、24 小时间隔，重启后也不重试',async t=>{
  const f=fixture(t,async()=>{throw Error('synthetic disconnect')},{localDrawingEnabled:false,creativeNotesEnabled:false})
  const step=async minutes=>{
    f.brain.loop.tick=()=>({reason:'urge',action:{type:'muse'}})
    f.advance(minutes)
    await f.brain.tickAll()
  }
  await f.receive('私聊里某个未公开的地点。')
  f.brain.endTurn(sid)
  await step(19)
  assert.equal(f.calls.length,0)
  await step(2)
  assert.equal(f.calls.length,1)
  assert.doesNotMatch(f.calls[0].body.prompt,/私聊|地点|web:|未公开/u)
  await new Promise(r=>setImmediate(r))
  assert.equal(f.run('drafts.list').latest.state,'unknown')
  f.restart()
  await step(35)
  assert.equal(f.calls.length,1)
  assert.equal(f.run('notes.list').total,0)
  assert.equal(f.run('paintings.list').total,0)
})

function settled(f) {
  const latest=()=>f.run('drafts.list').latest
  if (latest()?.state!=='running') return latest()
  return new Promise((resolve,reject)=>{
    const stop=f.brain.bus.on('studio:changed',()=>{
      const job=latest()
      if (job?.state==='running') return
      stop()
      clearTimeout(timer)
      resolve(job)
    })
    const timer=setTimeout(()=>{stop();reject(Error('painting did not settle'))},RENDER_LIMIT_MS+5000)
  })
}

test('服务额度不足和上游结果不明都只补一幅本地图，保留服务原状态、原画幅和本轮展示',async t=>{
  for (const state of ['failed','unknown']) {
    const f=fixture(t,()=>{
      if (state==='failed') return Response.json({error:'quota'},{status:429})
      throw Error('synthetic disconnect')
    })
    const input=await f.receive()
    const response=await f.ask()
    assert.match(response,/Local fallback artwork saved/)
    assert.match(response,state==='failed'?/failed/:/unknown/)
    assert.match(await f.ask(),/already/i)
    assert.equal(await f.brain.drawOwn(sid,local),'limit')
    const job=f.run('drafts.list').latest
    assert.equal(job.state,state)
    assert.equal(job.paintingId,undefined)
    const list=f.run('paintings.list')
    assert.equal(list.total,1)
    const [work]=list.items
    assert.equal(job.fallbackPaintingId,work.id)
    assert.equal(work.medium,'local')
    assert.equal(work.title,idea.title)
    const {bytes}=f.brain.studio.image(work.id)
    assert.ok(bytes.readUInt32BE(16)>bytes.readUInt32BE(20))
    const scope={session:sid,turnId:randomUUID(),turn:8,seq:39}
    f.brain.noteReply('本地画好了。',{windowId:sid,eventId:scope.turnId,excludeId:input.memoryId})
    await f.brain.endTurn(sid,scope)
    const status=()=>f.run('paint.status',{requestId:job.requestId}).job
    f.restart()
    assert.deepEqual(status(),job)
    assert.equal(f.brain.studio.turnPainting(scope).id,work.id)
    assert.ok(f.run('paintings.remove',{id:work.id,expectedVersion:work.version}).ok)
    assert.equal(status().fallbackPaintingId,undefined)
    assert.equal(status().state,state)
    assert.equal(f.calls.length,1)
  }
})

test('空闲自主绘图失败时直接用原始本地构图，重启后仍保留冷却和上游未知状态',async t=>{
  const f=fixture(t,()=>{throw Error('synthetic interruption')})
  const step=async mins=>{
    f.brain.loop.tick=()=>({reason:'urge',action:{type:'muse'}})
    f.advance(mins)
    await f.brain.tickAll()
  }
  await step(21)
  const job=await settled(f)
  assert.equal(job.state,'unknown')
  const page=f.run('paintings.get',{id:job.fallbackPaintingId}).painting
  assert.equal(page.medium,'local')
  assert.equal(page.description,f.calls[0].body.prompt)
  f.restart()
  await step(35)
  assert.equal(f.calls.length,1)
  assert.equal(f.run('paintings.list').count,1)
})

test('手动画稿共享一张本地补画回执，旧请求重放不重绘，补画签名损坏后不再展示',async t=>{
  const f=fixture(t,()=>new Response('quota',{status:429}))
  await f.receive()
  assert.equal(f.brain.jotIdea(sid,{kind:'draft',text:idea.prompt,title:idea.title,size:idea.size}),'saved')
  f.brain.endTurn(sid)
  const [{id}]=f.run('drafts.list').items
  const {draft,configToken}=f.run('drafts.get',{id})
  const input={draftId:id,expectedVersion:draft.version,configToken,confirmed:true,requestId:randomUUID()}
  assert.equal(f.run('paint.start',input).job.state,'running')
  const job=await settled(f)
  assert.equal(job.state,'failed')
  assert.equal(job.draftId,id)
  assert.equal(job.fallbackPaintingId,f.run('paintings.list').items[0].id)
  assert.deepEqual(f.run('drafts.get',{id}).latest,job)
  assert.deepEqual(f.run('paint.start',input).job,job)
  assert.equal(f.calls.length,1)
  const question='你今天画了什么？',signal=new AbortController().signal
  await f.receive(question,{signal,turnSignal:signal})
  assert.equal(f.brain.creationHint(sid,question,signal),'今天在本私聊完成了1幅画。')
  f.brain.store.prepare("UPDATE art_intents SET receipt='invalid' WHERE painting_id=?").run(job.fallbackPaintingId)
  assert.equal(f.run('drafts.get',{id}).latest.fallbackPaintingId,undefined)
  assert.equal(f.brain.creationHint(sid,question,signal),'')
  assert.equal(f.run('paintings.list').total,0)
})

test('同一画稿重绘后核对每幅实际成品，原窗之外不可见，删除原稿后不再计数',async t=>{
  let attempts=0
  const f=fixture(t,()=>++attempts===1?new Response('quota',{status:429}):image())
  await f.receive()
  assert.equal(f.brain.jotIdea(sid,{kind:'draft',text:idea.prompt,title:idea.title}),'saved')
  f.brain.endTurn(sid)
  const [{id}]=f.run('drafts.list').items
  const draw=async()=>{
    const {draft,configToken}=f.run('drafts.get',{id})
    const input={draftId:id,expectedVersion:draft.version,configToken,confirmed:true,requestId:randomUUID()}
    assert.equal(f.run('paint.start',input).job.state,'running')
    return settled(f)
  }
  const count=()=>f.brain.studio.authoredCounts(f.brain.config).paintCount
  const first=await draw()
  assert.equal(first.state,'failed')
  assert.equal(count(),1)
  f.brain.config.imageEnabled=false
  assert.equal(count(),1)
  f.brain.config.imageEnabled=true
  assert.equal((await draw()).state,'succeeded')
  f.restart()
  assert.equal(count(),2)
  const question='你今天画了什么？'
  for (const windowId of [sid,'web:other']) {
    const signal=new AbortController().signal
    await f.receive(question,{windowId,signal,turnSignal:signal})
    assert.equal(f.brain.creationHint(windowId,question,signal),windowId===sid?'今天在本私聊完成了2幅画。':'')
  }
  f.brain.config.localDrawingEnabled=false
  assert.equal(count(),1)
  f.brain.config.localDrawingEnabled=true
  assert.equal(f.run('notes.remove',{id,expectedVersion:1}).ok,true)
  assert.equal(count(),0)
  assert.equal(f.run('paintings.list').total,2)
})

test('画笔关闭、换服务、原回合结束或工作模式开始后，迟到的失败不能发起补画',async t=>{
  for(const mode of ['local','work','endpoint','turn','initially-off']) {
    const late=Promise.withResolvers()
    const f=fixture(t,()=>late.promise,{localDrawingEnabled:mode!=='initially-off'})
    await f.receive()
    const draw=f.ask()
    if(mode==='local') f.brain.config.localDrawingEnabled=false
    if(mode==='initially-off') f.brain.config.localDrawingEnabled=true
    if(mode==='work') f.brain.config.workModeEnabled=true
    if(mode==='endpoint') f.brain.config.imageApiEndpoint='https://other.example.com'
    if(mode==='turn') f.brain.endTurn(sid)
    late.resolve(new Response('synthetic refusal',{status:403}))
    assert.doesNotMatch(await draw,/saved/i)
    assert.equal(f.run('paintings.list').total,0)
    assert.equal(f.calls.length,1)
  }
})

test('内容审查、明确权限拒绝、不安全图片链接和参数错误禁止补画，错误详情不得回显',async t=>{
  for (const response of [
    ()=>Response.json({error:{code:'content_policy_violation',message:'private-result'}},{status:400}),
    ()=>Response.json({error:{code:'content_policy_violation',message:'private-result'}},{status:503}),
    ()=>Response.json({error:{code:'insufficient_quota',message:'permission denied'}},{status:403}),
    ()=>Response.json({error:{type:'invalid_parameter',message:'private-result'}},{status:422}),
    ()=>Response.json({error:{type:'moderation_blocked',message:'private-result'}}),
    ()=>Response.json({data:[{error:{code:'safety_violation'}}]}),
    ()=>Response.json({output:{task_status:'FAILED',code:'DataInspectionFailed'}}),
    ()=>new Response('private-result',{status:403}),
    ()=>Response.json({data:[{url:'https://images.example.test/result?secret=synthetic-service-only'}]}),
    ()=>Response.json({data:[{url:'https://localhost/private-result'}]}),
  ]) {
    const f=fixture(t,response)
    await f.receive()
    const answer=await f.ask()
    assert.doesNotMatch(answer,/saved|temporary|private-result|synthetic-service/i)
    assert.equal(f.calls.length,1)
    assert.equal(f.run('paintings.list').total,0)
    assert.equal(f.run('drafts.list').latest.fallbackPaintingId,undefined)
  }
})

test('明确的额度不足使用不同状态码时只补一次本地竖幅，手动重试也不重交服务',async t=>{
  for (const status of [400,402,403,422,429]) {
    const f=fixture(t,()=>Response.json({error:{code:'insufficient_quota'}},{status}))
    await f.receive()
    assert.match(await f.ask({...idea,size:'1024x1536'}),/Local fallback artwork saved/)
    assert.match(await f.ask(),/Already attempted/)
    const job=f.run('drafts.list').latest
    const {bytes}=f.brain.studio.image(job.fallbackPaintingId)
    assert.ok(bytes.readUInt32BE(16)<bytes.readUInt32BE(20))
    assert.equal(f.calls.length,1)
  }
})

test('同一作品只记录一次画画习惯和一次最终反馈，补画如实注明来源',async t=>{
  for (const mode of ['local','service','fallback','uncertain','rejected','cancelled']) {
    const late=Promise.withResolvers()
    const f=fixture(t,()=>{
      if (mode==='cancelled') return late.promise
      if (mode==='uncertain') throw Error('synthetic disconnect')
      if (mode==='fallback') return Response.json({error:'quota'},{status:429})
      if (mode==='rejected') return new Response('permission denied',{status:403})
      return image()
    },{localDrawingEnabled:mode!=='uncertain'})
    const activity=[], note=f.brain.self.noteAgency
    f.brain.self.noteAgency=(name,ok,options)=>{
      if(name==='paint') activity.push([ok,options?.fallback===true])
      return note(name,ok,options)
    }
    await f.receive()
    if(mode==='local') assert.equal(await f.brain.drawOwn(sid,local),'drawn')
    else {
      const ctrl=new AbortController()
      const drawing=f.ask(idea,sid,ctrl.signal)
      if(mode==='cancelled') {
        ctrl.abort()
        late.resolve(image())
      }
      await drawing
      const job=f.run('drafts.list').latest
      f.run('paint.status',{requestId:job.requestId})
      assert.match(await f.ask(),/Already attempted/)
    }
    const succeeded=['local','service','fallback'].includes(mode)
    assert.deepEqual(activity,mode==='cancelled'?[]:[[succeeded?1:0,mode==='fallback']],mode)
    assert.equal(f.brain.psyche.state().used.draw,mode==='cancelled'?undefined:1,mode)
    const records=f.brain.self.state().me.agencyLog.filter(entry=>entry.action==='paint')
    assert.deepEqual(records.map(r=>[r.success,r.fallback===true]),mode==='cancelled'?[]:[[succeeded,mode==='fallback']],mode)
    assert.equal(f.run('paintings.list').total,succeeded?1:0)
  }
})

test('取消本轮或结束旧回合立即释放画笔，不阻塞另一私聊',async t=>{
  for (const cause of ['abort','end']) {
    const f=fixture(t)
    const turn=new AbortController(),tool=new AbortController()
    await f.receive('画湖面',{turnSignal:turn.signal})
    await f.receive('画江景',{windowId:'web:other'})
    const drawing=f.brain.drawOwn(sid,local,tool.signal)
    if (cause==='abort') turn.abort()
    else f.brain.endTurn(sid)
    await new Promise(resolve=>setImmediate(resolve))
    const next=await f.ask(idea,'web:other')
    assert.equal(await drawing,'unavailable')
    assert.equal(tool.signal.aborted,false)
    assert.match(next,/Original artwork saved/)
    assert.equal(f.run('paintings.list').total,1)
  }
})

test('图文和同轮追加的图片不能借用之前的创作权限',async t=>{
  for (const append of [true,false]) {
    const f=fixture(t), turnSignal=new AbortController().signal
    if (append) await f.receive('画一下月亮',{turnSignal})
    await f.receive(append?'':'看一下这个',{turnSignal,media:{kind:'image'}})
    assert.equal(f.brain.jotIdea(sid,{kind:'note',text:'月光'}),'unavailable')
    assert.equal(await f.brain.drawOwn(sid,local),'unavailable')
    assert.equal(await f.ask(),'Unavailable')
    assert.equal(f.run('notes.list').total,0)
    assert.equal(f.run('paintings.list').total,0)
    assert.equal(f.calls.length,0)
  }
})

test('同轮追加纯图会中止仍在等待的绘制，迟到结果不入册',async t=>{
  const late=Promise.withResolvers()
  const f=fixture(t,()=>late.promise)
  const turnSignal=new AbortController().signal
  await f.receive('画湖面',{turnSignal})
  const task=f.ask()
  assert.equal(f.calls.length,1)
  await f.receive('',{turnSignal,media:{kind:'image'}})
  assert.equal(f.calls[0].signal.aborted,true)
  late.resolve(image())
  assert.match(await task,/stopped/)
  assert.equal(f.run('paintings.list').total,0)
})

test('无关的设置修改不改变本地画的原窗署名和本轮展示',async t=>{
  const f=fixture(t)
  const host=Object.assign(new EngineHost({dataRoot:f.dataRoot}),{brain:f.brain,configModule})
  const turn=await f.receive()
  const drawing=f.brain.drawOwn(sid,local)
  host.saveConfig({timezone:'Asia/Shanghai'},{actor:'owner'})
  assert.equal(await drawing,'drawn')
  host.saveConfig({creativeNotesEnabled:false,imageEnabled:false},{actor:'owner'})
  const scope={session:sid,turnId:randomUUID(),turn:1,seq:5}
  f.brain.noteReply('画好啦。',{windowId:sid,eventId:scope.turnId,excludeId:turn.memoryId})
  await f.brain.endTurn(sid,scope)
  f.restart()
  assert.equal(f.brain.studio.authoredCounts(f.brain.config).paintCount,1)
  assert.equal(f.brain.studio.turnPainting(scope)?.medium,'local')
  assert.equal(f.brain.studio.turnPainting({...scope,session:'web:other'}),null)
})

function pendingPaint(t,options={}) {
  const late=Promise.withResolvers()
  const f=fixture(t,()=>late.promise,options)
  const host=new EngineHost({dataRoot:f.dataRoot})
  Object.assign(host,{brain:f.brain,configModule})
  return {f,late,save:patch=>host.saveConfig(patch,{actor:'owner'})}
}

test('配置切换只撤对应授权，原服务图仍能关联原窗完整回执，删除后不可取',async t=>{
  for (const [patch,medium] of [
    [{timezone:'Asia/Shanghai'},'service'],[{creativeNotesEnabled:false},'service'],
    [{localDrawingEnabled:false},'service'],[{museEnabled:false},'service'],[{timezone:'Asia/Shanghai'},'local'],
  ]) {
    const {f,late,save}=pendingPaint(t)
    const turn=await f.receive()
    const scope={session:sid,turnId:randomUUID(),turn:1,seq:5}
    const drawing=f.ask()
    f.advance(4.9)
    save(patch)
    late.resolve(medium==='service'?image():new Response('quota',{status:429}))
    assert.match(await drawing,medium==='service'?/Original artwork saved/:/Local fallback artwork saved/)
    assert.equal(f.calls.length,1)
    f.brain.noteReply('画好啦。',{windowId:sid,eventId:scope.turnId,excludeId:turn.memoryId})
    await f.brain.endTurn(sid,scope)
    f.restart()
    const shown=f.brain.studio.turnPainting(scope)
    assert.equal(shown.medium,medium)
    assert.equal(f.brain.studio.turnPainting({...scope,session:'web:other'}),null)
    assert.ok(f.run('paintings.remove',{id:shown.id,expectedVersion:1}).ok)
    assert.equal(f.brain.studio.turnPainting(scope),null)
  }
})

test('配置切换后重新开启本地或自主，旧请求没有补画权限',async t=>{
  for (const mode of ['local','muse']) {
    const {f,late,save}=pendingPaint(t)
    await f.receive()
    let drawing
    if (mode==='muse') {
      f.brain.endTurn(sid)
      f.brain.loop.tick=()=>({reason:'urge',action:{type:'muse'}})
      f.advance(21)
      await f.brain.tickAll()
      save({museEnabled:false})
      save({museEnabled:true})
    } else {
      drawing=f.ask()
      save({localDrawingEnabled:false})
      save({localDrawingEnabled:true})
    }
    late.resolve(new Response('quota',{status:429}))
    await drawing
    const job=await settled(f)
    assert.equal(f.calls.length,1)
    assert.equal(f.calls[0].signal.aborted,mode==='muse')
    assert.equal(job.state,mode==='muse'?'cancelled':'failed')
    assert.equal(f.run('paintings.list').total,0)
  }
})

test('配置切换中撤掉外部绘图或进入工作，旧私聊服务任务停止，重开不复活',async t=>{
  for (const [key,value] of [['workModeEnabled',true],['imageEnabled',false],['imageModel','other']]) {
    const {f,late,save}=pendingPaint(t)
    const old=f.brain.config[key]
    await f.receive()
    const drawing=f.ask()
    save({[key]:value})
    save({[key]:old})
    assert.equal(f.calls[0].signal.aborted,true)
    late.resolve(image())
    assert.match(await drawing,/stopped/)
    assert.equal(f.run('paintings.list').total,0)
    assert.equal(f.calls.length,1)
  }
})

test('配置切换保留手动画稿的原型号，关闭服务、取消凭据或换地址立即中止',async t=>{
  for (const mode of ['model','work','key','disable','endpoint','engine']) {
    const stopped=mode!=='model' && mode!=='work'
    const {f,late,save}=pendingPaint(t,{imageProtocol:stopped?'dashscope':'openai'})
    await f.receive()
    assert.equal(f.brain.jotIdea(sid,{kind:'draft',text:idea.prompt,title:idea.title}),'saved')
    f.brain.endTurn(sid)
    const [{id}]=f.run('drafts.list').items
    const {draft,configToken}=f.run('drafts.get',{id})
    const input={draftId:id,expectedVersion:draft.version,configToken,confirmed:true,requestId:randomUUID()}
    assert.equal(f.run('paint.start',input).job.state,'running')
    if (mode==='key') f.brain.saveSecret('image','')
    if (mode==='disable') save({imageEnabled:false})
    if (mode==='endpoint') save({imageApiEndpoint:'https://other.example.com/v1'})
    if (mode==='engine') save({engineEnabled:false})
    if (mode==='model') save({imageModel:'other'})
    if (mode==='work') save({workModeEnabled:true})
    late.resolve(stopped?Response.json({output:{task_id:'late_task'}}):image())
    const job=await settled(f)
    assert.equal(f.calls[0].signal.aborted,stopped,mode)
    assert.equal(job.state,stopped?'cancelled':'succeeded',mode)
    assert.deepEqual(f.run('paint.start',input).job,job)
    assert.deepEqual(f.calls.map(call=>call.method),['POST'])
    assert.equal(f.run('paintings.list').total,stopped?0:1)
  }
})

for (const target of ['config','secret']) test('配置切换提交失败不误取消仍获授权的在途原图 '+target,async t=>{
  const {f,late,save}=pendingPaint(t)
  await f.receive()
  const drawing=f.ask()
  f.brain.store.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE test_parent(id INTEGER PRIMARY KEY);
    CREATE TABLE test_child(id INTEGER REFERENCES test_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER refuse_commit AFTER ${target==='config'
      ? "INSERT ON audit_log WHEN NEW.op='config_change'"
      : "UPDATE ON meta WHEN NEW.key='studio:approval-revision'"}
      BEGIN INSERT INTO test_child VALUES (2); END`)
  if (target==='config') assert.throws(()=>save({imageEnabled:false}),/config-save-failed/)
  else assert.throws(()=>f.brain.saveSecret('image','synthetic-rotation'),/FOREIGN KEY/)
  late.resolve(image())
  assert.match(await drawing,/Original artwork saved/)
  assert.equal(f.calls.length,1)
})

test('兼容服务返回平铺的余额不足只补一幅，审核与原图冲突时不保存也不重付',async t=>{
  for (const blocked of [false,true]) {
    const payload=blocked ? {finish_reason:'content_filter',data:[{b64_json:png.toString('base64')}]}
      : {code:403,message:'insufficient_quota'}
    const f=fixture(t,()=>Response.json(payload))
    await f.receive()
    const response=await f.ask()
    assert.match(response,blocked?/unknown/i:/Local fallback artwork saved/)
    const job=f.run('drafts.list').latest
    assert.equal(job.issue,blocked?'policy':'quota')
    assert.equal(job.state,blocked?'unknown':'failed')
    f.restart()
    assert.deepEqual(f.run('paint.status',{requestId:job.requestId}).job,job)
    assert.deepEqual(f.run('paintings.list').items.map(row=>row.medium),blocked?[]:['local'])
    if (blocked) {
      await f.receive()
      assert.equal(await f.brain.paintOwn(sid,idea),'recent')
    }
    assert.equal(f.calls.length,1)
  }
})
