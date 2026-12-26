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
const doc = {
  head: { appendChild: () => {} },
  createElement: (tag) => ({ tag, dataset: {}, textContent: '' }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
}
const w = { __ModuleLoader__: { load: (d) => { factory = d.factory } } }
new Function('window', 'document', readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))(w, doc)

const exports = factory((name) => {
  if (name !== 'react') throw new Error(`意外 require：${name}`)
  return {
    createElement: MiniReact.createElement,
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

// 另一个 NumberRow 没被这次输入带跑
const tree15 = await getTree()
const tidyInput = findNode(tree15, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '深度整理时刻')
check('深度整理时刻没被带跑', tidyInput.props.value === '4', tidyInput.props.value)

// 越界值被夹到范围内
writes.length = 0
const tree16 = await getTree()
const limitInput3 = findNode(tree16, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '每日调用上限')
limitInput3.props.onChange({ target: { value: '9999' } })
await flush()
const tree17 = await getTree()
findNode(tree17, (n) => n.props?.type === 'number' && n.props?.['aria-label'] === '每日调用上限').props.onBlur()
await flush()
check('越界值被夹到上限', writes.length === 1 && writes[0].dailyLimit === 999, JSON.stringify(writes))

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
const fixtureSkill={id:'fixture',state:'candidate',revision:0,category:'concise-reply',evidenceCount:3}
globalThis.fetch = async (url, init = {}) => {
  if (String(url)==='/api/lianxi/skill-evolution') {
    if (init.method==='POST') skills.push(JSON.parse(init.body))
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
const openReview = async () => {
  const tab = findNode(await getTree(),n=>n.props?.['data-lianxi-subtab']==='gov')
  tab.props.onClick()
  await getTree()
  await flush()
}
const proposeForm = async () => findNode(await reviewCard(), n=>n.type==='form')
const typeNumber = async value => findNode(await proposeForm(),n=>n.type==='input').props.onChange({target:{value}})
const propose = async () => { (await proposeForm()).props.onSubmit({preventDefault(){}}); await flush() }
const exactPost = expected => JSON.stringify(proposals.at(-1)) === JSON.stringify(expected)
currentConfig = { ...currentConfig, reviewEnabled:true, auditEnabled:true, selfEvolutionEnabled:true }
await getTree()
check('未进入治理页不请求审批数据', reads===0)
await openReview()
check('进入治理页仅拉取一次独立审批数据', reads===1 && (await getHtml()).includes('当前最多引用 5 条记忆'))
const skillCard=async()=>findNode(await getTree(),n=>n.props?.['data-lianxi-group']==='skill-evolution')
const clickSkill=async action=>{
  const btn=findNode(await skillCard(),n=>n.props?.['data-lianxi-skill-action']===action)
  if (btn) {btn.props.onClick();await flush()}
  return !!btn
}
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

// ---------- 收尾 ----------
console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
