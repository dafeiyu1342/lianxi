// 只使用独立 SQLite、合成语句与模拟回执。不会联系外部服务或真实账号。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { spawnSync } from 'node:child_process'
import { createBrain } from '../src/core/brain.js'
import { createMemory } from '../src/memory/memory.js'
import { SCHEMA_SQL } from '../src/memory/schema.js'
import { AFFAIR_LABELS, ensureAffairsSchema } from '../src/memory/affairs.js'

const DAY = 86400_000
const T = Date.UTC(2026, 2, 1)
const user = ['origin:user','record:speech']
const promise = ['origin:self','record:speech','jot']
const work = ['origin:self','record:work','jot']

function fixture(t, config = {}) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let time = T
  const now = () => time
  const memory = createMemory(db, { now, config })
  const { affairs } = memory
  let sequence = 0
  function add(text, {session='A', tags=user, ...options} = {}) {
    const m = memory.add({
      id:'source-' + ++sequence, content:tags.includes('jot') ? text : '[' + session + '] ' + text,
      session, createdAt:now(), tags, ...options,
    })
    affairs.observe(m)
    return m.id
  }
  return { db, memory, affairs, add, now, advance:days => { time += days * DAY } }
}

test('车票的提及、否定和问句不替人结案，完整主题确认可办完、重开、取消', t => {
  const { affairs, add, advance, now } = fixture(t)
  const id = add('明天要买去杭州的车票')
  const status = () => affairs.status(id)
  assert.equal(status().state,'open')
  assert.equal(status().createdAt,T)
  assert.ok(affairs.holds(id))
  advance(3)
  const asked = add('去杭州的车票买好了吗？')
  assert.equal(status().state,'open')
  assert.equal(status().lastMentionAt,now())
  assert.equal(status().lastMentionId,asked)
  advance(1)
  const denied = add('去杭州的车票暂时还没买好')
  assert.equal(status().state,'open')
  assert.equal(status().lastMentionId,denied)
  const done = add('去杭州的车票已经买好了')
  assert.equal(status().state,'done')
  assert.equal(status().closedAt,now())
  assert.equal(status().closedBy,done)
  assert.equal(affairs.holds(id),false)
  assert.ok(affairs.holds(done),'保留可核对的结案凭据')
  assert.equal(affairs.observe({id:done}),false)
  add('去杭州的车票暂时还没买好')
  assert.equal(status().state,'open','完整主题明确否认办妥时，应撤销原结案')
  assert.equal(affairs.obsoleteEvidence(done),true)
  add('去杭州的车票已经买好了')
  assert.equal(status().state,'done')
  add('重新打开：去杭州的车票')
  assert.equal(status().state,'open')
  assert.equal(status().closedBy,null)
  add('去杭州的车票取消了')
  assert.equal(status().state,'cancelled')
  assert.equal(affairs.holds(id),false)
  add('去杭州的车票重新打开')
  assert.equal(status().state,'open')
  assert.deepEqual(affairs.counts(),{open:1,stale:0,done:0,cancelled:0})
})

test('明确改口会覆盖旧结论；问句、引语、缺少主题或跨窗否认都不能撤销', t => {
  const { affairs, memory, add, advance } = fixture(t)
  const root = add('明天要买去杭州的车票')
  const state = () => affairs.status(root).state
  const done = add('去杭州的车票已经买好了')
  for (const text of ['其实还没买好','车票还没买好','去杭州的车票还没买好吗？','去杭州的车票没有取消',
    '去杭州的车票是不是没买好','我刚才说错了，去杭州的车票还没买好吗？',
    '“其实去杭州的车票还没买好”','他说去杭州的车票还没买好','去杭州的车票可能没买好']) {
    add(text)
    assert.equal(state(),'done',text)
    assert.equal(affairs.obsoleteEvidence(done),false)
  }
  add('去杭州的车票其实还没买好',{session:'B'})
  add('去杭州的车票其实还没买好',{tags:promise})
  assert.equal(state(),'done')
  const correction = add('我刚才说错了，去杭州的车票还没有买好')
  assert.equal(state(),'open')
  assert.equal(affairs.status(root).lastMentionId,correction)
  assert.ok(affairs.obsoleteEvidence(done))
  assert.equal(affairs.obsoleteEvidence(root),false)
  assert.equal(affairs.obsoleteEvidence(correction),false)
  assert.equal(affairs.obsoleteEvidence(null),false)
  memory.silence(correction)
  assert.equal(state(),'open','撤回纠正不能复活旧的完成凭证')
  assert.ok(affairs.obsoleteEvidence(done))
  for (const text of ['更正：去杭州的车票还没买好','我其实还没买去杭州的车票',
    '去杭州的车票我其实还没有买好','刚才说错了，去杭州的车票其实还没买']) {
    const again = add('去杭州的车票买好了')
    assert.equal(state(),'done')
    add(text)
    assert.equal(state(),'open',text)
    assert.equal(affairs.obsoleteEvidence(again),true)
  }
  const cancelled = add('去杭州的车票已经取消了')
  add('去杭州的车票还没买')
  assert.equal(state(),'cancelled','已取消时尚未购买不足以恢复待办')
  add('刚才说错了，去杭州的车票没有取消')
  assert.equal(state(),'open')
  assert.ok(affairs.obsoleteEvidence(cancelled))
  advance(31)
  memory.archiveDue()
  assert.equal(state(),'stale')
  assert.equal(memory.get(root).layer,'contextual')
  assert.ok(affairs.obsoleteEvidence(done),'归档后仍能仅凭索引判断旧证据失效')
})

test('明确的复查、回电话、买票与面试应保留到办妥，零散的相似词不能关闭', t => {
  const { affairs, memory, add, advance } = fixture(t)
  const cases = [
    ['我明天要去医院复查','医院复查做完了'],
    ['我要给小雨回电话','我已经给小雨回电话了'],
    ['明天要买票','票买好了'],
    ['我要周六去参加面试','面试结束了'],
    ['我明天要给奶奶寄明信片','我给奶奶寄了明信片'],
    ['我明天要带豆豆去打疫苗','带豆豆去打疫苗已完成'],
    ['记得去机场接小雨','去机场接小雨完成了'],
    ['我下周还要去公证处补材料','公证处补材料已完成'],
    ['明天得去接妈妈','接妈妈已完成'],
  ]
  const roots = cases.map(([s]) => add(s))
  for (const text of ['小雨回电话了','面试结束了吗？','明信片已经寄了','票买好了吗？','接小雨已完成']) add(text)
  advance(31)
  memory.archiveDue()
  for (const [i,[text,confirmation]] of cases.entries()) {
    assert.equal(affairs.status(roots[i])?.state,'stale',text)
    assert.equal(memory.get(roots[i]).layer,'contextual')
    add(confirmation)
    assert.equal(affairs.status(roots[i])?.state,'done',confirmation)
  }
})

test('我要、我们要和约定均须主题明确，准备好不等于提交或买好', t => {
  const { affairs, add } = fixture(t)
  const report = add('我要提交银杏项目周报')
  const list = add('我们要把青禾项目验收清单提交')
  const ticket = add('我们下周二要一起买去杭州的车票')
  for (const id of [report,list,ticket]) assert.equal(affairs.status(id)?.state,'open')
  for (const text of ['我已经准备好银杏项目周报，但还没提交', '我已经准备好青禾项目验收清单但还没提交',
    '我已经准备好去杭州的车票但还没买', '去杭州的车票已经买好了吧', '买好去杭州的车票',
    '我要买点东西','我们要办点事','我们约好有空再见','我还要提交什么？']) {
    assert.equal(affairs.status(add(text)),null,text)
    assert.deepEqual(affairs.counts(),{open:3,stale:0,done:0,cancelled:0},text)
  }
  const request = add('请完成银杏项目周报')
  assert.equal(affairs.status(request).state,'open','独立请求不代表已提交')
  assert.equal(affairs.status(report).state,'open')
  add('银杏项目周报我已经提交了')
  add('青禾项目验收清单已提交')
  add('去杭州的车票我已经买好了')
  assert.equal(affairs.status(request).state,'open')
  assert.deepEqual(affairs.counts(),{open:1,stale:0,done:3,cancelled:0})
})

test('约定若给出相冲突的日期或时刻，不能在同一地点替另一场约定结案', t => {
  const { affairs, add } = fixture(t)
  const id = add('我们约好周五下午三点在南门见面')
  const companion = add('好，明天下午三点在车站见。',{tags:promise})
  assert.equal(affairs.status(companion)?.state,'open')
  for (const text of ['南门取消了','周六下午三点在南门见面取消了','周五下午四点在南门见面取消了',
    '周五下午三点在南门见面取消了吗？','后天下午三点在车站见面取消了']) {
    add(text)
    assert.equal(affairs.status(id)?.state,'open',text)
    assert.equal(affairs.status(companion)?.state,'open',text)
  }
  add('周五下午三点在南门见面取消了')
  assert.equal(affairs.status(id).state,'cancelled')
  assert.equal(affairs.status(companion).state,'open')
})

test('搁置从最后有效提及起算，重新提起恢复未办，未办和搁置都不自动归档', t => {
  const config = {}
  const { affairs, memory, add, advance } = fixture(t, config)
  const id = add('我要交电费。')
  advance(29)
  assert.equal(affairs.status(id).state,'open')
  advance(1)
  assert.equal(affairs.status(id).state,'stale')
  assert.equal(affairs.holds(id),true)
  assert.equal(memory.archiveDue().moved,0)
  assert.equal(memory.get(id).archived,undefined)
  const mention = add('电费交完了吗？')
  assert.equal(affairs.status(id).state,'open')
  config.archiveAfterDays=7
  advance(6)
  assert.equal(affairs.status(id).state,'open')
  advance(1)
  assert.equal(affairs.status(id).state,'stale')
  memory.silence(mention)
  assert.equal(affairs.status(id).lastMentionAt,T)
  const close = add('电费交完了')
  assert.equal(affairs.status(id).state,'done')
  assert.equal(affairs.status(id).closedBy,close)
  assert.equal(memory.archiveDue().moved,0,'刚确认时不可按开办时间立即归档')
  advance(8)
  assert.ok(memory.archiveDue().moved >= 1)
  assert.equal(affairs.status(id),null)
  assert.deepEqual(affairs.list('A'),[])
})

test('唯一完整主题按原窗匹配，绑定私聊、群聊、近义称呼和陈述引语都不能越权关闭', t => {
  const { affairs, add } = fixture(t, {privateSessionGroups:[['A','B']]})
  const id = add('我明天要买去杭州的车票')
  const other = add('我明天要买去上海的车票')
  assert.ok(affairs.status(id) && affairs.status(other))
  for (const session of ['B','onebot-group-123']) {
    add('去杭州的车票已经买好了',{session})
    assert.deepEqual(affairs.list(session),[])
  }
  for (const text of ['搞定了','车票买好了','杭州的车票买好了','去杭州的车票还没有买好',
    '去杭州的车票买好了吗？','我想问去杭州的车票买好了没','如果去杭州的车票买好了，就出发',
    '他说去杭州的车票已经买好了','“去杭州的车票已经买好了”','去杭州的车票和去上海的车票已经买好了',
    '去杭州的车票已经退好了','去杭州的车票还没取消','我打算取消去杭州的车票']) {
    add(text)
    assert.equal(affairs.status(id).state,'open',text)
    assert.equal(affairs.status(other).state,'open',text)
  }
  const duplicate = add('待办：购买去杭州的车票')
  add('去杭州的车票已经买好了')
  assert.equal(affairs.status(id).state,'open')
  assert.equal(affairs.status(duplicate).state,'open')
  add('我买好了去上海的车票。')
  assert.equal(affairs.status(other).state,'done')
})

test('动词带结果、完整对象后再说“了”，只结同一原窗的唯一明确事项',t=>{
  const {affairs,add}=fixture(t)
  const id=add('请提醒我买去杭州的车票。')
  const state=()=>affairs.status(id).state
  for (const negative of ['我还没买好去杭州的车票。','我已经买好去杭州的车票了吗？',
    '她说我已经买好去杭州的车票了。','如果我已经买好去杭州的车票了。','我已经买好车票了。',
    '已经买好去苏州的车票了。','记得买好去杭州的车票。']) {
    add(negative)
    assert.equal(state(),'open',negative)
  }
  add('我已经买好去杭州的车票了。',{session:'B'})
  assert.equal(state(),'open')
  const proof=add('我已经买好去杭州的车票了。')
  assert.equal(state(),'done')
  assert.equal(affairs.status(id).closedBy,proof)
  const second=add('请提醒我买去杭州的车票。')
  add('我买好去杭州的车票了。')
  assert.equal(affairs.status(second).state,'open')
})

test('成功工作记录独立完成，助手承诺仍待办，助手宣称办好不能替人确认', t => {
  const { affairs, add } = fixture(t)
  const project = add('待办：提交松柏项目周报')
  const promised = add('我答应明天帮你整理简历。',{tags:promise})
  const action = add('已提交松柏项目周报',{tags:work})
  assert.equal(affairs.status(action).state,'done')
  assert.equal(affairs.status(action).closedBy,action)
  assert.equal(affairs.status(project).state,'open')
  assert.equal(affairs.status(promised).state,'open')
  add('松柏项目周报已经提交了',{tags:promise})
  add('简历整理好了',{tags:promise})
  assert.deepEqual(affairs.counts(),{open:2,stale:0,done:1,cancelled:0})
  add('松柏项目周报已提交。')
  add('简历整理好了。')
  assert.equal(affairs.status(project).state,'done')
  assert.equal(affairs.status(promised).state,'done')
  assert.deepEqual(affairs.counts(),{open:0,stale:0,done:3,cancelled:0})
})

test('日常习惯、偏好、假设、模糊意愿、无真实来源的摘记和旧版复述均不自动建事项', t => {
  const { affairs, add } = fixture(t)
  for (const text of ['今天阳光很好。','我每天要交作业','我喜欢买咖啡','以后回答简短一点','我想去海边',
    '明天要买去杭州的车票吗？','我可以请你买去杭州的车票吗？','“我要买去杭州的车票”',
    '比如明天要买去杭州的车票','我可能要办理护照','我不要买去杭州的车票','我习惯早起',
    '帮我整理一下','我要处理这件事','今天买了零食','我已经买好了去杭州的车票','我打算有空再去买票']) {
    assert.equal(affairs.status(add(text)),null,text)
  }
  for (const patch of [{session:'group:1'},{session:'onebot-group-123'},{session:null},{session:''},
    {tags:[]},{tags:['origin:user','origin:self','record:speech']},{tags:['jot',...user]},
    {tags:[...user,'source-id:x']},{tags:[...user,'derived-from:x']},{tags:[...user,'retold']},
    {tags:[...user,'superseded']},{tags:[...user,'bound-replacement:y']},{layer:'knowledge'},
    {layer:'rejected'},{verificationState:'rejected'},{silent:true},{sensitivity:'private'}]) {
    assert.equal(affairs.status(add('我要提交松柏项目周报',patch)),null,JSON.stringify(patch))
  }
  for (const text of ['我知道了','我会记得你的','我会提醒你的','周末想陪你散步','我喜欢读书','我会回答简短一点']) {
    assert.equal(affairs.status(add(text,{tags:promise})),null,text)
  }
  assert.deepEqual(affairs.counts(),{open:0,stale:0,done:0,cancelled:0})
})

test('确认撤回、被更正、被删、转入冷档或改写时不能伪装成已办', t => {
  const { db, memory, affairs, add } = fixture(t)
  const id = add('待办：归还图书馆借书证')
  const confirm = () => {
    const proof = add('图书馆借书证已归还')
    assert.equal(affairs.status(id).state,'done')
    return proof
  }
  for (const invalidate of [
    key => memory.silence(key),
    key => memory.update(key, {tags:[...user,'superseded']}),
    key => memory.update(key, {tags:[...user,'bound-replacement:moved']}),
    key => memory.update(key, {content:'图书馆借书证还没有归还'}),
    key => db.prepare("UPDATE nodes SET layer='archive',content='',silenced=1 WHERE id=?").run(key),
    key => db.prepare("UPDATE nodes SET layer='rejected' WHERE id=?").run(key),
    key => db.prepare("UPDATE nodes SET session='other' WHERE id=?").run(key),
    key => db.prepare('DELETE FROM nodes WHERE id=?').run(key),
  ]) {
    const proof = confirm()
    invalidate(proof)
    assert.equal(affairs.status(id).state,'open')
    assert.ok(affairs.holds(id))
    assert.equal(affairs.status(id).closedBy,null)
  }
  memory.silence(id)
  assert.equal(affairs.status(id),null)
  assert.deepEqual(affairs.list('A'),[])
  assert.equal(affairs.holds(id),false)
})

test('约定支持完整主题确认，定向查询按状态过滤后再限量且不透出会话前缀', t => {
  const { affairs, add, advance } = fixture(t)
  const first = add('我们约好下周三下午三点在南门见面')
  const old = add('我明天要交水费')
  advance(31)
  const fresh = add('待办：核对银杏清单')
  add('南门见面取消了')
  advance(1)
  add('已完成本次打印工作',{tags:work})
  assert.equal(affairs.status(first).state,'cancelled')
  assert.equal(affairs.status(old).state,'stale')
  assert.deepEqual(affairs.list('A',{states:['open','stale'],limit:1}).map(x=>x.id),[fresh])
  assert.deepEqual(affairs.list('A',{states:['stale'],limit:1}).map(x=>x.id),[old])
  assert.deepEqual(affairs.list('A',{states:['cancelled']}).map(x=>x.id),[first])
  assert.equal(affairs.list('A',{states:['open']})[0].content,'待办：核对银杏清单')
  for (const states of [null, [], 'stale', ['typo'], ['open','typo']]) assert.deepEqual(affairs.list('A',{states}),[])
  assert.deepEqual(affairs.list('A',{limit:0}),[])
  assert.deepEqual(affairs.counts(),{open:1,stale:1,done:1,cancelled:1})
})

test('接收、睡眠、定向取证、重启与撤回均遵守原窗和状态，绑定的私聊也不展示对方事项', async t => {
  assert.ok(Object.isFrozen(AFFAIR_LABELS))
  assert.deepEqual(AFFAIR_LABELS,{open:'待办', stale:'久未确认', done:'已办', cancelled:'已取消'})
  const dataRoot = mkdtempSync(join(tmpdir(),'lianxi-affairs-'))
  let time = T, sequence = 0
  const boot = () => {
    const brain = createBrain({dataRoot,now:()=>time,chatFetch:()=>assert.fail('不调用模型')})
    Object.assign(brain.config,{embedMode:'off',modelEnabled:false,sleepEnabled:false,
      backupEnabled:false,retentionEnabled:false,privateSessionGroups:[['a','b']]})
    return brain
  }
  let brain = boot()
  t.after(() => { brain.store.close(); rmSync(dataRoot,{recursive:true,force:true}) })
  const say = payload => brain.receive({windowId:'a',payload,source:'human',eventId:'affair-' + ++sequence})
  const read = (message,windowId='a') => brain.cognition.build({windowId,message})
  const subject = await say('明天要买去杭州的车票')
  const state = () => brain.memory.affairs.status(subject.memoryId)?.state
  assert.equal(state(),'open')
  assert.match(await read('我还有哪些没办的事？'),/待办.*去杭州的车票/u)
  assert.doesNotMatch(await read('我还有哪些没办的事？','b'),/去杭州的车票/u)
  time += 31 * DAY
  await brain.sleepCycle()
  assert.equal(state(),'stale')
  assert.match(await read('久未确认的事有哪些？'),/久未确认.*去杭州的车票/u)
  await say('去杭州的车票买好了吗？')
  assert.equal(state(),'open')
  const confirmation = await say('去杭州的车票已经买好了')
  assert.equal(state(),'done')
  assert.match(await read('我已经完成了哪些事？'),/已办.*明天要买去杭州的车票/u)
  assert.doesNotMatch(await read('我还有哪些没办的事？'),/去杭州的车票/u)
  assert.deepEqual(brain.status().affairs,{open:0,stale:0,done:1,cancelled:0})
  brain.store.close()
  brain = boot()
  assert.equal(state(),'done')
  brain.memory.silence(confirmation.memoryId)
  assert.equal(state(),'open')
  assert.match(await read('我还有哪些没办的事？'),/待办.*去杭州的车票/u)
})

test('旧库回填在逐行读取之间发生垃圾回收也能完成，不丢项或重复登记',()=>{
  const code=`
    import assert from 'node:assert/strict'
    import { DatabaseSync } from 'node:sqlite'
    import { createMemory } from './memory/memory.js'
    import { SCHEMA_SQL } from './memory/schema.js'
    const db=new DatabaseSync(':memory:')
    db.exec(SCHEMA_SQL)
    const seed=db.prepare("INSERT INTO nodes(id,layer,content,session,tags,created_at,updated_at) VALUES(?,'contextual',?,'A',?,?,?)")
    const at=Date.UTC(2026,2,1)
    for(const [i,city] of ['杭州','北京','厦门'].entries()){
      seed.run(String(i),'[A] 明天要买去'+city+'的车票',JSON.stringify(['origin:user']),at+i,at+i)
    }
    let collections=0
    const memory=createMemory(db,{now(){collections++;global.gc();return at+10}})
    assert.ok(collections>=3)
    assert.equal(memory.affairs.counts().open,3)
    assert.equal(createMemory(db,{now:()=>at+10}).affairs.counts().open,3)
    assert.equal(memory.count(),3)
    db.close()
  `
  const child=spawnSync(process.execPath,['--expose-gc','--input-type=module','-e',code],
    {cwd:new URL('../src/',import.meta.url),encoding:'utf8',timeout:15000})
  assert.equal(child.status,0,child.stderr)
})

test('事项表建表不依赖 nodes，只存证据索引，一次性回填不重放旧确认、不新增消息', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  ensureAffairsSchema(db)
  ensureAffairsSchema(db)
  assert.deepEqual(db.prepare('PRAGMA table_info(memory_affairs)').all().map(c=>c.name), ['evidence_id','item_id','state','at'])
  db.exec(SCHEMA_SQL)
  const seed = db.prepare("INSERT INTO nodes(id,layer,content,session,tags,created_at,updated_at) VALUES(?,'contextual',?,'A',?,?,?)")
  seed.run('legacy','[A] 明天要买去杭州的车票',JSON.stringify(['origin:user']),T,T)
  seed.run('past','[A] 去杭州的车票已经买好了',JSON.stringify(user),T+1,T+1)
  seed.run('unknown','明天要交电费','[]',T,T)
  seed.run('assistant','我答应明天整理蓝莓清单',JSON.stringify(promise),T,T)
  const options = { now:() => T + 10 }
  const first = createMemory(db,options)
  assert.deepEqual(first.affairs.counts(),{open:2,stale:0,done:0,cancelled:0})
  seed.run('later','[A] 我要提交新月日报',JSON.stringify(user),T+3,T+3)
  const second = createMemory(db,options)
  assert.equal(second.affairs.status('later'),null)
  assert.equal(second.affairs.status('legacy').state,'open')
  assert.equal(db.prepare('SELECT count(*) AS n FROM memory_affairs').get().n,2)
  assert.equal(second.count(),5)
  assert.ok(db.prepare('SELECT * FROM memory_affairs').all().every(row=>!JSON.stringify(row).includes('杭州')))
})

function contactFixture(t) {
  const dataRoot=mkdtempSync(join(tmpdir(),'lianxi-affairs-contact-'))
  let time=T+14*3600_000, seq=0, brain
  function boot() {
    brain=createBrain({dataRoot,now:()=>time,chatFetch:()=>assert.fail('不调用外部模型')})
    Object.assign(brain.config,{timezone:'UTC',embedMode:'off',modelEnabled:false,museEnabled:false,
      sleepEnabled:false,backupEnabled:false,retentionEnabled:false,speakEnabled:true,
      speakStart:'12:00',speakEnd:'19:00',quietStart:'22:00',quietEnd:'07:00',privateSessionGroups:[['a','b']]})
  }
  boot()
  t.after(()=>{brain.store.close();rmSync(dataRoot,{recursive:true,force:true})})
  return {
    get brain(){return brain},
    async say(payload,windowId='a') {
      const r=await brain.receive({payload,windowId,source:'human',eventId:'contact-'+ ++seq})
      return r.memoryId
    },
    state:id=>brain.memory.affairs.status(id)?.state,
    pending:()=>brain.store.prepare('SELECT memory_id FROM contact_requests ORDER BY rowid').all().map(r=>r.memory_id),
    advance:ms=>{time+=ms},
    restart() {brain.store.close();boot();brain.recoverExperiences()},
  }
}

test('普通待办和久未确认的事项只进清单，群聊、问句、第三人和转述不获联系权',async t=>{
  const f=contactFixture(t)
  const ids=[]
  for (const text of ['明天要买去杭州的车票','别忘了还书','要记得拿快递','我要给小雨回电话',
    '提醒我下个月缴费','下个月提醒我续借图书']) {
    const id=await f.say(text)
    assert.equal(f.state(id),'open',text)
    ids.push(id)
    assert.deepEqual(f.pending(),[],text)
  }
  await f.say('明天提醒我去取书','onebot-group-fixture')
  for (const text of ['提醒我妈买药','明天提醒我朋友寄书','通知我爸来接我','明天提醒我去取书吗',
    '提醒我是不是要买票','提醒我买票这几个字是什么意思','提醒我去取书是一个例子','她说“提醒我喝水”','明天提醒我去取书？']) {
    const id=await f.say(text)
    assert.deepEqual(f.pending(),[],text)
    assert.equal(f.state(id),undefined,text)
  }
  f.advance(31*DAY)
  f.restart()
  for (const id of ids) assert.equal(f.state(id),'stale')
  assert.deepEqual(f.pending(),[])
  assert.equal(f.brain.loop.status().promised,0)
  assert.equal(f.brain.pendingSpeak(),0)
  assert.equal(f.brain.speakStatus(null,'a'),null)
})

test('只有同一私聊的原事项确认结案才停止对应提醒，独立约定不受影响',async t=>{
  const f=contactFixture(t)
  const book=await f.say('请提醒我明天去买票')
  const trip=await f.say('请明天提醒我买去杭州的车票')
  const family=await f.say('明天提醒我给妈妈买药')
  const independent=await f.say('明天通知我')
  assert.deepEqual(f.pending(),[book,trip,family,independent])
  assert.equal(f.state(trip),'open')
  assert.equal(f.state(book),'open')
  assert.equal(f.state(family),'open')
  await f.say('去杭州的车票已经买好了','b')
  await f.say('去杭州的车票买好了吗？')
  await f.say('去杭州的车票还没买好')
  assert.deepEqual(f.pending(),[book,trip,family,independent])
  await f.say('去杭州的车票已经买好了')
  assert.equal(f.state(trip),'done')
  assert.deepEqual(f.pending(),[book,family,independent])
  await f.say('重新打开：去杭州的车票')
  assert.equal(f.state(trip),'open')
  await f.say('买票取消了')
  assert.equal(f.state(book),'cancelled')
  f.restart()
  assert.deepEqual(f.pending(),[family,independent])
  await f.say('给妈妈的药已经买好了')
  assert.equal(f.state(family),'done')
  assert.deepEqual(f.pending(),[independent])
  assert.equal(f.brain.loop.status().promised,1)
})

test('两窗同名事项独立，关闭一件不影响另一窗，重复投递不会重新登记', async t=>{
  const f=contactFixture(t)
  const text='明天提醒我交电费'
  const a=await f.say(text,'a')
  const b=await f.say(text,'b')
  await f.say('电费交完了','a')
  assert.equal(f.state(a),'done')
  assert.equal(f.state(b),'open')
  assert.deepEqual(f.pending(),[b])
  const repeat=await f.brain.receive({windowId:'a',payload:text,eventId:'contact-1',source:'human'})
  assert.equal(repeat.duplicate,true)
  assert.deepEqual(f.pending(),[b])
  await f.say('以后别主动联系我了','a')
  assert.deepEqual(f.pending(),[])
  await f.say('恢复主动联系','a')
  assert.deepEqual(f.pending(),[])
  assert.equal(f.state(b),'open')
})

test('撤销提醒按原窗完整主题处理，不取消事项、同名绑定窗或独立通知',async t=>{
  const f=contactFixture(t)
  const ticket=await f.say('麻烦你明天提醒我买去杭州的车票')
  const other=await f.say('明天提醒我买去上海的车票')
  const linked=await f.say('明天提醒我买去杭州的车票','b')
  const independent=await f.say('明天通知我')
  for (const s of ['不用提醒我买票了','如果不用提醒我买去杭州的车票了','她说取消提醒','取消提醒吗？','不要取消提醒']) {
    await f.say(s)
    assert.deepEqual(f.pending(),[ticket,other,linked,independent],s)
  }
  await f.say('不用提醒我买去杭州的车票了')
  assert.deepEqual(f.pending(),[other,linked,independent])
  assert.equal(f.state(ticket),'open')
  await f.say('别再提醒我买去上海的车票了')
  f.restart()
  assert.deepEqual(f.pending(),[linked,independent])
  for (const id of [ticket,other,linked]) assert.equal(f.state(id),'open')
})

test('无主题撤回仅清本窗提醒，其他约定继续，重新打开事项不恢复旧提醒',async t=>{
  for (const stop of ['取消提醒','取消所有提醒','不要再提醒我了','不用再提醒我了']) {
    const f=contactFixture(t)
    const first=await f.say('明天提醒我买票')
    const second=await f.say('提醒我半小时后还书')
    const keep=await f.say('明天联系我')
    const linked=await f.say('明天提醒我还书','b')
    assert.deepEqual(f.pending(),[first,second,keep,linked])
    await f.say(stop)
    await f.say('重新打开：买票')
    f.restart()
    assert.deepEqual(f.pending(),[keep,linked],stop)
    assert.equal(f.state(first),'open')
    assert.equal(f.state(second),'open')
    assert.equal(f.brain.loop.status().promised,1)
  }
})

test('所有者按原件结案只撤销对应的未发提醒，立即重开与重启均不恢复',async t=>{
  const f=contactFixture(t)
  const a=await f.say('明天提醒我交电费','a')
  const b=await f.say('明天提醒我交电费','b')
  const {store,memory,loop}=f.brain
  const set=memory.vault.setAffairState
  assert.equal(set('unknown','done').ok,false)
  assert.equal(set(a,'open').changed,false)
  store.exec("CREATE TEMP TRIGGER held BEFORE DELETE ON contact_requests BEGIN SELECT RAISE(ABORT,'contact blocked'); END")
  assert.throws(()=>set(a,'done'),/contact blocked/)
  assert.equal(f.state(a),'open')
  assert.deepEqual(f.pending(),[a,b])
  assert.equal(loop.status().promised,1)
  store.exec('DROP TRIGGER held')
  assert.equal(set(a,'done').changed,true)
  assert.deepEqual(f.pending(),[b])
  assert.equal(set(a,'open').changed,true)
  assert.deepEqual(f.pending(),[b])
  assert.equal(set(b,'cancelled').changed,true)
  assert.deepEqual(f.pending(),[])
  assert.equal(loop.status().promised,0)
  f.restart()
  assert.equal(f.state(a),'open')
  assert.equal(f.state(b),'cancelled')
  assert.deepEqual(f.pending(),[])
})

test('工作、静默、睡眠和过期均阻断草稿，不把原任务算作办妥', async t=>{
  const f=contactFixture(t)
  const requestId=await f.say('提醒我还书')
  const b=f.brain
  const msg=b.enqueueSpeak('合成提醒',{kind:'spontaneous',reason:'promised',windowId:'a',requestId})
  b.config.workModeEnabled=true
  assert.equal(b.beginSpeak(msg),false)
  b.config.workModeEnabled=false
  b.config.quietStart='13:00'
  b.config.quietEnd='15:00'
  assert.equal(b.beginSpeak(msg),false)
  b.config.quietStart='22:00'
  b.config.quietEnd='07:00'
  b.forceAsleep()
  assert.equal(b.beginSpeak(msg),false)
  await b.wakeUp()
  assert.equal(b.canSpeak('a'),true)
  f.advance(30*60_000)
  assert.equal(b.speakIntent().ok,false)
  assert.equal(b.speakStatus(msg.id,'a').state,'cancelled')
  assert.deepEqual(f.pending(),[requestId])
  assert.equal(f.state(requestId),'open')
})

test('结案被回滚时保留原提醒；提交成功后只取消同源尚未移交的提醒',async t=>{
  const f=contactFixture(t)
  const id=await f.say('明天提醒我买去杭州的车票')
  f.brain.store.exec("CREATE TEMP TRIGGER no_commit BEFORE INSERT ON experiences BEGIN SELECT RAISE(ABORT,'test rollback'); END")
  await assert.rejects(f.say('去杭州的车票已经买好了'),/test rollback/)
  assert.equal(f.state(id),'open')
  assert.deepEqual(f.pending(),[id])
  assert.equal(f.brain.loop.status().promised,1)
  f.brain.store.exec('DROP TRIGGER no_commit')
  await f.say('去杭州的车票已经买好了')
  assert.equal(f.state(id),'done')
  assert.deepEqual(f.pending(),[])
  assert.equal(f.brain.loop.status().promised,0)
  f.restart()
  assert.deepEqual(f.pending(),[])
})

test('合成提醒移交、宿主输出和传输回执均不替人结案，重启不重发',async t=>{
  const f=contactFixture(t)
  const requestId=await f.say('请提醒我买去杭州的车票')
  const b=f.brain
  const msg=b.enqueueSpeak('合成提醒',{kind:'spontaneous',reason:'promised',windowId:'a',requestId})
  assert.equal(f.state(requestId),'open')
  assert.equal(b.beginSpeak(b.speakIntent().intent),true)
  assert.equal(b.acceptSpeak(msg),true)
  assert.equal(b.admitSpeak(msg.id,'a'),true)
  assert.equal(b.reportSpeak(msg.id,'b','delivered'),false)
  for (const phase of ['output','sent','delivered']) {
    assert.equal(b.reportSpeak(msg.id,'a',phase),true)
    assert.equal(f.state(requestId),'open',phase)
  }
  f.restart()
  assert.deepEqual(f.pending(),[])
  assert.equal(f.brain.loop.status().promised,0)
  assert.equal(f.brain.admitSpeak(msg.id,'a'),false)
  await f.say('收到提醒了')
  assert.equal(f.state(requestId),'open')
  await f.say('去杭州的车票已经买好了')
  assert.equal(f.state(requestId),'done')
})

test('扩展动宾、提醒前缀、动补完成态与强烈否认均遵守保守闸门', t => {
  const { affairs, add } = fixture(t)
  const book = add('明天别忘了还书')
  const water = add('不要忘记缴费')
  const express = add('要记得拿快递')
  const clean = add('明天要清理阳台')
  const parcel = add('要记得寄快递')
  for (const id of [book, water, express, clean, parcel]) assert.equal(affairs.status(id)?.state, 'open')
  assert.equal(affairs.status(add('不要买车票')), null)
  assert.equal(affairs.status(add('别忘了不要交水费')), null)
  assert.equal(affairs.status(add('把快递寄出去')), null)
  add('快递寄出去') // 缺乏完成标记（已/了/办妥），不能误结案
  assert.equal(affairs.status(parcel).state, 'open')
  add('书还掉了')
  add('缴费办妥了')
  add('拿快递已完成')
  add('阳台已经清理好了')
  add('快递寄出去了')
  for (const id of [book, water, express, clean, parcel]) assert.equal(affairs.status(id).state, 'done')
  add('其实还没还书')
  add('根本没清理阳台')
  add('压根没寄快递')
  assert.equal(affairs.status(book).state, 'open')
  assert.equal(affairs.status(clean).state, 'open')
  assert.equal(affairs.status(parcel).state, 'open')

  // 对抗反例：假设/转述/习惯/问句/复合否定/抽象情绪均不得误建事项
  for (const noise of [
    '我去退货看看', '我想修理一下心情', '明天如果缴费就告诉我', '他说他寄快递了',
    '明天别忘了不要迟到', '记得别忘买票', '平时总是打扫房间', '要记得天天充值吗？',
    '退掉这个念头', '处理掉情绪', '别忘了处理一下情绪', '别忘了修理一下心情', '开票报销',
  ]) {
    assert.equal(affairs.status(add(noise)), null, noise)
  }

  // 对抗正例：带收件人倒装完成与否认、开票报销、买到/取到高频完成态
  const card = add('我明天要给奶奶寄明信片')
  const expense = add('我要开票报销')
  const med = add('明天要买药')
  const pickup = add('明天要取药')
  for (const id of [card, expense, med, pickup]) assert.equal(affairs.status(id)?.state, 'open')
  add('给奶奶的明信片寄出去了')
  assert.equal(affairs.status(card).state, 'done')
  add('我还没寄出去') // 缺少完整主题，不得误撤
  assert.equal(affairs.status(card).state, 'done')
  add('给奶奶的明信片还没寄出去')
  assert.equal(affairs.status(card).state, 'open')
  add('开票报销办好了')
  add('药买到了')
  add('药取到了')
  assert.equal(affairs.status(expense).state, 'done')
  assert.equal(affairs.status(med).state, 'done')
  assert.equal(affairs.status(pickup).state, 'done')
  const med2 = add('下周要买药')
  add('药买到') // 缺乏完成标记（了/已），只算提及
  assert.equal(affairs.status(med2).state, 'open')
})
