// 作者稿与三次纠正的证据分账。使用原有 meta、审计及每日限额，不伪造聊天回执。
import {randomUUID} from 'node:crypto'
import {getMeta} from './store.js'
import {exactKeys,methodField,validMethod,selectMethod,methodHint,methodDocument,checkMethod} from './skill-method.js'
import {writingModel} from './skill-writing-model.js'
import {createSkillDiscovery,suggestionLifetime,dismissalCooldown} from './skill-discovery.js'
import {sessionKey} from './experience.js'

const prefix='skill:authored:'
const key=(scope,id)=>prefix+scope+':'+id
const versionKey=(id,n)=>'skill:edition:'+id+':'+n
const usageKey=(id,n)=>'skill:offered:'+id+':'+n
const actions={save:['value'],generate:['instruction','confirmed'],prepare:[],dismiss:['confirmed'],test:[],compare:['confirmed'],
  delegate:['confirmed'],adopt:['confirmed'],withdraw:['confirmed'],discard:['confirmed'],restore:['version','confirmed'],download:['confirmed']}
const writes=action=>action==='save'||action==='generate'
const free=action=>action==='withdraw'||action==='discard'||action==='dismiss'
const modelAction=action=>['generate','compare','delegate'].includes(action)
const nameKey=text=>text.normalize('NFKC').replace(/\s/gu,'').toLowerCase()

function validate(body) {
  if (!body || !Object.hasOwn(actions,body.action) || typeof body.action!=='string' ||
      typeof body.scope!=='string' || !/^(?:global|local|[a-f0-9]{64})$/u.test(body.scope)) throw Error('invalid')
  const keys=actions[body.action]
  const creating=writes(body.action) && !Object.hasOwn(body,'id')
  if (!creating && (typeof body.id!=='string' || !/^[a-f0-9-]{36}$/u.test(body.id) ||
      !Number.isSafeInteger(body.revision) || body.revision<1)) throw Error('invalid')
  const move=body.action==='save' && !creating && body.scope==='local' && Object.hasOwn(body,'target')
  if (!exactKeys(body,['action','scope',...keys,...(creating?[]:['id','revision']),...(move?['target']:[])]) ||
      (keys.includes('confirmed') && body.confirmed!==true) ||
      (body.action==='restore' && (!Number.isSafeInteger(body.version)||body.version<1))) throw Error('invalid')
  if (body.action==='save' && !validMethod(body.value)) throw Error('unsafe-draft')
  if (body.action==='generate' && !methodField(body.instruction,240,true)) throw Error('unsafe-draft')
}

export function createSkillWriting({store,config,model,llm,audit,privateScopes,sign,enabled,automatic,canRead,report,
    ticket,saveMeta,record,changed,reviews,now,publish,notifyPublication}) {
  const jobs=new Map()
  const discovery=createSkillDiscovery({store,sign,canRead,now})
  const pending=idea=>idea && idea.at<=now() && now()-idea.at<suggestionLifetime && discovery.supported(idea)
  // 等待中的复盘只留在本次授权周期，不从数据库重放。
  const inbox=new Map()
  const permissions=new Map()
  let running=null,nextReview=0
  function permit(source) {
    if (!permissions.has(source)) {
      if (permissions.size>=100) permissions.delete(permissions.keys().next().value)
      permissions.set(source,randomUUID())
    }
    return permissions.get(source)
  }
  const select=store.prepare('SELECT key,value FROM meta WHERE key GLOB ? ORDER BY rowid DESC')
  const available=row=>row.active && (row.active.adoptedBy==='owner'||automatic()) && discovery.supported(row.active.origin)
  const modelRoute=()=>sign([config.chatChannel,config.chatHostProvider,config.chatApiEndpoint,
    config.chatModel,config.modelMaxTokens,config.modelTemperature])
  const scopes=peer=>privateScopes(peer).filter(s=>s.id!=='local' && s.lastAt!==null)
  function decode(k,raw) {
    if (raw===null) throw Error('stale')
    const {value,seal}=JSON.parse(raw)
    if (seal!==sign([k,value])) throw Error('integrity')
    return value
  }
  function save(k,value) {
    const seal=sign([k,value])
    saveMeta(k,JSON.stringify({value,seal}))
    return seal
  }
  const list=pattern=>select.all(pattern).map(r=>decode(r.key,r.value))
  const newEntry=scope=>({id:randomUUID(),scope,revision:0,version:0,active:null,draft:null,result:null})
  const cooling=(scope,topic)=>'skill:declined:'+sign([scope,topic])

  // 只保存方法和可撤销的证据指针。同一原窗的同类新证据合并，绝不冲掉正在编辑的稿件。
  function observe(windowId,revision,reply,question,answer,tools,consent) {
    try {
      const permission=consent && automatic() ? permit(sessionKey(windowId)) : null
      const idea=discovery.observe(windowId,revision,reply,question,answer,tools,permission)
      if (!idea || !enabled()) return
      const cooldown=cooling(idea.scope,idea.topic)
      const prior=getMeta(store,cooldown)
      if (prior!==null && idea.at-decode(cooldown,prior)<dismissalCooldown) return
      const rows=list(prefix+'global:*')
      const proposed=rows.find(r=>r.idea?.scope===idea.scope && r.idea.topic===idea.topic)
      const existing=rows.find(r=>r.active?.value.title===idea.value.title)
      const row=proposed ?? existing ?? newEntry('global')
      if (row.draft || (pending(row.idea) && row.idea.scope!==idea.scope) ||
          row.active?.value.method===idea.value.method || row.idea?.refs.some(r=>r.revision===revision)) return
      const priorIdea=pending(row.idea) ? row.idea : null
      if (!priorIdea && rows.filter(r=>r.idea?.scope===idea.scope && pending(r.idea)).length>=5) return
      if (!audit.verify().ok) throw Error('integrity')
      // 改了做法后不能把支持旧做法的次数挪给新稿。
      const same=priorIdea?.value.method===idea.value.method
      row.idea=discovery.combine(same?priorIdea:null,idea)
      store.exec('SAVEPOINT skill_suggestion')
      try {
        commit(row,same?'evidence':'candidate','engine')
        store.exec('RELEASE skill_suggestion')
      } catch (error) {
        store.exec('ROLLBACK TO skill_suggestion; RELEASE skill_suggestion')
        throw error
      }
      changed()
      if (consent && automatic() && !row.active && row.idea.score>=5 && discovery.authorized(row.idea,permission) &&
          model?.connected() && !model.autoPaused) {
        inbox.set(row.id,{id:row.id,revision:row.revision,scope:row.idea.scope,after:now()+20000,
          connection:model.signal,route:modelRoute()})
        if (inbox.size>16) inbox.delete(inbox.keys().next().value)
      }
    } catch (error) { report(error) }
  }

  function idle() {
    if (!inbox.size || running || jobs.size || now()<nextReview || !enabled() || config.workModeEnabled) return
    const task=Array.from(inbox.values()).find(t=>t.after<=now())
    if (!task) return
    inbox.delete(task.id)
    const controller=new AbortController()
    const signal=AbortSignal.any([controller.signal,task.connection].filter(Boolean))
    const ref={id:task.id,scope:'global',revision:task.revision}
    const check=()=>{
      if (signal.aborted || store.isOpen===false || !enabled() || !automatic() || config.workModeEnabled ||
          !config.skillModelReviewEnabled || task.connection!==model.signal || task.route!==modelRoute() ||
          !model.connected() || model.autoPaused) throw Error('cancelled')
      const row=read(ref)
      if (row.active || row.draft || !pending(row.idea) || !audit.verify().ok) throw Error('withdrawn')
      if (ticket().quota.remaining<3) throw Error('limit')
      const evidence=discovery.authorized(row.idea,permissions.get(task.scope))
      if (!evidence) throw Error('withdrawn')
      return evidence
    }
    running={...task,controller}
    nextReview=now()+150000
    const writer=writingModel({llm,config,signal,valid:check})
    // 每个阶段重新读版本。等待外部模型时不持锁，也不阻塞回复。
    void reviews.run(()=>writer.assess(check())).then(async accept=>{
      if (!accept) return
      check()
      await edit({...ref,action:'prepare'},{signal},true)
      await edit({...ref,revision:ref.revision+1,action:'delegate',confirmed:true},{signal},true)
    }).catch(error=>{
      if (!['cancelled','limit','stale','withdrawn','budget','not-connected'].includes(error.message)) report(error)
    }).finally(()=>{ if (running?.controller===controller) running=null })
  }
  const visible=(scope,row)=>row.scope===scope || (scope!=='local' && row.scope==='global')
  const validScope=(id,choices)=>id==='global' || choices.some(s=>s.id===id)
  function active(scope) {
    const rows=list(prefix+scope+':*')
    if (scope!=='global' && scope!=='local') rows.push(...list(prefix+'global:*'))
    return rows.filter(available)
  }
  function resolve(scope,message) {
    const hit=selectMethod(active(scope),message)
    return hit && {hint:methodHint(hit.active.value,hit.scope),id:hit.id,version:hit.active.version,scope:hit.scope}
  }
  function usage(id,version) {
    const k=usageKey(id,version), raw=getMeta(store,k)
    return raw===null ? {count:0} : decode(k,raw)
  }
  // 只统计确实进入请求且有最终答复的原版次。浏览、回测和未完成回合均不计数。
  function offered(scope,{id,version,scope:origin},revision) {
    if (origin==='global') scope='global'
    const k=key(scope,id), raw=getMeta(store,k)
    if (raw===null) return
    const row=decode(k,raw)
    if (!available(row) || row.active.version!==version) return
    const prior=usage(id,version)
    // 不同窗口的终答可能逆序到达。入站与答复回执已去重，同一回合重复交付不能再计次。
    if (prior.revision===revision || (scope!=='global' && prior.revision>revision)) return
    save(usageKey(id,version),{count:prior.count+1,revision})
  }
  function methods(scope) {
    return active(scope).map(({active:a})=>({category:'authored',title:a.value.title,method:a.value.method,version:a.version}))
  }

  // 基线、草稿和题集一起签名。只关联可能改变本次结果的其他做法。
  function basis(row,peers) {
    const inputs=value=>[...value.triggers,...value.cases.map(c=>c.input)]
    const mine=inputs(row.draft.value)
    const related=peers.filter(p=>mine.some(s=>selectMethod([p],s)) ||
      inputs(p.active.value).some(s=>selectMethod([{id:row.id,active:row.draft}],s)))
    return sign(['method-check',row.scope,row.active,row.draft,modelRoute(),related.map(p=>[p.id,p.active])])
  }
  function adoptable(row,peers) {
    // 手写、模型起草和取回的版本都必须经同题盲评。预检只说明匹配逻辑正确。
    return !!(row.draft && discovery.supported(row.draft.origin) && row.result?.mode==='model' && row.result.passed && row.scope!=='local' &&
      row.draft.value.cases.length===row.result.checks.length && row.result.checks.every(c=>c.draft) &&
      row.basis===basis(row,peers) && checkMethod(row,peers).passed)
  }
  function view(peer,online) {
    const rows=list(prefix+'*')
    if (!online && !rows.length) return
    const choices=online?scopes(peer):[]
    const items=rows.filter(row=>row.version || row.draft || pending(row.idea)).map(row=>{
      const {basis:proof,idea,...item}=row
      for (const field of ['active','draft']) {
        if (row[field]?.origin) {
          const {origin,...page}=row[field]
          item[field]=page
          if (!discovery.supported(origin)) item.withdrawn=true
        }
      }
      if (pending(idea)) item.suggestion={...discovery.describe(idea),updating:!!row.active}
      const peers=row.result ? rows.filter(p=>p.id!==row.id && visible(row.scope,p) && available(p)) : []
      const valid=validScope(row.scope,choices)
      return {...item,enabled:!!(online && available(row)),validScope:valid,offers:row.active?usage(row.id,row.active.version).count:0,
        needsRetest:!!(row.draft && row.result && proof!==basis(row,peers)),
        canAdopt:online && valid && adoptable(row,peers)}
    })
    return {items:items.sort((a,b)=>b.updatedAt-a.updatedAt),scopes:choices,global:true,modelReady:model?.connected()===true}
  }
  function read(body) {
    const row=decode(key(body.scope,body.id),getMeta(store,key(body.scope,body.id)))
    if (row.revision!==body.revision) throw Error('stale')
    return row
  }
  function download(body) {
    validate(body)
    const row=read(body)
    if (!enabled() || !available(row) || !row.active.result || row.active.result.mode!=='model') throw Error('bad-state')
    if (!audit.verify().ok) throw Error('integrity')
    return methodDocument(row)
  }

  function commit(row,step,actor) {
    const charge=free(step)||step==='evidence'?null:ticket()
    row.revision++
    row.updatedAt=now()
    const k=key(row.scope,row.id)
    const seal=save(k,row)
    if ((step==='discard' || step==='dismiss') && !row.version) store.prepare('DELETE FROM meta WHERE key=?').run(k)
    record({id:row.id,revision:row.revision,category:'authored',evidence_count:row.idea?.refs.length ?? 0,
      state:step,current_score:row.result?.currentScore,draft_score:row.result?.draftScore,seal},step,actor,charge)
    if (!audit.verify().ok) throw Error('integrity')
  }
  function adopt(row,peers,actor) {
    if (!adoptable(row,peers)) throw Error('review-required')
    if (actor==='engine' && (!automatic() || !row.result.improved)) throw Error('regression')
    const k=versionKey(row.id,row.version+1)
    if (getMeta(store,k)!==null) throw Error('integrity')
    row.active={...row.draft,version:++row.version,adoptedAt:now(),adoptedBy:actor,
      result:{mode:row.result.mode,currentScore:row.result.currentScore,draftScore:row.result.draftScore,total:row.result.checks.length}}
    row.lastTitle=row.active.value.title
    save(k,row.active)
    row.draft=null
    row.result=null
    delete row.basis
    commit(row,'activate',actor)
  }
  function putDraft(row,value,by,origin=row.draft?.origin ?? row.active?.origin) {
    const title=nameKey(value.title)
    for (const other of list(prefix+row.scope+':*')) {
      if (other.id!==row.id && [other.active,other.draft].some(doc=>doc && nameKey(doc.value.title)===title)) throw Error('duplicate')
    }
    if (row.draft && sign([row.draft.value])===sign([value])) throw Error('unchanged')
    row.draft={value,by,...(origin?{origin}:{})}
    delete row.idea
    row.result=null
    delete row.basis
    commit(row,'draft',by==='lianxi'?'engine':'owner')
  }

  async function edit(body,peer,background=false) {
    validate(body)
    const {action,scope}=body
    const initial=body.id?read(body):newEntry(scope)
    const targets=()=>active(scope).filter(entry=>entry.id!==initial.id)
    // 已有盲评时，委托只按这份成绩决定。未改善或过期必须明确另行回测。
    const reuse=action==='delegate' && initial.result?.mode==='model'
    const ensure=()=>{
      if (!background && peer?.principal?.kind!=='owner') throw Error('forbidden')
      if (store.isOpen===false || peer.signal?.aborted) throw Error('cancelled')
      if (body.id) read(body)
      if (!audit.verify().ok) throw Error('integrity')
      if (free(action)) return
      if (!enabled()) throw Error('disabled')
      if (initial.draft && !discovery.supported(initial.draft.origin)) throw Error('withdrawn')
      if (action==='prepare' && (!pending(initial.idea) ||
          (background && !discovery.authorized(initial.idea,permissions.get(initial.idea.scope))))) throw Error('withdrawn')
      if (modelAction(action) && !config.skillModelReviewEnabled) throw Error('disabled')
      if (scope!=='local' && scope!=='global' && !validScope(scope,scopes(peer))) throw Error('withdrawn')
      if (action==='delegate' && !automatic()) throw Error('disabled')
      const allowance=ticket()
      if (action==='delegate' && !reuse && allowance.quota.remaining<2) throw Error('limit')
    }
    ensure()
    if (initial.idea && !pending(initial.idea) && action!=='dismiss') delete initial.idea
    if (initial.idea && !['prepare','dismiss','withdraw'].includes(action)) throw Error('bad-state')
    if (action==='dismiss' && !initial.idea) throw Error('bad-state')
    if (['test','compare','delegate','adopt','discard'].includes(action) && !initial.draft) throw Error('bad-state')
    if (action==='withdraw' && !initial.active) throw Error('bad-state')
    if (action==='restore' && (initial.draft || body.version>initial.version)) throw Error('bad-state')
    if ((action==='delegate' || action==='compare') && scope==='local') throw Error('bad-state')
    const peers=targets()
    let report,generated
    if (!reuse && ['test','compare','delegate'].includes(action)) {
      report=checkMethod(initial,peers)
      if (action==='test' && initial.result?.mode==='model' && initial.basis===basis(initial,peers)) throw Error('review-required')
    }

    if (!reuse && modelAction(action) && (!report || report.passed)) {
      if (jobs.has(scope)) throw Error('busy')
      const controller=new AbortController()
      const connection=model?.signal, route=modelRoute()
      const signal=AbortSignal.any([controller.signal,connection,peer.signal].filter(Boolean))
      const original=initial.draft && basis(initial,peers)
      const valid=()=>{
        if (signal.aborted || connection!==model?.signal || route!==modelRoute() || !config.skillModelReviewEnabled) throw Error('cancelled')
        if (!model?.connected() || model.autoPaused) throw Error('not-connected')
        ensure()
        if (original && original!==basis(initial,targets())) throw Error('related-changed')
      }
      const writer=writingModel({llm,config,signal,valid})
      jobs.set(scope,{controller,source:initial.draft?.origin?.scope ?? initial.active?.origin?.scope})
      try {
        await reviews.run(async()=>{
          if (action==='generate') generated=await writer.generate(initial,body.instruction)
          else report=await writer.compare(initial,peers,report)
        })
        valid()
      } finally {
        if (jobs.get(scope)?.controller===controller) jobs.delete(scope)
      }
    }

    // 跨模型等待不占用 SQLite 写锁。写入前重验授权、基线与原版本。
    let undoHost
    store.exec('SAVEPOINT skill_writing')
    try {
      ensure()
      const row=initial
      if (action==='dismiss') {
        save(cooling(row.idea.scope,row.idea.topic),now())
        delete row.idea
        commit(row,'dismiss','owner')
      } else if (action==='prepare') {
        const {value,scope,refs}=background ? discovery.authorized(row.idea,permissions.get(row.idea.scope)) : row.idea
        if (row.active) {
          // 保留原先的全部题目和例外，改进只变做法。
          putDraft(row,{...row.active.value,method:value.method},'lianxi',{scope,refs})
        } else putDraft(row,value,'lianxi',{scope,refs})
      } else if (writes(action)) {
        if (Object.hasOwn(body,'target')) {
          if (!validScope(body.target,scopes(peer)) || row.version) throw Error('invalid')
          store.prepare('DELETE FROM meta WHERE key=?').run(key(scope,row.id))
          row.scope=body.target
          row.draft=null
        }
        if (generated) putDraft(row,generated,'lianxi')
        else putDraft(row,body.value,'owner')
      } else if (action==='restore') {
        const k=versionKey(row.id,body.version)
        const saved=decode(k,getMeta(store,k))
        if (!discovery.supported(saved.origin)) throw Error('withdrawn')
        putDraft(row,saved.value,'history',saved.origin)
      } else if (report) {
        row.result=report
        if (action==='delegate') report.delegated=true
        row.basis=basis(row,peers)
        commit(row,'evaluate',background?'engine':'owner')
        if (action==='delegate' && report.improved) adopt(row,peers,'engine')
      } else if (reuse) adopt(row,peers,'engine')
      else if (action==='adopt') adopt(row,peers,'owner')
      else if (action==='discard') {
        row.draft=null
        row.result=null
        delete row.basis
        commit(row,'discard','owner')
      } else {
        row.active=null
        row.result=null
        delete row.basis
        commit(row,'withdraw','owner')
      }
      if (scope==='global' && (action==='withdraw' || action==='adopt' || (action==='delegate' && !row.draft))) {
        undoHost=publish(row)
      }
      store.exec('RELEASE skill_writing')
      notifyPublication(undoHost)
      changed()
      return row.id
    } catch (error) {
      try { store.exec('ROLLBACK TO skill_writing; RELEASE skill_writing') }
      finally { undoHost?.rollback() }
      throw error
    }
  }
  function interrupt(scope,source) {
    for (const [id,job] of jobs) {
      if (id===scope || job.source===source) job.controller.abort()
    }
    if (running?.scope===source) running.controller.abort()
    for (const task of inbox.values()) if (task.scope===source) task.after=now()+20000
  }
  function reset() {
    permissions.clear()
    discovery.reset()
    inbox.clear()
    running?.controller.abort()
    for (const job of jobs.values()) job.controller.abort()
    jobs.clear()
  }
  function stopReview(windowId,source) {
    discovery.forget(windowId)
    permissions.delete(source)
    if (running?.scope===source) running.controller.abort()
    for (const [id,task] of inbox) if (task.scope===source) inbox.delete(id)
  }
  return {edit,download,resolve,methods,view,offered,observe,idle,interrupt,reset,stopReview,forget:discovery.forget,
    shared:()=>active('global'),
    get busy(){return !!running || jobs.size>0}}
}
