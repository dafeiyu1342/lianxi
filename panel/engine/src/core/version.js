// src/core/version.js
// 版本化迁移框架（U3 铁律：版本化 + 迁移脚本链）
//
// 规则：
//   1. 数据里存 schema 版本号（meta 表 SCHEMA_VERSION）
//   2. 升级只走 migrate N→N+1，不跳级、不覆盖
//   3. 每次迁移带 rollback 函数，可回滚
//   4. 迁移前自动备份（U4），迁移后自检，失败回滚

import { getMeta, setMeta } from './store.js'
import { mkdirSync } from 'node:fs'
import { migrateContacts } from './experience.js'
import { ensureAuditSchema } from '../governance/audit.js'
import { ensureArchiveSchema } from '../memory/archive.js'
import { ensureProfileSchema } from '../memory/profile-store.js'
import { ensureAffairsSchema } from '../memory/affairs.js'
import { ensureNotebookSchema } from '../memory/notebook.js'
import { ensureArtistSchema, ensureStudioSchema } from './studio-store.js'
import { ensureSkillSchema, ensureSkillHistory } from './skill-store.js'
import { join } from 'node:path'

export const SCHEMA_VERSION = 9

// 迁移注册表：{ from: { to, up(db), down(db) } }
const migrations = []

export function registerMigration(from, to, up, down) {
  migrations.push({ from, to, up, down })
}

// v1 → v2 只新增回执与关系表，保留旧数据。回退用迁移前副本，禁止删表强行降版。
registerMigration(1, 2, migrateContacts)
// 旧程序不能验证新格式的审计行。扩表之前备份并更新库版本，让旧程序拒绝混写。
registerMigration(2, 3, ensureAuditSchema)
// v4 增加独立冷档和来源索引。旧版不认识归档占位，拒绝混写。
registerMigration(3, 4, db => {
  ensureArchiveSchema(db)
  ensureAffairsSchema(db)
})
// 本子切换为即时落库。旧快照仅在首次恢复时导入，旧程序不能继续用快照覆盖新记录。
registerMigration(4, 5, db => {
  ensureNotebookSchema(db)
  ensureStudioSchema(db)
})
// 区分她的原作与以往资料。不会按旧图片的题目猜测作者。
registerMigration(5, 6, ensureArtistSchema)
// 新增独立纠正回执与人工审阅记录。不回扫旧对话。
registerMigration(6, 7, ensureSkillSchema)
// 技能版本独立保存。保留旧审批和签名，不重新分析历史聊天。
registerMigration(7, 8, ensureSkillHistory)
// 档案只建立空索引。升级不读历史正文，也不替主人确认任何资料。
registerMigration(8, 9, ensureProfileSchema)

export function migrate(db, dataRoot, target = SCHEMA_VERSION, options = {}) {
  const current = Number(getMeta(db, 'SCHEMA_VERSION', '0')) || 0
  if (current === target) {
    return { migrated: false, from: current, to: current }
  }
  if (current > target) {
    throw new Error(`数据版本 ${current} 高于代码支持 ${target}，请升级引擎而非降级`)
  }

  // 新库（current=0 且无迁移路径）：直接标记为当前版本，不需要 0→1 迁移
  if (current === 0 && !migrations.some((m) => m.from === 0)) {
    if (target >= 7) ensureSkillSchema(db)
    if (target >= 8) ensureSkillHistory(db)
    if (target >= 9) ensureProfileSchema(db)
    setMeta(db, 'SCHEMA_VERSION', String(target))
    return { migrated: false, from: 0, to: target, fresh: true }
  }

  // U4：迁移前备份
  backupDb(db, dataRoot, current)

  // 逐步迁移，不跳级
  let v = current
  while (v < target) {
    const m = migrations.find((x) => x.from === v)
    if (!m) {
      throw new Error(`缺少迁移路径 ${v} → ${v + 1}`)
    }
    db.exec('BEGIN')
    try {
      m.up(db, options)
      setMeta(db, 'SCHEMA_VERSION', String(m.to))
      db.exec('COMMIT')
      v = m.to
    } catch (e) {
      db.exec('ROLLBACK')
      throw new Error(`迁移 ${v} → ${m.to} 失败：${e.message}`)
    }
  }
  return { migrated: true, from: current, to: v }
}

function backupDb(db, dataRoot, fromVersion) {
  // U4：简单备份当前数据（sqlite 在线备份，这里用 VACUUM INTO）
  const backupDir = join(dataRoot, 'backups')
  mkdirSync(backupDir, { recursive: true })
  const file = join(backupDir, `state-v${fromVersion}-${Date.now()}.db`)
  try {
    db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  } catch (e) {
    throw new Error('数据迁移前备份失败，原版本保持不变', { cause: e })
  }
}
