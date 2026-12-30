// 合成短句只核对本地判读、同窗的已有心境提示和模拟回包，不调用模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createBrain} from '../src/core/brain.js'
import {appraiseText,contextualPraise} from '../src/emotion/appraise.js'
import {parseJudgeReply} from '../src/emotion/judge.js'

function fixture(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'companion-boundary-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({timezone:'UTC',embedMode:'off',
    modelEnabled:false,modelJudgeEnabled:false,sleepEnabled:false,backupEnabled:false,
    speakEnabled:false,retentionEnabled:false,museEnabled:false,localDrawingEnabled:false}))
  let at=Date.UTC(2026,5,12,12),seq=0
  const brain=createBrain({dataRoot,now:()=>at,chatFetch:()=>assert.fail('offline')})
  t.after(()=>{brain.studio.close();brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  async function send(payload,id='a',advance=1000,reply) {
    at+=advance
    const judged=reply ? parseJudgeReply(reply,payload) : undefined
    const r=await brain.receive({windowId:id,eventId:String(++seq),payload,meaning:new Map(),judged})
    assert.ok(r.ok)
    const cue=brain.moodState(id).companion
    const hint=brain.cognition.renderMood({windowId:id})
    assert.ok(hint.length<=160)
    assert.equal(brain.cognition.prepareMood(id).render(true),hint)
    assert.equal(brain.pendingSpeak(),0)
    assert.equal(brain.llm.usage().used,0)
    await brain.endTurn(id)
    return {hint,cue}
  }
  return {brain,send}
}

const stale=JSON.stringify({feelings:{忧:.3},userFeels:{悲:.6},nuances:['pity']})
const praised=JSON.stringify({feelings:{喜:.3,自豪:.2},userFeels:{喜:.3}})

test('转述前后的本人感受保留，不能把旁人的引文当成倾诉',async t=>{
  const {send}=fixture(t)
  for(const text of ['闺蜜吐槽“受不了每次被敷衍”，她气坏了。','室友抱怨「我很生气，她一句解释也没有」。']){
    assert.equal((await send(text,'a',1000,stale)).cue,undefined,text)
  }
  assert.ok(appraiseText('我气死了，我妈非说‘全怪你不懂事’。').signals.includes('angry'))
  assert.ok(appraiseText('闺蜜吐槽“受不了被敷衍”，听完我也委屈。').signals.includes('sad'))
  assert.ok(parseJudgeReply(praised,'朋友夸“真靠谱”，我也觉得你超稳！')?.feelings.喜)
})

test('同一句里的明确违背保密要求不能笑纳为称赞，真正感谢和否认不反转',async t=>{
  const {send}=fixture(t)
  for (const text of ['没关系，你可真贴心，让我别提的事倒全说出来了。','你可真靠谱，叫你别说的事却都告诉大家了。']){
    assert.ok(!appraiseText(text).signals?.includes('praise'),text)
    const {hint}=await send(text,'a',1000,praised)
    assert.match(hint,/核对|反话/)
    assert.doesNotMatch(hint,/自豪|雀跃|活泼|笑着接话/u,text)
  }
  assert.ok(appraiseText('你真贴心，让你别提的事你果然没说出来。').signals.includes('praise'))
  assert.ok(appraiseText('让你别操心做攻略，结果你理得这么细，太省事了谢谢！').signals.includes('thanks'))
  const turns=[{who:'对方',text:'别提我换工作。'},{who:'我',text:'我已经把你换工作的事告诉大家了。'}]
  assert.equal(contextualPraise('你嘴可真严，真靠谱。',turns)?.feedback,'irony')
  turns[1].text='我没有告诉大家你换工作的事。'
  assert.notEqual(contextualPraise('你嘴可真严，真靠谱。',turns)?.feedback,'irony')
  turns[1].text='我已经告诉大家会议改时间了。'
  assert.notEqual(contextualPraise('你嘴可真严，真靠谱。',turns)?.feedback,'irony')
})

test('明确不追问在本地和过期判读下都生效，不为任务捏造用户感受',async t=>{
  const {send}=fixture(t)
  for (const result of [undefined,stale]) {
    for(const text of ['邮件不改了，我就说几句，别问为啥。','表格先别改了，我就念叨两句，别打听细节。']){
      const {hint,cue}=await send(text,'a',1000,result)
      assert.match(hint,/不追问/,text)
      assert.doesNotMatch(hint,/直接回答|帮忙|下一步/)
      if(!result)assert.equal(cue.feeling,false)
    }
    for(const text of ['不吐苦水了，直接改邮件，别问怎么了。','帮我改这句，别问背景也别问给谁发。']){
      const {hint}=await send(text,'b',1000,result)
      assert.match(hint,/回答问题.*不追问.*不猜/,text)
    }
  }
  for(const text of ['她说“别问原因，别打听细节。”','今天只是翻译“别问原因”。','他跟我说别再问他。']){
    assert.doesNotMatch((await send(text,'other')).hint,/不追问/,text)
  }
})

test('平和说明已经释怀，不把强烈的正面判读直接当作兴奋指令',async t=>{
  const {send}=fixture(t)
  for(const text of ['真没怪你，这次确实帮上忙了。','早翻篇啦，昨天的参考挺省心的。']){
    assert.doesNotMatch((await send(text,'a',1000,praised)).hint,/兴奋|雀跃|大笑/,text)
  }
  assert.match((await send('太开心了，我被录取了！！','a',1000,praised)).hint,/兴奋|雀跃/)
})

test('明确收尾时只告晚安，不延长争论，也不替用户宣布和解',async t=>{
  const {brain,send}=fixture(t)
  await send('我对你很失望。')
  const prior=brain.experience.view('a').lingering
  assert.ok(prior)
  const {hint}=await send('行，都随你，我睡了。','a',1000,stale)
  assert.match(hint,/晚安/)
  assert.doesNotMatch(hint,/不满|再说|消气|和解|哄好|生气|接住|先听/)
  assert.equal(brain.experience.view('a').lingering.kind,prior.kind)
  assert.equal(brain.cognition.renderMood({windowId:'b'}),'')
  assert.match((await send('嗯知道了，今晚先这样，晚安。','b')).hint,/晚安/)
  for(const text of ['她说“我睡了”。','我睡了前问一句，明早材料定稿了吗？',
    '帮我改完邮件，晚安。','晚安之前我还想聊几句。','我睡了两小时还是很难受。']){
    assert.doesNotMatch((await send(text,'other')).hint,/晚安/,text)
  }
})

test('好转后明确换话题、仍有余绪和要求直接回答时给不同提示',async t=>{
  const {send}=fixture(t)
  await send('昨晚崩溃哭了。')
  const better=await send('睡醒吃了热的，松快多了，聊聊周末去哪。','a',1000,stale)
  assert.doesNotMatch(better.hint,/安慰|倾诉|委屈|牵挂/)
  for(const text of ['睡醒吃了热的，心里还是发堵，聊聊周末去哪散心。','今天开会又被甩锅，心累。']){
    assert.equal((await send(text,'b')).cue?.kind,'listen',text)
  }
  for (const text of ['今天我很难过，别光安慰，直接先给结论：该不该留痕？',
    '我很难过，别只安慰我，先说结论。','不吐苦水了，直接改邮件，别问怎么了。']){
    const {hint}=await send(text,'c',1000,stale)
    assert.match(hint,/直接|先答|先给/)
    assert.doesNotMatch(hint,/先听|先回应|先承认|再帮忙|再回应/)
  }
})

test('本人明确已经好转，不把过去的倾诉和过期判读带入当前回复',async t=>{
  const {send}=fixture(t)
  for(const text of [
    '昨晚我很难过，现在已经好多了。','刚才我挺难受的，但现在已经缓过来了。',
    '我心里很难受，不过我现在没事了。','我之前很难受，现在好多了。',
    '我现在好多了。','我已经好多啦。','我现在已经没事，不用一直问我啦。',
    '我已经好了，你不用再担心我了。',
    '我现在已经好多了，不需要你再担心我了。','我昨天焦虑，现在已经没事了，不必替我担心。',
  ]){
    assert.deepEqual(appraiseText(text).userFeels,{},text)
    assert.equal(parseJudgeReply(stale,text),null,text)
    assert.equal((await send(text)).hint,'',text)
  }
})

test('还没走出来、另一个人的好转、继续难受或转入新的感受，仍要接住本人表态',()=>{
  for(const [text,signal] of [
    ['我昨天很难过，现在还没缓过来。','sad'],
    ['我昨天很难过，现在还没好。','sad'],
    ['我昨天很难过，现在如果我好多了就好了。','sad'],
    ['我昨天很难过，现在好多了，才怪。','sad'],
    ['我昨天很难过，现在她好多了。','sad'],
    ['刚才我很焦虑，现在依然没有好转。','worry'],
    ['昨晚我很难过，现在还是很难过。','sad'],
    ['我很难过，她说她现在好多了。','sad'],
    ['她说“我现在好多了”，但我很害怕。','fear'],
    ['我很难过，如果现在好多了就好了。','sad'],
    ['我很难过，刚才说“我现在好多了”只是逞强。','sad'],
    ['我很难过，不过现在好多了，但还是很担心。','worry'],
    ['我之前很难受，现在有点害怕。','fear'],
    ['我现在好多了，还是很想哭。','sad'],
    ['我替她担心。','worry'],
  ])assert.deepEqual(appraiseText(text).signals,[signal],text)
  for(const text of ['我很好。','我现在好多了才怪。','我现在好多了，才怪。','我现在好多了，但我心里仍然堵得慌。']) {
    assert.equal(parseJudgeReply(stale,text)?.userFeels.悲,.6,text)
  }
})

test('求助后明确收回请求，先听后说和新问题按最后的明确要求处理',async t=>{
  const {send}=fixture(t)
  for(const [text,seek] of [
    ['我有点着急，该怎么办？现在不用了。',false],
    ['我很难过，已经知道下一步怎么做了。',false],
    ['我很难过，别忙着给我建议。',false],
    ['我真的很难过。我该怎么办？不过我现在不想听建议。',false],
    ['我真的很难过，我不需要任何建议了。',false],
    ['我很难过，先听我说完，我也想听听你的建议。',true],
    ['我还是难过，我只想说说，不需要你说下一步。',false],
    ['我很难过，我不知道下一步怎么办。',true],
    ['我有点难受，你知道下一步怎么做吗？',true],
    ['我还是难过，先听我说完，接着告诉我下一步怎么做。',true],
    ['我有点着急，先听我说，再给一个建议。',true],
    ['我很难过，我该怎么办？算了，还是先听我说。',false],
    ['我很难过，不用安慰我，帮我想想办法。',true],
    ['我有点着急，朋友问我“下一步怎么办”。',false],
  ]){
    const {cue}=await send(text)
    assert.equal(cue.seek,seek,text)
  }
})

test('不追问与回答问题可以同时成立，尊重换话题，转述不代替本人做决定',async t=>{
  const {send}=fixture(t)
  for (const text of [
    '我难过，先别问原因，直接告诉我下一步怎么做。',
    '我很难过，请帮我想想办法，不想被追问。',
    '我有点担心，告诉我下一步怎么办。别再问我为什么。',
    '我很难过，别问我为什么直接告诉我怎么做。',
  ]){
    const {hint,cue}=await send(text)
    assert.equal(cue.seek,true,text)
    assert.match(hint,/答|问题|建议/)
    assert.match(hint,/不追问/)
  }
  const {hint}=await send('我很难过，不用再安慰我了，聊点别的吧。')
  assert.match(hint,/换话题|收住|不再继续/)
  assert.doesNotMatch(hint,/先听对方说|回应感受/)
  assert.match((await send('我刚才很担心，事情已经解决了，不用担心我了。')).hint,/不追问/)
  const still=await send('不用担心我，我只是有点难过，能听我说吗？')
  assert.equal(still.cue.kind,'listen')
  assert.match(still.hint,/听/)
  const quoted=await send('我很担心，朋友说“别再问原因了”。请告诉我下一步怎么做。')
  assert.equal(quoted.cue.seek,true)
  assert.doesNotMatch(quoted.hint,/不追问/)
  assert.equal((await send('他跟我说：“我很伤心，别再问我了。”')).cue,undefined)
  assert.equal((await send('先别问了。')).hint,'')
  await send('我很担心，应该怎么办？')
  assert.match((await send('我还是担心，但现在不用了。')).hint,/收住/)
})

test('不追问只延续到原私聊的明确续诉，换话题、改口、过期或紧急信号不借用',async t=>{
  const {brain,send}=fixture(t)
  brain.config.privateSessionGroups=[['a','b']]
  const initial='这件事让我有点担心，别追问原因。'
  assert.match((await send(initial)).hint,/不追问/)
  assert.doesNotMatch((await send('我还是有点担心。','b')).hint,/不追问/)
  assert.match((await send('我还是有点担心。')).hint,/不追问/)
  const continued=await send('我还是有点担心，告诉我下一步怎么做。')
  assert.match(continued.hint,/不追问/)
  assert.match(continued.hint,/回答/)
  await send(initial)
  assert.doesNotMatch((await send('我还是担心，现在可以问我细节了。')).hint,/不追问/)
  await send(initial)
  assert.doesNotMatch((await send('另一件事让我有点担心。')).hint,/不追问/)
  await send(initial)
  assert.doesNotMatch((await send('我还是有点担心。','a',3*60000)).hint,/不追问/)
  await send(initial)
  assert.doesNotMatch((await send('我还是有点担心。','a',-1000)).hint,/不追问/)
  assert.equal((await send('我很难过，呼吸困难，别问我了。')).cue,undefined)
  assert.equal((await send(initial,'onebot-group-22')).cue,undefined)
  brain.config.workModeEnabled=true
  assert.equal((await send(initial)).hint,'')
})
