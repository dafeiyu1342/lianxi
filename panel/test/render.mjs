// test/render.mjs
// 验证浏览器半边：真的把 client.js 加载起来，用真的引擎数据渲染两个面板。
//
// 做法：搭一个最小的假浏览器（window / document / fetch），把 client.js 的
// 工厂跑起来，拿到 StatusBody / SettingsBody，用 test/mini-react.mjs
// 那个极小的 React 替身渲染，核对 DOM 里该有的东西都在。
//
// 不装 react（用户明确说「不需要装」），所以用替身。
//
// 跑法：node test/render.mjs <引擎目录>

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as MiniReact from './mini-react.mjs'

const ENGINE_ROOT = process.argv[2] ?? join(import.meta.dirname, '..', 'engine')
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

// ---------- 1. 真引擎 + 真数据 ----------
console.log('\n[1] 准备真实数据')
const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-render-'))
const engine = await import(pathToFileURL(join(ENGINE_ROOT, 'src/index.js')).href)
const instance = engine.boot({ dataRoot })
const brain = instance.brain

// 让情绪有点内容：直接 apply 几个维度。
brain.emotion.apply({ 喜: 0.2, 感激: 0.1, 孤单: 0.15 })
brain.loop.setRestless(0.35)
const realStatus = brain.status()
const realBoredom = realStatus.loop.boredom
const recentFeelingAt = new Date(Date.now() - (Date.now() % 60_000))
realStatus.experience = {
  revision: 2,
  at: recentFeelingAt.getTime(),
  source: 'human',
  reason: '对方表达歉意，心里更踏实了一些',
  expression: '语气温和体谅，自然接住对方',
  processing: false,
}
// 兼容旧式或外部状态中的数字型 0，不应作为 React 裸文本节点输出。
realStatus.loop.boredom = 0
console.log('      emotion.dims:', JSON.stringify(realStatus.emotion.dims))
console.log('      clock:', JSON.stringify(realStatus.clock))

// ---------- 2. 假浏览器 + 加载 client.js ----------
console.log('\n[2] 加载 client.js')
let injectedCss = ''
const fakeDocument = {
  head: {
    appendChild: (tag) => { injectedCss = tag.textContent },
  },
  createElement: (tag) => ({ tag, dataset: {}, textContent: '' }),
  querySelector: () => null,
  addEventListener: () => {},
  removeEventListener: () => {},
}

let factory = null
const fakeWindow = {
  __ModuleLoader__: {
    load: (definition) => { factory = definition.factory },
  },
}

// client.js 是浏览器脚本，顶层用 window.__ModuleLoader__。
const clientSource = readFileSync(join(PANEL_ROOT, 'client.js'), 'utf8')
new Function('window', 'document', clientSource)(fakeWindow, fakeDocument)

check('client.js 注册了工厂', factory !== null)

const exports = factory((name) => {
  if (name === 'react') {
    return {
      createElement: MiniReact.createElement,
      useState: MiniReact.useState,
      useEffect: MiniReact.useEffect,
      useCallback: MiniReact.useCallback,
      useRef: MiniReact.useRef,
    }
  }
  throw new Error(`client.js 意外地 require 了：${name}`)
})

check('工厂返回 inject', Array.isArray(exports.inject))
check('inject 含 slots', exports.inject.includes('slots'))
check('inject 含 sidebarRightTabs', exports.inject.includes('sidebarRightTabs'))
check('inject 含 locale', exports.inject.includes('locale'))
check('主导航依赖的 layout 已注入', exports.inject.includes('layout'))

// ---------- 3. 注册到假 ctx ----------
console.log('\n[3] 注册两个侧边栏入口')
const registeredTabs = []
const registeredSlots = []
const registeredLocales = []
let dicts = {}

/** 绑定到指定语言词典的文案函数。 */
function makeT(language = 'zh') {
  return (key, args) => {
    let text = dicts[language]?.[key] ?? key
    if (args !== undefined) {
      for (const [name, value] of Object.entries(args)) {
        text = text.replace(`{${name}}`, String(value))
      }
    }
    return text
  }
}

const ctx = {
  locale: {
    bind: () => makeT(),
    register: (ns, dictionaries) => {
      registeredLocales.push({ ns, dictionaries })
      dicts = dictionaries
    },
  },
  effect: (fn) => fn(),
  sidebarRightTabs: {
    register: (definition) => {
      registeredTabs.push(definition)
      return () => {}
    },
  },
  slots: {
    inject: (name, register) => register(),
    register: (options, component) => {
      registeredSlots.push({ options, component })
      return () => {}
    },
  },
}

exports.apply(ctx)

check('注册了 2 个 tab 类型（状态 / 设置）', registeredTabs.length === 2, `实际 ${registeredTabs.length}`)
const kinds = registeredTabs.map((t) => t.kind).sort()
check('kind 是 status + settings',
  kinds.join(',') === 'lianxi-settings,lianxi-status', kinds.join(','))
check('几个入口平级（各自一个 guide 条目）',
  registeredTabs.every((t) => Array.isArray(t.guide) && t.guide.length === 1))
check('几个入口用 extension 档',
  registeredTabs.every((t) => t.priority === 'extension'))
// 右侧栏正文、左侧导航行、主区页面与完成回合的记忆条。
const rightSlots = registeredSlots.filter((s) => s.options.name === 'sidebar.right.pane.tab')
const navSlots = registeredSlots.filter((s) => s.options.name === 'sidebar.panellist')
const mainSlots = registeredSlots.filter((s) => s.options.name === 'main')
check('八个原有入口和一个逐轮记忆条', registeredSlots.length === 9 &&
  registeredSlots.filter(s=>s.options.name==='conversation.chat.turnTail').length===1)
check('原有入口数量不变（右侧 2 / 导航 3 / 主区 3）',
  rightSlots.length === 2 && navSlots.length === 3 && mainSlots.length === 3, `${rightSlots.length}/${navSlots.length}/${mainSlots.length}`)
check('右侧正文 key 各自对应 tab id',
  rightSlots.some((s) => s.options.key.endsWith('#status'))
  && rightSlots.some((s) => s.options.key.endsWith('#settings')))
// 左侧导航：契约是 { id, order, label }，点它框架会 selectPanel(id)
check('左侧导航有 3 行（工作 / 状态 / 设置）', navSlots.length === 3)
check('左侧导航每行都有 id / order / label',
  navSlots.every((s) => typeof s.options.id === 'string' && s.options.id.length > 0 && Number.isFinite(s.options.order) && typeof s.options.label === 'function'))
check('左侧导航的 id 和主区页面的 key 一一对应（对不上点进去会报 not registered）',
  navSlots.every((s) => mainSlots.some((m) => m.options.key === s.options.id)))
check('左侧导航的 label 是中文', navSlots.every((s) => /鲢汐/.test(s.options.label())))
check('左侧导航排在插件市场之后（order 40~43）', navSlots.every((s) => s.options.order >= 40 && s.options.order <= 43))
check('工作和设置保留跟随主题色的功能图标', navSlots.filter(s => !s.options.id.endsWith('#nav-status')).every((s) => {
  const tree = MiniReact.renderToTree(s.component, { size: 18 })
  return tree !== null && tree.type === 'svg' && tree.props?.stroke === 'currentColor'
}))
const avatar = navSlots.find(s => s.options.id.endsWith('#nav-status'))?.component
const guideIcon = registeredTabs.find(tab => tab.kind === 'lianxi-status')?.guide[0].icon
check('状态入口和右栏引导共用鲢汐头像', typeof avatar === 'function' && typeof guideIcon === 'function'
  && MiniReact.renderToTree(guideIcon, { size: 22 }).props.src === MiniReact.renderToTree(avatar, { size: 18 }).props.src)
for (const size of [16, 18, 22, 26, 42]) {
  const tree = MiniReact.renderToTree(avatar, { size })
  check('头像按宿主尺寸渲染且可以离线使用 ' + size, tree?.type === 'img'
    && tree.props.width === size && tree.props.height === size && tree.props.alt === ''
    && tree.props.src?.startsWith('data:image/webp;base64,'))
}
check('注册了文案字典', registeredLocales.length === 1)
check('字典有 zh 和 en', dicts.zh !== undefined && dicts.en !== undefined)
check('zh 和 en 的 key 集一致',
  Object.keys(dicts.zh).sort().join(',') === Object.keys(dicts.en).sort().join(','),
  `zh ${Object.keys(dicts.zh).length} 个，en ${Object.keys(dicts.en).length} 个`)
check('注入样式', injectedCss.length > 0)
// 面板自带一套调色板（白色卡片 + 绿色主色），所以不再强制用宿主 token。
// 改成的契约：颜色只在变量定义处出现（--lx-*），其余一律用 var()；并且面板本身是浅色主题。
{
  // 调色板定义处（--lx-x: …;）里的颜色字面量是允许的，其他地方必须走 var()
  // 脸的灯色用 --face-* 变量（照虚穹枢 face.js），也算「变量定义处」，不算散落颜色。
  const palette = injectedCss.replace(/--(?:lx|face)-[\w-]+\s*:[^;]+;/g, '')
  const stray = [...palette.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)/g)].map((m) => m[0])
  const decls = [...injectedCss.matchAll(/--lx-[\w-]+\s*:[^;]+;/g)].length
  check('颜色只出现在变量定义里，其余走 var()', stray.length === 0, stray.slice(0, 5).join('、'))
  check('调色板是声明出来的（不是散落的字面量）', decls >= 10, String(decls))
  check('面板背景使用声明的主题令牌', /--lx-bg:\s*#[0-9a-f]{6}/i.test(injectedCss) && injectedCss.includes('var(--lx-bg)'))
  check('主要颜色都走 var(--lx-*)', (injectedCss.match(/var\(--lx-/g) || []).length > 20, String((injectedCss.match(/var\(--lx-/g) || []).length))
  check('感受卡用主题颜色变量并可在窄栏换行', injectedCss.includes('.lx-experience-summary{')
    && injectedCss.includes('background:var(--lx-surface)')
    && injectedCss.includes('color:var(--lx-ink)')
    && injectedCss.includes('min-width:0')
    && injectedCss.includes('overflow-wrap:anywhere'))
  check('头像互动采用四列等宽布局', injectedCss.includes('.lx-face-actions{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));'))
}

const StatusBody = registeredSlots.find((s) => s.options.key.endsWith('#status'))?.component
const SettingsBody = registeredSlots.find((s) => s.options.key.endsWith('#settings'))?.component
check('拿到 StatusBody', typeof StatusBody === 'function')
check('拿到 SettingsBody', typeof SettingsBody === 'function')

// ---------- 4. 渲染 ----------
console.log('\n[4] 渲染两个面板')

// fetch 假实现：按路径回真引擎的数据。
globalThis.fetch = async (url) => {
  const path = String(url).replace('/api/lianxi', '')
  if (path === '/status') {
    return { json: async () => ({ ok: true, status: JSON.parse(JSON.stringify(realStatus)) }) }
  }
  if (path === '/config') {
    return {
      json: async () => ({
        ok: true,
        config: JSON.parse(JSON.stringify(realStatus.config)),
        secret: { configured: false, masked: null },
      }),
    }
  }
  return { json: async () => ({ ok: false, reason: 'unexpected' }) }
}

/**
 * 渲染一个组件并等它把异步数据拉完。
 * @param {Function} Component - 组件。
 * @param {object} props - 组件属性。
 * @returns {Promise<string>} HTML。
 */
async function renderSettled(Component, props) {
  let html = ''
  for (let i = 0; i < 30; i++) {
    html = MiniReact.renderToMarkup(Component, props)
    if (!html.includes('loading')) return html
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  return html
}

const t = makeT()

const statusHtml = await renderSettled(StatusBody, { t })
console.log('      状态面板 HTML 长度:', statusHtml.length)

// 状态面板该有的东西
check('状态面板有脸', statusHtml.includes('data-lianxi-face'))
check('头像动作含摸头、戳脸、投喂和作息入口', ['pat', 'poke', 'feed'].every((kind) => statusHtml.includes(`data-lianxi-interact="${kind}"`))
  && statusHtml.includes('data-lianxi-sleep'))
check('状态面板有情绪条', statusHtml.includes('data-lianxi-emotions'))
check('状态面板有身体时钟', statusHtml.includes('data-lianxi-clock'))
check('状态面板有内循环', statusHtml.includes('data-lianxi-loop'))
check('状态面板有记忆治理', statusHtml.includes('data-lianxi-memory'))
check('状态面板渲染完成', statusHtml.includes('data-lianxi-status="ready"'), statusHtml.slice(0, 300))
const faceIndex = statusHtml.indexOf('data-lianxi-face')
const experienceIndex = statusHtml.indexOf('data-lianxi-experience-summary')
const deckIndex = statusHtml.indexOf('data-lianxi-subtab="vitals"')
check('最近感受卡在 FacePanel 之后、切换栏之前', faceIndex >= 0 && faceIndex < experienceIndex && experienceIndex < deckIndex)
check('最近感受卡以原因为主、表达为辅并显示时间', statusHtml.includes('对方表达歉意，心里更踏实了一些')
  && statusHtml.includes('语气温和体谅，自然接住对方')
  && statusHtml.includes('data-lianxi-experience-time="true"'))
const experienceFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
check('最近一次感受使用中文年/月/日/时/分格式', statusHtml.includes('最近一次感受')
  && statusHtml.includes(`>${recentFeelingAt.toLocaleString('zh-CN', experienceFormatOptions)}<`))
check('内循环只保留 revision，不重复原因和表达', statusHtml.includes('data-lianxi-experience-revision="true">2')
  && statusHtml.split('对方表达歉意，心里更踏实了一些').length === 2
  && statusHtml.split('语气温和体谅，自然接住对方').length === 2)
check('外部 loop.boredom = 0 渲染成完整无聊计', statusHtml.includes('data-lianxi-boredom="0"') && statusHtml.includes('无聊'))
MiniReact.unmountAll()
MiniReact.resetInstances()
const tEn = makeT('en')
const englishStatusHtml = await renderSettled(StatusBody, { t: tEn })
check('最近一次感受英文时间格式跟随 en-US', englishStatusHtml.includes('Most recent feeling')
  && englishStatusHtml.includes(`>${recentFeelingAt.toLocaleString('en-US', experienceFormatOptions)}<`))
MiniReact.unmountAll()
MiniReact.resetInstances()
const withExperience = realStatus.experience
realStatus.experience = { revision: 0, at: null, source: null, reason: '', expression: '', processing: false }
realStatus.loop.boredom = realBoredom
const noExperienceHtml = await renderSettled(StatusBody, { t })
check('没有已记录体验时不显示空摘要卡', !noExperienceHtml.includes('data-lianxi-experience-summary'))
MiniReact.unmountAll()
MiniReact.resetInstances()
realStatus.experience = withExperience

// 情绪：喜 0.2 应该排第一（最高）
check('主情绪是喜', statusHtml.includes('现在是 喜'),
  statusHtml.match(/lx-face-caption[^>]*>([^<]*)/)?.[1])
check('情绪条只画 >0 的维度', !statusHtml.includes('>怒<'))
check('感激也在情绪条里', statusHtml.includes('>感激<'))
check('孤单也在情绪条里', statusHtml.includes('>孤单<'))
// 排序：按引擎实际算出的值降序。引擎的 onset 会打折、DAMPEN 会互压，
// 所以这里从真数据里算期望顺序，而不是假设 apply 时的入参顺序。
const expectedOrder = Object.entries(realStatus.emotion.dims)
  .filter(([, value]) => value > 0)
  .sort((a, b) => b[1] - a[1])
  .map(([dim]) => dim)
const barOrder = [...statusHtml.matchAll(/lx-bar-label">([^<]+)</g)].map((m) => m[1])
check('情绪条按值降序', barOrder.join(',') === expectedOrder.join(','),
  `实际 ${barOrder.join(',')}，期望 ${expectedOrder.join(',')}`)
check('三个数字卡片都在',
  statusHtml.includes('data-lianxi-card="memory"')
  && statusHtml.includes('data-lianxi-card="review"')
  && statusHtml.includes('data-lianxi-card="audit"'))
check('内循环显示清醒', statusHtml.includes('data-lianxi-loop-state="awake"'))
check('冲动条画出来了', statusHtml.includes('lx-meter'))
check('分屏按钮矩阵已渲染（4 个子视图按钮）',
  statusHtml.includes('data-lianxi-subtab="vitals"')
  && statusHtml.includes('data-lianxi-subtab="brain"')
  && statusHtml.includes('data-lianxi-subtab="self"')
  && statusHtml.includes('data-lianxi-subtab="vault"'))
check('四圆环动态仪表盘已渲染', statusHtml.includes('data-lianxi-rings="true"'))
check('神经元 24 列动态点阵已渲染', statusHtml.includes('data-lianxi-matrix="true"'))
check('情绪主题联动属性已挂载（喜 -> joy）', statusHtml.includes('data-lianxi-mood="joy"'))

// 设置面板
const settingsHtml = await renderSettled(SettingsBody, { t })
console.log('      设置面板 HTML 长度:', settingsHtml.length)
check('设置面板渲染完成', settingsHtml.includes('data-lianxi-settings="ready"'))
const englishSettingsHtml = await renderSettled(SettingsBody, { t: tEn })
check('设置入口英文文案完整', englishSettingsHtml.includes('Preferences') && englishSettingsHtml.includes('Search settings'))
check('设置页包含花园日记入口与快速搜索', settingsHtml.includes('lx-preferences-intro') && settingsHtml.includes('data-lianxi-settings-search="true"'))
check('设置页保留三组导航锚点', ['core', 'ai', 'gov'].every((id) => settingsHtml.includes(`data-lianxi-subtab="${id}"`)))
let settingsTree = MiniReact.renderToTree(SettingsBody, { t: tEn })
const findNode = (node, predicate) => {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of node.children || []) {
    const found = findNode(child, predicate)
    if (found) return found
  }
  return null
}
const searchNode = findNode(settingsTree, (node) => node.props?.['data-lianxi-settings-search'] === true)
check('设置搜索有可用输入事件', typeof searchNode?.props?.onChange === 'function')
searchNode?.props?.onChange({ target: { value: 'memory' } })
settingsTree = MiniReact.renderToTree(SettingsBody, { t: tEn })
const resultNode = findNode(settingsTree, (node) => node.props?.['data-lianxi-settings-result'] === 'retention')
check('英文记忆搜索能定位到保留与清理', resultNode !== null)
resultNode?.props?.onClick()
settingsTree = MiniReact.renderToTree(SettingsBody, { t: tEn })
const activeGovPane = findNode(settingsTree, (node) => node.props?.['data-lianxi-pane'] === 'gov')
check('搜索结果切换到治理分组', activeGovPane !== null && activeGovPane.props.hidden === false)
check('有功能开关组', settingsHtml.includes('data-lianxi-group="features"'))
check('有情绪与脾气表现组', settingsHtml.includes('data-lianxi-group="emotion"') && settingsHtml.includes('情绪灵敏度'))
check('英文情绪与脾气文案完整', /Emotion &(?:amp; )?temperament/.test(englishSettingsHtml) && englishSettingsHtml.includes('Live mood anchor'))
check('有时段组', settingsHtml.includes('data-lianxi-group="windows"'))
check('有预算组', settingsHtml.includes('data-lianxi-group="budget"'))
check('有语义嵌入组（含云端密钥块与测试按钮）',
  settingsHtml.includes('data-lianxi-group="embed"')
  && settingsHtml.includes('data-lianxi-group="secret-embed"')
  && settingsHtml.includes('data-lianxi-embed-test="true"'))
check('时段组含时区输入框', settingsHtml.includes('时区（IANA'))
check('有自动全量备份组', settingsHtml.includes('data-lianxi-group="backup"'))
check('画图组含协议选择（openai/dashscope）', settingsHtml.includes('value="dashscope"'))
check('预算组含意志力上限、睡眠独立预算和分桶份额',
  settingsHtml.includes('每日意志力上限') && settingsHtml.includes('睡眠独立预算') && settingsHtml.includes('内循环（muse）'))
check('有治理组', settingsHtml.includes('data-lianxi-group="governance"'))
check('有密钥组', settingsHtml.includes('data-lianxi-group="secret"'))
check('持续进化标了 danger', settingsHtml.includes('data-lianxi-switch="danger"'))
check('开关用 role=switch', settingsHtml.includes('role="switch"'))
check('开关有 aria-checked', settingsHtml.includes('aria-checked="true"'))
check('密钥显示未配置', settingsHtml.includes('data-lianxi-secret-state="missing"'))
check('密钥输入框是 password', settingsHtml.includes('type="password"'))
check('没有明文密钥回显', !settingsHtml.includes('sk-'))
// 两个 NumberRow 各自独立：深度整理时刻和每日上限不能共用一份 state。
check('每日上限显示 30', settingsHtml.includes(`value="${realStatus.config.dailyLimit}"`),
  [...settingsHtml.matchAll(/<input[^>]*type="number"[^>]*>/g)].map((m) => m[0]).join(' | '))
check('深度整理时刻显示 4', settingsHtml.includes(`value="${realStatus.config.deepTidyHour}"`))
check('时段组有四个可编辑的原生时间输入，已有值完整',
  ['quietStart','quietEnd','speakStart','speakEnd'].every(key => settingsHtml.includes('type="time" name="'+key+'"')
    && settingsHtml.includes('value="'+realStatus.config[key]+'"')))
check('时段说明包含跨午夜与空时段的语义', settingsHtml.includes('次日结束') && settingsHtml.includes('起止相同则时段为空'))
check('英文时段与参数建议文案完整', englishSettingsHtml.includes('Quiet hours') && englishSettingsHtml.includes('Proactive contact')
  && englishSettingsHtml.includes('Save hours') && englishSettingsHtml.includes('Human approval is required')
  && englishSettingsHtml.includes('Code never changes automatically') && !englishSettingsHtml.includes('edit her own code'))
check('写闸下拉有三个档位',
  settingsHtml.includes('>warn<') && settingsHtml.includes('>enforce<') && settingsHtml.includes('>off<'))
check('设置面板已挂载模型接口工作台（自定义渠道/自定义请求地址/自定义请求头/获取模型/测试调用/保存连接）',
  settingsHtml.includes('data-lianxi-channel-bar="true"')
  && settingsHtml.includes('自定义请求地址（API 地址）')
  && settingsHtml.includes('data-lianxi-custom-headers="true"')
  && settingsHtml.includes('data-lianxi-fetch-models="true"')
  && settingsHtml.includes('data-lianxi-model-test="true"')
  && settingsHtml.includes('data-lianxi-model-connect="true"'))
check('设置面板去除了重叠的独立密钥子标签页（密钥已内聚至各自模块卡片中）',
  settingsHtml.includes('data-lianxi-subtab="core"')
  && settingsHtml.includes('data-lianxi-subtab="ai"')
  && settingsHtml.includes('data-lianxi-subtab="gov"')
  && !settingsHtml.includes('data-lianxi-subtab="keys"'))

// ---------- 5. 引擎不可用时的渲染 ----------
console.log('\n[5] 引擎不可用时')
MiniReact.resetInstances()
globalThis.fetch = async () => ({ json: async () => ({ ok: false, reason: 'engine-unavailable' }) })
const downStatus = await renderSettled(StatusBody, { t })
check('状态面板不白屏', downStatus.includes('data-lianxi-status="loading"'))
check('状态面板说明原因', downStatus.includes('引擎未加载'), downStatus.slice(0, 200))
const downSettings = await renderSettled(SettingsBody, { t })
check('设置面板不白屏', downSettings.includes('data-lianxi-settings="loading"'))

// ---------- 6. 卸载清理 ----------
console.log('\n[6] 卸载')
MiniReact.resetInstances()
globalThis.fetch = async () => ({ json: async () => ({ ok: true, status: realStatus }) })
// 渲染一次让轮询定时器起来，然后卸载，核对定时器被清掉。
let activeTimers = 0
const realSetInterval = globalThis.setInterval
const realClearInterval = globalThis.clearInterval
const liveTimers = new Set()
globalThis.setInterval = (fn, ms) => {
  const id = realSetInterval(fn, ms)
  liveTimers.add(id)
  activeTimers++
  return id
}
globalThis.clearInterval = (id) => {
  liveTimers.delete(id)
  activeTimers--
  return realClearInterval(id)
}
const mounted = await renderSettled(StatusBody, { t })
check('挂载后起了轮询定时器', liveTimers.size > 0, `实际 ${liveTimers.size}`)
MiniReact.unmountAll()
check('卸载后定时器被清掉', liveTimers.size === 0, `还剩 ${liveTimers.size}`)
globalThis.setInterval = realSetInterval
globalThis.clearInterval = realClearInterval
void activeTimers

// ---------- 收尾 ----------
instance.stop()
rmSync(dataRoot, { recursive: true, force: true })
console.log(`\n结果：${passed} 通过，${failed} 失败\n`)
process.exit(failed === 0 ? 0 : 1)
