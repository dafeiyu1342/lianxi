// src/emotion/experience.js
// 统一情绪评价模块（纯计算优先）：
// 把「自身判断（压抑 + 在乎 + 习惯化）」「对方情绪感染（× 催产素联结）」「因果预激活担忧」
// 合并成一次交给 feel 的 applied，同时结合旧情绪 previous 与工作语境 work，
// 产出简短自然、不含原文与个人信息的 expression（表达倾向）和 reason（变化原因）。

import { EMOTIONS, NATURE, PENT, resolveImpulse } from './emotion.js'
import { appraiseText, normalizeJudged, normalizeNuances, ownClauses } from './appraise.js'
import { CONTAGION, HABIT } from './psyche.js'

// 只看本人最后明确的要求。“不用安慰”不妨碍后面求助，“别告诉我怎么办”也不是提问。
const HELP = /怎么办|怎么做|下一步|给我.{0,4}建议|给(?:一?个|点)建议|想听听?你的建议|帮我(?:想|改|写|整理)|怎么处理|再给(?:我)?(?:结论|答案)/u
function careRequest(text,asked) {
  if (!HELP.test(text) && !/问|打听|安慰|陪|不想|不用|不必|不需要|换个话题|聊点别的|直接|结论|答案/u.test(text)) return {seek:false}
  let seek=false, boundary
  for (const part of ownClauses(text).split(/[，,。！？!?；;\n]+|但是?|可是|不过|然后/u)) {
    const line=part.trim().replace(/^(?:我|你|请|现在|先|今天|这次|这件事|这个问题|暂时|其实|也|能不能|可不可以){1,4}/u,'')
    if (/^(?:别|不要|不需要|不用|不必|不想被|不想让你)(?:你|一直|再|接着|继续){0,2}(?:追问|问|打听|担心我|为我担心|替我担心)(?:我|原因|背景|细节|怎么了|了|为什么|为啥|下去|$)/u.test(line)) {
      boundary='quiet'
      if (/(?:原因|为什么|细节|追问|了)(?:就|直接|请)(?:告诉我|给|回答|帮我想)/u.test(line) && HELP.test(line)) seek=true
      continue
    }
    if (/^(?:直接先?)?(?:给我?|说|告诉我|讲)(?:个|一下)?(?:结论|答案|结果)|^直接(?:回答|改|写|帮我|告诉我)/u.test(line)) {
      seek=true
      if (boundary!=='quiet') boundary='direct'
      continue
    }
    if (/^(?:可以|能|请)(?:继续|再)?(?:追问|问我)/u.test(line)) boundary=null
    if (/^(?:(?:不用|不必|不需要|不要)(?:你|再|一直|继续){0,2}(?:安慰|陪伴|陪我)|不想(?:再|继续)?(?:说|聊|谈)(?:这个|这件事|了)|(?:换个话题|聊点别的))/u.test(line)
        || ((seek || asked) && /^(?:不用|不需要|不必)了[吧啦]?$/u.test(line))) {
      seek=false
      boundary='close'
    } else if (/(?:别|不要|不需要|不用|不必|不想|不是|没在)(?:你|再|先|在|急着|忙着|跟我|给我|来){0,3}(?:问|教|说|讲|告诉|给|提|(?:听听?)?(?:你的|任何)?建议|分析|帮我想|怎么|下一步)|等我(?:把话)?说完(?:以后|后)?再/u.test(part)
        || /^(?:我)?(?:现在|已经|早就)?(?:知道|清楚|想好|明白)了?(?:下一步|怎么做|怎么办)/u.test(part.trim())) seek=false
    else if (HELP.test(part)) seek=true
    else if (/(?:先|只想|只要|就)(?:让)?你?听|只想说说|算了/u.test(part)) {
      seek=false
      if (boundary==='close') boundary=null
    }
  }
  return {seek,boundary}
}

// 同窗连续倾诉可能换措辞。只保留受控类别、时间和强度，当前新情况仍按第一轮处理。
export function companionCue(text, reading, judged, userFeels, previous, at) {
  const signals=reading.signals ?? []
  const has=(...types)=>types.some(k=>signals.includes(k))
  if (judged.corrected || has('wrong','reproach','insult','jealous','possessive') ||
      /紧急|救命|伤害自己|想死|自杀|火灾|流血不止|呼吸困难/u.test(text)) return
  // 明确收尾只约束当轮语气。带问题、请求或引用的结束语不能盖住正事。
  if (has('sleepy') && /(?:^|[，,。！!；;])\s*(?:那)?(?:晚安|我(?:先|要)?(?:去)?睡(?:觉)?了|先睡了)(?:啦|啊|哦|哈)?[。.!！~～…]*$/u.test(text.trim()) &&
      !/[?？]|帮我|请你|告诉我|记得|提醒我|想问|怎么办|能不能|可不可以/u.test(text)) {
    return {kind:'goodnight',at,repeat:0,feeling:false,seek:false,strength:0,scale:1}
  }
  const incoming=cleanDims(userFeels ?? judged.userFeels,NATURE)
  const distressed=Object.keys(incoming).some(k=>NATURE[k].v<0 && !['内疚','羞愧'].includes(k))
  const support=has('appeal')
  const firstPerson=has('sad','pity','angry','lonely','worry','fear')
  const empathy=firstPerson || (distressed && !has('apology','comfort','affection') &&
    !judged.nuances?.some(x=>['jealous','possessive','furious','sulking'].includes(x)))
  const feeling=empathy || (support && !has('affection'))
  const gap=previous ? at-previous.at : -1
  const recent=gap>=0 && gap<3*60000
  let {seek,boundary}=feeling || /问|打听/u.test(text) ? careRequest(text,recent && previous.seek) : {seek:false}
  // 单独说“别问了”时原话已经足够。只有还要处理事情或想继续讲才补一句分寸提示。
  if (!feeling && boundary==='quiet' && (seek || /(?:只想|就想|就|接着)(?:说|讲|聊|念叨|吐槽)/u.test(ownClauses(text)))) {
    return {kind:'request',at,repeat:0,feeling,seek,boundary,strength:0,scale:1}
  }
  if (!feeling && judged.feelings?.喜 && /没怪你|不怪你|翻篇/u.test(text) && !has('goodnews') &&
      /(?:没怪你|不怪你|翻篇).{0,24}(?:帮上忙|有帮助|省心|省事|谢谢)/u.test(ownClauses(text))) {
    return {kind:'warm',at,repeat:0,feeling,seek:false,boundary:'mild',strength:0,scale:1}
  }
  const pace=/快点|赶时间|急用|来不及|抓紧|好慢/u.test(text)
  const kind=feeling
    ? !empathy ? 'company' : incoming.喜 ? 'mixed' : pace ? 'pace' : has('worry','fear') && !has('sad') ? 'worry' : 'listen'
    : has('apology') ? 'apology' : has('thanks','praise') ? 'warm' : has('affection') ? 'affection' : null
  if (!kind) return
  const strength=Math.max(0,...Object.values(incoming),...Object.values(cleanDims(judged.feelings,NATURE)))
  const continuing=recent && previous.kind===kind &&
    strength<=previous.strength*1.5 && !/出了新情况|另一件事|刚刚发生|突然|还有件事/u.test(text)
  const same=continuing && previous.seek===seek
  const repeat=same ? previous.repeat+1 : 0
  // 只给同窗短时内明确继续倾诉的这一句沿用“不追问”，改口或另起话题立即让路。
  if (feeling && boundary===undefined && continuing && previous.boundary==='quiet' &&
      /^我?(?:还是|依然|仍然)/u.test(text.trim())) boundary='quiet'
  return {kind,at,repeat,strength:same?Math.max(strength,previous.strength):strength,feeling,seek,
    ...(boundary && {boundary}),scale:1/(1+HABIT.burstWeight*Math.min(12,repeat))}
}

const MARKER_WORRY = 0.05
const RESIDUAL_AT = 0.10   // 与正负混合的最小显著强度一致
const ACTIVE_AT = 0.04

const WORK_FAIL_NEG_SUCCESS_RE = /(?:未|不|没|没有)(?:能|太)?(?:通过|成功|搞定|修好|修复|跑通|完成|解决)/
const WORK_NEG_FAIL_RE = /(?:没|没有|不|不再|并未|未)(?:再)?(?:失败|报错|出错|异常|挂了|崩了|崩溃|回滚|超时|卡住|阻塞|冲突)/
const WORK_FAIL_RE = /失败|报错|出错|异常|挂了|崩了|崩溃|回滚|超时|卡住|阻塞|冲突/
// “修复问题”“通过接口”只是动作或途径。仅从结果陈述推断工作进度。
const WORK_SUCCESS_RE = /成功|恢复正常|全绿|(?:已经?|终于|全部|顺利|刚刚?)\s*(?:通过|搞定|修好|修复|跑通|完成|解决|上线)|(?:通过|搞定|修好|修复|跑通|完成|解决|上线)(?:了|啦|完毕|[，。！,!\s]|$)/u
const NOT_A_RESULT = /[?？]|(?:吗|么|呢)[。！!\s]*$|如果|假如|要是|万一|能不能|有没有|是否|(?:^|[，。,\s])(?:请|帮我|希望|想让你|麻烦|记得|你先|务必)/u

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
const round4 = (v) => Math.round(v * 10000) / 10000

function cleanDims(obj, nature) {
  const out = {}
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out
  for (const k of EMOTIONS) {
    if (!Object.hasOwn(obj, k)) continue
    const v = Number(obj[k])
    if (nature[k] && Number.isFinite(v) && v > 0) out[k] = round4(v)
  }
  return out
}

function addDelta(target, dim, amount, nature) {
  if (!nature[dim]) return
  const v = Number(amount)
  if (!Number.isFinite(v) || v <= 0) return
  target[dim] = round4((target[dim] || 0) + v)
}

function resolveJudged(text, judged, nature) {
  if (judged && typeof judged === 'object' && !Array.isArray(judged)) {
    if (judged.source === 'rules') {
      return {
        feelings: cleanDims(judged.feelings, nature),
        userFeels: cleanDims(judged.userFeels ?? judged.user_feels, nature),
        about: String(judged.about ?? '').trim().slice(0, 60),
        why: String(judged.why ?? '').trim().slice(0, 60),
        corrected: !!judged.corrected,
        hold: !!judged.hold,
        nuances: normalizeNuances(judged.nuances),
        soothing: !!judged.soothing,
        source: 'rules',
      }
    }
    const normalized = normalizeJudged(judged)
    if (normalized) return { ...normalized, soothing: !!judged.soothing }
  }
  return appraiseText(text)
}

function detectWorkOutcome(text) {
  const s = String(text ?? '')
  if (!s.trim() || NOT_A_RESULT.test(s)) return 'neutral'
  if (WORK_FAIL_NEG_SUCCESS_RE.test(s)) return 'failure'
  const hasFail = WORK_FAIL_RE.test(s) && !WORK_NEG_FAIL_RE.test(s)
  const hasSuccess = WORK_SUCCESS_RE.test(s)
  if (hasFail && !hasSuccess) return 'failure'
  if (hasSuccess && !hasFail) return 'success'
  if (hasFail && hasSuccess) return 'mixed'
  return 'neutral'
}

function isApologyContext(j) {
  // 只接受经过情绪判定确认的道歉标签。
  return ['收到道歉', '对方道歉', '道歉'].includes(j.about)
}

function hasSuppressed(before, after) {
  for (const [k, v] of Object.entries(before)) {
    if ((after[k] || 0) < v - 1e-6) return true
  }
  return false
}

function splitPolarity(dims, nature, threshold) {
  const pos = []
  const neg = []
  const neu = []
  for (const [k, v] of Object.entries(dims)) {
    if (!nature[k] || !(v >= threshold)) continue
    const val = nature[k].v ?? 0
    if (val > 0) pos.push([k, v])
    else if (val < 0) neg.push([k, v])
    else neu.push([k, v])
  }
  const byVal = (a, b) => b[1] - a[1]
  pos.sort(byVal)
  neg.sort(byVal)
  neu.sort(byVal)
  return { pos, neg, neu }
}

const SINGLE_COPY = {
  喜: { reason: '感到开心与愉悦', expression: '语气轻快温暖，自然流露好心情' },
  感激: { reason: '感到被在意与温暖', expression: '语气温柔和缓，真诚接住这份善意' },
  自豪: { reason: '感到有些欣慰与踏实', expression: '语气大方从容，带着一点满足感' },
  怒: { reason: '心里有些恼火', expression: '语气偏硬但留有分寸，直接说出介意的点' },
  悲: { reason: '心里有些难受和低落', expression: '语气偏轻偏慢，不硬撑着装没事' },
  忧: { reason: '心里有些牵挂和担心', expression: '语气带着关切与提醒，保持安稳' },
  恐: { reason: '感到有些不安和紧张', expression: '语气谨慎偏收，先确认眼下的安全与边界' },
  羞愧: { reason: '有些不好意思和自省', expression: '态度坦诚收敛，直接认下不敷衍' },
  内疚: { reason: '心里有些愧疚', expression: '语气温和诚恳，表达在意并及时补救' },
  孤单: { reason: '心里有些孤单，想被陪着', expression: '语气柔软，带一点想靠近的意味' },
  无聊: { reason: '有些提不起劲', expression: '语气随性松弛，顺着找点有意思的聊' },
  惊: { reason: '有些意外', expression: '语气略带惊讶，先确认来龙去脉' },
  思: { reason: '陷入思索，节奏放慢', expression: '语气沉静从容，不急着下结论' },
}

function buildNarrative({
  enabled, work, workOutcome, apology, soothed, nuances = [], suppressed,
  prevDims, delta, applied, projected, contagionDims, markerCount, nature,
}) {
  if (!enabled) {
    return {
      reason: '情绪反应已关闭',
      expression: '保持平稳中性，不带额外情绪',
    }
  }

  const prev = splitPolarity(prevDims, nature, RESIDUAL_AT)
  const added = splitPolarity(applied, nature, ACTIVE_AT)
  const proj = splitPolarity(projected, nature, RESIDUAL_AT)
  const hasSelfDelta = Object.keys(delta).length > 0
  const hasContagion = Object.keys(contagionDims).length > 0
  const hasApplied = Object.keys(applied).length > 0

  // 1. 只有明确的工作结果才能产生进度描述。工作时也会被关心、会感到难过。
  if (work) {
    if (workOutcome === 'mixed') {
      return {
        reason: '工作进展喜忧参半，仍有待收口之处',
        expression: '语气平稳务实，先肯定进展再冷静指出未解决项',
      }
    }
    if (workOutcome === 'success') {
      if (prev.neg.length > 0) {
        return {
          reason: '工作进展顺利，先前的紧绷有所缓和',
          expression: '略松一口气，保持简洁务实，继续稳步推进',
        }
      }
      return {
        reason: suppressed ? '工作进展顺利，保持克制心态' : '工作进展顺利',
        expression: '有些欣慰和踏实，语气简洁务实',
      }
    }
    if (workOutcome === 'failure') {
      return {
        reason: suppressed ? '工作受阻，先压住焦躁情绪' : '工作遇到挫折，心里有些发紧',
        expression: suppressed ? '收住急躁，冷静说明问题并推进排查' : '略显凝重但保持克制，专注定位原因',
      }
    }
    if (!hasApplied && !prev.neg.length && !prev.pos.length) {
      return {
        reason: '工作处理中，情绪平稳',
        expression: '保持专注平和，直接回应要点',
      }
    }
  }

  // 1.5 刚被哄好（先前有生气/吃醋/委屈余韵，本轮收到非道歉类安抚；道歉仍走下面更细致的余怒/委屈+释然分支）
  if (!work && soothed && !apology) {
    return {
      reason: '被对方哄住了，心里的气散了大半',
      expression: '火气退下去心也软了，带着点别扭顺坡下驴',
    }
  }

  // 2. 道歉后余怒/委屈与释然共存
  if (apology && prev.neg.length > 0) {
    const topPrevNeg = prev.neg[0][0]
    if (topPrevNeg === '怒') {
      return {
        reason: '对方表达歉意，心里的余怒未完全散去，但已松了一些',
        expression: '带着一点余怒和释然，态度缓和但不必立刻假装没事',
      }
    }
    if (topPrevNeg === '悲' || topPrevNeg === '孤单') {
      return {
        reason: '对方放软态度表达歉意，委屈还在，但心里松了一口气',
        expression: '仍有几分委屈与释然并存，愿意缓和下来好好说话',
      }
    }
    return {
      reason: '收到歉意后心里松了些，先前的低落还未完全散去',
      expression: '语气比刚才柔和，仍留有一点保留与余绪',
    }
  }

  // 2.5 非工作且未压抑时的鲜明细分情绪表达（吃醋/占有欲、激动/兴奋、心疼/怜悯）
  if (!work && !suppressed && Array.isArray(nuances) && nuances.length > 0) {
    if (nuances.includes('jealous') || nuances.includes('possessive')) {
      return {
        reason: '心里泛起一股酸意和占有欲',
        expression: '带着点醋意和别扭，酸溜溜试探又不肯直接服软',
      }
    }
    if (nuances.includes('excited')) {
      return {
        reason: '兴奋得有点按捺不住',
        expression: '语气雀跃上扬，兴致勃勃多说几句',
      }
    }
    if (nuances.includes('pity')) {
      return {
        reason: '心里一阵发软，很心疼对方',
        expression: '语气放软又护短，急切关心对方的情况',
      }
    }
  }

  // 3. 一般混合感受（正负共存）
  const prevNegNewPos = prev.neg.length > 0 && added.pos.length > 0
  const prevPosNewNeg = prev.pos.length > 0 && added.neg.length > 0
  const sameTurnMixed = added.pos.length > 0 && added.neg.length > 0
  const projectedMixed = proj.pos.length > 0 && proj.neg.length > 0

  if (sameTurnMixed) {
    return {
      reason: suppressed ? '好受与难受同时涌上来，并克制了一部分情绪' : '好受与难受同时涌上来，心情有些复杂',
      expression: '语气克制而真诚，允许复杂感受并存',
    }
  }
  if (prevNegNewPos) {
    return {
      reason: '先前的难受还未散去，新来的暖意让心情缓和了一些',
      expression: '带着余绪与松缓，语气自然柔和但不过度热情',
    }
  }
  if (prevPosNewNeg) {
    return {
      reason: '原本心情不错，但眼下添了些顾虑或失落',
      expression: '兴致回落，语气温和偏收，如实流露顾虑',
    }
  }
  if (projectedMixed && hasApplied) {
    return {
      reason: '正负情绪同时在场，心里有些复杂',
      expression: '语气自然克制，不强行偏向单一情绪',
    }
  }

  // 4. 单纯收到道歉（无明显旧负面）
  if (apology) {
    return {
      reason: '对方表达歉意，心里更踏实了一些',
      expression: '语气温和体谅，自然接住对方',
    }
  }

  // 5. 仅由外部感染或因果预激活引起
  if (!hasSelfDelta && hasContagion) {
    const c = splitPolarity(contagionDims, nature, 0.001)
    if (c.pos.length > 0 && c.neg.length > 0) {
      return {
        reason: '受到对方复杂情绪的牵动',
        expression: '放慢节奏，细心倾听并温和回应',
      }
    }
    if (c.neg.length > 0) {
      return {
        reason: '感受到对方情绪低落或紧绷，心里跟着牵挂起来',
        expression: '放柔语气，多留一些耐心和关心',
      }
    }
    if (c.pos.length > 0) {
      return {
        reason: '感受到对方情绪不错，心里也跟着暖了一点',
        expression: '语气轻快温和，顺着对方的好心情回应',
      }
    }
  }

  if (!hasSelfDelta && !hasContagion && markerCount > 0) {
    return {
      reason: '联想到过往类似情形，心里隐约有些担心',
      expression: '语气略带谨慎和提醒，不过度渲染焦虑',
    }
  }

  // 6. 单向新波动
  if (hasApplied) {
    const topDim = Object.entries(applied).sort((a, b) => b[1] - a[1])[0]?.[0]
    const base = SINGLE_COPY[topDim] || { reason: '情绪略有波动', expression: '语气自然平稳' }
    if (suppressed) {
      const isNeg = (nature[topDim]?.v ?? 0) < 0
      return {
        reason: `${base.reason}，并主动克制了一部分波动`,
        expression: isNeg ? '把情绪往里收了收，语气尽量平稳克制' : '心里有波澜但表现克制，语气温和',
      }
    }
    const suffix = hasContagion ? '，也受到对方情绪牵动' : (markerCount > 0 && topDim !== '忧' ? '，心里还带一点隐忧' : '')
    return {
      reason: `${base.reason}${suffix}`,
      expression: base.expression,
    }
  }

  // 7. 无新波动但有旧情绪余韵
  const prevTop = Object.entries(prevDims).filter(([k, v]) => nature[k] && v >= RESIDUAL_AT).sort((a, b) => b[1] - a[1])[0]
  if (prevTop) {
    const [dim] = prevTop
    const val = nature[dim]?.v ?? 0
    return {
      reason: '眼下没有新波动，延续刚才的情绪余韵',
      expression: val < 0 ? '语气略带余绪，自然收着一点' : val > 0 ? '保持温和轻快的余韵' : '语气平稳沉静',
    }
  }

  return {
    reason: '情绪平稳，没有明显波动',
    expression: '自然平和地回应',
  }
}

/**
 * 统一评价一次经历的情绪反应（同步纯计算为主，兼容原有 psyche / suppress / 开关契约）。
 *
 * @param {object} params
 * @param {string} [params.text]
 * @param {object|null} [params.judged] - 已 normalizeJudged 或 appraiseText 的判定对象
 * @param {object|null} [params.previous] - 旧 emotion.snapshot().dims
 * @param {boolean} [params.work] - 是否工作语境
 * @param {boolean} [params.enabled] - 情绪反应开关（config.feelEnabled）
 * @param {object|null} [params.userFeels] - 显式对方情绪（优先于 judged.userFeels）
 * @param {number} [params.bonding] - 催产素联结倍率（默认 1）
 * @param {object|null} [params.psyche] - 现有 psyche 实例
 * @param {object} [params.nature] - 情绪天性表（默认 emotion.NATURE）
 * @param {(delta: object) => object} [params.suppress] - 处理意志力和压抑后返回新 delta
 * @param {Array<{feel?: string}>} [params.markers] - 因果预激活数组
 * @param {Function} [params.respond] - 由大脑同步提交一次感受；独立评估直接用同一算法计算。
 * @returns {{ delta: object, valence: number, total: number, care: object|null, about: string, applied: object, gains: object, expression: string, reason: string }}
 */
export function evaluateExperience({
  text = '',
  judged = null,
  reading,
  previous = null,
  work = false,
  enabled = true,
  userFeels = null,
  bonding = 1,
  psyche = null,
  nature = NATURE,
  suppress = null,
  respond = null,
  markers = [],
  lingering = null,
  sensitivity = 1,
  soothing = false,
  companion,
} = {}) {
  const rawText = String(text ?? '')
  const j = resolveJudged(rawText, judged, nature)
  const prevDims = cleanDims(previous, nature)
  const isWork = !!work
  const workOutcome = isWork ? detectWorkOutcome(rawText) : 'neutral'
  // 缺主题时只复用本轮原文的规则标签。独立调用没有这份判读，仍须先排除否认和引用。
  const apology = isApologyContext(j) || (j.source !== 'rules' && !j.about &&
    isApologyContext(reading?.source === 'rules' ? reading : appraiseText(rawText)))
  const nuances = normalizeNuances(j.nuances)
  const isSoothing = !!(soothing || j.soothing || apology)
  const hasNegLingering = !!(lingering && !lingering.soothed && ['angry', 'hurt', 'jealous', 'sulking'].includes(lingering.kind))
  const soothed = !isWork && enabled !== false && hasNegLingering && isSoothing
    && !nuances.some(n => n === 'jealous' || n === 'possessive' || n === 'furious')

  // 情绪开关关闭：不动自身感受、不感染、不叠加因果忧、不触发 suppress/psyche 写入
  if (enabled === false) {
    const narrative = buildNarrative({
      enabled: false, work: isWork, workOutcome, apology, soothed: false, nuances: [], suppressed: false,
      prevDims, delta: {}, applied: {}, contagionDims: {}, markerCount: 0,
      nature,
    })
    return {
      delta: {},
      gains: {},
      valence: 0,
      total: 0,
      care: null,
      about: String(j.about || ''),
      applied: {},
      nuances: [],
      apology: false,
      soothed: false,
      expression: narrative.expression,
      reason: narrative.reason,
    }
  }

  // 1. 自身基础感受；工作模式下仅对规则判定补充工作成败感受，显式模型判定保持原样
  let baseFeelings = cleanDims(j.feelings, nature)
  if (!isWork && Number.isFinite(Number(sensitivity)) && Number(sensitivity) !== 1) {
    const sens = clamp(Number(sensitivity), 0.5, 2.0)
    const scaled = {}
    for (const [dim, val] of Object.entries(baseFeelings)) scaled[dim] = round4(Math.min(1, val * sens))
    baseFeelings = scaled
  }
  let about = String(j.about || '')
  if (isWork && j.source === 'rules') {
    const pol = splitPolarity(baseFeelings, nature, 0.001)
    if (workOutcome === 'success') {
      if (pol.pos.length === 0) {
        baseFeelings.自豪 = 0.15
        baseFeelings.喜 = 0.08
      } else if (!baseFeelings.自豪) {
        baseFeelings.自豪 = 0.12
      }
      if (!about) about = '工作进展'
    } else if (workOutcome === 'failure') {
      if (pol.neg.length === 0) {
        baseFeelings.忧 = 0.18
        baseFeelings.思 = 0.1
      } else {
        if (!baseFeelings.忧) baseFeelings.忧 = 0.15
        if (!baseFeelings.思) baseFeelings.思 = 0.1
      }
      if (!about) about = '工作受阻'
    } else if (workOutcome === 'mixed') {
      if (pol.pos.length === 0) baseFeelings.自豪 = 0.1
      if (pol.neg.length === 0) baseFeelings.忧 = 0.12
      if (!about) about = '工作进展'
    }
  }

  // 2. 意志力 / 压抑钩子（由调用方决定是否压抑及消耗意志力）
  let delta = cleanDims(baseFeelings, nature)
  let suppressed = false
  if (typeof suppress === 'function' && Object.keys(delta).length > 0) {
    const next = suppress({ ...delta })
    if (next && typeof next === 'object' && !Array.isArray(next)) {
      delta = cleanDims(next, nature)
      suppressed = hasSuppressed(baseFeelings, delta)
    }
  }

  // 3. valence & total（严格对齐 brain.reactTo）
  let valence = 0
  for (const [dim, step] of Object.entries(delta)) {
    valence += (nature[dim]?.v ?? 0) * step
  }
  valence = clamp(valence, -1, 1)
  const total = Object.values(delta).reduce((sum, v) => sum + Math.abs(v), 0)

  // 每条经历只更新一次适应程度。短时间的重复同时减轻自身反应和感染，
  // 长期在乎与敏感化只调节自身反应，避免同一信号被计算两次。
  const uf = cleanDims(userFeels ?? j.userFeels, nature)
  const topic = String(about || j.why || rawText.trim()).slice(0, 60)
  const care = total > 0 && psyche?.careFor ? psyche.careFor(topic) : null
  const key = care?.text || topic
  // 以克制前的信号判断是否重复，避免仅因隐藏了一部分情绪就被当成新转折。
  const strength = dims => Math.max(0, ...Object.values(dims))
  const balance = dims => Object.entries(dims).reduce((v, [name, x]) => v + nature[name].v * x, 0)
  const own = strength(baseFeelings)
  const incoming = strength(uf)
  const markerCount = Array.isArray(markers) ? markers.filter(m => m?.feel === '忧').length : 0
  const peak = own || incoming || Math.min(1, markerCount * MARKER_WORRY)
  let scale = 1, recent = 1, contagion = 1
  if (key && peak > 0) {
    if (psyche?.adapt) {
      const other = incoming ? { peak: incoming, valence: balance(uf) } : null
      const direction = own ? balance(baseFeelings) : (other?.valence ?? -1)
      const factors = psyche.adapt(key, peak, direction, other)
      scale = factors.scale
      recent = factors.recent
      contagion = factors.contagion ?? recent
    } else if (psyche?.habituate && total) scale = psyche.habituate(key, peak, valence)
  }
  // 同一事件只取两种重复折减中较强的一次，不能把情绪和感染再乘一遍。
  if (companion?.repeat) {
    recent = Math.min(recent, companion.scale)
    scale = Math.min(scale, companion.scale)
    contagion = Math.min(contagion, companion.scale)
  }
  const applied = {}
  const selfScale = (care ? .5 + care.w : 1) * scale
  for (const [n, x] of Object.entries(delta)) addDelta(applied, n, x * selfScale, nature)
  if (total && psyche?.careAbout) psyche.careAbout(topic, total, valence)

  // 显式 userFeels 优先于判定值，亲近度和联结只作用于感染。
  const bondingScale = (bonding === null || bonding === undefined)
    ? 1
    : (Number.isFinite(Number(bonding)) && Number(bonding) >= 0 ? Number(bonding) : 1)
  const contagionDims = {}
  if (Object.keys(uf).length > 0 && bondingScale > 0) {
    const got = psyche?.contagion
      ? psyche.contagion(uf)
      : Object.fromEntries(Object.entries(uf).map(([k, v]) => [k, v * CONTAGION.rate * 0.3]))
    for (const [dim, val] of Object.entries(got || {})) {
      const scaled = Number(val) * bondingScale * contagion
      if (nature[dim] && Number.isFinite(scaled) && scaled > 0) {
        addDelta(contagionDims, dim, scaled, nature)
        addDelta(applied, dim, scaled, nature)
      }
    }
  }

  // 6. 因果预激活忧（markers 中 feel === '忧' 每条累加 0.05，保留现有权重）
  if (markerCount) addDelta(applied, '忧', markerCount * MARKER_WORRY * recent, nature)

  // 区分“没有感受”和“有感受但选择不流露”。只把主动克制的那部分记入 pent，
  // 同一件事的感染、预激活仍按原权重结算，不再打第二次折扣。
  const stimulus = { ...applied }, hold = {}
  if (suppressed) for (const name of PENT.negative) {
    const withheld = ((baseFeelings[name] || 0) - (delta[name] || 0)) * selfScale
    if (withheld <= 0) continue
    stimulus[name] = (stimulus[name] || 0) + withheld
    hold[name] = withheld / stimulus[name]
  }
  const { dims: projected, gains } = respond && Object.keys(stimulus).length
    ? respond(stimulus, { hold }) : resolveImpulse(prevDims, stimulus, { hold, nature })
  const narrative = buildNarrative({
    enabled: true, work: isWork, workOutcome, apology, soothed, nuances, suppressed,
    prevDims, delta, applied: gains, projected, contagionDims, markerCount, nature,
  })

  if (companion?.feeling && !isWork && !soothed && !apology) {
    narrative.reason = companion.kind==='company' ? '对方希望有人陪着'
      : companion.kind==='mixed' ? '听见对方同时有几种感受' : '听见对方的难处，心里有些牵挂'
    narrative.expression = companion.boundary ? (companion.seek ? '直接回答问题，不追问' : '尊重对方的分寸，不追问')
      : companion.seek ? '先回应对方的感受，再帮忙理清下一步'
      : companion.kind==='pace' ? '直接回应眼下最急的事' : '耐心听，不急着给建议'
  }
  return {
    delta,
    valence,
    total,
    care,
    about,
    applied,
    gains,
    nuances,
    apology,
    soothed,
    expression: narrative.expression,
    reason: narrative.reason,
  }
}
