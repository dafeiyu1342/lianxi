#!/usr/bin/env node
// 仅在停机后的本地终端运行。先验证同盘副本，显式确认后再切换，不删除原目录。
import { chmodSync, closeSync, constants, copyFileSync, cpSync, fsyncSync, lstatSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { DEFAULT_CONFIG } from '../engine/src/core/config.js'
import { getSecret, SECRET_NAMES } from '../engine/src/core/credentials.js'
import { createRollingBackup, inspectBackupSlot } from '../engine/src/core/rolling-backup.js'
import { getMeta } from '../engine/src/core/store.js'
import { SCHEMA_VERSION } from '../engine/src/core/version.js'
import { createAudit } from '../engine/src/governance/audit.js'

const usage = 'node scripts/restore-backup.mjs --data-root <绝对路径> (--list | --slot N --dry-run | --slot N --confirm)'
const locks = ['.writer.sqlite', '.studio.sqlite']
const sidecars = ['state.db-wal', 'state.db-shm', 'state.db-journal']
const stat = file => lstatSync(file, { throwIfNoEntry: false })
const regular = s => s?.isFile() && s.nlink === 1
const same = (a, b) => a?.dev === b.dev && a.ino === b.ino
class Refusal extends Error {}
function requireSafe(condition, reason) {
  if (!condition) throw new Refusal(reason)
}

function argumentsForRestore() {
  const { values, tokens } = parseArgs({ tokens:true, options:{
    'data-root':{type:'string'}, slot:{type:'string'}, list:{type:'boolean'},
    'dry-run':{type:'boolean'}, confirm:{type:'boolean'},
  } })
  const modes = ['list','dry-run','confirm'].filter(key => values[key])
  const dir = values['data-root']
  requireSafe(tokens.length === Object.keys(values).length && modes.length === 1 && dir &&
    (values.list ? values.slot === undefined : /^(?:0|[1-9]\d*)$/u.test(values.slot)), 'usage')
  const root = resolve(dir)
  const contains = path => path === root || path.startsWith(root + sep)
  requireSafe(isAbsolute(dir) && !dir.split(sep).includes('..') && dirname(root) !== dirname(dirname(root)) &&
    ![homedir(), tmpdir(), process.cwd(), import.meta.dirname].some(contains) &&
    !root.split(sep).some(s => s.endsWith('.backup') || s.includes('.broken.')), 'unsafe-root')
  return { root, mode:modes[0], slot:Number(values.slot) }
}

function directory(path) {
  const s = stat(path)
  requireSafe(s?.isDirectory() && realpathSync.native(path) === path, 'unsafe-directory')
  if (process.getuid) requireSafe(s.uid === process.getuid() && !(s.mode & 0o022), 'unsafe-permissions')
  return s
}

function checkTree(path, dev) {
  for (const name of readdirSync(path)) {
    const file = join(path, name), s = lstatSync(file)
    requireSafe(s.dev === dev && (s.isDirectory() || regular(s)), 'unsafe-entry')
    if (s.isDirectory()) checkTree(file, dev)
  }
}

function settings(dir) {
  const file = join(dir,'config.json'), s = stat(file)
  requireSafe(regular(s) && s.size > 0 && s.size <= 1024*1024 && !stat(join(dir,'.config.pending')), 'invalid-config')
  const config = JSON.parse(readFileSync(file,'utf8'))
  requireSafe(config && typeof config === 'object' && !Array.isArray(config), 'invalid-config')
  const {backupSlots:slots, backupIntervalHours:rpoHours, backupEnabled:enabled} = {...DEFAULT_CONFIG, ...config}
  requireSafe(Number.isInteger(slots) && slots >= 1 && slots <= 10 &&
    Number.isInteger(rpoHours) && rpoHours >= 1 && rpoHours <= 168 && typeof enabled === 'boolean', 'invalid-config')
  return {slots, rpoHours, enabled}
}

function checkJournals(dir) {
  for (const file of ['state.db-wal','state.db-journal']) {
    const s = stat(join(dir,file))
    requireSafe(!s || (regular(s) && s.size === 0), 'wal-risk')
  }
}

// 用与引擎相同的 SQLite 排他锁。探测阶段绝不创建文件，切换时两个目录都必须持锁。
function withLocks(dir, action, createMissing = false, moved = null) {
  const handles = [], added = []
  try {
    for (const name of locks) {
      const file = join(dir,name)
      if (!stat(file)) {
        if (!createMissing) continue
        writeFileSync(file,'',{flag:'wx',mode:0o600})
        added.push([file,lstatSync(file)])
      }
      requireSafe(regular(stat(file)), 'unsafe-lock')
      const db = new DatabaseSync(file,{readOnly:true})
      handles.push(db)
      try { db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE') }
      catch (error) {
        if ([5,6].includes(error.errcode & 255)) throw new Refusal('locked')
        throw error
      }
      // 早期引擎曾复制活跃的锁库而丢失系统锁，不能把残留的运行日志当作停机证明。
      requireSafe(!stat(file+'-journal')?.size && !stat(file+'-wal')?.size,'locked')
    }
    return action()
  } finally {
    for (const db of handles) db.close()
    for (const [file,s] of added) {
      if (same(stat(file),s)) unlinkSync(file)
      else if (moved) {
        const old = join(moved,basename(file))
        if (same(stat(old),s)) unlinkSync(old)
      }
    }
  }
}

function auditKey(db) {
  const env = process.env.LIANXI_AUDIT_SECRET
  const key = env?.length >= 32 ? env : getMeta(db,'audit_secret')
  requireSafe(typeof key === 'string' && key.length >= 32, 'audit-key-missing')
  return key
}

// 只在同盘副本里打开原库，避免 SQLite 在原目录生成 WAL 或共享内存文件。
// 不要求原库整体完好，但须能识别其审计密钥，防止目录误配时恢复另一套数据。
function currentKey(root) {
  const temp = mkdtempSync(join(dirname(root),'.lianxi-check-'))
  const copy = join(temp,'state.db')
  try {
    copyFileSync(join(root,'state.db'),copy,constants.COPYFILE_FICLONE)
    const db = new DatabaseSync(copy,{readOnly:true})
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
      const version = Number(getMeta(db,'SCHEMA_VERSION'))
      requireSafe(Number.isInteger(version) && version >= 3 && version <= SCHEMA_VERSION,'not-data-root')
      return auditKey(db)
    } finally { db.close() }
  } finally { rmSync(temp,{recursive:true,force:true}) }
}

function verify(dir, key) {
  checkJournals(dir)
  const db = new DatabaseSync(join(dir,'state.db'),{readOnly:true})
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
    requireSafe(db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok' &&
      !db.prepare('PRAGMA foreign_key_check').get(), 'invalid-database')
    const schema = Number(getMeta(db,'SCHEMA_VERSION'))
    requireSafe(Number.isInteger(schema) && schema >= 3 && schema <= SCHEMA_VERSION, 'unsupported-schema')
    const tables = ['meta','nodes','experiences','audit_log','audit_log_tip']
    if (schema >= 4) tables.push('memory_archive','memory_affairs')
    if (schema >= 5) tables.push('notebook_entries','studio_requests','studio_imports')
    if (schema >= 6) tables.push('art_signing_key','art_drafts','art_intents')
    const present = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    requireSafe(tables.every(t => present.get(t)), 'incomplete-schema')
    requireSafe(auditKey(db) === key,'different-root')
    const audit = createAudit(db,key).verify()
    requireSafe(audit.ok, 'audit-failed')
    for (const name of SECRET_NAMES) {
      if (getMeta(db,'secret:'+name)) requireSafe(getSecret(db,name,{dataRoot:dir}), 'credential-unavailable')
    }
    return {schema, audit:{ok:true,checked:audit.count}}
  } finally { db.close() }
}

function syncParent(path) {
  if (process.platform === 'win32') return
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function install(root, source, identity, suffix) {
  const broken = root + suffix
  requireSafe(!stat(broken) && same(directory(root),identity), 'root-changed')
  const db = stat(join(root,'state.db'))
  requireSafe(same(db,identity.db) && db.ctimeMs === identity.db.ctimeMs && db.size === identity.db.size, 'root-changed')
  checkJournals(root)
  renameSync(root,broken)
  try {
    requireSafe(!stat(root), 'root-changed')
    renameSync(source,root)
    try {
      const result = verify(root,identity.key)
      syncParent(dirname(root))
      return result
    } catch (error) {
      renameSync(root,source)
      throw error
    }
  } catch (error) {
    if (!stat(root)) renameSync(broken,root)
    throw error
  }
}

function staged(root, slot, identity, confirm) {
  const s = directory(slot.dir)
  checkTree(slot.dir,s.dev)
  checkJournals(slot.dir)
  const temp = mkdtempSync(join(dirname(root),'.lianxi-restore-'))
  const copy = join(temp,'verified')
  try {
    // 正常槽位可能含已截断的空 WAL、共享内存、运行中锁库的日志。它们都不属于恢复数据。
    const omit = new Set([...sidecars,...locks.flatMap(lock =>
      [lock,lock+'-journal',lock+'-shm',lock+'-wal'])].map(name => join(slot.dir,name)))
    cpSync(slot.dir,copy,{recursive:true,force:false,errorOnExist:true,filter:file => !omit.has(file)})
    requireSafe(stat(copy)?.isDirectory() && same(stat(slot.dir),s),'slot-changed')
    chmodSync(copy,0o700)
    checkTree(copy,identity.dev)
    checkJournals(slot.dir)
    const meta = inspectBackupSlot(copy,slot.dir+'.meta.json',slot.slot)
    requireSafe(meta.valid && meta.at === slot.at, 'slot-changed')
    unlinkSync(join(copy,'.backup-meta.json'))
    settings(copy)
    const checked = verify(copy,identity.key)
    checkJournals(copy)
    if (!confirm) return checked
    const utc = new Date().toISOString().slice(0,19).replace(/[-:]/gu,'').replace('T','-')
    const brokenSuffix = '.broken.'+utc
    const result = withLocks(copy, () => withLocks(root,
      () => install(root,copy,identity,brokenSuffix),true,root+brokenSuffix),true)
    return {...result,brokenSuffix}
  } finally { rmSync(temp,{recursive:true,force:true}) }
}

function run() {
  const {root,mode,slot} = argumentsForRestore()
  const {dev,ino} = directory(root)
  const db = stat(join(root,'state.db'))
  requireSafe(dev === lstatSync(dirname(root)).dev && regular(db) && db.size >= 100, 'not-data-root')
  checkTree(root,dev)
  const key = withLocks(root,()=>{
    checkJournals(root)
    return currentKey(root)
  })
  const identity = {dev,ino,db,key}
  const {slots,rpoHours,enabled} = settings(root)
  const backup = createRollingBackup({dataRoot:root,slots})
  directory(backup.backupRoot())
  const rows = backup.list()
  const report = {ok:true, mode, enabled, rpoHours}
  const details = row => {
    requireSafe(row?.ok, 'invalid-slot')
    checkJournals(row.dir)
    requireSafe(row.valid, 'invalid-slot')
    const age = Date.now()-row.at
    requireSafe(age >= 0, 'future-backup')
    return {slot:row.slot,at:new Date(row.at).toISOString(),ageHours:Math.ceil(age/36000)/100,
      overdue:age>rpoHours*3600000, ...staged(root,row,identity,mode==='confirm')}
  }
  if (mode === 'list') {
    return {...report,slots:rows.map(row => {
      if (!row.ok) return {slot:row.slot,valid:false,reason:'missing'}
      try { return {...details(row),valid:true} }
      catch (error) { return {slot:row.slot,valid:false,reason:reason(error)} }
    })}
  }
  requireSafe(Number.isSafeInteger(slot) && slot < slots, 'invalid-slot')
  return {...report,...details(rows[slot])}
}

// 错误信息不带本机路径、审计正文或凭据。
function reason(error) {
  if (error instanceof Refusal) return error.message
  if (error.code?.startsWith('ERR_PARSE_ARGS')) return 'usage'
  return 'check-failed'
}
process.umask(0o077)
try { console.log(JSON.stringify(run())) }
catch (error) {
  const code = reason(error)
  console.error(JSON.stringify({ok:false,reason:code,...(code==='usage'?{usage}:{})}))
  process.exitCode = code==='locked' ? 2 : 1
}
