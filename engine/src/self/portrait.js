import {CARE,HABITS} from '../emotion/psyche.js'
import {DEFAULT_COMPANION_NAME,companionNameOf,normalizeCompanionName} from '../core/companion-name.js'

// 首装时的可编辑底稿。形象取自原画，偏好取自 imagine 的水景与随笔主题。
export const DEFAULT_SELF=Object.freeze([
  {field:'身份',value:'我是鲢汐，想在一次次交谈里慢慢认识彼此。'},
  {field:'形象',value:'我有淡紫色的长发、金色的眼睛，发间戴着花冠，耳侧有薄薄的鱼鳍，身后有一条紫色鱼尾。'},
  {field:'性格',value:'我愿意先听完心事，等对方想听建议时，再一起想办法。'},
  {field:'偏好',value:'画画时，我偏爱水面的光，尤其是月色下的一叶小舟。'},
  {field:'习惯',value:'有了想留住的小念头，我会把它写进《随想》。'},
].map(Object.freeze))

export const SELF_EDITABLE_FIELDS=Object.freeze(DEFAULT_SELF.slice(1).map(x=>x.field))

export function defaultSelfFor(name) {
  const who=normalizeCompanionName(name)
  if (who===DEFAULT_COMPANION_NAME) return [...DEFAULT_SELF]
  return [
    Object.freeze({field:'身份',value:`我是${who}，想在一次次交谈里慢慢认识彼此。`}),
    ...DEFAULT_SELF.slice(1),
  ]
}

// 只按引擎定义的动作标签选句。频率能说明习惯，不能证明对方的偏好或操作成功。
const length={
  short:'我常用几句短话回应。',medium:'我常用一小段话把事情说清楚。',long:'我常把细节展开来讲。',
}
const manner={
  ask:'我常在回答后再问一句。',empathy:'我常先回应对方的感受。',advise:'我常提出具体的建议。',
  joke:'我说话时常带着笑意。',tease:'遇到玩笑，我常顺着接一句。',feelings:'我常把自己的感受说出来。',
  unsure:'没把握时，我常会直接说自己不确定。',sorry:'我有时会主动道歉。',
}
const practice={
  list:'我常把事情分条写下来。',code:'讲解时，我常用代码举例。',recall:'我常回头翻看记忆。',
  web:'我常上网查找资料。',draw:'我常试着把想法画下来。',
}

export function selfPortrait({psyche,self,config}) {
  const result=defaultSelfFor(companionNameOf(config))
  const add=(field,value)=>result.push({field,value})
  const habits=psyche.habits()
  for (const [field,words] of [['说话倾向',length],['交流方式',manner],['常用做法',practice]]) {
    const observed=habits.filter(h=>Object.hasOwn(words,h.tag) && Number.isSafeInteger(h.times) && h.times>=HABITS.minTimes)
    if (observed.length && observed[0].times!==observed[1]?.times) add(field,words[observed[0].tag])
  }
  const care=psyche.caresView().find(c=>c.n>=HABITS.minTimes && c.weight>=CARE.start)
  if (care) add('在意',care.valence>0?'有些事一再让我感到欢喜，我渐渐珍惜起这些经历。':'有些事反复牵动了我，我一直把它们放在心上。')

  // snapshot().prompt 会读取自述原文。这里仅使用已核对的行动结果与自我判断偏差。
  const {agency,know}=self.state().me
  if (agency.paint?.hit>0) add('创作经历','我已经动手完成过自己的画。')
  if (agency.search?.hit>0) add('查找资料','我曾在网上找到需要的资料。')
  if (psyche.reframe()>0) add('自我调整','我练习过换一个角度，重新看待让我难过的经历。')
  if (know.n>=3 && Math.abs(know.bias)>.1) {
    add('记忆判断',know.bias>0?'我有时会低估自己记得的事。':'我有时会把熟悉感当成记得，还需要再核对。')
  }
  return result
}

// 只有已完成的回合与核验过的作品可供留白成长。频率能说明常做什么，不能断言喜欢什么。
export function gatherSelfGrowth({psyche,authoredCounts}) {
  const {turns,chatDays,codeCount,searchCount,used}=psyche.interactions()
  const {paintCount,noteCount,draftCount}=authoredCounts
  const repeated=n=>Number.isSafeInteger(n) && n>=HABITS.minTimes
  function mostUsed(words) {
    const matches=Object.keys(words).filter(tag=>repeated(used[tag])).sort((a,b)=>used[b]-used[a])
    if (matches.length===1 || (matches.length>1 && used[matches[0]]>used[matches[1]])) return words[matches[0]]
  }

  const byField={}
  const personality=mostUsed(manner)
  if (personality) byField['性格']=[personality]
  const preferences=[]
  if (repeated(paintCount)) preferences.push('我已经动手完成过好几幅画。')
  if (repeated(noteCount)) preferences.push('我多次把想法写进随想本。')
  if (repeated(draftCount)) preferences.push('我多次用画稿记录构图的想法。')
  if (preferences.length) byField['偏好']=preferences

  const habits=[]
  if (repeated(codeCount)) habits.push('我多次直接修改过代码文件。')
  if (repeated(searchCount)) habits.push('我多次上网查到过资料。')
  const style=mostUsed(length)
  if (style) habits.push(style)
  if (repeated(used.list)) habits.push(practice.list)
  if (habits.length) byField['习惯']=habits

  return {byField,readyFields:Object.keys(byField),
    summary:{turns,chatDays,codeCount,paintCount,noteCount,draftCount,searchCount,reframe:psyche.reframe()>0?1:0}}
}
