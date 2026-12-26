import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sample, samplingOptions, perspectivePairs, evaluate } from '../scripts/prompt-sampling.mjs'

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
