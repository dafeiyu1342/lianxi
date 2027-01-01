// 只存七个自然日的固定原因计数。不把消息、窗口、模型名或异常字符串作为标签。
import { dateIn } from './tz.js'

const labels = {
  judge: ['model','cached','supplied','disabled','archive','context','neutral','unavailable','budget','timeout','truncated','invalid','cancelled','failed'],
  speak: ['pending','drafted','busy','disabled','work','asleep','window','quiet','cooling','offline','recipient',
    'unavailable','budget','bucket','timeout','truncated','tooLong','invalid','cancelled','repeated','failed'],
  delivery: ['submitting','output','sent','delivered','failed','unknown','cancelled'],
  essay: ['truncated','retryBudget'],
}
const prefix = 'ops:day:'
const previous = (date,n) => new Date(Date.parse(date+'T00:00Z')-n*86400e3).toISOString().slice(0,10)

export function diagnosticFailure(code) {
  switch (code) {
    case 'timeout': case 'truncated': case 'budget': return code
    case 'aborted': return 'cancelled'
    case 'bad_response': case 'empty_response': return 'invalid'
    case 'unavailable': case 'missing_model': case 'missing_credential': case 'auth': return 'unavailable'
    default: return 'failed'
  }
}

export function createDiagnostics({store,now,config}) {
  const trim = store.prepare("DELETE FROM meta WHERE key GLOB 'ops:day:*' AND key < ?")
  const rows = store.prepare("SELECT key,value FROM meta WHERE key GLOB 'ops:day:*' AND key BETWEEN ? AND ?")
  const epoch = "coalesce((SELECT value FROM meta WHERE key='ops:clears'),'0')"
  const add = store.prepare(`INSERT INTO meta(key,value) VALUES($day,json_set('{}',$field,$n))
    ON CONFLICT(key) DO UPDATE SET value=json_set(value,$field,coalesce(json_extract(value,$field),0)+$n)
    RETURNING ${epoch} AS generation`)
  // 同一条 SQL 从未决移到唯一结果。跨日按意图发起日记，清理后不重建旧记录。
  const settle = store.prepare(`UPDATE meta SET value=json_set(value,
    '$.speak.pending',json_extract(value,'$.speak.pending')-1,$field,coalesce(json_extract(value,$field),0)+1)
    WHERE key=$day AND json_extract(value,'$.speak.pending')>0 AND ${epoch}=$generation`)
  let lastDay, incomplete=false
  function today() {
    const day=dateIn(now(),config.timezone || undefined)
    if (lastDay!==day) {
      trim.run(prefix+previous(day,6))
      lastDay=day
    }
    return day
  }
  function write(group,reason,n,started) {
    if (!Object.hasOwn(labels,group) || !labels[group].includes(reason)) throw new TypeError('unknown diagnostic counter')
    if (store.isOpen===false || n===0) return
    // 仅在独立的统计写入边界降级。统计损坏须提示所有者，不能让已经成功的收件重投。
    try {
      const field='$.'+group+'.'+reason
      if (started) return settle.run({...started,field})
      const day=prefix+today()
      const [row]=add.all({day,field,n})
      return {day,generation:row.generation}
    } catch {
      incomplete=true
    }
  }
  function startDraft() {
    const ticket=write('speak','pending',1)
    let settled=false
    return reason=>{
      if (settled || !ticket) return
      settled=true
      write('speak',reason,1,ticket)
    }
  }
  function read() {
    const day=today()
    const days=Array.from({length:7},(_,i)=>({date:previous(day,i),judge:{},speak:{},delivery:{},essay:{}}))
    for (const row of rows.all(prefix+days.at(-1).date,prefix+day)) {
      const target=days.find(d=>prefix+d.date===row.key)
      if (!target) { incomplete=true; continue }
      let value
      try { value=JSON.parse(row.value) } catch { incomplete=true; continue }
      if (!value || typeof value!=='object' || Array.isArray(value)) { incomplete=true; continue }
      for (const [group,counts] of Object.entries(value)) {
        if (!Object.hasOwn(labels,group) || !counts || typeof counts!=='object' || Array.isArray(counts)) {
          incomplete=true
          continue
        }
        for (const [name,count] of Object.entries(counts)) {
          if (!labels[group].includes(name) || !Number.isSafeInteger(count) || count<0) incomplete=true
          else if (count>0) target[group][name]=count
        }
      }
    }
    return {days,incomplete}
  }
  function clear() {
    // 代次与删除一起提交。即使旧实例仍有生成任务，也不能结算新实例的未决数。
    store.exec('SAVEPOINT clear_diagnostics')
    try {
      store.exec(`DELETE FROM meta WHERE key GLOB 'ops:day:*';
        INSERT INTO meta(key,value) VALUES('ops:clears','1') ON CONFLICT(key) DO UPDATE SET value=value+1;
        RELEASE clear_diagnostics`)
    } catch (error) {
      store.exec('ROLLBACK TO clear_diagnostics; RELEASE clear_diagnostics')
      throw error
    }
    incomplete=false
  }
  return {read,clear,startDraft,count:(group,reason,n=1)=>write(group,reason,n)}
}
