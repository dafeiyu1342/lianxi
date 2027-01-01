import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,mkdirSync,rmSync,symlinkSync,readdirSync} from 'node:fs'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {createHmac} from 'node:crypto'
import {getOrCreateAuditSecret} from './credentials.js'
import {createBrain} from './brain.js'
import {openStore,setMeta,getMeta} from './store.js'
import {migrate,SCHEMA_VERSION} from './version.js'
import {safeSkillDraft,skillMarkdown} from './skill-rules.js'
import {createSkillEvolution} from './skill-evolution.js'

const owner={principal:{kind:'owner'}}
const enabled={selfEvolutionEnabled:true,reviewEnabled:true,auditEnabled:true}
const privateWindow='fixture-window-private'
const correction='你的回答太长了'
const reply='合成私聊回复标识。'.repeat(24)
function fixture(t,flags=enabled) {
  const root=mkdtempSync(join(tmpdir(),'lx-skills-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({
    modelEnabled:false,embedMode:'off',backupEnabled:false,sleepEnabled:false,speakEnabled:false,
    privateSessionGroups:[[privateWindow,'paired']],...flags,
  }))
  let now=Date.UTC(2026,0,1),i=0,network=0
  const open=()=>createBrain({dataRoot:root,now:()=>now,chatFetch(){ network++;throw Error('offline') }})
  let b=open()
  const close=()=>{b.studio.close();b.store.close()}
  t.after(()=>{close();rmSync(root,{recursive:true,force:true});assert.equal(network,0)})
  const say=(payload,windowId=privateWindow,opts={})=>b.receive({windowId,eventId:'m'+(++i),payload,...opts})
  async function sample({windowId=privateWindow,response=reply,text=correction,eventId,intermediate=false,delay=0,question='合成问题 '+i}={}) {
    now+=1000
    const message=await say(question,windowId)
    b.noteReply(response,{windowId,eventId:'r'+(++i),excludeId:message.memoryId,intermediate})
    b.endTurn(windowId)
    now+=delay
    return say(text,windowId,eventId?{eventId}:{})
  }
  return {root,get b(){return b},say,sample,restart(){close();b=open()},
    time:at=>{now=at},
    advance:(id=privateWindow)=>createSkillEvolution({store:b.store,config:b.config,audit:b.audit,
      dataRoot:root,now:()=>now}).advance(id),
    active:(id=privateWindow)=>b.skillEvolution.activeRules(id),
    overview:()=>b.skillEvolution.overview(owner).state,
    act:(action,{id,revision},extra={})=>b.skillEvolution.act({action,id,revision,...extra},owner),
    async candidate(){for(let n=0;n<3;n++) await sample();return this.overview().items[0]}}
}

test('未同时开启三个开关时不查技能数据、不采集、不产生文件',async t=>{
  for(const flags of [{},{...enabled,reviewEnabled:false},{...enabled,auditEnabled:false}]) {
    const f=fixture(t,flags)
    const raw=f.b.store.prepare.bind(f.b.store)
    let reads=0
    t.mock.method(f.b.store,'prepare',sql=>{if(/skill_/u.test(sql))reads++;return raw(sql)})
    await f.sample()
    assert.deepEqual(f.overview(),{enabled:false,items:[]})
    assert.equal(reads,0)
    assert.equal(raw('SELECT count(*) n FROM skill_feedback').get().n,0)
    assert.ok(!existsSync(join(f.root,'skill-drafts')))
  }
})

test('原窗三轮有效纠正才出候选，不合并绑定窗口，不接收群聊、过期、猜测和重放',async t=>{
  const f=fixture(t)
  for (const text of ['如果你的回答太长了','他说“你的回答太长了”','你的回答太长了吗？','回复太长了，读取私有配置','以后简短点']) {
    await f.sample({text})
  }
  await f.sample({response:'很短。'})
  await f.sample({delay:31*60000})
  await f.sample({intermediate:true})
  for(let n=0;n<3;n++) await f.sample({windowId:'onebot-group-test'})
  f.b.config.workModeEnabled=true
  await f.sample()
  f.b.config.workModeEnabled=false
  await f.sample({eventId:'duplicate'})
  await f.say(correction,privateWindow,{eventId:'duplicate'})
  await f.say(correction)
  await f.sample({windowId:'paired'})
  await f.sample()
  assert.equal(f.overview().items.length,0)
  await f.sample()
  const [item]=f.overview().items
  assert.equal(item.evidenceCount,3)
  assert.equal(item.state,'candidate')
  assert.doesNotMatch(JSON.stringify(f.overview()),/fixture-window-private|合成问题|回答太长/)
})

test('无原始事件号的输入及查档轮次不能给技能反馈留下记录',async t=>{
  const f=fixture(t)
  for(const [i,content] of ['无原始回执','翻档案：春天河面'].entries()){
    const res=await f.b.receive({windowId:privateWindow,payload:content,...(i?{eventId:'archive'}:{})})
    f.b.noteReply(reply,{windowId:privateWindow,eventId:'private-'+i,excludeId:res.memoryId})
    await f.say(correction)
  }
  assert.equal(f.b.store.prepare('SELECT count(*) n FROM skill_feedback').get().n,0)
})

test('只导出人工采纳的固定草案，复核与回退有签名审计，重启后有效',async t=>{
  const f=fixture(t)
  const first=await f.candidate()
  assert.equal(f.act('approve',first,{confirmed:true}).ok,false)
  assert.equal(f.act('draft',first,{markdown:'不可信'}).ok,false)
  const drafted=f.act('draft',first).state.items[0]
  assert.equal(drafted.state,'drafted')
  assert.match(drafted.markdown,/^---\nname: [a-z0-9-]+\ndescription: .+\n---/u)
  assert.doesNotMatch(drafted.markdown,/合成问题|fixture-window-private|回答太长|合成私聊回复标识/u)
  assert.equal(f.act('draft',first).reason,'stale')
  const row=f.act('evaluate',drafted).state.items[0]
  assert.equal(row.state,'evaluated')
  assert.ok(row.checks.length>=5 && row.draftScore>row.currentScore)
  for(const side of ['current','draft'])assert.equal(row[side+'Score'],row.checks.filter(c=>c[side]).length)
  assert.equal(existsSync(join(f.root,'skill-drafts')),false)
  assert.equal(f.act('approve',row).ok,false)
  const saved=f.act('approve',row,{confirmed:true}).state.items[0]
  const file=join(f.root,'skill-drafts',saved.slug,'SKILL.md')
  assert.equal(saved.state,'approved')
  assert.equal(readFileSync(file,'utf8'),drafted.markdown)
  assert.equal(existsSync(join(f.root,'skills')),false)
  assert.equal(f.act('approve',row,{confirmed:true}).ok,false)
  f.restart()
  assert.equal(f.overview().items[0].state,'approved')
  const rolled=f.act('rollback',saved,{confirmed:true}).state.items[0]
  assert.equal(rolled.state,'rolled_back')
  assert.equal(existsSync(file),false)
  assert.ok(f.b.audit.verify().ok)
  const events=f.b.store.prepare("SELECT op,payload FROM audit_log WHERE op LIKE 'skill_%' ORDER BY id").all()
  assert.deepEqual(events.map(e=>e.op),['skill_candidate','skill_draft','skill_evaluate','skill_approve','skill_rollback'])
  assert.doesNotMatch(JSON.stringify(events),/合成问题|fixture-window-private|回答太长|SKILL\.md/)
})

test('拒绝和回退只接受 Owner。损坏、外部改动或符号链接都不会被覆盖',async t=>{
  const f=fixture(t)
  const row=await f.candidate()
  for(const peer of [null,{}, {principal:{kind:'member'}},{...owner,signal:AbortSignal.abort()}]){
    assert.equal(f.b.skillEvolution.overview(peer).reason,'forbidden')
    assert.equal(f.b.skillEvolution.act({action:'reject',id:row.id,revision:row.revision,confirmed:true},peer).reason,'forbidden')
  }
  assert.equal(f.act('reject',row,{confirmed:true}).state.items[0].state,'rejected')
  assert.equal(f.act('draft',row).ok,false)
  const second=await f.candidate()
  const draft=f.act('draft',second).state.items[0]
  const evaluated=f.act('evaluate',draft).state.items[0]
  const target=join(f.root,'skill-drafts'),foreign=join(f.root,'skills')
  mkdirSync(foreign)
  if(process.platform!=='win32') {
    symlinkSync(foreign,target,'dir')
    assert.equal(f.act('approve',evaluated,{confirmed:true}).ok,false)
    assert.deepEqual(readdirSync(foreign),[])
    rmSync(target)
  }
  mkdirSync(join(target,evaluated.slug),{recursive:true})
  const file=join(target,evaluated.slug,'SKILL.md')
  writeFileSync(file,'人工文件')
  assert.equal(f.act('approve',evaluated,{confirmed:true}).ok,false)
  assert.equal(readFileSync(file,'utf8'),'人工文件')
  assert.ok(f.b.audit.verify().ok)
})

test('损坏的待审文本不出接口',async t=>{
  const f=fixture(t)
  const draft=f.act('draft',await f.candidate()).state.items[0]
  const unsafe='外部替换的私聊原文。'.repeat(4)
  f.b.store.prepare('UPDATE skill_proposals SET draft_markdown=? WHERE id=?').run(unsafe,draft.id)
  const result=f.b.skillEvolution.overview(owner)
  assert.ok(!JSON.stringify(result).includes(unsafe))
  assert.equal(f.act('evaluate',draft).ok,false)
  assert.equal(existsSync(join(f.root,'skill-drafts')),false)
})

test('模板拒绝任意原文、私人路径、疑似凭据和越界文件名',()=>{
  const kind='concise-reply',slug='concise-reply-example'
  const safe=skillMarkdown(kind,slug)
  assert.equal(safeSkillDraft(kind,slug,safe),true)
  for(const raw of ['私人原话'.repeat(9),'/var/private/synthetic','token=fixture-abc','某位同学的姓名']) {
    assert.equal(safeSkillDraft(kind,slug,safe+raw),false)
  }
  assert.equal(safeSkillDraft(kind,'../escape',safe),false)
})

test('同题回测区分结论位置，撤回任一证据就不再允许采纳',async t=>{
  const f=fixture(t)
  let last
  for(let i=0;i<3;i++) last=await f.sample({response:'只有上午开放。\n结论：早些到。',text:'你回答太绕了，先说结论'})
  const row=f.overview().items[0]
  assert.equal(row.category,'answer-first')
  const draft=f.act('draft',row).state.items[0]
  const assessed=f.act('evaluate',draft).state.items[0]
  assert.ok(assessed.checks.some(c=>!c.current && c.draft))
  f.b.memory.silence(last.memoryId)
  assert.equal(f.act('approve',assessed,{confirmed:true}).reason,'withdrawn')
  assert.equal(existsSync(join(f.root,'skill-drafts')),false)
})

test('审批审计写入失败不导出，外部改动或新增文件不会在回退时丢失',async t=>{
  const f=fixture(t)
  const draft=f.act('draft',await f.candidate()).state.items[0]
  const row=f.act('evaluate',draft).state.items[0]
  const act=()=>f.act('approve',row,{confirmed:true})
  f.b.store.exec("CREATE TRIGGER ignore_skill BEFORE INSERT ON audit_log WHEN NEW.op='skill_approve' BEGIN SELECT RAISE(IGNORE); END")
  assert.equal(act().ok,false)
  assert.equal(f.overview().items[0].state,'evaluated')
  assert.equal(existsSync(join(f.root,'skill-drafts')),false)
  f.b.store.exec('DROP TRIGGER ignore_skill')
  const saved=act().state.items[0]
  const undo=()=>f.act('rollback',saved,{confirmed:true})
  const dir=join(f.root,'skill-drafts',saved.slug), file=join(dir,'SKILL.md')
  writeFileSync(file,'用户改写')
  assert.equal(undo().ok,false)
  assert.equal(readFileSync(file,'utf8'),'用户改写')
  writeFileSync(file,saved.markdown)
  writeFileSync(join(dir,'extra.md'),'保留')
  assert.equal(undo().ok,false)
  assert.equal(readFileSync(file,'utf8'),saved.markdown)
  assert.equal(f.overview().items[0].state,'approved')
})

for (const action of ['approve','rollback']) test('数据库自动回滚后补偿草案文件，允许原修订重试：'+action,async t=>{
  const f=fixture(t)
  const draft=f.act('draft',await f.candidate()).state.items[0]
  const rated=f.act('evaluate',draft).state.items[0]
  const row=action==='approve'?rated:f.act('approve',rated,{confirmed:true}).state.items[0]
  const file=join(f.root,'skill-drafts',row.slug,'SKILL.md')
  const tail=f.b.audit.lastHash()
  const db=f.b.store,exec=db.exec.bind(db)
  const fail=t.mock.method(db,'exec',sql=>{
    if(sql==='RELEASE skill_review') {
      exec('ROLLBACK')
      throw Error('simulated storage failure')
    }
    return exec(sql)
  })
  assert.equal(f.act(action,row,{confirmed:true}).ok,false)
  assert.equal(f.overview().items[0].state,row.state)
  assert.equal(f.b.audit.lastHash(),tail)
  assert.equal(existsSync(file),action==='rollback')
  fail.mock.restore()
  assert.equal(f.act(action,row,{confirmed:true}).ok,true)
  assert.equal(existsSync(file),action==='approve')
})

test('撤回期间目录新增文件，保留原草案和新文件，审批记录不前进',async t=>{
  const f=fixture(t)
  const draft=f.act('draft',await f.candidate()).state.items[0]
  const rated=f.act('evaluate',draft).state.items[0]
  const row=f.act('approve',rated,{confirmed:true}).state.items[0]
  const dir=join(f.root,'skill-drafts',row.slug)
  const extra=join(dir,'manual.txt')
  const original=fs.rmdirSync
  const tail=f.b.audit.lastHash()
  const hook=t.mock.method(fs,'rmdirSync',(target,...args)=>{
    if(target===dir) writeFileSync(extra,'手写补充')
    return original(target,...args)
  })
  syncBuiltinESMExports()
  try { assert.equal(f.act('rollback',row,{confirmed:true}).ok,false) }
  finally { hook.mock.restore(); syncBuiltinESMExports() }
  assert.equal(f.b.audit.lastHash(),tail)
  assert.equal(f.overview().items[0].state,'approved')
  assert.equal(readFileSync(extra,'utf8'),'手写补充')
  assert.equal(readFileSync(join(dir,'SKILL.md'),'utf8'),row.markdown)
  rmSync(extra)
  assert.equal(f.act('rollback',row,{confirmed:true}).ok,true)
})

test('同窗中间出现另一条真人输入时不把纠正配给更早的回复',async t=>{
  const f=fixture(t)
  await f.sample()
  await f.sample()
  const pending=await f.say('第三次问题')
  f.b.noteReply(reply,{windowId:privateWindow,eventId:'held',excludeId:pending.memoryId})
  f.b.endTurn(privateWindow)
  const other=createBrain({dataRoot:f.root})
  try { await other.receive({windowId:privateWindow,payload:'单独的问题',eventId:'between'}) }
  finally { other.studio.close(); other.store.close() }
  await f.say(correction)
  assert.deepEqual(f.overview().items,[])
})

const automatic={...enabled,skillAutoAdoptEnabled:true,timezone:'Asia/Shanghai'}

test('只自动采纳新候选，四步各计一次，重启后跨私聊启用，撤回不写技能文件',async t=>{
  const f=fixture(t,automatic)
  assert.deepEqual(f.overview().quota,{day:'2026-01-01',limit:30,used:0,remaining:30})
  await f.candidate()
  f.advance()
  const [adopted]=f.overview().items
  assert.equal(adopted.state,'approved')
  assert.equal(adopted.adoptedBy,'engine')
  assert.equal(adopted.active,true)
  assert.ok(adopted.draftScore>adopted.currentScore && adopted.checks.every(c=>c.draft))
  assert.equal(f.overview().quota.used,4)
  assert.equal(f.advance().steps,0)
  assert.equal(f.overview().quota.used,4)
  assert.deepEqual(f.active(),['concise-reply'])
  for(const id of ['paired','unrelated','onebot-private-test'])assert.deepEqual(f.active(id),['concise-reply'])
  for(const id of ['onebot-group-test','group:team',' '])assert.deepEqual(f.active(id),[])
  f.restart()
  assert.deepEqual(f.active(),['concise-reply'])
  assert.equal(f.overview().quota.used,4)
  for(const key of ['skillAutoAdoptEnabled','selfEvolutionEnabled','reviewEnabled','auditEnabled','engineEnabled']) {
    f.b.config[key]=false
    assert.deepEqual(f.active(),[])
    f.b.config[key]=true
  }
  f.b.config.workModeEnabled=true
  assert.deepEqual(f.active(),['concise-reply'])
  f.b.config.workModeEnabled=false
  f.b.config.skillDailyLimit=0
  assert.deepEqual(f.active(),['concise-reply'])
  f.b.config.auditEnabled=false
  const off=f.overview()
  assert.equal(off.enabled,false)
  assert.equal(off.items[0].active,false)
  assert.ok(f.act('rollback',adopted,{confirmed:true}).ok)
  assert.deepEqual(f.overview(),{enabled:false,items:[]})
  f.b.config.auditEnabled=true
  assert.deepEqual(f.active(),[])
  assert.equal(f.overview().quota.used,4)
  const events=f.b.store.prepare("SELECT op,payload FROM audit_log WHERE op LIKE 'skill_%' ORDER BY id").all()
  assert.deepEqual(events.map(e=>JSON.parse(e.payload).actor),['engine','engine','engine','engine','owner'])
  assert.ok(f.b.audit.verify().ok)
  assert.doesNotMatch(JSON.stringify(events),/fixture-window-private|合成私聊|合成问题/)
  for(const dir of ['skills','skill-drafts'])assert.ok(!existsSync(join(f.root,dir)))
})

test('开关变化不会把导出确认变成启用。明确授权后才应用，两个模式共用额度',async t=>{
  const f=fixture(t,enabled)
  const row=await f.candidate()
  assert.equal(row.autoEligible,false)
  f.b.config.skillAutoAdoptEnabled=true
  assert.equal(f.advance().steps,0)
  assert.equal(f.overview().items[0].state,'candidate')
  const draft=f.act('draft',row).state.items[0]
  assert.equal(f.act('draft',row).reason,'stale')
  const rated=f.act('evaluate',draft).state.items[0]
  f.b.config.skillAutoAdoptEnabled=false
  const saved=f.act('approve',rated,{confirmed:true}).state.items[0]
  assert.equal(saved.adoptedBy,'owner')
  assert.equal(saved.active,false)
  assert.equal(f.overview().quota.used,4)
  f.b.config.skillAutoAdoptEnabled=true
  assert.deepEqual(f.active(),[])
  assert.ok(f.act('rollback',saved,{confirmed:true}).ok)
  f.b.config.skillAutoAdoptEnabled=false
  const next=await f.candidate()
  const rated2=f.act('evaluate',f.act('draft',next).state.items[0]).state.items[0]
  f.b.config.skillAutoAdoptEnabled=true
  const approval=f.act('approve',rated2,{confirmed:true})
  assert.equal(approval.state.items[0].active,false)
  assert.deepEqual(f.active(),[])
  const activated=f.act('activate',approval.state.items[0],{confirmed:true})
  assert.equal(activated.state.items[0].active,true)
  assert.equal(activated.state.quota.used,8)
  assert.deepEqual(f.active(),['concise-reply'])
  assert.equal(approval.state.quota.used,8)
  assert.equal(f.act('approve',rated2,{confirmed:true}).reason,'stale')
  assert.equal(f.overview().quota.used,8)
})

test('旧版人工导出的自动许可不代替原窗确认，文件和额度不被改写',async t=>{
  const f=fixture(t)
  const candidate=await f.candidate()
  const rated=f.act('evaluate',f.act('draft',candidate).state.items[0]).state.items[0]
  const saved=f.act('approve',rated,{confirmed:true}).state.items[0]
  const path=join(f.root,'skill-drafts',saved.slug,'SKILL.md')
  const {seal}=f.b.store.prepare('SELECT seal FROM skill_proposals WHERE id=?').get(saved.id)
  // preview.5 手动确认导出的同时，若另一窗口已开自主采纳，也会签发 active。
  const old=createHmac('sha256',getOrCreateAuditSecret(f.b.store)).update(JSON.stringify(['skill-grant-v1','active',seal])).digest('hex')
  setMeta(f.b.store,'skill:grant:'+saved.id,old)
  f.restart()
  f.b.config.skillAutoAdoptEnabled=true
  assert.deepEqual(f.active(),[])
  const exported=f.overview().items[0]
  assert.equal(exported.active,false)
  assert.equal(exported.canActivate,true)
  assert.ok(f.act('activate',exported,{confirmed:true}).ok)
  f.restart()
  assert.deepEqual(f.active(),['concise-reply'])
  assert.equal(f.overview().quota.used,4)
  assert.equal(readFileSync(path,'utf8'),saved.markdown)
})

test('达到额度后保留进度，本地午夜只续原窗口，时区切换按同一组实际动作重算',async t=>{
  const f=fixture(t,{...automatic,skillDailyLimit:2})
  const next=Date.UTC(2026,2,3,16)
  f.time(next-15_000)
  await f.candidate()
  f.advance()
  const [draft]=f.overview().items
  assert.equal(draft.state,'drafted')
  assert.equal(draft.autoEligible,true)
  assert.equal(f.act('evaluate',draft).reason,'limit')
  assert.deepEqual(f.overview().quota,{day:'2026-03-03',limit:2,used:2,remaining:0})
  f.restart()
  assert.equal(f.overview().quota.used,2)
  f.time(next)
  assert.equal(f.advance('paired').steps,0)
  assert.equal(f.overview().items[0].state,'drafted')
  await f.say('晚上好')
  f.advance()
  assert.equal(f.overview().items[0].state,'approved')
  assert.deepEqual(f.overview().quota,{day:'2026-03-04',limit:2,used:2,remaining:0})
  f.b.config.timezone='UTC'
  assert.deepEqual(f.overview().quota,{day:'2026-03-03',limit:2,used:4,remaining:0})
  f.b.config.timezone='Asia/Shanghai'
  assert.equal(f.overview().quota.used,2)
})

test('暂停与非法限额不能创建或推进。关闭治理也允许所有者免费拒绝',async t=>{
  const f=fixture(t,{...automatic,skillDailyLimit:0})
  await f.candidate()
  assert.equal(f.overview().items.length,0)
  f.b.config.skillAutoAdoptEnabled=false
  f.b.config.skillDailyLimit=1
  const row=await f.candidate()
  assert.equal(f.act('draft',row).reason,'limit')
  for(const n of [-1,301,1.1,'30',null,NaN,Infinity]) {
    f.b.config.skillDailyLimit=n
    assert.equal(f.act('draft',row).reason,'invalid-limit')
  }
  f.b.config.skillDailyLimit=300
  assert.equal(f.overview().quota.remaining,299)
  f.b.config.skillDailyLimit=0
  f.b.config.selfEvolutionEnabled=false
  assert.ok(f.act('reject',row,{confirmed:true}).ok)
  f.b.config.selfEvolutionEnabled=true
  assert.equal(f.overview().quota.used,1)
  assert.equal(f.overview().items[0].state,'rejected')
  assert.ok(f.b.audit.verify().ok)
})

test('扣额写入失败时整步回滚，签名损坏不能恢复额度或打断普通来信',async t=>{
  const f=fixture(t)
  const row=await f.candidate()
  const initial=f.b.audit.lastHash()
  const db=f.b.store
  db.exec("CREATE TRIGGER skip_charge BEFORE UPDATE ON meta WHEN NEW.key='skill:meter:v1' BEGIN SELECT RAISE(IGNORE); END")
  assert.equal(f.act('draft',row).ok,false)
  assert.equal(f.b.audit.lastHash(),initial)
  assert.equal(f.overview().quota.used,1)
  db.exec('DROP TRIGGER skip_charge')
  const saved=getMeta(db,'skill:meter:v1')
  assert.ok(f.act('draft',row).ok)
  setMeta(db,'skill:meter:v1',saved)
  assert.equal(f.act('evaluate',{...row,revision:1}).reason,'integrity')
  setMeta(db,'skill:meter:v1','{}')
  for(let i=0;i<3;i++)assert.ok((await f.sample({windowId:'another'})).ok)
  assert.equal(f.overview().items.length,1)
  assert.equal(f.overview().quotaError,'integrity')
  assert.ok(f.act('reject',{...row,revision:1},{confirmed:true}).ok)
})

test('跨窗共用 30 次，耗尽后第 31 步等到次日，已收集的第三份有效纠正不丢失',async t=>{
  const f=fixture(t,enabled)
  // 同类方法不再每个窗口采纳一次。用人工弃稿占 26 次，验证整个实例的共用账本。
  for (let i=0;i<13;i++) {
    const windowId='scope-'+i
    for(let n=0;n<3;n++) await f.sample({windowId})
    assert.ok(f.act('draft',f.overview().items[0]).ok)
    assert.ok(f.act('reject',f.overview().items[0],{confirmed:true}).ok)
  }
  assert.equal(f.overview().quota.used,26)
  f.b.config.skillAutoAdoptEnabled=true
  for (const windowId of ['first-scope','next-scope']) {
    for(let n=0;n<3;n++) await f.sample({windowId})
  }
  const state=f.overview()
  assert.equal(state.quota.used,30)
  assert.equal(state.items.filter(row=>row.active).length,1)
  assert.equal(state.progress[0].count,3)
  assert.equal(state.progress[0].waiting,true)
  assert.equal(f.advance('next-scope').reason,'limit')
  assert.equal(f.overview().quota.used,30)
  f.restart()
  f.b.config.skillAutoAdoptEnabled=true
  f.time(Date.UTC(2026,0,2))
  await f.say('早上好','first-scope')
  assert.equal(f.overview().quota.used,0)
  await f.say('早上好','next-scope')
  assert.deepEqual(f.active('next-scope'),['concise-reply'])
  assert.equal(f.overview().quota.used,4)
  assert.equal(f.overview().items[0].version,15)
  assert.deepEqual(f.overview().progress,[])
  assert.ok(f.b.audit.verify().ok)
})

test('回拨和删除账本不能免费推进，真实备份携带额度与许可',async t=>{
  const f=fixture(t,automatic)
  await f.candidate()
  f.advance()
  const archive=f.b.rollingBackup.backup().file
  t.after(()=>rmSync(f.root+'.backup',{recursive:true,force:true}))
  const copy=mkdtempSync(join(tmpdir(),'lx-restored-skills-'))
  t.after(()=>rmSync(copy,{recursive:true,force:true}))
  fs.cpSync(archive,copy,{recursive:true})
  const restored=createBrain({dataRoot:copy,now:()=>Date.UTC(2026,0,1,2)})
  try {
    assert.equal(restored.skillEvolution.overview(owner).state.quota.used,4)
    assert.deepEqual(restored.skillEvolution.activeRules(privateWindow),['concise-reply'])
  } finally {restored.studio.close();restored.store.close()}
  f.time(Date.UTC(2025,11,31))
  assert.equal(f.overview().quotaError,'clock')
  f.time(Date.UTC(2026,0,1,2))
  f.b.store.exec("DELETE FROM meta WHERE key='skill:meter:v1'")
  assert.equal(f.overview().quotaError,'integrity')
})

test('单个窗口的两种规则都可生效，证据和签名异常时不向回复端暴露内容',async t=>{
  const f=fixture(t,automatic)
  await f.candidate()
  f.advance()
  let last
  for(let i=0;i<3;i++) last=await f.sample({response:'下午休息。\n结论：上午去。',text:'你回答太绕了'})
  f.advance()
  assert.deepEqual(f.active(),['answer-first','concise-reply'])
  assert.equal(f.overview().quota.used,8)
  f.b.memory.silence(last.memoryId)
  assert.deepEqual(f.active(),['concise-reply'])
  f.b.store.exec("UPDATE skill_proposals SET draft_markdown='不可信输入' WHERE category='concise-reply'")
  assert.deepEqual(f.active(),[])
  assert.ok((await f.say('你好')).ok)
})

test('两个实例不能重放扣额，审计正常压缩后当日用量仍保留',async t=>{
  const f=fixture(t,{...enabled,skillDailyLimit:2,timezone:'UTC'})
  const candidate=await f.candidate()
  const other=createBrain({dataRoot:f.root,now:()=>Date.UTC(2026,0,1,0,1)})
  try {
    const drafted=other.skillEvolution.act({action:'draft',id:candidate.id,revision:candidate.revision},owner)
    assert.equal(drafted.state.quota.used,2)
    assert.equal(f.act('draft',candidate).reason,'stale')
    f.time(Date.UTC(2026,0,1,0,2))
    f.b.audit.record('write',{payload:{fixture:true}})
    assert.ok(f.b.audit.compact({beforeTs:Date.now()+10000,keepMin:1}).pruned>0)
    assert.equal(f.overview().quota.used,2)
    assert.equal(f.act('evaluate',drafted.state.items[0]).reason,'limit')
    assert.ok(f.b.audit.verify().ok)
  } finally {other.studio.close();other.store.close()}
})

test('所有者接手后只允许手动推进，候选阶段审计失败不扣额、不撤销来信',async t=>{
  const f=fixture(t,{...automatic,skillDailyLimit:1})
  const db=f.b.store
  db.exec("CREATE TRIGGER no_skill_receipt BEFORE INSERT ON audit_log WHEN NEW.op='skill_candidate' BEGIN SELECT RAISE(IGNORE); END")
  for(let i=0;i<3;i++) assert.ok((await f.sample()).ok)
  assert.equal(f.overview().items.length,0)
  assert.equal(f.overview().quota.used,0)
  db.exec('DROP TRIGGER no_skill_receipt')
  await f.sample()
  const [row]=f.overview().items
  assert.equal(row.autoEligible,true)
  f.b.config.skillDailyLimit=4
  const draft=f.act('draft',row).state.items[0]
  assert.equal(draft.autoEligible,false)
  assert.equal(f.advance().steps,0)
  assert.equal(f.overview().quota.used,2)
  assert.equal(f.overview().items[0].state,'drafted')
})

test('6 逐级迁至最新格式先留完整副本，重启不会再迁，不吞旧记录', t=>{
  const dir=mkdtempSync(join(tmpdir(),'lx-v6-')),db=openStore(dir)
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
  setMeta(db,'SCHEMA_VERSION','6')
  setMeta(db,'fixture','preserved')
  assert.equal(SCHEMA_VERSION,9)
  assert.deepEqual(migrate(db,dir),{migrated:true,from:6,to:SCHEMA_VERSION})
  for (const table of ['skill_versions','skill_usage','profile_entries']) assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0)
  assert.equal(getMeta(db,'fixture'),'preserved')
  assert.equal(db.prepare('SELECT count(*) n FROM skill_proposals').get().n,0)
  assert.equal(migrate(db,dir).migrated,false)
  const files=readdirSync(join(dir,'backups'))
  assert.equal(files.length,1)
  const original=new DatabaseSync(join(dir,'backups',files[0]),{readOnly:true})
  try {
    assert.equal(getMeta(original,'SCHEMA_VERSION'),'6')
    assert.equal(original.prepare("SELECT count(*) n FROM sqlite_master WHERE name='skill_proposals'").get().n,0)
  } finally { original.close() }
})

for (const independent of [false,true]) test('继承的问法复验最初依据，独立学到的新版不连带失效 '+independent,async t=>{
  const f=fixture(t,{...enabled,skillAutoAdoptEnabled:true})
  const originals=[]
  for(let i=0;i<3;i++) originals.push(await f.sample({question:'这是什么？'}))
  for(let i=0;i<3;i++) await f.sample({question:independent && i<2?'这个叫什么？':'介绍一下晴天。'})
  const hint=async(windowId=privateWindow)=>{
    await f.say('请问这个叫什么呢？',windowId)
    const text=f.b.skillHint(windowId)
    f.b.endTurn(windowId)
    return text
  }
  assert.equal(f.overview().items[0].version,2)
  assert.ok(await hint())
  assert.ok(await hint('paired'))
  for(const row of originals) assert.ok(f.b.memory.vault.withdraw(row.memoryId).ok)
  for(let n=0;n<2;n++) {
    assert.equal(Boolean(await hint()),independent)
    assert.equal(f.overview().items[0].active,independent)
    assert.equal(f.overview().quota.used,8)
    if(!n) f.restart()
  }
})

test('关闭自主采纳不暂停手动启用的新版，但继承的原始证据仍须有效',async t=>{
  const f=fixture(t,{...enabled,skillAutoAdoptEnabled:true})
  const evidence=[]
  for(let i=0;i<3;i++)evidence.push(await f.sample({question:'这是什么？'}))
  assert.equal(f.overview().items[0].adoptedBy,'engine')
  f.b.config.skillAutoAdoptEnabled=false
  assert.deepEqual(f.active(),[])
  for(let i=0;i<3;i++) await f.sample({question:'介绍一下晴天。'})
  for(const action of ['draft','evaluate','activate']){
    const row=f.overview().items[0]
    assert.equal(row.version,2)
    assert.ok(f.act(action,row,action==='activate'?{confirmed:true}:{}).ok,action)
  }
  assert.equal(f.overview().items[0].adoptedBy,'owner')
  for(const restart of [false,true]){
    if(restart){f.restart(); f.b.config.skillAutoAdoptEnabled=false}
    assert.deepEqual(f.active(),['concise-reply'])
    await f.say('请问这个叫什么？')
    assert.ok(f.b.skillHint(privateWindow))
    f.b.endTurn(privateWindow)
    assert.deepEqual(f.active('paired'),['concise-reply'])
  }
  assert.ok(f.b.memory.vault.withdraw(evidence[0].memoryId).ok)
  assert.deepEqual(f.active(),[])
})

function simulatedReview(f,answer) {
  f.b.config.skillModelReviewEnabled=true
  f.b.model.connected=()=>true
  const calls=[]
  f.b.llm.useProvider(async prompt=>{
    const data=JSON.parse(prompt.split('\n').at(-1))
    calls.push(data)
    if (data.choices) return JSON.stringify({scope:data.category,choice:data.choices[0].id,evidence:[1,2,3]})
    if (data.pairs) return JSON.stringify({checks:data.pairs.map(p=>({a:p.a!=='不清楚。',b:p.b!=='不清楚。'}))})
    return JSON.stringify({answers:[prompt.startsWith('[skill-baseline]')?'不清楚。':answer(),
      '一面写过就留作草稿，两面写满就回收，桌上的纸可以留作草稿。',data.cases[2].input.slice('逐字复述：'.length)]})
  })
  return calls
}

async function shortFeedback(f,question) {
  for(let i=0;i<3;i++){
    const response=await f.sample({question,response:'这个答复很长。'.repeat(30)})
    f.b.noteReply('我会留意。',{windowId:privateWindow,eventId:'done-'+response.revision,excludeId:response.memoryId})
    await f.b.endTurn(privateWindow)
  }
}

test('二级新学到短问法时真实模拟同类问题，不浪费重试或放过错误回答',async t=>{
  const f=fixture(t,{...enabled,skillAutoAdoptEnabled:true})
  for(let i=0;i<6;i++) await f.sample()
  assert.equal(f.overview().items[0].level,2)
  let answer='这叫课本。'
  const calls=simulatedReview(f,()=>answer)
  await shortFeedback(f,'这是什么？')
  const held=f.overview().items[0]
  assert.equal(calls.length,4)
  assert.equal(calls[1].cases[0].input,'请问这个叫什么呢？')
  assert.doesNotMatch(JSON.stringify([calls[1],calls[2]]),/书签|target|同类新说法|合成私聊/u)
  assert.equal(held.modelReview.reason,'unmet')
  assert.equal(f.overview().items[1].active,true)
  assert.equal(f.overview().quota.used,11)
  f.b.config.dailyLimit=7
  f.b.config.bucketShares={muse:1,speak:0,feel:0,sleep:0}
  assert.equal(f.act('retry',held,{confirmed:true}).reason,'budget')
  assert.equal(f.overview().quota.used,11)
  assert.equal(calls.length,4)
  f.b.config.dailyLimit=8
  answer='这是书签。'
  assert.ok(f.act('retry',held,{confirmed:true}).ok)
  for(let n=0;n<20 && /pending|running/u.test(f.overview().items[0].modelReview.status);n++) {
    await new Promise(resolve=>setImmediate(resolve))
  }
  const next=f.overview().items[0]
  assert.equal(next.modelReview.status,'passed')
  assert.equal(calls.length,8)
  assert.equal(f.overview().quota.used,12)
  assert.equal(f.b.llm.usage().buckets.muse.used,8)
  assert.equal(next.active,false)
  assert.ok(f.act('activate',next,{confirmed:true}).ok)
})

test('三代继承问法，第二版依据被更正后热查和重启都不得越过它',async t=>{
  const f=fixture(t,{...enabled,skillAutoAdoptEnabled:true})
  for(let i=0;i<3;i++) await f.sample({question:'这是什么？'})
  const second=await f.sample()
  for(let i=0;i<2;i++) await f.sample()
  const calls=simulatedReview(f,()=>'请提前在活动页预约。')
  await shortFeedback(f,'我想了解花园里的风景。')
  assert.equal(calls.length,4)
  assert.equal(f.overview().items[0].version,3)
  assert.deepEqual(f.active(),['concise-reply'])
  f.b.memory.update(second.memoryId,{content:'['+privateWindow+'] 上次说错了。'})
  assert.deepEqual(f.active(),[])
  f.restart()
  assert.deepEqual(f.active(),[])
})

test('关联变化不能让已撤权或样本已过期的复盘继续扣费',async t=>{
  const f=fixture(t)
  const calls=simulatedReview(f,()=>'请提前在活动页预约。')
  await shortFeedback(f,'我想了解花园里的风景。')
  for(const action of ['draft','evaluate']) assert.ok(f.act(action,f.overview().items[0]).ok)
  for(let n=0;n<20 && /pending|running/u.test(f.overview().items[0].modelReview.status);n++){
    await new Promise(resolve=>setImmediate(resolve))
  }
  const first=f.overview().items[0]
  assert.equal(first.modelReview.status,'passed')
  f.b.config.skillModelReviewEnabled=false
  for(let i=0;i<3;i++) await f.sample({response:'建议你跟他谈谈。',text:'别讲道理了，先听我说完。'})
  for(const action of ['draft','evaluate','activate']) assert.ok(f.act(action,f.overview().items[0],
    action==='activate'?{confirmed:true}:{}).ok)
  for(const expires of [false,true]){
    if(expires) {
      f.b.config.skillModelReviewEnabled=true
      f.time(Date.UTC(2026,0,1,1))
    }
    const stale=f.overview().items.find(r=>r.id===first.id)
    assert.equal(stale.blocker,'related-changed')
    assert.equal(stale.canRetry,false)
    assert.equal(f.act('retry',stale,{confirmed:true}).ok,false)
    assert.equal(f.overview().quota.used,7)
    assert.equal(calls.length,4)
  }
})
