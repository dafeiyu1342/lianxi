// 只保留本进程里已完成的对话回执，不写入会话、快照、状态帧或模型上下文。
import { groupSession, visibleSessions } from './experience.js'
import { containsExpressionCue } from './expression.js'
import { MEMORY_TIERS, containsCredential } from '../memory/archive.js'
import { memoryMetadata, shareable } from '../memory/memory.js'
import { sourceText, validSource } from '../memory/reply.js'

const layers = new Map(MEMORY_TIERS.flatMap(([tier,names]) => names.map(name => [name,tier])))
const maxAge = 30 * 60_000
const valid = id => typeof id === 'string' && !!id.trim() && id.length <= 256

export function createTurnMemory({memory,config,now}) {
  const records = new Map()
  const key = (session,id) => JSON.stringify([session,id])
  const enabled = () => config.engineEnabled !== false && config.stateInjectEnabled !== false

  function resolve(id, session, archived, writing) {
    if (!valid(id) || !enabled()) return null
    const sessions = visibleSessions(config,session)
    const node = archived
      ? config.archiveRecallEnabled !== false && memory.vault.archivedItem(id,session)
      : memory.getForReply(id,sessions)
    if (!node || node.settled || node.silenced || node.archived || node.layer === 'archive' ||
        !layers.has(node.layer) || groupSession(node.session) ||
        !['internal','public'].includes(node.sensitivity) || !node.content ||
        containsExpressionCue(node.content) || containsCredential(node.content)) return null
    if (node.session !== session && (writing || archived || !shareable(node))) return null
    if (!archived && !validSource(node,memory,sessions)) return null
    return node
  }

  function finish(session, final, receipt) {
    if (!enabled() || !valid(session) || groupSession(session) || !valid(final?.turnId) || receipt?.id !== final.turnId ||
        !Number.isSafeInteger(final.turn) || !Number.isSafeInteger(final.seq) || receipt.wrote.length > 128) return
    const token = key(session,final.turnId)
    const read = receipt.read.map(({id,archived}) => ({id,archived:archived === true}))
    const at=now()
    for(const [id,r] of records) if(at < r.at || at-r.at >= maxAge) records.delete(id)
    records.set(token,{at,turn:final.turn,seq:final.seq,read,wrote:receipt.wrote,touched:receipt.touched})
    if (records.size > 256) records.delete(records.keys().next().value)
  }

  function lookup({session,turnId,turn,seq}) {
    if (!enabled() || !valid(session) || !valid(turnId)) return null
    const token = key(session,turnId)
    const record = records.get(token)
    if (!record || record.turn !== turn || record.seq !== seq) return null
    const elapsed = now()-record.at
    if (elapsed < 0 || elapsed >= maxAge) {
      records.delete(token)
      return null
    }
    const read = [], wrote = []
    for (const {id,archived} of record.read) {
      const node = resolve(id,session,archived,false)
      if (node) read.push({id,layer:archived?'archive':layers.get(node.layer),archived})
    }
    for (const id of record.wrote) {
      const node = resolve(id,session,false,true)
      if (node) wrote.push({id,layer:layers.get(node.layer)})
    }
    if (!read.length && !wrote.length) return null
    const touched = record.touched.filter(id => read.some(r=>r.id===id))
    return {turnId,read,wrote,touched}
  }

  function item(id, scope) {
    let session, archived = false
    if (scope) {
      const receipt = lookup(scope)
      const ref = receipt?.read.find(r=>r.id===id)
      if (!ref && !receipt?.wrote.some(r=>r.id===id)) return null
      archived = ref?.archived === true
      session = scope.session
    } else {
      // 直接查看只读当前热记录。档案必须连同原会话的已完成回执一起核对。
      session = memory.get(id)?.session
    }
    if (!valid(session) || groupSession(session)) return null
    const node = resolve(id,session,archived,false)
    if (!node) return null
    const {origin,recordType} = memoryMetadata(node)
    return {id,layer:archived?'archive':layers.get(node.layer),archived,origin,recordType,
      createdAt:node.createdAt,content:sourceText(node)}
  }

  function forget(ids) {
    for (const [token,r] of records) {
      r.read = r.read.filter(ref=>!ids.has(ref.id))
      r.wrote = r.wrote.filter(id=>!ids.has(id))
      r.touched = r.touched.filter(id=>!ids.has(id))
      if (!r.read.length && !r.wrote.length) records.delete(token)
    }
  }
  return {finish,forget,view:{lookup,item,clear:()=>records.clear()}}
}
