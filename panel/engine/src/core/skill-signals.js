// 行动词和工具结果只用来识别做法。私人事实、工具参数和回答原文不作为技能内容。
import {safePrivateText} from '../memory/profile-fields.js'
import {skillRequest} from './skill-policy.js'

// 对齐 Mnemon 的回合活跃度计分。活跃只代表值得复盘，不代表用户同意或做法有效。
export function reviewScore(turns,length,tools) {
  const kinds=new Set(tools.map(t=>t.kind))
  return turns + Math.min(3,Math.floor(length/50)) + Math.min(2,Math.floor(tools.length/5)) +
    Math.min(2,Math.max(0,kinds.size-2))
}

export function triage(refs,confidence) {
  const counts=new Map(refs.map(r=>[r.revision,r.steps]))
  const windows=counts.size
  const steps=[...counts.values()].reduce((n,count)=>n+count,0)
  const level=windows>=3 && steps>=20 && confidence>=.8?'durable':windows===1 && steps<20?'once':'review'
  return {level,windows,steps}
}

// 触发语和例外来自可公开的任务类别。顺序由实际出现的步骤决定。
const topics={
  debug:['排查与修复',['排查','修复','报错','故障','调试'],'只解释原因'],
  code:['修改代码',['写代码','改代码','修改代码','重构','改动代码','检查代码'],'只看不改'],
  report:['汇报进度',['汇报进度','报告进度','介绍进展','进展如何','进度怎么样'],'只说结论'],
  data:['资料整理',['整理资料','整理数据','迁移数据','换机'],'只看清单'],
  search:['核对资料',['查资料','查证','找资料','查一下','搜索'],'只用现有材料'],
  compare:['方案比较',['比较方案','对比方案','怎么选','比较一下'],'只列选项'],
  drawing:['画面构思',['画一幅','画一张','生图','画图','画画','绘图'],'只留画稿'],
  writing:['写作与修改',['写文章','写文案','润色','改稿','写随笔'],'原样保留'],
  teaching:['解释与演示',['讲解','教我','怎么学','解释一下'],'只给答案'],
  planning:['任务规划',['安排计划','做计划','规划一下','拆解任务'],'只谈目标'],
  comfort:['陪伴与倾听',['想倾诉','心里难受','想吐槽','心情不好'],'先给建议'],
}
const actions=[
  [/备份|保留原件|保留原版/u,'说明备份和回退办法'],
  [/复现|重现问题/u,'先说明如何复现问题'],
  [/结论|结果放在前面/u,'先说可确认的结论'],
  [/依据|佐证|证据/u,'列出关键依据'],
  [/还没完成|尚未完成|未完成|剩下的工作|剩余工作/u,'列明未完成的部分'],
  [/定位|找出?原因|根因|排查原因/u,'按证据定位原因'],
  [/看日志|检查日志|查日志/u,'从日志中核对异常现象'],
  [/读源码|看源码|看代码|读代码|看现有实现/u,'核对现有实现与影响范围'],
  [/修复|最小改动|最小修改|改代码|修改代码/u,'给出必要的最小修改'],
  [/测试|验证|回归|验收|复查/u,'列出测试方法和可核验的结果'],
  [/核实|查证|核对/u,'把可证实的信息与猜测分开'],
  [/出处|来源|引用|链接/u,'说明结论所依据的来源'],
  [/日期|时效|时间范围/u,'注明适用时间'],
  [/去重|合并重复/u,'按明确标准去重'],
  [/分类|分组|归类/u,'按用途分组'],
  [/对照|对比|比较/u,'按相同标准逐项比较'],
  [/利弊|优缺点|取舍/u,'说明每个选项的取舍'],
  [/成本|预算|开销/u,'指出已知开销与未确定部分'],
  [/构图|画幅/u,'明确构图与画幅'],
  [/配色|色彩|色调/u,'说明色彩搭配'],
  [/草稿|草图|打草稿/u,'先给可修改的草稿'],
  [/提纲|大纲|框架/u,'列出结构与重点'],
  [/举例|例子|示例/u,'用一个具体例子解释'],
  [/拆分|拆解|小步骤/u,'把目标拆成可执行的步骤'],
  [/听完|先听|听我说/u,'给对方说完的空间'],
  [/安慰|回应感受|接住情绪/u,'回应已经表达的感受'],
  [/再问|先问|询问|问我想不想/u,'询问对方是否需要下一步'],
]
const directive=/(?:以后|今后|往后|下次|每次|从现在起|一直按|都按这个|记住这个做法)/u
const accepted=/^(?:对[，,。 ]*)?(?:这个|这种|这样|这套)(?:做法|办法|方法|流程|处理方式|顺序)?(?:对了|很好|可行|管用|可以|很合适|有效|有用|挺好)(?:[。！!，, ]*(?:以后|之后|今后|下次)(?:都)?(?:就)?(?:按|照)(?:这个|这样)(?:来|做|处理))?[。！!]*$/u
const correction=/(?:不对|不是这样|应该先|改成先|别再|顺序错了|漏了|漏掉了)/u
const reject=/[“”「」『』"？?]|临时|举例来说|比如说|假如|如果|转述|有人说|他说|她说|朋友说|仅此|只(?:有|要)?这次|只这一次|仅限|不记|不要|不用|别再|别用|别记|别学|忘掉|不必|别把|不许|开玩笑|仅供参考|口令|密码|密钥|验证码|真名/u
const sequence=/先.+(?:再|然后|接着|最后|后)|第一步.+第二步|[→➜]/u

export function declinesLearning(text) {
  if (typeof text!=='string') return false
  return /(?:勿|禁止|不要|不能|不想|不许|不必|无需|不希望|不用|拒绝|别).{0,16}(?:记住|记录|记下|记成|保留|保存|收录|学习?|总结成|技能|进化)|(?:forget|do(?:not|n’t|n't)|never)(?:learn|record|remember|save)/iu.test(
    text.normalize('NFKC').replace(/\s/gu,''))
}

function subject(text) {
  return Object.keys(topics).find(key=>topics[key][1].some(t=>text.includes(t)))
}
function stepsOf(text) {
  // “以后修复问题，先复现…”中开头是适用场景，不能把修复提前到复现之前。
  const start=text.indexOf('先')
  const method=start<0?text:text.slice(start)
  return actions.map(([re,label])=>({label,index:method.search(re)}))
    .filter(s=>s.index>=0).sort((a,b)=>a.index-b.index).slice(0,5).map(s=>s.label)
}

// 只承认已完成回合。工具失败必须有后续的不同办法成功，不能单凭遇到错误生成技能。
export function reviewSignal(question,reply,tools,previous) {
  if (typeof question!=='string' || typeof reply!=='string' || !reply.trim() || question.length>2000) return null
  const compact=question.normalize('NFKC').replace(/\s/gu,'')
  if (declinesLearning(question) || reject.test(compact) || /请勿|禁止|拒绝|不应该?|不可|不能|不得|例句|示范/u.test(compact) ||
      !safePrivateText(compact)) return null
  const text=skillRequest(question)
  if (!text) return null
  const confirmed=accepted.test(text) && previous?.steps.length>=2
  const topic=subject(text) || (confirmed ? previous.topic : null)
  if (!topic) return null
  const signals=[]
  const ordered=sequence.test(text)
  const failed=tools.findIndex(t=>!t.ok)
  const recovery=failed>=0 && tools.some((t,i)=>i>failed && t.ok && t.kind!==tools[failed].kind)
  let steps=confirmed ? previous.steps : stepsOf(text)
  if (confirmed) signals.push('success')
  if (ordered && steps.length>=2) {
    if (directive.test(text)) signals.push('directive')
    if (correction.test(text)) signals.push('correction')
    signals.push('procedure')
  }
  if (recovery) {
    signals.push('recovery')
    if (steps.length<2) steps=['区分失败的步骤与成功的步骤','说明替代做法和实际核验的结果']
  }
  // 助手提出的办法只能等待下一次用户明确认可。没有认可时不计入复用证据。
  if (!signals.length && reply.length<=512 && sequence.test(reply) && !reject.test(reply) &&
      safePrivateText(reply.normalize('NFKC').replace(/\s/gu,''))) {
    const proposed=stepsOf(reply)
    if (proposed.length>=2) return {topic,signals:[],steps:proposed,unconfirmed:true}
  }
  if (!signals.length || steps.length<2) return null
  return {topic,signals,steps}
}

export function suggestedMethod({topic,steps}) {
  const [title,triggers,exception]=topics[topic]
  const method=steps.join('，')+'。只说明经过核实的结果，服从这次的具体要求。'
  return {title,triggers,method,exceptions:[exception],cases:[
    {input:'帮我'+triggers[0]+'。',apply:true,check:steps.join('，')+'。'},
    {input:triggers[0]+'，'+exception+'。',apply:false,check:'尊重本次限定，不套用额外步骤。'},
  ]}
}
