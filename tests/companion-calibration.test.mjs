import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {createBrain} from '../engine/src/core/brain.js'
import {createSection} from '../panel/src/cognition.js'
import {parseJudgeReply} from '../engine/src/emotion/judge.js'

function fixture(t) {
  let time=Date.UTC(2026,5,1,12),sequence=0
  const dataRoot=mkdtempSync(join(tmpdir(),'lx-care-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',
    modelJudgeEnabled:false,liveMoodEnabled:true,sleepEnabled:false,museEnabled:false,
    speakEnabled:false,backupEnabled:false,localDrawingEnabled:false,timezone:'UTC'}))
  const brain=createBrain({dataRoot,now:()=>time,chatFetch:()=>assert.fail('no external calls')})
  t.after(()=>{brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  const mood=id=>brain.cognition.renderMood({windowId:id})
  async function send(payload,windowId='a',options={}) {
    time+=2000
    await brain.tickAll()
    const r=await brain.receive({windowId,payload,eventId:'m'+(++sequence),...options})
    assert.ok(r.ok)
    return mood(windowId)
  }
  return {brain,mood,send}
}

test('相近倾诉有回应但不反复叠加自身委屈，新喜讯仍能接住',async t=>{
  const {brain,send,mood}=fixture(t)
  const prompts=[]
  for (const text of ['我很难过','我很伤心','我特别难受','我有点失落','我很痛苦','我想哭','我快崩溃了','我很低落','我真委屈','心里难过']) {
    const cue=await send(text)
    prompts.push(cue)
    assert.match(cue,/倾听|听|感受|陪|回应|留白|安慰/)
    assert.doesNotMatch(cue,/冷脸|委屈就说|要求哄|先问对方安不安全/)
    assert.equal(brain.experience.view('a').lingering?.kind,undefined)
    assert.equal(mood('b'),'')
    brain.endTurn('a')
  }
  assert.ok(brain.emotion.snapshot().dims.悲<.50)
  assert.ok(prompts.slice(1).every((p,i)=>p!==prompts[i]))
  assert.match(await send('好消息！我终于考上了！'),/喜|激动|兴奋|雀跃/)
})

test('催促、倾诉、求解和真实冲突要给出不同的方向',async t=>{
  const {brain,send}=fixture(t)
  const cue=await send('快点呀，我有点着急。')
  assert.doesNotMatch(cue,/安不安全|发火|责怪/)
  assert.match(cue,/要紧|先答|眼前|进展/)
  brain.endTurn('a')
  const support=await send('这件事让我好委屈，先听我说完，别提建议。')
  assert.match(support,/听|留白|陪/)
  brain.endTurn('a')
  assert.match(await send('心里好难受，下一步该怎么做？'),/一步|问题|求助/)
  brain.endTurn('a')
  const angry=await send('今天真不顺。','a',{judged:{feelings:{},userFeels:{怒:1}}})
  assert.doesNotMatch(angry,/带刺|委屈就说|自己不满/)
  brain.endTurn('a')
  assert.match(await send('你真是个废物！'),/怒|生气|界限/)
})

test('其他窗口的批评不能改变当前工具续步，也不能污染刚开启的窗口', async t=>{
  const {brain,send,mood}=fixture(t)
  const sec=createSection({cognition:brain.cognition,config:brain.config})
  const frame=new AbortController(),life=new AbortController()
  const result=await send('你真棒。','a',{turnSignal:frame.signal})
  sec.note('a','你真棒。','fixture')
  const original=sec.render('a',frame.signal)
  assert.ok(result && original)
  await send('你真笨！','b')
  assert.equal(sec.render('a',frame.signal),original)
  assert.equal(mood('blank'),'')
  brain.config.liveMoodEnabled=false
  assert.doesNotMatch(sec.render('a',life.signal),/Mood/)
})

test('明确转述、操作按钮和查询结果，不能被模型强行判作冲突',()=>{
  const raw=JSON.stringify({feelings:{怒:.8},userFeels:{怒:.7},corrected:true,nuances:['火大']})
  for(const input of ['请把“你真笨”翻译成英文。','帮我把页面滚到最上面。','测试通过了吗？','她说：“我正生气，你别理我。”',
    '同事说，你真笨。','她跟我说，我心里很难过。'])
    assert.equal(parseJudgeReply(raw,input),null,input)
  assert.ok(parseJudgeReply(raw,'你这次确实弄错了。')?.corrected)
})

test('转述或技术说明后仍有本人表达，保留模型听出的隐晦感受',()=>{
  const raw=JSON.stringify({feelings:{忧:.18},userFeels:{悲:.46}})
  for(const input of ['她说：“我很开心。”而我整天闷闷不乐。','把“谢谢”按钮改小一点。我心里堵得慌。','没为测试生气。我心里特别不是滋味。',
    '她说，我心里很开心。但是我自己很不是滋味。'])
    assert.equal(parseJudgeReply(raw,input)?.userFeels.悲,.46,input)
})

test('转述的辱骂不留下余怒，当面的批评仍有界限',async t=>{
  const {brain,send}=fixture(t)
  assert.equal(await send('同事说，你真笨。'),'')
  brain.endTurn('a')
  assert.equal(await send('嗯。'),'')
  assert.equal(brain.experience.view('a').lingering?.kind,undefined)
  brain.endTurn('a')
  assert.match(await send('你真笨。'),/怒|生气|界限/)
})

test('同窗倾诉、求助、再倾诉按当次要求回应，连续重复才承接上次进度',async t=>{
  const {brain,send,mood}=fixture(t)
  for (const [text,seek,repeat] of [
    ['我很难过，先听我说完，别告诉我该怎么办。',false,0],
    ['我很难过，别教我怎么做。',false,1],
    ['我很难过，不用安慰我，告诉我下一步怎么办。',true,0],
    ['我很难过，先听我说完，不要急着分析。我该怎么办？',true,1],
    ['我很难过，我该怎么办？算了，先听我说完。',false,0],
    ['我很难过，我只是想让你听，不是在问你怎么办。',false,1],
    ['我很难过，朋友问我，下一步怎么办？',false,2],
    ['我很难过，我只想知道下一步怎么做。',true,0],
    ['我很难过，先听我说，等我说完再给我建议。',false,0],
    ['我很难过，先听我说完，再告诉我下一步怎么做。',true,0],
  ]) {
    const prompt=await send(text)
    const cue=brain.moodState('a').companion
    assert.deepEqual([cue.seek,cue.repeat],[seek,repeat],text)
    assert.match(prompt,seek?/问题|下一步/:/听|陪|空间/,text)
    assert.equal(mood('a'),prompt)
    brain.endTurn('a')
  }
  await send('我很难过，呼吸困难，先听我说完。')
  assert.equal(brain.moodState('a').companion,undefined)
})
