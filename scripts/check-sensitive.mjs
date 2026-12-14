// scripts/check-sensitive.mjs
// 提交前的敏感信息扫描。只查「通用」模式——密钥、私钥、个人目录的绝对路径、邮箱、内网 IP——
// 个人/项目专属的字样（人名、内部称呼）不写在公开仓库里：把它们逐行写进一个私有文件，
// 用环境变量 SENSITIVE_DENYLIST=/path/to/file 指过来（每行一个正则，# 开头是注释）。
//
// 用法：node scripts/check-sensitive.mjs [仓库根目录]    命中任何一条退出码 1。
// 某一行确实是故意的（比如文档里举例的路径）：在行尾加注释 `sensitive-ok`。

import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// bench/：本地记忆评测的工作目录（数据集/输出带本机绝对路径，不是发布内容），不扫
const SKIP_DIRS = new Set(['.git', 'node_modules', 'bench'])
const TEXT = /\.(js|mjs|cjs|json|md|yml|yaml|svg|txt|html|css|sh)$|^(LICENSE|\.gitignore|\.nvmrc)$/
const MAX_BYTES = 2 * 1024 * 1024

// 测试里故意写的假密钥：含这些词的 token 不算
const FAKE = /fake|test|demo|example|plaintext|abcdef|123456|xxxx|from-panel|placeholder|dummy/i

export const PATTERNS = [
  { id: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, fake: false },
  { id: 'api-key', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|tvly-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,})/, fake: true },
  { id: 'home-path', re: /(?:\/root\/|\/home\/[A-Za-z0-9._-]+\/|\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\)/, fake: false },
  { id: 'email', re: /\b[A-Za-z0-9._%+-]+@(?!example\.(?:com|org|net)|users\.noreply\.github\.com|example\.invalid)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, fake: false },
  { id: 'ipv4', re: /\b(?!127\.0\.0\.1\b|0\.0\.0\.0\b|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.)(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/, fake: false },
]

function loadDenylist(path) {
  if (!path || !existsSync(path)) return []
  return readFileSync(path, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => ({ id: 'denylist', re: new RegExp(l), fake: false }))
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const p = join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) yield* walk(p)
    else if (st.size <= MAX_BYTES && TEXT.test(name)) yield p
  }
}

/** 扫描目录，返回命中列表 [{ file, line, id, text }]。 */
export function scan(root, { denylist = process.env.SENSITIVE_DENYLIST } = {}) {
  const patterns = [...PATTERNS, ...loadDenylist(denylist)]
  const hits = []
  for (const file of walk(root)) {
    const rel = relative(root, file)
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/sensitive-ok/.test(line)) return
      for (const { id, re, fake } of patterns) {
        const m = line.match(re)
        if (!m) continue
        if (fake && FAKE.test(m[0])) continue
        hits.push({ file: rel, line: i + 1, id, text: line.trim().slice(0, 120) })
      }
    })
  }
  return hits
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'))
  const hits = scan(root)
  const extra = process.env.SENSITIVE_DENYLIST && existsSync(process.env.SENSITIVE_DENYLIST) ? '（含私有名单）' : '（仅通用模式；个人字样请用 SENSITIVE_DENYLIST 指向私有名单）'
  if (hits.length === 0) console.log(`敏感信息扫描：0 命中 ${extra}`)
  else {
    console.error(`敏感信息扫描：${hits.length} 处命中：`)
    for (const h of hits) console.error(`  ${h.file}:${h.line} [${h.id}] ${h.text}`)
    process.exit(1)
  }
}
