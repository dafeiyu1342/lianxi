// 面板优先加载内嵌引擎，发布前逐字节核对源码和随附的测试。
// 用法：node scripts/check-engine.mjs [仓库根目录]
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] ?? join(import.meta.dirname, '..'))
const source = join(root, 'engine/src')
const bundled = join(root, 'panel/engine/src')

function files(dir, prefix = '', result = new Set()) {
  for (const entry of readdirSync(join(dir, prefix), { withFileTypes: true })) {
    const path = join(prefix, entry.name)
    if (entry.isDirectory()) files(dir, path, result)
    else if (entry.isFile()) result.add(path)
    else throw new Error('不能核对非常规文件 ' + join(dir, path))
  }
  return result
}

try {
  const expected = files(source)
  const actual = files(bundled)
  const problems = []
  for (const path of [...new Set([...expected, ...actual])].sort()) {
    if (!actual.has(path)) problems.push('内嵌缺少 ' + path)
    else if (!expected.has(path)) problems.push('内嵌多出 ' + path)
    else if (!readFileSync(join(source, path)).equals(readFileSync(join(bundled, path)))) {
      problems.push('内容不同 ' + path)
    }
  }
  if (problems.length) {
    console.error('engine/src 与 panel/engine/src 不一致\n' + problems.join('\n'))
    process.exitCode = 1
  } else console.log('内嵌引擎一致，共 ' + expected.size + ' 个文件')
} catch (error) {
  console.error('引擎检查失败 ' + error.message)
  process.exitCode = 1
}
