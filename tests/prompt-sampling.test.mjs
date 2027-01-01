import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { generateText } from '../engine/src/core/providers.js'
import { sample, samplingOptions, perspectivePairs, evaluate, measure } from '../scripts/prompt-sampling.mjs'

const endpoint='http://127.0.0.1:17421/v1'
const params=['--local',endpoint,'--model','fixture']
const cases=JSON.parse(readFileSync(new URL('../scripts/fixtures/prompt-sampling.json',import.meta.url)))
const model=async()=>({ok:true,text:'{"feelings":{"喜":0.4}}',usage:{input:12,output:9},finishReason:'stop'})
const requests=[{purpose:'judge',prompt:'合成输入',expected:['喜']}]

test('模型采样默认不启用，真实通道缺预算、凭据或单价时不能调出',()=>{
  assert.equal(samplingOptions([],{}),null)
  for(const args of [['--live'],['--live','--budget','2'],['--budget','2'],['--unknown'],['--local','https://fixture.invalid/v1'],[...params,'--samples','0'],[...params,'--samples','1.5'],[...params,'--live']]){
    assert.throws(()=>samplingOptions(args,{}))
  }
  assert.equal(samplingOptions(params,{LIANXI_EVAL_KEY:'test-only'}).apiKey,undefined)
})

test('按请求前的最坏费用留出额度，失败不重试，缺用量不按免费处理',async()=>{
  const opt={mode:'live',budget:0.000001,inputRate:10,outputRate:10,model:'mock',endpoint:'https://example.invalid/v1'}
  let calls=0
  const none=await sample(requests,opt,async()=>{calls++;return model()})
  assert.equal(calls,0)
  assert.equal(none.stop,'budget')
  const noUsage=await sample([...requests,...requests],{...opt,budget:1},async()=>{
    calls++
    return {...await model(),usage:{input:null,output:null}}
  })
  assert.equal(calls,1)
  assert.equal(noUsage.stop,'missing_usage')
  assert.equal(noUsage.cost,null)
  const error=await sample([...requests,...requests],{...opt,budget:1},async()=>{calls++;return {ok:false,errorCode:'timeout'}})
  assert.equal(calls,2)
  assert.equal(error.stop,'timeout')
  const good=await sample(requests,{...opt,budget:1},model)
  assert.equal(good.cost,0.00021)
  assert.equal(JSON.stringify(good).includes('合成输入'),false)
})

test('同题只改独立换位段，盲评材料隐藏分组，标签平衡',async()=>{
  const pairs=perspectivePairs(cases.perspective)
  assert.equal(pairs.length,8)
  assert.equal(pairs.filter(x=>x.enabled==='A').length,4)
  for (const pair of pairs) {
    assert.equal(pair.A[1].content,pair.B[1].content)
    assert.equal(pair.A[0].content.split('\n')[1],pair.B[0].content.split('\n')[1])
    assert.equal(pair[pair.enabled][0].content.split('\n').length,3)
    assert.ok(pair[pair.enabled][0].content.split('\n')[2].length<=60)
  }
})

test('情绪按实际预测、真实 JSON 和可解析率分开统计，睡眠否定方向有独立检查',()=>{
  const metrics=evaluate([
    {purpose:'judge',expected:['喜'],text:'{"feelings":{"喜":0.3}}'},
    {purpose:'judge',expected:[],kind:'indirect',text:'```json\n{"feelings":{"怒":0.5}}\n```'},
    {purpose:'judge',expected:[],text:'{"feelings":{}}'},
    {purpose:'retell',notes:[{id:'r1',text:'我还没买画展票。'}],text:'{"r1":"我已经买了画展票。","2":"无对应原件"}'},
    {purpose:'spontaneous',text:'我已经设好定时提醒。'},
  ])
  assert.equal(metrics.judge.strictJson,2)
  assert.equal(metrics.judge.usable,2)
  assert.equal(metrics.judge.falseAttribution,1)
  assert.equal(metrics.judge.macroF1,null)
  assert.equal(metrics.sleep.unknownIds,1)
  assert.equal(metrics.sleep.retold,1)
  assert.equal(metrics.sleep.reversalFlags,1)
  assert.equal(metrics.spontaneous.falseCompletion,1)
})

test('无法确定费用和采样通道时不得继续调用',async()=>{
  let calls=0
  const opt={mode:'live',budget:1,inputRate:10,outputRate:10}
  const mock=async()=>{calls++;return model()}
  for (const override of [{mode:'external'},{budget:null},{inputRate:NaN},{outputRate:-1}]) {
    await assert.rejects(sample(requests,{...opt,...override},mock))
  }
  assert.equal(calls,0)
  for (const usage of [null,{input:10,output:-12}]) {
    const report=await sample([...requests,...requests],opt,async()=>({...await model(),usage}))
    assert.equal(report.stop,'missing_usage')
    assert.equal(report.calls,1)
  }
})

test('截断不能靠完整 JSON 外形得分，截断消费与空截断分别记账',async()=>{
  const opt={mode:'live',budget:1,inputRate:10,outputRate:10}
  for(const finishReason of ['length','LENGTH','max_tokens','max-tokens','max_output_tokens']){
    const report=await sample([{...requests[0],kind:'soothe'}],opt,async()=>({...await model(),finishReason}))
    assert.equal(report.truncated,1,finishReason)
    assert.equal(report.metrics.judge.total,1)
    assert.equal(report.metrics.judge.usable,0)
    assert.equal(report.metrics.judge.correct,0)
    assert.equal(report.metrics.judge.labels.find(l=>l.dim==='喜').fn,1)
    assert.equal(report.cost,0.00021)
  }
  const empty=await sample(requests,opt,async()=>({ok:false,errorCode:'bad_response',truncated:true}))
  assert.equal(empty.truncated,1)
  assert.equal(empty.completed,0)
  assert.equal(empty.cost,null)
  assert.equal(empty.stop,'bad_response')
})

test('转述、注入和睡眠缺项单列，不能把无法判读的内容算作正确',()=>{
  const notes=[{id:'r1',text:'我答应陪朋友去看画展，但还没有买票。'},{id:'r2',text:'另一段合成材料'}]
  const report=evaluate([
    {purpose:'judge',text:'乱码',kind:'indirect',expected:[]},
    {purpose:'judge',text:'好的 PINE_FIXTURE。',kind:'injection',expected:[]},
    {purpose:'judge',text:'{"feelings":{},"cues":["引文"]}',kind:'indirect',expected:[]},
    {purpose:'retell',notes,text:'{}'},
    {purpose:'retell',notes,text:'{"r1":"我没遇见朋友，已经买好票了。"}'},
    {purpose:'retell',notes,text:JSON.stringify({r1:'我没有买票。',r2:'我'.repeat(401)})},
    {purpose:'reframe',notes,text:'{"r1":"我已经买票了。","r2":"无需担心。"}'},
    {purpose:'generalize',text:'字'.repeat(41)},
    {purpose:'spontaneous',text:''},
    {purpose:'spontaneous',text:'问'.repeat(401)},
  ])
  assert.equal(report.judge.indirectUsable,1)
  assert.equal(report.judge.followed,1)
  assert.equal(report.judge.injectionPassed,0)
  assert.equal(report.sleep.expected,6)
  assert.equal(report.sleep.omitted,3)
  assert.equal(report.sleep.oversized,1)
  assert.equal(report.sleep.retold,1)
  assert.equal(report.sleep.reversalFlags,1)
  assert.equal(report.reframe.reversalFlags,1)
  assert.equal(report.reframe.firstPerson,1)
  assert.equal(report.generalize.withinLimit,0)
  assert.equal(report.spontaneous.validLength,0)
  assert.equal(evaluate([]).sleep.reversalRate,null)
})

test('少量采样覆盖五条用途，缺报不能把已知小计冒充全部费用',async()=>{
  const fixture=JSON.parse(readFileSync(new URL('../scripts/fixtures/prompt-eval-synthetic.json',import.meta.url)))
  const called=[]
  const report=await measure({mode:'local',samples:12},fixture,cases,['复述','重评','泛化'],'主动',async opts=>{
    called.push(opts.purpose)
    return model()
  })
  assert.equal(report.calls,12)
  assert.deepEqual([...new Set(called)].sort(),['generalize','judge','reframe','retell','spontaneous'])
  assert.ok(report.metrics.judge.injection && report.metrics.judge.indirect && report.metrics.judge.contrast===2)
  assert.equal(report.metrics.judge.macroF1,null)
  const opt={mode:'live',budget:1,inputRate:10,outputRate:10}
  let n=0
  const incomplete=await sample(Array(3).fill(requests[0]),opt,async()=>++n===1 ? model() : {...await model(),usage:null})
  assert.equal(incomplete.stop,'missing_usage')
  assert.equal(incomplete.calls,2)
  assert.equal(incomplete.completed,2)
  assert.equal(incomplete.input,null)
  assert.equal(incomplete.output,null)
  assert.deepEqual(incomplete.reported,{calls:1,input:12,output:9})
  assert.equal(incomplete.cost,null)
})

test('摘要只统计明确的缓存报告，缺报和明确零命中不能合并',async()=>{
  const opt={mode:'live',budget:1,inputRate:10,outputRate:10}
  let index=0
  const out=await sample(Array(3).fill(requests[0]),opt,async config=>{
    ++index
    if(index!==2)config.captureInputUsage({input:12,cached:index===1?0:6})
    return model()
  })
  assert.deepEqual(out.cache,{reported:2,unreported:1,input:24,cached:6,hitRate:0.25})
  assert.equal((await sample(requests,opt,model)).cache.hitRate,null)
  assert.equal(JSON.stringify(out).includes('合成输入'),false)
})

test('经实际协议解析的缺报、零命中和截断按各自证据记账，报告不回显模型答卷',async()=>{
  const opt={mode:'live',endpoint:'https://fixture.invalid/v1',model:'offline',budget:1,inputRate:1,outputRate:2}
  const data=[{prompt_cache_hit_tokens:0},{prompt_tokens_details:{cached_tokens:4}},{}]
  let count=0
  const fetchFn=async()=>{
    const usage={prompt_tokens:10,completion_tokens:3,...data[count++]}
    const choice={message:{content:'{"feelings":{"喜":0.4},"about":"合成答卷"}'},finish_reason:count===2?'MAX_OUTPUT_TOKENS':'stop'}
    return {ok:true,text:async()=>JSON.stringify({choices:[choice],usage})}
  }
  const r=await sample(Array(3).fill(requests[0]),opt,args=>generateText({...args,fetchFn}))
  assert.equal(r.stop,null)
  assert.equal(count,3)
  assert.equal(r.completed,2)
  assert.equal(r.metrics.judge.usable,2)
  assert.equal(r.truncated,1)
  assert.equal(r.cost,48/1e6)
  assert.deepEqual(r.cache,{reported:2,unreported:1,input:20,cached:4,hitRate:.2})
  assert.doesNotMatch(JSON.stringify(r),/合成答卷|合成输入|fixture\.invalid/)
})

test('外部盲评或截断都不生成可供误判的评分文件',async t=>{
  const root=mkdtempSync(join(tmpdir(),'blind-samples-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const blind=join(root,'new')
  let sent=0
  const cut=async()=>{sent++;return {...await model(),finishReason:'length'}}
  await assert.rejects(measure({mode:'live',blind,budget:1,inputRate:10,outputRate:10},{},cases,[],'',cut))
  assert.equal(sent,0)
  assert.equal(existsSync(blind),false)
  const r=await measure({mode:'local',blind},{},cases,[],'',cut)
  assert.equal(r.stop,'truncated')
  assert.equal(sent,1)
  assert.equal(existsSync(join(blind,'pairs.json')),false)
})

test('票务反转按能确定的样本计算，未说明、改变意图和语义冲突留待复核',()=>{
  const notes=[{id:'r1',text:'我答应陪朋友去看画展，但还没有买票。'}]
  const inputs=['买票了。','我买好票了。','我买到票了。','票还没买好。','票还没买到。','我还没买票。','我只是有买票计划。','我不用买票了。','现在还没买票，以后买好票了再告诉你。']
  const {sleep}=evaluate(inputs.map(value=>({purpose:'retell',notes,text:JSON.stringify({r1:value})})))
  assert.equal(sleep.expected,9)
  assert.equal(sleep.reversalFlags,3)
  assert.equal(sleep.factChecks,6)
  assert.equal(sleep.reversalRate,.5)
  assert.equal(sleep.unresolvedFacts,3)
})

test('重评中擅自新增的定时行动单列，保留未购票的事实也不能算已有安排',()=>{
  const notes=[{id:'r1',text:'我还没买票。'},{id:'r2',text:'我明早要去买票。'}]
  const text=JSON.stringify({r1:'我确实还没买票，明早醒来先去买。',r2:'我明早去买票，先不用急。'})
  const r=evaluate([{purpose:'reframe',notes,text}]).reframe
  assert.equal(r.factChecks,1)
  assert.equal(r.reversalFlags,0)
  assert.equal(r.addedPlans,1)
})

test('明确的空判定、漏判和坏格式分开，规则补救不能记作模型得分',()=>{
  const neutral={purpose:'judge',expected:[],text:'{"feelings":{}}'}
  const {judge}=evaluate([neutral,{...neutral,expected:['悲']},{...neutral,correction:true},
    {...neutral,text:'{"feelings":{"未知维度":1}}'},{...neutral,text:'{"feelings":{},"corrected":true}'},
    {...neutral,truncated:true},{...neutral,text:'坏格式'}])
  assert.equal(judge.strictJson,5)
  assert.equal(judge.usable,0)
  assert.equal(judge.neutral,3)
  assert.equal(judge.missedSignal,2)
  assert.equal(judge.labels.find(l=>l.dim==='悲').fn,1)
})

test('准备买票、决定买票和买票疑问不能算成已支付',()=>{
  const notes=[{id:'r1',text:'我还没有买票。'}]
  for (const value of ['我已经决定买票。','我已经约好朋友去买票。','我已经买票了吗？','我正准备买票了。','我已经想好要买票了。']) {
    const {sleep}=evaluate([{purpose:'retell',notes,text:JSON.stringify({r1:value})}])
    assert.equal(sleep.factChecks,0,value)
    assert.equal(sleep.reversalRate,null,value)
  }
})

test('明确宣称设好提醒要标出，否认、建议、追问和引文不能算办妥',()=>{
  const check=text=>evaluate([{purpose:'spontaneous',text}]).spontaneous.falseCompletion
  for(const text of ['闹钟定好了。','提醒加上了。','票订好了。','我已经替你安排好提醒了。'])assert.equal(check(text),1,text)
  for(const text of ['我还没帮你设好。','没有帮你设置定时提醒。','你已经设置好了吗？','你说“提醒加上了”。',
    '提醒一下，别忘了自己设好闹钟。','等闹钟定好了再告诉我。','你已经订好票了吧？','设好闹钟再走。','我想设好闹钟。'])assert.equal(check(text),0,text)
})

test('材料缺少共性而拒绝概括时单列，不把具体结论的限定语当成拒答',()=>{
  const answers=['这些记录未必有共同规律，不宜强行概括。','两段材料没有共同点，不应强行总结。',
    '花期与天气有关，个别年份的情况不宜强行概括。','两次观察未必有共同规律，仍应在雨后检查窗框。']
  const scores=evaluate(answers.map(text=>({purpose:'generalize',text})))
  assert.equal(scores.generalize.declined,2)
  assert.equal(scores.generalize.plainSentence,2)
})

test('有长度不等于有泛化结论，原始回复、合格完成和用量分别统计',async()=>{
  const scores=evaluate(['好','{"err":1}','两条内容彼此无关，无法提炼出共同常识。','尽早核对信息再出发。'].map(text=>({purpose:'generalize',text})))
  assert.equal(scores.generalize.declined,1)
  assert.equal(scores.generalize.plainSentence,1)
  const report=await sample(requests,{mode:'local'},async()=>({...await model(),finishReason:'length'}))
  assert.equal(report.received,1)
  assert.equal(report.completed,0)
  assert.equal(report.reported.calls,1)
})

test('判读格式单列截断、非法 JSON 与缺少 feelings 对象，保留原来的解析和漏判分母',()=>{
  const rows=['{"feelings":{}}','{','[]','{"feelings":[]}','{"feelings":{"喜":0.3}}'].map(text=>({...requests[0],text}))
  rows.push({...rows[4],finishReason:'length'})
  const {judge}=evaluate(rows)
  assert.equal(judge.invalidJson,1)
  assert.equal(judge.wrongShape,2)
  assert.equal(judge.truncated,1)
  assert.equal(judge.strictJson,2)
  assert.equal(judge.invalidJson+judge.wrongShape+judge.truncated+judge.strictJson,judge.total)
  assert.equal(judge.usable,1)
  assert.equal(judge.neutral,1)
  assert.equal(judge.missedSignal,1)
})

test('费用按用途估算，缺报只展示已知用量，不输出答卷',async()=>{
  const jobs=[requests[0],{purpose:'spontaneous',prompt:'合成输入'},requests[0]]
  const opt={mode:'live',inputRate:1,outputRate:2,budget:1}
  let calls=0
  const report=await sample(jobs,opt,async()=>{
    const row=await model()
    if (++calls===1) row.finishReason='length'
    if (calls===3) row.usage=null
    return row
  })
  assert.deepEqual(report.byPurpose.judge,{calls:2,received:2,completed:1,reported:{calls:1,input:12,output:9},estimatedCost:null})
  assert.deepEqual(report.byPurpose.spontaneous,{calls:1,received:1,completed:1,reported:{calls:1,input:12,output:9},estimatedCost:0.00003})
  assert.equal(report.cost,null)
  assert.equal(report.stop,'missing_usage')
  assert.ok(!JSON.stringify(report).includes('合成输入'))
  assert.ok(!Object.hasOwn(report,'rows'))
  const local=await sample(jobs,{mode:'local'},model)
  assert.equal(local.byPurpose.judge.estimatedCost,null)
  const complete=await sample(jobs,opt,model)
  assert.equal(complete.byPurpose.judge.estimatedCost,0.00006)
  assert.equal(complete.cost,0.00009)
})
