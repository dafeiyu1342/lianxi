// 窗口只保留原件的出处。人员目录使用签名代号，既不搬移原件，也不改变聊天记忆的可见范围。
import {randomUUID} from 'node:crypto'
import {eventKey,sessionKey} from '../core/experience.js'

const account=/^onebot-private-([1-9]\d{0,19})(?:-[A-Za-z0-9][A-Za-z0-9-]{0,63})?$/u
const personal=id=>typeof id==='string' && /^person:[a-f0-9]{64}$/u.test(id)
export const personScope=id=>id==='mine' || id==='unassigned' || personal(id)
const label=id=>id.slice(-64).slice(0,6).toUpperCase()
const fail=reason=>({ok:false,reason})

export function createProfileDirectory({store,book,sources,audit,now}) {
  const me=book.sign(['profile-owner'])
  const prior=store.prepare("SELECT event_key FROM experiences WHERE session_hash=? AND revision<? "+
    "AND event_key IS NOT NULL AND source IN ('human','work')")
  const channelId=session=>{
    const id=typeof session==='string' && account.exec(session)?.[1]
    return id ? book.sign(['profile-qq',id]) : null
  }

  // 只有带宿主身份的真人入站能确立归属。旧窗口不能凭最近一次发言追认整段历史。
  function identify(session,revision,speaker,ownerHistory) {
    const scope=sources.scopeOf(session)
    const [old]=book.read(scope,'speaker')
    if (!speaker && !old) return
    const qq=channelId(session)
    let kind=speaker==='owner' && !session.startsWith('onebot-') ? 'owner' : speaker==='qq' && qq ? 'qq' : 'mixed'
    if (!old && kind==='owner') {
      const previous=prior.all(sessionKey(session),revision)
      if (previous.length) {
        const keys=new Set(ownerHistory?.().map(id=>eventKey(session,id)))
        if (book.read('local','assignment').some(row=>row.source===scope) ||
            !previous.every(row=>keys.has(row.event_key))) kind='legacy'
      }
    }
    if (old?.kind==='legacy' && kind==='owner') return
    if (old && old.kind!==kind) kind='mixed'
    if (old?.kind===kind) return
    book.write(scope,'speaker','identify',{id:book.sign(['profile-speaker',scope]),
      state:'recorded',kind,...(kind==='qq'?{account:qq}:{}),revision})
  }

  function index(windows=sources.scopes()) {
    const links=new Map(book.read('local','assignment').map(row=>[row.source,row]))
    const groups=new Map(), members=new Map(), people=new Map()
    function person(id) {
      if (!people.has(id)) people.set(id,{id,label:label(id),count:0})
      return people.get(id)
    }
    person('mine')
    for (const id of book.scopes()) if (personal(id)) person(id)
    for (const [scope,{session,lastAt}] of windows) {
      if (scope==='local') continue
      const [evidence]=book.read(scope,'speaker')
      const fixed=evidence?.kind==='owner' || evidence?.kind==='mixed'
      const qq=evidence?.kind==='qq' ? evidence.account : !fixed && channelId(session)
      const source=evidence?.kind==='owner' ? me : qq || scope
      const id=fixed ? (source===me?'mine':'unassigned') :
        (links.get(source)?.person ?? (qq?'person:'+source:'unassigned'))
      if (!groups.has(source)) {
        groups.set(source,{id:source,label:label(source),channel:qq?'QQ':'DSH',person:id,fixed,lastAt,count:0})
        person(id).count++
      }
      const group=groups.get(source)
      group.count++
      if (lastAt!==null && (group.lastAt===null || group.lastAt<lastAt)) group.lastAt=lastAt
      members.set(scope,{scope,session,person:id,source})
    }
    // 撤空原件后仍能解除明确建立的关联。保留渠道和代号，不复原窗口、称呼或聊天。
    for (const {source,person:id,channel} of links.values()) {
      if (id==='unassigned' || groups.has(source)) continue
      groups.set(source,{id:source,label:label(source),person:id,channel,count:0,lastAt:null,fixed:false})
      person(id).count++
    }
    members.set('local',{scope:'local',session:null,person:'mine'})
    for (const id of people.keys()) if (id!=='unassigned') members.set(id,{scope:id,session:null,person:id})
    const version=book.sign(['profile-directory',book.version('local','assignment'),
      Array.from(members.values(),m=>[m.scope,m.source,m.person,book.version(m.scope,'user')]).sort(([a],[b])=>a.localeCompare(b))])
    return {people,groups,members,links,version}
  }

  function list(windows,nameOf) {
    const {people,groups,version,members}=index(windows)
    const names=new Map()
    for (const m of members.values()) {
      if (m.person==='unassigned') continue
      if (!names.has(m.person)) names.set(m.person,[new Set(),new Set()])
      nameOf(m.scope,m.session).forEach((value,i)=>{
        if (value!==undefined) names.get(m.person)[i].add(value)
      })
    }
    for (const [id,[aliases,realNames]] of names) {
      const preferred=aliases.size ? aliases : realNames
      const [value]=preferred
      if (preferred.size===1 && value) people.get(id).alias=value
    }
    return {version,people:[...people.values()],sources:[...groups.values()]}
  }

  // 验证本轮发言人。新窗口的第一句也可以明确查档，不从窗口名、备注或文本推断主人。
  function reader(session,speaker,tree) {
    const scope=sources.scopeOf(session)
    const member=tree.members.get(scope)
    if (speaker==='guest' || speaker==='mixed') return null
    if (speaker==='owner' && !session.startsWith('onebot-')) {
      if (member && personal(member.person)) return null
      return member?.person ?? 'mine'
    }
    const qq=channelId(session)
    if (speaker==='qq' && qq) return member?.person ?? tree.links.get(qq)?.person ?? 'person:'+qq
    if (speaker) return null
    return 'unassigned'
  }

  function assign(body) {
    if (Object.keys(body).length!==5 || body.confirmed!==true || typeof body.source!=='string' ||
        !/^[a-f0-9]{64}$/u.test(body.source) || typeof body.version!=='string' ||
        !/^[a-f0-9]{64}$/u.test(body.version) || !(personScope(body.person) || body.person==='new')) return fail('invalid-input')
    const tree=index()
    if (body.version!==tree.version) return fail('stale')
    const from=tree.groups.get(body.source)
    if (!from || (personal(body.person) && !tree.people.has(body.person))) return fail('not-found')
    if (from.fixed) return fail('forbidden')
    if (body.person===from.person) return fail('unchanged')
    if (!audit.verify().ok) return fail('audit')
    const person=body.person==='new' ? 'person:'+book.sign(['person',randomUUID()]) : body.person
    const at=now()
    // 归属变动不为新成员发放旧许可，解绑后再关联也不能复活它。
    for (const m of tree.members.values()) {
      if (m.person!==from.person && m.person!==person) continue
      if (m.source===body.source && from.channel==='QQ' && m.session && !book.read(m.scope,'speaker').length) {
        identify(m.session,sources.cursor(m.session),'qq')
      }
      for (const kind of ['user','project']) for (const row of book.read(m.scope,kind)) {
        if (!row.cite || !row.audience) continue
        book.write(m.scope,kind,'pause',{...row,cite:false,paused:true,revision:row.revision+1,updatedAt:at})
      }
    }
    book.write('local','assignment','assign',{id:book.sign(['assignment',body.source]),
      source:body.source,person,channel:from.channel,state:'assigned',updatedAt:at})
    if (!audit.verify().ok) throw Error('profile-audit')
    return {ok:true,person}
  }
  return {identify,index,list,reader,assign}
}
