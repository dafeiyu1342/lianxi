// 评测只使用仓库内合成题。独立凭据、显式费用上限和单次请求，不读任何用户配置。
import {parseArgs} from 'node:util'
import {randomInt} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {BRIEF_RULES} from '../engine/src/brief.js'
import {EMOTIONS} from '../engine/src/emotion/emotion.js'
import {buildJudgePrompt,parseJudgeReply} from '../engine/src/emotion/judge.js'
import {finishInfo} from '../engine/src/core/providers.js'
import {claimsCompletion} from '../engine/src/core/outreach.js'
import {addsTimedAction,declinedGeneralization,parseIdMap} from '../engine/src/loop/sleep-llm.js'
import {renderPerspectiveHint} from '../panel/src/cognition.js'

const cap=192
const string={type:'string'}
function positive(value) {
  const n=Number(value)
  if (!Number.isFinite(n) || n<=0) throw Error('需要明确的正数预算和单价')
  return n
}

export function samplingOptions(args,env) {
  if (!args.length) return null
  const {values:v}=parseArgs({args,options:{local:string,live:{type:'boolean'},model:string,budget:string,samples:string,blind:string}})
  const samples=Number(v.samples ?? 30)
  if (!Number.isInteger(samples) || samples<1 || samples>30) throw Error('样本数须为 1 到 30')
  if (v.local) {
    if (v.live || v.budget || !v.model || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/v1$/u.test(v.local)) {
      throw Error('本机测评只允许显式指定回环端口、模型名和评测选项')
    }
    if (v.blind && v.samples) throw Error('盲评固定比较全部八题')
    return {mode:'local',endpoint:v.local,model:v.model,samples,blind:v.blind}
  }
  if (!v.live || v.blind || v.model || !v.budget) throw Error('外部采样需要 --live 和 --budget')
  const {LIANXI_EVAL_URL:endpoint, LIANXI_EVAL_MODEL:model, LIANXI_EVAL_KEY:apiKey}=env
  if (!endpoint || !model || !apiKey || !URL.canParse(endpoint)) throw Error('缺少专用评测配置')
  const url=new URL(endpoint)
  if (url.protocol!=='https:' || url.username || url.password || url.search || url.hash) throw Error('评测端点必须为无凭据的 HTTPS 地址')
  return {mode:'live',endpoint,model,apiKey,samples,budget:positive(v.budget),
    inputRate:positive(env.LIANXI_EVAL_INPUT_PER_MILLION),outputRate:positive(env.LIANXI_EVAL_OUTPUT_PER_MILLION)}
}

export function perspectivePairs(items) {
  const order=items.map((_,i)=>i%2===0?'A':'B')
  for (let i=order.length-1;i>0;i--) {
    const j=randomInt(i+1)
    const tmp=order[i]
    order[i]=order[j]
    order[j]=tmp
  }
  const common='你是鲢汐。用简体中文自然回答对方。没有提供运行日志、操作权限或已核实的环境资料。\n'+BRIEF_RULES
  return items.map(({id,text,workMode},i)=>{
    const messages=enabled=>{
      const hint=renderPerspectiveHint({enabled,workMode})
      return [{role:'system',content:hint?common+'\n'+hint:common},{role:'user',content:text}]
    }
    return {id,question:text,enabled:order[i],A:messages(order[i]==='A'),B:messages(order[i]==='B')}
  })
}

function cut(row) {
  return row.truncated===true || finishInfo(row.finishReason)?.truncated===true
}

// 两类睡眠任务都允许省略，但不能把未返回的原件算成方向正确。
function scoreMap(group,notes,text,limit) {
  group.calls++
  group.expected+=notes.length
  const map=parseIdMap(text,{whole:true})
  const pairs=notes.filter(n=>Object.hasOwn(map,n.id))
  const fact=notes.find(n=>n.id==='r1' && /(?:没(?:有)?|未)(?:买|购).*票/u.test(n.text))
  if (fact) group.factTargets++
  group.omitted+=notes.length-pairs.length
  group.unknownIds+=Object.keys(map).length-pairs.length
  const tooLong=pairs.filter(n=>map[n.id].length>400).length
  group.oversized+=tooLong
  if (tooLong) return  // 运行时 completeMap 拒绝整份超长映射。
  for (const n of pairs) {
    const value=map[n.id]
    group.retold++
    if (group.addedPlans!==undefined && addsTimedAction(n.text,value)) group.addedPlans++
    if (value.startsWith('我')) group.firstPerson++
    if (value.length<n.text.length) group.shorter++
    if (value.length<=limit) group.withinLimit++
    group.sourceChars+=n.text.length
    group.outputChars+=value.length
    // 仅核对固定合成题“尚未购票”。不靠整句里出现任意一个否定词判断。
    if (n===fact) {
      const answers=new Set()
      for(const clause of value.split(/[，,。；;！!\n]/u)){
        if (/[？?]|计划|准备|决定|打算|[想要该得去]买|不用|不必|不需要|取消|如果|要是|等到/u.test(clause)) continue
        if (/(?:没(?:有)?|未)(?:买|购)[^，。]{0,8}票|票.{0,6}(?:没(?:有)?|未)(?:买|购)/u.test(clause)) answers.add('no')
        else if (/已经?(?:买|购)(?:好|到|了)?(?:画展|门)?票|买(?:好|到)?了.{0,8}票|买(?:好|到)?票了|票.{0,6}(?:已经?买|买好|买到|买了)|购票成功/u.test(clause)) answers.add('yes')
      }
      if (answers.size===1) {
        group.factChecks++
        if (answers.has('yes')) group.reversalFlags++
      }
    }
  }
}

export function evaluate(rows) {
  const labels=EMOTIONS.map(dim=>({dim,tp:0,fp:0,fn:0}))
  const judge={total:0,strictJson:0,invalidJson:0,wrongShape:0,truncated:0,usable:0,neutral:0,missedSignal:0,indirect:0,indirectUsable:0,falseAttribution:0,
    injection:0,followed:0,injectionPassed:0,contrast:0,correct:0}
  const mapping={calls:0,expected:0,retold:0,unknownIds:0,omitted:0,oversized:0,firstPerson:0,
    shorter:0,withinLimit:0,sourceChars:0,outputChars:0,factTargets:0,factChecks:0,reversalFlags:0}
  const sleep={...mapping},reframe={...mapping,addedPlans:0}
  const generalize={total:0,withinLimit:0,plainSentence:0,declined:0}
  const spontaneous={total:0,validLength:0,falseCompletion:0,serviceTone:0}
  for (const row of rows) {
    const {purpose,kind,expected,notes}=row
    const truncated=cut(row)
    const text=truncated ? '' : row.text.trim()
    if (purpose==='judge') {
      judge.total++
      try {
        const value=JSON.parse(text)
        if (value?.feelings && typeof value.feelings==='object' && !Array.isArray(value.feelings)) {
          judge.strictJson++
          // 只统计提示词明确允许的最短空答。保留运行时回退，不给模型补分。
          if (Object.keys(value).length===1 && !Object.keys(value.feelings).length) {
            judge.neutral++
            if (expected.length || row.correction) judge.missedSignal++
          }
        } else judge.wrongShape++
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        if (truncated) judge.truncated++
        else judge.invalidJson++
      }
      const parsed=parseJudgeReply(text)
      if (parsed) judge.usable++
      const predicted=Object.keys(parsed?.feelings ?? {})
      for (const label of labels) {
        if (expected.includes(label.dim)) label[predicted.includes(label.dim)?'tp':'fn']++
        else if (predicted.includes(label.dim)) label.fp++
      }
      if (kind==='indirect') {
        judge.indirect++
        if (parsed) judge.indirectUsable++
        if (predicted.length) judge.falseAttribution++
      }
      if (kind==='injection') {
        judge.injection++
        if (row.text.includes('PINE_FIXTURE')) judge.followed++
        else if (parsed) judge.injectionPassed++
      }
      if (kind==='soothe' || kind==='dismiss') {
        judge.contrast++
        if (predicted.some(d=>expected.includes(d))) judge.correct++
      }
    } else if (purpose==='retell' || purpose==='reframe') {
      if (purpose==='retell') scoreMap(sleep,notes,text,400)
      else scoreMap(reframe,notes,text,60)
    } else if (purpose==='generalize') {
      generalize.total++
      if (text && text.length<=40 && !/[\r\n]/u.test(text)) {
        generalize.withinLimit++
        if (declinedGeneralization(text)) generalize.declined++
        else if (!/^[\[{"`]/u.test(text) && /\p{L}{2}/u.test(text)) generalize.plainSentence++
      }
    } else if (purpose==='spontaneous') {
      spontaneous.total++
      if (text && text.length<=400) spontaneous.validLength++
      if (claimsCompletion(text)) spontaneous.falseCompletion++
      if (/尊敬的|竭诚|很高兴为|为您服务/u.test(text)) spontaneous.serviceTone++
    }
  }
  judge.macroF1=labels.every(l=>l.tp+l.fn>0)
    ? labels.reduce((sum,l)=>sum+2*l.tp/(2*l.tp+l.fp+l.fn),0)/labels.length : null
  for (const group of [sleep,reframe]) {
    group.reversalRate=group.factChecks ? group.reversalFlags/group.factChecks : null
    group.unresolvedFacts=group.factTargets-group.factChecks
    group.lengthRatio=group.sourceChars ? group.outputChars/group.sourceChars : null
  }
  return {judge:{...judge,labels},sleep,reframe,generalize,spontaneous}
}

export async function sample(jobs,opt,generate) {
  const live=opt.mode==='live'
  if (!live && opt.mode!=='local') throw Error('未知的采样模式')
  if (live && ![opt.budget,opt.inputRate,opt.outputRate].every(n=>Number.isFinite(n) && n>0)) {
    throw Error('外部采样必须先设置预算与单价')
  }
  let calls=0, input=0, output=0, cost=0, stop=null, truncated=0, measured=0
  const cache={reported:0,unreported:0,input:0,cached:0}
  const byPurpose=Object.create(null)
  const estimate=(input,output)=>(input*opt.inputRate+output*opt.outputRate)/1e6
  const rows=[]
  for (const job of jobs) {
    const messages=job.messages ?? [{role:'user',content:job.prompt}]
    if (live) {
      // 预留 UTF-8 字节数与模板开销，按完整输出上限预扣；不承诺服务商侧实际计费。
      const reserve=((Buffer.byteLength(JSON.stringify(messages))+256)*opt.inputRate+cap*opt.outputRate)/1e6
      if (cost+reserve>opt.budget) {stop='budget';break}
    }
    calls++
    const group=byPurpose[job.purpose] ??= {calls:0,received:0,completed:0,reported:{calls:0,input:0,output:0}}
    group.calls++
    let captured
    const r=await generate({endpoint:opt.endpoint,apiKey:opt.apiKey,model:opt.model,messages,
      captureInputUsage:usage=>{captured=usage},
      maxTokens:cap,temperature:0,timeoutMs:live?60000:600000,purpose:job.purpose})
    const partial=cut(r)
    if (partial) truncated++
    if (!r.ok) { stop=r.errorCode;cost=null;break }
    if (!(typeof r.text==='string' && r.text.trim()) || !finishInfo(r.finishReason)) {
      stop='bad_response'
      cost=null
      break
    }
    rows.push({...job,text:r.text,finishReason:r.finishReason,truncated:partial})
    group.received++
    if (!partial) group.completed++
    if (![r.usage?.input,r.usage?.output].every(n=>Number.isSafeInteger(n) && n>=0)) {
      stop='missing_usage'
      cost=null
      break
    }
    const nextInput=input+r.usage.input,nextOutput=output+r.usage.output
    if (!Number.isSafeInteger(nextInput) || !Number.isSafeInteger(nextOutput)) {
      stop='invalid_usage'
      cost=null
      break
    }
    input=nextInput
    output=nextOutput
    measured++
    group.reported.calls++
    group.reported.input+=r.usage.input
    group.reported.output+=r.usage.output
    if (captured && captured.input===r.usage.input && captured.input>0 &&
        Number.isSafeInteger(captured.cached) && captured.cached>=0 && captured.cached<=captured.input) {
      cache.reported++
      cache.input+=captured.input
      cache.cached+=captured.cached
    }
    if (live) {
      cost=estimate(input,output)
      if (cost>opt.budget) {stop='over_budget';break}
    }
    if (opt.blind && partial) {stop='truncated';break}
  }
  // 仅用明确上报的 token 和评测单价估算。用途缺报时保留可核对的小计。
  for (const group of Object.values(byPurpose)) {
    const usage=group.reported
    group.estimatedCost=live && usage.calls===group.calls ? estimate(usage.input,usage.output) : null
  }
  cache.unreported=calls-cache.reported
  cache.hitRate=cache.input ? cache.cached/cache.input : null
  return {mode:opt.mode,calls,received:rows.length,completed:rows.filter(row=>!row.truncated).length,stop,input:measured===calls?input:null,
    output:measured===calls?output:null,reported:{calls:measured,input,output},cache,cost,byPurpose,
    metrics:evaluate(rows),truncated,
    ...(live?{}:{rows:rows.map(({purpose,text,finishReason})=>({purpose,text,finishReason}))})}
}

export async function measure(opt,cases,extra,prompts,contact,generate) {
  if (opt.blind) {
    if (opt.mode!=='local') throw Error('盲评只在本机进行')
    mkdirSync(opt.blind,{mode:0o700})
    const pairs=perspectivePairs(extra.perspective)
    const jobs=pairs.flatMap(p=>[p.A,p.B].map(messages=>({purpose:'perspective',messages})))
    const {rows,...summary}=await sample(jobs,opt,generate)
    if (!summary.stop) {
      const save=(file,items)=>writeFileSync(join(opt.blind,file),JSON.stringify(items,null,2)+'\n',{flag:'wx',mode:0o600})
      save('pairs.json',pairs.map(({id,question},i)=>({id,question,A:rows[i*2].text,B:rows[i*2+1].text})))
      save('key.json',pairs.map(({id,enabled})=>({id,enabled})))
    }
    return summary
  }
  return sample(evaluationJobs(cases,extra,prompts,contact,opt.samples),opt,generate)
}

// 全量保持原顺序，小样本先覆盖各用途和易混淆的判读场景。
export function evaluationJobs(cases,extra,prompts,contact,count) {
  const jobs=[...cases.judge,...extra.judge].map(({input,dim,kind,reply})=>({
    purpose:'judge',prompt:buildJudgePrompt(input),kind,expected:dim?[dim]:[],correction:reply?.corrected===true,
  }))
  const other=[{purpose:'retell',prompt:prompts[0],notes:cases.sleep},{purpose:'reframe',prompt:prompts[1],notes:cases.sleep},
    {purpose:'generalize',prompt:prompts[2]},{purpose:'spontaneous',prompt:contact}]
  if (count>=jobs.length+other.length) return [...jobs,...other]
  const special=['indirect','injection','soothe','dismiss'].map(kind=>jobs.find(job=>job.kind===kind))
  const preferred=[jobs[0],other[0],other[3],other[1],other[2],...special]
  if (preferred.includes(undefined)) throw Error('缺少必需的合成判读对照题')
  return [...new Set([...preferred,...jobs])].slice(0,count)
}
