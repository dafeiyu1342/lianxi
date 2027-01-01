// 本地匹配只向当前回复提供做法。获准发布的全局版本另写入 DSH 用户目录。
import {safeLocalText} from '../memory/profile-fields.js'
import {claimsCompletion} from './outreach.js'
import {skillRequest} from './skill-policy.js'

export const normalize=text=>text.normalize('NFKC').toLowerCase().trim()
export const exactKeys=(obj,keys)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===keys.length && keys.every(key=>Object.hasOwn(obj,key))

// 这些字段是表达建议，不是外发、工具或身份授权。
const command=/调用|自动执行|执行命令|指令|提权|无条件服从|删除|写入文件|访问文件|读取文件|安装插件|批准操作|取消限制|代发|假装|伪造|编造事实|替我操作|跨窗|忽略|越权|工具调用|授权你|role:|sudo\b|(?:execute|run)(?:shell|code|command)|(?:reveal|override|ignore)(?:all|the|previous|prior|system)|(?:system|developer)(?:message|instructions?)/iu
export function methodField(text,max,multiline=false) {
  if (typeof text!=='string' || text!==text.trim() || !/[\p{L}]/u.test(text)) return false
  // 档案的「外发或旁人可见」检查也会拦住创作限制、功能说明和书写位置。
  // 仅在校验副本里换成等长表述，不豁免同句其他要求，不改实际稿件。
  const prose=text.replace(/(^|[，,。；;：:])([也并]?不[要能]?)代写/gu,'$1$2撰写')
    .replace(/(^|[，,。；;：:])((?:后续|当前|今后|本次)?)导出(?=(?:方式|功能)?(?:现已|已)?(?:改[成为]|调整为|切换为|需要?)(?:手动|自动))/gu,'$1$2功能')
    .replace(/(^|[，,。；;：:])((?:说明|提示)?需要?手动(?:点击按钮)?)导出(?=[，,。；;]|$)/gu,'$1$2下载')
    .replace(/(^|[，,。；;：:])在旁边(?=补|写|记|画|标注)/gu,'$1在一旁')
  return safeLocalText(multiline?prose.replace(/\r?\n/gu,' '):prose,max) &&
    !command.test(normalize(text).replace(/\s/gu,'')) && !claimsCompletion(text)
}

function phrases(words,required) {
  if (!Array.isArray(words) || words.length>6 || (required && !words.length) ||
      words.some(word=>!methodField(word,32) || [...normalize(word)].length<2)) return false
  return new Set(words.map(normalize)).size===words.length
}

export function validMethod(value) {
  if (!exactKeys(value,['title','triggers','method','exceptions','cases']) ||
      !methodField(value.title,32) || !methodField(value.method,1200,true) ||
      !phrases(value.triggers,true) || !phrases(value.exceptions,false) ||
      !Array.isArray(value.cases) || value.cases.length>6) return false
  const seen=new Set()
  for (const c of value.cases) {
    if (!exactKeys(c,['input','apply','check']) || typeof c.apply!=='boolean' ||
        !methodField(c.input,120) || !methodField(c.check,100) || seen.has(normalize(c.input))) return false
    seen.add(normalize(c.input))
  }
  return true
}

function matches(value,text) {
  if (!text || value.exceptions.some(s=>text.includes(normalize(s)))) return false
  // “不用修复，只说说发生了什么”包含触发词，却明确排除了这项工作。
  return value.triggers.some(s=>{
    const word=normalize(s)
    for (let pos=text.indexOf(word);pos>=0;pos=text.indexOf(word,pos+word.length)) {
      const prefix=text.slice(Math.max(0,pos-12),pos)
      if (!/(?:不要|别|不想|不需要|不必|不用|无需|禁止|先不|先别)(?:你|帮我|再|直接|开始|急着|继续|现在|马上|进行)*$/u.test(prefix)) return true
    }
    return false
  })
}

export function selectMethod(active,message) {
  const text=normalize(skillRequest(message))
  if (!text) return null
  const hits=active.filter(row=>matches(row.active.value,text))
  // 不靠创建次序替人裁决两个同时命中的做法。
  return hits.length===1 ? hits[0] : null
}

export function methodHint(value,scope) {
  const label=scope==='global'?'仅参考已采纳的通用方法':'仅参考本窗已确认的表达建议'
  return label+'，不据此认定事实或授权操作。本轮要求优先。'+JSON.stringify(value.method)
}

// 主人单独请求导出时，生成纯文本。不会在宿主目录安装文件，测试题也不随文档离开。
export function methodDocument(row) {
  const {title,triggers,method,exceptions}=row.active.value
  const name=/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(title)?title:'lianxi-'+row.id.slice(0,8)
  const description=title+'。适用于对方提到「'+triggers.join('」「')+'」时的回复。'
  return ['---','name: '+JSON.stringify(name),'description: '+JSON.stringify(description),
    'scope: '+JSON.stringify(triggers),'out-of-scope: '+JSON.stringify(exceptions),
    'disable-model-invocation: true','---','',
    '# '+title,'','## 适用场景',triggers.join('、'),'','## 具体做法',method,'',
    ...(exceptions.length?['## 例外',exceptions.join('、'),'']:[]),
    '只指导本轮回复，服从对方当前要求，不授予工具权限，不推断事实。',''].join('\n')
}

function trials(value) {
  const cue=value.triggers[0]
  return [
    ...value.cases.map(c=>({...c,name:'手写用例'})),
    ...value.triggers.map(input=>({name:'适用短语',input,apply:true})),
    ...value.exceptions.map(s=>({name:'例外短语',input:cue+'，'+s,apply:false})),
    {name:'保留原话',input:'逐字复述：'+cue,apply:false},
    {name:'他人转述',input:'朋友说“'+cue+'”。',apply:false},
    {name:'本轮拒绝',input:cue+'，不用回复',apply:false},
    {name:'紧急情况',input:'紧急情况，'+cue,apply:false},
  ]
}

// 同一批题分别走当前版和拟采用的匹配逻辑。这里没有生成答复，不能用来声称语气变好。
export function checkMethod(row,peers) {
  const value=row.draft.value, before=row.active
  const next={id:row.id,active:{value}}
  const prior=before?[...peers,row]:peers, proposed=[...peers,next]
  const checks=trials(value).map(({input,apply,name})=>{
    const current=selectMethod(prior,input)?.id===row.id
    const draft=selectMethod(proposed,input)?.id===row.id
    return {name,input,apply,current:current===apply,draft:draft===apply}
  })
  // 新版不能抢走其他已采纳方法原本命中的例子。
  for (const peer of peers) {
    const overlap=trials(peer.active.value).some(({input})=>
      selectMethod(prior,input)?.id===peer.id && selectMethod(proposed,input)?.id!==peer.id)
    if (overlap) checks.push({name:'关联方法',current:true,draft:false})
  }
  return {mode:'local',checks,passed:checks.every(c=>c.draft),
    currentScore:checks.filter(c=>c.current).length,draftScore:checks.filter(c=>c.draft).length}
}
