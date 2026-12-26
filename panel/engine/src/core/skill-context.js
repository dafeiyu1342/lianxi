// 方案只能引用本机动作。模型可以选择做法，但永远不能把返回的正文送进真实对话。
import {comparePolicy,decidePolicy,policyMarkdown,policySummary} from './skill-policy.js'

const options={
  'listen-first':{reflect:'先用一句话回应对方已经说出的感受。',space:'留一点说话的空间，不代替对方下判断。',present:'用简短陪伴代替替对方解释原因。'},
  'one-step':{checkpoint:'给这一步附一个可以观察的完成标志。',start:'先说从哪里开始，不提前铺开后续清单。',pause:'完成眼前一步后，等对方确认再继续。'},
  'verify-first':{source:'说明判断依据，分清已核实和未核实的部分。',proof:'没核实的结果先明确保留，再给核实办法。',state:'把收到请求和已经完成分开说明。'},
  'confirm-scope':{target:'只确认影响范围最大的一个歧义。',boundary:'先复述获准范围，超出范围先问。',options:'用两个简短选项让对方确认范围。'},
  'answer-first':{evidence:'结论后保留最关键的一条依据。',uncertainty:'证据不足时先说还不能确认。',choice:'有明确可选项时先指出可行项，再说明条件。'},
  'concise-reply':{focus:'先保留回答问题所需的最短说明。',deduplicate:'合并重复铺垫，保留必要限制。',summary:'先用一句话概括，按需补充理由。'},
}

export function methodChoices(category) {
  return Object.entries(options[category]).map(([id,hint])=>({id,hint}))
}

function extra(plan) {
  if (!plan.choice) return ''
  if (!Object.hasOwn(options[plan.category],plan.choice)) throw Error('invalid-choice')
  return options[plan.category][plan.choice]
}

export function method(plan) {
  return policySummary(plan).method+extra(plan)
}

export function draftText(plan,slug) {
  const base=policyMarkdown(plan,slug)
  return plan.choice ? base.replace('## 红线',extra(plan)+'\n\n## 红线') : base
}

export function decideSkills(plans,message) {
  const result=decidePolicy(plans,message)
  const suffix=result.applied.map(c=>extra(plans.find(p=>p.category===c))).join('')
  return {...result,hint:result.hint+suffix}
}

// 仅复核可能同时发生作用的方法。是否让路由当轮需要决定，不从另一私聊继承。
const pairs=[
  ['listen-first','one-step','今天只想倾诉，先听我说完，别给建议。'],
  ['listen-first','answer-first','我想倾诉，先听我说完，不要分析。'],
  ['listen-first','verify-first','先听我说完，再核实一下。'],
  ['listen-first','confirm-scope','先听我说完，再跟我确认范围。'],
  ['listen-first','concise-reply','先听我说完，简短一点。'],
  ['one-step','verify-first','请核实一下，再告诉我下一步怎么做。'],
  ['confirm-scope','concise-reply','先确认范围，用一句话回答。'],
  ['confirm-scope','answer-first','先确认范围，再直接说结论。'],
  ['confirm-scope','one-step','先确认范围，再说下一步怎么做。'],
  ['confirm-scope','verify-first','先确认范围，核实后再说。'],
  ['answer-first','verify-first','核实后先说结论，用一句话回答。'],
  ['answer-first','concise-reply','核实后先说结论，用一句话回答。'],
  ['one-step','concise-reply','用一句话告诉我下一步怎么做。'],
  ['one-step','answer-first','先说结论，再说下一步怎么做。'],
  ['verify-first','concise-reply','核实后用一句话回答。'],
]

export function relatedTo(a,b) {
  return pairs.some(([first,second])=>(a===first && b===second) || (a===second && b===first))
}

export function relations(plan,peers) {
  const out=[]
  for (const [a,b,input] of pairs) {
    const category=a===plan.category ? b : b===plan.category ? a : null
    const peer=peers.find(p=>p.category===category)
    if (!peer) continue
    const {applied}=decideSkills([plan,peer],input)
    const both=applied.includes(a) && applied.includes(b)
    out.push({category,decision:both?'keep':'defer',reason:both
      ? '可同时满足，不改变原做法。'
      : a==='listen-first' ? '只想倾诉时先听，明确求助时再答。' : '有明确要求时，以本轮需要为准。'})
  }
  return out
}

// 只冻结可能影响这次对照题的版本。其它规则如无共同触发情境，可以独立推进。
export function affectsChecks(plan,base,other) {
  if (!relatedTo(plan.category,other.category)) return false
  const own=comparePolicy(plan,base).checks
  const peer=comparePolicy(other).checks
  return [...own,...peer].some(c=>decidePolicy([plan,other],c.input).applied.length===2)
    || (plan.category==='listen-first' && ['one-step','answer-first'].includes(other.category))
    || (other.category==='listen-first' && ['one-step','answer-first'].includes(plan.category))
}

// 检验两个方向。新方法达标也不能使已有方法在原本通过的场景中退步。
export function compareSkills(plan,baseline,peers) {
  const run=comparePolicy(plan,baseline,peers)
  const before=baseline ? [...peers,baseline] : peers
  const after=[...peers,plan]
  for (const c of run.checks) {
    c.before=decideSkills(before,c.input).hint
    c.after=decideSkills(after,c.input).hint
  }
  for (const peer of peers) {
    const others=peers.filter(p=>p.category!==peer.category)
    const old=comparePolicy(peer,null,baseline?[...others,baseline]:others)
    const next=comparePolicy(peer,null,[...others,plan])
    const ok=old.checks.every((c,i)=>!c.draft || next.checks[i]?.draft===true)
    if (!ok) {
      run.regressed=true
      run.passed=false
      run.checks.push({name:'关联检查 · '+policySummary(peer).title,current:true,draft:false})
      run.currentScore++
    }
  }
  return run
}
