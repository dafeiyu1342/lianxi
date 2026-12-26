// 全部用隔离的合成本子。故障注入只针对临时 SQLite，不读取真实用户数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createBrain } from '../src/core/brain.js'
import { openStore, getMeta, setMeta } from '../src/core/store.js'
import { ensureStudioSchema } from '../src/core/studio-store.js'
import { migrate, SCHEMA_VERSION } from '../src/core/version.js'
import { createNotebook, ensureNotebookSchema, NOTEBOOK_LIMITS } from '../src/memory/notebook.js'

function isolated(t) {
  const root = mkdtempSync(join(tmpdir(),'lianxi-notebook-'))
  const live = new Set()
  const close = db => { if (live.delete(db)) db.close() }
  t.after(() => {
    for (const db of live) close(db)
    rmSync(root,{recursive:true,force:true})
  })
  function keep(db) { live.add(db); return db }
  function brain() {
    const b = createBrain({dataRoot:root,now:()=>150,chatFetch:()=>assert.fail('禁止联网')})
    keep(b.store)
    Object.assign(b.config,{modelEnabled:false,embedMode:'off',sleepEnabled:false,backupEnabled:false,creativeNotesEnabled:true})
    return b
  }
  return { root, close, brain, db:()=>keep(openStore(root)),
    readonly: file=>keep(new DatabaseSync(file || join(root,'state.db'),{readOnly:true})) }
}
const legacy = { nextId:8, pieces:[
  { id:'n2', text:'旧本子的风铃', book:'旅行', title:'风铃', at:10,touched:12 },
  { id:'n4', text:'山和月亮', at:13,source:'owner',kind:'draft' },
] }
const rows = db => db.prepare('SELECT count(*) AS count FROM notebook_entries').get().count

test('真实 v4 数据目录先备份，首次恢复旧快照，后续编辑和删空均不受旧快照影响', async t => {
  const f = isolated(t)
  const old = f.db()
  setMeta(old,'SCHEMA_VERSION','4')
  setMeta(old,'other','保留相邻数据')
  f.close(old)
  mkdirSync(join(f.root,'snapshots'))
  const snapshot = join(f.root,'snapshots','snapshot-000000000000001-0000.json')
  writeFileSync(snapshot,JSON.stringify({at:100,notebook:legacy}))
  let b = f.brain()
  assert.equal(getMeta(b.store,'SCHEMA_VERSION'),String(SCHEMA_VERSION))
  assert.equal(getMeta(b.store,'other'),'保留相邻数据')
  const files = readdirSync(join(f.root,'backups')).filter(s=>/^state-v4-.*\.db$/u.test(s))
  assert.equal(files.length,1)
  const backup = f.readonly(join(f.root,'backups',files[0]))
  assert.equal(getMeta(backup,'SCHEMA_VERSION'),'4')
  assert.equal(backup.prepare("SELECT 1 FROM sqlite_master WHERE name='notebook_entries'").get(),undefined)
  assert.equal(b.notebook.list().length,0)
  assert.equal(b.watchdog.restore().ok,true)
  assert.equal(b.notebook.read('n2').book,'旅行')
  assert.equal(b.notebook.read('n2').touched,12)
  assert.ok(b.notebook.list().every(p=>p.source==='legacy' && p.kind==='note'))
  const edited = b.notebook.update('n2',{book:'夏季',title:'晚风',text:'编辑后风铃响了',favorite:true},1)
  assert.equal(edited.touched,150)
  assert.equal(edited.source,'legacy')
  const windowId = 'web:private-notebook'
  assert.equal(b.notebook.write('假冒画稿',{kind:'draft',source:'lianxi'}).code,'invalid')
  await b.receive({windowId,source:'human',eventId:'notebook-turn',payload:'今天河边的风很轻。'})
  const before = b.memory.count()
  assert.equal(b.jotIdea(windowId,{kind:'draft',text:'鲢汐的私人画稿'}),'saved')
  b.endTurn(windowId)
  assert.equal(b.notebook.read('n8').kind,'draft')
  assert.equal(b.memory.count(),before,'本子不写入普通记忆')
  f.close(b.store)
  b = f.brain()
  assert.deepEqual(b.notebook.read('n2'),edited,'未新拍快照也应立即持久化')
  assert.equal(b.watchdog.restore().ok,true)
  assert.deepEqual(b.notebook.read('n2'),edited)
  assert.equal(b.notebook.read('n8').source,'lianxi')
  assert.equal(b.notebook.edit('n8','改成另一幅画').code,'read-only')
  for (const p of b.notebook.list()) assert.equal(b.notebook.remove(p.id,p.version),true)
  f.close(b.store)
  b = f.brain()
  assert.equal(b.watchdog.restore().ok,true)
  assert.equal(b.notebook.list().length,0,'删掉最后一页后旧快照也不能复活')
  assert.equal(b.notebook.write('新私页正文',{title:'新私页标题'}).id,'n9')
  const latest = b.watchdog.snapshot()
  assert.doesNotMatch(readFileSync(latest,'utf8'),/新私页正文|新私页标题/u)
  assert.deepEqual(b.notebook.state(),{stored:true,nextId:10})
  assert.throws(()=>migrate(b.store,f.root,4),/高于代码支持/u)
})

test('迁移在最后更新版本时失败，v4 原数据、版本和备份保持完整，所有新表均回退', t => {
  const f = isolated(t)
  const db = f.db()
  setMeta(db,'SCHEMA_VERSION','4')
  setMeta(db,'other','尚未改动')
  db.exec(`CREATE TRIGGER fail_version BEFORE UPDATE ON meta
    WHEN NEW.key='SCHEMA_VERSION' BEGIN SELECT RAISE(ABORT,'blocked'); END`)
  assert.throws(()=>migrate(db,f.root),/迁移 4 → 5 失败/u)
  assert.equal(getMeta(db,'SCHEMA_VERSION'),'4')
  assert.equal(getMeta(db,'other'),'尚未改动')
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'notebook_%'").get().n,0)
  const backup = f.readonly(join(f.root,'backups',readdirSync(join(f.root,'backups'))[0]))
  assert.equal(getMeta(backup,'SCHEMA_VERSION'),'4')
  assert.equal(getMeta(backup,'other'),'尚未改动')
})

test('两个连接交错保存，过期修改和删除返回冲突，删除最高号后编号不回退', t => {
  const f = isolated(t)
  let time = 50
  const a = createNotebook({store:f.db(),now:()=>time})
  const b = createNotebook({store:f.db(),now:()=>time})
  const one = a.write('天光',{book:'画集'})
  const old = b.read(one.id)
  time = 60
  const two = a.update(one.id,{text:'天光渐亮',favorite:true,pinned:true},1)
  assert.equal(two.version,2)
  assert.equal(two.touched,60)
  assert.equal(b.update(one.id,{title:'过时编辑'},old.version).code,'conflict')
  assert.equal(b.remove(one.id,old.version).code,'conflict')
  for (const v of [0,-1,1.5,'2',null]) {
    assert.equal(b.update(one.id,{book:'新'},v).code,'invalid')
    assert.equal(b.remove(one.id,v).code,'invalid')
  }
  assert.deepEqual(b.read(one.id),two)
  assert.equal(b.update(one.id,{source:'lianxi'},2).code,'invalid')
  assert.equal(b.update(one.id,{kind:'draft'},2).code,'invalid')
  assert.equal(b.remove(one.id,2),true)
  assert.equal(a.read(one.id),null)
  assert.equal(a.update(one.id,{title:'改'},2),null)
  assert.equal(a.remove(one.id,2),false)
  assert.equal(b.write('下一篇').id,'n2')
  assert.equal(a.write('再下一篇').id,'n3')
})

test('已有画稿保留原作者，鲢汐画稿只改收藏置顶，旧用户稿不可换作者', t => {
  const f = isolated(t)
  const store = f.db()
  ensureNotebookSchema(store)
  // 老版本的作者字段仅表示历史来源。直接装入旧行，独立于新稿的作者证明。
  const seed = store.prepare("INSERT INTO notebook_entries(seq,book,title,text,at,touched,pinned,favorite,version,source,kind) VALUES(?,'画稿','春山',?,10,12,0,0,2,?,'draft')")
  seed.run(1,'  小舟和山影  ','lianxi')
  seed.run(2,'用户的旧画稿','owner')
  const nb = createNotebook({store,now:()=>15})
  const old = nb.read('n1')
  assert.equal(nb.write('用户新稿',{kind:'draft'}).code,'invalid')
  assert.equal(nb.write('自行指定作者',{kind:'draft',source:'lianxi'},Symbol()).code,'invalid')
  assert.equal(nb.count(),2)
  for (const patch of [{book:'另一本'},{title:'改名'},{text:old.text},{text:'换画',favorite:true},{book:'画稿',pinned:true}]) {
    assert.equal(nb.update(old.id,patch,2).code,'read-only')
    assert.deepEqual(nb.read(old.id),old,'不可部分执行混合补丁')
  }
  assert.equal(nb.edit(old.id,'换一幅',{favorite:true}).code,'read-only')
  assert.equal(nb.update(old.id,{pinned:'true'},2).code,'invalid')
  store.exec(`CREATE TRIGGER forbid_draft_text BEFORE UPDATE OF book,title,text ON notebook_entries
    WHEN OLD.source='lianxi' AND OLD.kind='draft' BEGIN SELECT RAISE(ABORT,'immutable'); END`)
  const marked = nb.update(old.id,{favorite:true,pinned:true},2)
  assert.deepEqual(marked,{...old,favorite:true,pinned:true,touched:15,version:3})
  const another = createNotebook({store:f.db()})
  assert.deepEqual(another.read(old.id),marked)
  assert.equal(another.update(old.id,{favorite:false},2).code,'conflict')
  assert.equal(another.remove(old.id,2).code,'conflict')
  assert.equal(another.remove(old.id,3),true)
  assert.equal(nb.read(old.id),null)
  assert.equal(nb.update('n2',{source:'lianxi'},2).code,'invalid')
  assert.equal(nb.update('n2',{text:'用户仍可处理旧稿'},2).source,'owner')
  assert.equal(nb.read('n2').kind,'draft')
  assert.equal(nb.write('新笔记').id,'n3')
})

test('v5 画稿升级只承接有匹配原始回执的作品，旧手改稿和用户稿仍可查阅', t => {
  const f = isolated(t)
  const db = f.db()
  setMeta(db,'SCHEMA_VERSION','5')
  ensureNotebookSchema(db)
  ensureStudioSchema(db)
  const add = db.prepare(`INSERT INTO notebook_entries(seq,book,title,text,at,touched,pinned,favorite,version,source,kind)
    VALUES(?,'画稿',?,?,10,12,0,0,2,?,'draft')`)
  const receipt = db.prepare(`INSERT INTO studio_requests(request_id,kind,fingerprint,state,result_id,created,updated)
    VALUES(?,'note',?,'succeeded',?,10,10)`)
  function oldPage(n,title,text,original,source='lianxi') {
    add.run(n,title || text,text,source)
    if (!original) return
    // v5 按旧版传入的空标题和未传入的星标、置顶计算摘要。
    const input = JSON.stringify([source,'draft','画稿',title,original,null,null])
    receipt.run('legacy-receipt-000-'+n,createHash('sha256').update(input).digest('hex'),'n'+n)
  }
  oldPage(1,'','春山听雨','春山听雨')
  oldPage(2,'手改稿','改过的文字','改之前的文字')
  oldPage(3,'用户稿','小路','小路','owner')
  oldPage(4,'无回执','花窗')
  f.close(db)
  let b = f.brain()
  const pending = () => b.studio.run({action:'drafts.list'}).items.map(x=>x.id)
  assert.equal(getMeta(b.store,'SCHEMA_VERSION'),String(SCHEMA_VERSION))
  assert.equal(b.notebook.count(),4)
  assert.deepEqual(pending(),['n1'])
  assert.equal(b.notebook.read('n2').text,'改过的文字')
  assert.equal(b.notebook.read('n3').source,'owner')
  assert.equal(b.notebook.read('n4').text,'花窗')
  assert.equal(b.notebook.update('n1',{favorite:true,pinned:true},2).version,3)
  f.close(b.store)
  b = f.brain()
  assert.deepEqual(pending(),['n1'])
  assert.equal(b.studio.run({action:'drafts.get',id:'n1'}).draft.version,3)
  b.store.prepare('UPDATE notebook_entries SET text=? WHERE seq=1').run('被覆盖的画稿')
  assert.deepEqual(pending(),[])
  assert.equal(b.studio.run({action:'drafts.get',id:'n1'}).reason,'not-artist')
  assert.equal(b.notebook.count(),4)
})

test('仅当数据库没有编号标志且没有明细时导入，损坏输入不能抢占导入机会', t => {
  const f = isolated(t)
  const store = f.db()
  ensureNotebookSchema(store)
  ensureNotebookSchema(store)
  const nb = createNotebook({store})
  for (const s of [undefined,{}, {pieces:'x'}, {pieces:[null,{id:'n0',text:'错号'},{id:'n2',text:'  '},
    {id:'n'+('9'.repeat(100)),text:'溢出'},{id:'n3',text:'超'.repeat(20001)}]}]) {
    assert.equal(nb.loadState(s),false)
    assert.equal(rows(store),0)
  }
  const mixed = {nextId:2,pieces:[
    null, {id:'n02',text:'无效'}, {...legacy.pieces[0]}, {id:'n2',text:'重号不可覆盖'},
    {id:'n3',text:'太'.repeat(20001)}, {id:'n10',text:'保留正文',book:{},title:'\x00'},
  ]}
  assert.equal(nb.loadState(mixed),true)
  assert.equal(rows(store),2)
  assert.equal(nb.read('n2').text,'旧本子的风铃')
  assert.equal(nb.read('n10').text,'保留正文')
  assert.equal(nb.loadState(legacy),false)
  store.exec('DELETE FROM notebook_meta')
  const second = createNotebook({store})
  assert.equal(second.loadState(legacy),false,'缺标记但有明细时也不能覆盖')
  assert.ok(second.remove('n10',1))
  assert.equal(second.write('新的一页').id,'n11')
})

test('导入中途失败事务回滚，恢复写入后重试原批次，不被其他快照替换', t => {
  const f = isolated(t)
  const store = f.db()
  const nb = createNotebook({store})
  store.exec(`CREATE TRIGGER block_meta BEFORE INSERT ON notebook_meta
    BEGIN SELECT RAISE(ABORT,'metadata blocked'); END`)
  assert.throws(()=>nb.loadState(legacy),/metadata blocked/u)
  assert.equal(rows(store),0,'写入一半失败不能留下孤立明细')
  assert.equal(store.prepare('SELECT count(*) AS n FROM notebook_meta').get().n,0)
  assert.throws(()=>nb.write('不应覆盖失败的导入'),/尚未导入/u)
  assert.throws(()=>nb.state(),/metadata blocked/u)
  store.exec('DROP TRIGGER block_meta')
  assert.equal(nb.loadState({pieces:[],nextId:41}),true)
  assert.equal(nb.read('n2').text,'旧本子的风铃')
  assert.equal(nb.write('下一篇').id,'n8')
})

test('导入失败后，工作室写入及回执回滚都不能吞掉旧快照，独立快照重试成功才放行', t => {
  const f = isolated(t)
  const store = f.db()
  const nb = createNotebook({store})
  store.exec('PRAGMA query_only=ON')
  assert.throws(()=>nb.loadState(legacy))
  assert.throws(()=>nb.state(),'不可把空本子存成新快照')
  store.exec('PRAGMA query_only=OFF; SAVEPOINT studio_write')
  try {
    assert.throws(()=>nb.write('先到的新页'),/尚未导入/u)
    assert.throws(()=>nb.update('n2',{favorite:true},1),/尚未导入/u)
    assert.throws(()=>nb.remove('n2',1),/尚未导入/u)
    assert.equal(rows(store),0)
  } finally { store.exec('ROLLBACK TO studio_write; RELEASE studio_write') }
  assert.deepEqual(nb.state(),{stored:true,nextId:8})
  assert.equal(nb.read('n2').text,'旧本子的风铃')
  assert.equal(nb.write('成功后的新页').id,'n8')
})

test('只改置顶与收藏应保留旧页原始缩进和换行', t => {
  const f = isolated(t)
  const nb = createNotebook({store:f.db()})
  const text = '  风穿过树林\n  吹响了风铃\n'
  assert.equal(nb.loadState({pieces:[{id:'n1',text}]}),true)
  assert.equal(nb.update('n1',{pinned:true,favorite:true},1).text,text)
  assert.equal(nb.snapshot().totalChars,text.length)
})

test('空本子也记住旧编号。旧快照重入、只读连接均不覆盖数据库', t => {
  const f = isolated(t)
  const nb = createNotebook({store:f.db()})
  assert.equal(nb.loadState({pieces:[],nextId:41}),true)
  assert.equal(nb.loadState(legacy),false)
  const one = nb.write('需要保留')
  assert.equal(one.id,'n41')
  const reader = createNotebook({store:f.readonly()})
  assert.equal(reader.loadState(legacy),false)
  assert.throws(()=>reader.update(one.id,{text:'不会成功'},1))
  assert.throws(()=>reader.write('不会成功'))
  assert.throws(()=>reader.remove(one.id,1))
  assert.deepEqual(nb.read(one.id),one)
  assert.deepEqual(reader.read(one.id),one)
  assert.equal(nb.write('编号连续').id,'n42')
})

test('满额拒绝新建或扩写，不挤掉已有页面；释放容量后方可继续', t => {
  const f = isolated(t)
  const nb = createNotebook({store:f.db(),now:()=>0})
  const {pieces,totalChars} = NOTEBOOK_LIMITS
  const one = nb.write('甲'.repeat(totalChars-1))
  nb.write('乙')
  assert.equal(nb.write('丙').code,'capacity')
  assert.equal(nb.update(one.id,{text:'甲'.repeat(totalChars)},1).code,'capacity')
  assert.deepEqual(nb.read(one.id),one)
  assert.equal(nb.snapshot().totalChars,totalChars)
  assert.ok(nb.update(one.id,{text:'缩短'},1).id)
  for (let i=2;i<pieces;i++) assert.equal(nb.write('短').id,'n'+(i+1))
  assert.equal(nb.write('满了').code,'capacity')
  const again = createNotebook({store:f.db()})
  assert.equal(again.list().length,pieces)
  assert.equal(again.read(one.id).text,'缩短')
  assert.equal(again.remove('n'+pieces,1),true)
  assert.equal(again.write('补入').id,'n'+(pieces+1))
})

test('写入后进程直接退出，不跑停机或快照钩子，重启仍能恢复版本、来源和编号', t => {
  const f = isolated(t)
  const code = `
    import { createBrain } from '${new URL('../src/core/brain.js',import.meta.url).href}'
    const b = createBrain({ dataRoot:process.argv[1], now:()=>123, chatFetch:()=>{ throw new Error('offline') } })
    Object.assign(b.config,{modelEnabled:false,embedMode:'off',creativeNotesEnabled:true})
    const windowId='web:crash-test'
    await b.receive({windowId,source:'human',eventId:'crash-turn',payload:'今天看到了山茶花。'})
    if (b.jotIdea(windowId,{kind:'draft',text:'山茶的画稿'})!=='saved') process.exit(72)
    const p = b.notebook.read('n1')
    b.notebook.update(p.id,{favorite:true},1)
    const deleted = b.notebook.write('要删除的旧页')
    b.notebook.remove(deleted.id,1)
    process.exit(73)
  `
  const result = spawnSync(process.execPath,['--input-type=module','--eval',code,f.root],
    {encoding:'utf8',timeout:15000})
  assert.equal(result.status,73,result.stderr)
  const b = f.brain()
  assert.equal(b.watchdog.restore().ok,false)
  assert.equal(b.notebook.read('n1').text,'山茶的画稿')
  assert.equal(b.notebook.read('n1').favorite,true)
  assert.equal(b.notebook.read('n1').source,'lianxi')
  assert.equal(b.notebook.read('n1').kind,'draft')
  assert.equal(b.notebook.read('n1').version,2)
  assert.equal(b.notebook.read('n2'),null)
  assert.equal(b.notebook.write('继续记').id,'n3')
})
