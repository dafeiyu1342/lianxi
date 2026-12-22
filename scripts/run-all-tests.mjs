// scripts/run-all-tests.mjs
// 把所有测试连起来跑一遍，最后打印汇总：
//   tests/    检查脚本和独立插件包的隔离测试
//   engine/   node --test（单元/集成）+ e2e-verify.mjs（进程内端到端）
//   panel/    npm test（多个套件，在假浏览器里跑，不是真浏览器）
// 全部在进程内/假环境里跑——这不是在真实 DSH 里装机运行。
// 用法：node scripts/run-all-tests.mjs    任何一项失败退出码 1。

import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', env: { ...process.env, NODE_NO_WARNINGS: '1' } })
const out = (r) => `${r.stdout ?? ''}\n${r.stderr ?? ''}`
// 统计测试结果：Node 24 输出 `ℹ pass 12`，Node 22 输出 `# pass 12`，两种都要认
const num = (text, re) => {
  const m = text.match(re)
  return m ? Number(m[1]) : null
}
const passed = (text) => num(text, /^\s*[ℹ#]\s+pass (\d+)/m)
const failed = (text) => num(text, /^\s*[ℹ#]\s+fail (\d+)/m)
const skipped = (text) => num(text, /^\s*[ℹ#]\s+skipped (\d+)/m)
const totals = (r) => [passed, failed, skipped].map((fn, i) =>
  String(fn(out(r)) ?? '?') + ' ' + ['通过', '失败', '跳过'][i]).join(' / ')

const results = []
const add = (name, r, summary) => {
  results.push({ name, ok: r.status === 0, summary })
  console.log(`${r.status === 0 ? 'PASS' : 'FAIL'}  ${name}  ${summary}`)
  if (r.status !== 0) {
    const text = out(r)
    // 失败时优先打印「失败的测试」本身：TAP 的 not ok 行 + node:test 的 ✖ 块 + 断言详情。
    // 只打最后 40 行会把排在中间的失败测试盖掉（v1.2.0 首推 CI 红时就没抓到失败测试名）。
    const lines = text.split('\n')
    // TAP 的 # Subtest 包含所有成功项，会把排在第 60 项之后的真实失败挤出摘要。
    const notOk = lines.filter((l) => /^\s*(?:not ok\b|✖|FAIL\b|test at |location:|error:)|\b\w*Error(?: \[\w+\])?:/.test(l))
    const tail = lines.slice(-40).join('\n')
    if (notOk.length > 0) console.log(notOk.slice(0, 60).join('\n'))
    else console.log(tail)
  }
}

{ const r = run(process.execPath, ['scripts/check-version.mjs'], root); add('版本一致性', r, out(r).trim().split('\n')[0]) }
{ const r = run(process.execPath, ['scripts/check-sensitive.mjs'], root); add('敏感信息扫描', r, out(r).trim().split('\n')[0]) }
{ const r = run(process.execPath, ['scripts/check-engine.mjs'], root); add('内嵌引擎', r, out(r).trim().split('\n')[0]) }
{
  const files = readdirSync(join(root, 'tests')).filter((file) => file.endsWith('.test.mjs')).sort()
  if (!files.length) throw new Error('tests/ 缺少根目录回归测试')
  const r = run(process.execPath, ['--test', ...files.map((file) => join('tests', file))], root)
  add('脚本与独立插件包', r, totals(r))
}
{ const r = run(process.execPath, ['--test'], join(root, 'engine')); add('engine 单元/集成', r, totals(r)) }
// 引擎套件连着跑第二遍：专门用来抓「只在特定机器时序/进程状态才出现」的抖动测试。
// v0.2.1 的 CI 就是这种情况——本地单跑一次全绿，CI 上随机一个 job 红。不做自动重试：
// 重试会把抖动藏起来，而这里的声明是「只跑了测试」，测试必须诚实反映稳定与否。
{ const r = run(process.execPath, ['--test'], join(root, 'engine')); add('engine 二跑（抓抖动）', r, totals(r)) }
{
  const r = run(process.execPath, ['scripts/refactor-replay.mjs'], root)
  add('情绪和记忆回放', r, out(r).split('\n').find((line) => line.startsWith('汇总')) || '未取得汇总')
}
{
  const r = run(process.execPath, ['scripts/context-samples.mjs'], root)
  add('回复上下文', r, r.status === 0 ? '6 个场景通过，未调用外部模型' : '上下文断言失败')
}
{
  const r = run(process.execPath, ['scripts/experience-trace.mjs'], root)
  add('连续经历', r, r.status === 0 ? '10 个事件，从私聊到工作和次日重启' : '连续经历断言失败')
}
{
  const r = run(process.execPath, ['scripts/emotion-trace.mjs'], root)
  add('情绪轨迹', r, r.status === 0 ? '6 组合成输入和静置回落' : '轨迹断言失败')
}
{
  const r = run(process.execPath, ['scripts/regulation-trace.mjs'], root)
  add('身体与关系联动', r, r.status === 0 ? '6 组离线回放' : '联动断言失败')
}
{
  const r = run(process.execPath, ['scripts/memory-trace.mjs'], root)
  add('五层记忆与事项状态', r, r.status === 0 ? '6 个合成场景，含原窗按需翻档' : '沉淀回放失败')
}
{
  const r = run(process.execPath, ['scripts/continuity-trace.mjs'], root)
  add('回复、成长与主动联系', r, r.status === 0 ? '6 组离线回放，传输使用模拟回执' : '连续性断言失败')
}
{ const r = run(process.execPath, ['e2e-verify.mjs'], join(root, 'engine')); add('engine e2e（进程内）', r, out(r).trim().split('\n').pop()) }
{
  const r = run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['test', '--silent'], join(root, 'panel'))
  // 面板套件有三种输出格式，都要认：
  //   「结果：N 通过，M 失败」（手写 check 的套件）
  //   「N 通过 / M 失败」（cognition-live）
  //   node:test 的「ℹ pass N / ℹ fail M」（cognition / work-note / nerve，每个算一个套件）
  const counts = [...out(r).matchAll(/^结果：(\d+) 通过，(\d+) 失败/gm)].map((m) => [Number(m[1]), Number(m[2])])
  for (const m of out(r).matchAll(/^(?:[^:\n]+:\s*)?(\d+) 通过 \/ (\d+) 失败/gm)) counts.push([Number(m[1]), Number(m[2])])
  // node:test 的输出格式：Node 24 是 `ℹ pass N`，Node 22 是 `# pass N`，两种都要认（cognition / work-note / nerve）
  const ntPass = [...out(r).matchAll(/^\s*[ℹ#]\s+pass (\d+)/gm)].map((m) => Number(m[1]))
  const ntFail = [...out(r).matchAll(/^\s*[ℹ#]\s+fail (\d+)/gm)].map((m) => Number(m[1]))
  // 每个 node:test 套件输出一组 pass/fail；pass 和 fail 各成一行，按出现顺序配对（pass 在前）。
  for (let i = 0; i < ntPass.length; i++) counts.push([ntPass[i], ntFail[i] ?? 0])
  add('panel（假浏览器）', r, `${counts.length} 个套件，${counts.reduce((a, c) => a + c[0], 0)} 项通过 / ${counts.reduce((a, c) => a + c[1], 0)} 项失败`)
}

const bad = results.filter((x) => !x.ok)
console.log(`\n${bad.length === 0 ? '全部通过' : `失败 ${bad.length} 项：${bad.map((x) => x.name).join('、')}`}（Node ${process.version}；仅在进程内/假环境里跑过，未实际装机）`)
process.exit(bad.length === 0 ? 0 : 1)
