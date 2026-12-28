// src/core/store.js
// 数据存储层（U2 铁律：数据与代码分离）
//
// node:sqlite，WAL 模式，数据落在 <dataRoot>/state.db。
// 代码升级永不碰这个文件；升级只替换 src/ 代码。

import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join, dirname, basename, resolve } from 'node:path'

export const META_SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`
const SCHEMA = META_SCHEMA + `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  window_id TEXT,
  payload TEXT NOT NULL
);
`

const storeRoots = new WeakMap()

// Node 22.13 的 SQLite 迭代器可能比查询语句活得久（nodejs/node#57493）。
// 只在游标仍可达时保留语句，提前退出或读完后不缓存查询结果。
const cursorStatements = new WeakMap()
export function iterateRows(statement, ...args) {
  const cursor = statement.iterate(...args)
  cursorStatements.set(cursor, statement)
  return cursor
}

// 恢复命令先移开原目录。两次改名之间中断时，不得让自动重启在原处创建空库。
export function prepareDataRoot(dataRoot) {
  const root=resolve(dataRoot)
  if (!existsSync(join(root,'state.db')) && existsSync(dirname(root))) {
    const prefix=basename(root)+'.broken.'
    if (readdirSync(dirname(root)).some(name=>name.startsWith(prefix) && /^\d{8}-\d{6}$/.test(name.slice(prefix.length)))) {
      throw new Error('发现未完成的目录恢复，请停机核对原始备份')
    }
  }
  mkdirSync(root,{recursive:true})
}

export function openStore(dataRoot) {
  const file = join(dataRoot, 'state.db')
  prepareDataRoot(dataRoot)
  const db = new DatabaseSync(file)
  // Node 22.13 的 DatabaseSync 尚无 isOpen。异步回调和单写队列也需要知道关停边界。
  if (!('isOpen' in db)) {
    let open = true
    Object.defineProperty(db, 'isOpen', { get: () => open })
    db.close = () => { DatabaseSync.prototype.close.call(db); open = false }
    db.open = () => { DatabaseSync.prototype.open.call(db); open = true }
  }
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000;')
  db.exec(SCHEMA)
  storeRoots.set(db, dataRoot)
  return db
}

export function getStoreDataRoot(db) {
  return storeRoots.get(db) ?? null
}

export function getMeta(db, key, fallback = null) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key)
  return row ? row.value : fallback
}

export function setMeta(db, key, value) {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, String(value))
}

export function appendEvent(db, { ts, type, windowId = null, payload }) {
  db.prepare('INSERT INTO events (ts, type, window_id, payload) VALUES (?, ?, ?, ?)')
    .run(ts, type, windowId, JSON.stringify(payload))
}
