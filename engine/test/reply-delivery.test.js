// 合成固定候选，只验证请求交付、工具续步和回执，不评估检索质量。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBrain} from '../src/core/brain.js'
import {memoryMetadata} from '../src/memory/memory.js'
import {createSection,SECTION_NAME} from '../../panel/src/cognition.js'
import {requestBrief} from '../../panel/src/lianxi-request.mjs'

const session='web:a',other='web:b',message='明天在哪儿碰头？'
const answer='我们约好明天下午三点在梧桐桥碰头。'
const key={session,turnId:'reply',turn:3,seq:14}
async function fixture(t,origin=session) {
  const root=mkdtempSync(join(tmpdir(),'delivered-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',backupEnabled:false,
    privateSessionGroups:[[session,other]],liveMoodEnabled:false,selfEvolutionEnabled:true}))
  const b=createBrain({dataRoot:root,chatFetch:()=>assert.fail('offline')})
  const life=new AbortController(),frame=new AbortController()
  const id=b.memory.add({session:origin,content:'['+origin+'] '+answer,tags:['origin:user','record:speech']}).id
  b.learn.recall=()=>[{...memoryMetadata(b.memory.get(id)),id,content:answer,score:1}]
  const entry=await b.receive({windowId:session,eventId:'user',payload:message,turnSignal:life.signal,meaning:new Map()})
  let render,offered=0
  const section=createSection({cognition:b.cognition,config:b.config,skillHint:(_,offer)=>{
    offer?.(()=>offered++)
    return 'Answer directly.'
  }})
  const stop=section.register({systemPrompt:{context(v){render=v.text;return ()=>{}},refreshContext(){}}})
  t.after(async()=>{await stop();b.studio.close();b.store.close();rmSync(root,{recursive:true,force:true})})
  await section.prime(session,message,entry.memoryId,frame.signal,life.signal)
  function prepare() {
    const request=requestBrief(session,{signal:frame.signal,turn:key.turn})
    render({session,signal:frame.signal,lianxiRequest:request.slot})
    return ()=>request.project([])
  }
  async function finish(){
    b.noteReply(answer,{windowId:session,excludeId:entry.memoryId,eventId:key.turnId})
    await b.endTurn(session,key)
    return b.turnMemory.lookup(key)
  }
  const saved=()=>b.store.prepare('SELECT id FROM nodes WHERE session=? AND content=?').get(session,answer)
  return {b,id,section,prepare,finish,saved,frame,excludeId:entry.memoryId,offered:()=>offered,
    snapshot:()=>render({session,signal:frame.signal})}
}

test('首步交付了绑定窗口的预约，工具续步临发解绑后不能当成本地独立答复保存',async t=>{
  const f=await fixture(t,other)
  const first=f.prepare()()
  assert.match(JSON.stringify(first),/梧桐桥/)
  assert.ok(!JSON.stringify(first).includes(f.id))
  const follow=f.prepare()
  f.b.config.privateSessionGroups=[]
  assert.deepEqual(follow(),[])
  assert.equal(f.offered(),1)
  await f.finish()
  assert.equal(f.saved(),undefined)
  assert.equal(f.b.memory.get(f.id).access_count,0)
})

for(const kind of ['preview','unprojected','failed','admitted','discarded-snapshot']){
  test('只登记实际送入请求或旧宿主确认的引文 '+kind,async t=>{
    const f=await fixture(t)
    if (kind==='preview') f.section.render(session,f.frame.signal)
    else if(kind==='unprojected') f.prepare()
    else if(kind==='failed'){
      const project=f.prepare()
      f.frame.abort()
      assert.deepEqual(project(),[])
    }else{
      const text=f.snapshot()
      assert.match(text,/梧桐桥/)
      f.section.admitted(session,{kind:'runtime-context',form:'snapshot',sections:[
        {name:SECTION_NAME,text:kind==='admitted'?text:'different'},
      ]})
    }
    const expected=kind==='admitted'?1:0
    const receipt=await f.finish()
    assert.equal(receipt.read.length,expected)
    assert.equal(f.b.memory.get(f.id).access_count,expected)
    assert.equal(f.offered(),expected)
    assert.ok(f.saved())
  })
}

test('重复续步及缓存清理保留一次有效本窗引用，仍可正常写入',async t=>{
  const f=await fixture(t)
  for(let i=0;i<3;i++)assert.match(JSON.stringify(f.prepare()()),/梧桐桥/)
  f.b.cognition.forgetEvidence(session)
  const receipt=await f.finish()
  assert.deepEqual(receipt.read.map(x=>x.id),[f.id])
  assert.deepEqual(receipt.touched,[f.id])
  assert.equal(f.b.memory.get(f.id).access_count,1)
  assert.ok(f.saved())
})

test('预取与诊断槽被其他窗口挤满后，正式回合仍持有已送达的跨窗编号',async t=>{
  const f=await fixture(t,other)
  assert.match(JSON.stringify(f.prepare()()),/梧桐桥/)
  for(let i=0;i<101;i++){
    const windowId='diagnostic-'+i
    f.b.config.privateSessionGroups=[[windowId,other]]
    const req={windowId,excludeId:'other-'+i,message}
    await f.b.cognition.prime(message,req)
    assert.match(f.b.cognition.renderBrief(req),/梧桐桥/)
  }
  f.b.config.privateSessionGroups=[]
  await f.finish()
  assert.equal(f.saved(),undefined)
})

test('临发时同文来源发生替换，只记实际通过复核的编号',async t=>{
  const f=await fixture(t)
  const project=f.prepare()
  const old=f.b.memory.get(f.id)
  const replacement=f.b.memory.add({content:old.content,session,tags:old.tags,createdAt:old.createdAt}).id
  f.b.learn.recall=()=>[{...memoryMetadata(old),id:replacement,content:answer,score:1}]
  await f.b.cognition.prime(message,{windowId:session,excludeId:f.excludeId})
  assert.match(JSON.stringify(project()),/梧桐桥/)
  const receipt=await f.finish()
  assert.deepEqual(receipt.read.map(r=>r.id),[replacement])
  assert.equal(f.b.memory.get(f.id).access_count,0)
  assert.equal(f.b.memory.get(replacement).access_count,1)
})
