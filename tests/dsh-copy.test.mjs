import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = join(import.meta.dirname, '..')
const script = join(root, 'integrations/dsh/prepare.mjs')
const panelHelper = join(root, 'panel/src/lianxi-request.mjs')
const installed = process.env.LIANXI_TEST_DSH_ROOT || resolve(dirname(process.execPath), '../lib/node_modules/@deepseek-ai/dsh')
const loop = 'node_modules/@deepseek-ai/dsh-agent-loop'
const compact = 'node_modules/@deepseek-ai/dsh-compaction-basic'
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const entry = (dir, pkg) => join(dir, pkg, 'lib/index.js')
const prepare = (src, dest) => spawnSync(process.execPath, [script, src, dest], { encoding:'utf8' })

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-copy-'))
  t.after(() => rmSync(dir, { recursive:true, force:true }))
  return { source:join(dir,'source'), copy:join(dir,'copy') }
}

test('独立副本拒绝未受测的宿主和现有目标，不改原目录', t => {
  const { source, copy } = workspace(t)
  mkdirSync(source)
  mkdirSync(copy)
  writeFileSync(join(copy, 'keep'), 'unchanged')
  writeFileSync(join(source, 'package.json'), '{"name":"@deepseek-ai/dsh","version":"other"}')
  assert.match(prepare(source, join(source,'nested')).stderr, /目标须在源安装和仓库之外/)
  assert.equal(existsSync(join(source,'nested')), false)
  assert.match(prepare(source, copy).stderr, /不支持的 DSH 版本或依赖布局/)
  assert.equal(readFileSync(join(copy,'keep'),'utf8'), 'unchanged')
})

// 只复制受测的两个入口和清单，不加载宿主服务。可显式指定本地安装包目录。
test('独立副本同时校验 AgentLoop 和压缩器，两个请求边界共用面板的清理逻辑', async t => {
  if (!process.env.LIANXI_TEST_DSH_ROOT && !existsSync(join(installed, 'package.json'))) {
    return t.skip('未安装 DSH，可用 LIANXI_TEST_DSH_ROOT 指向受测版本')
  }
  const { source, copy } = workspace(t)
  mkdirSync(source)
  copyFileSync(join(installed,'package.json'),join(source,'package.json'))
  for (const pkg of [loop, compact]) {
    mkdirSync(join(source,pkg,'lib'), { recursive:true })
    copyFileSync(join(installed,pkg,'package.json'),join(source,pkg,'package.json'))
    copyFileSync(entry(installed,pkg),entry(source,pkg))
  }
  const original = hash(entry(source, loop))
  const originalCompact = hash(entry(source, compact))
  const manifest = join(source, compact, 'package.json')
  const originalManifest = readFileSync(manifest)
  function reject(expected) {
    const result = prepare(source, copy)
    assert.notEqual(result.status, 0, '缺少或改过的运行入口不应生成副本')
    assert.match(result.stderr, expected)
    assert.equal(existsSync(copy), false)
  }
  rmSync(manifest)
  reject(/ENOENT/)
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(originalManifest), version:'other' }))
  reject(/不支持的 DSH 版本或依赖布局/)
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(originalManifest), exports:'./package.json' }))
  reject(/不支持的 DSH 版本或依赖布局/)
  writeFileSync(manifest, originalManifest)
  for (const pkg of [loop, compact]) {
    writeFileSync(entry(source, pkg), '\n', { flag:'a' })
    reject(/内容与受测版本不符/)
    copyFileSync(entry(installed,pkg),entry(source,pkg))
  }
  const result = prepare(source, copy)
  assert.equal(result.status, 0, result.stderr)
  const info = JSON.parse(result.stdout)
  assert.equal(info.original, original)
  assert.equal(info.patched, hash(entry(copy, loop)))
  assert.equal(info.compaction.original, originalCompact)
  assert.equal(info.compaction.patched, hash(entry(copy, compact)))
  const helper = join(copy,loop,'lib/lianxi-request.mjs')
  assert.equal(hash(helper), hash(panelHelper))
  assert.equal(info.helper, hash(panelHelper))
  const code = readFileSync(entry(copy, compact),'utf8')
  const from = code.match(/^import \{ withoutPrevious \} from "([^"]+)";/)
  assert.ok(from)
  const url = new URL(from[1], pathToFileURL(entry(copy, compact)))
  assert.equal(url.href, pathToFileURL(helper).href)
  assert.match(code, /const regionMessages = withoutPrevious\(shadowedSeqs\.map\(.+?\.filter\(\(message\) => message !== null\)\);/)
  const { withoutPrevious, requestBrief } = await import(url)
  const sibling = { name:'fixture', text:'KEEP' }
  const marker = { name:'lianxi:cognition', text:'REMOVE' }
  const snapshot = sections => ({
    role:'user', source:{kind:'runtime-context',form:'snapshot',sections},
    content:[{type:'text', text:'<system-reminder>\nThe following information describes your current session:\n\n'
      + sections.map(s=>s.text).join('\n\n') + '\n</system-reminder>'}],
  })
  const mixed = snapshot([sibling,marker])
  const quote = { ...mixed, source:{kind:'user'} }
  const summary = { ...mixed, source:{kind:'compact-checkpoint'} }
  const call = { role:'assistant', content:[{type:'tool-call',id:'id'}] }
  const reply = { role:'tool', toolCallId:'id', content:mixed.content }
  const history = Object.freeze([snapshot([marker]),mixed,quote,summary,call,reply])
  const before = structuredClone(history)
  const expected = [snapshot([sibling]),quote,summary,call,reply]
  assert.deepEqual(withoutPrevious(history), expected)
  assert.deepEqual(requestBrief('fixture').project(history), expected)
  assert.deepEqual(history, before)
  assert.match(prepare(source, copy).stderr, /EEXIST/)
  assert.equal(hash(entry(copy, compact)), info.compaction.patched)
  assert.equal(hash(entry(source, loop)), original)
  assert.equal(hash(entry(source, compact)), originalCompact)
})

test('原版试装在创建临时目录之前拒绝未知宿主和错误参数', {skip:process.platform==='win32'}, t=>{
  const {source,copy}=workspace(t)
  mkdirSync(source)
  writeFileSync(join(source,'package.json'),'{"name":"@deepseek-ai/dsh","version":"other"}')
  const bundle=copy+'.tgz'
  writeFileSync(bundle,'invalid')
  const preview=join(root,'integrations/dsh/preview.sh')
  const call=(...args)=>spawnSync('bash',[preview,...args],{encoding:'utf8',env:{...process.env,TMPDIR:source}})
  const failed=call('--stock','--check',bundle,source)
  assert.notEqual(failed.status,0)
  assert.match(failed.stderr,/不支持的 DSH 版本或依赖布局/)
  assert.doesNotMatch(failed.stdout,/本次预览目录/)
  assert.equal(call('--stock','--unknown',bundle,source).status,2)
})

test('原版试装先核对真实 DSH 和运行时，校验不会安装或改动宿主', t=>{
  if (!existsSync(join(installed,'package.json'))) return t.skip('未指定完整 DSH')
  const before=[loop,compact].map(name=>hash(entry(installed,name)))
  const check=prepare('--verify-host',installed)
  const manifest=join(installed,'package.json')
  const pkg=JSON.parse(readFileSync(manifest,'utf8'))
  if(!createRequire(manifest)('semver').satisfies(process.version,pkg.engines.node)){
    assert.notEqual(check.status,0)
    assert.match(check.stderr,/请先升级 Node.js/)
  } else {
    assert.equal(check.status,0,check.stderr)
    assert.ok(check.stdout.includes(pkg.version))
    assert.ok(check.stdout.includes(process.version))
    const {source}=workspace(t)
    mkdirSync(source)
    for (const command of ['bash','dirname','realpath','env']) {
      const found=spawnSync('bash',['-c','type -P '+command],{encoding:'utf8'})
      assert.equal(found.status,0)
      symlinkSync(found.stdout.trim(),join(source,command))
    }
    symlinkSync(process.execPath,join(source,'node'))
    const panel=join(source,'panel.tgz')
    writeFileSync(panel,'not an installer')
    const trial=spawnSync('bash',[join(root,'integrations/dsh/preview.sh'),'--stock','--check',panel,installed],
      {encoding:'utf8',env:{...process.env,PATH:source}})
    assert.equal(trial.status,127)
    assert.match(trial.stderr,/pnpm.*PATH/)
    assert.doesNotMatch(trial.stdout,/本次预览目录/)
  }
  assert.deepEqual([loop,compact].map(name=>hash(entry(installed,name))),before)
})
