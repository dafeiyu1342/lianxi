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

test('固定规则区分承诺和结果，随笔可直接写，明确留稿时只写画室',()=>{
  assert.match(BRIEF_RULES,/Promises prove no outcome/)
  assert.match(BRIEF_RULES,/titles\/notes/)
  assert.ok(BRIEF_RULES.split(/\s+/u).length<=60)
  const declarations={}
  const ctx={tools:{register(t){declarations[t.name]=t}}}
  registerJot(ctx,{jotIdea(){}})
  registerDraw(ctx,{drawOwn(){}})
  assert.match(declarations.lianxi_jot.description,/original local note/i)
  assert.match(declarations.lianxi_jot.description,/image.*draft.*studio.*no direct generation/i)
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

test('示例主题和示例联想词不会随有效情绪一起写回，原句用到同词时保留', async()=>{
  const judge=createJudge({ask:async()=>JSON.stringify({feelings:{喜:.4},about:'我的短主题',cues:['短词','海风']})})
  const clean=await judge('海风吹在脸上真舒服')
  assert.equal(clean.feelings.喜,.4)
  assert.notEqual(clean.about,'我的短主题')
  assert.deepEqual(clean.cues,['海风'])
  const literal=await judge('我的短主题是用短词写海风')
  assert.equal(literal.about,'我的短主题')
  assert.deepEqual(literal.cues,['短词','海风'])
  assert.equal(parseJudgeReply('{"feelings":{},"cues":["短词"]}','有点担心'),null)
})

async function feelingFixture(t, response={feelings:{思:.1}}) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-emotion-context-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:true,chatModel:'fixture',
    chatApiEndpoint:'https://fixture.invalid/v1',modelJudgeEnabled:true,embedMode:'off',sleepEnabled:false,
    backupEnabled:false,speakEnabled:false,museEnabled:false,archiveAfterDays:3}))
  let now=Date.UTC(2026,6,1,1)
  const prompts=[]
  const brain=createBrain({dataRoot,now:()=>now,chatFetch:async(_url,init)=>{
    const prompt=JSON.parse(init.body).messages.at(-1).content
    prompts.push(prompt)
    return Response.json({choices:[{message:{content:JSON.stringify(response)},finish_reason:'stop'}]})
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
  return {say,prompts,brain,advance:ms=>{now+=ms}}
}

test('单纯纠正事实不能凭示例生出醋意，当前、上文或余韵有关系线索时保留',async t=>{
  const {say,brain}=await feelingFixture(t,{feelings:{忧:.2},corrected:true,nuances:['吃醋']})
  const view=id=>brain.experience.view(id)
  await say('你算错了，是十七页。','a')
  assert.ok(!view('a').nuances?.includes('jealous'))
  assert.notEqual(view('a').lingering?.kind,'jealous')
  await say('你说错了，我没有去陪别人。','b')
  assert.ok(view('b').nuances.includes('jealous'))
  await say('是我听错了时间。','b')
  assert.ok(view('b').nuances.includes('jealous'))
  await brain.receive({payload:'我怕被冷落。',windowId:'c',eventId:'c-first',judged:{feelings:{思:.1}}})
  await brain.endTurn('c')
  await say('刚才你记反了。','c')
  assert.ok(view('c').nuances.includes('jealous'))
  await brain.receive({payload:'外面下雨了。',windowId:'d',eventId:'d-first',judged:{feelings:{怒:.5},nuances:['吃醋']}})
  await brain.endTurn('d')
  assert.equal(view('d').lingering?.kind,'jealous')
  await say('刚才你说反了。','d')
  assert.ok(view('d').nuances.includes('jealous'))
})

test('当事人明确仅转述带引号的话，保留判读机会但不继承旁人的情绪',async t=>{
  const {say,prompts,brain}=await feelingFixture(t,{feelings:{忧:.4},userFeels:{忧:.3},nuances:['吃醋']})
  const seen=prompts.length
  await say('同学说“好害怕”，我只是转述。','a')
  await say('剧中那句「我气死了」是配音，我仅仅是引用这句台词。','b')
  assert.equal(prompts.length,seen+2)
  assert.equal(brain.status().model.rules,2)
  assert.equal(brain.status().model.judge,0)
  assert.deepEqual(brain.psyche.caresView(),[])
  await say('同学说“好害怕”，我只是转述，但听得我也有点难过。','c')
  await say('我今天很难过。有人说“好害怕”，我只是转述。','d')
  await say('“好害怕”也是我的感受。','e')
  assert.equal(brain.status().model.judge,3)
})

test('单独的档案名或反问可能是在纠正，不应视为查档动作',async t=>{
  const {say,prompts}=await feelingFixture(t)
  for (const text of ['档案？','我的档案。']) {
    const before=prompts.length
    await say(text)
    assert.equal(prompts.length,before+1)
    assert.ok(prompts.at(-1).includes(JSON.stringify(text)))
  }
})

test('同窗隔夜仍保留最近四句的判读语境，不引入其他窗口的内容或超出归档周期的旧句',async t=>{
  const {say,prompts,advance}=await feelingFixture(t)
  for(const sentence of ['开场白','先聊一会','项目开始','不用改标题','你又改了标题']) await say(sentence)
  await say('另一边的私聊','b')
  advance(8*3600_000)
  await say('你可真行啊')
  const current=prompts.at(-1)
  for (const bit of ['先聊一会','项目开始','不用改标题','你又改了标题']) assert.ok(current.includes(bit),bit)
  assert.doesNotMatch(current,/开场白|另一边的私聊/u)
  advance(4*86400_000)
  await say('晚上好')
  assert.doesNotMatch(prompts.at(-1),/改标题|你可真行啊/u)
})
