// test/panel-retention.mjs
// 日志清理的面板：Host 取值校验、状态页展示、设置页写入。
// 前端 fetch → 真 Host 路由 → 真引擎，端到端。
// 跑法：node test/panel-retention.mjs [引擎目录]

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as MiniReact from './mini-react.mjs'
import { invokeJson, TEST_OWNER } from './mock-http.mjs'

const ENGINE_ROOT = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ok   ${name}`) } else { failed++; console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}
const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

// ---------- 真 Host + 真引擎 ----------
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-retention-panel-'))
const { apply } = await import(pathToFileURL(join(PANEL_ROOT, 'src/index.js')).href)
const routes = new Map()
await apply({
  logger: { warn: () => {} },
  effect: (fn) => fn(),
  webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
}, { engineRoot: ENGINE_ROOT, dataRoot })
async function call(path, init) {
  const route = routes.get(path)
  if (route === undefined) return { status: 404, body: { ok: false, reason: 'no-route' } }
  return invokeJson(route, new Request(`http://127.0.0.1${path}`, init), TEST_OWNER)
}
const post = (path, body) => call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const configNow = async () => (await call('/api/lianxi/config')).body.config

// ============ [1] Host：取值校验 ============
console.log('\n[1] Host：日志清理的取值校验')
let cfg = await configNow()
check('五层沉淀默认 30 天，可分别关闭归档和翻档',
  cfg.archiveEnabled === true && cfg.archiveRecallEnabled === true && cfg.archiveAfterDays === 30)
for (const value of [0,-1,30.1,3651,'30',null]) {
  check('拒绝非法归档期限 ' + value, (await post('/api/lianxi/config',{patch:{archiveAfterDays:value}})).status === 400)
}
const savedArchive = await post('/api/lianxi/config', {patch:{archiveAfterDays:90,archiveEnabled:false}})
check('修改归档后不改变按需翻档与清理开关', savedArchive.status === 200 &&
  savedArchive.body.config.archiveAfterDays === 90 && savedArchive.body.config.archiveEnabled === false &&
  savedArchive.body.config.archiveRecallEnabled === true && savedArchive.body.config.retentionEnabled === true)
await post('/api/lianxi/config',{patch:{archiveAfterDays:30,archiveEnabled:true}})
check('默认开启', cfg.retentionEnabled === true)
check('默认保留天数', JSON.stringify(cfg.retentionDays) === JSON.stringify({ events: 30, evidence: 30, review: 90, audit: 180, contextual: 90 }), JSON.stringify(cfg.retentionDays))

let r = await post('/api/lianxi/config', { patch: { retentionEnabled: false } })
check('关掉定期清理 → 200', r.status === 200 && r.body.config.retentionEnabled === false)
r = await post('/api/lianxi/config', { patch: { retentionEnabled: true, retentionDays: { events: 7, evidence: 0, review: 365, audit: 3650, contextual: 30 } } })
check('合法的保留天数（含 0 和 3650）→ 200 并写进去', r.status === 200 && r.body.config.retentionDays.evidence === 0 && r.body.config.retentionDays.audit === 3650, JSON.stringify(r.body).slice(0, 160))
const live = await call('/api/lianxi/status')
check('引擎立刻用上新设置（status.retention.days 变了）', live.body.status.retention.days.events === 7 && live.body.status.retention.days.evidence === 0, JSON.stringify(live.body.status.retention?.days))

for (const [name, bad] of [
  ['负数', { events: -1 }],
  ['超过 3650', { events: 3651 }],
  ['小数', { events: 1.5 }],
  ['字符串', { events: '30' }],
  ['null', { events: null }],
  ['NaN 写成 null', { audit: null }],
  ['未知类别', { snapshots: 5 }],
  ['原型污染式的键', { __proto__x: 5 }],
]) {
  const reply = await post('/api/lianxi/config', { patch: { retentionDays: bad } })
  check(`保留天数非法（${name}）→ 400`, reply.status === 400 && reply.body.reason === 'invalid-values', `${reply.status} ${JSON.stringify(reply.body).slice(0, 120)}`)
}
for (const [name, bad] of [['数组', [30]], ['字符串', '30'], ['null', null], ['数字', 30]]) {
  const reply = await post('/api/lianxi/config', { patch: { retentionDays: bad } })
  check(`保留天数不是对象（${name}）→ 400`, reply.status === 400, String(reply.status))
}
check('开关必须是布尔', (await post('/api/lianxi/config', { patch: { retentionEnabled: 'yes' } })).status === 400)
check('未知类别的提示里列出可选项', (await post('/api/lianxi/config', { patch: { retentionDays: { x: 1 } } })).body.message.includes('events'))
const before = (await configNow()).retentionDays
const mixed = await post('/api/lianxi/config', { patch: { retentionDays: { events: 99999 }, dailyLimit: 55 } })
check('一个非法值 → 整个 patch 不写（不半写）', mixed.status === 400 && (await configNow()).dailyLimit !== 55 && JSON.stringify((await configNow()).retentionDays) === JSON.stringify(before))
check('部分对象也合法（缺的类别由引擎回退默认）', (await post('/api/lianxi/config', { patch: { retentionDays: { events: 10 } } })).status === 200)
await post('/api/lianxi/config', { patch: { retentionDays: { events: 30, evidence: 30, review: 90, audit: 180, contextual: 90 } } })

const st = (await call('/api/lianxi/status')).body.status
check('所有者状态只有五层和事项计数', Object.keys(st.memoryTiers || {}).length === 5 &&
  Object.values(st.memoryTiers).every(Number.isSafeInteger) && Object.keys(st.affairs || {}).length === 4 &&
  Object.values(st.affairs).every(Number.isSafeInteger))
check('status 带 retention：开关/天数/次数/体积/快照', st.retention && 'enabled' in st.retention && 'days' in st.retention && 'counts' in st.retention && 'bytes' in st.retention && 'snapshots' in st.retention, JSON.stringify(Object.keys(st.retention || {})))
check('counts 覆盖 5 类', ['events', 'evidence', 'review', 'audit', 'contextual'].every((k) => typeof st.retention.counts[k] === 'number'))

// ============ [2] 前端 ============
let factory = null
const doc = { head: { appendChild: () => {} }, createElement: (tag) => ({ tag, dataset: {}, textContent: '' }), querySelector: () => null, addEventListener: () => {}, removeEventListener: () => {} }
new Function('window', 'document', readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8'))({ __ModuleLoader__: { load: (d) => { factory = d.factory } } }, doc)
const exportsClient = factory(() => ({ createElement: MiniReact.createElement, useState: MiniReact.useState, useEffect: MiniReact.useEffect, useCallback: MiniReact.useCallback, useRef: MiniReact.useRef }))
let dicts = {}
const slots = []
exportsClient.apply({
  locale: { bind: () => (key, args) => { let x = dicts.zh?.[key] ?? key; if (args !== undefined) for (const [n, v] of Object.entries(args)) x = x.replace(`{${n}}`, String(v)); return x }, register: (ns, d) => { dicts = d } },
  effect: (fn) => fn(),
  sidebarRightTabs: { register: () => () => {} },
  slots: { inject: (name, register) => register(), register: (options, component) => { slots.push({ options, component }); return () => {} } },
})
const t = (key, args) => { let x = dicts.zh?.[key] ?? key; if (args !== undefined) for (const [n, v] of Object.entries(args)) x = x.replace(`{${n}}`, String(v)); return x }
const StatusBody = slots.find((s) => s.options.key.endsWith('#status')).component
const SettingsBody = slots.find((s) => s.options.key.endsWith('#settings')).component
globalThis.fetch = async (url, init) => {
  const route = routes.get(String(url))
  if (!route) return { json: async () => ({ ok: false, reason: 'no-route' }) }
  const { body } = await invokeJson(route, new Request(`http://127.0.0.1${url}`, init), TEST_OWNER)
  return { json: async () => body }
}
class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.handlers = new Map(); this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(type, fn) { if (!this.handlers.has(type)) this.handlers.set(type, new Set()); this.handlers.get(type).add(fn) }
  fire(type, payload) { for (const fn of this.handlers.get(type) ?? []) fn(payload) }
  close() { this.closed = true }
}
globalThis.EventSource = FakeEventSource
function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) { for (const c of node) { const f = findNode(c, predicate); if (f !== null) return f } return null }
  if (predicate(node)) return node
  for (const c of node.children ?? []) { const f = findNode(c, predicate); if (f !== null) return f }
  return null
}
function findAll(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) { node.forEach((c) => findAll(c, predicate, out)); return out }
  if (predicate(node)) out.push(node)
  for (const c of node.children ?? []) findAll(c, predicate, out)
  return out
}

console.log('\n[2] 状态页：日志清理')
function renderStatus(retention) {
  MiniReact.resetInstances()
  FakeEventSource.instances = []
  MiniReact.renderToMarkup(StatusBody, { t })
  FakeEventSource.instances[0].fire('message', { data: JSON.stringify({ type: 'status', status: { ...st, retention } }) })
  return MiniReact.renderToMarkup(StatusBody, { t })
}
const days = { events: 30, evidence: 0, review: 90, audit: 180, contextual: 90 }
let html = renderStatus({ enabled: true, days, counts: { events: 12, evidence: 3, review: 5, audit: 1234, contextual: 77 }, bytes: 5 * 1024 * 1024 + 300000, snapshots: { count: 10, bytes: 2048 }, last: { at: Date.now() - 2 * 3600e3, total: 42, purged: { events: 42 } } })
check('有「日志清理」折叠区块', html.includes('data-lianxi-fold="retention"'))
check('状态页展示五层与未确认状态', ['身份与自我','规则与约定','长期知识','近期经历','沉淀档案','久未确认','已取消']
  .every(s=>html.includes(s)))
check('头部显示已开启', /data-lianxi-fold="retention".{0,200}已开启/.test(html))
check('列出 5 类，各自现有多少条', ['事件流水', '因果证据（已消化）', '审核单（已裁决）', '审计链（压缩，不删）', '情景记录（已沉淀）'].every((n) => html.includes(n)) && html.includes('>1234<') && html.includes('>77<'))
check('显示保留天数', html.includes('保留 30 天') && html.includes('保留 180 天'))
check('天数 0 显示「永不清理」', html.includes('永不清理'))
check('上次清理：几小时前 + 清了多少', /data-lianxi-retention-last.{0,300}2\.0 小时前.{0,40}清掉 42 条/.test(html), html.match(/data-lianxi-retention-last.{0,240}/)?.[0])
check('体积换算成 MB', html.includes('5.3 MB'))
check('快照数量和体积', html.includes('10 · 2.0 KB'))
html = renderStatus({ enabled: false, days, counts: { events: 0, evidence: 0, review: 0, audit: 0, contextual: 0 }, bytes: 900, snapshots: { count: 0, bytes: 0 }, last: null })
check('从没跑过：显示「还没跑过」', html.includes('还没跑过'))
check('关着：头部显示已关闭', /data-lianxi-fold="retention".{0,200}已关闭/.test(html))
check('体积小于 1 KB 显示 B', html.includes('900 B'))
html = renderStatus({ enabled: true, days, counts: {}, bytes: 0, snapshots: { count: 0, bytes: 0 }, last: { at: Date.now() - 60e3, total: 0, purged: {} } })
check('清了 0 条：显示「没有可清的」', html.includes('没有可清的'))
html = renderStatus(undefined)
check('老引擎（帧里没有 retention）不显示这一块、不崩', !html.includes('data-lianxi-fold="retention"') && html.includes('data-lianxi-status="ready"'))

console.log('\n[3] 设置页：日志清理')
async function settingsTree() {
  for (let i = 0; i < 40; i++) {
    if (!MiniReact.renderToMarkup(SettingsBody, { t }).includes('loading')) return MiniReact.renderToTree(SettingsBody, { t })
    await settle(5)
  }
  return MiniReact.renderToTree(SettingsBody, { t })
}
const group = (tree) => findNode(tree, (n) => n.props?.['data-lianxi-group'] === 'retention')
const dayInput = (tree, kind) => findNode(group(tree), (n) => n.type === 'input' && n.props?.type === 'number' && n.props?.['aria-label'] === `${t('status.retention.kind.' + kind)}（天）`)

MiniReact.resetInstances()
let tree = await settingsTree()
const archiveGroup = tree => findNode(tree,n=>n.props?.['data-lianxi-group']==='archive')
const archiveInput = tree => findNode(archiveGroup(tree),n=>n.props?.type==='number')
const archiveSwitches = tree => findAll(archiveGroup(tree),n=>n.props?.role==='switch')
check('沉淀组双开关和独立的天数框', archiveSwitches(tree).length===2 && archiveInput(tree)?.props.value==='30')
archiveInput(tree).props.onChange({target:{value:'12'}})
archiveInput(MiniReact.renderToTree(SettingsBody,{t})).props.onBlur()
await settle(50)
tree = await settingsTree()
archiveSwitches(tree)[1].props.onClick()
await settle(50)
cfg = await configNow()
check('调整归档间隔和翻档开关不会改变自动归档',cfg.archiveAfterDays===12 && cfg.archiveRecallEnabled===false && cfg.archiveEnabled===true)
tree = await settingsTree()
check('设置页有「日志清理」组', group(tree) !== null)
check('说明里写清了「0 = 永不清理」和「审计链是压缩不是删除」', MiniReact.renderToMarkup(SettingsBody, { t }).includes('0 = 这一类永不清理') && MiniReact.renderToMarkup(SettingsBody, { t }).includes('审计链是压缩不是删除'))
check('有总开关，反映引擎里的值（开）', findNode(group(tree), (n) => n.props?.role === 'switch').props['aria-checked'] === true)
check('5 类各一个数字框', ['events', 'evidence', 'review', 'audit', 'contextual'].every((k) => dayInput(tree, k) !== null))
check('数字框显示引擎里的值', dayInput(tree, 'events').props.value === '30' && dayInput(tree, 'audit').props.value === '180')
check('数字框范围 0~3650', dayInput(tree, 'events').props.min === 0 && dayInput(tree, 'events').props.max === 3650)

// 改「事件流水」为 7 天：带上整个对象（浅合并，别的类别不能丢）
dayInput(tree, 'events').props.onChange({ target: { value: '7' } })
tree = MiniReact.renderToTree(SettingsBody, { t })
dayInput(tree, 'events').props.onBlur()
await settle(50)
cfg = await configNow()
check('改 events=7 → 引擎里变了', cfg.retentionDays.events === 7)
check('别的类别没丢（浅合并带上了整个对象）', cfg.retentionDays.audit === 180 && cfg.retentionDays.review === 90 && cfg.retentionDays.contextual === 90 && cfg.retentionDays.evidence === 30, JSON.stringify(cfg.retentionDays))

// 填 0：永不清理
tree = await settingsTree()
dayInput(tree, 'audit').props.onChange({ target: { value: '0' } })
tree = MiniReact.renderToTree(SettingsBody, { t })
dayInput(tree, 'audit').props.onBlur()
await settle(50)
check('填 0 → 这一类永不清理', (await configNow()).retentionDays.audit === 0)

// 越界：前端夹到 3650，不会发出非法值
tree = await settingsTree()
dayInput(tree, 'review').props.onChange({ target: { value: '99999' } })
tree = MiniReact.renderToTree(SettingsBody, { t })
dayInput(tree, 'review').props.onBlur()
await settle(50)
check('填 99999 → 前端夹到 3650', (await configNow()).retentionDays.review === 3650)
tree = await settingsTree()
dayInput(tree, 'review').props.onChange({ target: { value: '-4' } })
tree = MiniReact.renderToTree(SettingsBody, { t })
dayInput(tree, 'review').props.onBlur()
await settle(50)
check('填负数 → 前端夹到 0', (await configNow()).retentionDays.review === 0)

// 总开关关了：数字框禁用
tree = await settingsTree()
findNode(group(tree), (n) => n.props?.role === 'switch').props.onClick()
await settle(50)
check('关掉总开关 → 引擎里 retentionEnabled=false', (await configNow()).retentionEnabled === false)
tree = await settingsTree()
check('总开关关了：数字框禁用（不能改一个不会生效的东西）', findAll(group(tree), (n) => n.type === 'input' && n.props?.type === 'number').every((n) => n.props.disabled === true))
findNode(group(tree), (n) => n.props?.role === 'switch').props.onClick()
await settle(50)
tree = await settingsTree()
check('重新打开 → 数字框可用', findAll(group(tree), (n) => n.type === 'input' && n.props?.type === 'number').every((n) => n.props.disabled === false))

MiniReact.unmountAll()
rmSync(dataRoot, { recursive: true, force: true })
console.log(`\n结果：${passed} 通过，${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
