// src/core/credentials.js
// 凭据模块 —— 敏感值（审计密钥等）的持久化，绝不硬编码、不进 config.json。
//
// 审计 HMAC 密钥：首次启动自动生成随机值，存 meta 表（数据目录内）。
// 之后每次启动读同一把密钥，保证审计链可连续验签。
// 代码里没有任何默认密钥。

import { randomBytes } from 'node:crypto'
import { getMeta, setMeta } from './store.js'

const SECRET_KEY = 'audit_secret'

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

/** 掩码：只留头尾，中间固定长度星号，长度信息也不泄露；太短的整个遮住。 */
export function maskSecret(value) {
  const raw = String(value ?? '')
  if (raw.length === 0) return null
  if (raw.length < 12) return '*'.repeat(8)
  return `${raw.slice(0, 3)}${'*'.repeat(8)}${raw.slice(-2)}`
}

/** 取密钥明文（仅供引擎自己调工具用；对外只给 secretState）。 */
export function getSecret(store, name) {
  assertName(name)
  const v = getMeta(store, secretKey(name))
  return v && v.length > 0 ? v : null
}

/** 存密钥。空串 = 清掉。 */
export function setSecret(store, name, value) {
  assertName(name)
  const v = String(value ?? '').trim()
  setMeta(store, secretKey(name), v)
  return secretState(store, name)
}

/** 只回「配没配」和掩码。 */
export function secretState(store, name) {
  assertName(name)
  const v = getSecret(store, name)
  return { configured: v !== null, masked: maskSecret(v) }
}
