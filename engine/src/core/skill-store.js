import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { safeSkillDraft } from './skill-rules.js'
import { draftText } from './skill-context.js'

export function ensureSkillSchema(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS skill_proposals ("+
    "id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, owner_hash TEXT NOT NULL, category TEXT NOT NULL,"+
    "state TEXT NOT NULL CHECK(state IN ('candidate','drafted','evaluated','approved','rejected','rolled_back')),"+
    "draft_markdown TEXT NOT NULL, evidence_count INTEGER NOT NULL CHECK(evidence_count>=3),"+
    "current_score INTEGER,draft_score INTEGER,redaction_ok INTEGER NOT NULL CHECK(redaction_ok IN (0,1)),"+
    "created_at INTEGER NOT NULL,decided_at INTEGER,decided_by TEXT,revision INTEGER NOT NULL,seal TEXT NOT NULL);"+
    "CREATE UNIQUE INDEX IF NOT EXISTS skill_active ON skill_proposals(owner_hash,category) "+
    "WHERE state NOT IN ('rejected','rolled_back');"+
    "CREATE TABLE IF NOT EXISTS skill_feedback ("+
    "revision INTEGER PRIMARY KEY, prior_revision INTEGER NOT NULL UNIQUE, reply_key TEXT NOT NULL UNIQUE,"+
    "owner_hash TEXT NOT NULL, category TEXT NOT NULL, proposal_id TEXT REFERENCES skill_proposals(id));"+
    "CREATE INDEX IF NOT EXISTS skill_by_source ON skill_feedback(owner_hash,category,proposal_id,revision);"
  )
}

// 新版候选与正在使用的版本共存，验证通过前不替换原规则。
export function ensureSkillHistory(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_versions (
      proposal_id TEXT PRIMARY KEY REFERENCES skill_proposals(id),
      details TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS skill_usage (
      proposal_id TEXT NOT NULL REFERENCES skill_proposals(id),
      reply_key TEXT NOT NULL, offered_at INTEGER NOT NULL,
      corrected INTEGER NOT NULL DEFAULT 0 CHECK(corrected IN (0,1)),
      PRIMARY KEY(proposal_id, reply_key)
    );
    CREATE INDEX IF NOT EXISTS skill_by_category ON skill_proposals(owner_hash,category,state);
    CREATE UNIQUE INDEX IF NOT EXISTS skill_pending ON skill_proposals(owner_hash,category)
      WHERE state IN ('candidate','drafted','evaluated');
    DROP INDEX IF EXISTS skill_active;
  `)
}

const stat = file => lstatSync(file,{throwIfNoEntry:false})
function privateDirectory(dir) {
  const s=stat(dir)
  if (!s?.isDirectory() || realpathSync.native(dir)!==dir ||
      (process.getuid && (s.uid!==process.getuid() || (s.mode & 0o022)))) throw Error('unsafe-directory')
}

// 只发布已核准的固定内容。既有目录（包括空目录）、其他人的文件和链接一概不接管。
export function draftFile(root,row,publish) {
  const {category,slug,draft_markdown:text}=row
  if (row.policy ? draftText({category,level:row.policy.level,choice:row.policy.choice},slug)!==text : !safeSkillDraft(category,slug,text)) throw Error('unsafe-draft')
  const base=resolve(root)
  privateDirectory(base)
  const parent=join(base,'skill-drafts'), dir=join(parent,slug), file=join(dir,'SKILL.md')
  if (publish && !stat(parent)) mkdirSync(parent,{mode:0o700})
  privateDirectory(parent)
  if (publish) mkdirSync(dir,{mode:0o700})
  privateDirectory(dir)
  if (publish) {
    let written
    try {
      const fd=openSync(file,'wx',0o600)
      try {
        written=stat(file)
        writeFileSync(fd,text)
        fsyncSync(fd)
      } finally { closeSync(fd) }
      if (readFileSync(file,'utf8')!==text) throw Error('write-failed')
    } catch (error) {
      if (written && stat(file)?.ino===written.ino) unlinkSync(file)
      if (!stat(file)) rmdirSync(dir)
      throw error
    }
  } else {
    const folder=stat(dir), original=stat(file)
    if (!original?.isFile() || original.nlink!==1 || original.size!==Buffer.byteLength(text) ||
        readdirSync(dir).length!==1) throw Error('changed')
    const fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try {
      if (readFileSync(fd,'utf8')!==text || stat(file)?.ino!==original.ino) throw Error('changed')
    } finally { closeSync(fd) }
    unlinkSync(file)
    try { rmdirSync(dir) }
    catch (error) {
      // 目录中途多出文件时不碰新内容。在原私有目录独占恢复旧草案，随即回滚数据库。
      privateDirectory(dir)
      const current=stat(dir)
      if (current.dev!==folder.dev || current.ino!==folder.ino) throw Error('changed')
      writeFileSync(file,text,{flag:'wx',mode:0o600,flush:true})
      throw error
    }
  }
  return () => draftFile(root,row,!publish)
}
