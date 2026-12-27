import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs'
import { createBrain } from '../engine/src/core/brain.js'
import { groupSession } from '../engine/src/core/experience.js'
import { BRIEF_RULES } from '../engine/src/brief.js'
import { appraiseText } from '../engine/src/emotion/appraise.js'
import { buildJudgePrompt,createJudge,parseJudgeReply } from '../engine/src/emotion/judge.js'
import { registerJot } from '../panel/src/jot.js'
import { registerDraw } from '../panel/src/draw.js'
import { oneBotInput } from '../panel/src/onebot.js'

test('群聊前缀分层识别，合法私聊中的自定义后缀不能改变会话种类',()=>{
  for (const session of ['onebot-private-123-group','onebot-private-123-group-a','onebot-private-123-x-group-a']) {
    assert.ok(oneBotInput(session,'[09:30] <user_message qq="123" nickname="S" mid="mock">\n合成输入\n</user_message>'))
    assert.equal(groupSession(session),false,session)
  }
  for (const group of ['group:demo','onebot-group-123','dsh-onebot-group-123','bridge:test:group:room',' onebot-group-123-private ']) {
    assert.equal(groupSession(group),true,group)
  }
})

test('固定规则区分承诺和结果，随笔可直接写，外部画稿仍需主人批准',()=>{
  assert.match(BRIEF_RULES,/Promises prove no outcome/)
  assert.match(BRIEF_RULES,/titles\/notes/)
  assert.ok(BRIEF_RULES.split(/\s+/u).length<=60)
  const declarations={}
  const ctx={tools:{register(t){declarations[t.name]=t}}}
  registerJot(ctx,{jotIdea(){}})
  registerDraw(ctx,{drawOwn(){}})
  assert.match(declarations.lianxi_jot.description,/original local note/i)
  assert.match(declarations.lianxi_jot.description,/image.*draft.*owner approval/i)
  assert.match(declarations.lianxi_draw.description,/original local PNG/i)
})

test('情绪提示区分鲢汐和对方。非布尔模型标志不能把平静反应变成纠正或压抑',()=>{
  const prompt=buildJudgePrompt('你今天还好吗？')
  assert.match(prompt,/上下文中「我」指鲢汐，「对方」指发消息的人/u)
  assert.match(prompt,/feelings 是我此刻的反应，userFeels 是对方的情绪/u)
  for (const value of ['false','0',{},[]]) {
    const result=parseJudgeReply(JSON.stringify({feelings:{喜:.2},corrected:value,hold:value}))
    assert.equal(result.corrected,false)
    assert.equal(result.hold,false)
    assert.equal(result.feelings.喜,.2)
  }
  const actual=parseJudgeReply('{"feelings":{"忧":0.1},"corrected":true,"hold":true}')
  assert.ok(actual.corrected && actual.hold)
})

test('中止的判读不能消费缓存或写回迟到的情绪，外部改写返回值不污染后续判断',async()=>{
  let calls=0
  const judge=createJudge({ask:async()=>{calls++;return '{"feelings":{"喜":0.2},"cues":["花灯"]}'}})
  const first=await judge('真好',{scope:'a'})
  first.cues[0]='坏值'
  first.feelings.喜=1
  assert.equal(await judge('真好',{scope:'a',signal:AbortSignal.abort()}),null)
  const next=await judge('真好',{scope:'a'})
  assert.equal(next.feelings.喜,.2)
  assert.deepEqual(next.cues,['花灯'])
  assert.equal(calls,1)
  const abort=new AbortController()
  const late=createJudge({ask:async()=>{abort.abort();return '{"feelings":{"喜":0.8}}'}})
  assert.equal(await late('你好',{scope:'a',signal:abort.signal}),null)
})

test('明确否认和敷衍的道歉不会当作安抚，自己认错与指出鲢汐说错要分开',()=>{
  for (const text of ['我不是在向你道歉。','我没有在向你道歉。','对不起行了吧。','行了行了我错了还不行吗？']) {
    assert.notEqual(appraiseText(text).soothing,true,text)
  }
  for (const text of ['对不起，我不该说那些话。','我搞错了，对不起。','我不是在找借口，向你道歉。']) {
    assert.equal(appraiseText(text).soothing,true,text)
    assert.equal(appraiseText(text).corrected,false,text)
  }
  assert.equal(appraiseText('你搞错了。').corrected,true)
})

test('同窗隔夜仍保留最近四句的判读语境，不引入其他窗口的内容或超出归档周期的旧句',async t=>{
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-emotion-context-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:true,chatModel:'fixture',
    chatApiEndpoint:'https://fixture.invalid/v1',modelJudgeEnabled:true,embedMode:'off',sleepEnabled:false,
    backupEnabled:false,speakEnabled:false,museEnabled:false,archiveAfterDays:3}))
  let now=Date.UTC(2026,6,1,1)
  const prompts=[]
  const brain=createBrain({dataRoot,now:()=>now,chatFetch:async(_url,init)=>{
    const prompt=JSON.parse(init.body).messages.at(-1).content
    prompts.push(prompt)
    return Response.json({choices:[{message:{content:'{"feelings":{"思":0.1}}'},finish_reason:'stop'}]})
  }})
  t.after(()=>{brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  brain.saveSecret('main','local-synthetic')
  assert.ok(await brain.model.connect())
  let n=0
  const say=async (payload,windowId='a')=>{
    now+=1000
    await brain.receive({payload,windowId,eventId:'event-'+(++n)})
    await brain.endTurn(windowId)
  }
  for(const sentence of ['开场白','先聊一会','项目开始','不用改标题','你又改了标题']) await say(sentence)
  await say('另一边的私聊','b')
  now+=8*3600_000
  await say('你可真行啊')
  const current=prompts.at(-1)
  for (const bit of ['先聊一会','项目开始','不用改标题','你又改了标题']) assert.ok(current.includes(bit),bit)
  assert.doesNotMatch(current,/开场白|另一边的私聊/u)
  now+=4*86400_000
  await say('晚上好')
  assert.doesNotMatch(prompts.at(-1),/改标题|你可真行啊/u)
})
