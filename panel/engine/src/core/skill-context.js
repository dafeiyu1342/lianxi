// 方案只能引用本机动作。模型可以选择做法，但永远不能把返回的正文送进真实对话。
import {comparePolicy,decidePolicy,policyMarkdown,policyPlan,policySummary} from './skill-policy.js'

const options={
  'listen-first':{reflect:'先用一句话回应对方已经说出的感受。',space:'留一点说话的空间，不代替对方下判断。',present:'用简短陪伴代替替对方解释原因。'},
  'one-step':{checkpoint:'给这一步附一个可以观察的完成标志。',start:'先说从哪里开始，不提前铺开后续清单。',pause:'完成眼前一步后，等对方确认再继续。'},
  'verify-first':{source:'说明判断依据，分清已核实和未核实的部分。',proof:'没核实的结果先明确保留，再给核实办法。',state:'把收到请求和已经完成分开说明。'},
  'confirm-scope':{target:'只确认影响范围最大的一个歧义。',boundary:'先复述获准范围，超出范围先问。',options:'用两个简短选项让对方确认范围。'},
  'answer-first':{evidence:'结论后保留最关键的一条依据。',uncertainty:'证据不足时先说还不能确认。',choice:'有明确可选项时先指出可行项，再说明条件。'},
  'concise-reply':{focus:'先保留回答问题所需的最短说明。',deduplicate:'合并重复铺垫，保留必要限制。',summary:'先用一句话概括，按需补充理由。'},
}

// 新草案才附带场景投票和扩展检查。旧版的正文、对照题和签名继续按原格式核验。
export function planOf(row) {
  const {category,policy}=row
  if (!policy) return policyPlan(category)
  return {...policyPlan(category,policy.level),choice:policy.choice,
    ...(policy.trials===2 && {trials:2,recurring:policy.recurring===true})}
}

// 三条纠正中至少两条指向同一种具体做法，才给本地草稿加一条受控补充。
const preferences={
  'listen-first':{space:/听我|说完|倾诉|吐槽/u,present:/建议|分析|道理|说教/u},
  'answer-first':{choice:/答案|结果/u,evidence:/太绕|绕远|委婉|直接|结论/u},
  'one-step':{pause:/一步一步|一步步|一次一步|一口气|一下子/u,start:/第一步|下一步|只.*一步/u},
  'verify-first':{state:/没做完|没完成|报喜|谎报进度|(?:别|不要)(?:再)?说完成/u,source:/核实|核对|检查|验证|先测/u},
  'confirm-scope':{boundary:/擅自|顺便|自作主张|扩大范围|超出范围|改错地方|直接动手/u,target:/先问|问清楚|跟我确认|和我确认|先确认|先弄清楚/u},
  'concise-reply':{summary:/简短|简洁|重点|短一点/u,deduplicate:/太长|啰嗦|罗嗦|冗长|废话|长篇/u,focus:/举例|例子/u},
}

export function localMethod(category,refs) {
  if (refs.length!==3) return null
  const votes=refs.map(({session,correction})=>{
    const prefix='['+session+'] '
    const words=session && correction.startsWith(prefix) ? correction.slice(prefix.length) : correction
    const methods=preferences[category]
    const matches=Object.keys(methods).filter(id=>methods[id].test(words))
    if (matches.length<2) return matches[0]
    // 一条纠正只有一票。先看明确要求的动作，仍有多个方向时不替用户选择。
    const requests=words.split(/[，,、；;。]/u).filter(s=>/先|只说|告诉我|听我|简短|简洁|重点/u.test(s) && !/别|不要|不用|没/u.test(s))
    const chosen=matches.filter(id=>requests.some(s=>methods[id].test(s)))
    return chosen.length===1 ? chosen[0] : null
  })
  return votes.find(id=>id && votes.filter(v=>v===id).length>=2) ?? null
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
  ['listen-first','one-step','先听我说完，别忙着提建议，我已经知道下一步怎么做。'],
  ['listen-first','answer-first','先听我说完，我不需要你直接告诉我结论。'],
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
  if (plan.trials===2) return true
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
    if (plan.trials===2) {
      const link=pairs.find(([a,b])=>(a===plan.category && b===peer.category) || (a===peer.category && b===plan.category))
      if (link) {
        const [a,b,input]=link
        const prior=decideSkills(before,input), next=decideSkills(after,input)
        const listenOnly=a==='listen-first' && (b==='one-step' || b==='answer-first')
        const ok=({applied,hint})=>applied.includes(a) && (listenOnly
          ? !applied.includes(b) && !hint.includes('再回应明确的问题') : applied.includes(b))
        const current=ok(prior), draft=ok(next) && prior.applied.every(c=>next.applied.includes(c))
        run.checks.push({name:'同轮配合 · '+policySummary(peer).title,input,before:prior.hint,after:next.hint,current,draft})
        if (current) run.currentScore++
        if (draft) run.draftScore++
        if (!draft) {run.regressed=true;run.passed=false}
      }
    }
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
