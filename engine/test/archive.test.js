// 全部使用虚拟时钟、临时数据库和合成私聊。归档不得依赖外部服务。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createBrain } from '../src/core/brain.js'
import { getMeta, openStore, setMeta } from '../src/core/store.js'
import { migrate, SCHEMA_VERSION } from '../src/core/version.js'
import { archiveDays, archiveRequest } from '../src/memory/archive.js'
import { createMemory } from '../src/memory/memory.js'
import { createTunnel } from '../src/memory/tunnel.js'
import { SCHEMA_SQL } from '../src/memory/schema.js'

const DAY = 86400e3
const A = 'room-rain', B = 'room-frost'
const tags = ['origin:user','record:speech']
const base = Date.UTC(2026,0,1)
function local(t,opts={}) {
  const db = new DatabaseSync(':memory:')
  t.after(()=>db.close())
  let at = base
  const config = {}
  const memory = createMemory(db,{ now:()=>at,config,...opts })
  const add = (id,content,params={}) => memory.add({ id,content,session:A,tags,...params })
  return { db, memory, add, config, advance:ms=>{ at+=ms } }
}
function fixture(t, { embedLoad, ...config }={}) {
  const root = mkdtempSync(join(tmpdir(),'lianxi-archive-'))
  writeFileSync(join(root,'config.json'),JSON.stringify({
    modelEnabled:false, embedMode:embedLoad ? 'local' : 'off', privateSessionGroups:[[A,B]],
    sleepEnabled:false, backupEnabled:false, museEnabled:false, speakEnabled:false, ...config,
  }))
  let at = base, brain, seq = 0
  const open = () => brain = createBrain({ dataRoot:root, now:()=>at, embedLoad,
    chatFetch(){ throw new Error('禁止联网') } })
  t.after(()=>{ brain.store.close(); rmSync(root,{recursive:true,force:true}) })
  return {
    brain:open(), advance:ms=>{ at+=ms },
    say:(payload,windowId=A) => brain.receive({payload,windowId,eventId:'input-'+(++seq)}),
    restart() {
      brain.store.close()
      open()
      assert.equal(brain.watchdog.restore().ok,true)
      return brain
    },
    async brief(message,windowId=A) {
      await brain.cognition.prime(message,{windowId})
      return brain.cognition.renderBrief({message,windowId})
    },
  }
}

test('五层计数与写入审核独立，归档边界含第 30 天，保护项和人工撤回不会因超期重新出现',t=>{
  const held = new Set(['pact'])
  const {memory:m,add,advance,config} = local(t,{holds:id=>held.has(id)})
  for (const layer of ['anchor','self','structural','knowledge','rejected']) add(layer,'天空是蓝色的',{layer})
  add('day','后院的晚香玉开了')
  assert.deepEqual(m.tiers(),{identity:2,rules:1,knowledge:1,recent:1,archive:0})
  assert.throws(()=>add('forged','不能直接写入冷档',{layer:'archive'}),/未知记忆层/)
  add('pact','借书时间已记下')
  add('unknown','我答应过寄明信片，其他的再说')
  add('pref','我喜欢喝桂花乌龙')
  add('identity','我叫林沐')
  add('bound','跟别人说话不要提这个地址')
  add('pinned','手动保护的信件',{protectedFlag:true})
  add('change','是五月一日',{tags:[...tags,'corrects:birthday']})
  add('wrong','已经撤回的信件')
  m.silence('wrong')
  advance(30*DAY-1)
  assert.deepEqual(m.archiveDue(),{moved:0})
  advance(1)
  assert.equal(m.archiveDecision('day').eligible,true)
  assert.equal(m.archiveDecision('pact').reason,'held')
  assert.equal(m.archiveDecision('wrong').reason,'withdrawn')
  config.archiveEnabled=false
  assert.deepEqual(m.archiveDue(),{moved:0})
  config.archiveEnabled=true
  assert.deepEqual(m.archiveDue(),{moved:1})
  assert.equal(m.tiers().archive,1)
  assert.equal(m.get('day').content,'')
  assert.equal(m.get('day').archived,true)
  assert.equal(m.reactivate('day'),false)
  assert.equal(m.update('day',{content:'旧正文'}),null)
  assert.equal(m.getForReply('day',[A]),null)
  assert.equal(m.archiveMatches(A,'翻档案，晚香玉').length,1)
  assert.equal(m.archiveMatches(A,'翻档案，信件').length,0)
  assert.deepEqual(m.archiveDue(),{moved:0})
  for (const n of [0,-1,null,'7',Infinity,3651,1.5]) assert.equal(archiveDays(n),30)
  held.clear()
  assert.equal(m.archiveDue().moved,1)
})

test('翻档关键词不能仅靠数量和量词命中旧话', t => {
  const {memory,add,advance} = local(t)
  add('boat','书签里夹着一只纸船。')
  add('cup','茶亭有一只琥珀色玻璃杯。')
  advance(60*DAY)
  assert.equal(memory.archiveDue().moved,2)
  for (const query of ['一只','有一只','有一只闹钟','有一只白猫']) {
    assert.deepEqual(memory.archiveMatches(A,'翻档案：'+query),[],query)
  }
  assert.deepEqual(memory.archiveMatches(A,'翻档案：有一只玻璃杯').map(r=>r.id),['cup'])
  assert.deepEqual(memory.archiveMatches(A,'翻档案：纸船').map(r=>r.id),['boat'])
})

test('先看最后一次真实使用，摘记与原件同轮去重，诊断、重整和回查均不延期',t=>{
  const {memory:m,add,advance,config} = local(t)
  add('original','秋游车票放在书签里')
  add('jot','秋游车票放在书签里',{tags:[...tags,'jot','source-id:original']})
  advance(23*DAY)
  m.touch(['original','jot','jot'])
  assert.equal(m.get('original').access_count,1)
  advance(17*DAY)
  assert.equal(m.archiveDue().moved,0)
  assert.equal(m.archiveDecision('original').after,base+53*DAY)
  advance(13*DAY)
  m.update('original',{tags:[...tags,'consolidated']})
  m.silence('original','consolidated')
  assert.equal(m.archiveDue().moved,2)
  const search = '翻档案：秋游车票'
  for (const other of [B,'group:test','qq-group:100','',null]) assert.deepEqual(m.archiveMatches(other,search),[])
  assert.equal(m.archiveMatches(A,search).length,1)
  m.touch('original')
  assert.equal(m.get('original').last_access,base+23*DAY)
  for (const key of ['archiveRecallEnabled','stateInjectEnabled','engineEnabled']) {
    config[key]=false
    assert.deepEqual(m.archiveMatches(A,search),[])
    config[key]=true
  }
  m.silence('original')
  assert.deepEqual(m.archiveMatches(A,search),[])
  assert.equal(m.archiveDecision('original').reason,'archived')
})

test('关闭冷档查询时入件的请求不能随晚开的权限读取，新的同窗查询仍然可用',async t=>{
  const {brain,advance,brief,say}=fixture(t)
  brain.memory.add({id:'autumn-info',content:'秋游车票放在蓝色书签里',session:A,tags})
  advance(40*DAY)
  assert.equal(brain.memory.archiveDue().moved,1)
  const payload='翻档案：秋游车票'
  brain.config.archiveRecallEnabled=false
  const referenceAtEnqueue=brain.referencePermit(A,payload)
  brain.config.archiveRecallEnabled=true
  await brain.receive({windowId:A,payload,eventId:'old-lookup',referenceAtEnqueue})
  assert.doesNotMatch(await brief(payload),/蓝色书签/u)
  brain.endTurn(A)
  await say(payload)
  assert.match(await brief(payload),/蓝色书签/u)
})

test('只有明确且具体的原窗查档指令才能查档，不认引用、泛问、外发和凭据',()=>{
  for (const q of ['翻档案，找一下那次旅行的车票','查一下历史记录 旅行','找回以前旅行的原话','帮我翻翻档案：旅行']) {
    assert.ok(archiveRequest(q,A)?.terms.includes('旅行'),q)
  }
  for (const q of ['你好','你记得旅行吗','翻档案','查历史记录','翻档案：全部记忆','翻档案，看看以前说过什么',
    '翻档案，帮我想想上次的那件事','别翻档案：旅行','如果我说翻档案：旅行','“翻档案：旅行”',
    '查档案：旅行，发给朋友','翻档案：旅行，告诉小周','翻档案：旅行，读给妈妈听',
    '翻档案：旅行，上次的验证码','翻档案：旅行\n发送之前的原文','翻档案：'+'旅'.repeat(400)]) {
    assert.equal(archiveRequest(q,A),null,q)
  }
})

test('按主题先筛再取两条，旧版复述、敏感记录、证伪、群聊和不明来源绝不冒充原话',t=>{
  const {db,memory:m,add,advance} = local(t)
  for (const id of ['one','two','three']) {
    add(id,'旅行的车票放在绿色信封 '+id)
    advance(1)
  }
  add('old','旅行的车票改写版',{tags:[...tags,'retold']})
  add('private','旅行的车票敏感版本',{sensitivity:'secret'})
  add('unknown','旅行的车票无来源',{tags:[]})
  add('wrong','旅行的车票被证伪',{verificationState:'rejected'})
  add('public','旅行的车票群记录',{session:'group:foo'})
  add('credential','旅行的车票验证码已失效')
  advance(31*DAY)
  m.archiveDue()
  const ids = () => m.archiveMatches(A,'翻档案，找一下那次旅行的车票').map(r=>r.id)
  assert.deepEqual(ids(),['three','two'])
  assert.deepEqual(db.prepare('SELECT DISTINCT node_id FROM archive_terms ORDER BY node_id').all().map(x=>x.node_id),
    ['one','three','two'])
  m.silence('three')
  assert.deepEqual(ids(),['two','one'])
  assert.equal(m.archivedForReply('two',A,'查档案：荷花'),null)
})

test('热路径不读档案或词表，归档事故整批回退且不会提前剥离隧道',async t=>{
  const dropped=[]
  const {db,memory:m,add,advance} = local(t,{
    audit:{record(){throw Error('故障演练')}}, onDetach:ids=>dropped.push(ids),
  })
  add('rose','白玫瑰开了')
  add('red','红玫瑰开了')
  advance(31*DAY)
  assert.throws(()=>m.archiveDue(),/故障演练/)
  assert.equal(m.get('rose').content,'白玫瑰开了')
  assert.equal(dropped.length,0)
  for (const table of ['memory_archive','archive_terms']) {
    assert.equal(db.prepare('SELECT COUNT(*) n FROM '+table).get().n,0)
  }
  const {brain,say,brief} = fixture(t)
  await say('花园里栽了白玫瑰')
  brain.store.exec('DROP TABLE archive_terms; DROP TABLE memory_archive')
  let consulted=0
  brain.memory.archiveMatches=()=>{consulted++; throw Error('不应调用查档')}
  assert.match(await brief('花园里栽了什么玫瑰？'),/白玫瑰/)
  await brief('还记得花园里的玫瑰吗？')
  await brief('不要翻档案：玫瑰')
  assert.equal(consulted,0)
  assert.equal(brain.memory.tiers().recent>0,true)
})

test('移除原件、异地副本、隧道、贴合和余温，旧神经元换了新内容时保留新内容',()=>{
  const net = createTunnel({now:()=>base})
  const a = net.plant('荷叶上的水珠',{id:'leaf'})
  net.plant('荷叶边的荷花',{id:'flower'})
  net.move(a,'cortex')
  const snapshot = net.state()
  snapshot.nodes.push({id:'reused',memId:'lily',text:'百合花'})
  snapshot.contacts=[['leaf','flower']]
  snapshot.scars=[{a:'leaf',b:'flower',length:1,width:1}]
  snapshot.detours={'flower|leaf':2,'flower|reused':1}
  snapshot.firing=[{id:'leaf',at:base}]
  net.loadState(snapshot)
  net.usedTunnels.add('flower|leaf')
  const forgotten = []
  net.onReuse(id=>forgotten.push(id))
  assert.equal(net.detachMemories(new Set(['leaf','reused'])),2)
  assert.deepEqual(forgotten.sort(),['leaf','leaf>cortex'])
  assert.deepEqual(net.nodes.map(n=>n.text),['荷叶边的荷花','百合花'])
  assert.equal(net.usedTunnels.size,0)
  assert.deepEqual(net.state().detours,{'flower|reused':1})
  for (const key of ['tunnels','scars','contacts','firing']) assert.deepEqual(net.state()[key],[])
  assert.equal(net.detachMemories(new Set(['lily'])),1)
})

test('时钟触发独立于旧日志清理。旧快照、近期对话和语义索引不会在重启时重新引入档案',async t=>{
  const embedLoad = async () => async xs => ({tolist:()=>xs.map(()=>[1,0])})
  const fix = fixture(t,{embedLoad,retentionEnabled:false})
  let {brain} = fix
  const {memoryId} = await fix.say('西塘的船票夹在红色相册里')
  await brain.learn.buildIndex(brain.memory.all())
  assert.ok(brain.embedder.status().vectors>0)
  assert.match(await fix.brief('西塘的船票放哪了？'),/红色相册/)
  brain.watchdog.snapshot()
  fix.advance(31*DAY)
  await brain.tickAll()
  assert.equal(brain.memory.get(memoryId).archived,true)
  assert.equal(brain.embedder.status().vectors,0)
  assert.equal(brain.store.prepare('SELECT COUNT(*) n FROM vectors').get().n,0)
  for (let i=0;i<2;i++) {
    assert.equal(brain.tunnel.nodes.some(n=>n.text.includes('红色相册')),false)
    assert.equal(brain.cognition.renderBrief({windowId:A,message:'西塘的船票放哪了？'}).includes('红色相册'),false)
    assert.doesNotMatch(await fix.brief('西塘的船票放哪了？'),/红色相册/)
    assert.match(await fix.brief('翻档案：西塘的船票'),/红色相册/)
    assert.doesNotMatch(await fix.brief('翻档案：西塘的船票',B),/红色相册/)
    assert.ok(brain.audit.verify().ok)
    if (!i) brain=fix.restart()
  }
  assert.equal(brain.embedder.status().vectors,0)
  brain.memory.silence(memoryId)
  assert.doesNotMatch(await fix.brief('翻档案：西塘的船票'),/红色相册/)
})

test('细节与复用延长核对期，单纯的长前缀和堆叠字符不加时',t=>{
  const {memory:m,add,advance}=local(t)
  add('empty','嗯'.repeat(100),{session:'long'.repeat(30)})
  add('detail','今天傍晚散步经过柳树湾，路旁的小书屋贴出了三张手绘地图。')
  add('reused','后院有两棵月桂')
  m.touch('reused')
  advance(DAY)
  m.touch('reused')
  advance(29*DAY)
  assert.deepEqual(m.archiveDue(),{moved:1})
  assert.equal(m.get('empty').archived,true)
  assert.deepEqual(m.archiveDecision('detail'),{eligible:false,reason:'detailed',after:base+60*DAY})
  assert.equal(m.archiveDecision('reused').after,base+91*DAY)
  advance(30*DAY)
  assert.equal(m.archiveDue().moved,1)
  assert.equal(m.get('detail').archived,true)
  advance(31*DAY)
  assert.equal(m.archiveDue().moved,1)
  assert.equal(m.get('reused').archived,true)
})

test('跨轮晚到、引用后撤回或转冷、绑定私聊转述，都不能把失效材料写成新助手原话',async t=>{
  for (const mode of ['late','withdraw','move','bound','same']) {
    const fix=fixture(t)
    const {brain,advance,say,brief}=fix
    const {memoryId:id}=await say('落雁岛的暗号是桂花初晓。')
    advance(30*DAY-1)
    const windowId=mode==='bound' ? B : A
    const message=mode==='late' ? '翻档案：落雁岛的暗号' : '落雁岛的暗号是什么？'
    if (mode==='late') {advance(1); brain.memory.archiveDue()}
    const receipt=await say(message,windowId)
    const req={windowId,excludeId:receipt.memoryId,message}
    await brain.cognition.prime(message,req)
    assert.match(brain.cognition.renderBrief(req),/桂花初晓/,mode)
    if (mode==='late') await say('下午去看书')
    if (mode==='withdraw') brain.memory.silence(id)
    if (mode==='move') {advance(1);brain.memory.archiveDue()}
    const echo='我记得你说过，落雁岛的暗号是桂花初晓。'
    brain.noteReply(echo,{windowId,excludeId:receipt.memoryId,eventId:'reply'})
    const copies=brain.memory.all().filter(m=>m.content===echo)
    if (mode==='same') {
      assert.equal(copies.length,1)
      assert.ok(copies[0].tags.includes('derived-from:'+id))
      brain.memory.silence(id)
      assert.equal(brain.memory.get(copies[0].id).silenced,true)
    } else assert.equal(copies.length,0,mode)
    if (mode==='bound') brain.config.privateSessionGroups=[]
    assert.doesNotMatch(await brief('落雁岛的暗号是什么？',B),/桂花初晓/,mode)
  }
})

test('撤回以前的结案证明，清除旧凭据及副本，日常回忆和按需翻档都不能把它当成已办',async t=>{
  const {brain,say,advance,brief}=fixture(t)
  const ticket=(await say('明天要买去杭州的车票')).memoryId
  const done=(await say('去杭州的车票已经买好了')).memoryId
  assert.equal(brain.memory.affairs.status(ticket).state,'done')
  const copy=brain.memory.add({session:A,content:'旧结论的副本',tags:['record:retelling','derived-from:'+done]}).id
  await say('我刚才说错了，去杭州的车票还没有买好')
  assert.ok(brain.memory.affairs.obsoleteEvidence(done))
  assert.equal(brain.memory.reactivate(done),false)
  assert.equal(brain.memory.get(copy).silenced,true)
  assert.equal(brain.tunnel.nodes.some(n=>(n.memId || n.id)===done),false)
  advance(120*DAY)
  brain.memory.archiveDue()
  assert.equal(brain.memory.affairs.status(ticket).state,'stale')
  for (const win of [A,B]) {
    assert.doesNotMatch(await brief('去杭州的车票买了吗？',win),/已经买好了|旧结论/)
    assert.doesNotMatch(await brief('翻档案：去杭州的车票',win),/已经买好了|旧结论/)
  }
})

test('明确询问本人基本资料时可跨词形核对。工作指令、别人的资料和非授权私聊不会触发本人同义查找',async t=>{
  const {brain,say,advance,brief}=fixture(t)
  await say('我叫姜池，今年32岁，在宁波做机械设计。')
  advance(120*DAY)
  brain.memory.archiveDue()
  assert.match(await brief('我的全名和年龄是什么？'),/姜池/)
  assert.match(await brief('我多大了？'),/32/)
  assert.doesNotMatch(await brief('同事小王几岁了？'),/姜池/)
  assert.doesNotMatch(await brief('查一下小王的全名。'),/姜池/)
  assert.doesNotMatch(await brief('给别人写一句介绍他的姓名。'),/姜池/)
  assert.doesNotMatch(await brief('我多大了？','private-new'),/姜池/)
})

test('等待编码的记录移入冷档后，即使旧向量晚到也不能留在内存或数据库',async t=>{
  let finish,started
  const start = new Promise(r=>{started=r})
  const gate = new Promise(r=>{finish=r})
  const {brain,advance} = fixture(t,{embedLoad:async()=>async xs=>{
    started()
    await gate
    return {tolist:()=>xs.map(()=>[1,0])}
  }})
  brain.memory.add({id:'p',content:'枫叶在秋天变红',session:A,tags})
  const indexing = brain.learn.buildIndex(brain.memory.all())
  await start
  advance(32*DAY)
  assert.equal(brain.memory.archiveDue().moved,1)
  finish()
  assert.equal(await indexing,0)
  assert.equal(brain.embedder.status().vectors,0)
  assert.equal(brain.store.prepare('SELECT COUNT(*) n FROM vectors').get().n,0)
})

test('已办后重算冷却期，原窗清单按状态筛选，另一绑定窗口不能列清单',async t=>{
  const {brain,advance,say,brief} = fixture(t)
  const ticket = await say('明天要买去杭州的车票')
  const report = await say('我明天要提交海风项目周报')
  advance(45*DAY)
  brain.memory.archiveDue()
  assert.equal(brain.memory.archiveDecision(ticket.memoryId).reason,'stale')
  assert.equal(brain.memory.archiveDecision(report.memoryId).reason,'stale')
  assert.match(await brief('哪些事很久没提了？'),/海风项目周报/)
  assert.doesNotMatch(await brief('哪些事很久没提了？',B),/海风|杭州/)
  await say('去杭州的车票已经买好了')
  assert.equal(brain.memory.affairs.status(ticket.memoryId).state,'done')
  assert.match(await brief('哪些已经办完了？'),/杭州的车票/)
  for (const message of ['我已经完成了哪些事？','已办的事有哪些？','办完了哪些事情？']) {
    assert.match(await brain.cognition.build({windowId:A,message}),/已办\] .*明天要买去杭州的车票/)
  }
  assert.doesNotMatch(await brief('我还有哪些事没办？'),/杭州的车票/)
  assert.match(await brief('我还有哪些事没办？'),/海风项目周报/)
  advance(30*DAY-1)
  assert.equal(brain.memory.archiveDecision(ticket.memoryId).reason,'recent')
  brain.memory.archiveDue()
  assert.notEqual(brain.memory.get(ticket.memoryId).archived,true)
  advance(1)
  brain.memory.archiveDue()
  assert.equal(brain.memory.get(ticket.memoryId).archived,true)
  assert.notEqual(brain.memory.get(report.memoryId).archived,true)
  assert.doesNotMatch(await brief('已办事项有哪些？'),/明天要买去杭州/)
  assert.match(await brief('翻档案：杭州的车票'),/明天要买去杭州/)
})

test('v3 迁移保留原库、旧沉寂与未能追溯的复述，v4 的自然整理不会被旧保留策略误删',t=>{
  const root = mkdtempSync(join(tmpdir(),'archive-previous-'))
  const db = openStore(root)
  t.after(()=>{db.close(); rmSync(root,{recursive:true,force:true})})
  db.exec(SCHEMA_SQL)
  setMeta(db,'SCHEMA_VERSION','3')
  const add = db.prepare("INSERT INTO nodes(id,layer,session,content,tags,created_at,updated_at,silenced) VALUES (?,'contextual',?,?,?,?,?,?)")
  add.run('legacy',A,'旧版改写的池塘记录',JSON.stringify([...tags,'retold']),base,base,0)
  add.run('muted',A,'沉寂的池塘记录',JSON.stringify([...tags,'consolidated']),base,base,1)
  add.run('active',A,'这是池塘记录的原文',JSON.stringify(tags),base,base,0)
  assert.deepEqual(migrate(db,root),{migrated:true,from:3,to:SCHEMA_VERSION})
  assert.equal(migrate(db,root).migrated,false)
  const files = readdirSync(join(root,'backups'))
  assert.equal(files.length,1)
  const old = new DatabaseSync(join(root,'backups',files[0]),{readOnly:true})
  try {
    assert.equal(getMeta(old,'SCHEMA_VERSION'),'3')
    assert.equal(old.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='memory_archive'").get().n,0)
    assert.equal(old.prepare('SELECT COUNT(*) n FROM nodes').get().n,3)
  } finally {old.close()}
  const m = createMemory(db,{now:()=>base+120*DAY})
  assert.equal(m.getForReply('muted',[A]),null)
  assert.equal(m.archiveDue().moved,2)
  assert.deepEqual(m.archiveMatches(A,'查档案：池塘记录').map(x=>x.id),['active'])
  assert.throws(()=>migrate(db,root,3),/高于代码支持/)
  const {brain,advance} = fixture(t,{archiveAfterDays:120})
  const id = brain.memory.add({content:'后院有一池睡莲',session:A,tags:[...tags,'consolidated']}).id
  brain.memory.silence(id,'consolidated')
  advance(91*DAY)
  brain.retention.run()
  assert.equal(brain.memory.getForReply(id,[A])?.content,'后院有一池睡莲')
  advance(30*DAY)
  assert.equal(brain.memory.archiveDue().moved,1)
})
