// 作者稿与三次纠正的证据分账。使用原有 meta、审计及每日限额，不伪造聊天回执。
import {randomUUID} from 'node:crypto'
import {getMeta} from './store.js'
import {exactKeys,methodField,validMethod,selectMethod,methodHint,methodDocument,checkMethod} from './skill-method.js'
import {writingModel} from './skill-writing-model.js'

const prefix='skill:authored:'
const key=(scope,id)=>prefix+scope+':'+id
const versionKey=(id,n)=>'skill:edition:'+id+':'+n
const usageKey=(id,n)=>'skill:offered:'+id+':'+n
const actions={save:['value'],generate:['instruction','confirmed'],test:[],compare:['confirmed'],
  delegate:['confirmed'],adopt:['confirmed'],withdraw:['confirmed'],discard:['confirmed'],restore:['version','confirmed'],download:['confirmed']}
const writes=action=>action==='save'||action==='generate'
const free=action=>action==='withdraw'||action==='discard'
const modelAction=action=>['generate','compare','delegate'].includes(action)
const nameKey=text=>text.normalize('NFKC').replace(/\s/gu,'').toLowerCase()

function validate(body) {
  if (!body || !Object.hasOwn(actions,body.action) || typeof body.action!=='string' ||
      typeof body.scope!=='string' || !/^(?:local|[a-f0-9]{64})$/u.test(body.scope)) throw Error('invalid')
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

export function createSkillWriting({store,config,model,llm,audit,privateScopes,sign,enabled,automatic,
    ticket,saveMeta,record,changed,reviews,now}) {
  const jobs=new Map()
  const select=store.prepare('SELECT key,value FROM meta WHERE key GLOB ? ORDER BY rowid DESC')
  const available=row=>row.active && (row.active.adoptedBy==='owner'||automatic())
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
  const active=scope=>list(prefix+scope+':*').filter(available)
  function resolve(scope,message) {
    const hit=selectMethod(active(scope),message)
    return hit && {hint:methodHint(hit.active.value),id:hit.id,version:hit.active.version}
  }
  function usage(id,version) {
    const k=usageKey(id,version), raw=getMeta(store,k)
    return raw===null ? {count:0} : decode(k,raw)
  }
  // 只统计确实进入请求且有最终答复的原版次。浏览、回测和未完成回合均不计数。
  function offered(scope,{id,version},revision) {
    const k=key(scope,id), raw=getMeta(store,k)
    if (raw===null) return
    const row=decode(k,raw)
    if (!available(row) || row.active.version!==version) return
    const prior=usage(id,version)
    if (prior.revision>=revision) return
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
    return !!(row.draft && row.result?.mode==='model' && row.result.passed && row.scope!=='local' &&
      row.draft.value.cases.length===row.result.checks.length && row.result.checks.every(c=>c.draft) &&
      row.basis===basis(row,peers) && checkMethod(row,peers).passed)
  }
  function view(peer,online) {
    const rows=list(prefix+'*')
    if (!online && !rows.length) return
    const choices=online?scopes(peer):[]
    const items=rows.map(row=>{
      const {basis:proof,...item}=row
      const peers=row.result ? rows.filter(p=>p.id!==row.id && p.scope===row.scope && available(p)) : []
      const valid=choices.some(s=>s.id===row.scope)
      return {...item,enabled:!!(online && available(row)),validScope:valid,offers:row.active?usage(row.id,row.active.version).count:0,
        needsRetest:!!(row.draft && row.result && proof!==basis(row,peers)),
        canAdopt:online && valid && adoptable(row,peers)}
    })
    return {items:items.sort((a,b)=>b.updatedAt-a.updatedAt),scopes:choices,modelReady:model?.connected()===true}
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
    const charge=free(step)?null:ticket()
    row.revision++
    row.updatedAt=now()
    const k=key(row.scope,row.id)
    const seal=save(k,row)
    if (step==='discard' && !row.version) store.prepare('DELETE FROM meta WHERE key=?').run(k)
    record({id:row.id,revision:row.revision,category:'authored',evidence_count:0,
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
  function putDraft(row,value,by) {
    const title=nameKey(value.title)
    for (const other of list(prefix+row.scope+':*')) {
      if (other.id!==row.id && [other.active,other.draft].some(doc=>doc && nameKey(doc.value.title)===title)) throw Error('duplicate')
    }
    if (row.draft && sign([row.draft.value])===sign([value])) throw Error('unchanged')
    row.draft={value,by}
    row.result=null
    delete row.basis
    commit(row,'draft',by==='lianxi'?'engine':'owner')
  }

  async function edit(body,peer) {
    validate(body)
    const {action,scope}=body
    const initial=body.id?read(body):{id:randomUUID(),scope,revision:0,version:0,active:null,draft:null,result:null}
    const targets=()=>active(scope).filter(entry=>entry.id!==initial.id)
    // 有合格盲评时仅重验原证据。若已失效，不得擅自再发三次模型请求。
    const reuse=action==='delegate' && initial.result?.mode==='model' && initial.result.improved
    const ensure=()=>{
      if (store.isOpen===false || peer.signal?.aborted) throw Error('cancelled')
      if (body.id) read(body)
      if (!audit.verify().ok) throw Error('integrity')
      if (free(action)) return
      if (!enabled()) throw Error('disabled')
      if (modelAction(action) && !config.skillModelReviewEnabled) throw Error('disabled')
      if (scope!=='local' && !scopes(peer).some(s=>s.id===scope)) throw Error('withdrawn')
      if (action==='delegate' && !automatic()) throw Error('disabled')
      const allowance=ticket()
      if (action==='delegate' && !reuse && allowance.quota.remaining<2) throw Error('limit')
    }
    ensure()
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
      jobs.set(scope,controller)
      try {
        await reviews.run(async()=>{
          if (action==='generate') generated=await writer.generate(initial,body.instruction)
          else report=await writer.compare(initial,peers,report)
        })
        valid()
      } finally {
        if (jobs.get(scope)===controller) jobs.delete(scope)
      }
    }

    // 跨模型等待不占用 SQLite 写锁。写入前重验授权、基线与原版本。
    store.exec('SAVEPOINT skill_writing')
    try {
      ensure()
      const row=initial
      if (writes(action)) {
        if (Object.hasOwn(body,'target')) {
          if (!scopes(peer).some(s=>s.id===body.target) || row.version) throw Error('invalid')
          store.prepare('DELETE FROM meta WHERE key=?').run(key(scope,row.id))
          row.scope=body.target
          row.draft=null
        }
        if (generated) putDraft(row,generated,'lianxi')
        else putDraft(row,body.value,'owner')
      } else if (action==='restore') {
        const k=versionKey(row.id,body.version)
        const saved=decode(k,getMeta(store,k))
        putDraft(row,saved.value,'history')
      } else if (report) {
        row.result=report
        if (action==='delegate') report.delegated=true
        row.basis=basis(row,peers)
        commit(row,'evaluate','owner')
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
      store.exec('RELEASE skill_writing')
      changed()
      return row.id
    } catch (error) {
      store.exec('ROLLBACK TO skill_writing; RELEASE skill_writing')
      throw error
    }
  }
  return {edit,download,resolve,methods,view,offered,interrupt(scope){jobs.get(scope)?.abort()},
    reset(){for(const c of jobs.values())c.abort();jobs.clear()},get busy(){return jobs.size>0}}
}
