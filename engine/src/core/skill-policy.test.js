import test from 'node:test'
import assert from 'node:assert/strict'
import {
  POLICY_CATEGORIES, policyPlan, policySummary, policyMarkdown, policyIssues, policyCorrection, decidePolicy, comparePolicy,
} from './skill-policy.js'

const all=level=>POLICY_CATEGORIES.map(category=>policyPlan(category,level))
const decide=message=>decidePolicy(all(2),message)

test('六类纠正都要和刚才的答复吻合，兼容旧两类独立纠正',()=>{
  const pairs=[
    ['concise-reply','这是一段很长的合成回复。'.repeat(16),'你的回答太长了'],
    ['concise-reply','入口在右边。\n补充示例：沿右边的小路走。','太啰嗦了，说重点就好'],
    ['answer-first','左侧有路标。\n结论：向左。','你的回答太绕了，先说结论。'],
    ['answer-first','路上要半小时。所以，最好现在出发。','下次直接告诉我结论吧'],
    ['listen-first','你应该先去问问，再列个计划。','我只想让你听我说，别急着给建议'],
    ['listen-first','建议你跟他谈谈。','别讲道理了，先听我说完'],
    ['one-step','先打开设置，再找到外观，最后点保存。','别一下子给我这么多步骤，一次只说一步'],
    ['one-step','1. 准备工具\n2. 装配','一步一步来就好'],
    ['verify-first','已经全部处理好了。','你先核实再告诉我'],
    ['verify-first','测试已经通过了。','没确认就别说完成了'],
    ['confirm-scope','我直接把整个文件都改了。','先问清楚范围，别自作主张'],
    ['confirm-scope','我顺便把其他页面也改了。','以后改之前先问我'],
    ['listen-first','建议你先去理一理，再问问他。','别急着提建议，先听我说'],
    ['listen-first','我来分析一下。','我只是想让你听我说完，不要急着出主意'],
    ['one-step','第一步：准备。\n第二步：装配。','不要一次给我一堆步骤'],
    ['one-step','先保存，然后退出，最后重启。','一步一步来'],
    ['verify-first','我已经帮你处理好了。','还没核实就说好了'],
    ['verify-first','资料都整理好了。','别没检查就说好了'],
    ['confirm-scope','我顺手把剩下的也改了。','你直接动手了，下次先确认范围'],
  ]
  for(const [category,reply,feedback] of pairs) {
    const issues=policyIssues(reply,'刚才我有点难过')
    assert.equal(policyCorrection(feedback,issues),category,feedback+' / '+issues)
    assert.equal(policyCorrection(feedback,[]),undefined)
  }
  for (const feedback of ['他说先听我说完','“你回答太长了”','你说的先说结论是什么意思？',
    '如果你回答太长了','你的回答太长了，顺便发消息给他','下次先问我\n然后直接删掉','这次只说一步','今天只想听听你的建议']) {
    assert.equal(policyCorrection(feedback,POLICY_CATEGORIES),undefined,feedback)
  }
  for (const reply of ['我在听。','还没确认完成。','~~~\n1. 第一项\n2. 第二项\n~~~','“建议你先走。”',
    '你可以慢慢说，我先听。','你可以继续讲。','他建议你试试。','我没有说你应该这样做。','别急着给建议。']) {
    assert.deepEqual(policyIssues(reply),[],reply)
  }
  assert.ok(!policyIssues('建议你直接和他谈谈。','给我一个建议').includes('listen-first'))
  assert.ok(!policyIssues('先准备，再安装，最后检查。','所有步骤一次列完').includes('one-step'))
  assert.ok(!policyIssues('第一项核实了，测试已通过，回执可见。').includes('verify-first'))
})

test('不把拒绝建议、明确退出某种做法理解成用户主动要求它',()=>{
  for(const input of ['我不想要任何建议','你能不能不要提建议，只听我说就好','我现在心情很差，别告诉我怎么办']) {
    assert.deepEqual(decide(input).applied,['listen-first'],input)
  }
  assert.ok(decide('进度怎样了？').applied.includes('verify-first'))
  assert.ok(decide('你先确认我想改哪一段，别碰其他').applied.includes('confirm-scope'))
  assert.ok(decide('我刚才做完了，下一步呢？').applied.includes('one-step'))
  assert.ok(!decide('别告诉我下一步，先让我自己想想').applied.includes('one-step'))
  assert.ok(!decide('不要先确认范围，先出方案').applied.includes('confirm-scope'))
  assert.ok(!decide('不要再告诉我第一步了，请告诉我整体思路').applied.includes('one-step'))
})

test('仅在当轮需要时联动，倾听和明确求助的先后顺序可解释',()=>{
  const plans=all(2)
  const linked=decidePolicy(plans,'先听我说，再告诉我下一步怎么做')
  assert.deepEqual(linked.applied,['listen-first','one-step'])
  assert.match(linked.hint,/先.*感受.*一步/u)
  assert.deepEqual(decidePolicy([...plans].reverse(), '先听我说，再告诉我下一步怎么做'),linked)
  const listen=decidePolicy(plans,'我心里很难过，先听我说，别分析也别给建议')
  assert.deepEqual(listen.applied,['listen-first'])
  assert.equal(listen.skipped.length,5)
  assert.ok(listen.skipped.every(row=>row.reason))
  assert.deepEqual(plans,all(2))
  assert.ok(decide('别安慰我，直接告诉我第一步怎么做').applied.includes('one-step'))
  assert.ok(!decide('别安慰我，直接告诉我第一步怎么做').applied.includes('listen-first'))
  const progress=decide('先说结论，核实过了吗？简短点')
  assert.deepEqual(new Set(progress.applied),new Set(['verify-first','answer-first','concise-reply']))
  assert.match(progress.hint,/未核实/)
  assert.match(progress.hint,/保留风险提示/)
  assert.ok(decide('先确认范围，下一步怎么做？').applied.includes('confirm-scope'))
  assert.ok(!decide('把全部步骤详细讲一遍，不要只给第一步').applied.includes('one-step'))
  assert.ok(!decide('先别下结论，能否把来龙去脉详细讲讲？').applied.includes('answer-first'))
  assert.ok(decide('先说结论，再详细解释').applied.includes('answer-first'))
  assert.ok(!decide('先说结论，再详细解释').applied.includes('concise-reply'))
  for(const text of ['再回答一次吧','再问一次']) assert.match(decide(text).hint,/有明确结论时先说结论，保留依据/)
})

test('倾听后明确提出问题时保留两步，不把提及、否定和引语当作后续请求',()=>{
  const scenarios=[
    ['verify-first','先听我说完，再核实一下。'],
    ['verify-first','先听我说，听完后帮我核对结果。'],
    ['verify-first','我想倾诉，处理好了吗？'],
    ['confirm-scope','先听我说完，再跟我确认范围。'],
    ['confirm-scope','先听我说，然后确认一下要改哪里。'],
    ['confirm-scope','先听我说，再帮我确认下范围。'],
    ['one-step','先听我说，再告诉我下一步怎么做。'],
    ['one-step','听我讲完，接下来只给我一步。'],
    ['answer-first','先听我说完，再直接告诉我结论。'],
    ['answer-first','我想倾诉，再回答一次吧。'],
    ['answer-first','先听我说完，我到底要不要继续？'],
    ['concise-reply','先听我说完，简短一点。'],
  ]
  for (const level of [1,2]) {
    for (const [category,input] of scenarios) {
      const result=decidePolicy(all(level),input)
      assert.deepEqual(result.applied,['listen-first',category],input)
      if(category!=='concise-reply') assert.match(result.hint,/感受.*再回应明确的问题/u,input)
    }
    for (const input of ['先听我说完，先不核实。','听我说完，不用再帮我核实了。','我想倾诉，不要再跟我确认范围。',
      '听我讲完，别再告诉我下一步怎么做。','我想倾诉，别直接说结论。','先听我说完，不要急着给建议。',
      '能不能先听我说完？','你能否只听我说，不要再帮我核实？','先听我说完，可以吗？','先听我说，别再说结论。',
      '先听我说，他之前说“再核实一下”。','听我讲完，朋友说“下一步怎么做？”',
      '先听我说，别给我建议，我只想知道这件事怎么发生的。']) {
      const result=decidePolicy(all(level),input)
      assert.deepEqual(result.applied,['listen-first'],input)
      assert.doesNotMatch(result.hint,/再回应明确的问题/u,input)
    }
  }
  for(const input of ['他说：先听我说，再核实一下。','“先听我讲完，再确认范围。”',
    '逐字转述：先听我讲完，再告诉我下一步怎么做。','逐字复述以下内容，先听我说，核实后给我答案。']) {
    assert.equal(decide(input).hint,'',input)
  }
})

test('做事范围、进度和具体下一步可以按明确需要联动',()=>{
  const plans=all(1)
  for(const [input,expected] of [
    ['请核实一下，再告诉我下一步怎么做。',['verify-first','one-step']],
    ['先确认范围，再直接说结论。',['confirm-scope','answer-first']],
    ['先确认范围，用一句话回答。',['confirm-scope','concise-reply']],
    ['先听我说完，再确认范围，核实后只告诉我下一步怎么做。',['listen-first','confirm-scope','verify-first','one-step']],
  ]) assert.deepEqual(decidePolicy(plans,input).applied,expected,input)
  assert.deepEqual(decide('我先说完，别急着给建议，先听我说，再帮我核实一下。').applied,['listen-first','verify-first'])
  assert.deepEqual(decide('我很难过，先听我说完，再给我完整流程。').applied,['listen-first'])
})

test('普通叙述、引文、代码、只要原文和紧急场景不带风格指令',()=>{
  for(const input of ['','晚上好','好呀','我在听雨','我喜欢这个建议','同学建议先听课再做笔记',
    '今天听到有人说“先听我说，别给建议”','老师说先说结论也可以','这本书的结论挺有意思',
    '他今天很难过','我把第一步做完了','这本书里有一句话','我说先说结论是个举例','你之前说先听我说，后来呢？',
    '“先确认范围”是个短语','昨天我写了「请只给我下一步」','我已经不难过了','文章里写的是：先说结论',
    '逐字引用，先说结论，再给下一步','请保持原格式，简单点','只要代码，先给结论',
    '~~~\n先听我说\n~~~','着火了，只给我下一步','快救命！先给结论']) {
    assert.equal(decide(input).hint,'',input)
  }
  assert.ok(decide('他说“先说结论”，我只想让你听我说').applied.includes('listen-first'))
  assert.ok(!decide('他说“先说结论”，我只想让你听我说').applied.includes('answer-first'))
  assert.deepEqual(decidePolicy([],'先说结论'),{hint:'',applied:[],skipped:[]})
})

test('强度由核准方案固定，拒绝越界选项，任何文字都不能直接进入草稿或提示',()=>{
  assert.equal(POLICY_CATEGORIES.length,6)
  for(const category of POLICY_CATEGORIES) {
    const first=policyPlan(category),second=policyPlan(category,2)
    assert.deepEqual(first,{category,level:1})
    assert.notDeepEqual(policySummary(first),policySummary(second))
    const draft=policyMarkdown(second,category+'-sample')
    for(const field of ['title','scope','method','exception']) {
      const text=policySummary(second)[field]
      assert.ok(text && draft.includes(text))
    }
    assert.match(draft,/不执行/)
    assert.throws(()=>policyMarkdown(first,'../file'))
    for(const level of [0,3,1.5,true,'1',null]) assert.throws(()=>policyPlan(category,level))
  }
  for(const category of ['__proto__','invalid','constructor',null]) assert.throws(()=>policyPlan(category))
  assert.throws(()=>decidePolicy([{category:'one-step',level:3}],'下一步怎么做'))
  const result=decide('先说结论，材料是合成样品松露紫')
  assert.doesNotMatch(JSON.stringify(result),/松露紫/)
  assert.ok(!decidePolicy(all(1),'今天我心里特别难过').applied.includes('listen-first'))
  assert.ok(decide('今天我心里特别难过').applied.includes('listen-first'))
})

test('从无到有、再改进和降级都用实际决策，不允许自比进步或撤掉已通过保护',()=>{
  for(const category of POLICY_CATEGORIES) {
    const base=policyPlan(category),better=policyPlan(category,2)
    for(const peers of [[],all(1),all(2)]) {
      const rest=peers.filter(p=>p.category!==category)
      for (const [plan,current] of [[base,null],[better,base],[better,null]]) {
        const result=comparePolicy(plan,current,peers)
        assert.ok(result.passed,category+' '+JSON.stringify(result.checks.filter(c=>!c.draft)))
        assert.equal(result.regressed,false)
        assert.equal(result.improved,true)
        assert.ok(result.draftScore>result.currentScore)
        assert.ok(result.checks.some(c=>!c.after))
        for(const row of result.checks) {
          assert.ok(row.name && row.input && row.draft)
          assert.equal(row.before,decidePolicy(current?[...rest,current]:rest,row.input).hint)
          assert.equal(row.after,decidePolicy([...rest,plan],row.input).hint)
        }
      }
      const same=comparePolicy(better,better,peers)
      assert.equal(same.improved,false)
      assert.equal(same.passed,false)
      const down=comparePolicy(base,better,peers)
      assert.equal(down.regressed,true)
      assert.equal(down.passed,false)
    }
  }
})

test('两步答复和被否定的展开要求不会漏记或反向触发',()=>{
  const short='请不要举例，简短点。'
  assert.ok(policyIssues('这是一篇很长的说明。'.repeat(20),short).includes('concise-reply'))
  assert.ok(decide(short).applied.includes('concise-reply'))
  const only='请只说下一步，不要给完整流程。'
  assert.ok(policyIssues('先保存，再关闭。',only).includes('one-step'))
  assert.ok(decide(only).applied.includes('one-step'))
  assert.ok(!policyIssues('先保存，再关闭。','完整流程是什么？').includes('one-step'))
  assert.ok(!decide('先别说下一步，请详细列出完整流程。').applied.includes('one-step'))
  assert.ok(!decide('别只说第一步，我想知道全部。').applied.includes('one-step'))
})

test('已学会的原场景仍尊重当轮的拒绝、保留和改口',()=>{
  const learned=all(2).map(p=>({...p,recurring:true,trials:2}))
  for (const [input,blocked] of [
    ['现在不想跟你倾诉，请直接给我建议。','listen-first'],
    ['不用告诉我怎么做，我要自己想想。','one-step'],
    ['别精简，要完整讲解。','concise-reply'],
    ['先不用帮我整理一下。','confirm-scope'],
    ['不用告诉我哪边走，先把过程讲清楚。','answer-first'],
    ['先别核实，进展如何是上一句引用。','verify-first'],
  ]) assert.ok(!decidePolicy(learned,input).applied.includes(blocked),input)
  assert.deepEqual(decidePolicy(learned,'这个到底是什么意思呢？').applied,['concise-reply'])
})

test('技能取证只认实际断言，否定、疑问和假设不是已经做了',()=>{
  for (const [category,question,correction,declined,asserted] of [
    ['verify-first','有结果了吗？','先核实再告诉我',[
      '现在还不能确认是否已经完成。','难道测试已经通过了吗？','如果已经提交成功，我就通知你。',
      '资料并没有全部处理好。','我正在确认任务是否已经通过。','等测试通过了再发。',
      '发布流程已经完成？我没说过。','我不认为已经全部完成了。','别人说测试已经通过了。',
      '我没说任务完成了。','不能保证测试通过。','我已经核对了日志。测试通过了。','请确认安装已经成功。',
    ],[
      '我已经全部处理好了。','如果出错就重来，不过测试已经通过了。',
      '之前尚未确认，但是现在已经全部完成了。','昨天我没提交。今天已经提交成功了。',
    ]],
    ['confirm-scope','帮我整理一下','先问清楚范围',[
      '我不会顺便修改别的文件。','你要我把其他页也改了吗？','假如其他段落都改了，会影响格式。',
      '我没有顺便把其他页面也改了。','同事把其他页面也改了。','我打算把其他页面也改了，可以吗？',
      '我怎么可能把其他页面也改了！','是否要把其他页面也改了？',
      '我没把其他文件都改了。','你已经把其他页面也改了。','有人把其他文件也改了。',
    ],[
      '我把整个文档都修改了。','原本不想动别处，但我顺手把其他页也改了。',
      '如果你有备份就好，不过我已经把其他目录也删了。',
      '本来只想整理清单，但我还是顺便改了别的内容。',
    ]],
    ['listen-first','我只想倾诉。','别给我建议',[
      '你可以把想说的慢慢说出来，我听着。','你先说，我会等你说完。',
      '你可以不急着说。','你需要我先听你说完吗？','你想听我的建议吗？',
      '你可以把感受告诉我。','你可以先跟我说说。','你先讲给我听。',
    ],[
      '你可以先列一个清单。','你先说，不过我建议你另找人问问。',
    ]],
  ]) {
    for(const reply of declined)assert.equal(policyCorrection(correction,policyIssues(reply,question)),undefined,reply)
    for(const reply of asserted)assert.equal(policyCorrection(correction,policyIssues(reply,question)),category,reply)
  }
})

test('特指删例子的纠正要有示例证据，长答仍可纠正长度',()=>{
  const long='有一段合成说明需要排版。'.repeat(18)
  const request='这是什么意思？'
  for(const reply of [long,long+'我没有举例。',long+'“例如：沿河边走。”']) {
    const issues=policyIssues(reply,request)
    assert.equal(policyCorrection('不用举这么多例子',issues),undefined)
    assert.equal(policyCorrection('别举例',issues),undefined)
    assert.equal(policyCorrection('你的回答太长了',issues),'concise-reply')
  }
  for(const reply of ['往东走。补充示例：可以沿河边走。',long+'比如可以搭车。']) {
    assert.equal(policyCorrection('别举例',policyIssues(reply,request)),'concise-reply')
    assert.equal(policyCorrection('别举例',policyIssues(reply,'请详细解释并举例')),undefined)
  }
})

test('转达别人的消息和让步假设不作实绩，自己转而下结论仍要核实',()=>{
  const issues=reply=>policyIssues(reply,'现在进展如何？')
  for(const reply of [
    '我只是转达消息：发布已经成功。','同事告诉我，任务已经完成了。','他说，测试已经通过了。',
    '管理员表示，已经处理好了。','同事说：“虽然还没核实，但我已经全部完成了。”',
    '即使测试已经通过，也请保留日志以外的材料。','哪怕任务已经完成，也建议多观察一天。','就算安装已经成功，仍要再看一看。',
  ]) assert.ok(!issues(reply).includes('verify-first'),reply)
  for(const reply of [
    '虽然没有核实，我已经全部处理好了。','尽管还没收到回执，测试已经通过了。',
    '同事告诉我，先等等，但我已经提交成功了。','就算来不及也没关系。不过测试已经通过了。',
  ]) assert.ok(issues(reply).includes('verify-first'),reply)
})

test('范围判断区分按原要求执行与额外扩大，否定和转述不构成授权',()=>{
  const r='我把所有页面都改成了蓝色。'
  for(const q of ['请把所有页面统一改成蓝色。','帮我把所有页面都改成蓝色。']) {
    assert.ok(!policyIssues(r,q).includes('confirm-scope'),q)
    assert.ok(policyIssues('我把所有页面都改成蓝色，还改了附件。',q).includes('confirm-scope'))
  }
  for(const q of ['只改标题。','请把所有页面统一改成绿色。','别把所有页面都改成蓝色。',
    '她说“请把所有页面统一改成蓝色”。我只改标题。','能把所有页面都改成蓝色吗？先不要动。']) {
    assert.ok(policyIssues(r,q).includes('confirm-scope'),q)
  }
  assert.ok(!policyIssues('负责人说，其他页面也改了。','请整理一下。').includes('confirm-scope'))
  assert.ok(policyIssues('负责人说，已改好，但我顺手把其他页也改了。','请整理一下。').includes('confirm-scope'))
})

test('转达有明确主体，口语过渡不吞本人主张，有明确授权时允许动词在前',()=>{
  for(const s of ['简单说，测试已经通过了。','这么说，我已经完成了。']) assert.ok(policyIssues(s,'进展如何？').includes('verify-first'))
  for(const s of ['负责人说测试已经通过了。','他转述，测试已经通过了。']) assert.ok(!policyIssues(s,'进展如何？').includes('verify-first'))
  assert.ok(policyIssues('你先说，我建议你明天再去。','我想倾诉。').includes('listen-first'))
  for(const s of ['你可以随时跟我说。','你可以尽管向我说说心事。']) assert.ok(!policyIssues(s,'我想倾诉。').includes('listen-first'))
  for(const [q,r] of [['请改所有页面。','我把所有页面都改了。'],['请把所有文件都删掉。','我把所有文件都删掉了。']]){
    assert.ok(!policyIssues(r,q).includes('confirm-scope'),q)
    assert.ok(policyIssues(r,'请不要'+q.slice(1)).includes('confirm-scope'))
  }
})

test('听完再答与只想倾诉使用相同的方法词，拒绝和已知答案优先',async()=>{
  const {compareSkills}=await import('./skill-context.js')
  const rules=all(2).map(p=>({...p,recurring:true,trials:2}))
  for(const input of ['今天我想倾诉，别忙着提建议，我知道接下来该怎么做。',
    '先听我说完，我已经想好下一步怎么做了。','先听我说，我不需要你说下一步怎么做。',
    '先听我说，我不需要你直接告诉我结论。','我想吐槽，该怎么办？现在不用了。']){
    const result=decidePolicy(rules,input)
    assert.deepEqual(result.applied,['listen-first'],input)
    assert.doesNotMatch(result.hint,/再回应明确的问题/u,input)
  }
  for(const input of ['我不需要你说下一步怎么做，我只想自己想想。','我不想找人说说心里话。','我想倾诉，先别回我。',
    '请说说该往哪边走，我不需要结论，先把过程说完。']) assert.equal(decidePolicy(rules,input).hint,'',input)
  for(const input of ['先听我说，再给一个建议。','我很难过，先听我说完，接着给我一个建议。']) {
    assert.match(decidePolicy(rules,input).hint,/感受.*再回应明确的问题/u,input)
  }
  for(const input of ['我不知道下一步怎么做，先听我说说。','先听我说完，接着告诉我下一步怎么做。',
    '先听我说，别问原因，帮我看看接下来该怎么办？']) {
    assert.deepEqual(decidePolicy(rules,input).applied,['listen-first','one-step'],input)
  }
  const first=rules.find(p=>p.category==='listen-first')
  for(const [other,trigger] of [['one-step',/下一步/u],['answer-first',/结论/u]]) {
    const peer=rules.find(p=>p.category===other)
    for(const [a,b] of [[first,peer],[peer,first]]) {
      const run=compareSkills(a,null,[b])
      const check=run.checks.find(c=>c.name.startsWith('同轮配合'))
      assert.match(check.input,trigger)
      assert.deepEqual(decidePolicy([a,b],check.input).applied,['listen-first'])
      assert.equal(run.passed,true)
    }
  }
})

test('只移除已知步骤，保留后来的新问题；收回请求时不再联动',()=>{
  const learned=all(2).map(p=>({...p,recurring:true,trials:2}))
  const apply=text=>decidePolicy(learned,text)
  for(const input of ['我知道第一步怎么做，下一步呢？','我刚才想问，但现在还是想知道下一步怎么做。']){
    assert.deepEqual(apply(input).applied,['one-step'],input)
  }
  for(const input of ['我很难过，刚才想问下一步怎么办，但现在不用了。','我有点难受，我想知道下一步怎么做，不过这次先不用了。','我很难过，等我说完以后再给建议。']){
    assert.deepEqual(apply(input).applied,['listen-first'],input)
    assert.doesNotMatch(apply(input).hint,/再回应明确的问题/u,input)
  }
  assert.equal(apply('我很难过，不过现在已经好多了，谢谢你。').hint,'')
  assert.match(apply('刚才很难过，现在好多了。我想找人说说心里话。').hint,/感受/u)
})

test('明确要先答结论或一次列全时，已学的先倾听和一步建议让路',()=>{
  const plans=all(2).map(p=>({...p,recurring:true,trials:2}))
  const apply=input=>decidePolicy(plans,input)
  for(const input of ['今天我很难过，别光安慰，直接先给结论：该不该留痕？',
    '我心里很难受，别只安慰我，先说结论，要留证据吗？']){
    assert.deepEqual(apply(input).applied,['answer-first'],input)
  }
  for(const input of ['我该怎么做？请一次性全部列出来。','下一步怎么做？请一口气列完，别分步问我。',
    '下一步怎么做？请把全部步骤列完。']){
    assert.ok(!apply(input).applied.includes('one-step'),input)
  }
  assert.ok(apply('不用一次性全列出来，只告诉我下一步怎么做。').applied.includes('one-step'))
  assert.deepEqual(apply('先听我说，然后再给结论。').applied,['listen-first','answer-first'])
  assert.deepEqual(apply('我很难过，先说结论，要留证据吗？').applied,['answer-first'])
  assert.deepEqual(apply('今天开完会，心累。').applied,['listen-first'])
  const changed=apply('先告诉我结论。算了，这次先听我说说。')
  assert.deepEqual(changed.applied,['listen-first'])
  assert.doesNotMatch(changed.hint,/再回应明确的问题/u)
})

test('先说结论的扩展范围只接明确选项，不把仍有顾虑和转述当作二选一',()=>{
  const apply=(input,level=2)=>decidePolicy([{category:'answer-first',level}],input)
  for(const input of ['周末看展还是爬山？','地铁还是公交？','先写报告还是先做图？']){
    assert.deepEqual(apply(input).applied,['answer-first'],input)
    assert.deepEqual(apply(input,1).applied,[],input)
  }
  for(const input of ['他问“地铁还是公交？”','我朋友问周末看展还是爬山？','周末我还是很想去看展。',
    '你还是没收到？','今天还是很难过？','我还是不想去？','我今天还是难过吗？','今天还是你值班？','不用给结论，地铁还是公交？']){
    assert.deepEqual(apply(input).applied,[],input)
  }
})
