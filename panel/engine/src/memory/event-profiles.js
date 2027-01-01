// 单件事的复盘。工具结果与预料只用已核实的状态，不把聊天原文、画意或习惯次数写进全局档案。
import { safeProfileText } from './profile-fields.js'
import { policySummary } from '../core/skill-policy.js'

const actions={
  paint:['画画','把画留在画册里','画册收到了这幅作品。','我没能确认画册收到了成品。','下次先核对画册和绘制回执，再说是否画好了。'],
  search:['查找资料','查到可用的资料','我找到了一些可供核对的结果。','这次没有找到可用的结果。','我会先看来源是否支持结论，查不到就说明缺了什么。'],
  reach:['主动联系','等到对方回应','我在等待期间收到了回应。','等待期间没有收到回应，原因还不清楚。','我会给对方留出时间，不把沉默理解成拒绝。'],
}
const forecasts={
  tired:['判断自己的困意','我会困','我还清醒','再决定要不要休息时，我会先看眼下的困意。'],
  feel:['判断心情能持续多久','我仍有那种感受','那种感受已经淡了','我会重新感受当下的心情，不沿用之前的判断。'],
  want:['判断一个念头能持续多久','我还想做这件事','这个念头已经淡了','我会先看现在还想不想做，再决定是否继续。'],
  do:['判断自己会不会行动','已有相符的行动记录','没有查到相符的行动记录','我会把想做的事和已经做过的事分开。'],
}

const feedback={
  'listen-first':['倾诉时我急着给建议','我先说了可以怎么做。','对方提醒我先听完。'],
  'concise-reply':['回答比需要的长','我补充了更多细节。','对方希望我精简回答。'],
  'answer-first':['结论说得太晚','我先讲了过程。','对方希望我直接说结论。'],
  'one-step':['一次给了好几个步骤','我把后面的步骤也说了。','对方当时只需要下一步。'],
  'verify-first':['还缺核实就报告了进展','我把事情说成已经办好。','对方提醒我先核对结果。'],
  'confirm-scope':['动手的范围没有对齐','我在回复里扩大了处理范围。','对方提醒我先确认边界。'],
}

// 只展示本人明确讲清的经历，不替用户推测原先的想法或补写决定。
export function personalEvent(text) {
  if (!safeProfileText(text) || /[?？“”「」]|假如|如果|比如|转述|台词|举例|示例/u.test(text)) return null
  const match=/^(?:我(?:的)?(?:这次)?复盘[：:])?(?:我)?(?:本来以为|原以为|本以为|以为)([^。！？；\n]{1,72})[，,。；]\s*(?:但|可)?(?:结果|实际上|实际|后来|没想到)([^。！？；\n]{1,72})[，,。；]\s*(?:我)?(?:下次|下一次)([^。！？；\n]{1,72})[。！]?$/u.exec(text.trim())
  if (!match || match.slice(1).some(part=>!part.trim() || /原以为|本以为|下次|下一次/u.test(part))) return null
  const [expectation,outcome,next]=match.slice(1).map(s=>s.trim())
  return {subject:'我的复盘 · '+Array.from(outcome).slice(0,20).join(''),expectation:'我原以为'+expectation,
    outcome,next:'下次'+next,origin:'user'}
}

export function createEventProfiles({store,book,config,sources,self,feedbackHistory}) {
  const seen=store.prepare("SELECT 1 FROM profile_entries WHERE kind='event' AND id=?")
  function record(scope,key,entry) {
    const id=book.sign(['event-v1',scope,...key])
    if (seen.get(id)) return null
    book.write(scope,'event','reflect',{id,state:'recorded',revision:1,...entry})
    return id
  }

  function observe(session,text,memoryId,revision) {
    if (!config.auditEnabled || !personalEvent(text)) return
    const event=sources.sourceFor(memoryId,'event',session,revision)
    if (event) record(sources.scopeOf(session),['user',memoryId,revision],{proof:event.proof,at:event.source.at})
  }

  function reflect() {
    if (!config.auditEnabled || !config.engineEnabled) return null
    const {agencyLog,foresee}=self.state().me
    const added=[]
    for (const e of agencyLog) {
      if (!Object.hasOwn(actions,e.action) || !Number.isSafeInteger(e.ordinal) || !Number.isSafeInteger(e.at) ||
          typeof e.success!=='boolean' || !Number.isFinite(e.expected)) continue
      const [subject,goal,yes,no,next]=actions[e.action]
      const expectation=e.expected===.5 ? '我还拿不准能不能'+goal+'。' : (e.expected>.5?'我原以为能':'我原以为很难')+goal+'。'
      const local=e.action==='paint' && e.success && e.fallback===true
      const id=record('local',['action',e.action,e.ordinal,e.at],{at:e.at,subject,expectation,
        outcome:local?'服务没有返回可用的成品，我用本地画笔补画了一幅。':e.success?yes:no,next})
      if (id) added.push(id)
    }
    for (const p of foresee) {
      if (p.done!=='wrong' || !Object.hasOwn(forecasts,p.kind) || typeof p.yes!=='boolean' ||
          !Number.isSafeInteger(p.checkedAt) || p.checkedAt<p.due) continue
      const [subject,yes,no,next]=forecasts[p.kind]
      const id=record('local',['forecast',p.id,p.at,p.checkedAt],{at:p.checkedAt,subject,
        expectation:'我原以为，到时'+(p.yes?yes:no)+'。',outcome:'后来核对时，'+(p.yes?no:yes.replace('我会困','我已经困了'))+'。',next})
      if (id) added.push(id)
    }
    return added.length ? {id:added[0],count:added.length} : null
  }

  // 独立游标分别核验本机反思、当前私聊复盘和反馈。页面只保留各源的当前项和一页命中。
  function* entries(scope,session,all) {
    for (const {id,at,subject,expectation,outcome,next,proof} of book.events(scope,all)) {
      if (scope==='local') yield {id,at,subject,expectation,outcome,next,origin:'lianxi'}
      else {
        const event=sources.sourceFor(proof.id,'event',session,proof.revision)
        if (event?.proof.hash===proof.hash) yield {id,at,...event.fields}
      }
    }
  }
  function* corrections(scope,session,all) {
    for (const {category,at,revision} of feedbackHistory(session,all)) {
      const [subject,expectation,outcome]=feedback[category]
      yield {id:book.sign(['feedback',scope,revision,category]),at,subject,expectation,outcome,
        next:policySummary({category,level:1}).method,origin:'lianxi'}
    }
  }
  function* attributed(items,m) {
    for (const row of items) yield {...row,person:m.person,originLabel:m.source.slice(0,6).toUpperCase()}
  }
  function* timeline(scope,session,earlier,searching,tree) {
    const sourcesInView=[]
    if (!earlier) {
      sourcesInView.push(entries('local',null,true))
      if (session) sourcesInView.push(entries(scope,session,true),corrections(scope,session,true))
      if (tree) for (const m of tree.members.values()) if (m.session) {
        sourcesInView.push(attributed(entries(m.scope,m.session,true),m),attributed(corrections(m.scope,m.session,true),m))
      }
    }
    if ((scope==='local' || tree) && (earlier || searching)) sourcesInView.push(sources.earlier(true))
    try {
      const heads=sourcesInView.map(it=>it.next().value)
      while (heads.some(Boolean)) {
        let index=-1
        for (const [i,row] of heads.entries()) if (row && (index<0 || row.at>heads[index].at)) index=i
        const row=heads[index]
        yield row.text===undefined ? row : {...row,origin:'legacy'}
        heads[index]=sourcesInView[index].next().value
      }
    } finally { for (const it of sourcesInView) it.return() }
  }

  function page(scope,session,request,tree) {
    const {q,earlier,id}=request
    if (earlier && scope!=='local' && !tree) return {ok:false,reason:'invalid-input'}
    const lower=text=>text.normalize('NFKC').toLowerCase()
    const needle=lower(q.trim())
    const limit=6
    let total=0,items=[],last=[]
    for (const row of timeline(scope,session,earlier,!!needle,tree)) {
      const fields=row.origin==='legacy' ? [row.text] : [row.subject,row.expectation,row.outcome,row.next]
      if (needle && !fields.some(value=>lower(value).includes(needle))) continue
      if (total%limit===0) {
        last=[]
        if (total/limit+1===request.page) items=last
      }
      const summary={id:row.id,at:row.at,origin:row.origin}
      if (row.person) Object.assign(summary,{person:row.person,originLabel:row.originLabel})
      if (row.origin!=='legacy') summary.subject=row.subject
      last.push(row.id===id ? row : summary)
      total++
    }
    if (!items.length) items=last
    const pages=Math.max(1,Math.ceil(total/limit)), page=Math.min(request.page,pages)
    const version=book.sign(['event-page',scope,tree?.version,earlier,needle,page,total,items.map(row=>row.id)])
    if (id && version!==request.version) return {ok:false,reason:'stale'}
    if (id && !items.some(row=>row.id===id)) return {ok:false,reason:'not-found'}
    return {ok:true,scope,kind:'event',earlier,version,items,pagination:{page,pages,total}}
  }

  function view(scope,session,request,tree) {
    if (tree) return page(scope,session,request || {page:1,q:'',earlier:false},tree)
    if (request) return page(scope,session,request)
    const items=[...entries('local',null,false)]
    if (session) items.push(...corrections(scope,session,false),...entries(scope,session,false))
    const legacy=scope==='local' ? [...sources.earlier()] : []
    items.sort((a,b)=>b.at-a.at || a.id.localeCompare(b.id))
    return {ok:true,scope,kind:'event',items,legacy,
      version:book.sign(['event-view',scope,items.map(r=>r.id),legacy.map(r=>r.id)])}
  }
  return {view,observe,reflect}
}
