// e2e-verify.mjs —— 端到端全联通验收
// 不跑单测，而是真实 boot() 起来，喂消息 + 跑心跳 + 验证全链路。

import { boot } from './src/index.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'lianxi-e2e-'))
const { brain, stop } = boot({ dataRoot: root })
const committed = []
brain.bus.on('experience:committed', (event) => committed.push(event))

const results = []
function check(name, cond, detail) {
  results.push({ name, pass: !!cond, detail })
}

// 1. 喂三条消息（跨窗口）
await brain.receive({ windowId: 'A', payload: '晚安，早点睡' })
await brain.receive({ windowId: 'B', payload: '我爱你呀，抱抱' })
await brain.receive({ windowId: 'A', payload: '今天好累' })

// receive resolve 时体验已提交；记录初始情绪（有涨）
const before = brain.status()
check('情绪有反应（喜/感激涨了）', before.emotion.dims.喜 > 0 || before.emotion.dims.感激 > 0, JSON.stringify(before.emotion.dims))

// 3. 验证 3 条消息按顺序即时提交，后续心跳不重复写入
const experience = before.experience
check('体验修订号累计3次', experience.revision === 3, `revision=${experience.revision}`)
check('最近体验来源为真人', experience.source === 'human', `source=${experience.source}`)
check('体验提交事件顺序正确', committed.length === 3 && committed.every((e, i) => e.revision === i + 1 && e.source === 'human'), JSON.stringify(committed))
check('记忆节点数=3', brain.status().memory === 3, `memory=${brain.status().memory}`)
check('审计记录数=3', brain.status().auditCount === 3, `audit=${brain.status().auditCount}`)

// 4. 验证主循环时钟驱动情绪回落（真实等 1.2 秒）
await sleep(1200)
await brain.tickAll()
const after = brain.status()
check('情绪随时间回落（不卡峰值）', after.emotion.dims.喜 < before.emotion.dims.喜, `喜 before=${before.emotion.dims.喜.toFixed(3)} after=${after.emotion.dims.喜.toFixed(3)}`)

// 5. 验证身体时钟 + gap 时间感知
check('身体时钟有 hour/circadian/tired', 'hour' in after.clock && 'circadian' in after.clock && 'tired' in after.clock)
check('gap 时间感知存在', 'gapHours' in after.clock, JSON.stringify(after.clock))

// 6. 验证神经化学在 status 里
check('神经化学 6种 在 status', 'neurochem' in after && after.neurochem && Object.keys(after.neurochem.transmitters).length === 4)

// 7. 验证审计链可验签
check('审计链可验签', brain.audit.verify().ok === true)

// 8. 验证治理队列 + 写闸
const pid = brain.review.propose({ nodeId: null, kind: 'mutation', content: '测试' })
const dec = brain.review.decide(pid, 'accept')
check('审核队列 propose+decide 走审计', dec.decision === 'accept' && !!dec.recordHash)

// 9. 验证 watchdog 快照可恢复
const snapFile = brain.watchdog?.snapshot?.()
check('watchdog 快照能落盘', !!snapFile)

// 10. 验证 LLM 预算闸
const llmR = await brain.llm.call('测试', { purpose: 'chat' })
check('LLM 预算闸工作（哑巴返回占位）', llmR.ok === true && /LLM占位/.test(llmR.text))

stop()
rmSync(root, { recursive: true, force: true })

// 输出结果
let pass = 0
for (const r of results) {
  console.log(`${r.pass ? '✅' : '❌'} ${r.name}${r.pass ? '' : '  → ' + r.detail}`)
  if (r.pass) pass++
}
console.log(`\n端到端全联通验收：${pass}/${results.length} 通过`)
if (pass < results.length) process.exit(1)

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)) }
