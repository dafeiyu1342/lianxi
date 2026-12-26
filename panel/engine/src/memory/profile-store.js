// 档案只保存主人录入的字段、来源指针和审核状态。原话及反思在使用时回原层取证。
import { createHmac } from 'node:crypto'
import { getOrCreateAuditSecret } from '../core/credentials.js'

export function ensureProfileSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS profile_entries (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, kind TEXT NOT NULL,
      payload TEXT NOT NULL, seal TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS profile_by_scope ON profile_entries(scope,kind);
  `)
}

export function createProfileStore(db,audit) {
  const sign=parts=>createHmac('sha256',getOrCreateAuditSecret(db)).update(JSON.stringify(parts)).digest('hex')
  const selected=db.prepare('SELECT * FROM profile_entries WHERE scope=? AND kind=? ORDER BY id')
  const scopes=db.prepare('SELECT DISTINCT scope FROM profile_entries WHERE scope!=?')
  const put=db.prepare(`INSERT INTO profile_entries(id,scope,kind,payload,seal) VALUES (?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,seal=excluded.seal
    WHERE scope=excluded.scope AND kind=excluded.kind`)
  const erase=db.prepare('DELETE FROM profile_entries WHERE scope=? AND kind=? AND id=?')
  const stamp=(id,scope,kind,payload)=>sign(['profile-entry',id,scope,kind,payload])

  function read(scope,kind) {
    return selected.all(scope,kind).map(({id,payload,seal})=>{
      if (stamp(id,scope,kind,payload)!==seal) throw Error('profile-integrity')
      return {...JSON.parse(payload),id}
    })
  }

  // 上层事务把替换、撤销、审计一起提交。审计中不含姓名、字段、项目名或聊天内容。
  function write(scope,kind,action,{id,...entry}) {
    const remove=entry.state==='removed' && !entry.proof
    const payload=JSON.stringify(entry)
    const seal=stamp(id,scope,kind,payload)
    const result=remove ? erase.run(scope,kind,id) : put.run(id,scope,kind,payload,seal)
    if (result.changes!==1) throw Error('profile-integrity')
    const receipt=audit.record('profile_'+action,{force:true,payload:{actor:'owner',id,seal}})
    if (!receipt.recordHash || receipt.recordHash!==audit.lastHash()) throw Error('profile-audit')
  }

  return {read,write,sign,scopes:()=>scopes.all('local').map(row=>row.scope)}
}
