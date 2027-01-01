// 档案只保存主人录入的字段、来源指针和审核状态。原话及反思在使用时回原层取证。
import { createHmac } from 'node:crypto'
import { getMeta,iterateRows,setMeta } from '../core/store.js'
import { getOrCreateAuditSecret } from '../core/credentials.js'

export function ensureProfileSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile_entries (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL,
      payload TEXT NOT NULL, seal TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS profile_by_scope ON profile_entries(scope,kind);
    CREATE UNIQUE INDEX IF NOT EXISTS profile_current ON profile_entries(scope,kind,json_extract(payload,'$.slot'))
      WHERE json_extract(payload,'$.state')='active';
  `)
}

const digest=(secret,parts)=>createHmac('sha256',secret).update(JSON.stringify(parts)).digest('hex')
const stamp=(secret,id,scope,kind,payload)=>digest(secret,['profile-entry',id,scope,kind,payload])

export function validProfileEntries(db,secret) {
  for (const {id,scope,kind,payload,seal} of iterateRows(db.prepare('SELECT id,scope,kind,payload,seal FROM profile_entries'))) {
    if (stamp(secret,id,scope,kind,payload)!==seal) return false
  }
  return true
}

export function createProfileStore(db,audit) {
  const secret=getOrCreateAuditSecret(db)
  const sign=parts=>digest(secret,parts)
  const selected=db.prepare('SELECT * FROM profile_entries WHERE scope=? AND kind=? ORDER BY id')
  const scopes=db.prepare("SELECT DISTINCT scope FROM profile_entries WHERE scope!=? AND kind IN ('user','project','self') AND json_extract(payload,'$.state')!='removed'")
  const recent=db.prepare("SELECT * FROM profile_entries WHERE scope=? AND kind='event' ORDER BY rowid DESC LIMIT 128")
  const watched=db.prepare(`SELECT * FROM profile_entries WHERE scope=? AND kind=?
    AND json_extract(payload,'$.state')='active' AND json_extract(payload,'$.slot')=?`)
  const versionKey=(scope,kind)=>'profiles:version:'+scope+':'+kind
  const exists=db.prepare("SELECT 1 FROM profile_entries WHERE kind=? AND json_extract(payload,'$.state')='active' "+
    "AND json_extract(payload,'$.slot')=? LIMIT 1")
  const cited=db.prepare("SELECT * FROM profile_entries WHERE kind IN ('user','project') "+
    "AND json_extract(payload,'$.cite')=1 AND json_extract(payload,'$.proof.id') IS NOT NULL")
  const put=db.prepare(`INSERT INTO profile_entries(id,scope,kind,payload,seal) VALUES (?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,seal=excluded.seal
    WHERE scope=excluded.scope AND kind=excluded.kind`)
  const erase=db.prepare('DELETE FROM profile_entries WHERE scope=? AND kind=? AND id=?')

  function verify({scope,kind,id,payload,seal}) {
    if (stamp(secret,id,scope,kind,payload)!==seal) throw Error('profile-integrity')
    return {...JSON.parse(payload),id}
  }
  const read=(scope,kind)=>selected.all(scope,kind).map(verify)
  function revoke(ids,at) {
    for (const entry of cited.all()) {
      const row=verify(entry)
      if (ids.has(row.proof.id)) write(entry.scope,entry.kind,'pause',
        {...row,cite:false,paused:true,updatedAt:at,revision:row.revision+1})
    }
  }
  function current(scope,kind,key) {
    const found=watched.get(scope,kind,key)
    return found && verify(found)
  }

  // 上层事务把替换、撤销、审计一起提交。审计中不含姓名、字段、项目名或聊天内容。
  function write(scope,kind,action,{id,...entry}) {
    const remove=entry.state==='removed' && !entry.proof
    const payload=JSON.stringify(entry)
    const seal=stamp(secret,id,scope,kind,payload)
    const result=remove ? erase.run(scope,kind,id) : put.run(id,scope,kind,payload,seal)
    if (result.changes!==1) throw Error('profile-integrity')
    const actor=['pause','reflect','self_write','identify'].includes(action)?'engine':'owner'
    const receipt=audit.record('profile_'+action,{force:true,payload:{actor,id,seal}})
    if (!receipt.recordHash || receipt.recordHash!==audit.lastHash()) throw Error('profile-audit')
    // 即使新增后又删空，旧页的提交许可也不能复用。
    setMeta(db,versionKey(scope,kind),receipt.recordHash)
  }

  function* events(scope,all) {
    const rows=all ? db.prepare("SELECT * FROM profile_entries WHERE scope=? AND kind='event' "+
      "ORDER BY json_extract(payload,'$.at') DESC,id") : recent
    for (const row of iterateRows(rows,scope)) yield verify(row)
  }
  return {read,write,current,sign,events,revoke,hasCurrent:(kind,slot)=>!!exists.get(kind,slot),
    version:(scope,kind)=>getMeta(db,versionKey(scope,kind)),scopes:()=>scopes.all('local').map(row=>row.scope)}
}
