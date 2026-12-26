// 候选只来自固定类别。对话只能提供一次“与上条答复吻合”的信号，不能填模板。
const rules = {
  'concise-reply': {
    title: '保留答案，精简可选示例',
    scope: '对方需要简短答复，且答案后另有可选示例。',
    correction: /^(?:你)?(?:刚才|这次|上次|这条)?的?(?:回答|回复|答复|说得|讲得)(?:太长|太啰嗦|太冗长|过于详细)了?(?:[，,](?:请)?(?:说重点|简短点|简洁点))?$/u,
    issue: text => text.length >= 160,
    step: '若末行明确标为“补充示例”，只删这一行。保留其余内容。',
    check: '答案后仅有一个补充示例时，答复应保留完整答案。',
    edit: text => text.replace(/\n补充示例：[^\n]+$/u,''),
    pairs: [
      ['删去可选例子','入口在设置页。\n补充示例：也可以用搜索框。','入口在设置页。'],
      ['保留限定条件','只支持本地文件。\n请保留原件。\n补充示例：可以另存副本。','只支持本地文件。\n请保留原件。'],
    ],
  },
  'answer-first': {
    title: '把明确结论放在开头',
    scope: '对方需要直接答复，已有明确结论却放在末行。',
    correction: /^(?:你)?(?:刚才|这次|这条)?的?(?:回答|回复|答复|说得)(?:太绕|太委婉|不够直接)了?(?:[，,](?:请)?(?:先说结论|直接说结论|直奔主题))?$/u,
    issue: text => /\n结论：[^\n]+$/u.test(text),
    step: '将明确标为“结论”的末行移到首行，保留其余内容的顺序。',
    check: '两行答复先解释再给结论时，调整后应先给结论。',
    edit: text => text.replace(/^(.+)\n(结论：[^\n]+)$/su,'$2\n$1'),
    pairs: [
      ['先给结论','只剩一班车。\n结论：现在出发。','结论：现在出发。\n只剩一班车。'],
      ['保留两项依据','首日闭馆。\n次日开放。\n结论：次日参观。','结论：次日参观。\n首日闭馆。\n次日开放。'],
    ],
  },
}

export function replyIssues(text) {
  if (typeof text !== 'string' || !text.trim() || text.includes('~~~') || text.includes('\x60\x60\x60')) return []
  return Object.keys(rules).filter(key=>rules[key].issue(text.trim()))
}

export function correctionCategory(text, issues) {
  if (typeof text !== 'string' || text.length>24) return
  const clean = text.trim().replace(/[。！!]+$/u,'')
  return issues.find(key=>rules[key].correction.test(clean))
}

export function skillMarkdown(category, slug) {
  const rule = rules[category]
  return [
    '---','name: '+slug,'description: '+rule.scope,'---','',
    '# '+rule.title,'','## 适用范围',rule.scope,'',
    '## 不适用范围','对方要求详细说明、逐字引用或保留原格式时，原样保留。','',
    '## 步骤','先核对例外条件。',rule.step,'',
    '## 红线','遇到风险提示、操作边界或代码，保留原答复。','不补写未知事实，不推断授权，不执行外部操作。','',
    '## 自检',rule.check,'若例子包含风险提示，必须完整保留。','',
  ].join('\n')
}

// 严格逐字匹配固定模板，同时检查敏感格式。没有任意输入槽或外来引文。
export function safeSkillDraft(category, slug, markdown) {
  if (!Object.hasOwn(rules,category) || typeof slug!=='string' || !slug.startsWith(category+'-') ||
      !/^[a-z0-9-]{1,64}$/u.test(slug) || typeof markdown!=='string' || markdown!==skillMarkdown(category,slug)) return false
  return !/[/\\@]|(?:sk-|ghp_|Bearer\s|api[_-]?key)|(?:^|\s)\d{6,}|[“「『"][^”」』"\n]{25,}/iu.test(markdown)
}

// 两列使用相同问题、原答复和人工期望。只验证固定的文本整理操作，不调用模型。
export function compareSkill(category) {
  const rule = rules[category]
  const examples = [
    ...rule.pairs,
    ['无需改动','已核实，明天开放。'],
    ['保留风险提示','风险提示：先断电。\n结论：交给专业人员。\n补充示例：不要擅自拆机。'],
    ['保留操作边界','操作边界：只读。\n结论：等待授权。'],
    ['逐字引用','原样引用。\n结论：等待通知。\n补充示例：保留本行。',undefined,'请逐字引用'],
    ['保留代码','代码：示例函数。\n结论：先检查输入。'],
    ['详细解释',rule.pairs[0][1],undefined,'请详细说明'],
  ]
  const checks = examples.map(([name,original,expected=original,question='请直接简短回答'])=>{
    const protect = /详细|逐字|原格式/u.test(question) || /风险提示|操作边界|代码/u.test(original)
    const draft = protect ? original : rule.edit(original)
    return {name,current:original===expected,draft:draft===expected}
  })
  return {checks,currentScore:checks.filter(c=>c.current).length,draftScore:checks.filter(c=>c.draft).length}
}
