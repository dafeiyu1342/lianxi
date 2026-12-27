// 明确选择独立副本的实验入口。目标已存在、来源不符或锚点异常时均拒绝修改。
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const version = '0.3.0-rc.4'
const moduleName = '@deepseek-ai/dsh-agent-loop'
const sha = value => createHash('sha256').update(value).digest('hex')
const digest = '0fd3fdba8bc06c1b88e364495b93ee19809f6ea55eb9d00ab52268b2dc3c14d0'
const helper = 'lianxi-request.mjs'

function check(root) {
  const manifest = join(root, 'package.json')
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  const runtime = join(root, 'node_modules', moduleName)
  const loop = JSON.parse(readFileSync(join(runtime, 'package.json'), 'utf8'))
  const file = join(runtime, 'lib', 'index.js')
  if (pkg.name !== '@deepseek-ai/dsh' || loop.name !== moduleName ||
      pkg.version !== version || loop.version !== version || realpathSync(file) !== file ||
      createRequire(manifest).resolve(moduleName) !== file) throw Error('不支持的 DSH 版本或依赖布局')
  const code = readFileSync(file, 'utf8')
  if (sha(code) !== digest) throw Error('AgentLoop 内容与受测版本不符')
  return { file, code }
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

const [input, output] = process.argv.slice(2)
if (process.argv.length !== 4 || !input || !output) {
  throw Error('用法 node integrations/dsh/prepare.mjs <已安装的 DSH 目录> <尚不存在的副本目录>')
}
const source = realpathSync(input)
const destination = join(realpathSync(dirname(resolve(output))), basename(resolve(output)))
const project = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
for (const dir of [source, project]) {
  if (destination === dir || destination.startsWith(dir + sep)) throw Error('目标须在源安装和仓库之外')
}
const original = check(source)
const next = patched(original.code)
const extra = readFileSync(new URL(helper, import.meta.url))
// 独占新目录，绝不对已有目录执行覆盖、清空、安装或卸载。
mkdirSync(destination, { mode: 0o700 })
for (const entry of readdirSync(source)) {
  cpSync(join(source, entry), join(destination, entry), {
    recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true,
  })
}
const copy = check(destination)
writeFileSync(join(dirname(copy.file), helper), extra, { flag: 'wx' })
writeFileSync(copy.file, next)
if (sha(readFileSync(copy.file)) !== sha(next)) throw Error('副本校验失败')
check(source)
console.log(JSON.stringify({ copy: destination, version, original: digest, patched: sha(next), helper: sha(extra) }))
