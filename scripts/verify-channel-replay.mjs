// 只回放本文件的合成事件。没有实例路径、接收账号或网络选项。
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mock} from 'node:test'
import {setImmediate as next} from 'node:timers/promises'
import {boot} from '../engine/src/index.js'
import {eventKey} from '../engine/src/core/experience.js'
import * as route from '../engine/src/core/nerve-route.js'
import {oneBotMediaSource} from '../panel/src/media.js'
import {createNerve} from '../panel/src/nerve.js'
import {registerOneBotTransport} from '../panel/src/nerve-delivery.js'
import {registerPaint} from '../panel/src/paint.js'

assert.equal(process.argv.length,2,'只允许无参数运行')
const dataRoot=mkdtempSync(join(tmpdir(),'lx-channel-'))
const web='web:fixture', qq='onebot-private-123-fixture'
const inbox=[],listeners=new Map()
const agents=[web,qq].map(id=>{
  const events=[]
  return {events,session:{id,snapshotEvents:()=>events.slice()},status:'idle',followup(message){inbox.push({id,message})}}
})
const ctx={agents:{list:()=>agents},tools:{register:t=>t},
  on(name,fn){listeners.set(name,fn);return ()=>listeners.delete(name)}}
const text=value=>({type:'text',text:value})
const message=(id,body)=>({role:'user',id,source:{kind:'user'},content:[text(body)]})
const incoming=(mid,body,blocks=[])=>({
  role:'user',id:'host-'+mid,source:{kind:'plugin:dsh-onebot',
    lianxiMedia:oneBotMediaSource({chatId:'private:123',userId:'123',messageId:mid},blocks)},
  content:[text('[09:30] <user_message qq="123" nickname="Fixture" mid="'+mid+'">\n'+body+'\n</user_message>')],
})
let service,brain,nerve,grant,summary,turn=0,posts=0,external=0,drafts=0,at=Date.UTC(2026,8,1,12)
const offline=()=>{external++;throw Error('offline')}
const fetchGuard=mock.method(globalThis,'fetch',offline)
const off=registerOneBotTransport({ready:s=>s===agents[1].session,begin(s,g){grant=g}})
function open(){
  const draw=mock.method(Math,'random',()=>0)
  try {
    service=boot({dataRoot,now:()=>at,chatFetch:offline,paintLookup:offline,paintFetch:async(url,init)=>{
      assert.equal(url,'https://art.invalid/v1/images/generations')
      assert.equal(init.method,'POST')
      if (++posts!==1) throw Error('synthetic disconnect')
      const png=readFileSync(new URL('../assets/icon-180.png',import.meta.url))
      return Response.json({data:[{b64_json:png.toString('base64')}]})
    }})
  } finally {draw.mock.restore()}
  brain=service.brain
  brain.model.connected=()=>true
  brain.llm.useProvider((_,opts)=>{
    assert.equal(opts.purpose,'spontaneous')
    drafts++
    return drafts===1?'记得给花浇水。':'今天过得怎么样？'
  })
  nerve=createNerve({ctx,brain,route})
  nerve.start()
}
function restart(){
  nerve.stop()
  assert.ok(service.stop())
  open()
  assert.ok(service.restored.ok)
}
function event(agent,type,data){
  const entry={seq:agent.events.length,type,data}
  agent.events.push(entry)
  return nerve.handleEvent(agent.session,entry)
}
async function step(agent,m){
  const emit=(type,data)=>event(agent,type,data)
  const messages=[m]
  await emit('agent/inbox/spliced',{target:'next-turn',start:0,inserted:messages})
  await emit('turn/start',{turn:++turn})
  const result=await listeners.get('agent/pre-step')({agent,turn,step:1,messages,signal:new AbortController().signal},
    async()=>({kind:'enter',messages}))
  for (const entry of result.messages) await emit('user/message',entry)
  return result.messages.length
}
async function finish(agent,body='好的。'){
  if (body) await event(agent,'assistant/message',{turn,step:1,message:{
    id:'reply-'+turn,source:{kind:'model'},content:[text(body)]}})
  await event(agent,'turn/end',{turn,reason:{kind:'completed'}})
}
async function trigger(desire=false){
  if (desire) for(let i=0;i<4;i++) brain.loop.want('问候对方',{amount:1})
  at+=60_000
  await brain.tickAll()
  at++
  await brain.tickAll()
  await next()
  await nerve.drainSpeak()
}
try {
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    timezone:'UTC',modelEnabled:false,modelJudgeEnabled:false,museEnabled:false,
    sleepEnabled:false,backupEnabled:false,embedMode:'off',speakEnabled:true,
    speakStart:'08:00',speakEnd:'22:00',quietStart:'23:00',quietEnd:'06:00',
    imageEnabled:true,imageModel:'fixture',imageApiEndpoint:'https://art.invalid/v1',localDrawingEnabled:false,
  }))
  open()
  // 跨重启保留合成宿主事件，原窗、发送者和编号共同决定能否撤回。
  const [page,bot]=agents
  const seen=mid=>brain.experience.seen(eventKey(qq,'onebot:'+mid))
  for (const mid of ['28','29']) {
    assert.equal(await step(bot,incoming(mid,'在呢。')),1)
    assert.ok(seen(mid))
    await finish(bot)
  }
  const image={type:'image',data:{file:'fixture.png'}}
  const caption=incoming('32','[图片]',[image,{type:'text',data:{text:'窗前有一盆花。'}}])
  assert.equal(await step(bot,incoming('31','[图片]',[image])),1)
  assert.equal(seen('31').memoryId,null)
  await finish(bot)
  assert.equal(await step(bot,caption),1)
  const original=seen('32').memoryId
  assert.equal(brain.memory.get(original).content,'['+qq+'] 窗前有一盆花。')
  await finish(bot)
  const recall=user_id=>listeners.get('lianxi/media-recall')({agent:bot,event:{
    post_type:'notice',notice_type:'friend_recall',user_id,message_id:32}})
  recall(456)
  assert.equal(brain.memory.isDetached(original),false)
  recall(123)
  assert.equal(brain.memory.isDetached(original),true)
  restart()
  const recalled=await step(bot,{...caption,id:'replay'})
  assert.equal(recalled,0)
  assert.equal(brain.memory.isDetached(original),true)
  await finish(bot,null)
  // 只有原会话的单次传输许可可以报告网关受理。
  assert.equal(await step(bot,incoming('33','请提醒我浇花。')),1)
  await finish(bot)
  await trigger()
  assert.equal(inbox.length,1)
  const [{id,message:contact}]=inbox
  assert.equal(id,qq)
  const status=()=>brain.speakStatus(contact.id,qq)
  assert.equal(status().state,'queued')
  assert.equal(await step(bot,contact),1)
  assert.equal(status().state,'processing')
  await finish(bot,'记得给花浇水。')
  assert.equal(status().state,'output')
  const wrongWindow=nerve.transportReceipt(page.session,{id:contact.id,state:'sent'})
  assert.equal(wrongWindow,false)
  assert.equal(grant.report('delivered'),false)
  assert.equal(grant.canSend('记得给花浇水。'),true)
  assert.equal(grant.canSend('第二次'),false)
  assert.equal(grant.report('sent'),true)
  assert.equal(grant.report('sent'),false)
  assert.equal(status().state,'sent')
  assert.equal(status().deliveredAt,null)
  restart()
  assert.equal(status().state,'sent')
  const replayed=await step(bot,incoming('33','请提醒我浇花。'))
  assert.equal(replayed,0)
  await finish(bot,null)
  // 越过主动联系冷却，模拟有问候的念头，未向外部模型发请求。
  at+=5*3600_000
  assert.equal(await step(page,message('fresh','在呢。')),1)
  await finish(page)
  await trigger(true)
  assert.equal(inbox.length,2)
  assert.equal(inbox[1].id,web)
  restart()
  const pending=brain.speakStatus(inbox[1].message.id,web)
  assert.equal(pending.state,'unknown')
  await nerve.drainSpeak()
  assert.equal(brain.pendingSpeak(),0)
  assert.equal(inbox.length,2)
  // 第一张用仓库图标模拟服务原图，第二次提交模拟断线，第三次应被拦截。
  brain.saveSecret('image','synthetic-only')
  const idea={title:'窗前',prompt:'微风拂过一片嫩绿的竹林，清晨水彩。'}
  const paint=async mid=>{
    assert.equal(await step(page,message(mid,'请画一张竹林。')),1)
    const reply=await registerPaint(ctx,brain).execute(idea,{agent:page,signal:new AbortController().signal})
    await finish(page)
    return reply
  }
  assert.match(await paint('first'),/Original artwork saved/)
  const scope={session:web,turnId:'reply-'+turn,turn,seq:page.events.at(-2).seq}
  assert.equal(brain.studio.turnPainting(scope)?.medium,'service')
  assert.equal(brain.studio.turnPainting({...scope,session:qq}),null)
  assert.match(await paint('second'),/unknown/)
  const {state,issue}=brain.studio.run({action:'drafts.list'}).latest
  assert.equal(state,'unknown')
  assert.equal(issue,'network')
  restart()
  assert.match(await paint('third'),/No new request sent/)
  assert.equal(brain.studio.turnPainting(scope)?.medium,'service')
  const saved=brain.studio.run({action:'paintings.list'}).total
  assert.equal(saved,1)
  assert.equal(posts,2)
  assert.equal(external,0)
  assert.equal(drafts,2)
  summary={mode:'synthetic',external,
    admittedAfterRecall:recalled,admittedAfterReplay:replayed,
    contact:{drafts,handed:inbox.length,qq:status().state,wrongWindow,interrupted:pending.state,pending:brain.pendingSpeak()},
    paint:{posts,saved,state,issue},
    unverified:['realInbound','unpromptedContact','deviceDelivery','humanConfirmation','tone','provider','billing']}
} finally {
  off()
  nerve?.stop()
  service?.stop()
  rmSync(dataRoot,{recursive:true,force:true})
  fetchGuard.mock.restore()
}
console.log(JSON.stringify(summary))
