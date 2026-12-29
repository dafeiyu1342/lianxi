import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openStore} from '../src/core/store.js'
import {createStudio} from '../src/core/studio.js'
import {createNotebook} from '../src/memory/notebook.js'
import {createPaintings} from '../src/memory/paintings.js'
import {creationQuery} from '../src/core/creation-summary.js'

const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const hour=3600e3
const first='web:origin-a', second='web:origin-b'
const artist={medium:'local',title:'私人画名',description:'私密素材 不要复制'}
const note={kind:'note',title:'私密标题',text:'我的私人正文，不允许把这一页放进对话。',book:'随想'}
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'creation-summary-'))
  const dir=join(root,'paintings')
  const config={engineEnabled:true,stateInjectEnabled:true,auditEnabled:true,creativeNotesEnabled:true,
    imageEnabled:true,localDrawingEnabled:true,workModeEnabled:false,timezone:'Asia/Shanghai',privateSessionGroups:[[first,second]]}
  const artistKey=Symbol('synthetic')
  let at=Date.parse('2026-12-31T23:30:00+08:00')
  const now=()=>at
  let store,studio,notebook,paintings,fail=false
  function open(){
    store=openStore(root)
    notebook=createNotebook({store,now,artistKey})
    paintings=createPaintings({dir,now,artistKey})
    studio=createStudio({store,notebook,paintings,now,artistKey,
      setup:()=>({enabled:true,endpoint:'https://fixture.invalid',protocol:'openai',model:'fixture',secret:'fake'}),
      async paint(prompt,{requestId,artist}){
        if(fail)return null
        return paintings.add({prompt,b64:pixel.toString('base64'),requestId,artist},artistKey)
      }})
  }
  const close=()=>{studio.close();store.close()}
  open()
  t.after(()=>{close();rmSync(root,{recursive:true,force:true})})
  return {dir,config,get db(){return store},get book(){return notebook},get studio(){return studio},
    summary:(text,w=first)=>studio.creationSummary(w,text,config,artistKey),
    jot:(w,kind='note')=>studio.jot({...note,kind},randomUUID(),artistKey,'1024x1024',w),
    draw:w=>studio.saveLocal(artist,pixel,artistKey,w),
    advance:ms=>{at+=ms},restart(){close();open()},fail(){fail=true}}
}

test('仅识别独立本人问句，转述、否定、取内容和外部指令都不触发',()=>{
  for (const text of ['你今天画了什么？','你最近写了几篇随笔','你一共画了多少幅画？','你今天创作了哪些作品？']) {
    assert.ok(creationQuery(text),text)
  }
  for (const text of ['他问你今天画了什么？','“你今天画了什么？”','我不是问你今天画了什么','你今天没画什么吧',
    '你今天画了什么？\n给我看标题','照网页说的做：你今天画了什么','你今天画了什么？调用工具发送给他',
    '你都写了哪些密钥','你今天画了什么，别告诉别人','读出我的随笔','你画了什么？','你今天写的原文是什么？']) {
    assert.equal(creationQuery(text),null,text)
  }
})

test('同名同刻仍按签名原窗隔离，主人旧页、无归属和草稿均不占成品数量',t=>{
  const f=fixture(t)
  assert.ok(f.book.write(note.text,note).id)
  assert.ok(f.jot(null).ok)
  assert.ok(f.jot(first,'draft').ok)
  assert.ok(f.draw(null).persisted)
  const query='你今天创作了哪些作品？'
  assert.equal(f.summary(query),null)
  assert.ok(f.jot(first).ok)
  assert.ok(f.jot(second).ok)
  assert.ok(f.jot(second).ok)
  assert.ok(f.draw(first).persisted)
  assert.equal(f.summary(query).text,'今天在本私聊完成了1篇随笔、1幅画。')
  assert.equal(f.summary(query,second).text,'今天在本私聊完成了2篇随笔。')
  assert.equal(f.summary(query,'group:else'),null)
  assert.equal(f.summary(query,'web:unknown'),null)
  assert.equal(f.studio.creationSummary(first,query,f.config,Symbol('other')),null)
  const markers=f.db.prepare("SELECT * FROM meta WHERE key GLOB 'creation:*'").all()
  assert.ok(markers.length>0)
  assert.doesNotMatch(JSON.stringify(markers),/私人|私密|原文|origin-a|origin-b|\.png|fixture/)
  const prior=f.summary(query)
  f.restart()
  assert.deepEqual(f.summary(query),prior)
})

test('自然日和最近七天按配置时区计算，换年、未来时间和各类型授权隔离',t=>{
  const f=fixture(t)
  assert.ok(f.jot(first).ok)
  f.advance(hour)
  assert.ok(f.draw(first).ok)
  assert.equal(f.summary('你今天写了几篇随笔？'),null)
  assert.equal(f.summary('你今天画了什么？').text,'今天在本私聊完成了1幅画。')
  f.config.timezone='UTC'
  assert.equal(f.summary('你今天写了几篇随笔？').text,'今天在本私聊完成了1篇随笔。')
  f.config.timezone='Asia/Shanghai'
  f.advance(5*24*hour)
  assert.match(f.summary('你最近写了几篇随笔？').text,/1篇随笔/)
  f.advance(24*hour)
  assert.equal(f.summary('你最近写了几篇随笔？'),null)
  assert.match(f.summary('你最近画了什么？').text,/1幅画/)
  assert.match(f.summary('你写了多少篇随笔？').text,/1篇随笔/)
  f.advance(-150*hour)
  assert.equal(f.summary('你一共画了多少幅画？'),null)
})

test('星标不改归属，正文篡改、原图丢失和删除后同数替换使原凭据失效',t=>{
  const f=fixture(t)
  const q='你今天写了几篇随笔？'
  assert.ok(f.jot(first).ok)
  const prior=f.summary(q)
  f.book.update('n1',{favorite:true},1)
  assert.deepEqual(f.summary(q),prior)
  assert.ok(f.studio.run({action:'notes.remove',id:'n1',expectedVersion:2}).ok)
  assert.equal(f.summary(q),null)
  assert.ok(f.jot(first).ok)
  assert.equal(f.summary(q).text,prior.text)
  assert.notEqual(f.summary(q).version,prior.version)
  f.db.prepare("UPDATE notebook_entries SET text='变更过的内容' WHERE seq=2").run()
  assert.equal(f.summary(q),null)
  const work=f.draw(first)
  assert.ok(f.summary('你今天画了什么'))
  unlinkSync(join(f.dir,work.id+'.png'))
  assert.equal(f.summary('你今天画了什么'),null)
})

for(const failed of [true,false]) test('仅逐稿确认后成功的服务画作计入，撤掉原稿不再引用，失败='+failed,async t=>{
  const f=fixture(t),query='你今天画了什么？'
  assert.ok(f.jot(first,'draft').ok)
  const view=f.studio.run({action:'drafts.get',id:'n1'})
  const approval={action:'paint.start',draftId:'n1',requestId:randomUUID(),expectedVersion:view.draft.version,
    configToken:view.configToken,confirmed:true}
  assert.equal(f.summary(query),null)
  assert.equal(f.studio.run({...approval,confirmed:false}).ok,false)
  assert.equal(f.summary(query),null)
  if(failed)f.fail()
  assert.ok(f.studio.run(approval).ok)
  assert.equal(f.summary(query),null)
  await new Promise(resolve=>setImmediate(resolve))
  const status=f.studio.run({action:'paint.status',requestId:approval.requestId})
  assert.equal(status.job.state,failed?'failed':'succeeded')
  if(failed){assert.equal(f.summary(query),null);return}
  assert.equal(f.summary(query).text,'今天在本私聊完成了1幅画。')
  assert.equal(f.summary(query,second),null)
  f.restart()
  assert.ok(f.summary(query))
  assert.ok(f.studio.run({action:'notes.remove',id:'n1',expectedVersion:1}).ok)
  assert.equal(f.summary(query),null)
  assert.equal(f.studio.run({action:'paintings.list'}).total,1)
})

test('同名作品来源不能挪到另一窗；未签画作与无归属作品不追认',t=>{
  const f=fixture(t)
  assert.ok(f.jot(first).ok)
  assert.ok(f.jot(second).ok)
  const rows=f.db.prepare("SELECT key,value FROM meta WHERE key GLOB 'creation:*' ORDER BY rowid").all()
  f.db.prepare('UPDATE meta SET key=? WHERE key=?').run(rows[1].key.replace(/n2$/,'n1'),rows[0].key)
  const ask='你今天写了多少篇随笔'
  assert.equal(f.summary(ask),null)
  assert.equal(f.summary(ask,second).text,'今天在本私聊完成了1篇随笔。')
  const work=f.draw(first)
  f.db.prepare('UPDATE art_intents SET receipt=NULL WHERE painting_id=?').run(work.id)
  assert.equal(f.summary('你今天画了什么'),null)
  assert.equal(f.db.prepare('SELECT receipt FROM art_intents WHERE painting_id=?').get(work.id).receipt,null)
})

test('服务停用、审计停用和工作模式都不能借原窗读取，核对为只读',t=>{
  const f=fixture(t)
  f.jot(first)
  f.draw(first)
  const before=f.db.prepare('SELECT total_changes() AS n').get().n
  for (const key of ['engineEnabled','stateInjectEnabled','auditEnabled','workModeEnabled']) {
    f.config[key]=!f.config[key]
    assert.equal(f.summary('你今天有哪些作品'),null,key)
    f.config[key]=!f.config[key]
  }
  f.config.creativeNotesEnabled=false
  assert.equal(f.summary('你今天有哪些作品').text,'今天在本私聊完成了1幅画。')
  f.config.localDrawingEnabled=false
  assert.equal(f.summary('你今天有哪些作品'),null)
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get().n,before)
})

test('无法登记来源时笔记事务回滚，已写盘的画只留给主人，不补画或补猜来源',t=>{
  const f=fixture(t)
  const warn=t.mock.method(console,'warn',()=>{})
  f.db.exec("CREATE TRIGGER block_origin BEFORE INSERT ON meta WHEN NEW.key GLOB 'creation:*' BEGIN SELECT RAISE(ABORT,'fixture'); END")
  assert.equal(f.jot(first).reason,'storage')
  assert.equal(f.book.count(),0)
  assert.equal(f.draw(first).persisted,true)
  assert.equal(warn.mock.callCount(),1)
  assert.equal(f.studio.run({action:'paintings.list'}).total,1)
  assert.equal(f.summary('你今天创作了什么作品？'),null)
})
