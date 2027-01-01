import { sessionKey, visibleSessions } from '../core/experience.js'
import { contactWindow } from '../core/outreach.js'
import { localWork, memoryMetadata } from './memory.js'
import { sourcesOf } from './archive.js'
import { correctionInfo } from './corrections.js'
import { sourceText, validSource } from './reply.js'
import { safeProfileText, suggestProfile } from './profile-fields.js'
import { personalEvent } from './event-profiles.js'

// 只有主人打开档案页才列窗口。编号沿用技能页的私聊代号，不把会话名或项目名送进状态流。
export function createProfileSources({store,memory,config,book}) {
  const scopeOf=windowId=>book.sign(['skill-scope',sessionKey(windowId)])
  const windows=store.prepare(`SELECT n.session,e.session_hash AS scope,max(e.at) AS lastAt
    FROM experiences e JOIN nodes n ON e.memory_id=n.id
    WHERE e.event_key IS NOT NULL AND e.source IN ('human','work') AND n.layer='contextual'
      AND (n.silenced=0 OR n.id IN (SELECT id FROM memory_settled WHERE reason='consolidated')) AND n.session IS NOT NULL
    GROUP BY e.session_hash,n.session ORDER BY lastAt DESC`)
  const head=store.prepare('SELECT max(revision) AS id FROM experiences WHERE session_hash=?')
  const cursor=session=>session ? head.get(sessionKey(session)).id : null
  // 先取原来的 128 条，再按字段语法所需字面量粗筛。所有候选仍复核身份、原件和更正关系。
  const recent=store.prepare("SELECT r.* FROM (SELECT revision,memory_id AS id FROM experiences WHERE session_hash=? "+
    "AND event_key IS NOT NULL AND memory_id IS NOT NULL AND source IN ('human','work') "+
    "ORDER BY revision DESC LIMIT 128) r JOIN nodes n ON n.id=r.id WHERE n.session=? "+
    "AND CASE WHEN ?='project' THEN instr(n.content,'项目') "+
    "ELSE instr(n.content,'我') OR instr(n.content,'以后') OR instr(n.content,'今后') END")
  const proofOfSpeech=store.prepare(`SELECT source FROM experiences WHERE revision=? AND session_hash=? AND memory_id=?
    AND event_key IS NOT NULL AND source IN ('human','work') AND at=?`)
  const insights=store.prepare("SELECT id FROM nodes WHERE layer='self' AND session IS NULL AND silenced=0 "+
    "AND content LIKE '# 反思'||char(10)||'%' ORDER BY created_at DESC,rowid DESC LIMIT ?")

  function scopes() {
    const choices=new Map()
    for (const {session,scope,lastAt} of windows.iterate()) {
      if (!contactWindow(session) || sessionKey(session)!==scope) continue
      choices.set(scopeOf(session),{session,lastAt})
    }
    // 原件已不再可用时，仍让主人管理自己填过的独立备注。
    for (const id of book.scopes()) {
      if (/^[a-f0-9]{64}$/u.test(id) && !choices.has(id)) choices.set(id,{session:null,lastAt:null})
    }
    choices.set('local',{session:null,lastAt:null})
    return choices
  }

  function sourceFor(id,kind,session,revision) {
    const self=kind==='self'
    if (!self && !contactWindow(session)) return null
    const node=self ? memory.get(id) : memory.getForReply(id,[session])
    if (!node || node.silenced || node.archived || node.protected || !['internal','public'].includes(node.sensitivity)
        || node.layer!==(self?'self':'contextual') || sourcesOf(node.tags).length) return null
    const meta=memoryMetadata(node)
    let text,fields
    if (self) {
      if (node.session!==null || meta.origin!=='self' || meta.recordType!=='reflection') return null
      text=node.content.replace(/^# 反思\n/u,'').trim()
      const value=text.replace(/\r?\n+/gu,' ')
      if (!safeProfileText(value)) return null
      fields={field:'自我反思',value,project:null}
    } else {
      if (meta.origin!=='user' || meta.recordType!=='speech' || node.tags.includes('bound-ellipsis')) return null
      const proof=proofOfSpeech.get(revision,sessionKey(session),node.id,node.createdAt)
      if (!proof || !node.content.startsWith('['+session+'] ')) return null
      text=sourceText(node)
      if (kind==='event') {
        const fields=proof.source==='human' && !localWork(node) && personalEvent(text)
        if (!fields || !validSource(node,memory,visibleSessions(config,session))) return null
        return {fields,source:{at:node.createdAt},proof:{id,revision,
          hash:book.sign(['event-source-v1',session,id,revision,node.createdAt,text])}}
      }
      fields=suggestProfile(text,{work:proof.source==='work' || localWork(node),correction:correctionInfo(node)})
      if (fields?.kind!==kind) return null
    }
    // 汇合多窗时只对能形成字段的句子核验更正和父记录，任何结果仍须先过原件校验。
    if (!validSource(node,memory,self?[null]:visibleSessions(config,session))) return null
    const source={at:node.createdAt,origin:self?'reflection':'user',text}
    const hash=book.sign(['profile-source',kind,id,revision,node.session,source,fields])
    return {proof:self ? {id,hash} : {id,hash,revision},source,fields:{project:fields.project,field:fields.field,value:fields.value}}
  }

  function candidates(kind,session,notices) {
    if (kind==='self' || !contactWindow(session)) return []
    const ids=recent.all(sessionKey(session),session,kind)
    const seen=new Set(ids.map(i=>i.id))
    for (const notice of notices) if (!seen.has(notice.id)) ids.push(notice)
    return ids.map(({id,revision})=>sourceFor(id,kind,session,revision)).filter(Boolean)
  }
  function* earlier(all=false) {
    for (const {id} of insights.iterate(all?-1:24)) {
      if (memory.get(id)?.tags.some(t=>t.startsWith('portrait:'))) continue
      const entry=sourceFor(id,'self',null)
      if (entry) yield {id:entry.proof.hash,at:entry.source.at,text:entry.source.text}
    }
  }
  return {scopeOf,scopes,sourceFor,candidates,cursor,earlier}
}
