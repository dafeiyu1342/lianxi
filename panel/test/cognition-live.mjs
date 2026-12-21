// test/cognition-live.mjs
// 「鲢汐此刻」端到端：真 Host + 真引擎 + 真系统提示词注册。
//
// 别的测试用假 cognition 验接线；这个用真的，验的是「她的话真的进了提示词」：
//   · 宿主确实收到一段（名字、顺序、interpolate）
//   · 那段文本里有她此刻的状态（情绪 / 亲近 / 时钟）
//   · 宿主的 systemPrompt.section 被调用一次，且 text 是函数
//   · 引擎没起来时整块跳过，不报错、不影响面板
//
// 跑法：node test/cognition-live.mjs [引擎目录]

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mock } from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ENGINE_ROOT = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
const PANEL_ROOT = join(import.meta.dirname, '..')

let passed = 0
let failed = 0
function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  ok   ${name}`) }
  else { failed++; console.log(`  FAIL ${name}${detail === '' ? '' : ` — ${detail}`}`) }
}

const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-cog-live-'))
// 只推进受测时钟，避免真实心跳和跨分钟刷新混在输入来源的断言中。
mock.timers.enable({ apis:['Date','setInterval'], now:Date.UTC(2026,11,21,15,16,59,950) })
writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
  modelEnabled:false, embedMode:'off', timezone:'UTC', sleepEnabled:false,
}))
const { apply, SECTION_NAME } = await import(pathToFileURL(join(PANEL_ROOT, 'src/index.js')).href)

/** 假宿主：只给 panel 需要的那几个口子，外加真的 systemPrompt.section。 */
function host() {
  const sections = []
  const listeners = {}
  const routes = new Map()
  return {
    sections, listeners, routes,
    ctx: {
      logger: { warn: () => {} },
      effect: (fn) => fn(),
      on: (evt, fn) => { (listeners[evt] ??= []).push(fn); return () => {} },
      agents: { list: () => [] },
      webServer: { register: (route) => { routes.set(route.path, route); return () => routes.delete(route.path) } },
      systemPrompt: { section: (s) => { sections.push(s); return () => {} } },
    },
  }
}

// ---------- [1] 引擎起来时的完整接线 ----------
console.log('\n[1] 真引擎 + 真提示词注册')
const h = host()
await apply(h.ctx, { engineRoot: ENGINE_ROOT, dataRoot })

check('注册了一段系统提示词', h.sections.length === 1, `实际 ${h.sections.length}`)
const sec = h.sections[0]
check('段落名是 lianxi:cognition', sec?.name === SECTION_NAME, String(sec?.name))
check('text 是函数（每轮现算，不是一次性文本）', typeof sec?.text === 'function')
check('不求值大括号（她的状态不该被当模板变量）', sec?.interpolate === false)

const t1 = sec.text({})
check('段落有内容', typeof t1 === 'string' && t1.length > 20, `长度 ${t1?.length}`)
check('认得出是她的状态', t1.includes('鲢汐'))
check('带上了此刻的时间', /醒着|睡着/.test(t1), t1.slice(0, 120))
check('带上了和他的亲近度', t1.includes('和他'), t1.slice(0, 200))

// 几条消息进来之后，段落应当随消息变（这就是「现算」的意义）
const fire = async (sid, text) => {
  for (const fn of h.listeners['session/event'] ?? []) {
    await fn(sid, { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } })
  }
}
await fire('s1', '我胃不好，别给我点辣的')
// 宿主组装时带 agent.id（assembleContextFor 的返回）——按会话取，不串
const t2 = sec.text({ agent: { id: 's1' } })
check('用户说了话，段落跟着变', t2 !== t1)
check('那句话进了提示词', t2.includes('胃不好'), t2.slice(0, 300))

// 多会话：s1 说了胃不好，s2 说了别的；s2 的组装不该读到 s1 的
await fire('s2', '帮我改一下面板配色')
const tS2 = sec.text({ agent: { id: 's2' } })
check('s2 的组装读 s2 的话', tS2.includes('面板配色'), tS2.slice(0, 300))
check('s2 不串 s1 的', !tS2.includes('胃不好'))
check('没有会话时不借用最近的话', !/胃不好|面板配色/.test(sec.text({})))

// 注入消息（time-context / runtime-context / skill-catalog）不是人话，不该进提示词
const s1 = { agent: { id: 's1' } }
const beforeInject = sec.text(s1)
check('注入前原会话确实有用户输入', beforeInject.includes('胃不好') && !beforeInject.includes('面板配色'))
for (const fn of h.listeners['session/event'] ?? []) {
  await fn('s1', { type: 'user/message', data: { source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Time sampled while preparing turn' }] } })
  await fn('s1', { type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '<system-reminder> session info' }] } })
  await fn('s1', { type: 'user/message', data: { source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: 'AGENTS.md 注入' }] } })
}
check('注入消息不覆盖当下那句话', sec.text(s1) === beforeInject)
// 复现 15:16:59.950 到 15:17:00.070 的边界。当前输入不变，提示中的时间应正常刷新。
mock.timers.tick(120)
const nextMinute = sec.text(s1)
check('跨分钟仅刷新时间，保留真人原话', beforeInject.includes('15:16，醒着')
  && nextMinute === beforeInject.replace('15:16，醒着', '15:17，醒着'))

// 非 user/message 的事件不该进提示词
const beforeNonUser = sec.text(s1)
for (const fn of h.listeners['session/event'] ?? []) {
  await fn('s1', { type: 'tool/call', data: { name: 'bash', arguments: { command: 'ls' } } })
}
check('工具事件不覆盖当下那句话', sec.text(s1) === beforeNonUser)

// ---------- [2] 引擎没起来：整块跳过，面板照常 ----------
console.log('\n[2] 引擎没起来时不接（面板照常）')
const h2 = host()
const badRoot = mkdtempSync(join(tmpdir(), 'lianxi-cog-none-'))
await apply(h2.ctx, { engineRoot: badRoot, dataRoot: badRoot })
check('没接到提示词里（引擎没加载）', h2.sections.length === 0, `实际 ${h2.sections.length}`)
check('面板路由照样注册（/status 在）', [...h2.routes.keys()].some((p) => p.includes('/status')), [...h2.routes.keys()].join(','))

// ---------- [3] 宿主没有 systemPrompt：不报错 ----------
console.log('\n[3] 老宿主没有 systemPrompt.section')
const h3 = host()
delete h3.ctx.systemPrompt
let threw = null
try {
  await apply(h3.ctx, { engineRoot: ENGINE_ROOT, dataRoot: join(dataRoot, 'legacy-host') })
} catch (cause) {
  threw = cause
}
check('不抛错（面板照常）', threw === null, String(threw))
check('面板路由照样注册', h3.routes.size > 0)

mock.timers.reset()
rmSync(dataRoot, { recursive: true, force: true })
rmSync(badRoot, { recursive: true, force: true })

console.log(`\n${passed} 通过 / ${failed} 失败`)
process.exit(failed === 0 ? 0 : 1)
