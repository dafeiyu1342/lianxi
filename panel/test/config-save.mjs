// 在独立临时目录中使用真实引擎、SQLite 和审计链，不启动宿主或连接模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { EngineHost } from '../src/engine.js'

const engine = resolve(process.argv[2] ?? join(import.meta.dirname, '../../engine'))
const config = await import(pathToFileURL(join(engine, 'src/core/config.js')))
const credentials = await import(pathToFileURL(join(engine, 'src/core/credentials.js')))
const { createBrain } = await import(pathToFileURL(join(engine, 'src/core/brain.js')))
const { openStore } = await import(pathToFileURL(join(engine, 'src/core/store.js')))
const { getOrCreateAuditSecret } = await import(pathToFileURL(join(engine, 'src/core/credentials.js')))
const { createAudit } = await import(pathToFileURL(join(engine, 'src/governance/audit.js')))
const failure = error => error?.message === 'config-save-failed'
const recoveryFailure = error => error?.message === 'config-recovery-failed'
const initial = {
  embedMode: 'off', modelEnabled: false, sleepEnabled: false, backupEnabled: false,
  privateSessionGroups: [['OFFLINE_A', 'OFFLINE_B']], future: { custom: 'PRIVATE_FUTURE' },
  retentionDays: { events: 5, audit: 61, custom: 33 }, bucketShares: { muse: .7, feel: .3 },
  llmLimits: { sleep: 17, experimental: 6 }, dailyLimit: 23, reviewEnabled: false,
}

function root(t) {
  const dir = mkdtempSync(join(tmpdir(), 'config-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function fixture(t) {
  const dir = root(t)
  const file = join(dir, 'config.json')
  const raw = JSON.stringify(initial) + '\n'
  writeFileSync(file, raw)
  const brain = createBrain({ dataRoot: dir })
  t.after(() => { if (brain.store.isOpen) brain.store.close() })
  const host = new EngineHost({ dataRoot: dir, engineRoot: engine })
  host.brain = brain
  host.configModule = config
  const { store, audit, config: live } = brain
  const before = structuredClone(live)
  const count = audit.count()
  const rows = () => store.prepare("SELECT * FROM audit_log WHERE op='config_change' ORDER BY id").all()
  const leftovers = () => readdirSync(dir).filter(name => name.endsWith('.tmp') || name === '.config.pending')
  function unchanged(expected = raw) {
    assert.equal(readFileSync(file, 'utf8'), expected)
    assert.strictEqual(brain.config, live)
    assert.deepEqual(live, before)
    assert.equal(host.configRevision, 0)
    assert.equal(audit.count(), count)
    assert.deepEqual(leftovers(), [])
  }
  return { host, brain, store, audit, live, rows, leftovers, unchanged, file, dir }
}

test('原子保存更换文件，首次创建与更新均为私有权限，合并预算和保留期但允许清空模型请求头', t => {
  const dir = root(t)
  const file = join(dir, 'config.json')
  config.loadConfig(dir)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  const old = statSync(file).ino
  config.saveConfig({ ...initial, chatHeaders: { Authorization: 'PRIVATE_HEADER' } }, dir)
  if (process.platform !== 'win32') assert.notEqual(statSync(file).ino, old)
  const result = config.saveConfig({ retentionDays: { events: 3 }, bucketShares: { muse: .2 },
    llmLimits: { sleep: 8 }, chatHeaders: {} }, dir)
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.deepEqual(result.retentionDays, { ...config.DEFAULT_CONFIG.retentionDays, events: 3, audit: 61, custom: 33 })
  assert.deepEqual(result.bucketShares, { ...config.DEFAULT_CONFIG.bucketShares, muse: .2, feel: .3 })
  assert.deepEqual(result.llmLimits, { sleep: 8, experimental: 6 })
  assert.deepEqual(result.chatHeaders, {})
  assert.deepEqual(result.privateSessionGroups, initial.privateSessionGroups)
  assert.deepEqual(result.future, initial.future)
  assert.deepEqual(config.loadConfig(dir), result)
  assert.deepEqual(readdirSync(dir), ['config.json'])
})

test('无效 JSON、损坏字节、非对象和不可序列化的修改不覆盖原文件', t => {
  const { host, unchanged, file, dir } = fixture(t)
  for (const value of ['{ PRIVATE_CONTENT', 'null', '[]', 'true', '"PRIVATE"', '42', '']) {
    writeFileSync(file, value)
    assert.throws(() => config.saveConfig({ dailyLimit: 30 }, dir), failure)
    assert.throws(() => host.saveConfig({ dailyLimit: 30 }), failure)
    unchanged(value)
  }
  const bytes = Buffer.from([123, 34, 97, 34, 58, 34, 255, 34, 125])
  writeFileSync(file, bytes)
  assert.throws(() => config.saveConfig({}, dir), failure)
  assert.deepEqual(readFileSync(file), bytes)
  writeFileSync(file, '{}')
  for (const invalid of [[], null, 'PRIVATE', { dailyLimit: NaN }, { dailyLimit: undefined }, { dailyLimit: 1n }]) {
    assert.throws(() => config.saveConfig(invalid, dir), failure)
    unchanged('{}')
  }
  if (process.platform !== 'win32') {
    unlinkSync(file)
    symlinkSync('absent', file)
    assert.throws(() => host.saveConfig({ dailyLimit: 30 }), failure)
    assert.equal(existsSync(join(dir, 'absent')), false)
  }
})

test('从真实磁盘合并离线更新，审计只含受控角色、固定字段名与安全治理预算值', t => {
  const { host, brain, audit, live, file, rows, leftovers } = fixture(t)
  writeFileSync(file, JSON.stringify({ ...initial, dailyLimit: 29, privateSessionGroups: [['NEW_SESSION']],
    writeGate: 'ORG_ONLY', auditEnabled: 'INVALID_OLD', offlineExtension: 'PRIVATE_EXTENSION' }))
  const patch = { dailyLimit: 45, writeGate: 'enforce', reviewEnabled: true, auditEnabled: true,
    retentionDays: { events: 7 }, bucketShares: { muse: .5 }, timezone: 'Asia/Shanghai' }
  const result = host.saveConfig(patch, { actor: 'owner' })
  assert.ok(!Object.hasOwn(result, 'privateSessionGroups'))
  assert.strictEqual(brain.config, live)
  assert.deepEqual(live, JSON.parse(readFileSync(file, 'utf8')))
  assert.deepEqual(live.privateSessionGroups, [['NEW_SESSION']])
  assert.equal(live.retentionDays.audit, 61)
  assert.equal(live.offlineExtension, 'PRIVATE_EXTENSION')
  assert.equal(host.status().configRevision, 1)
  const receipt = JSON.parse(rows()[0].payload)
  assert.equal(receipt.actor, 'owner')
  assert.deepEqual(receipt.fields.toSorted(), Object.keys(patch).sort())
  assert.deepEqual(receipt.before, { dailyLimit: 29, reviewEnabled: false, retentionDays: { events: 5 }, bucketShares: { muse: .7 } })
  assert.deepEqual(receipt.after, { dailyLimit: 45, writeGate: 'enforce', reviewEnabled: true, auditEnabled: true,
    retentionDays: { events: 7 }, bucketShares: { muse: .5 } })
  host.saveConfig({ chatModel: 'PRIVATE_MODEL', chatChannel: 'PRIVATE_CHANNEL', chatApiEndpoint: 'https://PRIVATE_ENDPOINT.invalid',
    chatHeaders: { Authorization: 'PRIVATE_KEY' }, chatChannels: [{ name: 'PRIVATE_LABEL' }],
    chatDiscoveredModels: ['PRIVATE_DISCOVERY'], modelMaxTokens: 1234, modelTemperature: .789, PRIVATE_DYNAMIC_KEY: 'PRIVATE_TEXT' })
  assert.equal(rows().length, 2)
  const model = JSON.parse(rows()[1].payload)
  assert.equal(model.actor, 'authenticated')
  assert.ok(model.fields.includes('chatModel'))
  assert.deepEqual(model.before, {})
  assert.deepEqual(model.after, {})
  assert.doesNotMatch(JSON.stringify(rows().map(r => r.payload)), /PRIVATE_|NEW_SESSION|Asia|ORG_ONLY|INVALID_OLD|1234|0\.789/)
  assert.equal(host.configRevision, 2)
  assert.equal(audit.verify().ok, true)
  assert.deepEqual(leftovers(), [])
})

test('缺审计、角色无效、离线字段注入、失效审计链和外层事务均不可写', t => {
  const { host, brain, audit, store, unchanged } = fixture(t)
  const patch = { dailyLimit: 16 }
  assert.throws(() => host.saveConfig(patch, { actor: 'PRIVATE_ROLE' }), failure)
  assert.throws(() => host.saveConfig({ privateSessionGroups: [] }), failure)
  brain.audit = null
  assert.throws(() => host.saveConfig(patch), failure)
  brain.audit = audit
  store.exec('BEGIN')
  assert.throws(() => host.saveConfig(patch), failure)
  store.exec('ROLLBACK')
  unchanged()
  const verify = audit.verify
  audit.verify = () => ({ ok: false })
  assert.throws(() => host.saveConfig(patch), failure)
  audit.verify = verify
  unchanged()
})

for (const action of ["SELECT RAISE(ABORT,'PRIVATE_SQL')", 'SELECT RAISE(IGNORE)', "SELECT RAISE(ROLLBACK,'PRIVATE_SQL')"]) {
  test('审计触发器拒写或忽略时整次撤销 ' + action.split('(')[1].split(/[,)]/)[0], t => {
    const { host, store, unchanged } = fixture(t)
    store.exec(`CREATE TRIGGER fail_change BEFORE INSERT ON audit_log WHEN NEW.op='config_change' BEGIN ${action}; END`)
    assert.throws(() => host.saveConfig({ dailyLimit: 44 }), failure)
    unchanged()
    store.exec('DROP TRIGGER fail_change')
    assert.equal(host.saveConfig({ dailyLimit: 44 }).dailyLimit, 44)
  })
}

test('实际写入与回执不符、二次验签失败，均不发布文件', t => {
  const { audit, host, unchanged } = fixture(t)
  const { verify, record } = audit
  const write = () => host.saveConfig({ dailyLimit: 13 })
  audit.record = (op, params) => ({ ...record(op, params), recordHash: 'PRIVATE_INVALID' })
  assert.throws(write, failure)
  unchanged()
  audit.record = (op, params) => record(op, { payload: { ...params.payload, actor: 'wrong' } })
  assert.throws(write, failure)
  unchanged()
  audit.record = record
  let calls = 0
  audit.verify = () => ++calls === 1 ? verify() : { ok: false }
  assert.throws(write, failure)
  audit.verify = verify
  unchanged()
})

test('已有审计记录损坏时拒绝添加变更', t => {
  const { host, audit, store, file, live, leftovers } = fixture(t)
  audit.record('fixture', { payload: { ok: true } })
  store.exec("UPDATE audit_log SET payload='{}' WHERE op='fixture'")
  assert.equal(audit.verify().ok, false)
  const count = audit.count()
  const old = readFileSync(file)
  assert.throws(() => host.saveConfig({ dailyLimit: 99 }), failure)
  assert.equal(host.configRevision, 0)
  assert.equal(live.dailyLimit, initial.dailyLimit)
  assert.deepEqual(readFileSync(file), old)
  assert.equal(audit.count(), count)
  assert.deepEqual(leftovers(), [])
})

test('更名失败后审计也回滚，外部离线修改不会被过期草稿覆盖', t => {
  const { host, audit, dir, unchanged, file, leftovers } = fixture(t)
  const record = audit.record
  audit.record = (...args) => {
    const receipt = record(...args)
    for (const name of leftovers()) {
      const path = join(dir, name)
      if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600)
      if (JSON.parse(readFileSync(path)).dailyLimit === 99) unlinkSync(path)
    }
    return receipt
  }
  assert.throws(() => host.saveConfig({ dailyLimit: 99 }), failure)
  unchanged()
  const other = '{"another":"PRIVATE_EDIT"}'
  audit.record = (...args) => { writeFileSync(file, other); return record(...args) }
  assert.throws(() => host.saveConfig({ dailyLimit: 24 }), failure)
  unchanged(other)
})

test('发布后数据库提交失败或模型断开抛错，原文件逐字节、内存、版本与审计一同还原', t => {
  const { host, brain, store, unchanged, file } = fixture(t)
  store.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE fixture_parent(id INTEGER PRIMARY KEY);
    CREATE TABLE fixture_child(id INTEGER REFERENCES fixture_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_commit AFTER INSERT ON audit_log WHEN NEW.op='config_change'
      BEGIN INSERT INTO fixture_child VALUES (99); END`)
  assert.throws(() => host.saveConfig({ dailyLimit: 36 }), failure)
  unchanged()
  store.exec('DROP TRIGGER fail_commit')
  let seen
  brain.model.disconnect = () => {
    seen = JSON.parse(readFileSync(file, 'utf8')).chatModel
    throw new Error('PRIVATE_PROVIDER')
  }
  assert.throws(() => host.saveConfig({ modelEnabled: false, chatModel: 'PRIVATE_MODEL' }), failure)
  assert.equal(seen, 'PRIVATE_MODEL')
  unchanged()
})

test('缺少恢复保障的旧引擎仅可读，不改用未经审计的写入方式', t => {
  const { host, unchanged } = fixture(t)
  for (const legacy of [null, { saveConfig: config.saveConfig }, { commitConfig: config.commitConfig }]) {
    host.configModule = legacy
    assert.throws(() => host.saveConfig({ dailyLimit: 19 }), failure)
    unchanged()
  }
})

test('没有待处理标记时不触碰数据库，也不调用延迟审计工厂', t => {
  assert.deepEqual(config.recoverConfig(root(t), null, () => assert.fail('unexpected audit')), { recovered: false })
})

// 子进程只使用合成目录。直接退出，不执行 finally，分别截住改名前和数据库提交前后。
function crash(t, phase, absent = false) {
  const dir = root(t)
  const file = join(dir, 'config.json')
  const pending = join(dir, '.config.pending')
  const old = JSON.stringify(initial) + '\n'
  writeFileSync(file, old)
  const script = `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    import { EngineHost } from ${JSON.stringify(new URL('../src/engine.js', import.meta.url).href)}
    import { createBrain } from ${JSON.stringify(pathToFileURL(join(engine, 'src/core/brain.js')).href)}
    import * as config from ${JSON.stringify(pathToFileURL(join(engine, 'src/core/config.js')).href)}
    const [dir, file, phase] = process.argv.slice(2)
    const host = new EngineHost({ dataRoot: dir })
    host.configModule = config
    host.brain = createBrain({ dataRoot: dir })
    if (${absent}) fs.unlinkSync(file)
    else host.brain.audit.record('seed', { payload: { known: true } })
    const rename = fs.renameSync
    fs.renameSync = (from, to) => {
      if (phase === 'rename' && to === file) process.exit(81)
      return rename(from, to)
    }
    syncBuiltinESMExports()
    const db = host.brain.store
    const exec = db.exec.bind(db)
    db.exec = sql => {
      if (sql === 'COMMIT' && phase === 'before') process.exit(81)
      const result = exec(sql)
      if (sql === 'COMMIT' && phase === 'after') process.exit(81)
      return result
    }
    host.saveConfig({ dailyLimit: 37, chatModel: 'PRIVATE_MODEL_NAME' }, { actor: 'owner' })
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-', dir, file, phase], {
    input: script, encoding: 'utf8', timeout: 15_000,
    env: { HOME: dir, TMPDIR: dir, LIANXI_DATA_ROOT: dir, PATH: process.env.PATH },
  })
  assert.equal(child.status, 81, child.stderr)
  const raw = readFileSync(pending, 'utf8')
  const info = JSON.parse(raw)
  assert.deepEqual(Object.keys(info).sort(), ['backup', 'newHash', 'oldHash', 'prepared', 'prevHash', 'recordHash'])
  assert.doesNotMatch(raw, /PRIVATE|OFFLINE|dailyLimit|chatModel|session|[\\/]/)
  if (process.platform !== 'win32') assert.equal(statSync(pending).mode & 0o777, 0o600)
  if (absent) assert.ok(info.backup === null && info.oldHash === null)
  assert.throws(() => config.loadConfig(dir), recoveryFailure)
  assert.throws(() => config.saveConfig({ dailyLimit: 88 }, dir), failure)
  const store = openStore(dir)
  t.after(() => store.close())
  const audit = createAudit(store, getOrCreateAuditSecret(store))
  return { dir, file, pending, info, store, audit, old }
}

for (const absent of [false, true]) for (const phase of ['rename', 'before', 'after']) {
  test('异常退出恢复 ' + phase + (absent ? '（原来无配置）' : '（含离线字段）'), t => {
    const { dir, file, pending, store, audit, old } = crash(t, phase, absent)
    const committed = phase === 'after'
    assert.equal(store.prepare("SELECT count(*) n FROM audit_log WHERE op='config_change'").get().n, Number(committed))
    const actual = config.recoverConfig(dir, store, absent ? audit : () => audit)
    assert.deepEqual(actual, { recovered: true, action: phase === 'before' ? 'rollback' : 'cleanup' })
    if (committed) assert.equal(config.loadConfig(dir).dailyLimit, 37)
    else if (absent) assert.equal(existsSync(file), false)
    else assert.equal(readFileSync(file, 'utf8'), old)
    assert.equal(existsSync(pending), false)
    assert.equal(readdirSync(dir).filter(x => x.endsWith('.tmp')).length, 0)
    assert.deepEqual(config.recoverConfig(dir, store, audit), { recovered: false })
    assert.equal(audit.verify().ok, true)
  })
}

// 从真正的 boot 入口复核先恢复再加载配置的顺序，不只测恢复函数本身。
for (const phase of ['rename', 'before', 'after']) {
  test('宿主启动按真实提交结果恢复配置 ' + phase, async t => {
    const { dir, pending, file, old } = crash(t,phase)
    const { boot } = await import(pathToFileURL(join(engine,'src/index.js')))
    const running = boot({ dataRoot:dir })
    try {
      const expected = phase === 'after' ? 37 : initial.dailyLimit
      assert.equal(running.brain.config.dailyLimit,expected)
      assert.equal(config.loadConfig(dir).dailyLimit,expected)
      assert.deepEqual(running.brain.config.privateSessionGroups,initial.privateSessionGroups)
      assert.ok(running.brain.audit.verify().ok)
      assert.equal(existsSync(pending),false)
      if (phase !== 'after') assert.equal(readFileSync(file,'utf8'),old)
    } finally { running.stop() }
  })
}

for (const fault of ['external', 'missing-backup', 'corrupt-backup', 'bad-audit', 'new-tail', 'invalid-name', 'committed-edit']) {
  test('证据不匹配保留现场 ' + fault, t => {
    const { dir, file, pending, info, store, audit } = crash(t, fault === 'committed-edit' ? 'after' : 'before')
    if (fault === 'external' || fault === 'committed-edit') writeFileSync(file, '{"external":"PRIVATE_EDIT"}')
    if (fault === 'missing-backup') unlinkSync(join(dir, info.backup))
    if (fault === 'corrupt-backup') writeFileSync(join(dir, info.backup), '{"wrong":true}')
    if (fault === 'bad-audit') store.exec("UPDATE audit_log SET payload='{}' WHERE op='seed'")
    if (fault === 'new-tail') audit.record('unexpected')
    if (fault === 'invalid-name') writeFileSync(pending, JSON.stringify({ ...info, backup: '../PRIVATE_PATH' }))
    const current = readFileSync(file)
    const marker = readFileSync(pending)
    assert.throws(() => config.recoverConfig(dir, store, audit), recoveryFailure)
    assert.throws(() => createBrain({ dataRoot:dir }),recoveryFailure)
    assert.deepEqual(readFileSync(file), current)
    assert.deepEqual(readFileSync(pending), marker)
    assert.throws(() => config.loadConfig(dir), recoveryFailure)
  })
}

for (const absent of [false, true]) {
  test('恢复过程中提交失败仍可安全重试，原文件' + (absent ? '不存在' : '存在'), t => {
    const { dir, file, pending, info, store, audit, old } = crash(t, 'before', absent)
    const exec = store.exec.bind(store)
    store.exec = sql => {
      if (sql === 'COMMIT') throw new Error('PRIVATE_RECOVERY')
      return exec(sql)
    }
    assert.throws(() => config.recoverConfig(dir, store, audit), recoveryFailure)
    assert.equal(existsSync(pending), true)
    if (!absent) assert.equal(readFileSync(join(dir, info.backup), 'utf8'), old)
    store.exec = exec
    assert.equal(config.recoverConfig(dir, store, () => createAudit(store, getOrCreateAuditSecret(store))).recovered, true)
    if (absent) assert.equal(existsSync(file), false)
    else assert.equal(readFileSync(file, 'utf8'), old)
    assert.equal(existsSync(pending), false)
    assert.equal(audit.verify().ok, true)
  })
}

test('面板原子切换 encryptionEnabled 同步凭据密文/明文，提交失败一同回滚', t => {
  const { host, brain, store } = fixture(t)
  host.credentialsModule = credentials
  const plain = 'fixture-panel-secret-0006'
  brain.saveSecret('main', plain)
  const cipherBefore = store.prepare("SELECT value FROM meta WHERE key='secret:main'").get()?.value
  assert.ok(typeof cipherBefore === 'string' && cipherBefore.startsWith('enc:v1:'))
  assert.equal(host.readNamedSecret('main'), plain)

  // 切换为 false：配置与 meta 表同步解密为明文
  host.saveConfig({ encryptionEnabled: false }, { actor: 'owner' })
  assert.equal(store.prepare("SELECT value FROM meta WHERE key='secret:main'").get()?.value, plain)
  assert.equal(host.readNamedSecret('main'), plain)

  // 切换为 true 但提交失败：meta 表与 config 一起回滚为明文/false
  store.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE enc_parent(id INTEGER PRIMARY KEY);
    CREATE TABLE enc_child(id INTEGER REFERENCES enc_parent(id) DEFERRABLE INITIALLY DEFERRED);
    CREATE TRIGGER fail_enc_commit AFTER INSERT ON audit_log WHEN NEW.op='config_change'
      BEGIN INSERT INTO enc_child VALUES (99); END`)
  assert.throws(() => host.saveConfig({ encryptionEnabled: true }, { actor: 'owner' }), failure)
  assert.equal(brain.config.encryptionEnabled, false)
  assert.equal(store.prepare("SELECT value FROM meta WHERE key='secret:main'").get()?.value, plain)
  assert.equal(host.readNamedSecret('main'), plain)

  // 清除触发器后再次切换为 true：原子升级为密文
  store.exec('DROP TRIGGER fail_enc_commit')
  host.saveConfig({ encryptionEnabled: true }, { actor: 'owner' })
  const cipherAfter = store.prepare("SELECT value FROM meta WHERE key='secret:main'").get()?.value
  assert.ok(typeof cipherAfter === 'string' && cipherAfter.startsWith('enc:v1:'))
  assert.ok(!cipherAfter.includes(plain))
  assert.equal(host.readNamedSecret('main'), plain)
})

test('密钥文件损坏或符号链接时开启加密失败，配置与明文完整回滚且无残留临时文件', t => {
  const { host, brain, store, dir, file, rows, leftovers } = fixture(t)
  host.credentialsModule = credentials
  host.saveConfig({ encryptionEnabled: false }, { actor: 'owner' })
  const plain = 'fixture-bad-key-0010'
  brain.saveSecret('main', plain)
  const keyFile = join(dir, '.credentials.key')
  const configBefore = readFileSync(file, 'utf8')
  const auditBefore = brain.audit.count()
  const changeCountBefore = rows().length

  // 损坏密钥文件
  writeFileSync(keyFile, 'corrupted-key-content')
  assert.throws(() => host.saveConfig({ encryptionEnabled: true }, { actor: 'owner' }), failure)
  assert.equal(readFileSync(file, 'utf8'), configBefore)
  assert.equal(brain.config.encryptionEnabled, false)
  assert.equal(store.prepare("SELECT value FROM meta WHERE key='secret:main'").get()?.value, plain)
  assert.equal(brain.audit.count(), auditBefore)
  assert.equal(rows().length, changeCountBefore)
  assert.deepEqual(leftovers(), [])

  // 符号链接密钥文件（POSIX）
  if (process.platform !== 'win32') {
    unlinkSync(keyFile)
    const outside = join(dir, 'outside-target')
    writeFileSync(outside, 'ab'.repeat(32))
    symlinkSync(outside, keyFile)
    assert.throws(() => host.saveConfig({ encryptionEnabled: true }, { actor: 'owner' }), failure)
    assert.equal(readFileSync(file, 'utf8'), configBefore)
    assert.equal(brain.config.encryptionEnabled, false)
    assert.equal(store.prepare("SELECT value FROM meta WHERE key='secret:main'").get()?.value, plain)
    assert.equal(brain.audit.count(), auditBefore)
    assert.equal(rows().length, changeCountBefore)
    assert.deepEqual(leftovers(), [])
  }
})

test('面板切换 auditEnabled 端到端控制日常审计，重开后原链连续可验签', async t => {
  const { host, brain, audit } = fixture(t)
  host.saveConfig({ auditEnabled: false }, { actor: 'owner' })
  assert.equal(brain.config.auditEnabled, false)
  assert.equal(audit.verify().ok, true)

  const afterDisable = audit.count()
  await brain.receive({ windowId: 'w-audit', eventId: 'e-audit-1', source: 'human', payload: '今天测试关闭日常审计' })
  assert.equal(audit.count(), afterDisable)

  host.saveConfig({ auditEnabled: true }, { actor: 'owner' })
  assert.equal(brain.config.auditEnabled, true)
  const afterEnable = audit.count()
  assert.equal(afterEnable, afterDisable + 1)

  await brain.receive({ windowId: 'w-audit', eventId: 'e-audit-2', source: 'human', payload: '现在重新开启日常审计记录' })
  assert.ok(audit.count() > afterEnable)
  assert.equal(audit.verify().ok, true)
})

test('面板原子保存 dailyLimit、bucketShares 与 timezone 后无需重启即时生效', t => {
  const dir = root(t)
  const fixedNow = Date.parse('2026-12-10T16:30:00Z') // 上海 2026-12-11 00:30 / 纽约 2026-12-10 11:30
  writeFileSync(join(dir, 'config.json'), JSON.stringify({
    ...initial,
    dailyLimit: 2,
    timezone: 'Asia/Shanghai',
  }) + '\n')
  const brain = createBrain({ dataRoot: dir, now: () => fixedNow })
  t.after(() => { if (brain.store.isOpen) brain.store.close() })
  const host = new EngineHost({ dataRoot: dir, engineRoot: engine })
  host.brain = brain
  host.configModule = config

  assert.equal(brain.llm.usage().limit, 2)
  assert.equal(brain.llm.usage().day, '2026-12-11')
  assert.equal(brain.clock.hourOf(), 0)

  host.saveConfig({
    dailyLimit: 5,
    bucketShares: { muse: 0.4, speak: 0.2, sleep: 0.2, feel: 0.2 },
    timezone: 'America/New_York',
  }, { actor: 'owner' })

  assert.equal(brain.llm.usage().limit, 5)
  assert.equal(brain.llm.usage().buckets.speak.limit, 1)
  assert.equal(brain.llm.usage().day, '2026-12-10')
  assert.equal(brain.clock.hourOf(), 11)
})

test('宿主就绪前不抢跑探针，就绪时仍须核对模型、预算、授权和卸载状态', async t => {
  for (const action of ['ready','stop','switch','disable','work','exhaust']) {
    const dir = root(t)
    writeFileSync(join(dir,'config.json'), JSON.stringify({
      ...initial,modelEnabled:true,chatAutoConnect:true,chatChannel:'host',chatHostProvider:'fixture',
      chatModel:'first',dailyLimit:1,workModeEnabled:false,
    }))
    let listener, cancelled=false, calls=0
    const ready={onReady(fn){ listener=fn;return ()=>{cancelled=true} }}
    const host=new EngineHost({engineRoot:engine,dataRoot:dir,hostLlm:{
      async *stream() {
        calls++
        yield {type:'text-delta',text:'好'}
        yield {type:'finish',reason:{kind:'stop'}}
      },
    }})
    t.after(()=>host.stop())
    await host.start(ready)
    if (host.error) throw host.error
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(calls,0,action)
    assert.equal(typeof listener,'function')
    if (action==='stop') {host.stop();assert.equal(cancelled,true)}
    if (action==='switch') host.saveConfig({chatModel:'other'},{actor:'owner'})
    if (action==='disable') host.saveConfig({modelEnabled:false},{actor:'owner'})
    if (action==='work') host.saveConfig({workModeEnabled:true},{actor:'owner'})
    if (action==='exhaust') host.brain.llm.checkBudget=()=>false
    listener()
    listener()
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(calls,action==='ready'?1:0,action)
    if(action==='ready') assert.equal(host.status().model.connected,true)
    host.stop()
  }
})

test('后台自动探针按数据根退避，重启后心跳可恢复，暂停和额度耗尽时不请求', async t => {
  await import('../engine/src/core/providers.js')
  let at = Date.parse('2026-12-02T10:00:00Z'), calls = 0
  t.mock.method(Date,'now',() => at)
  let elapsed=0
  t.mock.method(performance,'now',()=>elapsed)
  const boot = async dir => {
    const host = new EngineHost({ engineRoot:engine, dataRoot:dir, fetchFn:async () => {
      calls++
      return Response.json({ choices:[{ message:{ content:'正常' } }] })
    } })
    await host.start()
    if (host.error) throw host.error
    await new Promise(resolve => setImmediate(resolve))
    return host
  }
  const setup = (enabled = true) => {
    const dir = root(t)
    writeFileSync(join(dir,'config.json'), JSON.stringify({
      engineEnabled:enabled, modelEnabled:true, chatAutoConnect:true,
      chatModel:'fixture', chatApiEndpoint:'https://fixture.invalid/v1',
      embedMode:'off', sleepEnabled:false, backupEnabled:false, dailyLimit:1,
    }))
    const brain = createBrain({ dataRoot:dir })
    brain.saveSecret('main','fixture-probe-only')
    brain.store.close()
    return dir
  }
  const a = setup(), b = setup(), paused = setup(false)
  const start = await boot(a)
  start.stop()
  assert.equal(calls, 1)
  const repeat = await boot(a)
  try {
    assert.equal(calls, 1)
    const independent = await boot(b)
    independent.stop()
    assert.equal(calls, 2)
    const off = await boot(paused)
    off.stop()
    assert.equal(calls, 2)
    at += 30000
    await repeat.brain.tickAll()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, 2)
    elapsed += 30000
    await repeat.brain.tickAll()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls, 3)
    assert.equal(repeat.brain.model.connected(), true)
    assert.equal(repeat.brain.llm.usage().used, 0)
    repeat.brain.llm.useProvider(async () => '正常')
    await repeat.brain.llm.call('合成调用', { purpose:'judge' })
  } finally { repeat.stop() }
  at += 60000
  const spent = await boot(a)
  spent.stop()
  assert.equal(calls, 3)
})

test('后台主动生成在暂停后重开仍失效，已发出的调用仍计入额度', async t => {
  t.mock.method(Date, 'now', () => Date.parse('2026-12-02T10:00:00Z'))
  const { brain, host } = fixture(t)
  host.saveConfig({ speakStart:'00:00', speakEnd:'23:59', quietStart:'00:00', quietEnd:'00:00',
    timezone:'UTC', bucketShares:{ muse:.4, speak:.2, sleep:.2, feel:.2 } })
  const room = 'web:pending-contact'
  await brain.receive({ source:'human', windowId:room, payload:'请提醒我取书',
    judged:{ feelings:{} }, meaning:new Map() })
  brain.model.connected = () => true
  let release, signal
  brain.llm.useProvider((_text, opts) => new Promise(resolve => { release=resolve; signal=opts.signal }))
  await brain.tickAll({ at:Date.now()+1000 })
  assert.ok(release)
  host.saveConfig({ workModeEnabled:true })
  host.saveConfig({ workModeEnabled:false })
  const aborted = signal.aborted
  release('已过期')
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(aborted)
  assert.equal(brain.pendingSpeak(),0)
  assert.equal(brain.llm.usage().used,1)
})
