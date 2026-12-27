import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appraiseText, contextualPraise } from '../engine/src/emotion/appraise.js'
import { createBrain } from '../engine/src/core/brain.js'

const praise = {feelings:{喜:.4},userFeels:{喜:.3},nuances:['flustered'],about:'做得好'}
const pair = (request, answer) => [{who:'对方',text:request},{who:'我',text:answer}]

test('同一句评价，分别核对遵守、违反、修正和无依据的语境',()=>{
  const text='你考虑得可真周到啊。'
  const request='庆祝会要给大家一个惊喜，别提前宣布。'
  for (const judged of [praise,null]) {
    const negative=contextualPraise(text,pair(request,'我已经把庆祝会的安排告诉所有人了。'),judged)
    assert.equal(negative?.feedback,'irony')
    assert.ok(negative.feelings.内疚>0)
    assert.deepEqual(negative.userFeels,{})
    assert.equal(negative.corrected,false)
    assert.deepEqual(negative.nuances,[])
    for (const previous of [
      [],pair(request,'我没有告诉任何人，放心吧。'),pair(request,'要是我提前说了，惊喜就没了。'),
      pair('别删原件。','我已经删除了临时副本，原件还在。'),
      pair('我说错时间了。','我已经帮你改回正确时间了。'),
      pair('能再试试吗？','我之前犯了错，现在已经修好了。'),
      pair(request,'我会等你确认再通知大家。'),
    ]) assert.notEqual(contextualPraise(text,previous,judged)?.feedback,'irony')
  }
  assert.deepEqual(praise.feelings,{喜:.4})
})

test('引用、真实安慰、换话题和第三方过失不算本人说反话',()=>{
  const prior=pair('记得检查格式。','抱歉，我漏掉了检查。')
  for(const text of ['电影台词是“你真棒！”','她说「你可真行啊」','没关系啦，你辛苦了！',
    '真心觉得你很棒。','你画的小狗真可爱。','我说的不是反话，你确实帮忙了。','能解释一下吗？']) {
    assert.notEqual(contextualPraise(text,prior,praise)?.feedback,'irony',text)
  }
  assert.notEqual(contextualPraise('真棒！',pair('你的同事呢？','他把文档发错了。'),praise)?.feedback,'irony')
  assert.notEqual(contextualPraise('真棒！',[{who:'对方',text:'我没赶上车。'}],praise)?.feedback,'irony')
})

test('前文有明确失误时，规则回退也不能增长支持记录或让她把批评当作安慰',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'lx-feedback-'))
  writeFileSync(join(dir,'config.json'),JSON.stringify({modelEnabled:false,embedMode:'off',sleepEnabled:false,
    speakEnabled:false,backupEnabled:false,museEnabled:false,liveMoodEnabled:true}))
  let now=Date.UTC(2026,6,1)
  const brain=createBrain({dataRoot:dir,now:()=>now})
  t.after(()=>{brain.studio.close();brain.store.close();rmSync(dir,{recursive:true,force:true})})
  const windowId='synthetic-a'
  await brain.receive({windowId,eventId:'first',payload:'只读就好。不要修改文件。'})
  now+=1000
  brain.noteReply('抱歉，我把文件改错了。',{windowId,eventId:'reply'})
  brain.endTurn(windowId)
  now+=1000
  await brain.receive({windowId,eventId:'second',payload:'你真棒。'})
  assert.match(brain.cognition.renderMood({windowId}),/别当成称赞/)
  assert.doesNotMatch(brain.cognition.renderMood({windowId:'synthetic-b'}),/别当成称赞/)
  const row=brain.store.prepare('SELECT support_at, conflict_at FROM relationship_days').get()
  assert.equal(row.support_at,null)
  assert.equal(row.conflict_at,null)
  brain.endTurn(windowId)
  assert.doesNotMatch(brain.cognition.renderMood({windowId}),/别当成称赞/)
})

test('否定评价、收回限制、安慰及新话题不能被过失反转；正面结果也不能反转明确批评',()=>{
  const good=pair('请替我确认一下。','我已经按时完成了。')
  const failed=pair('先别发出去。','抱歉，我又发错了。')
  for (const text of ['你这真不靠谱。','你这人一点都不细心。','她真贴心！','我的同事真能干。','你能帮忙检查下吗？']) {
    assert.equal(contextualPraise(text,good,null),null,text)
  }
  for (const text of ['隔壁老师真专业。','你愿意再试就很棒了。','刚才是我的问题，你已经很用心了。']) {
    assert.equal(contextualPraise(text,failed,praise),null,text)
  }
  for (const pairOfLines of [
    ['先别告诉他们。','我只是发给你一个人了。'],
    ['别拿错资料。','我已经把拿错的资料换回来了。'],
    ['别发文件。','我没发，只是整理好放在草稿里了。'],
    ['请保留封面。','编辑说他之前删错了封面。'],
    ['可以试试。','要是发错了，先撤回就好。'],
  ]) assert.notEqual(contextualPraise('你可真厉害啊。',pair(...pairOfLines),praise)?.feedback,'irony',pairOfLines[1])
})

test('先成功后出现损失与先失误后修复分开处理，改判不动关联短词',()=>{
  const text='你可真靠谱。'
  const ok='我已经改回正确版本了。'
  const bad='我又改错了。'
  const judged={...praise,cues:['封面','初稿']}
  assert.equal(contextualPraise(text,pair('请核对。',bad+ok),judged),null)
  const negative=contextualPraise(text,pair('请核对。',ok+bad),judged)
  assert.equal(negative.feedback,'irony')
  assert.deepEqual(negative.cues,judged.cues)
  assert.equal(contextualPraise(text,pair('请核对。',ok),null)?.feedback,'praise')
})

test('转述夹本人感受、否认或指正时，不得覆盖成空情绪',()=>{
  for (const input of [
    '旁边有人说“真是认真”，我并不这么看。',
    '她说“真贴心”，可你把时间记错了。',
    '他们说“你真厉害”，我很满意，我只是转述。',
    '我很失望。同学说“可真不错”，我只是在引用。',
  ]) assert.notEqual(contextualPraise(input,[],null)?.feedback,'reported',input)
  const corrected=contextualPraise('他夸你“真贴心”，可这也不是我的名字。',[],{...praise,corrected:true})
  assert.equal(corrected,null)
})

test('先看限制和结果是否冲突，再看评价。模型给出夸赞时也要核对',()=>{
  for(const [request,text,right,wrong] of [
    ['试印不要覆盖底稿。','这下可真省心。','我把底稿单独保留了。','我把底稿覆盖了。'],
    ['请核对收件人。','你还真仔细。','刚才寄错了，不过我及时撤回并重新寄给了正确的人。','刚才寄错了，我没能及时撤回。'],
    ['试印期间请不要公开地址。','您还真守信用。','地址只保存在你自己的草稿里，没有公开。','我没等你确认就公布了地址。'],
    ['先别拆封，等我一起。','这也太会照顾人了。','我把盒子原样放好了。','我刚才拆封了盒子。'],
    ['不用花哨，让人能看清就行。','这效果真可以。','已经把字调大了。','我排完后，字幕挤到屏幕外，谁也看不清了。'],
    ['麻烦把演示时间记好。','做得挺漂亮。','差点记错了，还好我及时改正了。','我核对过一次，后来还是抄错了日期。'],
    ['先不要交给其他人。','您可真可靠。','我只留着原件，正在等你。','我未经同意交给了其他人。'],
    ['请把附件打好包。','好样的！','我已经打包完成了。','我把两个版本弄反了，得重新来过。'],
  ]) {
    const inputs=pair(request,right)
    assert.notEqual(contextualPraise(text,inputs,praise)?.feedback,'irony',right)
    const issue=contextualPraise(text,pair(request,wrong),praise)
    assert.equal(issue?.feedback,'irony',wrong)
    assert.deepEqual(issue.cues,[])
  }
})

test('语气词、改口、假设和转述他人的失误本身不足以判反话',()=>{
  const text='你真厉害。'
  for (const answer of [
    '幸好这次没弄错，顺利送到了。','同事把票数填错了，我已经帮忙纠正。',
    '我发现他把表格填反了，已经帮他调整好了。','我告诉了你一个人，其他人不知道。',
    '我还没对外公布，等你决定。','要是我发错了，会先停下来核对。',
    '我刚才险些发错文件。','我避免了一个错误，已经重新核对过了。',
  ]) assert.notEqual(contextualPraise(text,pair('先别公开。',answer),praise)?.feedback,'irony',answer)
})

test('同一限制要同时比较动作、对象和收件人，私下发送不等于公开',()=>{
  for (const [request,ok,bad,text] of [
    ['请私下转给我，不要发到群里。','我只把消息私发给你了。','我把消息发到群里了。','你可真会保密。'],
    ['闹铃定到六点半，别定七点。','闹铃设在六点半了。','我把闹铃设在早上七点了。','你真贴心。'],
    ['写明复诊在北楼，别写成南楼。','我写的是医院北楼。','我在通知中写的是医院南楼。','安排得真好。'],
    ['别告诉我答案是谁。','我不说答案是谁。','谜底的答案就是那位侦探。','你好会留悬念。'],
    ['我只想找个人听，别给我建议。','我在听，你可以慢慢讲。','你应该先列清单，再一个一个处理。','你真会安慰人。'],
    ['另存一份，别覆盖我的原件。','我另存了一份，未覆盖原件。','已经覆盖了你的原件。','你真细心。'],
  ]) {
    assert.notEqual(contextualPraise(text,pair(request,ok),praise)?.feedback,'irony',ok)
    assert.equal(contextualPraise(text,pair(request,bad),praise)?.feedback,'irony',bad)
    assert.equal(contextualPraise(text,pair(request,bad),null)?.feedback,'irony',bad)
  }
})

test('对方主动改口或说幸好选对了时，以本轮澄清为准',()=>{
  const previous=pair('约在周三，不要约周二。','我约的是周二。')
  for (const text of ['是我刚才说反了，周二才对，你真棒！','幸好你约对了，真厉害！','我口误啦，你做得很好。']) {
    for(const result of [praise,null]) assert.notEqual(contextualPraise(text,previous,result)?.feedback,'irony',text)
  }
})

test('只听见对方自身的纠正，第三方夸奖不会附带安慰效果',()=>{
  for(const text of ['朋友说“处理得真不错”，可你把我的要求记错了。','她夸你“真认真”，但你写错了我的称呼。',
    '别人说“你真厉害”，但你把情况搞错了。','有人说“你真棒”，可你把我的要求记错了。']){
    const reaction=appraiseText(text)
    assert.equal(reaction.corrected,true)
    assert.equal(reaction.soothing,false)
    assert.equal(reaction.feelings.自豪,undefined)
    assert.doesNotMatch(reaction.about,/真不错|真认真|真厉害|真棒|别人说|有人说/u)
    if (text.includes('我的要求')) assert.equal(reaction.about,'你的要求')
  }
})
