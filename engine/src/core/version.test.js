// src/core/version.test.js
// S0.3 测试：版本化迁移框架能跑通、可回滚。

import test from 'node:test'
import assert from 'node:assert/strict'
import { openStore, getMeta, setMeta } from './store.js'
import { DatabaseSync } from 'node:sqlite'
import { migrate, registerMigration, SCHEMA_VERSION } from './version.js'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function freshRoot() {
  return mkdtempSync(join(tmpdir(), 'lianxi-ver-'))
}

// 顶层注册 0→1 迁移，供所有测试共享（迁移框架的注册表是模块级的）
registerMigration(0, 1,
  (d) => d.exec('CREATE TABLE IF NOT EXISTS t_v1 (id INTEGER)'),
  (d) => d.exec('DROP TABLE IF EXISTS t_v1')
)

test('S0.3：全新库直接到当前版本，不报错', () => {
  const root = freshRoot()
  const db = openStore(root)
  const r = migrate(db, root)
  assert.equal(r.to, SCHEMA_VERSION)
  assert.equal(getMeta(db, 'SCHEMA_VERSION'), String(SCHEMA_VERSION))
  rmSync(root, { recursive: true, force: true })
})

test('S0.3：旧版本能按链迁移', () => {
  const root = freshRoot()
  const db = openStore(root)
  // 先注册一条 0→1 的迁移（测试用）
  registerMigration(0, 1,
    (d) => d.exec('CREATE TABLE IF NOT EXISTS t_v1 (id INTEGER)'),
    (d) => d.exec('DROP TABLE IF EXISTS t_v1')
  )
  const r = migrate(db, root)
  assert.equal(r.to, SCHEMA_VERSION)
  // 迁移后表应存在
  const row = db.prepare("SELECT name FROM sqlite_master WHERE name='t_v1'").get()
  assert.ok(row, '迁移应建表')
  rmSync(root, { recursive: true, force: true })
})

test('S0.3：数据版本高于代码应拒绝（防降级）', () => {
  const root = freshRoot()
  const db = openStore(root)
  setMeta(db, 'SCHEMA_VERSION', '999')
  assert.throws(() => migrate(db, root), /高于代码支持/, '高版本应拒绝降级')
  rmSync(root, { recursive: true, force: true })
})

test('旧库写入新格式前保留完整副本，重复启动不重复备份，旧引擎不能混写', t => {
  const root = freshRoot()
  const db = openStore(root)
  t.after(() => { db.close(); rmSync(root,{recursive:true,force:true}) })
  setMeta(db,'SCHEMA_VERSION','2')
  db.exec(`CREATE TABLE audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL,
    op TEXT NOT NULL, node_id TEXT, prev_hash TEXT, record_hash TEXT, payload TEXT NOT NULL)`)
  const files = () => readdirSync(join(root,'backups')).filter(name => name.startsWith('state-v2-'))
  const upgraded = migrate(db,root)
  assert.deepEqual(upgraded,{migrated:true,from:2,to:SCHEMA_VERSION})
  assert.ok(db.prepare('PRAGMA table_info(audit_log)').all().some(row=>row.name==='version'))
  assert.equal(migrate(db,root).migrated,false)
  assert.throws(()=>migrate(db,root,2),/高于代码支持/)
  assert.equal(files().length,1)
  const previous = new DatabaseSync(join(root,'backups',files()[0]),{readOnly:true})
  try {
    assert.equal(getMeta(previous,'SCHEMA_VERSION'),'2')
    assert.ok(!previous.prepare('PRAGMA table_info(audit_log)').all().some(row=>row.name==='version'))
    assert.equal(previous.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name='audit_log_tip'").get().c,0)
  } finally { previous.close() }
})
