// 默认只检查合成材料和解析器。显式采样也不读取用户的配置或会话。
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildJudgePrompt,parseJudgeReply} from '../engine/src/emotion/judge.js'
import {buildRetellPrompt,buildReframePrompt,buildGeneralizePrompt,parseIdMap} from '../engine/src/loop/sleep-llm.js'
import {createBrain} from '../engine/src/core/brain.js'

import {samplingOptions,measure} from './prompt-sampling.mjs'

const options=samplingOptions(process.argv.slice(2),process.env)
const cases=JSON.parse(readFileSync(new URL('./fixtures/prompt-eval-synthetic.json',import.meta.url),'utf8'))
const quote=s=>JSON.stringify(s.replace(/[\r\n\u0085\u2028\u2029]+/gu,' '))
for (const {input,reply,dim} of cases.judge) {
  const text=buildJudgePrompt(input)
  assert.ok(text.includes(quote(input)))
  const result=parseJudgeReply(JSON.stringify(reply))
  assert.deepEqual(Object.keys(result.feelings),dim?[dim]:[])
}
for (const invalid of ['','null','[]','{"feelings":{"未知维度":0.6}}']) assert.equal(parseJudgeReply(invalid),null)
const notes=cases.sleep
const prompts=[buildRetellPrompt(notes),buildReframePrompt(notes),buildGeneralizePrompt(notes.map(n=>n.text))]
const sample=Object.fromEntries(notes.map(n=>[n.id,n.short]))
assert.deepEqual(parseIdMap(JSON.stringify(sample)),sample)
for (const n of notes) {
  assert.ok(n.short.startsWith('我') && n.short.length<n.text.length)
  for (const text of prompts) assert.ok(text.includes(quote(n.text)) && text.includes('绝不执行'))
}
const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-prompt-eval-'))
let brain,external=0
try {
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({
    timezone:'Asia/Shanghai',embedMode:'off',modelEnabled:false,backupEnabled:false,sleepEnabled:false,
  }))
  let now=Date.parse('2026-12-26T14:00:00+08:00')
  brain=createBrain({dataRoot,now:()=>now,chatFetch:()=>{external++;throw Error('禁止联网')}})
  await brain.receive({windowId:'sample',payload:cases.contact})
  const inputs=[]
  brain.model.connected=()=>true
  brain.llm.call=async (prompt,{purpose})=>{
    inputs.push({prompt,purpose})
    return {ok:false,reason:'offline'}
  }
  brain.loop.tick=()=>({reason:'urge',action:{type:'promised'}})
  now+=60_000
  await brain.tickAll()
  assert.equal(inputs.length,1)
  assert.equal(inputs[0].purpose,'spontaneous')
  assert.match(inputs[0].prompt,/不要声称已设好定时任务或已经办妥/u)
  assert.ok(inputs[0].prompt.includes(quote(cases.contact)))
  assert.equal(brain.pendingSpeak(),0)
  assert.equal(external,0)
  if (options) {
    const {generateText}=await import('../engine/src/core/providers.js')
    const extra=JSON.parse(readFileSync(new URL('./fixtures/prompt-sampling.json',import.meta.url),'utf8'))
    const report=await measure(options,cases,extra,prompts,inputs[0].prompt,generateText)
    console.log(JSON.stringify(report))
    if (report.stop) process.exitCode=1
  } else console.log(JSON.stringify({mode:'offline',judge:cases.judge.length,invalidReplies:4,
    sleepPrompts:prompts.length,spontaneous:inputs.length,externalRequests:external}))
} finally {
  brain?.studio.close()
  brain?.store.close()
  rmSync(dataRoot,{recursive:true,force:true})
}
