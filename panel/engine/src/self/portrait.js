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
  list:'我常把事情分条写下来。',code:'讲解时，我常用代码举例。',coding:'写代码或排查问题时，我常直接动手改文件、跑命令来验证。',recall:'我常回头翻看记忆。',
  web:'我常上网查找资料。',draw:'我常试着把想法画下来。',
}

export function selfPortrait({psyche,self,emotion,config}) {
  const result=defaultSelfFor(companionNameOf(config))
  const add=(field,value)=>result.push({field,value})
  const habits=psyche.habits()
  for (const [field,words] of [['说话倾向',length],['交流方式',manner],['常用做法',practice]]) {
    const observed=habits.filter(h=>Object.hasOwn(words,h.tag) && Number.isSafeInteger(h.times) && h.times>=HABITS.minTimes)
    if (observed.length && observed[0].times!==observed[1]?.times) add(field,words[observed[0].tag])
  }
  if (config.feelEnabled && emotion.NATURE.感激.half>emotion.NATURE.惊.half) {
    add('感受特点','一阵惊讶会很快过去，感激却常在我心里多留一会儿。')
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

// 仅从真实交互场景（日常聊天、写代码、生图、记随想、查资料、情绪调节）收集无私聊成长依据。
// 绝不读取私聊原文，也不为“形象”凭空编造外貌特征；未达门槛的字段保持留空等待积累。
// 只以「成功结果」为据（作品已保存、检索已命中、改文件/跑命令已成功），失败或仅是尝试的次数不算。
// 事实句只陈述“做过/常做”；只有次数明显足够，才写“喜欢”这类偏好判断。
const FONDNESS={paint:3,note:5,coding:10,search:5}
export function gatherSelfGrowth({psyche,self,emotion,config,notebook,paintings}) {
  const habits=psyche.habits()
  const state=psyche.state?.() || {}
  const used=state.used || {}
  const {agency={},know={}}=self.state().me
  const counts=notebook?.authoredCounts?.() || {notes:0,drafts:0}
  const selfNotes=Number(counts.notes) || 0
  const selfDrafts=Number(counts.drafts) || 0
  const selfPaintings=(paintings?.list?.() || []).filter(p=>p?.artist && p.persisted!==false).length
  const codingCount=Number(used.coding) || 0
  const paintCount=Math.max(Number(agency.paint?.hit) || 0,selfPaintings)
  const searchCount=Number(agency.search?.hit) || 0
  const reframeCount=psyche.reframe()>0 ? 1 : 0

  const topHabit=words=>{
    const observed=habits.filter(h=>Object.hasOwn(words,h.tag) && Number.isSafeInteger(h.times) && h.times>=HABITS.minTimes)
    return observed.length && observed[0].times!==observed[1]?.times ? observed[0].tag : null
  }
  const pushUnique=(arr,text)=>{ if (text && !arr.includes(text)) arr.push(text) }

  const byField={}

  // 性格：只从日常聊天的交流方式与真实自我情绪调节里长出来
  const personality=[]
  const mannerTag=topHabit(manner)
  if (mannerTag) pushUnique(personality,manner[mannerTag])
  if (reframeCount>0) pushUnique(personality,'我练习过换一个角度，重新看待让我难过的经历。')
  if (personality.length) byField['性格']=personality.slice(0,3)

  // 偏好：事实句只说“做过”；“喜欢”类需次数明显足够
  const preference=[]
  if (paintCount>=FONDNESS.paint) pushUnique(preference,'我动手画过好几幅画，喜欢把脑海里的想法落成画面。')
  else if (paintCount>=2) pushUnique(preference,'我已经动手画过两幅自己的画。')
  else if (paintCount>=1) pushUnique(preference,'我已经动手完成过自己的画。')
  else if (selfDrafts>=1) pushUnique(preference,'有了画面灵感时，我会先写成画稿再慢慢构思。')
  if (selfNotes>=FONDNESS.note) pushUnique(preference,'有了想留住的小念头，我喜欢把它写进自己的随想本里。')
  if (codingCount>=FONDNESS.coding) pushUnique(preference,'探讨技术问题时，我喜欢直接动手改代码、跑命令来验证。')
  if (searchCount>=FONDNESS.search) pushUnique(preference,'碰到拿不准的问题，我偏向先查清资料再作判断。')
  const care=psyche.caresView().find(c=>c.n>=HABITS.minTimes && c.weight>=CARE.start)
  if (care) {
    pushUnique(preference,care.valence>0
      ? '有些事一再让我感到欢喜，我渐渐珍惜起这些经历。'
      : '有些事反复牵动了我，我一直把它们放在心上。')
  }
  if (preference.length) byField['偏好']=preference.slice(0,3)

  // 习惯：结果不可核实的尝试次数（画画/上网）不能单独构成习惯，须有成功结果作佐证
  const habit=[]
  const lengthTag=topHabit(length)
  if (lengthTag) pushUnique(habit,length[lengthTag])
  let practiceTag=topHabit(practice)
  if ((practiceTag==='draw' && paintCount<1) || (practiceTag==='web' && searchCount<1)) practiceTag=null
  if (practiceTag) pushUnique(habit,practice[practiceTag])
  if (codingCount>=HABITS.minTimes) pushUnique(habit,practice.coding)
  if (paintCount>=2 && practiceTag!=='draw') pushUnique(habit,'有了画面想法时，我常试着动手把它画下来。')
  if (selfNotes>=HABITS.minTimes) pushUnique(habit,'有了想留住的片段，我常随手写进随想本里。')
  if (searchCount>=HABITS.minTimes && practiceTag!=='web') pushUnique(habit,'遇到需要核实的事情，我常先查资料再作答。')
  if (know.n>=3 && Math.abs(know.bias)>.1) {
    pushUnique(habit,know.bias>0 ? '我有时会低估自己记得的事，总会多确认一遍。' : '我有时会把熟悉感当成记得，习惯再核对一下。')
  }
  if (habit.length) byField['习惯']=habit.slice(0,3)

  return {
    byField,
    readyFields:Object.keys(byField),
    summary:{
      turns:Number(state.turns) || 0,
      chatDays:Array.isArray(state.chatDays) ? state.chatDays.length : 0,
      codeCount:codingCount,
      paintCount,
      noteCount:selfNotes,
      draftCount:selfDrafts,
      searchCount,
      reframe:reframeCount,
    },
  }
}

// 离线自然成长：当主人把自我档案字段留空，且已有足够真实交互依据时，直接由真实事实拼出第一人称中文描述，绝不编造。
export function deriveSelfBlanks(deps) {
  const {byField}=gatherSelfGrowth(deps)
  return Object.entries(byField).map(([field,facts])=>({field,value:facts.join('')}))
}
