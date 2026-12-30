#!/usr/bin/env node
// 仅在停机后的本地终端运行。先验证同盘副本，显式确认后再切换，不删除原目录。
import { chmodSync, closeSync, constants, copyFileSync, cpSync, fsyncSync, lstatSync, mkdtempSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { DEFAULT_CONFIG } from '../engine/src/core/config.js'
import { getSecret, SECRET_NAMES } from '../engine/src/core/credentials.js'
import { createRollingBackup, inspectBackupSlot } from '../engine/src/core/rolling-backup.js'
import { getMeta } from '../engine/src/core/store.js'
import { validProfileEntries } from '../engine/src/memory/profile-store.js'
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
        try {
          writeFileSync(file,'',{flag:'wx',mode:0o600})
          added.push([file,lstatSync(file)])
        } catch (error) {
          if (error.code !== 'EEXIST') throw error
        }
      }
      requireSafe(regular(stat(file)), 'unsafe-lock')
      // 早期引擎曾复制活跃的锁库而丢失系统锁，不能把残留的运行日志当作停机证明。
      requireSafe(!stat(file+'-journal')?.size && !stat(file+'-wal')?.size,'locked')
      const db = new DatabaseSync(file,{readOnly:!createMissing})
      handles.push(db)
      try {
        // 只读连接的 EXCLUSIVE 仍允许第二个只读探测通过。切换时真正独占两个锁库，
        // 内存日志只用于这两个锁，避免改名时读写旧路径的旁文件。
        db.exec('PRAGMA busy_timeout=0')
        if (createMissing) db.exec('PRAGMA journal_mode=MEMORY')
        db.exec('BEGIN EXCLUSIVE')
      } catch (error) {
        if ([5,6].includes(error.errcode & 255)) throw new Refusal('locked')
        throw error
      }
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

// 环境密钥可能由多套引擎共用，仅用于审计验签，不能充当数据根标识。
function origin(db, schema) {
  const local = getMeta(db,'audit_secret')
  if (local !== null) {
    requireSafe(typeof local === 'string' && local.length >= 32,'audit-key-missing')
    return {local}
  }
  const signer = schema >= 6 ? db.prepare('SELECT secret FROM art_signing_key WHERE singleton=1').get()?.secret : null
  if (schema >= 6) requireSafe(signer instanceof Uint8Array && signer.length === 32,'incomplete-schema')
  const first = db.prepare('SELECT id,record_hash FROM audit_log ORDER BY id LIMIT 1').get()
  return {signer,first}
}

function sameOrigin(a,b) {
  if (a.local || b.local) return a.local === b.local
  if (a.signer && b.signer) return Buffer.from(a.signer).equals(b.signer)
  // 仅用环境密钥的旧格式没有作品账本，至少需一条双方保留的同一签名记录。
  return a.first && b.first && a.first.id === b.first.id && a.first.record_hash === b.first.record_hash
}

// 只在同盘副本里打开原库，避免 SQLite 在原目录生成 WAL 或共享内存文件。
// 不要求原库整体完好，但须能识别其审计密钥，防止目录误配时恢复另一套数据。
function currentOrigin(root) {
  const temp = mkdtempSync(join(dirname(root),'.lianxi-check-'))
  const copy = join(temp,'state.db')
  try {
    copyFileSync(join(root,'state.db'),copy,constants.COPYFILE_FICLONE)
    const db = new DatabaseSync(copy,{readOnly:true})
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON')
      const version = Number(getMeta(db,'SCHEMA_VERSION'))
      requireSafe(Number.isInteger(version) && version >= 3 && version <= SCHEMA_VERSION,'not-data-root')
      return origin(db,version)
    } finally { db.close() }
  } finally { rmSync(temp,{recursive:true,force:true}) }
}

function verify(dir, expected) {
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
    if (schema >= 7) tables.push('skill_proposals','skill_feedback')
    if (schema >= 8) tables.push('skill_versions','skill_usage')
    if (schema >= 9) tables.push('profile_entries')
    const present = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
    requireSafe(tables.every(t => present.get(t)), 'incomplete-schema')
    if (schema >= 7) {
      db.prepare('SELECT id,slug,category,owner_hash,state,draft_markdown,evidence_count,current_score,draft_score,redaction_ok,created_at,decided_at,decided_by,revision,seal FROM skill_proposals LIMIT 0')
      db.prepare('SELECT revision,prior_revision,reply_key,owner_hash,category,proposal_id FROM skill_feedback LIMIT 0')
    }
    if (schema >= 8) {
      db.prepare('SELECT proposal_id,details FROM skill_versions LIMIT 0')
      db.prepare('SELECT proposal_id,reply_key,offered_at,corrected FROM skill_usage LIMIT 0')
    }
    const source = origin(db,schema)
    requireSafe(sameOrigin(source,expected),'different-root')
    const env = process.env.LIANXI_AUDIT_SECRET
    const key = env?.length >= 32 ? env : source.local
    requireSafe(key,'audit-key-missing')
    const audit = createAudit(db,key).verify()
    requireSafe(audit.ok, 'audit-failed')
    if (schema >= 9) requireSafe(validProfileEntries(db,key),'profile-integrity')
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
      const result = verify(root,identity.origin)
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

// integrity_check 不覆盖业务列名。另起隔离进程试启动第二份副本，迁移、锁、快照均留在副本内。
function checkStartup(copy, temp) {
  const trial = join(temp,'trial')
  cpSync(copy,trial,{recursive:true,force:false,errorOnExist:true,mode:constants.COPYFILE_FICLONE})
  const config = join(trial,'config.json')
  writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),
    modelEnabled:false,chatAutoConnect:false,embedMode:'off',imageEnabled:false,localDrawingEnabled:false,
    sleepEnabled:false,speakEnabled:false,museEnabled:false,backupEnabled:false}))
  const env = { HOME:trial, TMPDIR:trial, HF_HUB_OFFLINE:'1', TRANSFORMERS_OFFLINE:'1' }
  for (const name of ['LIANXI_AUDIT_SECRET','LIANXI_ENCRYPTION_KEY']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  const entry = new URL('../engine/src/index.js',import.meta.url).href
  // 受限终端可能丢失标准流。使用新建临时目录内的独立回执，不能只看退出码。
  const receipt=join(temp,'startup.ok')
  const runTrial = `
      import {writeFileSync} from 'node:fs'
      const deny = () => { process.exitCode = 1; throw Error('offline') }
      globalThis.fetch = deny
      const {boot} = await import(process.argv[1])
      const app = boot({dataRoot:process.cwd(),chatFetch:deny,paintFetch:deny,searchFetch:deny})
      try {
        app.brain.view({countsOnly:true})
        if (!app.brain.audit.verify().ok || (!app.restored.ok && app.restored.reason !== 'no_snapshots')) process.exitCode=1
      } finally { if (app.stop()!==true) process.exitCode=1 }
      if (!process.exitCode) writeFileSync(process.argv[2],'lianxi-startup-ok',{flag:'wx',mode:0o600})
    `
  const probe = spawnSync(process.execPath,['--no-warnings','--input-type=module','-e',runTrial,entry,receipt], {
    cwd:trial, env, timeout:30000, stdio:'ignore',
  })
  requireSafe(probe.status===0 && regular(stat(receipt)) && readFileSync(receipt,'utf8')==='lianxi-startup-ok','incompatible-engine')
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
    const meta = inspectBackupSlot(copy,join(root+'.backup','slot-'+slot.slot+'.meta.json'),slot.slot)
    requireSafe(!meta.unreadable, 'unreadable')
    requireSafe(meta.valid && meta.at === slot.at, 'slot-changed')
    unlinkSync(join(copy,'.backup-meta.json'))
    settings(copy)
    const checked = verify(copy,identity.origin)
    checkJournals(copy)
    checkStartup(copy,temp)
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
  const source = withLocks(root,()=>{
    checkJournals(root)
    return currentOrigin(root)
  })
  const identity = {dev,ino,db,origin:source}
  const {slots,rpoHours,enabled} = settings(root)
  const backup = createRollingBackup({dataRoot:root,slots})
  directory(backup.backupRoot())
  const rows = backup.list()
  const report = {ok:true, mode, enabled, rpoHours}
  const details = row => {
    requireSafe(!row?.unreadable, 'unreadable')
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
      if (!row.ok && !row.unreadable) return {slot:row.slot,valid:false,reason:'missing'}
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
