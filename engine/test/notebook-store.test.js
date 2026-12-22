// 全部用隔离的合成本子。故障注入只针对临时 SQLite，不读取真实用户数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createBrain } from '../src/core/brain.js'
import { openStore, getMeta, setMeta } from '../src/core/store.js'
import { migrate } from '../src/core/version.js'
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
    Object.assign(b.config,{modelEnabled:false,embedMode:'off',sleepEnabled:false,backupEnabled:false})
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

test('真实 v4 数据目录先备份，首次恢复旧快照，后续编辑和删空均不受旧快照影响', t => {
  const f = isolated(t)
  const old = f.db()
  setMeta(old,'SCHEMA_VERSION','4')
  setMeta(old,'other','保留相邻数据')
  f.close(old)
  mkdirSync(join(f.root,'snapshots'))
  const snapshot = join(f.root,'snapshots','snapshot-000000000000001-0000.json')
  writeFileSync(snapshot,JSON.stringify({at:100,notebook:legacy}))
  let b = f.brain()
  assert.equal(getMeta(b.store,'SCHEMA_VERSION'),'5')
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
  assert.equal(b.notebook.write('鲢汐的私人画稿',{kind:'draft',source:'lianxi'}).id,'n8')
  assert.equal(b.memory.count(),0,'本子不写入普通记忆')
  f.close(b.store)
  b = f.brain()
  assert.deepEqual(b.notebook.read('n2'),edited,'未新拍快照也应立即持久化')
  assert.equal(b.watchdog.restore().ok,true)
  assert.deepEqual(b.notebook.read('n2'),edited)
  assert.equal(b.notebook.read('n8').source,'lianxi')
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
  const one = a.write('天光',{book:'画集',kind:'draft',source:'lianxi'})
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
  assert.equal(b.update(one.id,{source:'owner'},2).code,'invalid')
  assert.equal(b.update(one.id,{kind:'note'},2).code,'invalid')
  assert.equal(b.remove(one.id,2),true)
  assert.equal(a.read(one.id),null)
  assert.equal(a.update(one.id,{title:'改'},2),null)
  assert.equal(a.remove(one.id,2),false)
  assert.equal(b.write('下一篇').id,'n2')
  assert.equal(a.write('再下一篇').id,'n3')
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
    const p = b.notebook.write('山茶的画稿',{ source:'lianxi',kind:'draft' })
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
