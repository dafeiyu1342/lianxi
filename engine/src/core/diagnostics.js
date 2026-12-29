// 只存七个自然日的固定原因计数。不把消息、窗口、模型名或异常字符串作为标签。
import { dateIn } from './tz.js'

const labels = {
  judge: ['model','cached','supplied','disabled','archive','context','unavailable','budget','timeout','truncated','invalid','cancelled','failed'],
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
  const add = store.prepare(`INSERT INTO meta(key,value) VALUES($day,json_set('{}',$field,1))
    ON CONFLICT(key) DO UPDATE SET value=json_set(value,$field,coalesce(json_extract(value,$field),0)+1)`)
  // 同一条 SQL 从未决移到唯一结果。跨日按意图发起日记，清理后不重建旧记录。
  const settle = store.prepare(`UPDATE meta SET value=json_set(value,
    '$.speak.pending',json_extract(value,'$.speak.pending')-1,$field,coalesce(json_extract(value,$field),0)+1)
    WHERE key=$day AND json_extract(value,'$.speak.pending')>0`)
  let lastDay, incomplete=false, generation=0
  function today() {
    const day=dateIn(now(),config.timezone || undefined)
    if (lastDay!==day) {
      trim.run(prefix+previous(day,6))
      lastDay=day
    }
    return day
  }
  function write(group,reason,started) {
    if (!Object.hasOwn(labels,group) || !labels[group].includes(reason)) throw new TypeError('unknown diagnostic counter')
    if (store.isOpen===false) return
    // 仅在独立的统计写入边界降级。统计损坏须提示所有者，不能让已经成功的收件重投。
    try {
      const day=today()
      const key=started===undefined ? day : started
      const statement=started===undefined ? add : settle
      statement.run({day:prefix+key,field:'$.'+group+'.'+reason})
      return key
    } catch {
      incomplete=true
    }
  }
  function startDraft() {
    const epoch=generation
    const day=write('speak','pending')
    let settled=false
    return reason=>{
      if (settled || generation!==epoch || !day) return
      settled=true
      write('speak',reason,day)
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
    store.exec("DELETE FROM meta WHERE key GLOB 'ops:day:*'")
    generation++
    incomplete=false
  }
  return {read,clear,startDraft,count:(group,reason)=>write(group,reason)}
}
