import test from 'node:test'
import assert from 'node:assert/strict'
import { appraiseText, contextualPraise } from './appraise.js'
import { parseJudgeReply } from './judge.js'
import { evaluateExperience } from './experience.js'
import { createPsyche } from './psyche.js'

test('明确否认道歉不触发道歉反应，真实道歉仍识别', () => {
  for (const text of ['我没说对不起', '我没有道歉', '我说“抱歉”只是引用他的话']) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.equal(judged.about, '', text)
    const result = evaluateExperience({
      text, judged, previous: { 悲: 0.3 }, enabled: true, psyche: createPsyche(),
    })
    assert.doesNotMatch(result.reason, /歉意|道歉/, text)
  }

  const text = '刚才我话重了，对不起'
  const judged = appraiseText(text)
  assert.ok(judged.feelings.感激 > 0)
  assert.equal(judged.about, '收到道歉')
  const result = evaluateExperience({
    text, judged, previous: { 怒: 0.4 }, enabled: true, psyche: createPsyche(),
  })
  assert.match(result.reason, /歉意|余怒/)
})

test('程度词修饰的直接夸奖能被听见，疑问、条件、否定、引文和夸他人不算', () => {
  for (const text of ['你做得太好了，真棒', '干得非常好！', '你干得真好呀', '做得好']) {
    const { feelings } = appraiseText(text)
    assert.ok(feelings.自豪 > 0 && feelings.喜 > 0, text)
  }
  for (const text of [
    '你做得不好', '你做得好不好', '你做得很好吗？', '你做得好？', '你做得好慢',
    '我没说你做得太好了', '如果你做得好，下次再给你', '他干得很好', '我做得好',
    '同事说“你做得太好了”', '“你干得真好”只是引用',
  ]) {
    assert.deepEqual(appraiseText(text).feelings, {}, text)
  }
})

test('第三方转述和归属于他人的引文不算成用户情绪', () => {
  for (const text of [
    '我妈说她好难过',
    '同事说我好害怕',
    '你刚才说“我好难过”',
    '朋友说“我很担心”，这是她的原话',
    '同事说，你真笨。',
    '她跟我说，我爱你。',
    '他对我说, 我很害怕。',
    '不是我难过，是她难过。',
    '不是我在生气，是他在生气。',
    '我不是说我难过，是她难过。',
    '难过的是我朋友，不是我。',
    '生气的不是我，是她。',
    '他在生气，不是我。',
    '刚才我挺难过的，但是我现在好多了。',
  ]) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.deepEqual(judged.userFeels, {}, text)
  }
})

test('转述之后的本人感受、本人自述和转折后自述仍保留', () => {
  const cases = [
    ['我妈说她好难过，但我也很难过', '悲'],
    ['朋友说“我很害怕”，我现在也很害怕', '恐'],
    ['我说“我好难过”，现在还是难过', '悲'],
    ['我不难过，但现在真的很难过', '悲'],
  ]
  for (const [text, emotion] of cases) {
    const judged = appraiseText(text)
    assert.ok(judged.feelings[emotion] > 0, text)
    assert.ok(judged.userFeels[emotion] > 0, text)
  }

  const apology = appraiseText('同事来找我，我说对不起')
  assert.ok(apology.feelings.感激 > 0)
  assert.equal(apology.about, '收到道歉')
})

test('对第三人说的“你”不指鲢汐，保留本人的感受和随后直接对她说的话',()=>{
  const raw=JSON.stringify({feelings:{怒:.5},nuances:['火大']})
  for (const text of ['我对同事说，你真笨。','我跟她说，我爱你。','我告诉他，你做得很好',
    '我告诉朋友，你弄错了。','我跟她说，我心里很喜欢你。','我对同学说：“谢谢，你真棒。”']) {
    assert.equal(appraiseText(text).signals,undefined,text)
    assert.equal(parseJudgeReply(raw,text),null,text)
    assert.notEqual(contextualPraise(text,[{who:'我',text:'我已经安排好了'}],null)?.feedback,'praise',text)
  }
  assert.equal(parseJudgeReply(raw,'我告诉她，你好优秀。'),null)
  const ownPraise='我对她说，“你真棒”。我对你说，“你真棒”。'
  assert.deepEqual(appraiseText(ownPraise).signals,['praise'])
  assert.equal(contextualPraise(ownPraise,[],null),null)
  const subtle=JSON.stringify({feelings:{忧:.15},userFeels:{悲:.4}})
  for (const text of ['我告诉她，你好优秀。现在我心里有点堵。','我对同事说，你真笨。但我自己很不是滋味。'])
    assert.equal(parseJudgeReply(subtle,text)?.userFeels.悲,.4,text)
  assert.deepEqual(appraiseText('我对同事说： “你真笨，我很难过。”').signals,['sad'])
  assert.deepEqual(appraiseText('我告诉他，你真笨。但我对你说，你真棒。').signals,['praise'])
  assert.deepEqual(appraiseText('我跟她说，我爱你。我对你说，你真笨。').signals,['insult'])
  assert.deepEqual(appraiseText('我对你说，我爱你。').signals,['affection'])
  assert.deepEqual(appraiseText('我对你说，“我爱你”。').signals,['affection'])
})

test('否认和转述只排除对应的感受，保留转折、本人后续表态和混合感受',()=>{
  for (const [text,signals] of [
    ['我没在生气，我只是觉得委屈。',['sad']],
    ['我没说我生气了，我心里很紧张。',['worry']],
    ['她说，我很生气，但我只是有点担心。',['worry']],
    ['他跟我说，我很担心。其实我自己挺开心。',['goodnews']],
    ['我对你说，我爱你。',['affection']],
    ['我跟她说，我很担心。',['worry']],
    ['我对朋友说，我也很伤心。',['sad']],
    ['难过的是她没来。',['sad']],
    ['我担心的是她。',['worry']],
    ['我很生气，我也好难过。',['angry','sad']],
  ]) assert.deepEqual(appraiseText(text).signals,signals,text)
})

test('只有宿主 judged feelings 时仍可识别真实道歉，不能跨标点借用第三方转述', () => {
  const genuine = evaluateExperience({
    text: '刚才我话重了，对不起',
    judged: { feelings: { 感激: 0.1 } },
    previous: { 怒: 0.3 },
    enabled: true,
    psyche: createPsyche(),
  })
  assert.match(genuine.reason, /歉意|余怒/)

  for (const text of ['同事说我很抱歉。今天天气不错', '朋友说我对不起她。现在开会']) {
    const judged = appraiseText(text)
    assert.equal(judged.about, '', text)
    const result = evaluateExperience({ text, judged, previous: { 悲: 0.3 }, enabled: true })
    assert.doesNotMatch(result.reason, /歉意|道歉/, text)
  }
})

test('普通输入和独立否定不生成情绪或道歉线索', () => {
  for (const text of ['普通天气挺好', '我不难过', '我没有生气']) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.deepEqual(judged.userFeels, {}, text)
    assert.equal(judged.about, '', text)
  }
})

test('区分请求、建议、否认引用和问对方感受，保留明确表白与自述', () => {
  for (const text of [
    '我想你帮我修复脚本',
    '你最好先备份配置',
    '我没说“对不起”',
    '我没说：“对不起”',
    '你不用跟我说对不起',
    '我不想你每次都说对不起',
    '你难过吗？',
    '我问你：你难过吗？',
    '他说：“对不起”',
  ]) {
    const judged = appraiseText(text)
    assert.deepEqual(judged.feelings, {}, text)
    assert.deepEqual(judged.userFeels, {}, text)
    assert.equal(judged.about, '', text)
  }

  for (const [text, dim] of [
    ['我想你了', '喜'],
    ['你最好了', '自豪'],
    ['我难过得很', '悲'],
    ['对不起，我话重了', '感激'],
  ]) {
    assert.ok(appraiseText(text).feelings[dim] > 0, text)
  }
})

test('转述、界面文案和技术状态不冒充本人的情绪，也不冒充安抚',()=>{
  for(const text of [
    '她发来一段话：“我难过，也有点害怕。”',
    '把「你真笨」这句台词改成第三人称。', '帮我翻译“对不起”。', '请把“抱抱”按钮放在左侧。',
    '我喜欢你写的函数。','你会吃醋吗？','请将页面往上滚一点。','服务崩溃了，先看日志。',
    '累计跑了三天。','测试通过了吗？','如果能拿到了名额，就再说吧。','同事最近很难过。'
  ]) {
    const result=appraiseText(text)
    assert.deepEqual(result.feelings,{},text)
    assert.deepEqual(result.userFeels,{},text)
    assert.equal(result.soothing,false,text)
  }
  assert.ok(appraiseText('我真的很想你。').feelings.喜)
  assert.ok(appraiseText('服务崩溃了，我也快崩溃了。').userFeels.悲)
  assert.ok(appraiseText('好烦，怎么又报错了。').userFeels.怒)
})

test('现在的明确感受优先，保留混合表态和真诚称赞',()=>{
  for(const text of ['我不再为这件事生气了。','刚刚很紧张，现在不紧张了。','只是开个玩笑啦，你真笨，别当真。']) {
    const j=appraiseText(text)
    assert.deepEqual(j.feelings,{},text)
    assert.deepEqual(j.nuances,[],text)
  }
  for(const text of ['你真的很贴心。','你做得特别棒！','你真靠谱！']) assert.ok(appraiseText(text).feelings.自豪,text)
  assert.equal(appraiseText('你真棒才怪，我说的是反话。').feelings.喜,undefined)
  assert.equal(appraiseText('不对，是我记错了。').corrected,false)
  assert.equal(appraiseText('你确实记错了时间。').corrected,true)
  assert.ok(appraiseText('我今天不开心。').userFeels.悲)
  assert.ok(appraiseText('我心里有些难受。').userFeels.悲)
  assert.ok(appraiseText('我觉得挺委屈，但同时也很开心。').userFeels.喜)
  assert.ok(appraiseText('我觉得挺委屈，但同时也很开心。').userFeels.悲)
  const heard=appraiseText('她说：“我很担心，真的很生气。”我其实有些失落。')
  assert.ok(heard.userFeels.悲 && !heard.userFeels.忧 && !heard.userFeels.怒)
})

test('请求安慰和主动亲近不同，自己的吃醋也不会强加给另一方',()=>{
  for (const input of ['我想要一个抱抱。','能陪我待会儿吗？','请听我说完。']) {
    const result=appraiseText(input)
    assert.ok(result.signals.includes('appeal'),input)
    assert.equal(result.soothing,false)
    assert.ok(!result.nuances.includes('flustered'))
  }
  assert.ok(appraiseText('忙完这件事，真想抱抱你。').nuances.includes('flustered'))
  const jealous=appraiseText('我自己有点吃醋了。')
  assert.ok(jealous.userFeels.忧 && !jealous.feelings.怒)
  assert.ok(!jealous.nuances.includes('jealous'))
  assert.ok(appraiseText('我替她高兴，但也有点失望。').userFeels.悲)
  assert.equal(appraiseText('帮我把“我爱你”这个选项的字号调小。').soothing,false)
})

test('引用和代码有多行也不赋予说话者，后面的第一人称仍保留',()=>{
  const block=String.fromCharCode(96).repeat(3)
  const text='示例'+block+'txt\n你真笨。\n我好伤心。\n'+block+'\n> 你很厉害。\n但我现在挺高兴。'
  const result=appraiseText(text)
  assert.ok(result.userFeels.喜)
  assert.deepEqual(Object.keys(result.feelings),['喜'])
  assert.equal(result.soothing,false)
})
