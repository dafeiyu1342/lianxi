// scripts/check-version.mjs
// 版本号一致性检查：根 package.json 是唯一来源，其余地方必须和它一致。
//   engine/package.json、panel/package.json、CHANGELOG.md 最新一节、
//   README.md 和 docs/INSTALL.md 里的 <!--v-->x.y.z<!--/v--> 标记。
// 用法：node scripts/check-version.mjs [仓库根目录]    不一致时退出码 1。

import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/
const MARK = /<!--v-->([^<]*)<!--\/v-->/g
export const MARKED_FILES = ['README.md', 'docs/INSTALL.md']

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'))

/** 收集仓库里每一处声明的版本号。 */
export function collectVersions(root) {
  const found = []
  for (const rel of ['package.json', 'engine/package.json', 'panel/package.json']) {
    const p = join(root, rel)
    found.push({ where: rel, version: existsSync(p) ? readJson(p).version : undefined })
  }
  const cl = join(root, 'CHANGELOG.md')
  // 允许最前面有一节「未发布 / Unreleased」（记录还没发版的工作，标准 changelog 惯例）；
  // 版本号一致性比对的是第一节**已发布**的版本，未发布那节跳过。
  let clVer
  if (existsSync(cl)) {
    const sections = [...readFileSync(cl, 'utf8').matchAll(/^## \[([^\]]+)\]/gm)].map((x) => x[1].trim())
    clVer = sections.find((s) => !/^(未发布|unreleased)$/i.test(s))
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
  if (!expected || !SEMVER.test(expected)) problems.push(`根 package.json 的版本不是合法的 x.y.z：${expected}`)
  for (const f of found.slice(1)) if (f.version !== expected) problems.push(`${f.where}：${f.version ?? '（没有）'}，应为 ${expected}`)
  return { ok: problems.length === 0, expected, problems }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'))
  const r = checkVersions(root)
  if (r.ok) console.log(`版本一致：${r.expected}`)
  else { console.error('版本不一致：\n  ' + r.problems.join('\n  ')); process.exit(1) }
}
