// 原窗的真实回复与下一条明确纠正配对。只保存回执索引，绝不将用户输入作为草案文本。
import {createHmac, randomUUID} from 'node:crypto'
import {eventKey, sessionKey} from './experience.js'
import {contactWindow} from './outreach.js'
import {getOrCreateAuditSecret} from './credentials.js'
import {correctionCategory, replyIssues, skillMarkdown, safeSkillDraft, compareSkill} from './skill-rules.js'
import {draftFile} from './skill-store.js'

const states = {draft:'drafted', evaluate:'evaluated', approve:'approved', reject:'rejected', rollback:'rolled_back'}
const transitions = {candidate:['draft','reject'],drafted:['evaluate','reject'],evaluated:['approve','reject'],
  approved:['rollback'],rejected:[],rolled_back:[]}
const owner = peer => peer?.principal?.kind==='owner' && !peer.signal?.aborted
const fail = reason => ({ok:false,reason})
const fields=['id','slug','category','owner_hash','state','draft_markdown','evidence_count','current_score',
  'draft_score','redaction_ok','created_at','decided_at','decided_by','revision']

function valid(body) {
  if (!body || typeof body!=='object' || Array.isArray(body) || typeof body.action!=='string' ||
      !Object.hasOwn(states,body.action) || typeof body.id!=='string' || !/^[a-f0-9-]{36}$/u.test(body.id) ||
      !Number.isSafeInteger(body.revision) || body.revision<0) return false
  const decision=['approve','reject','rollback'].includes(body.action)
  return (!decision || body.confirmed===true) && Object.keys(body).length===(decision?4:3)
}

export function createSkillEvolution({store,config,audit,dataRoot,now}) {
  const pending=new Map()
  const enabled=()=>config.selfEvolutionEnabled===true && config.reviewEnabled===true && config.auditEnabled===true
  const collect=()=>enabled() && config.engineEnabled!==false && !config.workModeEnabled
  const seal=row=>createHmac('sha256',getOrCreateAuditSecret(store))
    .update(JSON.stringify(['skill-proposal-v1',...fields.map(key=>row[key])])).digest('hex')
  const get=id=>store.prepare('SELECT * FROM skill_proposals WHERE id=?').get(id)
  function checked(row) {
    if (!row || row.seal!==seal(row) ||
        (row.redaction_ok===1 && !safeSkillDraft(row.category,row.slug,row.draft_markdown))) throw Error('invalid-record')
    return row
  }

  function record(row,action) {
    const receipt=audit.record('skill_'+action,{payload:{id:row.id,revision:row.revision,state:row.state,
      actor:action==='candidate'?'engine':'owner',category:row.category,evidence:row.evidence_count,
      current:row.current_score,draft:row.draft_score,seal:row.seal}})
    if (!receipt.recordHash || receipt.recordHash!==audit.lastHash()) throw Error('audit')
  }

  // 只认仍可见的同一私聊原件、已收录的助手输出和独立真人回执。解绑不合并历史样本。
  function evidence(scope,category,id) {
    return store.prepare(
      'SELECT f.revision FROM skill_feedback f '+
      'JOIN experiences a ON a.revision=f.prior_revision AND a.session_hash=f.owner_hash '+
      'JOIN experiences b ON b.revision=f.revision AND b.session_hash=f.owner_hash '+
      'JOIN observed_replies r ON r.event_key=f.reply_key '+
      'JOIN nodes x ON x.id=a.memory_id JOIN nodes y ON y.id=b.memory_id '+
      "WHERE f.owner_hash=? AND f.category=? AND f.proposal_id IS ? AND a.source='human' AND b.source='human' "+
      "AND a.event_key IS NOT NULL AND b.event_key IS NOT NULL AND a.revision<b.revision "+
      "AND x.silenced=0 AND y.silenced=0 AND x.layer='contextual' AND y.layer='contextual' "+
      'ORDER BY f.revision DESC LIMIT 3'
    ).all(scope,category,id)
  }

  function reply(windowId,revision,eventId,text) {
    pending.delete(windowId)
    if (!collect() || !contactWindow(windowId) || !Number.isSafeInteger(revision)) return
    const replyKey=eventKey(windowId,eventId,'reply')
    if (!replyKey) return
    const issues=replyIssues(text)
    if (!issues.length) return
    pending.set(windowId,{revision,replyKey,issues,at:now()})
    if (pending.size>100) pending.delete(pending.keys().next().value)
  }

  // 在原始输入事务中计数。没有上一条有效输出或三道开关不齐时，不查询任何技能表。
  function receive(windowId,revision,text,at,eligible) {
    const prior=pending.get(windowId)
    pending.delete(windowId)
    if (!eligible || !prior || !collect() || at<prior.at || at-prior.at>30*60000) return
    const category=correctionCategory(text,prior.issues)
    if (!category) return
    const scope=sessionKey(windowId)
    // 同一窗口的下一条输入才有资格纠正上一答复，即使中间消息由另一实例写入。
    if (store.prepare('SELECT 1 FROM experiences WHERE session_hash=? AND revision>? AND revision<? LIMIT 1')
      .get(scope,prior.revision,revision)) return
    if (store.prepare("SELECT 1 FROM skill_proposals WHERE owner_hash=? AND category=? AND state NOT IN ('rejected','rolled_back')")
      .get(scope,category)) return
    const result=store.prepare('INSERT OR IGNORE INTO skill_feedback(revision,prior_revision,reply_key,owner_hash,category) VALUES(?,?,?,?,?)')
      .run(revision,prior.revision,prior.replyKey,scope,category)
    if (!result.changes) return
    const refs=evidence(scope,category,null)
    if (refs.length!==3 || !audit.verify().ok) return
    const id=randomUUID()
    const row={id,slug:category+'-'+id,category,owner_hash:scope,state:'candidate',draft_markdown:'',
      evidence_count:refs.length,current_score:null,draft_score:null,redaction_ok:0,created_at:at,
      decided_at:null,decided_by:null,revision:0}
    row.seal=seal(row)
    const insert=store.prepare('INSERT INTO skill_proposals('+fields.join(',')+',seal) VALUES ('+fields.map(()=>'?').join(',')+',?)')
    if (insert.run(...fields.map(k=>row[k]),row.seal).changes!==1) throw Error('proposal')
    if (store.prepare('UPDATE skill_feedback SET proposal_id=? WHERE revision IN (?,?,?) AND proposal_id IS NULL')
      .run(id,...refs.map(x=>x.revision)).changes!==3) throw Error('evidence')
    record(checked(get(id)),'candidate')
  }

  function view(row) {
    checked(row)
    const {id,slug,category,state,revision,evidence_count:evidenceCount}=row
    const result={id,slug,category,state,revision,evidenceCount}
    if (row.redaction_ok) result.markdown=row.draft_markdown
    if (row.draft_score!==null) {
      const run=compareSkill(category)
      if (run.currentScore!==row.current_score || run.draftScore!==row.draft_score) throw Error('evaluation')
      Object.assign(result,run)
    }
    return result
  }

  function overview(peer) {
    if (!owner(peer)) return fail('forbidden')
    if (!enabled()) return {ok:true,state:{enabled:false,items:[]}}
    try {
      const rows=store.prepare("SELECT * FROM skill_proposals ORDER BY state IN ('rejected','rolled_back'),rowid DESC LIMIT 100").all()
      return {ok:true,state:{enabled:true,items:rows.map(view)}}
    } catch { return fail('integrity') }
  }

  function act(body,peer) {
    if (!owner(peer)) return fail('forbidden')
    if (!enabled()) return fail('disabled')
    if (!valid(body)) return fail('invalid')
    const {id,revision,action}=body
    const before=get(id)
    if (!before || before.revision!==revision) return fail('stale')
    const originalSeal=before.seal
    let undo
    store.exec('SAVEPOINT skill_review')
    try {
      const row=checked(before)
      if (!transitions[row.state].includes(action)) throw Error('bad-state')
      if (!audit.verify().ok) throw Error('integrity')
      if (!['reject','rollback'].includes(action) && evidence(row.owner_hash,row.category,id).length!==row.evidence_count) {
        throw Error('withdrawn')
      }
      if (action==='draft') {
        row.draft_markdown=skillMarkdown(row.category,row.slug)
        if (!safeSkillDraft(row.category,row.slug,row.draft_markdown)) throw Error('unsafe-draft')
        row.redaction_ok=1
      }
      if (action==='evaluate') {
        const run=compareSkill(row.category)
        row.current_score=run.currentScore
        row.draft_score=run.draftScore
      }
      if (action==='approve') {
        const result=view(row)
        if (!(result.draftScore>result.currentScore && result.draftScore===result.checks.length)) throw Error('regression')
      }
      if (body.confirmed) {
        row.decided_at=now()
        row.decided_by='owner'
      }
      row.state=states[action]
      row.revision++
      row.seal=seal(row)
      const update=store.prepare('UPDATE skill_proposals SET '+fields.map(k=>k+'=?').join(',')+',seal=? WHERE id=? AND revision=?')
      if (update.run(...fields.map(k=>row[k]),row.seal,id,revision).changes!==1) throw Error('stale')
      if (checked(get(id)).seal!==row.seal) throw Error('integrity')
      record(row,action)
      if (!audit.verify().ok) throw Error('integrity')
      if (action==='approve'||action==='rollback') undo=draftFile(dataRoot,row,action==='approve')
      store.exec('RELEASE skill_review')
    } catch (error) {
      try { store.exec('ROLLBACK TO skill_review; RELEASE skill_review') }
      catch (rollbackError) {
        // SQLite 可能已经回滚整个事务，连保存点也不存在。确认原记录仍在才能补偿文件。
        if (get(id)?.seal!==originalSeal) throw rollbackError
      }
      if (undo) undo()
      return fail(['bad-state','withdrawn','stale','regression','integrity','unsafe-draft'].includes(error.message)
        ? error.message:'verification-failed')
    }
    return overview(peer)
  }
  return {reply,receive,api:{overview,act}}
}
