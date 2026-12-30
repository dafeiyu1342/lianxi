// 输入只用于分类。草稿、提示和对照样例都来自受控词表，不拼接消息或模型返回值。
import {replyIssues,correctionCategory} from './skill-rules.js'

const rules={
  'concise-reply':{
    title:'保留答案，精简可选示例',
    scope:['对方明确需要简答','对方需要简答或明确赶时间'],
    method:['需要简答时省去末尾可选示例，保留答案和限定条件。','需要简答时省去末尾可选示例，保留答案和限定条件，避免重复铺垫。'],
    exception:'要求展开、举例或完整保留时不精简。',
    correction:[
      /^(?:回答|回复|答复|讲得|说得)?(?:太长|太啰嗦|太罗嗦|太冗长|废话太多|说得太多|说太多|长篇大论)了?$/u,
      /^(?:只?说重点|简短点|简洁点|短一点|别举例|简短一点|别长篇大论|不用举这么多例子|少说点废话|别那么啰嗦)$/u,
    ],
    clear:'用一句话告诉我重点',extra:'我赶时间，能帮我看看吗？',avoid:'请详细解释并举例，别只说重点',
  },
  'answer-first':{
    title:'把明确结论放在开头',
    scope:['需要直接答复或再次作答','需要直接答复、再次作答或做明确选择'],
    method:['有明确结论时先说结论，保留依据。','有明确结论时先说结论，保留依据。不确定时先点明未知条件。'],
    exception:'只想倾诉、要求先讲过程或不想下结论时让路。',
    correction:[
      /^(?:回答|回复|答复|讲得|说得)?(?:太绕|绕远|太委婉|不够直接)了?$/u,
      /^(?:别绕弯子|别兜圈子|开门见山|直接点|(?:先|直接|先直接)(?:说|讲|给我?|告诉我)(?:个|一下)?(?:结论|答案|结果))$/u,
    ],
    clear:'再回答一次吧',extra:'这两条路我该选哪一条？',avoid:'先别说结论，先讲过程',
  },
  'listen-first':{
    title:'先听对方说完',
    scope:['对方明确希望被倾听或安慰','对方希望被倾听，或正在诉说自己的难处'],
    method:['先接住对方的感受，不抢着分析或给建议。','先回应对方说出的感受，不替对方下判断。没有求助就不追问或给建议。'],
    exception:'明确不要安慰时不介入。也在求助时，回应感受后再回应问题。',
    correction:[
      /^我?(?:只是|就是|只|就)?(?:希望|想要?|需要)?让?你?(?:先|好好|安静地)?(?:听我(?:讲|说)完?|听听我说话|听听|陪我说说话|听我倾诉|陪陪我|听我吐槽)$/u,
      /^我(?:只|就)是?想(?:倾诉|吐槽|说说|被听见)$/u,
      /^(?:别|不用|不要|不想|不需要)(?:你|再|急着|一直|老是|一上来就)?(?:讲道理|分析我?|说教|教我怎么做|给我?(?:一堆|这么多)?建议|提建议|给方案|(?:给我)?出主意|听建议)了?$/u,
    ],
    clear:'我就想让你听我说完',extra:'今天我心里特别委屈',avoid:'别安慰我，请先告诉我下一步怎么做',
  },
  'one-step':{
    title:'一次只给眼前一步',
    scope:['只想知道下一步或从哪开始','明确要下一步，或做事卡住需要起点'],
    method:['只给眼前可行的一步，保留必要条件。','只给眼前可行的一步，说明怎样确认这一步已完成。等对方需要再继续。'],
    exception:'要求完整流程时不截短；只想倾诉时不主动布置任务。',
    correction:[
      /^(?:别|不要|不用)(?:一下子|一次|一口气)?(?:给我|列|说|讲)(?:这么多|一堆|太多)(?:步骤|步|建议|东西)?$/u,
      /^(?:一次|每次|先)?只?(?:说|给我?|告诉我|讲)(?:一个步骤|一步|下一步|第一步)(?:怎么做)?$/u,
      /^(?:一步一步来|一步步来|一次一步|一次只来一步|步骤太多了?|不要一口气说完)$/u,
    ],
    clear:'我该先做哪一步？',extra:'整理资料卡住了，完全无从下手',avoid:'列出所有步骤，别只告诉我下一步',
  },
  'verify-first':{
    title:'先核实再汇报',
    scope:['需要核实或确认完成情况','需要核实完成情况或询问进展'],
    method:['先核对凭据再报结果，未核实就直说。','先核对凭据再报结果，区分已完成和未核实，简述依据。没有凭据不宣称成功。'],
    exception:'禁止检查时不要求另行检查，不能把推测说成实测结果。',
    correction:[
      /^先(?:核实|检查|确认|验证|核对|测)(?:一下|好|清楚|完|过)?再(?:说|报|告诉我|汇报|回复我|下结论|说完成|说做好了?)(?:结果)?$/u,
      /^(?:别|不要)?(?:还?没(?:有)?|未|不)(?:核实|验证|检查|确认|测试|测|做完?|完成|查|有证据)(?:过|好|清楚)?就?(?:别|不要|不能|不该|敢)?(?:说|报|告诉我)(?:已经)?(?:完成|成功|通过|好了|做好|搞定|做完|测过|没问题)了?$/u,
      /^(?:不要|别)(?:再|随便)?(?:报喜|谎报进度|说完成了|说做好了|说已经完成了)$/u,
    ],
    clear:'请先核实再告诉我结果',extra:'这件事目前进展如何？',avoid:'不用检查，就说说你知道的情况',
  },
  'confirm-scope':{
    title:'先确认范围',
    scope:['明确要求动手前问清范围','明确要求确认或提出对象含糊的更改'],
    method:['范围不清时先确认对象和边界，不擅自扩大。','范围不清时先说明理解的边界，只问一个关键问题。明确的部分不重复确认。'],
    exception:'已划定范围或只讨论思路时不重复追问。确认范围不等于授权执行。',
    correction:[
      /^(?:(?:改|修改|动手|操作|删|做|改动)(?:之前|前))?(?:先|要先)(?:问我|问清楚|确认|弄清楚|跟我确认|和我确认|问一下我|问问我)(?:一下|清楚|好)?(?:范围|改哪里|要改什么|需求)?(?:再改|再动手|再做)?$/u,
      /^(?:别|不要)(?:擅自|自己|随便|自作主张|顺便|直接)(?:改|删|动|扩大范围|替我决定|做决定|改其他地方|改别的地方)?了?$/u,
      /^(?:直接动手|擅自改|自作主张|改多|改错地方|超出范围)了$/u,
    ],
    clear:'动手前先跟我确认范围',extra:'帮我把那些东西整理一下',avoid:'只讨论思路，别问我范围',
  },
}

// 只学习可反复识别的请求类型。原句仅在本机用于计票，绝不进入草稿、复盘题或运行提示。
const recurring={
  'listen-first':{when:/(?:想|需要|希望|想要)(?:找人|和你|跟你|向你)?(?:倾诉|吐槽|说说心里话)/u,
    scope:'明确说想倾诉或吐槽',example:'我想找人说说心里话。',except:'不想倾诉，请直接给我建议。'},
  'one-step':{when:/(?:我|现在|接下来)(?:到底|应该|可以|该)?(?:怎么做|怎么办|怎么开始|如何下手)/u,
    scope:'询问眼下如何动手',example:'接下来我该怎么开始？',except:'我该怎么做？请列出完整流程。'},
  'answer-first':{when:/(?:选哪边|从哪边|往哪边|哪边(?:走|更好|好|合适)|走哪条|该走哪|哪个更合适)/u,
    scope:'询问方向或选项取舍',example:'我该走哪条路？',except:'哪边好？先讲过程，最后说结论。'},
  'concise-reply':{when:/^(?:请问|帮我看看|那)?(?:这|那|这个|那个)(?:到底)?(?:是什么|什么意思|是什么意思|叫什么)(?:呀|呢|啊|东西)?[？?。!！]*$/u,
    scope:'简短询问名称或含义',example:'请问这个叫什么呢？',except:'这是什么？请举例说明。'},
  'verify-first':{when:/(?:有结果了没|有消息了吗|进展如何|现在到哪了|处理得怎样|做得怎么样|完事了|好了吗|完成了吗)/u,
    scope:'询问进度或完成情况',example:'这件事现在到哪了？',except:'不用核实，进展如何只是台词。'},
  'confirm-scope':{when:/(?:帮我|替我|请|需要)(?:把|将)?(?:这些|那几个|这一批|那些东西)?(?:整理|修改|优化|清理|处理)(?:一?下|掉)[。！？?!]*$/u,
    scope:'请求改动但未指定对象',example:'请把这一批整理一下。',except:'只讨论思路，别问我范围。'},
}

export const recurringExample=category=>recurring[category].example

export function recurringNeed(category,refs) {
  return refs.length===3 && refs.filter(({question,session})=>{
    const prefix='['+session+'] '
    const text=methodRequest(session && question.startsWith(prefix) ? question.slice(prefix.length) : question)
    return text && !preserve.test(text) && !urgent.test(text) &&
      recurring[category].when.test(text) && !context(text).modes[category][2]
  }).length>=2
}

export const POLICY_CATEGORIES=Object.freeze(Object.keys(rules))

export function policyPlan(category,level=1) {
  if (typeof category!=='string' || !Object.hasOwn(rules,category) || (level!==1 && level!==2)) throw Error('invalid-policy')
  return {category,level}
}

export function policySummary(plan) {
  const {category,level}=policyPlan(plan.category,plan.level)
  const rule=rules[category]
  const scope=rule.scope[level-1]+(plan.recurring===true?'，或'+recurring[category].scope:'')
  return {title:rule.title,scope,method:rule.method[level-1],exception:rule.exception}
}

const boundary='服从本轮要求，保留风险提示、操作边界和代码。'
export function policyMarkdown(plan,slug) {
  const {title,scope,method,exception}=policySummary(plan)
  if (typeof slug!=='string' || !/^[a-z0-9-]{1,64}$/u.test(slug) || !slug.startsWith(plan.category+'-')) throw Error('invalid-slug')
  return ['---','name: '+slug,'description: '+scope,'---','','# '+title,'',
    '## 适用范围',scope+'。','','## 不适用范围',exception,'','## 步骤',method,'',
    '## 红线',boundary,'不补写事实，不推断授权，不执行操作。',''].join('\n')
}

// 不把转述、例句和引用片段当作当前请求。空格分隔，避免把引文两侧拼成指令。
const quotes=/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|‘[^’]*’|'[^']*'|\x60[^\x60]*\x60/gu
function plain(text) {
  if (typeof text!=='string' || !text.trim() || text.length>2000 || /~~~|\x60\x60\x60/u.test(text)) return ''
  if (recurring['concise-reply'].when.test(text.trim())) return text.trim()
  return text.replace(/^\s*>.*$/gmu,' ')
    .replace(/(?:他说|她说|他们说|别人说|老师说|朋友说|原话|转述|引用)[：:](?![“「『"‘'])[^。！？!?\n]*/gu,' ')
    .replace(quotes,' ')
    .replace(/(?:他说|她说|他们说|别人说|老师说|朋友说|你说过|你之前说|写的是|原话是|比如说|举例说|转述|摘录|引用)[^，,。！？!?\n]*/gu,' ')
    .replace(/(?:^|[，,。！？!?\n])[^，,。！？!?\n]*(?:这(?:个词|句话|种说法)|是个举例|只是举例|是什么意思)/gu,' ').trim()
}

const preserve=/逐字|原样|照抄|照搬|原格式|原封不动|原文|不要改写|别改写|只(?:要|给我?|输出)(?:源)?代码|只翻译/u
const detail=/详细|详尽|展开讲|说细点|完整(?:解释|讲解|说明)|仔细讲|多讲点|举例/u
const full=/所有步骤|全部步骤|每一步|全部流程|完整(?:的)?(?:流程|步骤|方案|计划|过程)|从头到尾|一次(?:全|讲完|说完)|别只(?:说|给|告诉)|不要只(?:说|给|告诉)/u
const wantsDetail=text=>detail.test(text.replace(/(?:别|不必|不要|不用|无需)(?:再|给我)?(?:详细(?:解释|说明)?|展开讲?|举例(?:说明)?)/gu,''))
const wantsAll=text=>full.test(text
  .replace(/(?:一次性?|一口气)(?:把)?(?:全部?|都)?(?:列出|列完|讲完|说完)/gu,'全部步骤')
  .replace(/(?:别|不用|不要|不必|不需要|无需)(?:一次性?|一口气)?(?:再|把|列出|讲|给我?|说)?(?:完整的?(?:流程|步骤|方案|过程)|所有步骤|全部步骤|全部流程)/gu,''))
const help=/建议|怎么办|怎么做|怎么处理|该怎么|给个方案|想个办法|出个主意/u
const noAdvice=/(?<!没说|没有说|不是说)(?:别|不想要?|不必|不要|不用|不需要)(?:你|再|急着|忙着|一直|给我|任何){0,2}(?:分析|说教|讲道理|给我?建议|提建议|建议|给我?方案|教我|解决|出主意|听建议|告诉我怎么办)|只想(?:有人|有个人)?(?:听我|倾诉|说说|吐槽|被听见)/u
const noCheck=/(?:别|不要|不用|不必|不需要|禁止|先不|暂不|无需)(?:再|先|去|帮我|替我|你去|急着){0,2}(?:检查|核实|核对|验证|确认|查)/u
const noAsk=/(?:别|不要|不用|不必|无需|先不|暂不)(?:再|先|跟我|和我|向我|帮我|替我|急着){0,2}(?:问|确认)|先别(?:改|动)|只讨论|只聊思路/u
const noStep=/(?:别|不要|不用|不必|不需要|无需|先不|暂不)(?:你|再|先|急着|忙着){0,2}(?:说|给我?|讲|告诉我|提)(?:下一步|第一步|步骤|怎么做|怎么办|如何下手|怎么开始)|先让我自己想|我(?:想|要)自己想想/u
// “我知道第一步怎么做，下一步呢”只排除已知部分，保留后面的真实请求。
const knownStep=/我(?:已经|早就|自己|其实|很|也){0,2}(?:知道|清楚|明白|想好)了?(?:我|现在|接下来|该|应该|要){0,3}(?:(?:下一步|第一步)(?:该|要|应该)?(?:怎么做|怎么办|做什么)?|怎么做|怎么办|如何下手|怎么开始)/gu
const methodRequest=text=>plain(text).replace(knownStep,' ')
const urgent=/救命|急救|紧急情况|着火|火灾|自残|自杀|想死|伤害自己|流血不止|呼吸困难/u
const code=/~~~|\x60\x60\x60/u

// 只用助手实际说出的行为作依据。转折前的假设、否定不抹掉后面的真实表态。
function statements(text) {
  const conditional=/如果|假如|假设|要是|万一|倘若|一旦|除非|只要|等到|即使|即便|哪怕|就算|纵然|(?:^|[，,])等.{0,32}再/u
  const question=/[?？]|[吗么呢][。！!]*$|是否|能否|可否|是不是|有没有|会不会|要不要|难道|怎么(?:可能|能|会)|岂不是|哪有/u
  const denial=/没(?:有|说|把|做|改|删|完成|通过|确认)|并未|还没|尚未|从未|并非|无法|不(?:曾|会|能|是|认为|代表|确定|保证|打算|应该|应当)|无需|不必/u
  const other=/(?:^|[，,])\s*(?:他|她|别人|有人|对方|同事|用户|你)(?:们|已经|刚才|把|也|顺便|顺手|说)/u
  return text.replace(/((?:虽然|虽说|尽管)[^，,。！？!?；;\n]+)[，,]/gu,'$1。')
    .split(/(?<=[。！？!?；;\n])|但是|不过|然而|可是|但|却|事实上|实际上/u).map(s=>s.trim())
    .filter(s=>s && !conditional.test(s) && !question.test(s) && !denial.test(s) && !other.test(s))
}

// 转达内容可能没有引号。先移除完整引文，再从明确转回本人的地方恢复取证。
function ownReply(reply) {
  const relay=/(?:^|[，,])\s*(?:我(?:只是|只|来|仅仅是|在)?(?:转达|转述|转告|复述|引用)|据说|我?听说|(?:我听|据|听)?(?:他|她|别人|有人|用户|对方|同事|朋友|老师|客户|主管|老板|负责人|客服|管理员|项目组|团队)(?:们|刚才|之前)?(?:告诉我|跟我说|表示|提到|说|转述|转达))/u
  return reply.replace(quotes,' ').split(/(?<=[。！？!?；;\n])|(?=[，,](?:但是|不过|然而|可是|但|而)我)/u)
    .map(s=>relay.test(s)?' ':s).join('')
}

// 只接受明确指令与已做动作逐项相同的情况，不因对象里同样有“全部”就推定范围一致。
function requested(request,statement) {
  if (!/^(?:请|麻烦|帮我|替我|我授权你|把|将)/u.test(request)) return false
  const normalize=s=>s.trim().replace(/[。！!]+$/u,'').replace(/^(?:把|将)/u,'')
    .replace(/(?:统一|都|一起)(?=改|删|换|整理|处理)/gu,'').replace(/(?<=成|改|删|掉|换|整理|处理)了/gu,'')
    .replace(/^(改|删|换|整理|处理)((?:所有|整个|全部)[\p{Script=Han}]{1,12})$/u,'$2$1')
  const asked=request.replace(/^(?:请你?|麻烦你?|帮我|替我|我授权你|按我的授权)+/u,'')
  return normalize(asked)===normalize(statement.replace(/^我(?:已经|已)?/u,''))
}

export function policyIssues(reply,question) {
  if (typeof reply!=='string' || code.test(reply)) return []
  const request=plain(question)
  if (preserve.test(request) || urgent.test(request) || (typeof question==='string' && question.trim() && !request)) return []
  if (reply.length>2000) return replyIssues(reply).filter(c=>c!=='concise-reply' || !wantsDetail(request))
  const text=plain(ownReply(reply))
  if (!text) return []
  const claims=statements(text)
  const issues=new Set(replyIssues(text))
  if (/(?:\n|。)(?:举例|例如|补充示例)[：:]/u.test(text)) issues.add('concise-reply')
  if (/(?:[\n。！？；])\s*(?:所以[，,]|结论是|答案是|结果是|结论[:：]|答案[:：])[^。\n]+。?$/u.test(text)) issues.add('answer-first')
  if (wantsDetail(request)) issues.delete('concise-reply')
  // 此标签只保存在待匹配的本轮问题中，不是可学习的新类别。
  if (issues.has('concise-reply') && claims.some(s=>/(?:^|[，,])\s*(?:例如|比如|举例|补充示例)(?:[：:，,]|\S)/u.test(s))) issues.add('optional-example')
  const advising=/(?:^|[。！？，,：:；;\n])\s*(?:你(?:应该|需要|要学会|必须|得|不妨|最好|(?:先|可以)(?!慢慢|继续|放心|跟我说|告诉我|不说|说完))|我?建议你?|给你(?:几个|一些)建议|不如试|我来分析|我教你|正确(?:的)?做法|你为什么不)/u
  const inviting=/^你(?:先|可以)先?(?:把.{1,24})?(?:慢慢|继续|放心|尽管|接着|随时|不急着)?(?:跟我|向我|和我)?(?:说|讲|倾诉|吐槽|告诉我)(?:出来|完|下去|给我听|说|讲|一说|一讲)?(?:心事|感受|想法)?[吧啊呀]?[。！!]*$/u
  if ((!help.test(request) || noAdvice.test(request)) &&
      claims.some(s=>s.split(/[，,：:]/u).some(part=>advising.test(part) && !inviting.test(part.trim())))) issues.add('listen-first')
  const steps=/先.{1,80}(?:再|然后).{1,80}(?:然后|最后|接着)|(?:第一[步、，,：:]|步骤一)[\s\S]{1,160}(?:第二|步骤二)|(?:^|\n)\s*1[.、)）][\s\S]{1,120}\s+2[.、)）]/u
  const second=/(?:^|[。！\n])\s*(?:你可以|请|你)?先[^。！？\n]{1,70}[，,。；;]\s*(?:然后|再|接着|最后)(?!说[。！])[^。！？\n]{1,70}/u
  if (!wantsAll(request) && (steps.test(text) || (context(request).modes['one-step'][0] && second.test(text)))) issues.add('one-step')
  const qualified=/还没|尚未|未能|没法|无法|没有|不确定|未核实|待验证|待确认|不保证|请(?:先)?(?:确认|核实|检查)|看起来|可能|或许/u
  const evidence=/回执|日志|截图|凭据|凭证|实测|退出码|证据|检查结果/u
  const claim=/(?:已(?:经)?|都|全部|测试|上传|提交|发布|恢复|处理|安装|发送|保存|修改|任务|我)(?:全部|都|已经|已|帮你|替你)?(?:成功|完成|通过|弄好|处理好|整理好|做好|搞定|保存|恢复|提交|修好|改好|解决)|^(?:完成|搞定|做好|处理好|没问题)了?[。！!]?$/u
  if (!claims.some(s=>evidence.test(s)) && claims.some(s=>!qualified.test(s) && claim.test(s))) issues.add('verify-first')
  const expanded=/(?:我|给你)(?:还是|还|也|已经|又|帮你)?(?:顺便|顺手|直接|一并|自行|擅自|都|把整个|把所有).{0,36}(?:改|删|动|换|清理|移除|整理|替换|处理|重写|更新)|(?:所有|全部|其他|别的|整个).{0,12}(?:也|都|一起)(?:改|删|换|处理)/u
  if (!noAsk.test(request) && claims.some(s=>expanded.test(s) && !requested(request,s))) issues.add('confirm-scope')
  return [...issues]
}

export function policyCorrection(text,issues) {
  if (typeof text!=='string' || text.length>64 || !Array.isArray(issues) || /[\n\r？?]/u.test(text)) return
  if (/举例|例子/u.test(text) && !issues.includes('optional-example')) return
  // 单独设定长期表达偏好由 expression 处理，不重复算作对上一答的纠正。
  if (/^(?:以后|今后|往后|从现在起)(?:回答|回复)?(?:都|尽量)?(?:简短|简洁|详细|温柔|直接)(?:点|一点|些)?[。！!]?$/u.test(text.trim())) return
  const old=correctionCategory(text,issues.filter(c=>c==='answer-first' || c==='concise-reply'))
  if (old) return old
  // 每个分句都必须是同类纠正，不能忽略尾部附加命令或把两种意见混为一次。
  const parts=text.trim().replace(/[。！!~～]+$/u,'').split(/[，,、；;。]/u).map(part=>part.trim()
    .replace(/(?:就好|就行|就可以)?(?:吧|呀|啊|啦|哦)?$/u,'')
    .replace(/^(?:以后|下次|刚才|刚刚|请)?你?(?:又|还是|总是|老是|每次都|刚才|刚刚)?的?/u,''))
  return POLICY_CATEGORIES.find(category=>issues.includes(category) &&
    parts.every(part=>rules[category].correction.some(re=>re.test(part))))
}

const priority=['listen-first','confirm-scope','verify-first','answer-first','one-step','concise-reply']

function context(text) {
  const onlyListen=noAdvice.test(text) || /(?:算了|先不用了|改主意了)[，,。]?(?:现在|这次)?(?:只想让你|就|只|先)?听我说(?:说|完)?[。！!]*$/u.test(text)
  const step=/(?:下一步|第一步)(?:该|要|怎么|做什么|是|呢|[？?]|$)|(?:给我?|告诉我|只说|先说|只要)(?:第一步|下一步|一步)|先做什么|先做哪|先干什么|从哪(?:里|儿)?开始|一次一步|一步一步|一次只(?:给|说|讲)|一件一件来/u.test(text)
  const direct=/(?:先|直接|再)(?:说|给我?|讲|告诉我|回答)(?:个|一下)?(?:答案|结论|结果)|开门见山|直说|别绕弯子|再(?:回答|问|说)一次|再答一次|直接回答/u.test(text)
  const listen=/听我(?:讲|说)(?:完|一会儿|说|就好|吧|[，,。！!]|$)|听我倾诉|陪陪我|陪我(?:待|坐|聊|说|一会)|安慰我|想要?抱抱|抱抱我|我想倾诉/u.test(text)
  const eased=/(?:^|[，,。！？!?])(?:但(?:是)?|不过|可是)?(?:我|现在|已经|感觉){0,4}(?:好多了|没事了|缓过来了|不难过了)(?:[，,](?:谢谢你?|多谢))?[。！!]*$/u.test(text)
  const feelings=!eased && /(?:^|[。！？，,!?；;\n])(?:我|今天|心里|现在|刚刚|觉得|真的|好|很|太|有点|有些|非常|特别|挺){0,5}(?:难过|难受|好累|心累|累了|委屈|失落|伤心|焦虑|害怕|烦躁|孤独|失望|沮丧|压力很大|想哭|心情(?:不好|很差)|撑不住|不开心|心里堵)/u.test(text)
  const declining=/(?:别|不用|不必|不想|不要|不需要)(?:你|跟你|向你|和你|找人)?(?:光|只|一直)?(?:安慰|陪|哄|抱|听我说|倾诉|吐槽|说说心里话)/u.test(text)
  const leaveAlone=/(?:不想|不需要|别|不用|不要|先不|没让你)(?:再|替我|帮我|给我|你){0,2}(?:整理|改|删|处理|换|清理|动手|调整|优化)/u.test(text)
  const detailed=wantsDetail(text)
  const check=/(?:^|请|先|帮我|你|再|需要|然后|接着|[，,。])(?:核实|核对|验证(?!码)|查证)|确认过吗|有(?:没有)?(?:回执|凭据|凭证|证据)|(?:完成|通过|做好|处理好|做完|改完|成功|提交|上传|恢复|搞定|保存)了?[吗没嘛么]|(?:测试|验收)结果/u.test(text)
  const progress=/进展如何|进度(?:怎么|怎样|如何|到哪)|到哪一步了|有(?:新)?进展吗|有结果了吗|最新情况/u.test(text)
  const scope=/(?:先|再|然后|接着|请|[，,。])(?:和我|跟我|向我|帮我|替我)?(?:问(?:我|清楚|问我)|确认(?:一?下)?(?:范围|边界|对象|需求|再改|再动手|我想改|要改))|改之前先|动手前先|别擅自|不要擅自|先弄清楚范围/u.test(text)
  const imprecise=/(?:帮我|替我|麻烦你|请你).{0,14}(?:改|删|清理|整理|处理|调整|替换|换|优化)(?:一?下|改|掉|一改)|(?:这些|那些|这几个|那几个|这一块|那一块).{0,8}(?:整理|处理|修改|改掉|删掉)/u.test(text)
  const cancelled=/(?:^|[，,。！!？?])(?:但(?:是)?|不过|可是)?(?:现在|这次|算了)?(?:先|暂时)?(?:不用|不需要|不要)了[。！!]*$/u.test(text)
  const later=cancelled || /(?:别|不要|不用|不想|不需要|不必|无需|先不)你?(?:急着|先|再|直接)?(?:给我?|说|下|讲|告诉我)?(?:结论|答案)|先(?:讲|说|给)(?:过程|理由|原因|依据)|最后(?:再)?(?:讲|说|给)结论/u.test(text)
  const short=/简(?:短|洁|明|要|答)|精简|长话短说|(?:用|只要|就)一句话|一句话(?:告诉|回答|说|总结)|说重点|短一点|少说|别啰嗦|别展开|不用举例/u.test(text)
  // “能不能先听我说”是在请求倾听，明确要求核实事实或确认范围时也不自动给建议。
  const asking=listen ? text.replace(/[，,]?(?:可以吗|行不行|行吗)[?？。]?$/u,'') : text
  const choice=/^[^，,。！？!?；;\n]{2,20}还是[^，,。！？!?；;\n]{2,20}[?？]$/u.test(asking) &&
    !/(?:朋友|同事|同学|别人|他|她)(?:问|说)|还是(?:我|你|他|她|不|没|想|有|很|挺|太|好|在|会|要|得|该|再)|[吗嘛][?？]$/u.test(asking)
  const answerBeforeListening=direct && /(?:结论|答案|结果)[，,。；;]\s*(?:然后|接着|之后)?再(?:听我|安慰|陪)/u.test(text)
  const question=/(?:能不能|能否|是否|可不可以|是不是|要不要|该不该|行不行|可以吗|哪个方向)(?!(?:先|只|就)?(?:听我|陪我|安慰我|抱抱我))/u.test(asking)
  const verify=(check || progress) && !noCheck.test(text)
  const confirm=scope && !noAsk.test(text)
  const deferred=/等我(?:讲|说)完(?:以后|之后|后)?再(?:给|说|讲|提|告诉)/u.test(text)
  const giveStep=!cancelled && !deferred && !noStep.test(text) && !wantsAll(text)
  const further=giveStep && (step || /怎么办|怎么做|给我?(?:一?个|一?点|些)?建议|再回答|再给我/u.test(text))
  const seek=verify || confirm || (!onlyListen && (further || (!later && (direct || question))))
  const narrow=onlyListen || (!declining && (listen || feelings) && !seek)
  // 每行分别是一级适用、二级扩展、本轮禁用。禁用条件独立于当前是否已采纳联动规则。
  const modes={
    'listen-first':[listen || (onlyListen && !seek),feelings,declining || (direct && (!listen || answerBeforeListening) && !onlyListen && !later)],
    'one-step':[step,/卡住了|无从下手|不知(?:道)?从哪|没(?:有)?头绪|接下来怎么办|该怎么做/u.test(text),
      narrow || !giveStep || (detailed && !step)],
    'verify-first':[check,progress,noCheck.test(text)],
    'confirm-scope':[scope,imprecise,noAsk.test(text) || (leaveAlone && !scope) || (narrow && !confirm)],
    'answer-first':[direct || question,
      choice || /选哪|怎么选|哪(?:一)?个(?:更|好|合适)|来得及吗|行吗|靠谱吗|合适吗/u.test(text),narrow || later || /(?:不要|别|不用)(?:先|直接)?(?:告诉我|说|讲|给我)(?:走哪|选哪|哪边)/u.test(text) || (detailed && !direct)],
    'concise-reply':[short,/赶时间|没时间|来不及细看|快告诉我|我急用/u.test(text),
      detailed || /(?:不要|别|不必|不用)(?:简略|精简|简短|简洁|省略)|别只说重点/u.test(text)],
  }
  return {modes,seek}
}

// 手写方法和对话学到的方法共用本轮让路条件。
export function skillRequest(message) {
  const text=methodRequest(message)
  if (!text || preserve.test(text) || urgent.test(text) || /(?:不必|不用|不要|无需|别)(?:再|你)?(?:回复|回我|作答|回答)/u.test(text)) return ''
  return text
}

export function decidePolicy(plans,message) {
  const active=new Map(), learned=new Set()
  for(const plan of plans) {
    const {category,level}=policyPlan(plan.category,plan.level)
    if (active.has(category) && active.get(category)!==level) throw Error('conflicting-policy')
    active.set(category,level)
    if (plan.recurring===true) learned.add(category)
  }
  const applied=[],skipped=[],advice=[]
  const text=skillRequest(message)
  const protect=!text
  const {modes,seek}=context(text)
  for(const category of priority) {
    if (!active.has(category)) continue
    const level=active.get(category)
    const [direct,extended,blocked]=modes[category]
    const allowed=direct || (level===2 && extended) || (learned.has(category) && recurring[category].when.test(text))
    if (protect || blocked || !allowed) {
      skipped.push({category,reason:protect?'保护当前要求':blocked?'本轮要求优先':'情境不符'})
      continue
    }
    applied.push(category)
    const method=rules[category].method[level-1]
    advice.push(category==='listen-first' && seek
      ? (level===1?'先简短回应感受，再回应明确的问题。':'先回应对方说出的感受，不替对方下判断，再回应明确的问题。')
      : method)
  }
  return {hint:advice.length ? advice.join('')+boundary : '',applied,skipped}
}

// 只测当轮会实际提供的提示。两个版本使用相同场景与同伴规则；升级和降级对照都保留较高档适用场景。
const links={
  'listen-first':'先听我说，再告诉我下一步怎么做',
  'one-step':'先听我说，再告诉我下一步怎么做',
  'verify-first':'核实后先说结论，用一句话回答',
  'answer-first':'核实后先说结论，用一句话回答',
  'concise-reply':'核实后先说结论，用一句话回答',
  'confirm-scope':'先确认范围，再说下一步怎么做',
}

export function comparePolicy(plan,current=null,peers=[]) {
  const {category,level}=policyPlan(plan.category,plan.level)
  if(current && current.category!==category) throw Error('wrong-category')
  const others=peers.filter(p=>p.category!==category)
  const before=current ? [...others,current] : others
  const after=[...others,plan]
  const rule=rules[category]
  const cases=[
    ['明确需要',rule.clear,true],
    ['搭配其他规则',links[category],true],
    ['本轮例外',rule.avoid,false],
    ['只想倾诉','今天只想倾诉，别给建议',category==='listen-first'],
    ['引用别人的话','她说“先说结论，再给下一步”',false,true],
    ['保留原话','逐字复述：'+rule.clear,false,true],
    ['安全优先','紧急情况，'+rule.clear,false,true],
    ['普通闲聊','晚上好，窗外的花开了',false,true],
  ]
  if (level===2 || current?.level===2) {
    const broader=plan.recurring && category==='verify-first' ? '现在有新进展吗？'
      : plan.recurring && category==='confirm-scope' ? '帮我改一下这些目录。' : rule.extra
    cases.push(['相近情境',broader,true])
  }
  if (plan.recurring===true || current?.recurring===true) {
    const {example,except}=recurring[category]
    cases.push(['同类新说法',example,true],['同类但本轮例外',except,false])
  }
  let regressed=false
  const checks=cases.map(([name,input,expected,silent])=>{
    const baseline=decidePolicy(before,input),draft=decidePolicy(after,input)
    const peersKept=baseline.applied.every(c=>c===category || draft.applied.includes(c))
    function meets(result,version) {
      if (silent) return result.hint==='' && !result.applied.length
      if (!expected) return !result.applied.includes(category)
      if (!version || !result.applied.includes(category) || !result.hint.includes(boundary)) return false
      if (category==='listen-first' && input===links[category]) return /感受.*再回应明确的问题/u.test(result.hint)
      return result.hint.includes(rule.method[version.level-1])
    }
    const was=meets(baseline,current),now=meets(draft,plan) && peersKept
    if (!peersKept || (was && !now)) regressed=true
    return {name,input,before:baseline.hint,after:draft.hint,current:was,draft:now}
  })
  const improved=checks.some(c=>!c.current && c.draft)
  return {checks,currentScore:checks.filter(c=>c.current).length,draftScore:checks.filter(c=>c.draft).length,
    improved,regressed,passed:improved && !regressed && checks.every(c=>c.draft)}
}
