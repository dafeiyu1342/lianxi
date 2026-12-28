// 三大治理开关（encryptionEnabled / reviewEnabled / auditEnabled）的闭环与热更新回归测试。
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../core/brain.js'
import { getMeta, openStore, setMeta } from '../core/store.js'
import { getOrCreateAuditSecret, getSecret, isEncryptedSecret, setSecret, syncSecretEncryption } from '../core/credentials.js'
import { createAudit, REQUIRED_AUDIT_OPS } from './audit.js'
import { createReview } from './review.js'
import { effectiveWriteGate } from './write-gate.js'
import { createCause } from '../memory/cause.js'
import { createMemory } from '../memory/memory.js'
import { createLearn } from '../memory/learn.js'
import { createSleep } from '../loop/sleep.js'

function makeRoot(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-gov-switch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeBrain(t, extra = {}, existingRoot = null) {
  const root = existingRoot ?? makeRoot(t)
  if (!existingRoot) {
    writeFileSync(join(root, 'config.json'), JSON.stringify({
      embedMode: 'off',
      modelEnabled: false,
      sleepEnabled: false,
      speakEnabled: false,
      backupEnabled: false,
      ...extra,
    }))
  }
  const brain = createBrain({ dataRoot: root })
  t.after(() => { if (brain.store.isOpen) brain.store.close() })
  return { root, brain }
}

test('encryptionEnabled 默认开启时 AES-256-GCM 静态加密，且 AAD 防止跨密钥名替换', t => {
  const { root, brain } = makeBrain(t)
  const plain = 'fixture-secret-main-0001'
  const state = brain.saveSecret('main', plain)
  assert.equal(state.configured, true)
  assert.ok(!state.masked.includes('secret-main'))

  const raw = getMeta(brain.store, 'secret:main')
  assert.equal(isEncryptedSecret(raw), true)
  assert.ok(!raw.includes(plain))
  assert.equal(getSecret(brain.store, 'main'), plain)

  const keyFile = join(root, '.credentials.key')
  assert.equal(existsSync(keyFile), true)
  if (process.platform !== 'win32') assert.equal(statSync(keyFile).mode & 0o777, 0o600)

  // AAD 绑定密钥名：将 secret:main 密文移到 secret:image 不能解密
  setMeta(brain.store, 'secret:image', raw)
  assert.equal(getSecret(brain.store, 'image'), null)
  assert.deepEqual(brain.secretState('image'), { configured: false, masked: null })
})

test('密钥文件缺失或损坏时 fail-closed，关闭加密同步不破坏无法解密的密文', t => {
  const { root, brain } = makeBrain(t)
  const plain = 'fixture-secret-image-0002'
  brain.saveSecret('image', plain)
  const cipher = getMeta(brain.store, 'secret:image')
  const keyFile = join(root, '.credentials.key')

  // 密钥文件损坏
  writeFileSync(keyFile, 'not-a-valid-hex-key')
  assert.equal(getSecret(brain.store, 'image'), null)
  assert.deepEqual(brain.secretState('image'), { configured: false, masked: null })
  assert.doesNotThrow(() => brain.status())

  // 密钥文件缺失
  unlinkSync(keyFile)
  assert.equal(getSecret(brain.store, 'image'), null)
  const res = syncSecretEncryption(brain.store, { enabled: false, dataRoot: root })
  assert.deepEqual(res, { changed: 0, skipped: 1 })
  assert.equal(getMeta(brain.store, 'secret:image'), cipher)
})

test('历史明文向后兼容并在默认加密开启时于启动自动升级为密文', t => {
  const root = makeRoot(t)
  const plain = 'fixture-legacy-search-0003'
  const pre = openStore(root)
  setMeta(pre, 'secret:search', plain)
  pre.close()

  const { brain } = makeBrain(t, {}, root)
  const raw = getMeta(brain.store, 'secret:search')
  assert.equal(isEncryptedSecret(raw), true)
  assert.ok(!raw.includes(plain))
  assert.equal(getSecret(brain.store, 'search'), plain)
  assert.deepEqual(brain.secretState('search'), {configured:false, masked:null, mismatch:true}, '旧库没有地址，保留原值但不能自动发往默认服务')
  brain.saveSecret('search', plain)
  assert.equal(brain.secretState('search').configured, true)
})

test('encryptionEnabled 为 false 时存明文且不提前创建密钥文件，切换可双向同步', t => {
  const { root, brain } = makeBrain(t, { encryptionEnabled: false })
  const keyFile = join(root, '.credentials.key')
  assert.equal(existsSync(keyFile), false)

  // 无密钥时 syncSecretEncryption 也不创建密钥文件
  assert.deepEqual(syncSecretEncryption(brain.store, { enabled: true, dataRoot: root }), { changed: 0, skipped: 0 })
  assert.equal(existsSync(keyFile), false)

  const plain = 'fixture-toggle-main-0004'
  brain.saveSecret('main', plain)
  assert.equal(getMeta(brain.store, 'secret:main'), plain)
  assert.equal(existsSync(keyFile), false)

  brain.config.encryptionEnabled = true
  assert.deepEqual(brain.syncSecretEncryption(), { changed: 1, skipped: 0 })
  assert.equal(existsSync(keyFile), true)
  assert.equal(isEncryptedSecret(getMeta(brain.store, 'secret:main')), true)
  assert.equal(getSecret(brain.store, 'main'), plain)

  brain.config.encryptionEnabled = false
  assert.deepEqual(brain.syncSecretEncryption(), { changed: 1, skipped: 0 })
  assert.equal(getMeta(brain.store, 'secret:main'), plain)
  assert.equal(getSecret(brain.store, 'main'), plain)
})

test('环境变量 LIANXI_ENCRYPTION_KEY 覆盖本地密钥文件加解密', t => {
  const root = makeRoot(t)
  const store = openStore(root)
  t.after(() => store.close())
  const prev = process.env.LIANXI_ENCRYPTION_KEY
  try {
    process.env.LIANXI_ENCRYPTION_KEY = 'fixture-env-master-passphrase'
    const plain = 'fixture-env-secret-0005'
    setSecret(store, 'main', plain, { encrypt: true, dataRoot: root })
    assert.equal(existsSync(join(root, '.credentials.key')), false)
    assert.equal(isEncryptedSecret(getMeta(store, 'secret:main')), true)
    assert.equal(getSecret(store, 'main', { dataRoot: root }), plain)

    // 换错密钥则 fail-closed 返回 null
    process.env.LIANXI_ENCRYPTION_KEY = 'wrong-passphrase'
    assert.equal(getSecret(store, 'main', { dataRoot: root }), null)
  } finally {
    if (prev === undefined) delete process.env.LIANXI_ENCRYPTION_KEY
    else process.env.LIANXI_ENCRYPTION_KEY = prev
  }
})

test('reviewEnabled 与 writeGate 热更新对 learn、cause、sleep 与 evolution 均按设计生效', async t => {
  const root = makeRoot(t)
  const store = openStore(root)
  t.after(() => store.close())
  const config = { reviewEnabled: true, writeGate: 'enforce', selfEvolutionEnabled: true, auditEnabled: true }
  const audit = createAudit(store, getOrCreateAuditSecret(store), { isEnabled: () => config.auditEnabled !== false })
  const review = createReview(store, audit)
  const memory = createMemory(store, { config, audit })
  const learn = createLearn({ memory, audit, config })
  const cause = createCause({ db: store, audit, review, config })
  const sleep = createSleep({ memory, audit, config })

  assert.equal(effectiveWriteGate(config), 'enforce')

  // enforce + reviewEnabled=true：knowledge 层（tier 1）仅需 reflect，cause.reflect() 正常提边；
  // self 层（tier 3）需 human 复核，因此 learn.reflect 与 sleep.reflect 均被延后
  cause.retain({ cause: '加班', effect: '累', value: -0.5, origin: 'user' })
  cause.retain({ cause: '加班', effect: '累', value: -0.6, origin: 'user' })
  assert.deepEqual(cause.reflect(), { proposed: 1, deferred: 0 })
  assert.equal(review.count(), 0)

  memory.add({ layer: 'contextual', content: '我喜欢安静的地方', session: 's1', tags: ['jot', 'origin:user', 'record:speech'] })
  memory.add({ layer: 'contextual', content: '我喜欢雨后的空气', session: 's1', tags: ['jot', 'origin:user', 'record:speech'] })
  assert.equal(learn.reflect().reflected, 0)
  assert.equal(sleep.reflect('测试洞察').deferred, true)

  // 热切 reviewEnabled=false：不重启立刻跳过写闸复核
  config.reviewEnabled = false
  assert.equal(effectiveWriteGate(config), 'off')
  cause.retain({ cause: '早睡', effect: '开心', value: 0.5, origin: 'user' })
  cause.retain({ cause: '早睡', effect: '开心', value: 0.6, origin: 'user' })
  assert.deepEqual(cause.reflect(), { proposed: 1, deferred: 0 })
  assert.ok(learn.reflect().reflected >= 2)
  const bypassed = sleep.reflect('跳过复核后的反思')
  assert.ok(bypassed.id)
  assert.equal(bypassed.verdict.mode, 'off')

  // 热切 writeGate=warn（在 reviewEnabled=true 下）立刻生效：放行但带 warn 标记
  config.reviewEnabled = true
  config.writeGate = 'warn'
  assert.equal(effectiveWriteGate(config), 'warn')
  const warned = sleep.reflect('警告模式下的反思')
  assert.ok(warned.id)
  assert.equal(warned.verdict.mode, 'warn')
  assert.equal(warned.verdict.warn, true)
  memory.add({ layer: 'contextual', content: '我喜欢清晨的阳光', session: 's2', tags: ['jot', 'origin:user', 'record:speech'] })
  memory.add({ layer: 'contextual', content: '我喜欢傍晚的微风', session: 's2', tags: ['jot', 'origin:user', 'record:speech'] })
  assert.ok(learn.reflect().reflected >= 2)

  // 再热切回 enforce：不重启立刻重新拦截 self 层写入
  config.writeGate = 'enforce'
  assert.equal(effectiveWriteGate(config), 'enforce')
  assert.equal(sleep.reflect('重新拦截后的反思').deferred, true)
  memory.add({ layer: 'contextual', content: '我害怕黑暗的走廊', session: 's3', tags: ['jot', 'origin:user', 'record:speech'] })
  memory.add({ layer: 'contextual', content: '我害怕突然的巨响', session: 's3', tags: ['jot', 'origin:user', 'record:speech'] })
  assert.equal(learn.reflect().reflected, 0)

  // evolution 在 reviewEnabled=false 时仍禁止新提议/批准
  const { brain } = makeBrain(t, { selfEvolutionEnabled: true, reviewEnabled: false, auditEnabled: true, writeGate: 'enforce' })
  const ownerPeer = { principal: { kind: 'owner' }, signal: new AbortController().signal }
  const ev = brain.evolution.act({ action: 'propose', revision: brain.evolution.overview().revision, key: 'memoryLimit', value: 3 }, ownerPeer)
  assert.equal(ev.ok, false)
  assert.equal(ev.reason, 'disabled')
})

test('auditEnabled 关闭时跳过常规审计并守住配置/审批底线，重开后原链连续可验签', async t => {
  const { brain } = makeBrain(t, { auditEnabled: true })
  brain.audit.record('write', { nodeId: 'seed', payload: { ok: true } })
  const baseCount = brain.audit.count()
  assert.equal(baseCount, 1)

  brain.config.auditEnabled = false

  // 常规操作跳过写入
  const skipped = brain.audit.record('write', { nodeId: 'n-skip', payload: {} })
  assert.equal(skipped.skipped, true)
  assert.equal(skipped.reason, 'audit-disabled')
  await brain.receive({ windowId: 'w1', eventId: 'e1', source: 'human', payload: '今天下了一点小雨，我喜欢听雨声' })
  brain.learn.retain('我最近喜欢喝清茶', { windowId: 'w1', sourceId: 'src-1' })
  brain.cause.retain({ cause: '喝茶', effect: '开心', value: 0.5, origin: 'user' })
  brain.cause.retain({ cause: '喝茶', effect: '开心', value: 0.6, origin: 'user' })
  brain.cause.reflect()
  brain.retention.run({ force: true })
  assert.equal(brain.audit.count(), baseCount)

  // 保留操作字仍抛出异常
  assert.throws(() => brain.audit.record('audit_compact'), /audit-reserved-operation/)

  // 底线操作依然强制写入
  for (const op of ['config_change', 'propose', 'review_decide', 'reply_tuning_blocked']) {
    assert.ok(REQUIRED_AUDIT_OPS.has(op))
    const r = brain.audit.record(op, { payload: { op } })
    assert.ok(r.recordHash)
  }
  assert.equal(brain.audit.count(), baseCount + 4)

  // 恢复开启后，续签整链仍然完整有效
  brain.config.auditEnabled = true
  const resumed = brain.audit.record('write', { nodeId: 'n-after', payload: { ok: true } })
  assert.ok(resumed.recordHash)
  assert.equal(brain.audit.verify().ok, true)
  assert.equal(brain.audit.count(), baseCount + 5)
})

test('环境变量边界（空白回退与 64 位 hex）、密文篡改、畸形 Base64 与清空密钥', t => {
  const prev = process.env.LIANXI_ENCRYPTION_KEY
  try {
    // 1. 纯空白环境变量安全回退到本地密钥文件
    process.env.LIANXI_ENCRYPTION_KEY = '   '
    const { root: blankRoot, brain: blankBrain } = makeBrain(t)
    const blankPlain = 'fixture-blank-env-0007'
    blankBrain.saveSecret('main', blankPlain)
    assert.equal(existsSync(join(blankRoot, '.credentials.key')), true)
    assert.equal(getSecret(blankBrain.store, 'main'), blankPlain)

    // 2. 64 位合法 hex 环境变量直接使用 32 字节密钥
    const hexRoot = makeRoot(t)
    const hexStore = openStore(hexRoot)
    t.after(() => hexStore.close())
    process.env.LIANXI_ENCRYPTION_KEY = 'ab'.repeat(32)
    const hexPlain = 'fixture-hex-env-0008'
    setSecret(hexStore, 'main', hexPlain, { encrypt: true, dataRoot: hexRoot })
    assert.equal(existsSync(join(hexRoot, '.credentials.key')), false)
    assert.equal(getSecret(hexStore, 'main', { dataRoot: hexRoot }), hexPlain)

    // 3. 密文篡改、非法 Base64 与错误段数均 fail-closed 返回 null
    const valid = getMeta(hexStore, 'secret:main')
    const [prefix, version, ivB64, tagB64, dataB64] = valid.split(':')
    const tamperedData = dataB64.slice(0, -1) + (dataB64.endsWith('A') ? 'B' : 'A')
    for (const bad of [
      `${prefix}:${version}:${ivB64}:${tagB64}:${tamperedData}`,
      'enc:v1:!!!:!!!:!!!',
      'enc:v1:only-two:parts',
      'enc:v1::::',
    ]) {
      setMeta(hexStore, 'secret:main', bad)
      assert.equal(getSecret(hexStore, 'main', { dataRoot: hexRoot }), null)
    }

    // 4. 清空密钥在加密开启与关闭时均彻底清除记录
    for (const encryptionEnabled of [true, false]) {
      const { brain } = makeBrain(t, { encryptionEnabled })
      brain.saveSecret('main', 'fixture-clear-0009')
      assert.equal(brain.secretState('main').configured, true)
      assert.deepEqual(brain.saveSecret('main', ''), { configured: false, masked: null })
      assert.equal(getMeta(brain.store, 'secret:main'), '')
      assert.equal(getSecret(brain.store, 'main'), null)
    }
  } finally {
    if (prev === undefined) delete process.env.LIANXI_ENCRYPTION_KEY
    else process.env.LIANXI_ENCRYPTION_KEY = prev
  }
})

test('brain.receive 写入审计的写闸模式随 reviewEnabled 热切换，archive 审计随 auditEnabled 跳过', async t => {
  const { brain } = makeBrain(t, { writeGate: 'warn', reviewEnabled: true, auditEnabled: true })

  await brain.receive({ windowId: 'w-gov', eventId: 'e-warn', source: 'human', payload: '今天去公园散步了，风很舒服' })
  const firstWrite = brain.store.prepare("SELECT payload FROM audit_log WHERE op='write' ORDER BY id DESC LIMIT 1").get()
  assert.equal(JSON.parse(firstWrite.payload).verdict.mode, 'warn')

  brain.config.reviewEnabled = false
  await brain.receive({ windowId: 'w-gov', eventId: 'e-off', source: 'human', payload: '回来喝了一杯温水，挺安静的' })
  const secondWrite = brain.store.prepare("SELECT payload FROM audit_log WHERE op='write' ORDER BY id DESC LIMIT 1").get()
  assert.equal(JSON.parse(secondWrite.payload).verdict.mode, 'off')

  brain.config.auditEnabled = false
  const before = brain.audit.count()
  const archived = brain.audit.record('archive', { payload: { count: 1 } })
  assert.equal(archived.skipped, true)
  assert.equal(archived.reason, 'audit-disabled')
  assert.equal(brain.audit.count(), before)
})
