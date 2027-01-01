// 原窗的真实回复与下一条明确纠正配对。只保存回执索引，绝不将用户输入作为草案文本。
import {createHmac, randomUUID} from 'node:crypto'
import {eventKey, sessionKey} from './experience.js'
import {contactWindow} from './outreach.js'
import {getOrCreateAuditSecret} from './credentials.js'
import {skillMarkdown, safeSkillDraft, compareSkill} from './skill-rules.js'
import {policyCorrection, policyIssues, recurringNeed, POLICY_CATEGORIES} from './skill-policy.js'
import {planOf, decideSkills, method, localMethod, draftText, methodChoices, compareSkills, relatedTo, relations, affectsChecks} from './skill-context.js'
import {skillSource, feedbackExcerpt, reviewSkill, REVIEW_CALLS} from './skill-mentor.js'
import {containsCredential} from '../memory/archive.js'
import {draftFile} from './skill-store.js'
import {getMeta,setMeta} from './store.js'
import {dateIn} from './tz.js'
import {createSerial} from './serial.js'
import {createSkillWriting} from './skill-writing.js'
import {createPublication,installedName,installedDocument} from './skill-publication.js'
import {declinesLearning} from './skill-signals.js'

const states = {draft:'drafted', evaluate:'evaluated', retry:'evaluated', approve:'approved', activate:'approved', reject:'rejected', rollback:'rolled_back'}
const transitions = {candidate:['draft','reject'],drafted:['evaluate','reject'],evaluated:['approve','activate','reject','retry'],
  approved:['activate','rollback'],rejected:[],rolled_back:[]}
const owner = peer => peer?.principal?.kind==='owner' && !peer.signal?.aborted
const fail = reason => ({ok:false,reason})
const fields=['id','slug','category','owner_hash','state','draft_markdown','evidence_count','current_score',
  'draft_score','redaction_ok','created_at','decided_at','decided_by','revision']
const nextAction={candidate:'draft',drafted:'evaluate',evaluated:'approve'}
const meterKey='skill:meter:v1'
const free=action=>action==='reject'||action==='rollback'
const isPending=state=>Object.hasOwn(nextAction,state)
const lifetime=30*60000
const generation=row=>row.policy ? row.policy.version : 1
const fixedText=row=>row.policy ? draftText(planOf(row),row.slug) : skillMarkdown(row.category,row.slug)
const failure=error=>fail(['bad-state','withdrawn','stale','regression','integrity','unsafe-draft','skill-conflict','skill-storage','forbidden',
  'disabled','invalid-limit','limit','clock','related-changed','review-required','busy','model','budget',
  'invalid','duplicate','unchanged','cancelled','incomplete','unavailable','not-connected','timeout','bad-response'].includes(error.message)?error.message:'verification-failed')

function valid(body) {
  if (!body || typeof body!=='object' || Array.isArray(body) || typeof body.action!=='string' ||
      !Object.hasOwn(states,body.action) || typeof body.id!=='string' || !/^[a-f0-9-]{36}$/u.test(body.id) ||
      !Number.isSafeInteger(body.revision) || body.revision<0) return false
  const decision=['approve','activate','reject','rollback','retry'].includes(body.action)
  return (!decision || body.confirmed===true) && Object.keys(body).length===(decision?4:3)
}

export function createSkillEvolution({store,config,audit,dataRoot,hostSkillRoot,now=Date.now,model,llm,canRead,privateScopes}) {
  const pending=new Map(), excerpts=new Map(), jobs=new Map()
  const toolTrace=new Map()
  function tool(windowId,{kind,ok}) {
    const trace=toolTrace.get(windowId)
    if (trace && trace.length<24 && usable()) trace.push({kind,ok})
  }
  // 复盘共用一份日常与走神余额，串行执行整轮，不占用收件和心跳的写入队列。
  const reviews=createSerial()
  let epoch=0, sequence=0
  const enabled=()=>config.selfEvolutionEnabled===true && config.reviewEnabled===true && config.auditEnabled===true
  const usable=()=>enabled() && config.engineEnabled!==false
  const collect=()=>usable() && !config.workModeEnabled
  const automatic=()=>enabled() && config.skillAutoAdoptEnabled===true
  const sign=parts=>createHmac('sha256',getOrCreateAuditSecret(store)).update(JSON.stringify(parts)).digest('hex')
  // 旧记录保留原有验签和导出格式。新记录将方案、父版、依据与复核结果一起签名。
  const seal=row=>row.policy
    ? sign(['skill-proposal-v2',...fields.map(key=>row[key]),row.policy])
    : sign(['skill-proposal-v1',...fields.map(key=>row[key])])
  const details=store.prepare('SELECT details FROM skill_versions WHERE proposal_id=?')
  const writeDetails=store.prepare('INSERT INTO skill_versions(proposal_id,details) VALUES(?,?) '+
    'ON CONFLICT(proposal_id) DO UPDATE SET details=excluded.details')
  // 导出只保留文件，不能挤掉用户正在使用的旧版。暂停的授权占据原位，不能隐式复活更旧版本。
  const approved=store.prepare("SELECT * FROM skill_proposals WHERE owner_hash=? AND category=? AND state='approved' ORDER BY rowid DESC")
  // 范围与规则一起签名。旧版本没有 audience，始终按原窗验权，不能靠更改配置扩大许可。
  const available=store.prepare("SELECT p.* FROM skill_proposals p JOIN skill_versions v ON v.proposal_id=p.id "+
    "WHERE p.category=? AND p.state='approved' AND json_extract(v.details,'$.audience')='global' "+
    "ORDER BY json_extract(v.details,'$.version') DESC,p.rowid DESC")
  const latestEdition=store.prepare("SELECT max(json_extract(v.details,'$.version')) n FROM skill_versions v "+
    "JOIN skill_proposals p ON v.proposal_id=p.id WHERE p.category=?")
  const global=row=>row.policy?.audience==='global'
  const hasGrant=row=>granted(row,'manual') || granted(row,'active')
  function current(scope,category,except) {
    const rows=scope==='global' ? available.iterate(category) : approved.iterate(scope,category)
    for (const raw of rows) {
      if (raw.id===except) continue
      const row=checked(raw)
      if (global(row)!==(scope==='global')) continue
      if (hasGrant(row)) return row
    }
    return null
  }
  const scopeOf=scope=>sign(['skill-scope',scope])
  const nextEdition=category=>{
    const {n}=latestEdition.get(category)
    if (n===null) return 1
    if (!Number.isSafeInteger(n) || n<1) throw Error('integrity')
    return n+1
  }
  const scopeLabel=scope=>scopeOf(scope).slice(0,6).toUpperCase()
  const get=id=>store.prepare('SELECT * FROM skill_proposals WHERE id=?').get(id)
  function checked(row) {
    if (!row) throw Error('integrity')
    const version=details.get(row.id)
    if (version) row.policy=JSON.parse(version.details)
    if (row.seal!==seal(row)) throw Error('integrity')
    if (row.redaction_ok===1 && (row.policy ? fixedText(row)!==row.draft_markdown
      : !safeSkillDraft(row.category,row.slug,row.draft_markdown))) throw Error('integrity')
    return row
  }

  // 旧候选、手动导出默认没有这份许可。它只绑定受控类别和本轮已签名的修订。
  const grantKey=row=>'skill:grant:'+row.id
  const permission=(row,kind)=>sign(['skill-grant-v1',kind,row.seal])
  // 旧版可能给一次人工导出附带 active。只有引擎自主采纳的行才能沿用此许可。
  const granted=(row,kind)=>(kind!=='active' || row.decided_by==='engine') && getMeta(store,grantKey(row))===permission(row,kind)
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
      "('skill_candidate','skill_draft','skill_evaluate','skill_approve','skill_retry','skill_activate') ORDER BY id DESC LIMIT 1").get()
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
    const op=action==='activate' && !charge ? 'enable' : action
    const receipt=audit.record('skill_'+op,{force:true,payload:{id:row.id,revision:row.revision,state:row.state,
      actor,category:row.category,evidence:row.evidence_count,current:row.current_score,draft:row.draft_score,
      seal:row.seal,...(charge?{meter:{at:charge.at,day:charge.quota.day,used:charge.quota.used+1}}:{})}})
    const last=receipt.recordHash
    if (!last || last!==audit.lastHash()) throw Error('integrity')
    if (charge) {
      const times=[...charge.times,charge.at]
      saveMeta(meterKey,JSON.stringify({last,times,seal:sign([meterKey,last,times])}))
    }
  }

  const writing=createSkillWriting({store,config,model,llm,audit,privateScopes,sign,enabled:usable,automatic,canRead,report,
    ticket,saveMeta,record,changed:()=>{sequence++},reviews,now,publish:row=>published?.sync(installedName(row)),notifyPublication})
  const listeners=new Set()
  function watchPublication(listener) {
    if (typeof listener!=='function') throw TypeError('Expected a publication listener')
    listeners.add(listener)
    return ()=>listeners.delete(listener)
  }
  function notifyPublication(change) {
    if (!change) return
    try { change.commit() }
    catch { console.warn('[skill-evolution] 已落盘技能的回执需在重启后核对') }
    for (const listener of listeners) {
      try { listener() }
      catch { console.warn('[skill-evolution] 宿主技能目录刷新失败') }
    }
  }
  const published=createPublication({root:hostSkillRoot,dataRoot,store,sign,saveMeta,documents(){
    if (!usable()) return new Map()
    if (!audit.verify().ok) throw Error('integrity')
    const rows=[...eligibleRules('global'),...writing.shared()]
    return new Map(rows.map(row=>[installedName(row),installedDocument(row)]))
  }})

  // 只认仍可见的同一私聊原件、已收录的助手输出和独立真人回执。解绑不合并历史样本。
  const evidenceSource=
    ' FROM skill_feedback f '+
    // SQLite 先从技能反馈按 revision 定位经历，避免进度翻页时扫描所有无关对话。
    'CROSS JOIN experiences a ON a.revision=f.prior_revision AND a.session_hash=f.owner_hash '+
    'CROSS JOIN experiences b ON b.revision=f.revision AND b.session_hash=f.owner_hash '+
    'JOIN observed_replies r ON r.event_key=f.reply_key '+
    'JOIN nodes x ON x.id=a.memory_id JOIN nodes y ON y.id=b.memory_id '+
    "WHERE a.source='human' AND b.source='human' "+
    "AND a.event_key IS NOT NULL AND b.event_key IS NOT NULL AND a.revision<b.revision "+
    "AND x.layer='contextual' AND y.layer='contextual' "+
    "AND (x.silenced=0 OR EXISTS(SELECT 1 FROM memory_settled s WHERE s.id=x.id AND s.reason='consolidated')) "+
    "AND (y.silenced=0 OR EXISTS(SELECT 1 FROM memory_settled s WHERE s.id=y.id AND s.reason='consolidated')) "+
    "AND x.session=y.session AND x.sensitivity IN ('internal','public') AND y.sensitivity IN ('internal','public') "+
    "AND x.verification_state IS NOT 'rejected' AND y.verification_state IS NOT 'rejected' "
  const readable=(scope,r)=>sessionKey(r.session)===scope &&
    (!canRead || (canRead(r.previous,r.session) && canRead(r.feedback,r.session)))
  const evidenceRows=store.prepare(
    'SELECT f.revision,b.at,a.memory_id AS previous,b.memory_id AS feedback,f.reply_key AS answer,'+
    'x.session AS session,x.content AS question,y.content AS correction'+evidenceSource+
    'AND f.owner_hash=? AND f.category=? AND f.proposal_id IS ? ORDER BY f.revision DESC LIMIT 3')
  function evidence(scope,category,id) {
    return evidenceRows.all(scope,category,id).filter(r=>readable(scope,r))
  }
  // 只在主人查看原窗事件时核对纠正。只返回类别和时间，不把原话或其他私聊的回执带进档案。
  const feedbackQuery=
    'SELECT f.revision,f.category,b.at,a.memory_id AS previous,b.memory_id AS feedback,'+
    'x.session AS session,y.content AS correction'+evidenceSource+
    'AND f.owner_hash=? ORDER BY '
  const recentFeedback=store.prepare(feedbackQuery+'f.revision DESC LIMIT 64')
  const allFeedback=store.prepare(feedbackQuery+'b.at DESC,f.revision DESC')
  function* feedbackHistory(session,all=false) {
    if (!collect() || !contactWindow(session)) return
    const scope=sessionKey(session), prefix='['+session+'] '
    for (const r of (all?allFeedback:recentFeedback).iterate(scope)) {
      if (!POLICY_CATEGORIES.includes(r.category) || r.session!==session || !readable(scope,r) ||
          !r.correction.startsWith(prefix) ||
          policyCorrection(r.correction.slice(prefix.length),[r.category,'optional-example'])!==r.category) continue
      yield {category:r.category,at:r.at,revision:r.revision}
    }
  }

  const proof=refs=>sign(['skill-evidence',...refs.map(r=>[r.revision,r.at,r.previous,r.feedback,r.answer,r.question,r.correction])])

  function reply(windowId,revision,eventId,text,question='',offered=[],permitted=false,local=false) {
    pending.delete(windowId)
    if (!usable() || !contactWindow(windowId) || !Number.isSafeInteger(revision)) return
    const replyKey=eventKey(windowId,eventId,'reply')
    if (!replyKey) return
    if (privateScopes && toolTrace.has(windowId) && config.skillDailyLimit!==0) {
      writing.observe(windowId,revision,replyKey,question,text,toolTrace.get(windowId),permitted)
    }
    if (offered.length) sequence++
    for (const id of offered) {
      if (typeof id==='object' && id) {
        writing.offered(scopeOf(sessionKey(windowId)),id,revision)
        continue
      }
      const row=get(id)
      if (row && row.state==='approved' && (row.owner_hash===sessionKey(windowId) || global(checked(row)))) {
        store.prepare('INSERT OR IGNORE INTO skill_usage(proposal_id,reply_key,offered_at) VALUES(?,?,?)').run(id,replyKey,now())
      }
    }
    if (local || !collect()) return
    const issues=policyIssues(text,question)
    // 只有同一原窗正常完成答复，才可将已暂缓的旧稿交给下一版接替。
    if (permitted && automatic() && config.skillModelReviewEnabled && excerpts.size>=3) advance(windowId,true)
    if (!issues.length) return
    const sample=permitted && config.skillModelReviewEnabled===true && !containsCredential(question) &&
      !containsCredential(text) ? skillSource(question,text) : null
    pending.set(windowId,{revision,replyKey,issues,at:now(),sample,epoch,auto:automatic(),connection:model?.signal})
    if (pending.size>100) pending.delete(pending.keys().next().value)
  }

  // 在原始输入事务中计数。没有上一条有效输出或三道开关不齐时，不查询任何技能表。
  function receive(windowId,revision,text,at,eligible,permitted=false,observing=eligible) {
    toolTrace.delete(windowId)
    if (observing && declinesLearning(text)) {
      pending.delete(windowId)
      writing.stopReview(windowId,sessionKey(windowId))
      return false
    }
    if (!observing) writing.forget(windowId)
    if (observing && usable() && contactWindow(windowId)) {
      toolTrace.set(windowId,[])
      if (toolTrace.size>100) toolTrace.delete(toolTrace.keys().next().value)
    }
    const prior=pending.get(windowId)
    pending.delete(windowId)
    if (!eligible || !prior || !collect() || at<prior.at || at-prior.at>30*60000) return
    const category=policyCorrection(text,prior.issues)
    if (!category) return
    // 额度用尽或技能数据不可核验都不能让正常的真人消息回滚。
    let saved,sample
    store.exec('SAVEPOINT skill_collect')
    try {
      if (!limit()) throw Error('limit')
      if (permitted && prior.sample && prior.epoch===epoch && config.skillModelReviewEnabled===true &&
          prior.connection===model?.signal && !prior.connection?.aborted) sample=feedbackExcerpt(prior.sample,text)
      saved=feedback(windowId,prior,revision,at,category,sample)
      store.exec('RELEASE skill_collect')
    } catch (error) {
      store.exec('ROLLBACK TO skill_collect; RELEASE skill_collect')
      return report(error)
    }
    sequence++
    if (saved && sample) {
      prune()
      const pair=store.prepare('SELECT a.memory_id AS previous,b.memory_id AS feedback FROM experiences a,experiences b '+
        'WHERE a.revision=? AND b.revision=?').get(prior.revision,revision)
      if (pair) excerpts.set(revision,{sample,at,scope:sessionKey(windowId),connection:prior.connection,...pair})
      if (excerpts.size>96) excerpts.delete(excerpts.keys().next().value)
    }
  }

  function report(error) {
    const result=failure(error)
    if (result.reason!=='limit') console.warn('[skill-evolution]',result.reason)
    return result
  }

  // 同窗同类最多保留一个待审项和一批等候依据。授权绑定原件，不从当前开关倒推。
  const waitKey=(scope,category)=>'skill:waiting:'+scope+':'+category
  const pendingRow=store.prepare("SELECT * FROM skill_proposals WHERE owner_hash=? AND category=? AND state IN ('candidate','drafted','evaluated')")
  const queued=store.prepare("SELECT key,value FROM meta WHERE key GLOB ? AND value NOT GLOB 'partial:*'")
  const stamp=(key,refs,kind)=>kind+':'+sign([key,kind,proof(refs)])
  function waiting(scope,category,saved) {
    const key=waitKey(scope,category)
    if (saved===null) return null
    const refs=evidence(scope,category,null)
    if (refs.length!==3) return null
    // 旧版只给符合自主条件、恰逢额度耗尽的三份回执签过此标记。
    if (saved===sign([key,...refs.map(r=>r.revision)])) return {refs,auto:true}
    const kind=saved.split(':',1)[0]
    if (!['auto','manual','auto-review','manual-review'].includes(kind) || saved!==stamp(key,refs,kind)) throw Error('integrity')
    return {refs,auto:kind.startsWith('auto'),review:kind.endsWith('-review')}
  }

  function feedback(windowId,prior,revision,at,category,sample) {
    const scope=sessionKey(windowId)
    // 同一窗口的下一条输入才有资格纠正上一答复，即使中间消息由另一实例写入。
    if (store.prepare('SELECT 1 FROM experiences WHERE session_hash=? AND revision>? AND revision<? LIMIT 1')
      .get(scope,prior.revision,revision)) return
    // 同类候选正在复核时，新的纠正仍计入实际收到过该提示的那一版。
    // reply_key 已绑定当前会话与答复。其他窗口采用全局方法时也应计入这一版的纠正。
    store.prepare('UPDATE skill_usage SET corrected=1 WHERE reply_key=? AND proposal_id IN '+
      '(SELECT id FROM skill_proposals WHERE category=?)').run(prior.replyKey,category)
    const key=waitKey(scope,category), saved=getMeta(store,key)
    const batch=waiting(scope,category,saved)
    let result
    if (batch) {
      // 只补充自主接替批次中已失效的临时索引。人工批次、有效片段和所有已成稿的依据均不变。
      if (!batch.auto || !batch.review || !prior.auto || !sample || revision<=batch.refs[0].revision) return
      const old=pendingRow.get(scope,category)
      if (!old || !canRelearn(checked(old)) || !sourcesValid(old) || changed(old)) return
      prune()
      const stale=batch.refs.findLast(r=>!excerpts.has(r.revision))
      if (!stale) return
      result=store.prepare('UPDATE OR IGNORE skill_feedback SET revision=?,prior_revision=?,reply_key=? '+
        'WHERE revision=? AND owner_hash=? AND category=? AND proposal_id IS NULL')
        .run(revision,prior.revision,prior.replyKey,stale.revision,scope,category)
    } else {
      result=store.prepare('INSERT OR IGNORE INTO skill_feedback(revision,prior_revision,reply_key,owner_hash,category) VALUES(?,?,?,?,?)')
        .run(revision,prior.revision,prior.replyKey,scope,category)
    }
    if (!result.changes) return
    const refs=evidence(scope,category,null)
    if (batch && (refs.length!==3 || refs[0].revision!==revision)) throw Error('integrity')
    if (refs[0]?.revision!==revision) return
    const auto=prior.auto && automatic() && (!!batch || refs.length===1 || saved===stamp(key,refs.slice(1),'partial'))
    if (refs.length<3) {
      // 只给整批均获授权的部分证据保留许可。容量之外只失去自动许可，人工证据仍在。
      if (auto) {
        saveMeta(key,stamp(key,refs,'partial'))
        store.prepare("DELETE FROM meta WHERE key IN (SELECT key FROM meta WHERE key GLOB 'skill:waiting:*' "+
          "AND value GLOB 'partial:*' ORDER BY rowid DESC LIMIT -1 OFFSET 96)").run()
      } else if (saved!==null) store.prepare('DELETE FROM meta WHERE key=?').run(key)
      return true
    }
    if (!audit.verify().ok) throw Error('integrity')
    const charge=meter()
    if (pendingRow.get(scope,category) || !charge.quota.remaining) {
      const kind=(auto?'auto':'manual')+(config.skillModelReviewEnabled===true?'-review':'')
      saveMeta(key,stamp(key,refs,kind))
      return true
    }
    propose(scope,category,refs,charge,auto)
    return true
  }

  function propose(scope,category,refs,charge,auto,review=false,held=null) {
    const id=randomUUID()
    const row={id,slug:category+'-'+id,category,owner_hash:scope,state:'candidate',draft_markdown:'',
      evidence_count:refs.length,current_score:null,draft_score:null,redaction_ok:0,created_at:charge.at,
      decided_at:null,decided_by:null,revision:0}
    const parent=current('global',category)
    const prior=parent && sourcesValid(parent) ? planOf(parent) : null
    row.policy={audience:'global',version:nextEdition(category),level:prior?2:1,base:prior,parent:parent?.id ?? null,parentSeal:parent?.seal ?? null,
      trials:2,recurring:(parent?.owner_hash===scope && prior?.recurring===true) || recurringNeed(category,refs),
      proof:proof(refs),review:(review || config.skillModelReviewEnabled===true)?'waiting':'local',choice:null}
    // 在同一保存点释放待审位置。旧版保留原稿、回测和依据，不记作所有者拒绝。
    if (held) {
      row.policy.replaces=generation(held)
      held.policy.replacedBy=row.policy.version
      if (held.policy.model.status==='pending') held.policy.model={status:'held',reason:'cancelled'}
      held.state='rejected'
      held.decided_at=charge.at
      held.decided_by='engine'
      update(held,held.revision,'engine','supersede',null,null)
    }
    if (row.policy.review==='local') row.policy.choice=localMethod(category,refs)
    row.seal=seal(row)
    const insert=store.prepare('INSERT INTO skill_proposals('+fields.join(',')+',seal) VALUES ('+fields.map(()=>'?').join(',')+',?)')
    if (insert.run(...fields.map(k=>row[k]),row.seal).changes!==1) throw Error('proposal')
    if (store.prepare('UPDATE skill_feedback SET proposal_id=? WHERE revision IN (?,?,?) AND proposal_id IS NULL')
      .run(id,...refs.map(x=>x.revision)).changes!==3) throw Error('evidence')
    writeDetails.run(id,JSON.stringify(row.policy))
    const saved=checked(get(id))
    if (saved.seal!==row.seal) throw Error('integrity')
    if (auto && automatic()) saveMeta(grantKey(row),permission(row,'auto'))
    store.prepare('DELETE FROM meta WHERE key=?').run(waitKey(scope,category))
    record(row,'candidate','engine',charge)
  }

  const refsOf=row=>evidence(row.owner_hash,row.category,row.id)
  // 只缓存这组三条纠正是否独立支持该问法。每次仍按签名父版逐条验源，不跨过中间许可。
  const independent=new Map()
  function sourcesValid(row,refs=refsOf(row)) {
    while (refs.length===row.evidence_count && (!row.policy || proof(refs)===row.policy.proof)) {
      if (!row.policy?.recurring || !row.policy.base?.recurring) return true
      if (!independent.has(row.seal)) {
        independent.set(row.seal,recurringNeed(row.category,refs))
        if (independent.size>96) independent.delete(independent.keys().next().value)
      }
      if (independent.get(row.seal)) return true
      const parent=get(row.policy.parent)
      if (!parent || parent.seal!==row.policy.parentSeal || parent.owner_hash!==row.owner_hash ||
          parent.category!==row.category || parent.state!=='approved') return false
      checked(parent)
      // 继承核对的是父版当时的许可。当前开关只约束当前版本，不能连带停掉手动采纳的新版。
      if (!parent.policy?.recurring || generation(parent)>=generation(row) || !hasGrant(parent)) return false
      row=parent
      refs=refsOf(row)
    }
    return false
  }
  const audience=row=>global(row)?'global':row.owner_hash
  const newest=row=>hasGrant(row) ? current(audience(row),row.category)?.id===row.id
    : approved.get(row.owner_hash,row.category)?.id===row.id
  const checkedRun=row=>row.policy
    ? compareSkills(planOf(row),row.policy.base,row.policy.peers)
    : compareSkill(row.category)
  function passed(row) {
    if (row.draft_score===null) return false
    const run=checkedRun(row)
    if (row.draft_score!==run.draftScore || row.current_score!==run.currentScore || run.draftScore!==run.checks.length) return false
    if (row.policy ? !run.passed && !refining(row,run) : run.currentScore>=run.draftScore) return false
    const result=row.policy?.model
    return !row.policy || row.policy.review==='local' || (result?.status==='passed' &&
      result.total>0 && result.draftScore===result.total && result.currentScore<result.draftScore)
  }
  // 同一覆盖范围上的后续改进不能靠重复相同的本地题得分，只接受独立盲评证实的方法改进。
  function refining(row,run) {
    return row.policy.review==='waiting' && row.policy.level===2 && row.policy.base?.level===2 &&
      !run.regressed && run.currentScore===run.draftScore && run.draftScore===run.checks.length
  }
  function authorized(row) {
    return granted(row,'manual') || (automatic() && granted(row,'active'))
  }
  function eligibleRules(scope,globalOnly=false) {
    if (!usable()) return []
    return POLICY_CATEGORIES.map(c=>{
      const shared=current('global',c)
      return shared || (globalOnly || scope==='global' ? null : current(scope,c))
    }).filter(row=>row && authorized(row) && sourcesValid(row) && passed(row))
      .sort((a,b)=>a.category.localeCompare(b.category))
  }

  // 全局稿不以某个私聊的专属做法为基线。无关技能变更不使待审项过期。
  function basis(row) {
    const peers=eligibleRules(audience(row)).filter(other=>relatedTo(row.category,other.category))
    const affected=peers.filter(p=>affectsChecks(planOf(row),row.policy?.base,planOf(p)))
    return {peers:peers.map(planOf),key:sign(affected.map(p=>[p.id,p.seal]))}
  }
  function parentChanged(row) {
    if (!row.policy) return false
    const prior=current(audience(row),row.category,row.id)
    return (prior?.seal ?? null)!==row.policy.parentSeal || !!(row.policy.base && !sourcesValid(prior))
  }
  function changed(row) {
    return row.policy && (parentChanged(row) || row.policy.context!==basis(row).key)
  }
  function resolve(windowId,message,globalOnly=config.workModeEnabled===true) {
    if (!usable() || !contactWindow(windowId)) return {hint:'',ids:[],categories:[]}
    try {
      const scope=sessionKey(windowId)
      const rules=eligibleRules(scope,globalOnly)
      const extra=message!==undefined && privateScopes ? writing.resolve(globalOnly?'global':scopeOf(scope),message) : null
      if (!rules.length && !extra) return {hint:'',ids:[],categories:[]}
      if (!audit.verify().ok) throw Error('integrity')
      const categories=rules.map(r=>r.category)
      if (message===undefined) return {categories}
      const result=decideSkills(rules.map(planOf),message)
      const ids=rules.filter(r=>result.applied.includes(r.category)).map(r=>r.id)
      if (extra) ids.push({id:extra.id,version:extra.version,scope:extra.scope})
      return {hint:[result.hint,extra?.hint].filter(Boolean).join('\n'),ids,categories}
    } catch (error) {report(error);return {hint:'',ids:[],categories:[]}}
  }
  const activeRules=windowId=>resolve(windowId).categories

  // 自我档案和回复使用同一适用范围。只展示方法，不复制草案、纠正记录或会话号。
  function methods(windowId) {
    if (!usable() || (windowId!==null && !contactWindow(windowId)) || !audit.verify().ok) return []
    const scope=windowId===null ? 'global' : sessionKey(windowId)
    return eligibleRules(scope,config.workModeEnabled).map(row=>({
      category:row.category,method:method(planOf(row)),version:generation(row),
    })).concat(privateScopes?writing.methods(config.workModeEnabled || windowId===null?'global':scopeOf(scope)):[])
  }

  function prune() {
    const at=now()
    for (const [key,entry] of excerpts) if (at<entry.at || at-entry.at>=lifetime ||
      entry.connection!==model?.signal || entry.connection?.aborted) excerpts.delete(key)
    for (const [key,entry] of pending) if (at<entry.at || at-entry.at>=lifetime) pending.delete(key)
  }
  function samplesFor(row,refs) {
    prune()
    const samples=refs.map(r=>excerpts.get(r.revision)).filter(x=>x?.scope===row.owner_hash)
    return samples.length===3 ? samples.map(x=>x.sample) : null
  }
  function canRelearn(row) {
    if (row.state!=='evaluated' || row.policy?.review!=='waiting' || jobs.has(row.id) ||
        !automatic() || config.skillModelReviewEnabled!==true || !granted(row,'auto')) return false
    const result=row.policy.model
    // 已中断的任务没有活跃队列项。只允许另起一稿，不续调原请求。人工接手会撤销原自动许可。
    if (result?.status==='pending') return true
    return result?.status==='held' && (['unchanged','not-connected','budget','timeout','unavailable','bad-response','expired'].includes(result.reason) ||
      (['unmet','regression'].includes(result.reason) && result.total===3))
  }
  // 同窗同类只检查最新三份可核依据。按组内最大 revision 排序，同一组连续，原件只用于逐条验源。
  const learning=store.prepare(
    'SELECT f.owner_hash AS scope,f.category,b.at,a.memory_id AS previous,b.memory_id AS feedback,x.session,'+
    'MAX(f.revision) OVER (PARTITION BY f.owner_hash,f.category) AS latest'+evidenceSource+
    'AND f.proposal_id IS NULL ORDER BY latest DESC,f.revision DESC')
  function progress(state,page) {
    const size=80
    let latest,group,seen,total=0,rows=[]
    for (const r of learning.iterate()) {
      if (r.latest!==latest) { latest=r.latest; group=null; seen=0 }
      if (++seen>3 || !POLICY_CATEGORIES.includes(r.category) || !readable(r.scope,r)) continue
      if (!group) {
        group={scope:r.scope,category:r.category,count:0,lastAt:r.at}
        // 只保留当前或所请求的一页。撤回后页数缩短，最后一页自然接替。
        if (Math.floor(total/size)<page) {
          if (rows.length===size) rows=[]
          rows.push(group)
        }
        total++
      }
      group.count++
    }
    const pages=Math.max(1,Math.ceil(total/size))
    state.progressPagination={page:Math.min(page,pages),pages,total}
    state.progress=rows.map(({scope,category,count,lastAt})=>({
      scope:scopeLabel(scope),category,count,required:3,lastAt,improving:!!current('global',category),waiting:count===3,
    }))
  }

  const useStats=store.prepare('SELECT count(*) AS applied,count(*) FILTER(WHERE corrected=1) AS corrected '+
    'FROM skill_usage WHERE proposal_id=?')
  function view(raw,healthy=true) {
    const row=checked(raw)
    const {id,slug,category,state,revision,evidence_count:evidenceCount,policy}=row
    const refs=refsOf(row), valid=sourcesValid(row,refs)
    const latest=!policy?.replacedBy && (state!=='approved' || newest(row))
    const online=healthy && collect()
    const active=state==='approved' && latest && healthy && usable() && (global(row) || collect()) &&
      valid && authorized(row) && passed(row)
    let modelReview=policy?.model
    if (modelReview?.status==='pending') {
      // 拒绝后只保留历史决策，不把签名中的旧排队状态当作仍在运行的任务。
      const job=jobs.get(id)
      if (state!=='evaluated') modelReview=null
      else modelReview=job ? {status:job.running?'running':'pending'} : {status:'held',reason:'cancelled'}
    }
    const relatedChanged=online && (isPending(state) || (state==='approved' && !active)) &&
      (parentChanged(row) || (row.current_score!==null && changed(row)))
    const blocker=policy?.replacedBy?null:!latest?'superseded':!valid?'withdrawn':!online?'paused':relatedChanged?'related-changed'
      : state==='evaluated' && modelReview && modelReview.status!=='passed'?'model'
      : state==='evaluated' && !passed(row)?'regression':state==='approved' && !active?'inactive':null
    const plan=planOf(row)
    const partners=online ? eligibleRules(audience(row)).filter(p=>relatedTo(category,p.category)).map(planOf) : []
    const links=relations(plan,partners)
    for (const prior of policy?.peers ?? []) {
      if (!partners.some(p=>p.category===prior.category)) links.push({category:prior.category,decision:'keep',
        reason:'对方已停用或撤回，本条只按自身条件判断。'})
    }
    const result={id,slug,category,state,revision,evidenceCount,active,latest,blocker,
      scope:scopeLabel(row.owner_hash),audience:global(row)?'global':'private',version:generation(row),level:plan.level,method:method(plan),
      previousVersion:policy?.parent?generation(checked(get(policy.parent))):null,
      previousMethod:policy?.base?method(policy.base):null,
      adoptedBy:state==='approved'?(row.decided_by==='engine'?'engine':'owner'):null,
      exported:state==='approved' && row.decided_by==='owner',
      autoEligible:online && isPending(state) && granted(row,'auto') && valid && !relatedChanged && !blocker,
      canRollback:state==='approved' && (latest || (row.decided_by==='owner' && !hasGrant(row))),
      canActivate:online && valid && latest && !active && !relatedChanged && config.skillDailyLimit!==0 &&
        (state==='approved'||state==='evaluated') && passed(row),
      canRetry:!!(online && state==='evaluated' && !jobs.has(id) && valid && policy && (global(row) || !parentChanged(row)) &&
        (policy.review==='local' ? relatedChanged :
          policy.review==='waiting' && (relatedChanged || modelReview?.status==='held') &&
          config.skillModelReviewEnabled && model?.connected() && samplesFor(row,refs))),
      evidence:refs.map(({at})=>({at})),usage:{...useStats.get(id)},links}
    if (modelReview) result.modelReview=modelReview
    if (policy?.replacedBy) result.replacedBy=policy.replacedBy
    if (modelReview?.status==='held') {
      result.canRelearn=online && valid && !relatedChanged && canRelearn(row)
      if (result.canRelearn) {
        const key=waitKey(row.owner_hash,category), next=evidence(row.owner_hash,category,null)
        if (next.length && getMeta(store,key)!==stamp(key,next,next.length===3?'auto-review':'partial')) {
          result.canRelearn=false
        } else {
          prune()
          result.relearnCount=next.filter(r=>excerpts.get(r.revision)?.scope===row.owner_hash).length
        }
      }
    }
    if (row.redaction_ok) result.markdown=row.draft_markdown
    if (row.draft_score!==null) {
      const run=checkedRun(row)
      if (run.currentScore!==row.current_score || run.draftScore!==row.draft_score) throw Error('evaluation')
      Object.assign(result,run)
    }
    return result
  }

  const pageSize=100
  const validPage=n=>Number.isSafeInteger(n) && n>0
  function listing(filter) {
    const from=' FROM skill_proposals'+filter
    return {
      count:store.prepare('SELECT count(*) AS total'+from),
      rows:store.prepare('SELECT *'+from+" ORDER BY state IN ('rejected','rolled_back'),rowid DESC LIMIT ? OFFSET ?"),
    }
  }
  const allItems=listing(''), openItems=listing(" WHERE state NOT IN ('rejected','rolled_back')")
  function overview(peer,page=1,progressPage=1) {
    if (!owner(peer)) return fail('forbidden')
    if (!validPage(page) || !validPage(progressPage)) return fail('invalid')
    try {
      const on=enabled(), list=on?allItems:openItems
      const {total}=list.count.get()
      const pages=Math.max(1,Math.ceil(total/pageSize)), currentPage=Math.min(page,pages)
      const rows=list.rows.all(pageSize,(currentPage-1)*pageSize)
      const healthy=on && audit.verify().ok
      const state={enabled:on,items:rows.map(row=>view(row,healthy))}
      if (published) state.host=published.status()
      if (privateScopes) {
        const authored=writing.view(peer,healthy && usable())
        if (authored) state.authored=authored
      }
      if (pages>1 || page>1) state.pagination={page:currentPage,pages,total}
      if (!on) return {ok:true,state}
      state.autoAdopt=automatic()
      progress(state,progressPage)
      try { state.quota=meter().quota }
      catch (error) { state.quotaError=failure(error).reason }
      if (!healthy) state.quotaError='integrity'
      return {ok:true,state}
    } catch { return fail('integrity') }
  }

  async function author(body,peer,page=1,progressPage=1) {
    if (!owner(peer)) return fail('forbidden')
    if (!privateScopes || !validPage(page) || !validPage(progressPage)) return fail('invalid')
    try {
      if (body?.action==='download') return {ok:true,document:writing.download(body)}
      const focus=await writing.edit(body,peer)
      if (!owner(peer)) return fail('forbidden')
      return {...overview(peer,page,progressPage),focus}
    } catch (error) {return failure(error)}
  }
  function act(body,peer,page=1,progressPage=1) {
    if (!owner(peer)) return fail('forbidden')
    if (!validPage(page) || !validPage(progressPage) || !valid(body)) return fail('invalid')
    if (!enabled() && !free(body.action)) return fail('disabled')
    const result=change(body,'owner')
    if (result.ok) registerReview(result.row,false)
    return result.ok?overview(peer,page,progressPage):result
  }

  function update(row,revision,actor,action,charge,permissionKind) {
    row.revision++
    row.seal=seal(row)
    const saved=store.prepare('UPDATE skill_proposals SET '+fields.map(k=>k+'=?').join(',')+',seal=? WHERE id=? AND revision=?')
      .run(...fields.map(k=>row[k]),row.seal,row.id,revision)
    if (saved.changes!==1) throw Error('stale')
    if (row.policy) writeDetails.run(row.id,JSON.stringify(row.policy))
    if (checked(get(row.id)).seal!==row.seal) throw Error('integrity')
    if (permissionKind) saveMeta(grantKey(row),permission(row,permissionKind))
    else store.prepare('DELETE FROM meta WHERE key=?').run(grantKey(row))
    record(row,action,actor,charge)
    if (!audit.verify().ok) throw Error('integrity')
  }

  function evaluate(row, auto) {
    if (row.policy) {
      if (parentChanged(row)) throw Error('related-changed')
      const {key,peers}=basis(row)
      Object.assign(row.policy,{peers,context:key})
      if (row.policy.review==='waiting') row.policy.choice=null
      row.draft_markdown=fixedText(row)
    }
    const run=checkedRun(row)
    row.current_score=run.currentScore
    row.draft_score=run.draftScore
    if (row.policy?.review==='waiting') {
      // 接替时已核对过三份有效片段。额度跨日续办时片段可能已失效，不能与从未通过脱敏混为一谈。
      const missing=row.policy.replaces?'expired':'privacy'
      const blocked=!config.skillModelReviewEnabled?'cancelled':!run.passed && !refining(row,run)?'regression':
        !samplesFor(row,refsOf(row))?missing:!model?.connected() || (auto && model.autoPaused)?'not-connected':null
      row.policy.model=blocked?{status:'held',reason:blocked}:{status:'pending'}
    }
  }

  function change(body,actor,scope) {
    const {id,revision,action}=body
    const before=get(id)
    if (!before || before.revision!==revision) return fail('stale')
    const fromEngine=actor==='engine'
    const exported=before.decided_by==='owner'
    const originalSeal=before.seal
    let undo,undoHost
    store.exec('SAVEPOINT skill_review')
    try {
      const row=checked(before)
      if (fromEngine && (!automatic() || !collect() || row.owner_hash!==scope ||
          nextAction[row.state]!==action || !granted(row,'auto'))) throw Error('stale')
      if (!transitions[row.state].includes(action)) throw Error('bad-state')
      if (row.state==='approved' && !newest(row) && !(action==='rollback' && exported && !hasGrant(row))) throw Error('stale')
      if (!audit.verify().ok) throw Error('integrity')
      if (!free(action) && !sourcesValid(row)) throw Error('withdrawn')
      if (!free(action) && !collect()) throw Error('disabled')
      const activating=action==='activate' && row.state==='approved'
      if (activating && authorized(row)) throw Error('bad-state')
      const rebase=action==='retry' && global(row) && parentChanged(row)
      if (!free(action) && !rebase && parentChanged(row)) throw Error('related-changed')
      if (activating && !limit()) throw Error('limit')
      if (action==='retry') {
        if (!view(row).canRetry) throw Error('bad-state')
        if (row.policy.review==='waiting' && config.skillModelReviewEnabled) {
          if (Array.from(jobs.values()).some(job=>job.started)) throw Error('busy')
          if (!llm.checkBudget('daily','muse',REVIEW_CALLS)) throw Error('budget')
        }
      }
      const charge=free(action)||activating?null:ticket()
      if (action==='draft') {
        row.draft_markdown=fixedText(row)
        row.redaction_ok=1
      }
      // 同类全局方法已被别窗改版。只有主人明确要求重测，才能基于新版本重新评分。
      if (rebase) {
        const base=current('global',row.category)
        const prior=base && sourcesValid(base) ? planOf(base) : null
        const refs=refsOf(row)
        Object.assign(row.policy,{version:nextEdition(row.category),base:prior,level:prior?2:1,
          parent:base?.id ?? null,parentSeal:base?.seal ?? null,
          recurring:recurringNeed(row.category,refs) || (base?.owner_hash===row.owner_hash && prior?.recurring===true)})
        if (row.policy.review==='local') row.policy.choice=localMethod(row.category,refs)
      }
      if (action==='evaluate' || action==='retry') evaluate(row,fromEngine)
      if (action==='approve' || action==='activate') {
        if (changed(row)) throw Error('related-changed')
        if (row.policy?.model && row.policy.model.status!=='passed') throw Error('review-required')
        if (!passed(row)) throw Error('regression')
      }
      if (!activating && (action==='approve' || action==='activate' || free(action))) {
        row.decided_at=now()
        row.decided_by=action==='activate'?'manual':actor
      }
      row.state=states[action]
      // 人工导出永不隐式取得使用许可，即使另一窗口在确认期间打开自主采纳。
      const grant=action==='activate'?'manual':fromEngine ? (action==='approve'?'active':'auto') : null
      update(row,revision,actor,action,charge,grant)
      if ((!fromEngine && action==='approve') || (exported && action==='rollback')) {
        undo=draftFile(dataRoot,row,action==='approve')
      }
      if (published && global(row) && (action==='activate' || action==='rollback' || (action==='approve' && fromEngine))) {
        undoHost=published.sync(installedName(row))
      }
      store.exec('RELEASE skill_review')
      notifyPublication(undoHost)
      sequence++
      if (free(action) && jobs.has(id)) cancel(jobs.get(id))
      return {ok:true,row}
    } catch (error) {
      try { store.exec('ROLLBACK TO skill_review; RELEASE skill_review') }
      catch (rollbackError) {
        // SQLite 可能已经回滚整个事务，连保存点也不存在。确认原记录仍在才能补偿文件。
        if (get(id)?.seal!==originalSeal) throw rollbackError
      }
      undoHost?.rollback()
      if (undo) undo()
      return fromEngine ? report(error) : failure(error)
    }
  }

  // 模型任务不占有数据库写锁。重启后不补发，任何过期回调都不能替换新版本。
  function reset() {
    writing.reset()
    toolTrace.clear()
    sequence++
    epoch++
    pending.clear()
    independent.clear()
    excerpts.clear()
    for (const job of jobs.values()) job.controller.abort()
    jobs.clear()
    refreshPublished()
  }
  // 来源撤回、开关变化和重启时仅处理原本已发布的技能。异常不干扰当前消息的收取。
  function refreshPublished() {
    if (!published || store.isOpen===false) return
    try { notifyPublication(published.sync()) }
    catch (error) { report(error) }
  }
  const checkJob=job=>{
    if (job.controller.signal.aborted || job.epoch!==epoch || job.connection!==model?.signal || job.connection?.aborted ||
        !collect() || !config.skillModelReviewEnabled ||
        store.isOpen===false || (job.auto && (!automatic() || model?.autoPaused)) || !limit()) return 'changed'
    const row=checked(get(job.id))
    if (row.seal!==job.seal || !audit.verify().ok || changed(row)) return 'changed'
    const refs=refsOf(row)
    return sourcesValid(row,refs) && samplesFor(row,refs)!==null ? true : 'withdrawn'
  }
  function cancel(job) {
    jobs.delete(job.id)
    job.controller.abort()
    sequence++
  }
  function interrupt(windowId) {
    if (writing.busy || collect()) writing.interrupt(scopeOf(sessionKey(windowId)),sessionKey(windowId))
    for (const job of jobs.values()) {
      if (job.scope===sessionKey(windowId) && job.started) cancel(job)
    }
  }
  function registerReview(row,auto) {
    if (row.state!=='evaluated'||row.policy?.model?.status!=='pending') return
    const job={id:row.id,seal:row.seal,epoch,scope:row.owner_hash,auto,controller:new AbortController(),connection:model?.signal}
    jobs.set(row.id,job)
    if (!auto) void schedule(job)
  }
  function schedule(job) {
    job.started=true
    return reviews.run(()=>runReview(job))
  }
  async function runReview(job) {
    const {id,controller,scope,auto}=job
    try {
      const valid=()=>checkJob(job)
      if (valid()!==true) return
      job.running=true
      sequence++
      const row=checked(get(id))
      const run=checkedRun(row)
      const refine=refining(row,run)
      const changedCase=refine?run.checks[0]:run.checks.find(c=>!c.current && c.draft)
      // 本地全量情境通过后，单独让模型比较改进点、例外与保留原话三个场景。
      const checks=[changedCase,...run.checks.filter(c=>c.name==='本轮例外'||c.name==='保留原话')]
      const choices=methodChoices(row.category).filter(c=>!refine || c.id!==row.policy.base.choice)
      const answer=await reviewSkill({category:row.category,level:row.policy.level,refine,checks,
        samples:samplesFor(row,refsOf(row)),choices,config,model,llm,
        signal:controller.signal,valid})
      if (valid()!==true) return
      store.exec('SAVEPOINT skill_model')
      let latest
      try {
        if (valid()!==true) throw Error('stale')
        latest=checked(get(id))
        latest.policy.model=answer
        if (answer.status==='passed') {
          latest.policy.choice=answer.choice
          latest.draft_markdown=fixedText(latest)
          if (!passed(latest)) throw Error('regression')
        }
        update(latest,latest.revision,'engine','model',null,auto?'auto':null)
        store.exec('RELEASE skill_model')
      } catch (error) {
        store.exec('ROLLBACK TO skill_model; RELEASE skill_model')
        throw error
      }
      if (auto && answer.status==='passed') change({id,revision:latest.revision,action:'approve'},'engine',scope)
    } catch (error) { report(error) }
    finally {
      if (jobs.get(id)===job) { jobs.delete(id); sequence++ }
    }
  }
  async function finish(windowId,completed) {
    toolTrace.delete(windowId)
    if (!completed) writing.forget(windowId)
    const scope=sessionKey(windowId), accepted=[]
    for (const job of jobs.values()) {
      if (job.scope!==scope || !job.auto || job.started) continue
      if (completed) accepted.push(schedule(job))
      else cancel(job)
    }
    await Promise.all(accepted)
  }

  // 只在原窗有新输入时推进。恢复受额度限制的候选不会重发模型任务。
  function advance(windowId,renew=false) {
    let steps=0
    if (!collect() || !contactWindow(windowId)) return {ok:true,steps}
    try {
      if (!limit()) return {ok:true,steps}
      const scope=sessionKey(windowId)
      const queue=queued.all(waitKey(scope,'*'))
      for (const category of POLICY_CATEGORIES) {
        const saved=queue.find(item=>item.key===waitKey(scope,category))
        if (!saved) continue
        const held=pendingRow.get(scope,category)
        if (!!held!==renew) continue
        if (held && !canRelearn(checked(held))) continue
        const batch=waiting(scope,category,saved.value)
        if (!batch) continue
        if (held) {
          // 只看原窗新取得的一批授权，不重放旧模型任务，也不降级为本地采纳。
          const refs=refsOf(held)
          if (!batch.auto || !batch.review || !sourcesValid(held,refs) || changed(held) ||
              batch.refs.at(-1).revision<=refs[0].revision || !samplesFor(held,batch.refs) ||
              !model?.connected() || model.autoPaused || !llm.checkBudget('daily','muse',REVIEW_CALLS)) continue
        }
        store.exec('SAVEPOINT skill_resume')
        try {
          if (!audit.verify().ok) throw Error('integrity')
          propose(scope,category,batch.refs,ticket(),batch.auto,batch.review,held)
          store.exec('RELEASE skill_resume')
          sequence++
          steps++
        } catch (error) {
          store.exec('ROLLBACK TO skill_resume; RELEASE skill_resume')
          throw error
        }
      }
      if (!automatic() || (renew && !steps)) return {ok:true,steps}
      const pendingRows=store.prepare("SELECT * FROM skill_proposals WHERE owner_hash=? AND state IN "+
        "('candidate','drafted','evaluated') ORDER BY rowid LIMIT ?").all(scope,POLICY_CATEGORIES.length)
      for (let row of pendingRows) {
        if (!granted(checked(row),'auto') || !sourcesValid(row) || parentChanged(row)) continue
        while (isPending(row.state)) {
          if (row.state==='evaluated' && (!passed(row)||changed(row))) break
          const result=change({action:nextAction[row.state],id:row.id,revision:row.revision},'engine',scope)
          if (!result.ok) return {...result,steps}
          steps++
          row=result.row
          registerReview(row,true)
        }
      }
      return {ok:true,steps}
    } catch (error) {return {...report(error),steps}}
  }
  // 原件撤回或更正后，相关复盘在下一次发请求前重新验源，不触碰无关窗口。
  function sourcesChanged(ids) {
    sequence++
    refreshPublished()
    for (const [id,entry] of excerpts) {
      if (!ids.has(entry.previous) && !ids.has(entry.feedback)) continue
      excerpts.delete(id)
      for (const job of jobs.values()) if (job.scope===entry.scope) cancel(job)
    }
  }
  if (published) {
    try { published.recover() }
    catch { console.warn('[skill-evolution] 检测到未完成的技能文件变动，请在技能页核对') }
    refreshPublished()
  }
  return {reply,receive,tool,advance,finish,reset,interrupt,resolve,methods,feedbackHistory,sourcesChanged,idle:writing.idle,
    get reviewing(){return jobs.size>0 || writing.busy},get epoch(){return epoch},
    api:{overview,act,author,activeRules,watchPublication,get sequence(){return sequence}}}
}
