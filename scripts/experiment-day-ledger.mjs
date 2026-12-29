// 仅生成虚构旧库、对照库和一次性副本。没有读入现有文件、指定目标目录或覆盖原库的入口。
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, constants, copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { createBrain } from '../engine/src/core/brain.js'
import { createExperience, eventKey, sessionKey } from '../engine/src/core/experience.js'
import { createRelationships } from '../engine/src/core/relationship.js'
import { getMeta, openStore, setMeta } from '../engine/src/core/store.js'
import { createWillpower } from '../engine/src/core/willpower.js'
import { createAudit } from '../engine/src/governance/audit.js'

const DAY = '2024-02-29', OLD = 'Thu Feb 29 2024', START = Date.parse(DAY+'T00:00Z')
const A = 'fixture-a', B = 'fixture-b', SECRET = 'test-audit-only'
const cases = ['mixed', 'legacy-only', 'daily-limit', 'unrepaired', 'neutral-group', 'partial', 'missing-row', 'lost-gaps', 'competing-conflicts', 'competing-support',
  'old-only-no-receipt', 'old-only-no-relationship', 'old-only-gaps',
  'bad-date', 'bad-weekday', 'fraction', 'overflow', 'unpaired-repair', 'orphan', 'bad-audit',
  'after-contacts', 'after-meta', 'before-publish']
class Held extends Error {}
function requireProof(value, reason) {
  if (!value) throw new Held(reason)
}

// Date.toDateString 的三个日期字段已经是原来的自然日。UTC 仅用于校验日历，不把事件按新时区重新划日。
function calendar(key) {
  const match = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) (\d\d) (\d{4})$/.exec(key)
  let iso = key
  if (match) {
    const month = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').indexOf(match[2]) + 1
    iso = match[4] + '-' + String(month).padStart(2,'0') + '-' + match[3]
  }
  const date = new Date(iso + 'T00:00Z')
  requireProof(/^\d{4}-\d\d-\d\d$/.test(iso) && Number.isFinite(+date) && date.toISOString().slice(0,10) === iso &&
    (!match || match[1] === date.toUTCString().slice(0,3)), 'invalid-day')
  return iso
}

// 只回放同窗已提交回执的时间和序号，不读消息内容。仅合并两组 visit_gaps 会漏掉原先被抑制的短间隔来访。
function mergeRelationship(db, pair, canonical) {
  const session = pair[0].session_hash
  const rows = pair.map(({ day }) => db.prepare(
    'SELECT * FROM relationship_days WHERE session_hash=? AND day=?').get(session, day))
  requireProof(rows.every(Boolean), 'incomplete-relationship')
  const receipts = db.prepare(`SELECT day, at FROM experiences WHERE session_hash=? AND day IN (?,?)
    ORDER BY revision`).all(session, pair[0].day, canonical)
  const scratch = new DatabaseSync(':memory:')
  try {
    // 使用本次合成库的联系日结构，重放只写临时内存表。
    scratch.exec(db.prepare("SELECT sql FROM sqlite_schema WHERE name='contact_days'").get().sql)
    const replay = createRelationships(scratch)
    const privateEvidence = rows.some(r => r.support_at !== null || r.conflict_at !== null || r.visit_gaps !== '[]')
    const visits = scratch.prepare('SELECT visits, visit_at, visit_gaps FROM relationship_days WHERE session_hash=? AND day=?')
    const counts = new Map()
    for (const {day, at} of receipts) {
      const n = (counts.get(day) ?? 0) + 1
      counts.set(day, n)
      replay.record(session, day, at, n, null, privateEvidence)
    }
    requireProof(counts.size === pair.length,'incomplete-receipts')
    for (const [i, contact] of pair.entries()) {
      requireProof(contact.turns === counts.get(contact.day), 'incomplete-receipts')
      const actual = visits.get(session, contact.day)
      requireProof(Object.keys(actual).every(k => actual[k] === rows[i][k]), 'inconsistent-visits')
    }
    receipts.forEach(({at}, i) => replay.record(session, 'combined', at, i+1, null, privateEvidence))
    const result = visits.get(session, 'combined')
    requireProof(privateEvidence || result.visits === 1, 'unknown-session-kind')
    for (const row of rows) {
      requireProof(row.repair_at === null || (row.conflict_at !== null && row.repair_at >= row.conflict_at), 'unpaired-repair')
    }
    // 新行只能容纳一次同类证据。有歧义时整份副本停发，绝不把一行的道歉配给另一行的冲突。
    for (const column of ['support_at','conflict_at','repair_at']) {
      const signals = rows.map(r => r[column]).filter(v => v !== null)
      requireProof(signals.length <= 1, 'multiple-' + column)
      result[column] = signals.length ? signals[0] : null
    }
    return result
  } finally { scratch.close() }
}

function merge(db, scenario) {
  const orphans = db.prepare(`SELECT 1 FROM relationship_days r WHERE NOT EXISTS
    (SELECT 1 FROM contact_days c WHERE c.day=r.day AND c.session_hash=r.session_hash) LIMIT 1`)
  requireProof(!orphans.get(), 'orphan-relationship')
  const find = db.prepare('SELECT * FROM contact_days WHERE session_hash=? AND day=?')
  for (const old of db.prepare('SELECT * FROM contact_days ORDER BY session_hash, day').all()) {
    const day = calendar(old.day), session = old.session_hash
    if (day === old.day) continue
    const current = find.get(session, day)
    const row = mergeRelationship(db, current ? [old,current] : [old], day)
    if (!current) {
      db.prepare('UPDATE contact_days SET day=? WHERE session_hash=? AND day=?').run(day,session,old.day)
      db.prepare('UPDATE relationship_days SET day=? WHERE session_hash=? AND day=?').run(day,session,old.day)
      continue
    }
    db.prepare('DELETE FROM contact_days WHERE session_hash=? AND day=?').run(session,old.day)
    db.prepare('UPDATE contact_days SET turns=turns+? WHERE session_hash=? AND day=?').run(old.turns,session,day)
    db.prepare('DELETE FROM relationship_days WHERE session_hash=? AND day=?').run(session,old.day)
    db.prepare(`UPDATE relationship_days SET visits=?,visit_at=?,visit_gaps=?,support_at=?,conflict_at=?,repair_at=?
      WHERE session_hash=? AND day=?`).run(row.visits,row.visit_at,row.visit_gaps,row.support_at,row.conflict_at,row.repair_at,session,day)
  }
  requireProof(scenario !== 'after-contacts', scenario)
  const quota = text => {
    requireProof(/^(0|[1-9]\d*)$/.test(text) && Number.isSafeInteger(Number(text)), 'invalid-quota')
    return Number(text)
  }
  for (const {key,value} of db.prepare("SELECT key,value FROM meta WHERE key GLOB 'willpower:*'").all()) {
    const target = 'willpower:' + calendar(key.slice('willpower:'.length))
    const spent = quota(value)
    if (key === target) continue
    const existing = getMeta(db,target)
    const total = spent + (existing === null ? 0 : quota(existing))
    requireProof(Number.isSafeInteger(total), 'invalid-quota')
    setMeta(db,target,total)
    db.prepare('DELETE FROM meta WHERE key=?').run(key)
  }
  requireProof(scenario !== 'after-meta', scenario)
}

function observed(db) {
  const experience = createExperience({ store:db, config:{timezone:'UTC'} })
  const previous = getMeta(db,'willpower:2024-02-28')
  return {
    a:experience.relationship(A), b:experience.relationship(B),
    days:db.prepare('SELECT DISTINCT day FROM contact_days ORDER BY day').all().map(r=>r.day),
    gaps:JSON.parse(db.prepare('SELECT visit_gaps FROM relationship_days WHERE day=? AND session_hash=?').get(DAY,sessionKey(A)).visit_gaps),
    quota:createWillpower({store:db, timezone:'UTC', now:()=>START}).snapshot(),
    currentRows:db.prepare('SELECT key,value FROM meta WHERE key IN (?,?) ORDER BY key')
      .all('willpower:'+DAY,'willpower:'+OLD).map(({key,value})=>[key,Number(value)]),
    previousUsed:previous === null ? null : Number(previous),
    otherBudgets:db.prepare("SELECT * FROM meta WHERE key GLOB 'llm:*' ORDER BY key").all(),
    signals:db.prepare(`SELECT session_hash,support_at,conflict_at,repair_at FROM relationship_days
      WHERE support_at IS NOT NULL OR conflict_at IS NOT NULL ORDER BY session_hash,day`).all()
  }
}

// 完整对照与旧库使用相同的合成事件、真实建表及写入逻辑。仅旧库在半途把早期日期替换成当年的格式。
function seed(dir, mode, scenario) {
  const db = openStore(dir)
  try {
    const x = createExperience({store:db, config:{timezone:'UTC'}})
    const audit = createAudit(db, SECRET, {now:()=>START})
    audit.record('config_change',{payload:{fixture:mode}})
    const send = (windowId, minute, relationSignal) => x.commit({key:eventKey(windowId,minute), at:START+minute*60_000,
      windowId,source:'human',memoryId:null,relationSignal}, {})
    const spend = at => assert.ok(createWillpower({store:db,limit:8,timezone:'UTC',now:()=>at}).spend().ok)
    send(A, -800, 'support')
    spend(START-86400_000)
    send(A, 0, 'support')
    spend(START)
    if (mode === 'other') return observed(db)
    send(B, 5, 'support')
    if (scenario === 'neutral-group') send('onebot-group-3',15)
    send(A, 40)
    spend(START)
    if (mode === 'split') {
      for (const table of ['contact_days','relationship_days','experiences']) {
        db.prepare('UPDATE '+table+' SET day=? WHERE day=?').run(OLD, DAY)
      }
      db.prepare('UPDATE meta SET key=? WHERE key=?').run('willpower:'+OLD,'willpower:'+DAY)
    }
    send(A, 60,'conflict')
    send(A, 65,scenario === 'unrepaired' ? null : 'repair')
    send(A, 72)
    if (scenario === 'neutral-group') send('onebot-group-3',80)
    if (scenario === 'daily-limit') for (let i=1;i<=12;i++) send(A,72+35*i)
    if (mode==='split') {
      // .6 已不再产生第二种键。固定重放旧版本同日两次本地扣减、两次显式时区扣减。
      assert.equal(getMeta(db,'willpower:'+OLD),'2')
      assert.equal(getMeta(db,'willpower:'+DAY),null)
      setMeta(db,'willpower:'+DAY,2)
    } else {
      spend(START)
      spend(START)
    }
    setMeta(db,'llm:daily:'+DAY,11)
    setMeta(db,'llm:sleep:'+DAY,3)
    audit.record('config_change',{payload:{fixture:'end'}})
    if (mode !== 'split') return observed(db)
    const old = (sql,...values) => db.prepare(sql+' WHERE session_hash=? AND day=?').run(...values,sessionKey(A),OLD)
    switch (scenario) {
      case 'legacy-only': db.exec("UPDATE meta SET key='willpower:Wed Feb 28 2024' WHERE key='willpower:2024-02-28'"); break
      case 'unpaired-repair': old('UPDATE relationship_days SET repair_at=?', START+5*60_000); break
      case 'orphan': old('DELETE FROM contact_days'); break
      case 'bad-audit': db.exec("UPDATE audit_log SET payload='{}' WHERE id=1"); break
      case 'old-only-no-receipt': db.prepare('DELETE FROM experiences WHERE session_hash=?').run(sessionKey(B)); break
      case 'old-only-no-relationship': db.prepare('DELETE FROM relationship_days WHERE session_hash=?').run(sessionKey(B)); break
      case 'old-only-gaps': db.prepare("UPDATE relationship_days SET visit_gaps='[1]' WHERE session_hash=?").run(sessionKey(B)); break
      case 'partial': old('DELETE FROM experiences'); break
      case 'missing-row': old('DELETE FROM relationship_days'); break
      case 'lost-gaps': old("UPDATE relationship_days SET visit_gaps='[]'"); break
      case 'competing-conflicts': old('UPDATE relationship_days SET conflict_at=?', START+35*60_000); break
      case 'competing-support': db.prepare('UPDATE relationship_days SET support_at=? WHERE day=?').run(START+55*60_000,DAY); break
      case 'bad-date': setMeta(db,'willpower:2023-02-29',1); break
      case 'bad-weekday': setMeta(db,'willpower:Wed Feb 29 2024',1); break
      case 'fraction': setMeta(db,'willpower:'+OLD,'1.7'); break
      case 'overflow': setMeta(db,'willpower:'+OLD,Number.MAX_SAFE_INTEGER); break
    }
    return observed(db)
  } finally { db.close() }
}

function inventory(db) {
  const all = sql => db.prepare(sql).all()
  return {
    audit:[all('SELECT * FROM audit_log ORDER BY id'), all('SELECT * FROM audit_log_tip')],
    other:[all('SELECT * FROM experiences ORDER BY revision'),all("SELECT * FROM meta WHERE key NOT GLOB 'willpower:*' ORDER BY key")],
    days:[all('SELECT * FROM contact_days ORDER BY session_hash, day'),
      all('SELECT * FROM relationship_days ORDER BY session_hash, day'),all("SELECT * FROM meta WHERE key GLOB 'willpower:*' ORDER BY key")]
  }
}

function exerciseCopy(db, scenario, audit=createAudit(db,SECRET)) {
  if (!audit.verify().ok) return {reason:'invalid-audit', auditIntact:false}
  const original = inventory(db)
  const result = {}
  db.exec('BEGIN IMMEDIATE')
  try {
    merge(db, scenario)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    if (!(error instanceof Held)) throw error
    assert.deepEqual(inventory(db),original)
    result.reason = error.message
    result.rolledBack = true
  }
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
  assert.equal(audit.verify().ok,true)
  const current = inventory(db)
  assert.deepEqual(current.audit, original.audit)
  assert.deepEqual(current.other, original.other)
  return {...result, auditIntact:true, otherTablesIntact:true}
}

// 让引擎自己生成带计量的技能回执。只比较原值，不导出凭据或代填签名。
export async function skillExperiment() {
  if (arguments.length) throw new Error('synthetic-only')
  const root=mkdtempSync(join(tmpdir(),'day-skill-'))
  const source=join(root,'source'), copy=join(root,'copy')
  const owner={principal:{kind:'owner'}}
  const config={timezone:'UTC',modelEnabled:false,embedMode:'off',sleepEnabled:false,backupEnabled:false,
    speakEnabled:false,museEnabled:false,skillAutoAdoptEnabled:true,selfEvolutionEnabled:true,
    reviewEnabled:true,auditEnabled:true,skillModelReviewEnabled:false,skillDailyLimit:4}
  const open=dataRoot=>createBrain({dataRoot,now:()=>START,chatFetch:()=>assert.fail('offline')})
  const close=b=>{b.studio.close();b.store.close()}
  const quota=b=>b.skillEvolution.overview(owner).state.quota
  try {
    for(const dir of [source,copy]) {
      mkdirSync(dir)
      writeFileSync(join(dir,'config.json'),JSON.stringify(config))
    }
    const b=open(source)
    let before,meter
    try {
      let seq=0
      for(let i=0;i<3;i++) {
        for(const [payload,text] of [['今天挺难受的，想倾诉。','你应该先去问问他们，再做个计划。'],
          ['我只想让你听我说，别急着给建议','我在听。']]) {
          const receipt=await b.receive({windowId:A,payload,eventId:'user-'+(++seq)})
          b.noteReply(text,{windowId:A,eventId:'reply-'+seq,excludeId:receipt.memoryId})
          await b.endTurn(A,{turnId:'reply-'+seq,turn:seq,seq})
        }
      }
      before=quota(b)
      assert.equal(before.used,4)
      meter=getMeta(b.store,'skill:meter:v1')
      assert.equal(JSON.parse(meter).times.length,4)
      setMeta(b.store,'willpower:'+OLD,1)
    } finally {close(b)}
    const original=join(source,'state.db'), bytes=readFileSync(original)
    copyFileSync(original,join(copy,'state.db'),constants.COPYFILE_EXCL)
    const test=open(copy)
    try {
      for(const stage of ['after-meta','mixed']) {
        const check=exerciseCopy(test.store,stage,test.audit)
        assert.equal(check.rolledBack,stage==='after-meta' ? true : undefined)
        assert.equal(getMeta(test.store,'skill:meter:v1'),meter)
        assert.deepEqual(quota(test),before)
        assert.equal(getMeta(test.store,'willpower:'+DAY),stage==='mixed'?'1':null)
      }
    }finally{close(test)}
    const restart=open(copy)
    try {
      assert.equal(getMeta(restart.store,'skill:meter:v1'),meter)
      assert.deepEqual(quota(restart),before)
      assert.ok(restart.audit.verify().ok)
      assert.deepEqual(readFileSync(original),bytes)
      return {used:before.used,unchanged:true,rollback:true,restart:true}
    }finally{close(restart)}
  }finally{rmSync(root,{recursive:true,force:true})}
}

// 对已经保留日期明细的快照去重。练习总数没有逐日凭据，不能凭最后一天倒推历史。
function compactDates(brain) {
  const days = labels => [...new Set(labels.map(calendar))]
  const psyche = brain.psyche.state()
  const feedback = brain.consequence.state()
  psyche.chatDays = days(psyche.chatDays)
  for (const value of Object.values(feedback.acts)) value.days = days(value.days)
  brain.psyche.loadState(psyche)
  brain.consequence.loadState(feedback)
}

export function snapshotExperiment() {
  if (arguments.length) throw new Error('synthetic-only')
  const root = mkdtempSync(join(tmpdir(),'day-labels-'))
  const source = join(root,'source'), copy = join(root,'copy')
  const config = {timezone:'UTC',engineEnabled:true,modelEnabled:false,embedMode:'off',backupEnabled:false,
    sleepEnabled:false,speakEnabled:false,museEnabled:false,autoEssayEnabled:false}
  const run = (dataRoot, fn) => {
    const brain = createBrain({dataRoot,now:()=>START,chatFetch:()=>assert.fail('offline')})
    try { return fn(brain) } finally { brain.studio.close(); brain.store.close() }
  }
  const snapshot = brain => {
    const practice=brain.tunnel.nodes.find(n=>n.id==='exercise')
    const {n,v,days}=brain.consequence.state().acts.short
    return {turns:brain.psyche.state().turns,chatDays:brain.psyche.state().chatDays,n,v,days,
      qualifies:brain.consequence.lessons().some(row=>row.tag==='short'),
      practiced:practice.practiced,practiceDays:practice.practiceDays}
  }
  const read = (brain,dir) => {
    const result=brain.watchdog.restore(dir)
    assert.equal(result.ok,true)
    assert.equal(result.skipped,0)
    return snapshot(brain)
  }
  try {
    for (const d of [source,copy]) {
      mkdirSync(d)
      writeFileSync(join(d,'config.json'),JSON.stringify(config))
    }
    const before = run(source,brain=>{
      for(let i=0;i<3;i++){
        brain.psyche.meet()
        brain.consequence.act('合成简短回复')
        brain.consequence.consequence(1)
      }
      const psyche=brain.psyche.state(), feedback=brain.consequence.state()
      psyche.chatDays=['2024-02-28',OLD,DAY]
      feedback.acts.short.days=[OLD,DAY]
      brain.psyche.loadState(psyche)
      brain.consequence.loadState(feedback)
      const item=brain.tunnel.plant('虚构练习记录',{id:'exercise'})
      Object.assign(item,{practiced:OLD,practiceDays:7})
      brain.watchdog.snapshot()
      return snapshot(brain)
    })
    const paths=()=>readdirSync(join(source,'snapshots')).sort().map(name=>[name,readFileSync(join(source,'snapshots',name))])
    const original=paths()
    const after = run(copy,brain=>{
      assert.deepEqual(read(brain,source),before)
      compactDates(brain)
      const result=snapshot(brain)
      brain.watchdog.snapshot()
      return result
    })
    run(copy,brain=>{
      assert.deepEqual(read(brain,copy),after)
      compactDates(brain)
      assert.deepEqual(snapshot(brain),after)
      brain.tunnel.recollect(brain.tunnel.nodes.find(n=>n.id==='exercise'),1,START)
      assert.equal(snapshot(brain).practiceDays,before.practiceDays)
      assert.deepEqual(read(brain,source),before)
    })
    assert.deepEqual(paths(),original)
    return {before,after,restored:true,sourceIntact:true}
  } finally { rmSync(root,{recursive:true,force:true}) }
}

export function experiment(scenario = 'mixed') {
  if (arguments.length > 1 || !cases.includes(scenario)) throw new Error('synthetic-only')
  const root = mkdtempSync(join(tmpdir(),'day-ledger-'))
  try {
    const source = join(root,'source'), sibling = join(root,'separate-service')
    const before = seed(source,'split',scenario)
    const control = seed(join(root,'control'),'control',scenario)
    const separate = seed(sibling,'other',scenario)
    const original = join(source,'state.db'), isolated = join(sibling,'state.db')
    const candidate = join(root,'pending.db'), published = join(root,'verified.db')
    const bytes = readFileSync(original), other = readFileSync(isolated)
    assert.deepEqual(readdirSync(source),['state.db'])
    copyFileSync(original,candidate,constants.COPYFILE_EXCL)
    const db = new DatabaseSync(candidate)
    let result
    try {
      result = exerciseCopy(db,scenario)
    } finally { db.close() }
    if (!result.reason) {
      const reopened = new DatabaseSync(candidate)
      try {
        const changed = () => reopened.prepare('SELECT total_changes() AS n').get().n
        const first = changed()
        merge(reopened,scenario)
        result.repeatWrites = changed()-first
        assert.equal(result.repeatWrites,0)
        result.after = observed(reopened)
      } finally { reopened.close() }
      assert.equal(existsSync(candidate+'-wal'), false)
      assert.deepEqual(result.after,control)
      if (scenario === 'before-publish') result.reason = scenario
      else linkSync(candidate,published)  // 原子生成全新名称，目标已存在即报错。
    }
    assert.deepEqual(readdirSync(source),['state.db'])
    assert.deepEqual(readFileSync(original),bytes)
    assert.deepEqual(readFileSync(isolated),other)
    const restored = join(root,'restored.db')
    copyFileSync(original,restored,constants.COPYFILE_EXCL)
    assert.deepEqual(readFileSync(restored),bytes)
    const rollback = new DatabaseSync(restored)
    try { assert.deepEqual(observed(rollback),before) } finally { rollback.close() }
    return {...result, status:result.reason ? 'held' : 'merged', published:existsSync(published),
      restored:true, sourceIntact:true, before, control,
      otherService:{turns:separate.a.turns,used:separate.quota.used,unchanged:true}}
  } finally { rmSync(root,{recursive:true,force:true}) }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 2) throw new Error('synthetic-only')
  console.log(JSON.stringify({...experiment(),snapshot:snapshotExperiment(),skill:await skillExperiment()},null,2))
}
