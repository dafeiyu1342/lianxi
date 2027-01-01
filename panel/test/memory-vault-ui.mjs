// test/memory-vault-ui.mjs
// 验证五层记忆与事项管理 UI：非 owner 不渲染且零请求；owner 可切层、切事项、改状态与二次确认撤回。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as MiniReact from './mini-react.mjs'

const PANEL_ROOT = join(import.meta.dirname, '..')
let passed = 0
let failed = 0
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ok   ${name}`) }
  else { failed++; console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

class FakeEventSource {
  static instances = []
  constructor(url) { this.url = url; this.handlers = new Map(); this.closed = false; FakeEventSource.instances.push(this) }
  addEventListener(type, fn) { this.handlers.set(type, fn) }
  close() { this.closed = true }
  fire(type, evt) { this.handlers.get(type)?.(evt) }
}
globalThis.EventSource = FakeEventSource

let factory = null
let styles = ''
const doc = {
  head: { appendChild: node => { if (node.tag === 'style') styles = node.textContent } },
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
        for (const [k, v] of Object.entries(args)) text = text.replace(`{${k}}`, String(v))
      }
      return text
    },
    register: (_ns, d) => { dicts = d },
  },
  effect: (fn) => fn(),
  sidebarRightTabs: { register: () => () => {} },
  slots: {
    inject: (_name, register) => register(),
    register: (options, component) => { slots.push({ options, component }); return () => {} },
  },
}
exports.apply(ctx)
const t = ctx.locale.bind('lianxiPanel')
const StatusBody = slots.find((s) => s.options.key.endsWith('#status')).component

const requests = []
let interceptPost,interceptDetail
const mockTiers = { identity: 1, rules: 0, knowledge: 0, recent: 1, archive: 1 }
const mockAffairs = { open: 1, stale: 0, done: 0, cancelled: 0 }
const baseStatus = {
  config: { engineEnabled: true },
  memory: 3,
  reviewPending: 0,
  auditCount: 5,
  clock: { asleep: false, hour: 12, pressure: 0.2, strain: 0.1, focus: 0.9 },
  emotion: { mood: 0.1, moodText: '平静', dims: {}, blends: [], pent: {} },
  loop: { urge: 0.1, resting: false, desires: [] },
  psyche: { coreAffect: { text: '平静', energy: 0.8, valence: 0.1, arousal: 0.2 }, cares: [], habits: [] },
  experience: { revision: 1, at: Date.now(), source: 'human', reason: '', expression: '' },
}

globalThis.fetch = async (url, init = {}) => {
  const s = String(url)
  const method = init.method ?? 'GET'
  requests.push({ url: s, method, body: init.body ? JSON.parse(init.body) : null })
  if (s.includes('/api/lianxi/memory-vault')) {
    if (method === 'POST') {
      if (interceptPost) return interceptPost(init)
      return { ok: true, status: 200, json: async () => ({ ok: true, action: JSON.parse(init.body).action, result: { moved: 1 }, tiers: mockTiers, affairs: mockAffairs }) }
    }
    if (s.includes('view=detail') && interceptDetail) return interceptDetail(init)
    if (s.includes('view=affairs')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true, view: 'affairs', state: 'all', tiers: mockTiers, affairs: mockAffairs, total: 1,
          items: [{ id: 'a1', state: 'open', content: '明天买去杭州的车票', mutable: true, lastMentionAt: Date.now() }],
        }),
      }
    }
    if (s.includes('tier=archive')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          ok: true, view: 'tiers', tier: 'archive', tiers: mockTiers, affairs: mockAffairs, total: 1,
          items: [{ id: 'c1', tier: 'archive', layer: 'contextual', content: '去年春天的旧归档', preview: '去年春天的旧归档', archivedAt: Date.now(), origin: 'user', protected: false }],
        }),
      }
    }
    return {
      ok: true, status: 200,
      json: async () => ({
        ok: true, view: 'tiers', tier: 'recent', tiers: mockTiers, affairs: mockAffairs, total: 1,
        items: [{ id: 'r1', tier: 'recent', layer: 'contextual', content: '窗台风铃响了', preview: '窗台风铃响了', createdAt: Date.now(), origin: 'user', protected: false, canWithdraw: true, archiveDecision: { reason: 'recent' } }],
      }),
    }
  }
  return { ok: true, status: 200, json: async () => ({ ok: true, status: baseStatus }) }
}

function findNode(node, predicate) {
  if (node === null || node === undefined || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const c of node) { const f = findNode(c, predicate); if (f) return f }
    return null
  }
  if (predicate(node)) return node
  for (const c of node.children ?? []) { const f = findNode(c, predicate); if (f) return f }
  return null
}
async function flush() {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 3))
}

async function renderAndFlush() {
  MiniReact.renderToTree(StatusBody, { t })
  await flush()
  MiniReact.renderToTree(StatusBody, { t })
  await flush()
  return { tree: MiniReact.renderToTree(StatusBody, { t }), html: MiniReact.renderToMarkup(StatusBody, { t }) }
}

// 1. 非 owner（无 memoryTiers）不渲染管理区且零请求
MiniReact.renderToTree(StatusBody, { t })
const es = FakeEventSource.instances[0]
es.fire('message', { data: JSON.stringify({ type: 'status', status: baseStatus }) })
const { html: memberHtml } = await renderAndFlush()
check('非 owner 不渲染管理区', !memberHtml.includes('data-lianxi-vault-mgr'))
check('非 owner 不请求 memory-vault', !requests.some(r => r.url.includes('/memory-vault')))

// 2. owner 切到 vault 子页后自动拉取五层列表
es.fire('message', { data: JSON.stringify({ type: 'status', status: { ...baseStatus, memoryTiers: mockTiers, affairs: mockAffairs } }) })
const { tree: t0 } = await renderAndFlush()
const vaultTab = findNode(t0, n => n.props?.['data-lianxi-subtab'] === 'vault')
check('找到记忆与治理子标签', vaultTab !== null)
vaultTab.props.onClick()
const { tree: t1, html: ownerHtml } = await renderAndFlush()
check('owner 渲染管理区与近期记录', ownerHtml.includes('data-lianxi-vault-mgr') && ownerHtml.includes('窗台风铃响了'), ownerHtml.slice(0, 200))
check('已发起近期层 GET 请求', requests.some(r => r.method === 'GET' && r.url.includes('tier=recent')))

// 3. 点击撤回 -> 弹出二次确认框 -> 确认后才发 POST
const recentExpand = findNode(t1, n => n.props?.['data-lianxi-vault-action'] === 'expand')
check('近期条目默认折叠，不展开危险操作',recentExpand?.props['aria-expanded']===false && !ownerHtml.includes('data-lianxi-vault-action="withdraw"'))
check('近期经历默认每页六条',requests.some(r=>r.url.includes('tier=recent') && r.url.includes('limit=6')))
recentExpand?.props.onClick()
const expanded=await renderAndFlush()
const withdrawBtn = findNode(expanded.tree, n => n.props?.['data-lianxi-vault-action'] === 'withdraw')
withdrawBtn.props.onClick()
const { tree: t2, html: confirmHtml } = await renderAndFlush()
check('撤回前没有立刻发 POST', !requests.some(r => r.method === 'POST' && r.body?.action === 'withdraw'))
check('撤回弹出二次确认框', confirmHtml.includes('data-lianxi-dialog="confirm"'))
const confirmBtn = findNode(t2, n => n.props?.['data-lianxi-confirm'] === 'accept')
confirmBtn.props.onClick()
const { tree: t3 } = await renderAndFlush()
check('确认后发送 withdraw POST', requests.some(r => r.method === 'POST' && r.body?.action === 'withdraw' && r.body?.id === 'r1'))

// 3b. 关键词不放进 URL。搜索、详情交错时，只处理最后一个仍可见的请求。
const searchBox=tree=>findNode(tree,n=>n.props?.['data-lianxi-vault-search'])
const searchForm=tree=>findNode(tree,n=>n.props?.className==='lx-vault-toolbar')
const vaultAction=(tree,name)=>findNode(tree,n=>n.props?.['data-lianxi-vault-action']===name)
const row=i=>({id:'query-'+i,tier:'recent',layer:'contextual',preview:'合成游记'+i,chars:66,
  createdAt:Date.now(),origin:'user',recordType:'speech',canWithdraw:true})
const result=(offset=0)=>Response.json({ok:true,view:'tiers',tier:'recent',total:7,
  items:Array.from({length:offset===6?1:6},(_,i)=>row(offset+i))})
const staleQuery=Promise.withResolvers()
let staleSignal
interceptPost=init=>{
  const query=JSON.parse(init.body)
  if(query.q==='过期搜索'){staleSignal=init.signal;return staleQuery.promise}
  return result(query.offset)
}
async function submit(tree,q) {
  searchBox(tree).props.onChange({target:{value:q}})
  const changed=await renderAndFlush()
  searchForm(changed.tree).props.onSubmit({preventDefault(){}})
  return renderAndFlush()
}
const slow=await submit(t3,'过期搜索')
const found=await submit(slow.tree,'山间旅行')
check('替换搜索立即取消旧请求',staleSignal?.aborted)
check('以 JSON 搜索，不把关键词放在 URL',requests.at(-1).body?.q==='山间旅行' &&
  requests.at(-1).body?.action==='search' && !requests.at(-1).url.includes('?'))
check('只显示本页六个摘要',found.html.includes('合成游记5') && !found.html.includes('合成游记6'))
vaultAction(found.tree,'next').props.onClick()
const nextPage=await renderAndFlush()
check('第二页保留检索词与正确偏移',nextPage.html.includes('合成游记6') &&
  requests.at(-1).body?.offset===6 && requests.at(-1).body?.q==='山间旅行')
staleQuery.resolve(result())
const latest=await renderAndFlush()
check('过期结果不能覆盖下一页',!latest.html.includes('合成游记5') && latest.html.includes('合成游记6'))
const staleDetail=Promise.withResolvers()
let detailSignal
interceptDetail=init=>{detailSignal=init.signal;return staleDetail.promise}
vaultAction(latest.tree,'expand').props.onClick()
const opening=await renderAndFlush()
const replaced=await submit(opening.tree,'新查询')
check('替换搜索立即收起正在读的全文并回第一页',detailSignal?.aborted &&
  requests.at(-1).body?.offset===0 && replaced.html.includes('合成游记0'))
staleDetail.resolve(Response.json({ok:true,view:'detail',item:{...row(6),content:'不应留下的旧全文'}}))
check('已中止的正文不回填',!(await renderAndFlush()).html.includes('不应留下的旧全文'))
interceptDetail=null
interceptPost=null
vaultAction(replaced.tree,'clear').props.onClick()
const cleared=await renderAndFlush()
check('清除后恢复无条件的 GET 第一页',cleared.html.includes('窗台风铃响了') && requests.at(-1).method==='GET')

// 4. 切到第 5 层沉淀档案
const archiveTab = findNode(cleared.tree, n => n.props?.['data-lianxi-vault-tier'] === 'archive')
archiveTab.props.onClick()
const { tree: t4, html: archiveHtml } = await renderAndFlush()
check('显示沉淀档案内容', archiveHtml.includes('去年春天的旧归档'))

// 5. 切到事项管理并点击标为已办
const affairsMode = findNode(t4, n => n.props?.['data-lianxi-vault-mode'] === 'affairs')
affairsMode.props.onClick()
const { tree: t5, html: affairsHtml } = await renderAndFlush()
check('显示事项内容', affairsHtml.includes('明天买去杭州的车票'))
check('窄屏事项按钮保留最小触控宽度', styles.includes('.lx-page .lx-vault-mgr button{min-width:44px}'))
const markDoneBtn = findNode(t5, n => n.props?.['data-lianxi-vault-action'] === 'mark-done')
markDoneBtn.props.onClick()
await renderAndFlush()
check('点击标为已办发送 affair-state POST', requests.some(r => r.method === 'POST' && r.body?.action === 'affair-state' && r.body?.state === 'done' && r.body?.id === 'a1'))

const action = (tree, name) => findNode(tree,n=>n.props?.['data-lianxi-vault-action']===name)
interceptPost = () => Response.json({ok:false,reason:'forbidden'},{status:403})
action((await renderAndFlush()).tree,'mark-done').props.onClick()
const denied = await renderAndFlush()
check('写入时失去权限立即收回旧正文',denied.html.includes('data-lianxi-vault-error="denied"') && !denied.html.includes('明天买去杭州的车票'))
action(denied.tree,'refresh').props.onClick()
const again = await renderAndFlush()
let release,signal
interceptPost = request => new Promise(resolve=>{release=resolve;signal=request.signal})
action(again.tree,'mark-done').props.onClick()
findNode(again.tree,n=>n.props?.['data-lianxi-subtab']==='vitals').props.onClick()
const closed = await renderAndFlush()
const beforeReply = requests.length
release(Response.json({ok:true}))
await renderAndFlush()
check('退出记忆页立即中止更新且不展示旧正文',signal.aborted && !closed.html.includes('明天买去杭州的车票'))
check('退出后迟到的回执不会触发二次读取',requests.length===beforeReply)

console.log(`\nmemory-vault-ui: ${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exit(1)
