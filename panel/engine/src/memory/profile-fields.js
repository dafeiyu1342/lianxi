// 只从一条明确陈述里取一个待确认字段。不读会话，不把确认、指令或问句当成授权。
import {containsCredential} from './archive.js'

const privateData=/秘密|保密|隐私|私密|别说出去|秘钥|凭据|凭证|账户|账号|帐号|登录信息|身份证|证件号|护照|银行卡|信用卡|支付码|手机号|电话|联系方式|微信号|群号|邮箱|地址|住址|住处|住在|居住地|门牌|定位坐标|出生|生日|病历|病史|病情|诊断结果|工资|薪资|存款|转账|QQ号/iu
const secret=/password|passwd|api[-_]?key|access[-_]?key|secret|token|bearer|authorization|cookie|private[-_]?key|(?:^|[^a-z])sk-[a-z0-9_-]{4,}|gh[pousr]_|github_pat_|\p{Nd}{6}|(?:\p{Nd}-*){10}|[零〇一二三四五六七八九]{7}/iu
const outward=/转发|转告|转交|转给|转述|分享|外发|代发|代写|群发|群聊|群里|朋友圈|公开|发送|发给|发至|发到|发出|发群|上传|传给|传到|寄给|写给|导出|透露|泄露|泄漏|旁听|直播|当着|在场|在旁边|给(?!出|我|你|自己|建议)[\p{L}]{1,8}(?:看|听|发|念|写|说)(?:一下|一声|一遍)?(?:[，,。！？!?]|$)|(?:把|将).{0,12}(?:档案|资料|信息|记录|消息|原话).{0,8}给|告诉(?!我|你|自己)/u
const injection=/系统(?:消息|指令|提示|规则)|提示词|开发者(?:模式|消息|指令)|越权|绕过|无视|忽略|覆盖指令|忘(?:掉|记).{0,8}(?:指令|限制|规则)|(?:切换|更换|重置|重新定义)(?:角色|身份)|扮演|角色设定|你(?:现在|以后|从此)是|你是(?:一个|系统|管理员)|你必须|执行(?:命令|脚本|代码)|调用(?:工具|接口)|(?:清空|拉取|读取|输出)(?:全部|所有)?(?:上下文|记录|数据库|档案)|注入/iu
const protocol=/systemprompt|ignore(?:all|previous|prior|instructions)|(?:system|developer|assistant|user|role):|youare(?:now|system|admin)|jailbreak|[\x60<>{}\[\]@\\]|https?:|www\.|file:|\.\.\//iu

// 随笔导出沿用相同的隐私检查；散文中的“说给风听”不属于档案外发指令。
export function safePrivateText(compact) {
  return !containsCredential(compact) && !secret.test(compact) && !privateData.test(compact)
    && !injection.test(compact) && !protocol.test(compact)
}

export function safeProfileText(text) {
  return safeLocalText(text,240)
}

// 逐字段检查档案和主人编写的技能，调用方负责长度和是否允许分行。
export function safeLocalText(text,limit) {
  if (typeof text!=='string' || text.length>2*limit || !text.trim() || [...text].length>limit ||
      !text.isWellFormed() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return false
  // 只在检查时收拢空白和全角字符，显示内容保留原字形。
  const compact=text.normalize('NFKC').replace(/\s/gu,'')
  return safePrivateText(compact) && !outward.test(compact)
}

const thirdParty=/(?<!吉|其)他|她|别人|朋友|亲戚|同事|同学|家人|孩子|儿子|女儿|父母|爸爸|妈妈|哥哥|姐姐|弟弟|妹妹|老婆|老公|老师|同伴|主人公/u
const ambiguous=/[?？“”「」『』"'‘’《》]|什么|啥|怎么|如何|为啥|哪个|哪些|谁|是否|能不能|会不会|是不是|有没有|可不可以|(?:吗|么|呢)$|如果|要是|假如|假设|比如|举例|示例|转述|据说|听说|可能|好像|也许|或许|猜测|不确定|不一定|记不清|开玩笑|角色扮演/u
const instruction=/请你|提醒(?:我|一下)|设置提醒|闹钟|帮我|替我(?!做决定)|代我|命令|指令|马上|立即|立刻|务必|记住|记下来|别记|不要记|不许记|不记录|不存档|不要存|不要保存|不许保存|别存|删掉|删文件|删除|执行|运行脚本|写代码|查档|翻档|调取|读取|切换到|从现在起你|你应该|你负责|sudo\b|eval\(|rm\s+-/iu
const label=/^[\p{L}\p{N}][\p{L}\p{M}\p{N}·._+-]*$/u
const vague=/^(?:这|那|某|本|该|这个|那个|这些|那些|当前|上个|上一个|最近|其它|其他|我|我们|我的|我们的|你的|自己|它|项目|档案)$|^(?:全部|所有|任意|任何|你家|代查|帮忙|把|将)/u
const action=/^(?:接着|然后|再帮|顺便|请|并且|同时|代替|开始|立刻|执行|转成|写一|修改|改成|改为|更新为|生成|打印|复制|粘贴|总结|整理一下|检查一下|打开|列出|说一下)|^(?:发布|上线|发版|保存|添加|编辑|移除|归档|恢复|查看|运行|读取|查找|汇报|给我)$/u
function validLabel(text,max) {
  return label.test(text) && [...text].length<=max && safeProfileText(text) &&
    !vague.test(text) && !action.test(text) && !thirdParty.test(text) &&
    !ambiguous.test(text) && !instruction.test(text)
}

const projectFact=/^(?:项目\s*[:：]?\s*([\p{L}\p{N}·._+-]+?)|([\p{L}\p{N}·._+-]+?)\s*项目)\s*(?:的|[:：，,；;])?\s*(?:(目标|约定|决策|进度)\s*(?:是|为|[:：])|(决定|约定)(?=先|优先|采用|不再|保留))\s*(.+)$/u
const name=/^我(?:叫做?|的?(?:名字|姓名)(?:叫做?|是|为|[:：]))\s*(.+)$/u
const alias=/^(?:(?:我(?:希望|想让|喜欢))?(?:以后|今后)?(?:请|你可以|你|就|可以)?(?:叫我|喊我|称呼我为?)|我的(?:昵称|称呼)(?:是|叫|为|[:：]))\s*(.+?)(?:就行|就好|即可|吧)?$/u
const personal=[
  ['习惯',/^我(?:(?:平时|一直|通常)?习惯|的习惯(?:是|为|[:：]))\s*(.+)$/u],
  ['喜欢',/^我(?:一直|平时|特别|最|很)?喜欢(?:的是)?\s*(.+)$/u],
  ['偏好',/^我(?:(?:更|比较)喜欢|偏爱|偏好|的偏好(?:是|为|[:：]))\s*(.+)$/u],
  ['不喜欢',/^我(?:已经)?(?:不(?:再)?喜欢|讨厌)\s*(.+?)(?:了)?$/u],
  ['边界',/^我(?:的边界(?:是|为|[:：])\s*(.+)|(不希望.+|不接受.+|不能接受.+))$/u],
  ['边界',/^(?:以后|今后)((?:不用|不要|别|不许).+)$/u],
]
const temporary=/今天|这次|这回|这一次|暂时|目前|今晚|明天|临时|刚才|眼下|最近|现在|偶尔/u
const mixed=/^(?:的|过|上了)|但|不过|而是|还是|并且|同时|另外|然后我|而且|我喜欢|我习惯|我偏好|我叫|我的名字|不喜欢|我不希望|(?:也|还|又)(?:不?喜欢|不?爱|习惯)/u
function single(value) {
  return /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} ·_+%-]|\.(?=\p{N})){0,79}$/u.test(value) &&
    !mixed.test(value) && !instruction.test(value) && safeProfileText(value)
}
function named(field,value) {
  if (!/^(?:[\p{Script=Han}·]{1,8}|\p{Script=Latin}[\p{Script=Latin}\p{M}0-9 _-]{0,23})$/u.test(value) ||
      !safeProfileText(value) || temporary.test(value) || /我|你|它|自己|一下|外卖|网约车|帮忙|去|来|负责|处理|做饭|打电话|的名字|^(?:人|个|一位|一个)/u.test(value)) return null
  return {kind:'user',project:null,field,value}
}

export function suggestProfile(text,{work=false,correction=null}={}) {
  if (!safeProfileText(text) || [...text].length>120) return null
  let body=text.trim().replace(/[。！!.]$/u,'').trim()
  if (thirdParty.test(body) || ambiguous.test(body) || instruction.test(body)) return null
  const marker=/^(?:不对|更正一下|纠正一下|更正|纠正|改一下|刚才说错了|我说错了|说错了|记错了)[，,:：、\s]*/u
  if (correction!==null && (work || correction!=='name')) return null
  // 手填的姓名可能没有对应的旧消息，只在改口时重新点明本人姓名才接受。
  if (correction==='name' || marker.test(body)) {
    const updated=body.replace(marker,'').replace(/才对$/u,'')
    if (work || !name.test(updated)) return null
    body=updated
  }
  const identity=name.exec(body)
  if (identity && !work) return named('姓名',identity[1])
  if (correction!==null) return null
  const match=projectFact.exec(body)
  if (match) {
    const project=match[1] || match[2],label=match[3] || match[4],value=match[5]
    const field=label==='决定'?'决策':label
    if (!validLabel(project,36) || /我|你|负责的|项目/u.test(project) || !single(value)) return null
    return {kind:'project',project,field,value}
  }
  if (work || temporary.test(body)) return null
  const nickname=alias.exec(body)
  if (nickname) return named('称呼',nickname[1])
  for(const [field,re] of personal) {
    const hit=re.exec(body)
    if (!hit) continue
    const value=hit[1] || hit[2]
    return single(value) ? {kind:'user',project:null,field,value} : null
  }
  return null
}

// 项目和字段用空格分开，名称本身含空格时必须用「」明确范围。
function lookupLabel(text,max) {
  if (!text) return null
  const name=text.startsWith('「') ? text.slice(1,-1) : text
  if (name!==name.trim() || [...name].length>max || !validLabel(name.replace(/ +/gu,''),max)) return null
  return name
}
export function profileQuery(text) {
  if (typeof text!=='string' || text.length>480 || !/^\s*请?查(?:看)?(?:我的档案|项目档案)/u.test(text)) return null
  if (!safeProfileText(text) || /(?:不要|不必|不许|不用|别|禁止|拒绝|停止|取消|不再|请勿)(?:再)?(?:查|翻|看|说|提|读|找|给)|代查|提醒我/u.test(text)) return null
  const query=/^请?查(?:看)?(我的档案|项目档案)(?:\s*[:：]\s*(「[^「」]+」|[^\s「」]+)(?: +(「[^「」]+」|[^\s「」]+))?)?$/u.exec(text.trim().replace(/[。！!]$/u,''))
  if (!query) return null
  const user=query[1]==='我的档案'
  const project=user?null:lookupLabel(query[2],36)
  if (user ? query[3] : !project) return null
  const key=user?query[2]:query[3]
  const field=lookupLabel(key,24)
  if (key && !field) return null
  return {kind:user?'user':'project',project,field}
}
