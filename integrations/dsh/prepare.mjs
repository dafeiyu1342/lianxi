// 明确选择独立副本的实验入口。目标已存在、来源不符或锚点异常时均拒绝修改。
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const sha = value => createHash('sha256').update(value).digest('hex')
const rc04 = {
  digest: 'cdaa75fcde86dc1e6b7380862b8d38257114bef24338096434b9c570e4058b6c',
  compactionDigest: '00b58e6a36131e4fc07a00509cd5afd45406fde5aa4c10f6475cc4b3669ff747',
}
const versions = new Map([
  ['0.3.0-rc.4', {
    digest: '0fd3fdba8bc06c1b88e364495b93ee19809f6ea55eb9d00ab52268b2dc3c14d0',
    compactionDigest: 'c140eb3624e511c3bae341312a90047511db31628e18a1a33ec428e7fa881e7c',
  }],
  ['0.4.0-rc.1', rc04],
  ['0.4.0-rc.2', rc04],
  ['0.4.1-alpha.1', {
    digest: '8fe136d930208a728fe9dbd31de6833d2f4363185e9dcc3e17b9ec2bea35853d',
    compactionDigest: '76e2a59b017081e42011a4a874a7c51e8e36d479db529fda1869b4edd05b49ae',
  }],
])
const helper = 'lianxi-request.mjs'

function check(root) {
  const manifest = join(root, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  const version = pkg.version
  if (pkg.name !== '@deepseek-ai/dsh' || !versions.has(version) || realpathSync(manifest) !== manifest) {
    throw Error('不支持的 DSH 版本或依赖布局')
  }
  const { digest, compactionDigest } = versions.get(version)
  const require = createRequire(manifest)
  function entry(moduleName, expected) {
    const runtime = join(root, 'node_modules', moduleName)
    const metadata = join(runtime, 'package.json')
    const mod = JSON.parse(readFileSync(metadata, 'utf8'))
    const file = join(runtime, 'lib', 'index.js')
    if (mod.name !== moduleName || mod.version !== version || realpathSync(metadata) !== metadata ||
        realpathSync(file) !== file || require.resolve(moduleName) !== file) throw Error('不支持的 DSH 版本或依赖布局 ' + moduleName)
    const code = readFileSync(file)
    if (sha(code) !== expected) throw Error(moduleName + ' 内容与受测版本不符')
    return { file, code: code.toString('utf8') }
  }
  return {
    version, digest, compactionDigest, pkg,
    loop: entry('@deepseek-ai/dsh-agent-loop', digest),
    compact: entry('@deepseek-ai/dsh-compaction-basic', compactionDigest),
  }
}

function patched(code) {
  function edit(anchor, replacement) {
    if (code.split(anchor).length !== 2) throw Error('AgentLoop 锚点缺失或重复')
    code = code.replace(anchor, () => replacement)
  }
  // 首步只取一条 next-turn。消费重放或过期主动稿后，沿用宿主正常的队尾检查。
  const empty = 'if (phase.step === 0 && decision.messages.length === 0) {\n\t\t\t\t\tturnEnds = { kind: "completed" };'
  edit(empty + '\n\t\t\t\t\treturn false;', empty + '\n\t\t\t\t\tbreak;')
  edit('const assembly = await this.loopCtx.systemPrompt.assemble({',
    'const assembly = await this.loopCtx.systemPrompt.assemble({\n\t\t\tlianxiRequest: preparing,')
  edit('const sections = renderContextSections(this.loopCtx.systemPrompt.refreshContext(assembly, {',
    'const brief = requestBrief(this.session.id, {signal, turn});\n\t\t\tconst sections = renderContextSections(this.loopCtx.systemPrompt.refreshContext(assembly, {\n\t\t\t\tlianxiRequest: brief.slot,')
  edit('}, startsRequestSeries, signal);', '}, startsRequestSeries, signal, brief);')
  edit('buildRequest(config, preparedCall, tools, position, startsRequestSeries, signal) {',
    'buildRequest(config, preparedCall, tools, position, startsRequestSeries, signal, brief) {')
  edit('const boundaryMessages = session.deriveMessages();', 'const boundaryMessages = brief.project(session.deriveMessages(), surfaceGeneration);')
  return 'import { preparing, requestBrief } from "./' + helper + '";\n' + code
}

// 自动、手动和失败重试都经这里取摘要输入。只改临时数组，不碰原事件或区间边界。
function patchedCompaction(code, version) {
  const shorten = version.startsWith('0.4.') ? 'shortened?.get(seq) ?? ' : ''
  const region = 'shadowedSeqs.map((seq) => ' + shorten + 'session.deriveEventMessage(session.eventAt(seq))).filter((message) => message !== null)'
  const anchor = 'const regionMessages = ' + region + ';'
  if (code.split(anchor).length !== 2) throw Error('CompactionBasic 锚点缺失或重复')
  return 'import { withoutPrevious } from "../../dsh-agent-loop/lib/' + helper + '";\n' +
    code.replace(anchor, 'const regionMessages = withoutPrevious(' + region + ');')
}

const [input, output] = process.argv.slice(2)
if (process.argv.length !== 4 || !input || !output) {
  throw Error('用法 node integrations/dsh/prepare.mjs --verify-host <DSH 目录> 或 <DSH 目录> <新副本目录>')
}
// 只有要启动 CLI 的试装才检查宿主的 Node 版本。独立引擎与离线生成副本不受影响。
if (input === '--verify-host') {
  const host = realpathSync(output)
  const { version, pkg } = check(host)
  const bin = join(host, 'lib/bin.js')
  if (pkg.bin?.dsh !== 'lib/bin.js' || realpathSync(bin) !== bin || typeof pkg.engines?.node !== 'string') {
    throw Error('DSH 启动入口或运行时声明不完整')
  }
  const require = createRequire(join(host, 'package.json'))
  if (!require('semver').satisfies(process.version, pkg.engines.node)) {
    throw Error('请先升级 Node.js。DSH ' + version + ' 要求 ' + pkg.engines.node + '，当前为 ' + process.version)
  }
  console.log('已核对 DSH ' + version + '、请求入口和压缩器，Node.js ' + process.version)
  process.exit(0)
}
const source = realpathSync(input)
const destination = join(realpathSync(dirname(resolve(output))), basename(resolve(output)))
const project = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
for (const dir of [source, project]) {
  if (destination === dir || destination.startsWith(dir + sep)) throw Error('目标须在源安装和仓库之外')
}
const original = check(source)
const { version, digest, compactionDigest } = original
const next = patched(original.loop.code)
const compact = patchedCompaction(original.compact.code, version)
const extra = readFileSync(new URL('../../panel/src/' + helper, import.meta.url))
// 独占新目录，绝不对已有目录执行覆盖、清空、安装或卸载。
mkdirSync(destination, { mode: 0o700 })
for (const entry of readdirSync(source)) {
  cpSync(join(source, entry), join(destination, entry), {
    recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true,
  })
}
const copy = check(destination)
if (copy.version !== version) throw Error('复制期间宿主版本变化')
const helperFile = join(dirname(copy.loop.file), helper)
writeFileSync(helperFile, extra, { flag: 'wx' })
writeFileSync(copy.loop.file, next)
writeFileSync(copy.compact.file, compact)
for (const [file, content] of [[helperFile, extra], [copy.loop.file, next], [copy.compact.file, compact]]) {
  if (sha(readFileSync(file)) !== sha(content)) throw Error('副本校验失败')
}
if (check(source).version !== version) throw Error('复制期间宿主版本变化')
console.log(JSON.stringify({ copy: destination, version, original: digest, patched: sha(next), helper: sha(extra),
  compaction: { original: compactionDigest, patched: sha(compact) } }))
