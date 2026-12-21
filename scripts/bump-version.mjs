// scripts/bump-version.mjs
// 一次改全所有地方的版本号，免得漏改：
//   更新四份包清单、锁文件两处根版本及 README 和安装文档的版本标记。
//   CHANGELOG 保留顶部未发布标题，将已有内容结转到新版本。
// 用法：node scripts/bump-version.mjs 0.3.0 [仓库根目录]
// 改完会自己跑一遍一致性检查。

import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { SEMVER, MARKED_FILES, LOCKFILE, OLD_PLACEHOLDER, changelogSections, versionFiles, checkVersions } from './check-version.mjs'

/** 今天的日期（本地时区）：发版日期按人所在时区，不用 UTC（UTC 会差一天）。 */
export function todayLocal(d = new Date()) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}

function releaseNotes(original, next, date) {
  const text = original.replace(OLD_PLACEHOLDER, '')
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const header = `## [${next}] - ${date}`
  const sections = changelogSections(text)
  const [first, second] = sections
  const pending = sections.filter(s => s.pending)
  const released = sections.filter(s => !s.pending)
  if (pending.length > 1 || released.slice(1).some(s => s.name === next)) {
    throw new Error('CHANGELOG.md 未发布节重复，或目标版本已经在历史记录中')
  }
  if (!first) return (text.trimEnd() ? text.trimEnd() + nl + nl : '') + header + nl
  const prefix = text.slice(0, first.index)
  if (pending.length && !first.pending) {
    // 修复旧脚本把新版本插到未发布之前的布局。已写好的两节正文各自保留。
    if (!second?.pending || first.name !== next) throw new Error('CHANGELOG.md 的未发布节应置于首位')
    const rest = text.slice(sections[2]?.index ?? text.length)
    if (!first.body.trim()) return prefix + second.title + nl + nl + first.title + second.body + rest
    return prefix + second.title + second.body.trimEnd() + nl + nl + first.title + first.body + rest
  }
  // 重复执行不得改发版日期，或把新写的未发布内容挪入已发布版本。
  if (released[0]?.name === next) return text
  if (first.pending) {
    const body = text.slice(first.index + first.title.length)
    return prefix + first.title + nl + nl + header + (body.startsWith(nl + nl) ? body : nl + (body || nl))
  }
  return prefix + header + nl + nl + text.slice(first.index)
}

export function bump(root, next, { date = todayLocal() } = {}) {
  if (typeof next !== 'string' || !SEMVER.test(next)) throw new Error(`版本号必须是 x.y.z（可带 -预发布后缀）：${next}`)
  // 先读取和检查全部目标，避免锁文件或变更记录有误时已经写了部分包清单。
  const changes = []
  function plan(rel, transform) {
    const path = join(root, rel)
    const old = readFileSync(path, 'utf8')
    const updated = transform(old)
    if (updated !== old) changes.push({ path, updated })
  }
  for (const rel of versionFiles(root)) {
    plan(rel, text => {
      let pkg
      try { pkg = JSON.parse(text) } catch { throw new Error(`${rel} 不是有效的 JSON`) }
      if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw new Error(`${rel} 缺少包清单`)
      if (rel === LOCKFILE) {
        const base = pkg.packages?.['']
        if (!base || typeof base !== 'object' || Array.isArray(base)) throw new Error(`${rel} 缺少 packages[""] 根包`)
        base.version = next
      }
      pkg.version = next
      return JSON.stringify(pkg, null, 2) + '\n'
    })
  }
  for (const rel of MARKED_FILES) {
    plan(rel, text => {
      const mark = /<!--v-->[^<]*<!--\/v-->/g
      if (!text.match(mark)) throw new Error(`${rel} 缺少 <!--v--> 标记`)
      return text.replace(mark, `<!--v-->${next}<!--/v-->`)
    })
  }
  plan('CHANGELOG.md', text => releaseNotes(text, next, date))
  for (const { path, updated } of changes) writeFileSync(path, updated)
  return checkVersions(root)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const next = process.argv[2]
  const root = resolve(process.argv[3] ?? join(import.meta.dirname, '..'))
  if (!next) { console.error('用法：node scripts/bump-version.mjs <x.y.z> [仓库根目录]'); process.exit(2) }
  try {
    const r = bump(root, next)
    if (!r.ok) { console.error('改完仍不一致：\n  ' + r.problems.join('\n  ')); process.exit(1) }
    console.log(`版本已改为 ${next}。请核对 CHANGELOG.md 中对应的发布说明。`)
  } catch (e) { console.error(e.message); process.exit(2) }
}
