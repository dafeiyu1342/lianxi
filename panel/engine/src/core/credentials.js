// src/core/credentials.js
// 凭据模块 —— 敏感值（审计密钥等）的持久化，绝不硬编码、不进 config.json。
//
// 审计 HMAC 密钥：首次启动自动生成随机值，存 meta 表（数据目录内）。
// 之后每次启动读同一把密钥，保证审计链可连续验签。
// 代码里没有任何默认密钥。

import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMeta, getStoreDataRoot, setMeta } from './store.js'

const SECRET_KEY = 'audit_secret'
const KEY_FILE = '.credentials.key'
const ENV_ENC_KEY = 'LIANXI_ENCRYPTION_KEY'
const ENC_PREFIX = 'enc:v1:'
const HEX_KEY_RE = /^[0-9a-f]{64}$/i
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

export function getOrCreateAuditSecret(store, { envKey = 'LIANXI_AUDIT_SECRET' } = {}) {
  // 1. 环境变量优先（用户显式配置的密钥）
  const fromEnv = process.env[envKey]
  if (fromEnv && fromEnv.length >= 32) {
    return fromEnv
  }
  // 2. 数据目录里已有的密钥
  const existing = getMeta(store, SECRET_KEY)
  if (existing && existing.length >= 32) {
    return existing
  }
  // 3. 都没有：生成随机密钥并持久化
  const generated = randomBytes(32).toString('hex')  // 64 hex 字符
  setMeta(store, SECRET_KEY, generated)
  return generated
}

// ---- 具名密钥（画图 / 搜索 API 密钥）----
// 敏感值只存凭据库（meta 表，数据目录内），不进 config.json；读出来只给掩码，绝不回显明文。
// 面板和日志里出现的永远是 maskSecret() 的结果。

// main：主对话 / 反思 / 整理用的那个模型的密钥（规格 2.5 / 2.6）。
// image / search / embed：画图 / 搜索 / 云端语义嵌入各自的密钥，互不共用。
export const SECRET_NAMES = ['main', 'image', 'search', 'embed']

const secretKey = (name) => `secret:${name}`

function assertName(name) {
  if (!SECRET_NAMES.includes(name)) throw new Error(`未知密钥名：${name}（可选：${SECRET_NAMES.join(' / ')}）`)
}

export function isEncryptedSecret(value) {
  return typeof value === 'string' && value.startsWith(ENC_PREFIX)
}

function syncDir(dir) {
  if (process.platform === 'win32') return
  try {
    const fd = openSync(dir, 'r')
    try { fsyncSync(fd) } finally { closeSync(fd) }
  } catch { /* 目录同步失败不阻断已落盘的密钥文件 */ }
}

function discardTemp(path) {
  if (!path) return
  try { unlinkSync(path) } catch { /* 仅清理本次独占创建的临时文件 */ }
}

function readKeyFile(keyPath) {
  let stat
  try {
    stat = lstatSync(keyPath)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  if (!stat.isFile()) throw new Error('invalid-encryption-key')
  const hex = readFileSync(keyPath, 'utf8').trim()
  if (!HEX_KEY_RE.test(hex)) throw new Error('invalid-encryption-key')
  return Buffer.from(hex, 'hex')
}

function createKeyFile(root, keyPath) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const key = randomBytes(32)
  const content = `${key.toString('hex')}\n`
  const tmp = join(root, `${KEY_FILE}.${randomUUID()}.tmp`)
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    writeFileSync(fd, content, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    if (process.platform !== 'win32') {
      try {
        linkSync(tmp, keyPath)
        syncDir(root)
        return key
      } catch (error) {
        if (error.code === 'EEXIST') return readKeyFile(keyPath)
        throw error
      }
    }
    try {
      const targetFd = openSync(keyPath, 'wx', 0o600)
      try {
        writeFileSync(targetFd, content, 'utf8')
        fsyncSync(targetFd)
      } finally {
        closeSync(targetFd)
      }
      return key
    } catch (error) {
      if (error.code === 'EEXIST') return readKeyFile(keyPath)
      throw error
    }
  } finally {
    discardTemp(tmp)
  }
}

function resolveEncryptionKey(store, { dataRoot = undefined, create = false, envKey = ENV_ENC_KEY } = {}) {
  const fromEnv = process.env[envKey]
  const trimmed = typeof fromEnv === 'string' ? fromEnv.trim() : ''
  if (trimmed.length > 0) {
    if (HEX_KEY_RE.test(trimmed)) return Buffer.from(trimmed, 'hex')
    return createHash('sha256').update(fromEnv, 'utf8').digest()
  }
  const root = dataRoot ?? getStoreDataRoot(store)
  if (root) {
    const keyPath = join(root, KEY_FILE)
    const existing = readKeyFile(keyPath)
    if (existing) return existing
    return create ? createKeyFile(root, keyPath) : null
  }
  // 内存测试库无 dataRoot 时，从审计密钥派生独立加密密钥
  return createHash('sha256').update(`lianxi-secret-enc:v1:${getOrCreateAuditSecret(store)}`, 'utf8').digest()
}

function encryptValue(plaintext, key, name) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(`lianxi:secret:v1:${name}`, 'utf8'))
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return `${ENC_PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`
}

function decryptValue(raw, key, name) {
  try {
    const body = raw.slice(ENC_PREFIX.length)
    const parts = body.split(':')
    if (parts.length !== 3) return null
    const [ivB64, tagB64, dataB64] = parts
    if (!ivB64 || !tagB64 || !dataB64 || !BASE64_RE.test(ivB64) || !BASE64_RE.test(tagB64) || !BASE64_RE.test(dataB64)) {
      return null
    }
    const iv = Buffer.from(ivB64, 'base64')
    const tag = Buffer.from(tagB64, 'base64')
    const data = Buffer.from(dataB64, 'base64')
    if (iv.length !== 12 || tag.length !== 16) return null
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(Buffer.from(`lianxi:secret:v1:${name}`, 'utf8'))
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
    return plain.length > 0 ? plain : null
  } catch {
    return null
  }
}

/** 掩码：只留头尾，中间固定长度星号，长度信息也不泄露；太短的整个遮住。 */
export function maskSecret(value) {
  const raw = String(value ?? '')
  if (raw.length === 0) return null
  if (raw.length < 12) return '*'.repeat(8)
  return `${raw.slice(0, 3)}${'*'.repeat(8)}${raw.slice(-2)}`
}

/** 取密钥明文（仅供引擎自己调工具用；对外只给 secretState）。 */
export function getSecret(store, name, opts = {}) {
  assertName(name)
  const raw = getMeta(store, secretKey(name))
  if (!raw || raw.length === 0) return null
  if (!isEncryptedSecret(raw)) return raw
  let key
  try {
    key = resolveEncryptionKey(store, { ...opts, create: false })
  } catch {
    return null
  }
  if (!key) return null
  return decryptValue(raw, key, name)
}

/** 存密钥。空串 = 清掉。默认启用 AES-256-GCM 加密。 */
export function setSecret(store, name, value, opts = {}) {
  assertName(name)
  const v = String(value ?? '').trim()
  if (!v) {
    setMeta(store, secretKey(name), '')
    return { configured: false, masked: null }
  }
  const encrypt = opts.encrypt !== undefined ? opts.encrypt === true : true
  if (encrypt) {
    const key = resolveEncryptionKey(store, { ...opts, create: true })
    setMeta(store, secretKey(name), encryptValue(v, key, name))
  } else {
    setMeta(store, secretKey(name), v)
  }
  return secretState(store, name, opts)
}

/** 只回「配没配」和掩码。 */
export function secretState(store, name, opts = {}) {
  assertName(name)
  const v = getSecret(store, name, opts)
  return { configured: v !== null, masked: maskSecret(v) }
}

/** 按加密开关同步已有密钥（无密钥时不提前创建密钥文件；无法解密的密文保留不覆写）。 */
export function syncSecretEncryption(store, { enabled, dataRoot = undefined, envKey = ENV_ENC_KEY } = {}) {
  let changed = 0
  let skipped = 0
  const encrypt = enabled === true
  for (const name of SECRET_NAMES) {
    const raw = getMeta(store, secretKey(name))
    if (!raw || raw.length === 0) continue
    if (encrypt && !isEncryptedSecret(raw)) {
      setSecret(store, name, raw, { encrypt: true, dataRoot, envKey })
      changed++
    } else if (!encrypt && isEncryptedSecret(raw)) {
      const plain = getSecret(store, name, { dataRoot, envKey })
      if (plain === null) {
        skipped++
        continue
      }
      setSecret(store, name, plain, { encrypt: false, dataRoot, envKey })
      changed++
    }
  }
  return { changed, skipped }
}
