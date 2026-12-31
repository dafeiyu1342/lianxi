import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createBrain } from '../engine/src/core/brain.js'
import * as route from '../engine/src/core/nerve-route.js'
import { createNerve } from '../panel/src/nerve.js'
import { createSection } from '../panel/src/cognition.js'
import { apply } from '../panel/src/index.js'
import { invokeJson, TEST_OWNER } from '../panel/test/mock-http.mjs'
import * as React from '../panel/test/mini-react.mjs'

const session='web:alpha'
const scope={session,turnId:'assistant-1',turn:1,seq:14}
const question='昨天给纸船取了什么名字？'
const fact='昨天的纸船取名青枝风铃。'
const options={embedMode:'off',modelEnabled:false,backupEnabled:false,sleepEnabled:false,
  speakEnabled:false,museEnabled:false,archiveAfterDays:1,liveMoodEnabled:false}

function directory(t){
  const dataRoot=mkdtempSync(join(tmpdir(),'turn-memory-'))
  t.after(()=>rmSync(dataRoot,{recursive:true,force:true}))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify(options))
  return dataRoot
}

function flow(emit,address=scope){
  const event=(type,data,seq)=>emit({id:address.session},{type,data,seq})
  return {
    start:()=>event('turn/start',{turn:address.turn},1),
    input:(text,id='incoming')=>event('user/message',{id,role:'user',source:{kind:'user'},content:[{type:'text',text}]},2),
    answer:(changes={},seq=address.seq)=>event('assistant/message',{turn:address.turn,
      message:{id:address.turnId,role:'assistant',source:{kind:'model'},content:[{type:'text',text:'我在听。'}]},...changes},seq),
    end:(kind='completed',turn=address.turn)=>event('turn/end',{turn,reason:{kind}},address.seq+2),
  }
}

function fixture(t,address=scope){
  const dataRoot=directory(t)
  let time=Date.now()
  const open=()=>createBrain({dataRoot,now:()=>time})
  const brain=open()
  const nerve=createNerve({brain,ctx:{},route})
  const close=()=>{nerve.stop();brain.studio.close();brain.store.close()}
  t.after(()=>{if(brain.store.isOpen)close()})
  const seed=(text=fact,where=address.session,age=0)=>brain.memory.add({layer:'contextual',session:where,
    content:'['+where+'] '+text,tags:['origin:user','record:speech'],createdAt:time-age}).id
  async function enter(message=question){
    const f=flow(nerve.handleEvent,address)
    await f.start()
    await f.input(message)
    const id=brain.store.prepare('SELECT memory_id AS id FROM experiences ORDER BY revision DESC LIMIT 1').get().id
    const req={windowId:address.session,message,excludeId:id}
    await brain.cognition.prime(message,req)
    return {...f,id,render:()=>brain.cognition.renderBrief(req)}
  }
  return {brain,nerve,seed,enter,open,close,advance:ms=>{time+=ms}}
}

test('只记录真正进入最终参考的节点、实际写入和触达；详情只读，重启不回放',async t=>{
  const {brain,seed,enter,open,close}=fixture(t)
  const old=seed(), step=await enter()
  const brief=step.render()
  assert.match(brief,/青枝风铃/)
  assert.ok(!brief.includes(old))
  await brain.cognition.recall({windowId:session,message:'无关的诊断查询'})
  const saved='我喜欢雨后的风，也爱在傍晚听竹叶沙沙响。'
  await step.answer({message:{id:scope.turnId,role:'assistant',source:{kind:'model'},content:[{type:'text',text:saved}]}})
  const memory=brain.turnMemory
  assert.equal(memory.lookup(scope),null)
  await step.end()
  const row=memory.lookup(scope)
  assert.deepEqual(Object.keys(row).sort(),['read','touched','turnId','wrote'])
  assert.deepEqual(row.read,[{id:old,layer:'recent',archived:false}])
  assert.deepEqual(row.touched,[old])
  const reply=brain.store.prepare('SELECT id FROM nodes WHERE content=?').get(saved)
  assert.ok(reply)
  assert.deepEqual(row.wrote.map(w=>w.id),[step.id,reply.id])
  assert.ok(row.wrote.every(w=>w.layer==='recent'))
  for(const forbidden of [fact,saved,question,session])assert.ok(!JSON.stringify(row).includes(forbidden))
  for(const mismatch of [{session:'web:other'},{turnId:'assistant-2'},{turn:2},{seq:15}]){
    assert.equal(memory.lookup({...scope,...mismatch}),null)
    assert.equal(memory.item(old,{...scope,...mismatch}),null)
  }
  assert.equal(memory.item(seed('无关条目'),scope),null)
  assert.equal(brain.memory.get(old).access_count,1)
  for(let i=0;i<5;i++){
    assert.deepEqual(memory.lookup(scope),row)
    assert.equal(memory.item(old,scope).content,fact)
  }
  assert.equal(brain.memory.get(old).access_count,1)
  brain.watchdog.snapshot()
  close()
  const restarted=open()
  try{
    assert.equal(restarted.watchdog.restore().ok,true)
    assert.equal(restarted.turnMemory.lookup(scope),null)
    assert.equal(restarted.turnMemory.item(old,scope),null)
  }finally{restarted.studio.close();restarted.store.close()}
})

test('诊断与预取不算使用；工具中间正文不单列，只有最终回复能领回执',async t=>{
  const {brain,seed,enter}=fixture(t)
  const old=seed(),step=await enter()
  const tool={message:{id:'tool-step',source:{kind:'model'},
    content:[{type:'text',text:'我喜欢雨后的竹叶。'},{type:'tool-call'}]}}
  await step.answer(tool,scope.seq-1)
  await step.answer()
  await step.answer(tool,scope.seq-1)
  await step.end()
  assert.equal(brain.turnMemory.lookup({...scope,turnId:'tool-step'}),null)
  const receipt=brain.turnMemory.lookup(scope)
  assert.deepEqual(receipt.read,[])
  assert.deepEqual(receipt.touched,[])
  assert.deepEqual(receipt.wrote,[{id:step.id,layer:'recent'}])
  assert.equal(brain.memory.get(old).access_count,0)
})

for(const reason of ['aborted','error','completed']) {
  test('工具步骤后只有正常交付的最后一份正文可学习 '+reason,async t=>{
    const {brain,seed,enter}=fixture(t)
    const old=seed()
    const step=await enter()
    assert.match(step.render(),/青枝风铃/)
    const count=brain.memory.count()
    const before=brain.psyche.habits()
    const answer=(id,seq,text)=>step.answer({message:{id,source:{kind:'model'},content:[{type:'text',text}]}},seq)
    await answer('earlier',scope.seq-1,'抱歉，我答应下周三陪你去看展。')
    await answer(scope.turnId,scope.seq,'我答应下周四陪你去看海。')
    assert.equal(brain.memory.count(),count)
    assert.equal(brain.memory.get(old).access_count,0)
    assert.equal(brain.consequence.pending(),false)
    await step.end(reason)
    const ok=reason==='completed'
    assert.equal(brain.memory.get(old).access_count,Number(ok))
    assert.equal(brain.consequence.pending(),ok)
    assert.equal(brain.memory.count(),count+Number(ok))
    if (!ok) assert.deepEqual(brain.psyche.habits(),before)
    assert.equal(brain.memory.all().some(n=>n.content.includes('看展')),false)
    assert.equal(brain.memory.all().some(n=>n.content.includes('看海')),ok)
  })
}

for(const reason of ['aborted','error','wrong-turn','different-end','interrupted','no-id','other-source','tool-only']){
  test('无可信的已完成回复就不发回执 '+reason,async t=>{
    const {brain,seed,enter}=fixture(t)
    seed()
    const step=await enter()
    step.render()
    const message={source:{kind:'model'},content:[{type:'text',text:'未完成。'}]}
    const changes={
      'wrong-turn':{turn:5},interrupted:{interrupted:true},'no-id':{message},
      'other-source':{message:{...message,id:scope.turnId,source:{kind:'schedule'}}},
      'tool-only':{message:{...message,id:scope.turnId,content:[{type:'tool-call'}]}},
    }
    await step.answer(changes[reason])
    await step.end(['aborted','error'].includes(reason)?reason:'completed',reason==='different-end'?8:scope.turn)
    assert.equal(brain.turnMemory.lookup(scope),null)
  })
}

test('明示翻档只读原会话档案，撤回后不返回原文、编号或触达记录',async t=>{
  const {brain,seed,enter}=fixture(t)
  const old=seed(fact,session,120*86400000)
  assert.equal(brain.memory.vault.sweepArchive().moved,1)
  const step=await enter('请查档案：青枝风铃')
  assert.match(step.render(),/Archive User/)
  await step.answer()
  await step.end()
  const view=brain.turnMemory
  assert.deepEqual(view.lookup(scope),{turnId:scope.turnId,read:[{id:old,layer:'archive',archived:true}],wrote:[],touched:[]})
  assert.equal(view.item(old),null)
  assert.equal(view.item(old,scope).content,fact)
  assert.equal(view.item(old,{...scope,session:'web:other'}),null)
  assert.ok(brain.memory.vault.withdraw(old).ok)
  assert.equal(view.lookup(scope),null)
  assert.equal(view.item(old,scope),null)
})

test('撤销绑定、撤回和过期都在读取时重新核对',async t=>{
  const {brain,seed,enter,advance}=fixture(t)
  brain.config.privateSessionGroups=[[session,'web:beta']]
  const old=seed(fact,'web:beta')
  const step=await enter()
  assert.match(step.render(),/青枝风铃/)
  await step.answer()
  await step.end()
  assert.equal(brain.turnMemory.item(old,scope).content,fact)
  brain.config.privateSessionGroups=[]
  assert.deepEqual(brain.turnMemory.lookup(scope).read,[])
  assert.equal(brain.turnMemory.item(old,scope),null)
  advance(30*60_000)
  assert.equal(brain.turnMemory.lookup(scope),null)
  assert.equal(brain.turnMemory.item(step.id,scope),null)
})

test('群聊不生成私聊入口，敏感内容不提供详情',async t=>{
  const room={...scope,session:'onebot-group-test'}
  const {brain,seed,enter}=fixture(t,room)
  const step=await enter()
  await step.answer()
  await step.end()
  assert.equal(brain.turnMemory.lookup(room),null)
  assert.equal(brain.turnMemory.item(step.id),null)
  assert.equal(brain.turnMemory.item(seed('这是一次验证码校验',session)),null)
})

test('两窗使用相同的助手编号时分别绑定，禁用、沉寂及删除后不能读取正文',async t=>{
  const {brain,nerve}=fixture(t)
  const other={...scope,session:'web:other'}
  for(const s of [scope,other]){
    const f=flow(nerve.handleEvent,s)
    await f.start();await f.input(s===scope?'墨竹叶':'蓝风铃');await f.answer();await f.end()
  }
  const memory=brain.turnMemory
  const a=memory.lookup(scope).wrote[0].id
  const b=memory.lookup(other).wrote[0].id
  assert.notEqual(a,b)
  assert.equal(memory.item(a,other),null)
  assert.equal(memory.item(b,scope),null)
  for(const setting of ['engineEnabled','stateInjectEnabled']){
    brain.config[setting]=false
    assert.equal(memory.lookup(scope),null)
    assert.equal(memory.item(a,scope),null)
    brain.config[setting]=true
  }
  brain.memory.silence(a)
  assert.equal(memory.item(a),null)
  assert.equal(memory.lookup(scope),null)
  brain.store.prepare('DELETE FROM nodes WHERE id=?').run(b)
  assert.equal(memory.item(b,other),null)
  assert.equal(memory.lookup(other),null)
})

test('单次请求扩展拒收参考时不记为读取，不触达节点',async t=>{
  const {brain,seed,enter}=fixture(t)
  const old=seed(),step=await enter()
  let context
  const section=createSection({cognition:brain.cognition})
  const release=section.register({systemPrompt:{context:f=>{context=f},refreshContext(){},section(){}}})
  await section.prime(session,question,step.id)
  context.text({session:{id:session},lianxiRequest:{version:1,phase:'request',accept(){throw Error('not accepted')}}})
  await step.answer()
  await step.end()
  assert.deepEqual(brain.turnMemory.lookup(scope).read,[])
  assert.equal(brain.memory.get(old).access_count,0)
  await release()
})

test('实际 HTTP 路由仅允许同源 owner。单条无会话元数据，撤回后立即 404',async t=>{
  const routes=new Map(), callbacks={},off=[]
  await apply({
    effect:fn=>{const dispose=fn();if(typeof dispose==='function')off.push(dispose)},
    on:(type,fn)=>{callbacks[type]=fn;return ()=>{delete callbacks[type]}},
    agents:{list:()=>[]},webServer:{register:r=>{routes.set(r.path,r);return ()=>routes.delete(r.path)}},
  },{engineRoot:join(import.meta.dirname,'../engine'),dataRoot:directory(t)})
  t.after(async()=>{for(const dispose of off.reverse())await dispose()})
  const f=flow(callbacks['session/event'])
  await f.start()
  await f.input(fact)
  await f.answer()
  await f.end()
  const call=(params,peer=TEST_OWNER,init={})=>invokeJson(routes.get('/api/lianxi/memory-vault'),
    new Request('https://panel.invalid/api/lianxi/memory-vault?'+new URLSearchParams(params),init),peer)
  const endpoint={view:'turn',...scope}
  const {body}=await call(endpoint)
  assert.equal(body.receipt.turnId,scope.turnId)
  const id=body.receipt.wrote[0].id
  const item={view:'item',id}
  for(const query of [item,endpoint]){
    for(const [peer,headers] of [[{principal:{kind:'member'}},{}],[{},{}],[TEST_OWNER,{origin:'https://other.invalid'}],
      [TEST_OWNER,{'sec-fetch-site':'cross-site'}],[{...TEST_OWNER,signal:AbortSignal.abort()},{}]]){
      const result=await call(query,peer,{headers})
      assert.equal(result.status,403)
      assert.deepEqual(result.body,{ok:false,reason:'forbidden'})
    }
  }
  for(const malformed of [{...endpoint,seq:'x'},{...endpoint,unused:1},{...item,turn:1}]){
    assert.equal((await call(malformed)).status,400)
  }
  for(const params of [item,{...item,...scope}]){
    const r=await call(params)
    assert.equal(r.body.item.content,fact)
    assert.ok(!JSON.stringify(r.body).includes(session))
  }
  const remove=await call({},TEST_OWNER,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({action:'withdraw',id})})
  assert.equal(remove.status,200)
  for(const params of [item,{...item,...scope},{...item,id:'not-present'}]){
    const r=await call(params)
    assert.equal(r.status,404)
    assert.deepEqual(r.body,{ok:false,reason:'withdrawn-or-unavailable'})
  }
  assert.ok(!JSON.stringify((await call(endpoint)).body).includes(id))
  const another={...scope,turn:2,seq:25,turnId:'second'}
  const second=flow(callbacks['session/event'],another)
  await second.start();await second.input('银杏树下有风。','new');await second.answer();await second.end()
  const address={view:'turn',...another}
  assert.ok((await call(address)).body.receipt)
  for(const engineEnabled of [false,true]){
    const url='https://panel.invalid/api/lianxi/config'
    const r=await invokeJson(routes.get('/api/lianxi/config'),new Request(url,{method:'POST',
      headers:{'content-type':'application/json'},body:JSON.stringify({patch:{engineEnabled}})}),TEST_OWNER)
    assert.equal(r.status,200)
    assert.equal((await call(address)).body.receipt,null)
  }
})

function browser(t){
  React.resetInstances()
  t.after(()=>React.unmountAll())
  let bundle,component,dict,listener
  const calls=[]
  class Stream {
    addEventListener(type,fn){if(type==='message')listener=fn}
    close(){listener=null}
  }
  const window={location:{origin:'https://panel.invalid'},__ModuleLoader__:{load:x=>{bundle=x}}}
  const document={baseURI:'https://panel.invalid/ui/',head:{appendChild(){}},querySelector:()=>null,
    createElement:()=>({dataset:{}}),addEventListener(){},removeEventListener(){}}
  const fetch=(url,params)=>{
    const pending=Promise.withResolvers()
    calls.push({url,params,send:(body,status=200)=>pending.resolve(Response.json(body,{status}))})
    return pending.promise
  }
  new Function('window','document','fetch','EventSource',readFileSync(new URL('../panel/client.js',import.meta.url),'utf8'))(
    window,document,fetch,Stream)
  const tr=(key,params={})=>dict.en[key].replace(/\{(\w+)\}/g,(_,k)=>params[k])
  bundle.factory(()=>React).apply({
    locale:{register:(_,d)=>{dict=d},bind:()=>tr},effect:fn=>fn(),sidebarRightTabs:{register(){}},
    slots:{inject:(_,fn)=>fn(),register:(entry,fn)=>{if(entry.name==='conversation.chat.turnTail')component=fn}},
  })
  const props={sessionId:session,seq:14,t:tr,turn:{turn:1,status:'closed',
    end:{data:{turn:1,reason:{kind:'completed'}}},data:{get:key=>key==='turn-tail'?{closing:{finalNode:{
      messageId:scope.turnId,turn:1,seq:14}}}:undefined}}}
  return {props,calls,render:extra=>React.renderToTree(component,{...props,...extra}),
    frame:(status,reason)=>listener({data:JSON.stringify({type:'status',status,reason})}),
    hasStream:()=>!!listener}
}

const settle=()=>new Promise(resolve=>setImmediate(resolve))
const summary={ok:true,view:'turn',receipt:{turnId:scope.turnId,read:[{id:'prior',archived:false,layer:'recent'}],wrote:[],touched:['prior']}}
const findButton=el=>!el?.children?null:el.type==='button'?el:el.children.map(findButton).find(Boolean)
const asText=node=>typeof node==='string'?node:node?.children.map(asText).join(' ')

test('网页只显示终答所属的同源图片，允许关闭记忆条且权限收回后不能保留预览',async t=>{
  const ui=browser(t)
  const artwork={turnId:scope.turnId,id:'p42',source:'lianxi',local:true,medium:'service',title:'月落'}
  const state={studio:true,config:{engineEnabled:true,stateInjectEnabled:false},paintings:{count:1}}
  ui.render()
  ui.frame(state)
  assert.equal(ui.calls.length,1)
  ui.calls[0].send({ok:true,receipt:null,artwork})
  await settle()
  const row=ui.render()
  assert.equal(row.props['data-lianxi-turn-art'],'p42')
  assert.equal(row.children[0].props.href,'/ui/api/lianxi/painting?id=p42')
  assert.equal(row.children[0].children[0].props.alt,'月落')
  ui.frame({...state,paintings:{count:0}})
  assert.equal(ui.render(),null)
  for(const forged of [{id:'../image'},{turnId:'other'},{local:false},{source:'owner'},{imported:true}]) {
    ui.frame({...state,studio:false})
    ui.frame(state)
    ui.calls.at(-1).send({ok:true,receipt:null,artwork:{...artwork,...forged}})
    await settle()
    assert.equal(ui.render(),null)
  }
})

test('真实回合扩展点只接受可核对的私聊；普通成员、跨窗口和群聊不发起摘要读取',async t=>{
  const ui=browser(t)
  for(const bad of [{sessionId:'onebot-group-example'},{sessionId:'dsh-onebot-group-123'},{seq:13},{turn:{...ui.props.turn,status:'open'}},
    {turn:{...ui.props.turn,data:{get:()=>({closing:null})}}}]){
    assert.equal(ui.render(bad),null)
    assert.equal(ui.hasStream(),false)
  }
  assert.equal(ui.render(),null)
  ui.frame({studio:false})
  assert.equal(ui.calls.length,0)
  ui.frame({studio:true})
  const {url,params,send}=ui.calls[0]
  assert.ok(url.startsWith('/ui/api/lianxi/memory-vault?view=turn&'))
  assert.equal(params.mode,'same-origin')
  assert.equal(params.cache,'no-store')
  const q=new URL(url,'https://panel.invalid').searchParams
  assert.equal(q.get('session'),session)
  assert.equal(q.get('turnId'),scope.turnId)
  ui.frame({studio:false})
  assert.equal(params.signal.aborted,true)
  send(summary)
  await settle()
  assert.equal(ui.render(),null)
})

test('详情按需读取。等待中撤权、引擎停用或其他窗口撤回都不恢复旧文',async t=>{
  const ui=browser(t)
  ui.render()
  ui.frame({studio:true})
  ui.calls[0].send(summary)
  await settle()
  assert.match(asText(ui.render()),/Read 1/)
  assert.doesNotMatch(asText(ui.render()),/prior/)
  findButton(ui.render()).props.onClick()
  assert.equal(ui.calls.length,1)
  const details=()=>findButton(ui.render().children[1]).props.onClick()
  details()
  const first=ui.calls.at(-1)
  assert.ok(first.url.includes('view=item&id=prior&session='))
  ui.frame({studio:false})
  assert.ok(first.params.signal.aborted)
  first.send({ok:true,item:{id:'prior',content:fact}})
  await settle()
  assert.equal(ui.render(),null)
  ui.frame({studio:true})
  ui.calls.at(-1).send(summary)
  await settle()
  findButton(ui.render()).props.onClick()
  details()
  ui.calls.at(-1).send({ok:true,item:{id:'prior',content:fact}})
  await settle()
  assert.match(asText(ui.render()),/青枝风铃/)
  ui.frame({studio:true},'memory')
  assert.equal(ui.render(),null)
  ui.calls.at(-1).send(summary)
  await settle()
  assert.doesNotMatch(asText(ui.render()),/青枝风铃/)
  findButton(ui.render()).props.onClick()
  details()
  ui.calls.at(-1).send({ok:false,reason:'withdrawn-or-unavailable'},404)
  await settle()
  assert.match(asText(ui.render()),/unavailable/)
  assert.doesNotMatch(asText(ui.render()),/prior|青枝风铃/)
  ui.frame({studio:true,config:{engineEnabled:false}})
  assert.equal(ui.render(),null)
})
