// test/interaction.mjs
// 验证面板的交互：开关、二次确认、密钥输入。
//
// 重点是安全规则：
//   - 持续进化开启前必须弹二次确认，确认前不能写
//   - 治理开关（审批裁决/审计链）关闭前必须弹二次确认
//   - 普通开关直接写
//   - 密钥写完只回掩码
//
// 跑法：node test/interaction.mjs

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as MiniReact from './mini-react.mjs'

const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0

/**
 * 断言。
 * @param {string} name - 用例名。
 * @param {boolean} condition - 是否通过。
 * @param {string} [detail] - 失败时打印的细节。
 */
function check(name, condition, detail = '') {
  if (condition) {
    passed++
    console.log(`  ok   ${name}`)
  } else {
    failed++
    console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

// ---------- 装好假浏览器 ----------
let factory = null
let SkillPanel
let polls
function schedule(fn, ms) {
  if (!polls || ms !== 3000) return setTimeout(fn, ms)
  const id=Symbol()
  polls.set(id,fn)
  return id
}
function cancel(id) {
  if (!polls?.delete(id)) clearTimeout(id)
}
const doc = {
  head: { appendChild: () => {} },
  createElement: (tag) => ({ tag, dataset: {}, textContent: '' }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
}
const w = { __ModuleLoader__: { load: (d) => { factory = d.factory } } }
new Function('window','document','setTimeout','clearTimeout',readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))(w,doc,schedule,cancel)

const exports = factory((name) => {
  if (name !== 'react') throw new Error(`意外 require：${name}`)
  return {
    createElement(type, props, ...children) {
      if (type?.name==='SkillPanel') SkillPanel=type
      return MiniReact.createElement(type,props,...children)
    },
    useState: MiniReact.useState,
    useEffect: MiniReact.useEffect,
    useCallback: MiniReact.useCallback,
    useRef: MiniReact.useRef,
  }
})

let dicts = {}
const slots = []
const ctx = {
  locale: {
    bind: () => (key, args) => {
      let text = dicts.zh?.[key] ?? key
      if (args !== undefined) {
        for (const [name, value] of Object.entries(args)) text = text.replace(`{${name}}`, String(value))
      }
      return text
    },
    register: (ns, d) => { dicts = d },
  },
  effect: (fn) => fn(),
  sidebarRightTabs: { register: () => () => {} },
  slots: {
    inject: (name, register) => register(),
    register: (options, component) => { slots.push({ options, component }); return () => {} },
  },
}
exports.apply(ctx)
const t = ctx.locale.bind('lianxiPanel')
const SettingsBody = slots.find((s) => s.options.key.endsWith('#settings')).component

// ---------- 记录写请求 ----------
const writes = []
let currentConfig = {
  engineEnabled: true,
  museEnabled: true,
  speakEnabled: true,
  sleepEnabled: true,
  feelEnabled: true,
  stateInjectEnabled: true,
  selfEvolutionEnabled: false,
  quietStart: '22:00',
  quietEnd: '07:00',
  speakStart: '12:00',
  speakEnd: '19:00',
  deepTidyHour: 4,
  dailyLimit: 30,
  writeGate: 'warn',
  reviewEnabled: true,
  auditEnabled: true,
  encryptionEnabled: true,
}
let secret = { configured: false, masked: null }

globalThis.fetch = async (url, init) => {
  const path = String(url).replace('/api/lianxi', '')
  const method = init?.method ?? 'GET'
  if (path === '/config' && method === 'GET') {
    return { json: async () => ({ ok: true, config: currentConfig, secret }) }
  }
  if (path === '/config' && method === 'POST') {
    const patch = JSON.parse(init.body).patch
    writes.push(patch)
    currentConfig = { ...currentConfig, ...patch }
    return { json: async () => ({ ok: true, config: currentConfig }) }
  }
  if (path === '/secret' && method === 'POST') {
    const value = JSON.parse(init.body).value
    secret = { configured: true, masked: `${value.slice(0, 3)}${'*'.repeat(8)}${value.slice(-2)}` }
    return { json: async () => ({ ok: true, secret }) }
  }
  return { json: async () => ({ ok: false, reason: 'unexpected' }) }
}

// ---------- 工具 ----------

/** 让挂起的 promise 落地。 */
async function flush() {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 2))
}

/**
 * 在树里找节点。
 * @param {any} node - 根节点。
 * @param {(node: any) => boolean} predicate - 匹配条件。
 * @returns {any} 找到的节点。
 */
function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findNode(child, predicate)
      if (found !== null) return found
    }
    return null
  }
  if (predicate(node)) return node
  for (const child of node.children ?? []) {
    const found = findNode(child, predicate)
    if (found !== null) return found
  }
  return null
}

/**
 * 按 aria-label 找开关。
 * @param {any} tree - 元素树。
 * @param {string} label - 开关的 aria-label。
 * @returns {any} 开关节点。
 */
function findSwitch(tree, label) {
  return findNode(tree, (n) => n.props?.role === 'switch' && n.props?.['aria-label'] === label)
}

/**
 * 渲染设置面板并等数据落地，返回元素树。
 * @returns {Promise<any>} 元素树。
 */
async function getTree() {
  for (let i = 0; i < 30; i++) {
    const tree = MiniReact.renderToTree(SettingsBody, { t })
    const html = MiniReact.renderToMarkup(SettingsBody, { t })
    if (!html.includes('loading')) return tree
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return MiniReact.renderToTree(SettingsBody, { t })
}

/**
 * 渲染设置面板并等数据落地，返回 HTML。
 * @returns {Promise<string>} HTML。
 */
async function getHtml() {
  for (let i = 0; i < 30; i++) {
    const html = MiniReact.renderToMarkup(SettingsBody, { t })
    if (!html.includes('loading')) return html
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return MiniReact.renderToMarkup(SettingsBody, { t })
}

// ---------- [1] 普通开关：直接写 ----------
console.log('\n[1] 普通开关')
writes.length = 0
const html0 = await getHtml()
check('初始没有确认框', !html0.includes('data-lianxi-dialog="confirm"'))

const tree = await getTree()
const museSwitch = findSwitch(tree, '内循环（自主醒来）')
check('找到内循环开关', museSwitch !== null)
museSwitch.props.onClick()
await flush()
check('普通开关直接写了', writes.length === 1 && writes[0].museEnabled === false, JSON.stringify(writes))
check('普通开关不碰危险字段', !writes.some((p) => 'selfEvolutionEnabled' in p))

writes.length = 0
const overlap = findSwitch(await getTree(), '独立私聊并行判读')
check('并行判读在未授权时关闭', overlap?.props['aria-checked'] === false)
check('并行判读保留收费提醒', (await getHtml()).includes('已发出的请求即使取消也可能计费'))
overlap.props.onClick()
await flush()
check('开启仅改变并行设置', JSON.stringify(writes) === JSON.stringify([{parallelJudgeEnabled:true}]))
findSwitch(await getTree(), '独立私聊并行判读').props.onClick()
await flush()
check('可以关闭并行判读', writes[1]?.parallelJudgeEnabled === false)

// ---------- [2] 持续进化：必须二次确认 ----------
console.log('\n[2] 持续进化二次确认')
writes.length = 0
currentConfig.selfEvolutionEnabled = false

const tree2 = await getTree()
const evoSwitch = findSwitch(tree2, '持续进化')
check('找到持续进化开关', evoSwitch !== null)
evoSwitch.props.onClick()
await flush()
check('点开后没有立刻写', writes.length === 0, `写了 ${JSON.stringify(writes)}`)

const html2 = await getHtml()
check('弹出了确认框', html2.includes('data-lianxi-dialog="confirm"'), html2.slice(0, 300))
check('确认框标题正确', html2.includes('开启持续进化？'))
check('确认框说明只允许限定参数建议且需人工审批', html2.includes('指定参数') && html2.includes('人工审批') && html2.includes('不会自动修改代码'),
  html2.match(/lx-dialog-body[^>]*>([^<]*)/)?.[1])

// 点取消
const tree3 = await getTree()
const cancelButton = findNode(tree3, (n) => n.props?.['data-lianxi-confirm'] === 'cancel')
check('找到取消按钮', cancelButton !== null)
cancelButton.props.onClick()
await flush()
check('取消后没有写', writes.length === 0, JSON.stringify(writes))
const htmlAfterCancel = await getHtml()
check('取消后确认框关了', !htmlAfterCancel.includes('data-lianxi-dialog="confirm"'))

// 再点开，然后确认
const tree4 = await getTree()
findSwitch(tree4, '持续进化').props.onClick()
await flush()
const tree5 = await getTree()
const acceptButton = findNode(tree5, (n) => n.props?.['data-lianxi-confirm'] === 'accept')
check('找到确认按钮', acceptButton !== null)
acceptButton.props.onClick()
await flush()
check('确认后才写', writes.length === 1 && writes[0].selfEvolutionEnabled === true, JSON.stringify(writes))

// ---------- [3] 治理开关 ----------
console.log('\n[3] 治理开关')
writes.length = 0
currentConfig.reviewEnabled = true
currentConfig.auditEnabled = true

const tree6 = await getTree()
findSwitch(tree6, '审批裁决').props.onClick()
await flush()
check('关审批裁决没有立刻写', writes.length === 0, JSON.stringify(writes))
const html3 = await getHtml()
check('关审批裁决弹了确认框', html3.includes('data-lianxi-dialog="confirm"'))
check('审批裁决警告文案正确', html3.includes('不再经过复核'),
  html3.match(/lx-dialog-body[^>]*>([^<]*)/)?.[1])

// 关掉审计链：同样要确认
writes.length = 0
const tree7 = await getTree()
findSwitch(tree7, '审计链').props.onClick()
await flush()
check('关审计链没有立刻写', writes.length === 0, JSON.stringify(writes))
const html4 = await getHtml()
check('关审计链弹了确认框', html4.includes('data-lianxi-dialog="confirm"'))
check('审计链警告文案正确', html4.includes('无法回溯'),
  html4.match(/lx-dialog-body[^>]*>([^<]*)/)?.[1])

// 「开启」治理开关不需要确认
writes.length = 0
currentConfig.reviewEnabled = false
const tree8 = await getTree()
findSwitch(tree8, '审批裁决').props.onClick()
await flush()
check('开审批裁决直接写', writes.length === 1 && writes[0].reviewEnabled === true, JSON.stringify(writes))

// 加密开关不是治理闸：关掉不用确认
writes.length = 0
const tree9 = await getTree()
findSwitch(tree9, '加密').props.onClick()
await flush()
check('关加密不用确认', writes.length === 1 && writes[0].encryptionEnabled === false, JSON.stringify(writes))

// ---------- [4] 密钥 ----------
console.log('\n[4] 密钥')
const tree10 = await getTree()
const secretInput = findNode(tree10, (n) => n.props?.['data-lianxi-secret-input'] === true)
check('找到密钥输入框', secretInput !== null)
secretInput.props.onChange({ target: { value: 'sk-live-0123456789abcdef' } })
await flush()

const tree11 = await getTree()
const submit = findNode(tree11, (n) => n.props?.['data-lianxi-secret-submit'] === true)
check('找到保存按钮', submit !== null)
check('有值时按钮可点', submit.props.disabled === false)
submit.props.onClick()
await flush()
check('密钥已配置', secret.configured === true)
check('掩码不是明文', secret.masked !== 'sk-live-0123456789abcdef', secret.masked)
check('掩码不含原文', !secret.masked.includes('0123456789'), secret.masked)

// 空值时按钮禁用
const tree12 = await getTree()
const submitEmpty = findNode(tree12, (n) => n.props?.['data-lianxi-secret-submit'] === true)
check('空值时按钮禁用', submitEmpty.props.disabled === true)

// ---------- [5] 数字输入 ----------
console.log('\n[5] 数字输入')
writes.length = 0
const tree13 = await getTree()
const limitInput = findNode(tree13, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '每日调用上限')
check('找到每日上限输入框', limitInput !== null)
check('输入框显示 30', limitInput.props.value === '30', limitInput.props.value)
limitInput.props.onChange({ target: { value: '50' } })
await flush()
const tree14 = await getTree()
const limitInput2 = findNode(tree14, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '每日调用上限')
limitInput2.props.onBlur()
await flush()
check('失焦提交了新值', writes.length === 1 && writes[0].dailyLimit === 50, JSON.stringify(writes))

// 其他设置仍保留原值
const tree15 = await getTree()
const tidyInput = findNode(tree15, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '深度整理时刻')
check('深度整理时刻没被带跑', tidyInput.props.value === '4', tidyInput.props.value)

// 预算上限越界时保留输入，不能用邻近值代替用户提交
writes.length = 0
const tree16 = await getTree()
const limitInput3 = findNode(tree16, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '每日调用上限')
limitInput3.props.onChange({ target: { value: '9999' } })
await flush()
const tree17 = await getTree()
findNode(tree17, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '每日调用上限').props.onBlur()
await flush()
check('越界上限不提交，提示允许范围', !writes.length && (await getHtml()).includes('1–999'), JSON.stringify(writes))
const acceptedLimit = findNode(await getTree(), n => n.props?.['aria-label'] === '每日调用上限')
check('保留越界的原始输入供修改', acceptedLimit.props.value === '9999' && acceptedLimit.props['aria-invalid'] === true)
acceptedLimit.props.onChange({ target:{ value:'999' } })
findNode(await getTree(), n => n.props?.['aria-label'] === '每日调用上限').props.onBlur()
await flush()
check('明确填写 999 后只保存一次', writes.length === 1 && writes[0].dailyLimit === 999, JSON.stringify(writes))

// 时段同时校验，只提交发生变化的值。旧配置中的一位小时应可见。
writes.length = 0
MiniReact.unmountAll()
currentConfig = { ...currentConfig, quietEnd:'7:00', timezone:'Asia/Shanghai' }
const hours = async () => findNode(await getTree(), n => n.props?.['data-lianxi-windows'])
const time = (form, key) => findNode(form, n => n.props?.name === key)
const editTime = async (key, value) => time(await hours(), key).props.onChange({ target: { value } })
const saveHours = async () => (await hours()).props.onSubmit({ preventDefault() {} })
const originalHours = await hours()
check('旧配置小时补零且标明引擎时区', time(originalHours, 'quietEnd').props.value === '07:00' && (await getHtml()).includes('Asia/Shanghai'))
for (const bad of ['', '24:00', '09:65', '7:03', 'bad']) {
  await editTime('quietStart', bad)
  await saveHours()
  const form = await hours()
  check('拦截非法时间 '+JSON.stringify(bad), !writes.length && time(form,'quietStart').props['aria-invalid']
    && findNode(form,n=>n.props?.type === 'submit').props.disabled)
}
await editTime('quietStart','23:45')
await editTime('speakStart','19:30')
await editTime('speakEnd','01:15')
check('编辑中不会提交半个时段', !writes.length)
const online = globalThis.fetch
globalThis.fetch = async (...args) => args[1]?.method === 'POST' ? { json:async()=>({ok:false,reason:'save-failed'}) } : online(...args)
await saveHours()
check('保存失败仍可编辑再试', time(await hours(), 'quietStart').props.value === '23:45' && (await getHtml()).includes('已保留修改'))
globalThis.fetch = online
await saveHours()
await flush()
check('保存时段只发送变化字段，未碰其它配置', writes.length===1
  && JSON.stringify(writes[0])===JSON.stringify({quietStart:'23:45', speakStart:'19:30', speakEnd:'01:15'})
  && currentConfig.quietEnd==='7:00' && currentConfig.deepTidyHour===4)
await saveHours()
check('无更改不重复提交', writes.length===1)
await editTime('quietStart','07:00')
await editTime('speakEnd','19:30')
const empty = await getHtml()
check('起止相同显示两种不同空时段语义', empty.includes('不设免打扰') && empty.includes('全天不主动联系'))
findNode(await hours(), n=>n.props?.type === 'button').props.onClick()
check('撤销恢复当前配置且不写入', time(await hours(),'quietStart').props.value==='23:45' && writes.length===1)
MiniReact.unmountAll()

// 真实设置组件 + 纯合成审批接口。这里不注册或访问任何在线服务。
const pendingItem = { pid:'P1', key:'memoryLimit', before:5, after:3, at:1 }
const activeItem = { pid:'P2', key:'excerptChars', before:120, after:90, at:2 }
let reviewState = {
  enabled:true, revision:5, settings:{ memoryLimit:5, excerptChars:90 },
  pending:[], active:[activeItem], canPropose:true,
}
let evolutionError = null, reads = 0
const proposals = []
const skills=[]
let skillReads=0
const fixtureSkill={id:'fixture',state:'candidate',revision:0,category:'concise-reply',evidenceCount:3}
globalThis.fetch = async (url, init = {}) => {
  if (String(url)==='/api/lianxi/skill-evolution') {
    if (init.method==='POST') skills.push(JSON.parse(init.body))
    else skillReads++
    return {ok:true,json:async()=>({ok:true,state:{enabled:true,items:[structuredClone(fixtureSkill)]}})}
  }
  if (String(url) !== '/api/lianxi/evolution') return online(url, init)
  if (init.method === 'POST') proposals.push(JSON.parse(init.body))
  else reads++
  const result = evolutionError || {ok:true, state:structuredClone(reviewState)}
  return { json: async () => result }
}
const reviewCard = async () => findNode(await getTree(), n => n.props?.['data-lianxi-group']==='evolution')
const action = async name => findNode(await reviewCard(), n => n.props?.['data-lianxi-evolution-action']===name)
const press = async name => { (await action(name)).props.onClick(); await flush() }
const chooseDecision = async decision => {
  findNode(await reviewCard(),n=>n.props?.['data-lianxi-confirm']===decision).props.onClick()
  await flush()
}
const openSetting = async id => {
  const link = findNode(await getTree(), n=>n.props?.['data-lianxi-setting-link']===id)
  link.props.onClick()
  await getTree()
  await flush()
  const editor = findNode(await getTree(), n=>n.props?.['data-lianxi-editor']===id)
  check('当前设置详情为 '+id,!!editor)
}
const openReview = () => openSetting('evolution')
const proposeForm = async () => findNode(await reviewCard(), n=>n.type==='form')
const typeNumber = async value => findNode(await proposeForm(),n=>n.type==='input').props.onChange({target:{value}})
const propose = async () => { (await proposeForm()).props.onSubmit({preventDefault(){}}); await flush() }
const exactPost = expected => JSON.stringify(proposals.at(-1)) === JSON.stringify(expected)
currentConfig = { ...currentConfig, reviewEnabled:true, auditEnabled:true, selfEvolutionEnabled:true }
await getTree()
check('未进入治理页不请求审批数据', reads===0)
await openSetting('governance')
check('只改权限开关不读取审批或技能草案',reads===0 && skillReads===0)
await openReview()
check('进入治理页仅拉取一次独立审批数据', reads===1 && (await getHtml()).includes('当前最多引用 5 条记忆'))
const skillCard=async()=>findNode(await getTree(),n=>n.props?.['data-lianxi-group']==='skill-evolution')
const clickSkill=async action=>{
  const btn=findNode(await skillCard(),n=>n.props?.['data-lianxi-skill-action']===action)
  if (btn) {btn.props.onClick();await flush()}
  return !!btn
}
await openSetting('skill-evolution')
check('兼容治理栏不自行读取草案',skillReads===0)
check('治理页可主动查看技能候选',await clickSkill('refresh'))
Object.assign(fixtureSkill,{revision:1,state:'drafted',markdown:'---\nname: example\n---\n合成草案'})
check('从候选起草且按纯文本显示',await clickSkill('draft') && (await getHtml()).includes('合成草案'))
Object.assign(fixtureSkill,{revision:2,state:'evaluated',currentScore:1,draftScore:2,checks:[
  {name:'简明',current:false,draft:true},{name:'边界',current:true,draft:true},
]})
check('回测显示同题成绩',await clickSkill('evaluate') && (await getHtml()).includes('2/2'))
check('采纳先确认，不提前导出',await clickSkill('approve') && skills.length===2)
const acceptSkill=findNode(await skillCard(),n=>n.props?.['data-lianxi-confirm']==='accept')
Object.assign(fixtureSkill,{state:'approved',revision:3,slug:'fixture'})
if (acceptSkill) {acceptSkill.props.onClick();await flush()}
check('采纳仅传动作、标识、修订号和确认',skills.at(-1)?.confirmed===true &&
  skills.at(-1)?.action==='approve' && skills.at(-1).revision===2 && Object.keys(skills.at(-1)).length===4)
check('仅导出草案且显示可撤回入口', (await getHtml()).includes('skill-drafts/fixture/SKILL.md') && await clickSkill('rollback'))
const cancelSkill=findNode(await skillCard(),n=>n.props?.['data-lianxi-confirm']==='cancel')
if (cancelSkill) {cancelSkill.props.onClick();await flush()}
await openReview()
check('从旧设置内的技能页返回时重新核实审批状态',reads===2)
for (const bad of ['', '0', '6', '3.5', '5']) {
  await typeNumber(bad)
  await propose()
  check('无效或未变化的记忆条数不提交 '+bad, !proposals.length && (await action('propose')).props.disabled)
}
await typeNumber('3')
check('提交前预览条数变化', (await getHtml()).includes('记忆条数 5 → 3'))
reviewState = { ...reviewState, revision:6, pending:[pendingItem], canPropose:false }
await propose()
check('建议只发送参数和修订号', exactPost({action:'propose',key:'memoryLimit',value:3,revision:5}) && !await proposeForm())
await press('approve')
check('批准必须先显示差异确认，不能提前发请求', proposals.length===1 && (await getHtml()).includes('批准此项修改？'))
await chooseDecision('cancel')
check('取消不会批准', proposals.length===1)
await press('approve')
reviewState = { ...reviewState, revision:7, pending:[], active:[pendingItem], settings:{ memoryLimit:3, excerptChars:90 } }
await chooseDecision('accept')
check('批准只发 pid 和当前修订号', exactPost({action:'approve',pid:'P1',revision:6}))
await press('rollback')
check('回退确认清楚显示反向差异', proposals.length===2 && (await getHtml()).includes('记忆条数 3 → 5'))
evolutionError = {ok:false, reason:'stale', message:'PRIVATE'}
await chooseDecision('accept')
check('回退带修订号且过期后提示刷新', exactPost({action:'rollback',pid:'P1',revision:7})
  && (await getHtml()).includes('请刷新并核对') && !(await getHtml()).includes('PRIVATE'))
evolutionError = null
reviewState = { ...reviewState, revision:8, enabled:false, pending:[pendingItem], active:[activeItem] }
await press('refresh')
check('关闭时禁止提案与批准，拒绝及回退可用', !await proposeForm() && (await action('approve')).props.disabled
  && !(await action('reject')).props.disabled && !(await action('rollback')).props.disabled)
reviewState = { ...reviewState, revision:9, pending:[] }
await press('reject')
check('关闭时可拒绝待定建议', exactPost({action:'reject',pid:'P1',revision:8}))
await press('rollback')
reviewState = { ...reviewState, revision:10, active:[], settings:{memoryLimit:3,excerptChars:120} }
await chooseDecision('accept')
check('关闭时仍可回退', exactPost({action:'rollback',pid:'P2',revision:9}))
reviewState = { ...reviewState, revision:11, enabled:true, canPropose:true }
await press('refresh')
findNode(await proposeForm(),n=>n.type==='select').props.onChange({target:{value:'excerptChars'}})
await typeNumber('59')
check('摘录字数下界', (await action('propose')).props.disabled)
await typeNumber('121')
check('摘录字数上界', (await action('propose')).props.disabled)
await typeNumber('60')
await propose()
check('最少 60 字的建议可提交', exactPost({action:'propose',key:'excerptChars',value:60,revision:11}))
reviewState = { ...reviewState, revision:12, pending:[{...pendingItem,expired:true}] }
await press('refresh')
check('过期建议禁止批准，但可以拒绝后重提', (await action('approve')).props.disabled
  && !(await action('reject')).props.disabled && (await getHtml()).includes('已过期'))
evolutionError = {ok:false, reason:'expired'}
await press('refresh')
check('处理期间过期时提示刷新', (await getHtml()).includes('建议已过期'))
evolutionError = null
for (const key of ['reviewEnabled','auditEnabled']) {
  MiniReact.unmountAll()
  currentConfig = { ...currentConfig, reviewEnabled:true, auditEnabled:true, [key]:false }
  reviewState = { ...reviewState, pending:[pendingItem] }
  await openReview()
  check(key+' 关闭时不允许批准', (await action('approve')).props.disabled && !(await action('reject')).props.disabled)
}
for (const reason of ['unsupported','forbidden','unexpected']) {
  evolutionError = {ok:false, reason, message:'PRIVATE'}
  await press('refresh')
  const body = await getHtml()
  check(reason+' 仅影响审批卡并允许刷新', body.includes('data-lianxi-evolution-error=') && !body.includes('PRIVATE')
    && body.includes('data-lianxi-group="features"') && !!await action('refresh'))
}
MiniReact.unmountAll()
globalThis.fetch = online

// 单独挂载刚才在右栏用过的真实技能组件。所有接口均由内存夹具接收。
{
  polls=new Map()
  const calls=[], changes=[], urls=[]
  const props={t,active:true,standalone:true,pending:false,
    config:{selfEvolutionEnabled:false,reviewEnabled:true,auditEnabled:true,skillAutoAdoptEnabled:false,
      skillModelReviewEnabled:false,skillDailyLimit:30},
    toggle:(key,value)=>changes.push([key,value]),apply:patch=>changes.push(patch)}
  const tree=()=>MiniReact.renderToTree(SkillPanel,props)
  const html=()=>MiniReact.renderToMarkup(SkillPanel,props)
  const pick=(attr,value)=>findNode(tree(),n=>n.props?.['data-lianxi-'+attr]===value)
  const action=key=>pick('skill-action',key)
  const press=async node=>{if (!node || node.props.disabled) throw Error('技能按钮不可用');node.props.onClick();await flush();return tree()}
  const refresh=()=>press(action('refresh'))
  const state={enabled:false,items:[],progress:[]}
  let delayed, fault
  globalThis.fetch=async (url,init)=>{
    const base='/api/lianxi/skill-evolution'
    if (![base,base+'?page=2',base+'?progressPage=2',base+'?page=2&progressPage=2'].includes(url) || init.mode!=='same-origin' || init.redirect!=='error') throw Error('技能页面只允许同源端点')
    urls.push(url)
    calls.push(init.method==='POST'?JSON.parse(init.body):init.method)
    if (delayed) return delayed(init)
    if (fault) return Response.json({ok:false,reason:fault,message:'PRIVATE'},{status:409})
    return Response.json({ok:true,state})
  }
  tree()
  check('独立页进入即读且有加载提示',calls.join()==='GET' && html().includes('正在更新'))
  await flush()
  check('未开启时有说明和六类纠正引导',html().includes('如何教鲢汐') && html().includes('先听我说完') && html().includes('先核实再告诉我'))
  await press(pick('skill-enable','selfEvolutionEnabled'))
  check('授权先交给设置页确认，不在技能接口代写',JSON.stringify(changes)==='[["selfEvolutionEnabled",true]]' && calls.length===1)
  props.config.selfEvolutionEnabled=true
  state.enabled=true
  state.progress=[{scope:'窗 A7',category:'listen-first',count:2,required:3,lastAt:1700000000000}]
  tree();await flush()
  check('进度按原窗显示，刷新不会重复提交',html().includes('2 / 3') && html().includes('窗 A7') && calls.length===2)
  await refresh()
  check('用户主动刷新后有明确回执',calls.length===3 && html().includes('已刷新技能记录'))
  await press(findSwitch(tree(),'允许模型复盘'))
  check('模型权限与自主采纳分开，开启前明确费用',changes.at(-1)[0]==='skillModelReviewEnabled' && html().includes('可能收费'))
  const row={id:'R',category:'one-step',revision:4,state:'evaluated',version:2,previousVersion:1,latest:true,level:2,
    scope:'窗 B8',evidenceCount:3,evidence:[{at:1700000000000}],usage:{applied:4,corrected:2},
    method:'每次一个动作',previousMethod:'分列步骤',links:[{category:'confirm-scope',decision:'keep',reason:'兼容'}],
    canActivate:true,currentScore:1,draftScore:2,checks:[
      {name:'保持顺序',input:'示例问题',before:'原始示例',after:'改后示例',current:false,draft:true},
      {name:'普通闲聊',input:'晚上好',before:'',after:'',current:true,draft:true}]}
  state.items=[row]
  await refresh()
  await press(pick('skill-view','pending'))
  check('提供来源、版本、作用、关联及合成例句逐项对照',
    ['窗 B8','第 2 版','第 1 版','每次一个动作','分列步骤','已提供提示 4 次','兼容','原始示例','改后示例','不加提示'].every(x=>html().includes(x)))
  await press(action('activate'))
  const approval=pick('confirm','accept')
  check('未开启自动采纳也可明确启用，确认前未写',calls.every(v=>v==='GET') && html().includes('不导出文件'))
  Object.assign(row,{state:'approved',active:true,adoptedBy:'owner',exported:false,revision:5,canActivate:false,canRollback:true})
  await press(approval)
  approval.props.onClick()
  check('启用只发一次，已启用规则不冒充导出',
    JSON.stringify(calls.at(-1))==='{"action":"activate","id":"R","revision":4,"confirmed":true}'
    && calls.filter(v=>v.action==='activate').length===1 && html().includes('原私聊生效中') && !html().includes('skill-drafts/'))
  await press(action('rollback'))
  const stale=pick('confirm','accept')
  props.config.selfEvolutionEnabled=false
  state.enabled=false
  row.active=false
  tree();await flush()
  stale.props.onClick()
  await press(pick('skill-view','history'))
  check('关闭后旧确认失效，仍能重新撤回',!calls.some(v=>v.action==='rollback') && !action('rollback').props.disabled)
  props.config.selfEvolutionEnabled=true
  state.enabled=true
  state.quota={limit:30,used:30,remaining:0}
  Object.assign(row,{exported:true,slug:'fixture',canActivate:true})
  tree();await flush()
  await press(pick('skill-view','history'))
  check('仅导出不能标为已采纳',html().includes('已导出') && html().includes('未启用') && !html().includes('已采纳'))
  check('已导出项目启用时不重复扣次数',!action('activate').props.disabled && html().includes('skill-drafts/fixture/SKILL.md'))
  await press(action('activate'))
  check('启用已导出项先说明保留导出文件',html().includes('已有的导出保持不变'))
  await press(pick('confirm','cancel'))
  Object.assign(row,{exported:false,canActivate:true,state:'evaluated'})
  await refresh()
  await press(pick('skill-view','pending'))
  check('次数已用完，新的采纳和启用被禁用，拒绝仍可用',action('activate').props.disabled && action('approve').props.disabled && !action('reject').props.disabled)
  state.quota={limit:30,used:3,remaining:27}
  props.config.skillModelReviewEnabled=true
  Object.assign(row,{modelReview:{status:'held',reason:'PRIVATE'},state:'evaluated',active:false,canRetry:true,blocker:'model'})
  tree();await flush()
  check('模型短码不直接输出，暂缓时不可导出',html().includes('结果需要核对') && !html().includes('PRIVATE') && action('approve').props.disabled)
  props.config.skillAutoAdoptEnabled=true
  row.canRelearn=true
  row.relearnCount=2
  row.modelReview={status:'held',reason:'unchanged'}
  await refresh()
  check('没有选出新做法时不虚构成绩，展示三条新纠正的条件',
    html().includes('未进入同题回测') && html().includes('有效新纠正 2 / 3') && !html().includes('原答 0'))
  row.modelReview={status:'held',reason:'expired'}
  row.canRetry=false
  await refresh()
  check('跨日接替稿失效时不允许重发旧片段，仍说明新证据进度',
    html().includes('临时片段已失效') && html().includes('有效新纠正 2 / 3') && !action('retry'))
  row.canRetry=true
  row.modelReview={status:'held',reason:'regression',currentScore:2,draftScore:2,total:3,
    checks:['明确需要','本轮例外','保留原话'].map((name,i)=>({name,current:i!==1,draft:i!==1}))}
  await refresh()
  check('旧版持平未满分时按逐题结果解释',html().includes('没有退步') && !html().includes('新稿有失分'))
  row.modelReview.checks[0].draft=false
  row.modelReview.checks[1].draft=true
  await refresh()
  check('总分持平也显示原来答对的题失分',html().includes('新稿有失分') && !html().includes('没有退步'))
  state.items.push({...row,id:'HELD',state:'rejected',replacedBy:3,canRelearn:false,canRetry:false,latest:false})
  await refresh()
  await press(pick('skill-view','history'))
  check('历史稿明确接替版次并保留成绩，不标成人工拒绝',html().includes('已由第 3 版接替') &&
    html().includes('原答 2') && !html().includes('已拒绝') && !action('retry'))
  state.items.pop()
  await press(pick('skill-view','pending'))
  props.config.skillAutoAdoptEnabled=false
  row.canRelearn=false
  row.modelReview={status:'held',reason:'unchanged',currentScore:1,draftScore:3,total:3}
  await refresh()
  check('本地指标提高但盲评未确认时解释暂缓，仍禁止采纳',
    html().includes('盲评没能确认') && action('approve').props.disabled)
  await press(action('retry'))
  check('再次请求复盘前提示费用且未发出',html().includes('可能产生费用') && !calls.some(v=>v.action==='retry'))
  row.modelReview={status:'running'}
  row.canRetry=false
  await press(pick('confirm','accept'))
  check('复盘仅提交一次已确认的动作',calls.at(-1).action==='retry' && calls.at(-1).confirmed===true)
  const beforePoll=calls.length
  for (let n=0;n<7 && polls.size;n++) {
    const [id,run]=polls.entries().next().value
    polls.delete(id)
    run()
    tree();await flush();tree()
  }
  check('自动复查最多五次，只有读取，无隐式重试',calls.length===beforePoll+5 && calls.slice(beforePoll).every(call=>call==='GET')
    && polls.size===0 && html().includes('稍后可手动刷新'))
  check('单页不显示多余翻页入口',!pick('skill-page','next'))
  state.pagination={page:1,pages:2,total:101}
  state.items=[{...row,modelReview:null}]
  await refresh()
  check('多页时列出总数和翻页入口',html().includes('101 条') && pick('skill-page','prev').props.disabled)
  const old={...row,scope:'窗 C9',id:'OLD',revision:17,state:'approved',active:true,adoptedBy:'engine',modelReview:null,
    blocker:null,canActivate:false,canRollback:true}
  state.items=[old]
  state.pagination.page=2
  await press(pick('skill-page','next'))
  check('请求第二页，不用第一页条数冒充全部',urls.at(-1).endsWith('?page=2') &&
    calls.at(-1)==='GET' && pick('skill-page','next').props.disabled && !html().includes('窗 B8'))
  await press(pick('skill-view','active'))
  await refresh()
  check('翻页后刷新保留当前位置和原窗',html().includes('窗 C9') && urls.at(-1).endsWith('?page=2'))
  await press(action('rollback'))
  check('翻页不能跳过撤回确认',pick('skill-page','prev').props.disabled && !calls.some(v=>v.action==='rollback'))
  Object.assign(old,{state:'rolled_back',active:false,canRollback:false})
  await press(pick('confirm','accept'))
  check('只撤回所选页的原版本',urls.at(-1).endsWith('?page=2') &&
    JSON.stringify(calls.at(-1))==='{"action":"rollback","id":"OLD","revision":17,"confirmed":true}')
  state.pagination.page=1
  state.items=[row]
  await press(pick('skill-page','prev'))
  check('回第一页沿用原路由并切到有记录的分类',urls.at(-1)==='/api/lianxi/skill-evolution' && calls.at(-1)==='GET'
    && html().includes('窗 B8') && pick('skill-view','pending').props['aria-pressed']===true)
  state.progressPagination={page:1,pages:2,total:81}
  state.progress=Array.from({length:80},(_,i)=>({scope:'进度窗 '+i,category:'listen-first',count:2,required:3}))
  await refresh()
  await press(pick('skill-view','progress'))
  check('收集中单独显示全量组数',html().includes('81 组') && html().includes('进度窗 79'))
  state.progressPagination.page=2
  state.progress=[{scope:'早期进度',category:'listen-first',count:1,required:3}]
  await press(pick('skill-page','next'))
  check('学习进度第二页不切换提案页',urls.at(-1).endsWith('?progressPage=2') && calls.at(-1)==='GET'
    && html().includes('早期进度') && !html().includes('进度窗 79'))
  await press(pick('skill-view','pending'))
  check('返回提案保留提案第一页',pick('skill-page','prev').props.disabled && html().includes('窗 B8'))
  state.pagination.page=2
  state.items=[old]
  await press(pick('skill-page','next'))
  await press(pick('skill-view','progress'))
  await refresh()
  check('两类页码分别保留',urls.at(-1).endsWith('?page=2&progressPage=2') && html().includes('早期进度'))
  fault='forbidden'
  await refresh()
  check('失权后收回旧内容且不回显错误正文',html().includes('需要面板所有者权限') && !html().includes('窗 B8') && !html().includes('早期进度') && !html().includes('PRIVATE'))
  let release,signal
  delayed=init=>new Promise(resolve=>{release=resolve;signal=init.signal})
  await refresh()
  props.active=false
  tree()
  release(Response.json({ok:true,state}))
  await flush()
  check('离页取消读请求，不接受迟到内容',signal.aborted && !html().includes('窗 B8') && polls.size===0)
  MiniReact.unmountAll()
  polls=null
  globalThis.fetch=online
}

// 手写和鲢汐起草共用组件。这里独立验证表单、请求和二次确认，成绩只从服务端取得。
{
  const id='local-draft',scope='a'.repeat(64)
  const props={t,active:true,standalone:true,pending:false,toggle:()=>{},apply:()=>{},
    config:{selfEvolutionEnabled:true,reviewEnabled:true,auditEnabled:true,skillModelReviewEnabled:true,
      skillAutoAdoptEnabled:false,skillDailyLimit:30}}
  const render=()=>MiniReact.renderToTree(SkillPanel,props)
  const html=()=>MiniReact.renderToMarkup(SkillPanel,props)
  const pick=(name,value)=>findNode(render(),n=>n.props?.['data-lianxi-'+name]===value)
  const button=k=>pick('write',k)
  const change=(k,value)=>pick('write-field',k).props.onChange({target:{value}})
  const press=async n=>{if(!n || n.props.disabled)throw Error('草稿按钮不可用');n.props.onClick();await flush();render()}
  const calls=[]
  const state={enabled:true,quota:{used:0,limit:30,remaining:30},progress:[],items:[],
    authored:{items:[],modelReady:true,scopes:[{id:scope,label:'A1',lastAt:1700000000000,channel:'QQ'}]}}
  const checks=[{input:'收工啦',apply:true,current:false,draft:true},{input:'只谈行程',apply:false,current:true,draft:true}]
  globalThis.fetch=async(url,init)=>{
    if(init.mode!=='same-origin'||init.redirect!=='error'||init.cache!=='no-store')throw Error('跨域')
    if(init.method!=='POST')return Response.json({ok:true,state})
    if(url!=='/api/lianxi/skill-evolution?author=1')throw Error('作者操作必须使用独立入口')
    const body=JSON.parse(init.body)
    calls.push(body)
    const doc=state.authored.items[0]
    if(body.action==='save'){
      state.authored.items=[{id,scope,revision:1,validScope:true,version:0,draft:{value:body.value,by:'owner'},active:null,result:null}]
    }else if(body.action==='test'||body.action==='compare'){
      doc.revision++
      doc.canAdopt=body.action==='compare'
      doc.result=doc.canAdopt
        ? {mode:'model',checks:checks.map(c=>({...c,current:true})),currentScore:2,draftScore:2,passed:true,improved:false}
        : {mode:'local',checks,currentScore:1,draftScore:2,passed:true}
    }else if(body.action==='adopt'){
      doc.active={...doc.draft,version:1,adoptedBy:'owner'}
      Object.assign(doc,{enabled:true,version:1,draft:null,result:null,offers:0,revision:4})
    }
    return Response.json({ok:true,state,focus:id})
  }
  render();await flush()
  check('新建和模型起草在空列表均可用',!!button('new')&&!!button('ai'))
  await press(button('new'))
  change('scope',scope);change('title','收工小憩');change('triggers','下班了、收工啦')
  change('method','留出休息空间。');change('exceptions','只谈行程')
  await press(button('save'))
  check('保存只提交做法和所选私聊，不提交权限或分数',calls[0].value.triggers.join()==='下班了,收工啦'&&
    calls[0].scope===scope&&!('canAdopt'in calls[0])&&!('score'in calls[0]))
  // 服务端例题和模型授权足够时可以回测。
  state.authored.items[0].draft.value.cases=checks.map(c=>({input:c.input,apply:c.apply,check:'核对场景'}))
  await press(button('test'))
  check('本地通过只显示预检，不能采纳',!button('adopt')&&html().includes('预检通过'))
  props.config.skillAutoAdoptEnabled=true
  render();await flush()
  check('尚未盲评，可明确选择委托',!!button('delegate'))
  await press(button('compare'))
  check('同题回测确认前没有发送请求',calls.length===2 && html().includes('可能收费'))
  await press(pick('confirm','accept'))
  check('通过盲评后出现采纳按钮',calls[2].confirmed===true && calls[2].revision===2 && !!button('adopt'))
  check('持平时解释未自动采纳，只有明确回测才能重试',html().includes('没有明确改善') && !button('delegate') && !!button('compare'))
  await press(button('adopt'))
  await press(pick('confirm','accept'))
  check('手写稿显式采纳并提供后续修改、导出和撤回',calls[3].revision===3&&calls[3].confirmed===true&&
    !!button('revision')&&!!button('download')&&!!button('withdraw'))
  await press(button('redraft'))
  change('instruction','问候短一点')
  await press(button('generate'))
  await press(pick('confirm','cancel'))
  check('取消改写不会提交模型请求，保留输入',calls.length===4 && pick('write-field','instruction').props.value==='问候短一点')
  MiniReact.unmountAll()
  globalThis.fetch=online
}

// ---------- 收尾 ----------
console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
