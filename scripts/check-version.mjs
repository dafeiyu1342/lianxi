// scripts/check-version.mjs
// 版本号一致性检查：根 package.json 是唯一来源，其余地方必须和它一致。
//   各发布包、引擎锁文件中的两处根版本、CHANGELOG.md 最新发布节、
//   README.md 和 docs/INSTALL.md 里的 <!--v-->x.y.z<!--/v--> 标记。
// 用法：node scripts/check-version.mjs [仓库根目录]    不一致时退出码 1。

import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
const MARK = /<!--v-->([^<]*)<!--\/v-->/g
export const MARKED_FILES = ['README.md', 'docs/INSTALL.md']

export const LOCKFILE = 'engine/package-lock.json'
export const OLD_PLACEHOLDER = /^-[ \t]+（待填写：这一版改了什么）[ \t]*(?:\r?\n|$)/gm

// 完整源码树应包含内嵌引擎与 npm 锁文件。仅有三个包清单的旧版小型夹具仍可独立检查。
export function versionFiles(root) {
  const files = ['package.json', 'engine/package.json', 'panel/package.json']
  const full = existsSync(join(root, 'engine/src'))
  if (full || existsSync(join(root, 'panel/engine'))) files.push('panel/engine/package.json')
  if (full || existsSync(join(root, LOCKFILE))) files.push(LOCKFILE)
  return files
}

// 只认独立二级标题，正文里提到版本号不算新的一节。
export function changelogSections(text) {
  const headings = [...text.matchAll(/^##[ \t]+\[([^\]\r\n]+)\][^\r\n]*/gm)]
  return headings.map(({ index, 0: title, 1: raw }, i) => ({
    index, title, name: raw.trim(), pending: /^(未发布|unreleased)$/i.test(raw.trim()),
    body: text.slice(index + title.length, headings[i + 1]?.index),
  }))
}

/** 收集仓库里每一处声明的版本号。 */
export function collectVersions(root) {
  const found = []
  for (const rel of versionFiles(root)) {
    const p = join(root, rel)
    let pkg
    if (existsSync(p)) {
      try { pkg = JSON.parse(readFileSync(p, 'utf8')) }
      catch { found.push({ where: rel + '（无法读取 JSON）', version: undefined }); continue }
    }
    found.push({ where: rel, version: pkg?.version })
    if (rel === LOCKFILE) found.push({ where: rel + '#packages[""].version', version: pkg?.packages?.['']?.version })
  }
  const cl = join(root, 'CHANGELOG.md')
  // 允许最前面有一节「未发布 / Unreleased」（记录还没发版的工作，标准 changelog 惯例）；
  // 版本号一致性比对的是第一节**已发布**的版本，未发布那节跳过。
  let clVer
  if (existsSync(cl)) {
    const sections = changelogSections(readFileSync(cl, 'utf8'))
    clVer = sections.find(s => !s.pending)?.name
  }
  found.push({ where: 'CHANGELOG.md（最新一节）', version: clVer })
  for (const rel of MARKED_FILES) {
    const p = join(root, rel)
    const marks = existsSync(p) ? [...readFileSync(p, 'utf8').matchAll(MARK)].map((x) => x[1]) : []
    if (marks.length === 0) found.push({ where: `${rel}（缺少 <!--v--> 标记）`, version: undefined })
    marks.forEach((v, i) => found.push({ where: `${rel}#${i + 1}`, version: v }))
  }
  return found
}

/** 返回 { ok, expected, problems[] }；expected 取根 package.json。 */
export function checkVersions(root) {
  const found = collectVersions(root)
  const expected = found[0].version
  const problems = []
  const path = join(root, 'CHANGELOG.md')
  if (existsSync(path)) {
    const text = readFileSync(path, 'utf8')
    const sections = changelogSections(text)
    if (sections.some((s, i) => s.pending && i !== 0)) problems.push('CHANGELOG.md 的未发布节只能出现一次并置于首位')
    if (sections.filter(s => s.name === expected).length > 1) problems.push('CHANGELOG.md 的当前版本节重复')
    if (text.match(OLD_PLACEHOLDER)) problems.push('CHANGELOG.md 仍有待填写占位内容')
  }
  if (typeof expected !== 'string' || !SEMVER.test(expected)) problems.push(`根 package.json 的版本不是合法的 x.y.z：${expected}`)
  for (const f of found.slice(1)) if (f.version !== expected) problems.push(`${f.where}：${f.version ?? '（没有）'}，应为 ${expected}`)
  return { ok: problems.length === 0, expected, problems }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'))
  const r = checkVersions(root)
  if (r.ok) console.log(`版本一致：${r.expected}`)
  else { console.error('版本不一致：\n  ' + r.problems.join('\n  ')); process.exit(1) }
}
