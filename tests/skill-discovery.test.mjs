import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,writeFileSync,rmSync,readFileSync,readdirSync,existsSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../engine/src/core/brain.js'
import {reviewScore,reviewSignal,triage} from '../engine/src/core/skill-signals.js'

const rule='以后每次修复问题，先复现，再定位原因，改完后跑回归测试。'
const reply='我会先复现，再定位原因，最后说明测试结果。'
const owner={principal:{kind:'owner'}}
const a='browser-lab-a', b='onebot-private-76'

function fixture(t,patch={},host=false) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-review-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({engineEnabled:true,modelEnabled:false,
    modelJudgeEnabled:false,chatAutoConnect:false,embedMode:'off',sleepEnabled:false,speakEnabled:false,
    backupEnabled:false,reviewEnabled:true,auditEnabled:true,selfEvolutionEnabled:true,skillDailyLimit:30,
    timezone:'UTC',...patch}))
  let now=Date.UTC(2026,3,1,10)
  const hostSkillRoot=host ? join(dataRoot,'fixture-dsh','skills') : undefined
  const open=()=>createBrain({dataRoot,hostSkillRoot,now:()=>now,chatFetch(){assert.fail('offline')}})
  let brain=open()
  const close=()=>{brain.studio.close();brain.store.close()}
  t.after(()=>{close();rmSync(dataRoot,{recursive:true,force:true})})
  const state=()=>brain.skillEvolution.overview(owner).state
  const say=async(question,answer=reply,{windowId=a,tools=[],cancel=false,id=randomUUID()}={})=>{
    const ctrl=new AbortController()
    now+=2000
    const rec=await brain.receive({windowId,eventId:id,payload:question,turnSignal:ctrl.signal})
    if (rec.duplicate) return rec
    for (const [kind,ok] of tools) brain.noteToolOutcome(windowId,{kind,ok},ctrl.signal)
    const eventId=randomUUID()
    brain.noteReply(answer,{windowId,eventId,excludeId:rec.memoryId})
    await brain.endTurn(windowId,cancel?undefined:{turnId:eventId,turn:1,seq:1})
    return rec
  }
  const act=(action,row,fields={})=>brain.skillEvolution.author({scope:'global',id:row.id,revision:row.revision,action,...fields},owner)
  const suggestions=()=>state().authored.items.filter(r=>r.suggestion)
  return {state,say,act,suggestions,hostSkillRoot,get brain(){return brain},advance:ms=>now+=ms,restart(){close();brain=open()}}
}

test('复盘分值来自真实活动，长文与多种工具均有上限。重复证据不抬高复用等级',()=>{
  assert.equal(reviewScore(1,49,[]),1)
  assert.equal(reviewScore(2,150,[]),5)
  assert.equal(reviewScore(1,10000,Array.from({length:32},(_,i)=>({kind:['read','write','coding','paint'][i%4]}))),8)
  const refs=[{revision:1,steps:8},{revision:2,steps:8},{revision:3,steps:4}]
  assert.deepEqual(triage([refs[0],refs[0]],.99),{level:'once',windows:1,steps:8})
  assert.equal(triage(refs,.79).level,'review')
  assert.equal(triage(refs,.8).level,'durable')
})

test('能区分长期做法、一次性要求、引用、否定、私人事实和无效的工具结果',()=>{
  const result=reviewSignal(rule,reply,[])
  assert.ok(result.signals.includes('directive'))
  assert.ok(result.signals.includes('procedure'))
  for(const q of ['这次修复问题先复现再测试，只这一次。','他说“'+rule+'”','不要把这条记成技能。'+rule,
    '如果以后写代码先备份再测试会好吗？','以后我每次都去公园，然后去买菜。','以后帮我记住这个密码，再测试一下。','我叫海风，喜欢白色。']) {
    assert.equal(reviewSignal(q,reply,[]),null,q)
  }
  assert.equal(reviewSignal('帮忙看看代码。','没找到。',[{kind:'read',ok:false}]),null)
  const recovery=reviewSignal('帮忙排查报错。','已更换查询路径。',[{kind:'search',ok:false},{kind:'read',ok:true}])
  assert.ok(recovery.signals.includes('recovery'))
})

test('强信号成为有依据的全局候选。先起草，不直接启用，原件撤回立即阻断',async t=>{
  const f=fixture(t)
  const rec=await f.say(rule)
  const [row]=f.suggestions()
  assert.equal(row.scope,'global')
  assert.equal(row.suggestion.level,'once')
  assert.equal(row.suggestion.windows,1)
  assert.equal(row.enabled,false)
  assert.equal(row.canAdopt,false)
  assert.equal(f.state().quota.used,1)
  assert.doesNotMatch(JSON.stringify(row),/browser-lab|以后每次修复|我会先复现|replyKey|memoryId|owner_hash/)
  assert.equal((await f.act('adopt',row,{confirmed:true})).ok,false)
  const draft=await f.act('prepare',row)
  assert.ok(draft.ok,draft.reason)
  const written=draft.state.authored.items[0]
  assert.match(written.draft.value.method,/复现.*定位.*测试/)
  assert.equal(written.draft.value.cases.some(c=>!c.apply),true)
  assert.equal(written.draft.value.cases.some(c=>c.apply),true)
  assert.equal(written.canAdopt,false)
  assert.equal(f.state().quota.used,2)
  f.restart()
  f.brain.memory.silence(rec.memoryId)
  assert.equal((await f.act('test',written)).reason,'withdrawn')
  assert.equal(f.state().quota.used,2)
  assert.equal(f.brain.audit.verify().ok,true)
})

test('同一原窗的重复建议只补依据；重投、群聊、未完成回复和临时要求不生成，忽略后冷却',async t=>{
  const f=fixture(t)
  await f.say(rule,reply,{cancel:true})
  await f.say(rule,reply,{windowId:'onebot-group-76'})
  await f.say('转述：'+rule)
  assert.equal(f.suggestions().length,0)
  const id=randomUUID()
  await f.say(rule,reply,{id})
  await f.say(rule,reply,{id})
  await f.say(rule)
  const [row]=f.suggestions()
  assert.equal(f.suggestions().length,1)
  assert.equal(row.suggestion.windows,2)
  assert.equal(f.state().quota.used,1)
  assert.equal((await f.act('dismiss',row,{confirmed:true})).ok,true)
  assert.equal(f.suggestions().length,0)
  await f.say(rule)
  assert.equal(f.suggestions().length,0)
  f.restart()
  await f.say(rule,reply,{windowId:b})
  assert.equal(f.suggestions().length,1)
  f.advance(8*86400e3)
  assert.equal(f.suggestions().length,0)
  assert.equal(f.state().quota.used,0)
})

const actions=[['read',true],['coding',true],['command',false],['read',true],['search',true],['command',true]]
const governed={skillAutoAdoptEnabled:true,skillModelReviewEnabled:true,dailyLimit:80,museEnabled:true}
const flush=async f=>{
  f.advance(23000)
  await f.brain.tickAll()
  for (let n=0;n<8;n++) await new Promise(resolve=>setImmediate(resolve))
}
function model(f,grade) {
  const prompts=[]
  f.brain.model.connected=()=>true
  f.brain.llm.useProvider(async prompt=>{
    prompts.push(prompt)
    const body=JSON.parse(prompt.split('\n').at(-1))
    if (prompt.startsWith('[skill-write-review]')) return JSON.stringify(grade ?? {propose:true,confidence:.91,evidence:[1,2,3]})
    if (prompt.startsWith('[skill-write-answer]')) return JSON.stringify({answers:body.cases.map((c,i)=>
      i?'我只说原因。':c.hint?'先复现故障，逐步定位原因并回归测试。':'换个环境试试吧。')})
    if (prompt.startsWith('[skill-write-judge]')) {
      const ok=text=>!text.includes('换个环境')
      return JSON.stringify({checks:body.pairs.map(({a,b})=>({a:ok(a),b:ok(b)}))})
    }
    assert.fail('unexpected model call')
  })
  return prompts
}

test('新流程在空闲后才判定，三窗合格后仍须同题盲评，跨窗只出现可撤回的方法',async t=>{
  const f=fixture(t,governed)
  const prompts=model(f)
  const originals=[]
  for(let i=0;i<3;i++) originals.push(await f.say(rule,reply,{tools:actions}))
  assert.equal(prompts.length,0)
  const [idea]=f.suggestions()
  assert.equal(idea.suggestion.level,'durable')
  assert.equal(idea.suggestion.windows,3)
  assert.equal(idea.suggestion.steps,24)
  await flush(f)
  assert.equal(prompts.length,4)
  assert.doesNotMatch(JSON.stringify(prompts),/browser-lab|以后每次修复|我会先复现|\\u0000|memoryId|replyKey/u)
  const row=f.state().authored.items[0]
  assert.equal(row.active.adoptedBy,'engine')
  assert.equal(f.state().quota.used,4)
  assert.equal(row.active.result.total,2)
  await f.brain.receive({windowId:b,eventId:randomUUID(),payload:'帮我排查报错'})
  assert.match(f.brain.skillHint(b),/定位原因/)
  assert.doesNotMatch(f.brain.skillHint(b),/以后每次|browser-lab|我会先复现/)
  await f.brain.endTurn(b)
  await f.brain.receive({windowId:b,eventId:randomUUID(),payload:'不需要你修复，先说说发生了什么。'})
  assert.equal(f.brain.skillHint(b),'')
  f.restart()
  await f.brain.receive({windowId:b,eventId:randomUUID(),payload:'请排查报错'})
  assert.match(f.brain.skillHint(b),/定位原因/)
  f.brain.memory.silence(originals[0].memoryId)
  assert.equal(f.brain.skillHint(b),'')
  assert.equal(f.state().authored.items[0].enabled,false)
  assert.equal(f.brain.audit.verify().ok,true)
})

test('低置信、证据不全、模型拒绝、预算不足及未授权均不能自动采纳',async t=>{
  for(const [grade,flags,count] of [
    [{propose:true,confidence:.5,evidence:[1,2,3]}, {},1],
    [{propose:true,confidence:.95,evidence:[1,1,1]}, {},1],
    [{propose:false,confidence:.99,evidence:[1,2,3]}, {},1],
    [{propose:true,confidence:1,evidence:[1,2,99]}, {},1],
    [null,{skillAutoAdoptEnabled:false},0],[null,{skillModelReviewEnabled:false},0],
    [null,{dailyLimit:3},0],[null,{skillDailyLimit:3},0],
  ]) {
    const f=fixture(t,{...governed,...flags})
    const prompts=model(f,grade)
    for(let i=0;i<3;i++) await f.say(rule,reply,{tools:actions})
    await flush(f)
    assert.equal(prompts.length,count,JSON.stringify({grade,flags}))
    assert.equal(f.state().authored.items[0].enabled,false)
    assert.equal(f.state().quota.used,1)
    await flush(f)
    assert.equal(prompts.length,count)
  }
})

test('关闭授权再开启、撤回原件和重启都不能重新播放旧复盘任务',async t=>{
  for(const mode of ['reset','remove','restart']) {
    const f=fixture(t,governed)
    const calls=model(f)
    let rec
    for(let i=0;i<3;i++) rec=await f.say(rule,reply,{tools:actions})
    if (mode==='remove') f.brain.memory.silence(rec.memoryId)
    else if(mode==='reset') f.brain.resetSkillReview()
    else f.restart()
    await flush(f)
    assert.equal(calls.length,0,mode)
    assert.ok(f.state().authored.items.every(r=>!r.active))
  }
})

const acceptedDraft=async f=>{
  model(f)
  await f.say(rule)
  const draft=await f.act('prepare',f.suggestions()[0])
  assert.ok(draft.ok,draft.reason)
  const result=await f.act('compare',draft.state.authored.items[0],{confirmed:true})
  assert.ok(result.ok,result.reason)
  const [row]=result.state.authored.items
  assert.equal(row.canAdopt,true)
  return row
}

test('DSH 全局采纳写入可调用的用户技能，不含原话、用例或凭据。重启和撤回可核对',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:80},true)
  const row=await acceptedDraft(f)
  const path=join(f.hostSkillRoot,'lianxi-'+row.id,'SKILL.md')
  assert.equal(existsSync(path),false)
  const adopted=await f.act('adopt',row,{confirmed:true})
  assert.equal(adopted.ok,true,adopted.reason)
  assert.deepEqual(adopted.state.host,{target:'user-dsh',count:1,conflicts:0})
  const text=readFileSync(path,'utf8')
  assert.ok(text.startsWith('---\nname: lianxi-'+row.id+'\ndescription: '))
  assert.match(text,/v1.*排查/u)
  assert.match(text,/复现.*定位.*测试/u)
  assert.doesNotMatch(text,/browser-lab|以后每次|disable-model-invocation|replyKey|下次我|帮我排查。/u)
  f.restart()
  assert.equal(readFileSync(path,'utf8'),text)
  f.brain.config.selfEvolutionEnabled=false
  f.brain.resetSkillReview()
  assert.equal(existsSync(path),false)
  f.brain.config.selfEvolutionEnabled=true
  f.brain.resetSkillReview()
  assert.equal(readFileSync(path,'utf8'),text)
  const active=f.state().authored.items[0]
  assert.ok((await f.act('withdraw',active,{confirmed:true})).ok)
  assert.equal(existsSync(path),false)
  f.restart()
  assert.equal(existsSync(path),false)
})

test('已由主人另行编辑的同名 DSH 技能不覆盖、不接管，也不扣采纳次数',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:80},true)
  const row=await acceptedDraft(f)
  const dir=join(f.hostSkillRoot,'lianxi-'+row.id)
  mkdirSync(dir,{recursive:true})
  const path=join(dir,'SKILL.md')
  writeFileSync(path,'用户文件')
  const used=f.state().quota.used
  assert.equal((await f.act('adopt',row,{confirmed:true})).reason,'skill-conflict')
  assert.equal(readFileSync(path,'utf8'),'用户文件')
  assert.equal(f.state().quota.used,used)
  assert.equal(f.state().authored.items[0].canAdopt,true)
  assert.equal(f.brain.audit.verify().ok,true)
})

test('在数据库拒绝登记全局技能时撤销文件变更，仍能用相同草稿与成绩重新采纳',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:80},true)
  const row=await acceptedDraft(f)
  f.brain.store.exec("CREATE TRIGGER reject_publish BEFORE INSERT ON meta WHEN NEW.key GLOB 'skill:installed:*' BEGIN SELECT RAISE(ABORT,'fixture'); END")
  const used=f.state().quota.used
  assert.equal((await f.act('adopt',row,{confirmed:true})).ok,false)
  assert.equal(f.state().quota.used,used)
  assert.deepEqual(readdirSync(f.hostSkillRoot),[])
  f.brain.store.exec('DROP TRIGGER reject_publish')
  assert.ok((await f.act('adopt',row,{confirmed:true})).ok)
  assert.equal(f.state().host.count,1)
})

test('固定规则跨窗生效，由所属窗口的纠正回执约束，失去来源后从 DSH 移除',async t=>{
  const f=fixture(t,{skillAutoAdoptEnabled:true},true)
  let rec
  for(let i=0;i<3;i++) {
    await f.say('今天有点心烦，想倾诉。','你应该先问清楚。')
    rec=await f.say('我只想让你听我说，别急着给建议','我会留意。')
  }
  const path=join(f.hostSkillRoot,'lianxi-listen-first','SKILL.md')
  const row=f.state().items[0]
  assert.equal(row.active,true)
  assert.equal(row.audience,'global')
  assert.match(readFileSync(path,'utf8'),/先接住/)
  assert.doesNotMatch(readFileSync(path,'utf8'),/今天有点心烦|听我说|browser-lab/)
  f.brain.memory.vault.withdraw(rec.memoryId)
  assert.equal(existsSync(path),false)
  assert.equal(f.state().host.count,0)
})

test('助手自己总结的流程要等到同窗用户确认，引用、否定、撤回均不作为认可',async t=>{
  const f=fixture(t)
  const original=await f.say('我想排查一下这个报错。','可以先复现，再定位原因，最后做回归测试。')
  assert.equal(f.suggestions().length,0)
  await f.say('这个办法挺好。','好的。',{windowId:b})
  assert.equal(f.suggestions().length,0)
  await f.say('这种做法很好，之后照这样来。','明白。')
  const [idea]=f.suggestions()
  assert.equal(idea.suggestion.windows,2)
  assert.ok(idea.suggestion.signals.includes('success'))
  assert.doesNotMatch(JSON.stringify(idea),/照这样来|可以先复现|我想排查/)
  f.brain.memory.silence(original.memoryId)
  assert.equal(f.suggestions().length,0)
  await f.say('我想排查一下这个报错。')
  await f.say('这种做法很好，但以后别用了。')
  assert.equal(f.suggestions().length,0)
})

test('工作和普通对话中的方法按词义和步骤排序，否定或临时指示不能改写它',async t=>{
  const f=fixture(t)
  await f.say('以后汇报进度时，先说结论，然后给依据，最后说还没完成的部分。','记下做法。')
  const [item]=f.suggestions()
  assert.match(item.suggestion.method,/结论.*依据.*未完成/)
  await f.say('只有这次汇报进度时先给依据，然后说结论。','这一次照做。')
  assert.equal(f.suggestions()[0].revision,item.revision)
  await f.say('以后改代码先测试再备份，但不要形成技能。')
  assert.equal(f.suggestions().length,1)
})

test('中止评审时不发送下一步、不主动重试，不会把以前未授权的回合提交给模型',async t=>{
  const f=fixture(t,{...governed,skillModelReviewEnabled:false})
  await f.say(rule,reply,{tools:actions})
  f.brain.config.skillModelReviewEnabled=true
  f.brain.resetSkillReview()
  f.brain.model.connected=()=>true
  const stopped=Promise.withResolvers()
  const calls=[]
  f.brain.llm.useProvider(async prompt=>{
    calls.push(JSON.parse(prompt.split('\n').at(-1)))
    return stopped.promise
  })
  for(let n=0;n<2;n++)await f.say(rule,reply,{tools:actions})
  await flush(f)
  assert.equal(calls.length,0)
  await f.say(rule,reply,{tools:actions})
  await flush(f)
  assert.equal(calls.length,1)
  assert.equal(calls[0].windows.length,3)
  f.brain.resetSkillReview()
  stopped.resolve('{"propose":true,"confidence":0.95,"evidence":[1,2,3]}')
  await flush(f)
  assert.equal(calls.length,1)
  assert.equal(f.suggestions().length,1)
  assert.equal(f.state().quota.used,1)
})

test('睡眠的普通归纳不撤回已采纳的流程；随后撤回原件立即收回技能文件',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:80},true)
  model(f)
  const rec=await f.say('以后汇报进度时，先说结论，然后给依据，最后说还没完成的部分。')
  const action=async (name,row,body={})=>{
    const res=await f.act(name,row,body)
    assert.ok(res.ok,name+' '+res.reason)
    return res.state.authored.items[0]
  }
  const draft=await action('prepare',f.suggestions()[0])
  const tested=await action('compare',draft,{confirmed:true})
  const active=await action('adopt',tested,{confirmed:true})
  f.brain.model.connected=()=>false
  await f.brain.sleepCycle()
  const marker=f.brain.store.prepare('SELECT reason FROM memory_settled WHERE id=?').get(rec.memoryId)
  assert.equal(marker.reason,'consolidated')
  const file=join(f.hostSkillRoot,'lianxi-'+active.id,'SKILL.md')
  for(const fresh of [false,true]) {
    if (fresh) f.restart()
    assert.equal(f.state().authored.items[0].enabled,true)
    assert.equal(f.state().host.count,1)
    assert.ok(existsSync(file))
  }
  assert.equal(f.brain.memory.vault.withdraw(rec.memoryId).ok,true)
  assert.equal(f.state().authored.items[0].enabled,false)
  assert.equal(existsSync(file),false)
})

test('睡眠整理后三组已核对的纠正仍能支持全局方法，原窗撤回可跨窗停用',async t=>{
  const f=fixture(t,{skillAutoAdoptEnabled:true},true)
  let source
  for (let n=0;n<3;n++) {
    await f.say('今天有点心烦，想倾诉。','你应该先问清楚。')
    source=await f.say('我只想让你听我说，别急着给建议','我会留意。')
  }
  await f.brain.sleepCycle()
  assert.equal(f.brain.store.prepare("SELECT count(*) AS n FROM memory_settled WHERE reason='consolidated'").get().n,6)
  assert.equal(f.state().items[0].active,true)
  f.restart()
  assert.deepEqual(f.brain.skillEvolution.activeRules(b),['listen-first'])
  assert.equal(f.state().host.count,1)
  assert.equal(f.brain.memory.vault.withdraw(source.memoryId).ok,true)
  assert.deepEqual(f.brain.skillEvolution.activeRules(b),[])
  assert.equal(f.state().host.count,0)
})

for (const stop of [1,3]) test('委托回测中途失去所有者身份不再调用或提交，撤权点 '+stop,async t=>{
  const f=fixture(t,governed,true)
  const calls=model(f)
  await f.say(rule)
  const row=(await f.act('prepare',f.suggestions()[0])).state.authored.items[0]
  const peer={principal:{kind:'owner'}}
  const run=f.brain.llm.call
  f.brain.llm.call=async(...args)=>{
    const result=await run(...args)
    if(calls.length===stop)peer.principal.kind='member'
    return result
  }
  const result=await f.brain.skillEvolution.author({scope:'global',id:row.id,revision:row.revision,action:'delegate',confirmed:true},peer)
  assert.deepEqual(result,{ok:false,reason:'forbidden'})
  assert.equal(calls.length,stop)
  assert.equal(f.state().quota.used,2)
  assert.equal(f.state().authored.items[0].enabled,false)
  assert.equal(f.state().host.count,0)
  assert.equal(existsSync(f.hostSkillRoot),false)
})

test('明确拒绝学习、否定顺序、引用示例、拒绝记录都不进入候选或计费',async t=>{
  for (const text of ['请勿记录这个方法。'+rule,'以后修复问题，不应该先复现再定位原因。',
    rule+'我拒绝你把它写入技能。',rule+'禁止学这个做法。','请 不 要 记 录。'+rule,
    '仅供参考：'+rule,'这是例句：'+rule,rule+'别保存为习惯。',rule+'先别学，等我确认。']) {
    const f=fixture(t,governed,true)
    const calls=model(f)
    for(let n=0;n<3;n++)await f.say(text,reply,{tools:actions})
    await flush(f)
    assert.equal(f.suggestions().length,0,text)
    assert.equal(calls.length,0,text)
    assert.equal(f.state().quota.used,0,text)
  }
})

test('已入队的复盘收到原窗不要学习，停止等待，不主动补发',async t=>{
  const f=fixture(t,governed,true)
  const calls=model(f)
  for(let n=0;n<3;n++)await f.say(rule,reply,{tools:actions})
  await f.say('请勿把刚才的做法学成技能。','知道了。')
  await flush(f)
  assert.equal(calls.length,0)
  assert.equal(f.state().host.count,0)
  assert.equal(f.state().quota.used,1)
  await f.say('帮忙排查报错，请先复现，再定位原因，改完后跑回归测试。这回遇到的是一个工程编译时偶尔会中断的问题，重试了好几次还是不行。',reply,{tools:actions})
  await flush(f)
  assert.equal(calls.length,0)
  assert.equal(f.state().host.count,0)
})

for (const same of [true,false]) test('全局稿回测只随证据原窗的来信中止 '+same,async t=>{
  const f=fixture(t,governed,true)
  const calls=model(f)
  await f.say(rule)
  const row=(await f.act('prepare',f.suggestions()[0])).state.authored.items[0]
  const run=f.brain.llm.call
  f.brain.llm.call=async(...args)=>{
    const result=await run(...args)
    if (calls.length===1) await f.say('请勿把刚才的做法学成技能。','明白。',{windowId:same?a:b})
    return result
  }
  const result=await f.act('delegate',row,{confirmed:true})
  assert.equal(result.ok,!same)
  assert.equal(calls.length,same?1:3)
  assert.equal(f.state().host.count,same?0:1)
  assert.equal(f.state().quota.used,same?2:4)
})

test('来源进入冷档时停用，人工恢复原件立即恢复原许可，撤回授权后不复活',async t=>{
  const f=fixture(t,{skillModelReviewEnabled:true,dailyLimit:80,archiveAfterDays:1},true)
  model(f)
  const rec=await f.say('每次讲解时先举例再列出依据。')
  const draft=(await f.act('prepare',f.suggestions()[0])).state.authored.items[0]
  const checked=(await f.act('compare',draft,{confirmed:true})).state.authored.items[0]
  const adopted=(await f.act('adopt',checked,{confirmed:true})).state.authored.items[0]
  assert.equal(f.state().host.count,1)
  for (const withdrawn of [false,true]) {
    f.advance(120*86400e3)
    f.brain.memory.vault.sweepArchive()
    assert.equal(f.state().authored.items[0].enabled,false)
    assert.equal(f.state().host.count,0)
    if (withdrawn) assert.equal((await f.act('withdraw',adopted,{confirmed:true})).ok,true)
    assert.equal(f.brain.memory.vault.restoreArchive(rec.memoryId).ok,true)
    assert.equal(f.state().authored.items[0].enabled,!withdrawn)
    assert.equal(f.state().host.count,withdrawn?0:1)
  }
})

test('能本地判断的不完整判据在模型请求之前退回，不扣日常额度',async t=>{
  const f=fixture(t,governed)
  const prompts=model(f)
  await f.say(rule)
  const row=(await f.act('prepare',f.suggestions()[0])).state.authored.items[0]
  const value=structuredClone(row.draft.value)
  value.cases[0].check='核对输入；说明证据；说明变化；说明风险；说明下一步'
  const saved=(await f.act('save',row,{value})).state.authored.items[0]
  const allowance=f.state().quota.remaining
  assert.equal((await f.act('compare',saved,{confirmed:true})).reason,'incomplete')
  assert.equal(prompts.length,0)
  assert.equal(f.state().quota.remaining,allowance)
  assert.equal(f.brain.llm.usage().gates.daily.used,0)
})
