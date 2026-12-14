// tests/scripts.test.mjs —— 版本同步与敏感信息检查脚本的自测。
// 用临时目录搭出最小仓库，验证「一致时通过、不一致/命中时失败」，以及 bump 一次改全。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { checkVersions, collectVersions } from '../scripts/check-version.mjs'
import { bump, todayLocal } from '../scripts/bump-version.mjs'
import { scan } from '../scripts/check-sensitive.mjs'

const SCRIPTS = join(import.meta.dirname, '..', 'scripts')
// 测试夹具里要出现“个人目录的绝对路径”：运行时拼出来，源码里不留字面量（否则本仓库自己的扫描会拦下这个测试文件）
const HOME_ROOT = '/' + 'ro' + 'ot' + '/'

function repo(version = '1.2.3', over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-scripts-'))
  mkdirSync(join(root, 'engine')); mkdirSync(join(root, 'panel')); mkdirSync(join(root, 'docs'))
  const pkg = (v) => JSON.stringify({ name: 'x', version: v }, null, 2) + '\n'
  writeFileSync(join(root, 'package.json'), pkg(over.root ?? version))
  writeFileSync(join(root, 'engine/package.json'), pkg(over.engine ?? version))
  writeFileSync(join(root, 'panel/package.json'), pkg(over.panel ?? version))
  writeFileSync(join(root, 'CHANGELOG.md'), `# Changelog\n\n## [${over.changelog ?? version}] - 2026-01-01\n\n- init\n`)
  writeFileSync(join(root, 'README.md'), `版本 <!--v-->${over.readme ?? version}<!--/v-->\n`)
  writeFileSync(join(root, 'docs/INSTALL.md'), `装 <!--v-->${over.install ?? version}<!--/v-->\n`)
  return root
}
const cleanup = (r) => rmSync(r, { recursive: true, force: true })

test('版本一致时通过，并收集到每一处', () => {
  const r = repo()
  const res = checkVersions(r)
  assert.equal(res.ok, true)
  assert.equal(res.expected, '1.2.3')
  assert.equal(collectVersions(r).length, 6, '三个 package.json + CHANGELOG + 两个标记')
  cleanup(r)
})

test('CHANGELOG 最前面有一节「未发布」时，比对的是第一节已发布的版本', () => {
  const r = repo('1.2.3')
  writeFileSync(join(r, 'CHANGELOG.md'), '# Changelog\n\n## [未发布]\n\n- 还没发版的工作\n\n## [1.2.3] - 2026-01-01\n\n- init\n')
  const res = checkVersions(r)
  assert.equal(res.ok, true, '未发布那节跳过，已发布的 1.2.3 对得上')
  assert.equal(collectVersions(r).length, 6, '仍然只算一处 CHANGELOG 版本')
  writeFileSync(join(r, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n- wip\n\n## [9.9.9] - 2026-01-01\n\n- init\n')
  assert.equal(checkVersions(r).ok, false, '已发布那节对不上照样要红')
  cleanup(r)
})

test('任何一处对不上都会被指出来是哪一处', () => {
  for (const [key, where] of [['engine', 'engine/package.json'], ['panel', 'panel/package.json'], ['changelog', 'CHANGELOG.md'], ['readme', 'README.md'], ['install', 'docs/INSTALL.md']]) {
    const r = repo('1.2.3', { [key]: '9.9.9' })
    const res = checkVersions(r)
    assert.equal(res.ok, false, key)
    assert.ok(res.problems.some((p) => p.includes(where) && p.includes('9.9.9')), `${key}: ${res.problems}`)
    cleanup(r)
  }
  const bad = repo('not-a-version')
  assert.equal(checkVersions(bad).ok, false, '根版本不是 x.y.z')
  cleanup(bad)
})

test('缺少 <!--v--> 标记、缺少 CHANGELOG 也算不一致，而不是悄悄跳过', () => {
  const r = repo()
  writeFileSync(join(r, 'README.md'), '没有标记\n')
  assert.ok(checkVersions(r).problems.some((p) => p.includes('README.md') && p.includes('缺少')))
  rmSync(join(r, 'CHANGELOG.md'))
  assert.ok(checkVersions(r).problems.some((p) => p.includes('CHANGELOG.md')))
  cleanup(r)
})

test('命令行：一致退出码 0，不一致退出码 1', () => {
  const ok = repo(); const no = repo('1.2.3', { panel: '0.0.1' })
  assert.equal(spawnSync(process.execPath, [join(SCRIPTS, 'check-version.mjs'), ok]).status, 0)
  const bad = spawnSync(process.execPath, [join(SCRIPTS, 'check-version.mjs'), no], { encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /panel\/package\.json/)
  cleanup(ok); cleanup(no)
})

test('bump：一次改全所有地方，CHANGELOG 加一节，改完检查通过；重复 bump 不重复加节', () => {
  const r = repo()
  const res = bump(r, '1.3.0', { date: '2026-02-02' })
  assert.equal(res.ok, true, res.problems.join())
  assert.equal(JSON.parse(readFileSync(join(r, 'engine/package.json'), 'utf8')).version, '1.3.0')
  assert.match(readFileSync(join(r, 'README.md'), 'utf8'), /<!--v-->1\.3\.0<!--\/v-->/)
  const cl = readFileSync(join(r, 'CHANGELOG.md'), 'utf8')
  assert.ok(cl.indexOf('## [1.3.0] - 2026-02-02') < cl.indexOf('## [1.2.3]'), '新的一节在最前面')
  bump(r, '1.3.0')
  assert.equal(readFileSync(join(r, 'CHANGELOG.md'), 'utf8').match(/## \[1\.3\.0\]/g).length, 1)
  assert.throws(() => bump(r, 'v1.3'), /x\.y\.z/)
  assert.throws(() => bump(r, ''), /x\.y\.z/)
  cleanup(r)
})

test('todayLocal：用本地时区的日期，不是 UTC（本地跨午夜时两者会差一天）', () => {
  // 2026-12-05T20:00Z = 上海 12-06 04:00：UTC 是 05，本地是 06
  const d = new Date('2026-12-05T20:00:00Z')
  const utcDay = d.toISOString().slice(0, 10)
  assert.match(todayLocal(d), /^\d{4}-\d{2}-\d{2}$/)
  if (process.env.TZ === 'Asia/Shanghai') {
    assert.equal(todayLocal(d), '2026-12-06', '上海已是第二天')
    assert.notEqual(todayLocal(d), utcDay)
  } else if (process.env.TZ === 'UTC') {
    assert.equal(todayLocal(d), '2026-12-05')
  }
})

test('敏感信息：密钥、私钥、个人目录、邮箱、内网 IP 都能查出来；干净的通过', () => {
  const r = mkdtempSync(join(tmpdir(), 'lianxi-sens-'))
  const files = {
    'a.js': "const k = 'sk-" + 'Zq8Lw3Rt6Yu9Io2Pa5Sd8Fg1' + "'\n",
    'b.md': '-----BEGIN ' + 'OPENSSH PRIVATE KEY-----\n',
    'c.md': '路径在 /home/someone/project/x 里\n', // sensitive-ok
    'd.md': '联系 someone@corp-mail.org\n', // sensitive-ok
    'e.md': '服务器 10.20.30.40 上\n', // sensitive-ok
    'f.md': 'tvly-' + 'Qw3Er5Ty7Ui9Op1As3',
    'clean.md': '本地 127.0.0.1:8080，邮箱 a@example.com，密钥 sk-test-abcdef1234567890abcd 是假的\n', // sensitive-ok
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(r, name), text)
  const hits = scan(r, { denylist: null })
  const byFile = Object.fromEntries(hits.map((h) => [h.file, h.id]))
  assert.deepEqual(byFile, { 'a.js': 'api-key', 'b.md': 'private-key', 'c.md': 'home-path', 'd.md': 'email', 'e.md': 'ipv4', 'f.md': 'api-key' })
  assert.ok(!hits.some((h) => h.file === 'clean.md'), '回环地址、example.com、明显是假的密钥不算')
  cleanup(r)
})

test('敏感信息：行尾 sensitive-ok 可放行；跳过 .git 和 node_modules；私有名单通过环境变量接入', () => {
  const r = mkdtempSync(join(tmpdir(), 'lianxi-sens2-'))
  mkdirSync(join(r, 'node_modules')); mkdirSync(join(r, '.git'))
  writeFileSync(join(r, 'node_modules/x.js'), `${HOME_ROOT}secret/path\n`)
  writeFileSync(join(r, '.git/config.txt'), `${HOME_ROOT}secret/path\n`)
  writeFileSync(join(r, 'doc.md'), `例如 ${HOME_ROOT}demo/ 这样的路径 <!-- sensitive-ok -->\n`)
  assert.equal(scan(r, { denylist: null }).length, 0)
  writeFileSync(join(r, 'note.md'), '这里提到了 Project-Codename-X\n')
  assert.equal(scan(r, { denylist: null }).length, 0, '没有私有名单就查不出专属字样')
  const list = join(r, '..', `deny-${Date.now()}.txt`)
  writeFileSync(list, '# 私有名单\nProject-Codename-[XY]\n')
  const hits = scan(r, { denylist: list })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].id, 'denylist')
  const cli = spawnSync(process.execPath, [join(SCRIPTS, 'check-sensitive.mjs'), r], { encoding: 'utf8', env: { ...process.env, SENSITIVE_DENYLIST: list } })
  assert.equal(cli.status, 1)
  assert.match(cli.stderr, /note\.md:1 \[denylist\]/)
  rmSync(list); cleanup(r)
})
