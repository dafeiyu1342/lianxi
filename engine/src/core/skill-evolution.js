// 原窗的真实回复与下一条明确纠正配对。只保存回执索引，绝不将用户输入作为草案文本。
import {createHmac, randomUUID} from 'node:crypto'
import {eventKey, sessionKey} from './experience.js'
import {contactWindow} from './outreach.js'
import {getOrCreateAuditSecret} from './credentials.js'
import {correctionCategory, replyIssues, skillMarkdown, safeSkillDraft, compareSkill} from './skill-rules.js'
import {draftFile} from './skill-store.js'
import {getMeta,setMeta} from './store.js'
import {dateIn} from './tz.js'

const states = {draft:'drafted', evaluate:'evaluated', approve:'approved', reject:'rejected', rollback:'rolled_back'}
const transitions = {candidate:['draft','reject'],drafted:['evaluate','reject'],evaluated:['approve','reject'],
  approved:['rollback'],rejected:[],rolled_back:[]}
const owner = peer => peer?.principal?.kind==='owner' && !peer.signal?.aborted
const fail = reason => ({ok:false,reason})
const fields=['id','slug','category','owner_hash','state','draft_markdown','evidence_count','current_score',
  'draft_score','redaction_ok','created_at','decided_at','decided_by','revision']
const nextAction={candidate:'draft',drafted:'evaluate',evaluated:'approve'}
const meterKey='skill:meter:v1'
const free=action=>action==='reject'||action==='rollback'
const failure=error=>fail(['bad-state','withdrawn','stale','regression','integrity','unsafe-draft',
  'invalid-limit','limit','clock'].includes(error.message)?error.message:'verification-failed')

function valid(body) {
  if (!body || typeof body!=='object' || Array.isArray(body) || typeof body.action!=='string' ||
      !Object.hasOwn(states,body.action) || typeof body.id!=='string' || !/^[a-f0-9-]{36}$/u.test(body.id) ||
      !Number.isSafeInteger(body.revision) || body.revision<0) return false
  const decision=['approve','reject','rollback'].includes(body.action)
  return (!decision || body.confirmed===true) && Object.keys(body).length===(decision?4:3)
}

export function createSkillEvolution({store,config,audit,dataRoot,now=Date.now}) {
  const pending=new Map()
  const enabled=()=>config.selfEvolutionEnabled===true && config.reviewEnabled===true && config.auditEnabled===true
  const collect=()=>enabled() && config.engineEnabled!==false && !config.workModeEnabled
  const automatic=()=>enabled() && config.skillAutoAdoptEnabled===true
  const sign=parts=>createHmac('sha256',getOrCreateAuditSecret(store)).update(JSON.stringify(parts)).digest('hex')
  const seal=row=>sign(['skill-proposal-v1',...fields.map(key=>row[key])])
  const get=id=>store.prepare('SELECT * FROM skill_proposals WHERE id=?').get(id)
  function checked(row) {
    if (!row || row.seal!==seal(row) ||
        (row.redaction_ok===1 && !safeSkillDraft(row.category,row.slug,row.draft_markdown))) throw Error('integrity')
    return row
  }

  // 旧候选、手动导出默认没有这份许可。它只绑定受控类别和本轮已签名的修订。
  const grantKey=row=>'skill:grant:'+row.id
  const permission=(row,kind)=>sign(['skill-grant-v1',kind,row.seal])
  const granted=(row,kind)=>getMeta(store,grantKey(row))===permission(row,kind)
  function saveMeta(key,value) {
    setMeta(store,key,value)
    if (getMeta(store,key)!==value) throw Error('integrity')
  }

  function limit() {
    const n=Object.hasOwn(config,'skillDailyLimit')?config.skillDailyLimit:30
    if (!Number.isSafeInteger(n)||n<0||n>300) throw Error('invalid-limit')
    return n
  }

  // 只记已提交步骤的时间戳，不按 UTC 日期或固定 24 小时清零。
  // 保留跨时区、夏令时切换所需的最近三天，改时区后按新日界重算，不给新额度。
  function meter() {
    const cap=limit(), at=now()
    if (!Number.isSafeInteger(at)) throw Error('clock')
    const raw=getMeta(store,meterKey)
    const last=store.prepare("SELECT record_hash,payload FROM audit_log WHERE op IN "+
      "('skill_candidate','skill_draft','skill_evaluate','skill_approve') ORDER BY id DESC LIMIT 1").get()
    let times=[]
    if (raw!==null) {
      let data
      try {data=JSON.parse(raw)} catch {throw Error('integrity')}
      if (!Array.isArray(data?.times) || !data.times.length ||
          data.seal!==sign([meterKey,data.last,data.times]) ||
          (last && data.last!==last.record_hash)) throw Error('integrity')
      if (data.times.at(-1)>at) throw Error('clock')
      times=data.times.filter(t=>at-t<72*3600000)
    } else if (last?.payload.includes('"meter":')) throw Error('integrity')
    let day,used
    try {
      const zone=config.timezone??undefined
      day=dateIn(at,zone)
      used=times.filter(t=>dateIn(t,zone)===day).length
    } catch {throw Error('clock')}
    return {at,times,quota:{day,limit:cap,used,remaining:Math.max(0,cap-used)}}
  }

  function ticket() {
    const state=meter()
    if (!state.quota.remaining) throw Error('limit')
    return state
  }

  function record(row,action,actor,charge) {
    const receipt=audit.record('skill_'+action,{force:true,payload:{id:row.id,revision:row.revision,state:row.state,
      actor,category:row.category,evidence:row.evidence_count,current:row.current_score,draft:row.draft_score,
      seal:row.seal,...(charge?{meter:{at:charge.at,day:charge.quota.day,used:charge.quota.used+1}}:{})}})
    const last=receipt.recordHash
    if (!last || last!==audit.lastHash()) throw Error('integrity')
    if (charge) {
      const times=[...charge.times,charge.at]
      saveMeta(meterKey,JSON.stringify({last,times,seal:sign([meterKey,last,times])}))
    }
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
    // 额度用尽或技能数据不可核验都不能让正常的真人消息回滚。
    store.exec('SAVEPOINT skill_collect')
    try {
      if (!limit()) throw Error('limit')
      feedback(windowId,prior,revision,at,category)
      store.exec('RELEASE skill_collect')
    } catch (error) {
      store.exec('ROLLBACK TO skill_collect; RELEASE skill_collect')
      return report(error)
    }
  }

  function report(error) {
    const result=failure(error)
    if (result.reason!=='limit') console.warn('[skill-evolution]',result.reason)
    return result
  }

  // 当天最后一步之后才凑齐三条时，只保留已授权的回执组合。旧人工样本没有此标记。
  const waitKey=(scope,category)=>'skill:waiting:'+scope+':'+category
  const waitingSeal=(key,refs)=>sign([key,...refs.map(row=>row.revision)])
  function waiting(scope,category) {
    const key=waitKey(scope,category), saved=getMeta(store,key)
    if (!saved) return null
    const refs=evidence(scope,category,null)
    if (refs.length!==3) return null
    if (saved!==waitingSeal(key,refs)) throw Error('integrity')
    return refs
  }

  function feedback(windowId,prior,revision,at,category) {
    const scope=sessionKey(windowId)
    // 同一窗口的下一条输入才有资格纠正上一答复，即使中间消息由另一实例写入。
    if (store.prepare('SELECT 1 FROM experiences WHERE session_hash=? AND revision>? AND revision<? LIMIT 1')
      .get(scope,prior.revision,revision)) return
    if (store.prepare("SELECT 1 FROM skill_proposals WHERE owner_hash=? AND category=? AND state NOT IN ('rejected','rolled_back')")
      .get(scope,category)) return
    if (automatic() && waiting(scope,category)) return
    const result=store.prepare('INSERT OR IGNORE INTO skill_feedback(revision,prior_revision,reply_key,owner_hash,category) VALUES(?,?,?,?,?)')
      .run(revision,prior.revision,prior.replyKey,scope,category)
    if (!result.changes) return
    const refs=evidence(scope,category,null)
    if (refs.length!==3) return
    if (!audit.verify().ok) throw Error('integrity')
    const charge=meter()
    if (!charge.quota.remaining) {
      if (!automatic()) throw Error('limit')
      const key=waitKey(scope,category)
      saveMeta(key,waitingSeal(key,refs))
      return
    }
    propose(scope,category,refs,charge)
  }

  function propose(scope,category,refs,charge) {
    const id=randomUUID()
    const row={id,slug:category+'-'+id,category,owner_hash:scope,state:'candidate',draft_markdown:'',
      evidence_count:refs.length,current_score:null,draft_score:null,redaction_ok:0,created_at:charge.at,
      decided_at:null,decided_by:null,revision:0}
    row.seal=seal(row)
    const insert=store.prepare('INSERT INTO skill_proposals('+fields.join(',')+',seal) VALUES ('+fields.map(()=>'?').join(',')+',?)')
    if (insert.run(...fields.map(k=>row[k]),row.seal).changes!==1) throw Error('proposal')
    if (store.prepare('UPDATE skill_feedback SET proposal_id=? WHERE revision IN (?,?,?) AND proposal_id IS NULL')
      .run(id,...refs.map(x=>x.revision)).changes!==3) throw Error('evidence')
    const saved=checked(get(id))
    if (saved.seal!==row.seal) throw Error('integrity')
    if (automatic()) saveMeta(grantKey(row),permission(row,'auto'))
    store.prepare('DELETE FROM meta WHERE key=?').run(waitKey(scope,category))
    record(row,'candidate','engine',charge)
  }

  const sourcesValid=row=>evidence(row.owner_hash,row.category,row.id).length===row.evidence_count
  function usable(row) {
    if (!automatic() || !collect() || row.state!=='approved' || !granted(row,'active') || !sourcesValid(row)) return false
    const run=compareSkill(row.category)
    return row.current_score===run.currentScore && row.draft_score===run.draftScore &&
      run.draftScore>run.currentScore && run.draftScore===run.checks.length
  }

  function activeRules(windowId) {
    if (!automatic() || !collect() || !contactWindow(windowId)) return []
    try {
      const rows=store.prepare("SELECT * FROM skill_proposals WHERE owner_hash=? AND state='approved' ORDER BY category")
        .all(sessionKey(windowId))
      if (!rows.length) return []
      if (!audit.verify().ok) throw Error('integrity')
      return rows.map(checked).filter(usable).map(row=>row.category)
    } catch (error) {report(error);return []}
  }

  function view(row,healthy=true) {
    checked(row)
    const {id,slug,category,state,revision,evidence_count:evidenceCount}=row
    const result={id,slug,category,state,revision,evidenceCount,active:healthy && usable(row),
      adoptedBy:state==='approved'?row.decided_by:null,
      autoEligible:healthy && Object.hasOwn(nextAction,state) && granted(row,'auto') && sourcesValid(row)}
    if (row.redaction_ok) result.markdown=row.draft_markdown
    if (row.draft_score!==null) {
      const run=compareSkill(category)
      if (run.currentScore!==row.current_score || run.draftScore!==row.draft_score) throw Error('evaluation')
      Object.assign(result,run)
    }
    return result
  }

  // 只在所有者主动查看时读取。关闭后已存在的待处理项仍允许拒绝或撤回。
  const openItems=store.prepare("SELECT * FROM skill_proposals WHERE state NOT IN ('rejected','rolled_back') ORDER BY rowid DESC")
  function overview(peer) {
    if (!owner(peer)) return fail('forbidden')
    try {
      if (!enabled()) return {ok:true,state:{enabled:false,items:openItems.all().map(row=>view(row,false))}}
      const rows=store.prepare("SELECT * FROM skill_proposals ORDER BY state IN ('rejected','rolled_back'),rowid DESC LIMIT 100").all()
      const healthy=audit.verify().ok
      const state={enabled:true,autoAdopt:automatic(),items:rows.map(row=>view(row,healthy))}
      try { state.quota=meter().quota }
      catch (error) {state.quotaError=failure(error).reason}
      if (!healthy) state.quotaError='integrity'
      return {ok:true,state}
    } catch { return fail('integrity') }
  }

  function act(body,peer) {
    if (!owner(peer)) return fail('forbidden')
    if (!valid(body)) return fail('invalid')
    if (!enabled() && !free(body.action)) return fail('disabled')
    const result=change(body,'owner')
    return result.ok?overview(peer):result
  }

  function change(body,actor,scope) {
    const {id,revision,action}=body
    const before=get(id)
    if (!before || before.revision!==revision) return fail('stale')
    const fromEngine=actor==='engine'
    const exported=before.decided_by==='owner'
    const originalSeal=before.seal
    let undo
    store.exec('SAVEPOINT skill_review')
    try {
      const row=checked(before)
      if (fromEngine && (!automatic() || !collect() || row.owner_hash!==scope ||
          nextAction[row.state]!==action || !granted(row,'auto'))) throw Error('stale')
      if (!transitions[row.state].includes(action)) throw Error('bad-state')
      if (!audit.verify().ok) throw Error('integrity')
      if (!free(action) && !sourcesValid(row)) throw Error('withdrawn')
      const charge=free(action)?null:ticket()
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
      if (action==='approve' || free(action)) {
        row.decided_at=now()
        row.decided_by=actor
      }
      row.state=states[action]
      row.revision++
      row.seal=seal(row)
      const update=store.prepare('UPDATE skill_proposals SET '+fields.map(k=>k+'=?').join(',')+',seal=? WHERE id=? AND revision=?')
      if (update.run(...fields.map(k=>row[k]),row.seal,id,revision).changes!==1) throw Error('stale')
      if (checked(get(id)).seal!==row.seal) throw Error('integrity')
      if (action==='approve' && automatic()) saveMeta(grantKey(row),permission(row,'active'))
      else if (fromEngine) saveMeta(grantKey(row),permission(row,'auto'))
      else store.prepare('DELETE FROM meta WHERE key=?').run(grantKey(row))
      record(row,action,actor,charge)
      if (!audit.verify().ok) throw Error('integrity')
      if ((!fromEngine && action==='approve') || (exported && action==='rollback')) {
        undo=draftFile(dataRoot,row,action==='approve')
      }
      store.exec('RELEASE skill_review')
      return {ok:true,row}
    } catch (error) {
      try { store.exec('ROLLBACK TO skill_review; RELEASE skill_review') }
      catch (rollbackError) {
        // SQLite 可能已经回滚整个事务，连保存点也不存在。确认原记录仍在才能补偿文件。
        if (get(id)?.seal!==originalSeal) throw rollbackError
      }
      if (undo) undo()
      return fromEngine ? report(error) : failure(error)
    }
  }

  // 只能由已准入的原窗触发。一次只做有限的两个类别，每一步独立提交，次日可续。
  function advance(windowId) {
    let steps=0
    if (!automatic() || !collect() || !contactWindow(windowId)) return {ok:true,steps}
    try {
      const scope=sessionKey(windowId)
      for (const category of ['concise-reply','answer-first']) {
        const refs=waiting(scope,category)
        if (!refs) continue
        store.exec('SAVEPOINT skill_resume')
        try {
          if (!audit.verify().ok) throw Error('integrity')
          propose(scope,category,refs,ticket())
          store.exec('RELEASE skill_resume')
          steps++
        } catch (error) {
          store.exec('ROLLBACK TO skill_resume; RELEASE skill_resume')
          throw error
        }
      }
      const pendingRows=store.prepare("SELECT * FROM skill_proposals WHERE owner_hash=? AND state IN "+
        "('candidate','drafted','evaluated') ORDER BY rowid LIMIT 2").all(scope)
      for (let row of pendingRows) {
        if (!granted(checked(row),'auto') || !sourcesValid(row)) continue
        while (Object.hasOwn(nextAction,row.state)) {
          const result=change({action:nextAction[row.state],id:row.id,revision:row.revision},'engine',scope)
          if (!result.ok) return {...result,steps}
          steps++
          row=result.row
        }
      }
      return {ok:true,steps}
    } catch (error) {return {...report(error),steps}}
  }
  return {reply,receive,advance,api:{overview,act,activeRules}}
}
