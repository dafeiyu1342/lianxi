// src/core/rolling-backup.test.js
// 三格滚动全量备份（规格 v1.3 Q4）。
//
// 验收：V6（全 dataRoot 恢复）、V10（三格快照一致）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, renameSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createRollingBackup } from './rolling-backup.js'
import { openStore } from './store.js'
import { boot } from '../index.js'

const cp = (store) => store.exec('PRAGMA wal_checkpoint(TRUNCATE)')

function makeRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-rb-'))
  const store = openStore(dir)
  store.exec("INSERT INTO meta (key, value) VALUES ('k', 'v1')")
  writeFileSync(join(dir, 'note.txt'), 'hello')
  return { dir, store }
}

const cleanup = (dir) => {
  rmSync(dir, { recursive: true, force: true })
  rmSync(`${dir}.backup`, { recursive: true, force: true })
  rmSync(`${dir}.recovered`, { recursive: true, force: true })
}

test('V6：备份覆盖整个 dataRoot（sqlite + 普通文件），恢复后数据回来', () => {
  const { dir, store } = makeRoot()
  const rb = createRollingBackup({ dataRoot: dir, checkpoint: () => cp(store) })
  try {
    rb.backup()
    // 备份后改数据
    store.exec("UPDATE meta SET value = 'v2' WHERE key = 'k'")
    writeFileSync(join(dir, 'note.txt'), 'changed')
    store.close()

    assert.equal(rb.restore(0).ok,false)
    assert.equal(rb.restore(0,dir).ok,false)
    const r = rb.restore(0,dir+'.recovered')
    assert.equal(r.ok, true)
    assert.equal(readFileSync(join(dir,'note.txt'),'utf8'),'changed')
    const store2 = openStore(dir+'.recovered')
    const v = store2.prepare("SELECT value FROM meta WHERE key = 'k'").get().value
    assert.equal(v, 'v1', 'sqlite 数据回到备份那一刻')
    assert.equal(readFileSync(join(dir+'.recovered', 'note.txt'), 'utf8'), 'hello', '普通文件回到备份那一刻')
    store2.close()
  } finally { cleanup(dir) }
})

test('三格滚动：备份超过 3 次，最旧的被覆盖，始终只有 3 个槽位', () => {
  const { dir, store } = makeRoot()
  const rb = createRollingBackup({ dataRoot: dir, slots: 3, checkpoint: () => cp(store) })
  try {
    rb.backup()
    rb.backup()
    rb.backup()
    assert.equal(rb.list().filter((x) => x.ok).length, 3, '三个槽位都写满')
    rb.backup()   // 第 4 次：覆盖 slot-0
    const l = rb.list()
    assert.equal(l.filter((x) => x.ok).length, 3, '还是三个槽位，没有越滚越多')
    assert.equal(l.length, 3)
  } finally { cleanup(dir) }
})

test('巡检只读，槽位随配置变化，缺失、元数据不符或异常库头不能报有效', () => {
  const {dir,store}=makeRoot()
  let slots=1
  const rb=createRollingBackup({dataRoot:dir,slots:()=>slots,checkpoint:()=>cp(store)})
  try {
    assert.equal(rb.list()[0].valid,false)
    assert.equal(existsSync(rb.backupRoot()),false)
    const {file}=rb.backup()
    slots=4
    assert.deepEqual(rb.list().map(s=>s.valid),[true,false,false,false])
    const inner=join(file,'.backup-meta.json'), text=readFileSync(inner,'utf8')
    writeFileSync(inner,JSON.stringify({...JSON.parse(text),slot:1}))
    assert.equal(rb.list()[0].ok,true)
    assert.equal(rb.list()[0].valid,false)
    writeFileSync(inner,text)
    writeFileSync(join(file,'state.db'),Buffer.alloc(4096))
    assert.equal(rb.list()[0].valid,false)
  } finally { store.close(); cleanup(dir) }
})

test('根目录末尾斜杠不嵌套备份，重启后优先空槽再换最旧的槽', () => {
  const {dir,store}=makeRoot()
  let clock=10
  const start=()=>createRollingBackup({dataRoot:dir+'/',store,now:()=>clock++})
  try {
    assert.equal(start().restore,undefined)
    assert.equal(start().backupRoot(),dir+'.backup')
    for (const i of [0,1,2,0,1]) assert.equal(start().backup().slot,i)
    assert.deepEqual(start().list().map(r=>r.at),[13,14,12])
    assert.equal(existsSync(join(dir,'.backup')),false)
  } finally {store.close(); cleanup(dir)}
})

test('快照包含 WAL 中已提交的值，写入失败或新槽有残余 WAL 时上一份仍可读', () => {
  const {dir,store}=makeRoot()
  const rb=createRollingBackup({dataRoot:dir,store,slots:1})
  try {
    const {file}=rb.backup()
    assert.equal(existsSync(join(file,'state.db-wal')),false)
    store.exec("BEGIN; UPDATE meta SET value='uncommitted' WHERE key='k'")
    assert.throws(()=>rb.backup())
    store.exec('ROLLBACK')
    const partial={prepare:sql=>({run(dest) {
      store.prepare(sql).run(dest)
      writeFileSync(dest+'-wal','interrupted')
    }})}
    assert.throws(()=>createRollingBackup({dataRoot:dir,store:partial,slots:1}).backup(),/初检失败/)
    assert.equal(rb.list()[0].valid,true)
    const old=new DatabaseSync(join(file,'state.db'),{readOnly:true})
    try {assert.equal(old.prepare("SELECT value FROM meta WHERE key='k'").get().value,'v1')}
    finally {old.close()}
  } finally {store.close(); cleanup(dir)}
})

test('V10：三格快照一致——三个槽位各自能独立恢复，且内容相同', () => {
  const { dir, store } = makeRoot()
  const rb = createRollingBackup({ dataRoot: dir, checkpoint: () => cp(store) })
  try {
    // 同一状态下连拍三格
    rb.backup()
    rb.backup()
    rb.backup()
    const stamp = Date.now()
    writeFileSync(join(dir, 'stamp.txt'), String(stamp))
    store.close()

    // 分别从三个槽位恢复，读到同一个 note.txt
    for (let i = 0; i < 3; i++) {
      const dest=dir+'.recovered'
      const r = rb.restore(i,dest)
      assert.equal(r.ok, true, `slot-${i} 能恢复`)
      assert.equal(readFileSync(join(dest, 'note.txt'), 'utf8'), 'hello', `slot-${i} 的 note.txt 一致`)
      rmSync(dest,{recursive:true})
    }
  } finally { cleanup(dir) }
})

test('轮换时旧槽已移开，仍可按原回执读取；未提交的新目录不能冒充旧槽',()=>{
  const {dir,store}=makeRoot()
  try {
    const rb=createRollingBackup({dataRoot:dir,store,slots:1})
    const {file,at}=rb.backup()
    const temp=join(rb.backupRoot(),'.writing-sample')
    mkdirSync(temp)
    renameSync(file,join(temp,'previous'))
    assert.equal(rb.list()[0].valid,true)
    assert.equal(rb.list()[0].at,at)
    assert.equal(rb.list()[0].dir,join(temp,'previous'))
    mkdirSync(file)
    assert.equal(rb.list()[0].dir,join(temp,'previous'))
    assert.equal(rb.backup().file,file)
    assert.equal(rb.list()[0].dir,file)
  } finally {store.close();cleanup(dir)}
})

test('恢复在两次改名之间中断时，拒绝将缺失的实例当新库启动',()=>{
  const {dir,store}=makeRoot()
  store.close()
  const broken=dir+'.broken.20261226-010000'
  renameSync(dir,broken)
  try {
    assert.throws(()=>boot({dataRoot:dir}),/恢复/)
    assert.throws(()=>openStore(dir),/恢复/)
    assert.equal(existsSync(dir),false)
    assert.equal(readFileSync(join(broken,'note.txt'),'utf8'),'hello')
  } finally {cleanup(dir);cleanup(broken)}
})

test('原子写：备份到一半崩溃（.tmp 残留）不算数，正式槽位不坏', () => {
  const { dir, store } = makeRoot()
  const rb = createRollingBackup({ dataRoot: dir, checkpoint: () => cp(store) })
  try {
    rb.backup()
    const l0 = rb.list()
    assert.equal(l0[0].ok, true)
    // 模拟一个半截的 .tmp（备份写到一半进程死了）
    const tmpDir = `${dir}.backup/slot-1.tmp`
    mkdirSync(tmpDir, { recursive: true })
    writeFileSync(join(tmpDir, 'half.txt'), 'x')
    // list 不该把 .tmp 当正式槽位
    const l = rb.list()
    assert.equal(l.filter((x) => x.ok).length, 1, '.tmp 不算正式槽位')
  } finally { cleanup(dir) }
})

// ---------- 接线：tickAll 到点触发全量备份（规格 v1.3 Q4 + Q5 脑心跳不变） ----------

import { createBrain } from './brain.js'

test('Q4 接线：tickAll 到点（≥backupIntervalHours）触发全量备份', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-rb-brain-'))
  const brain = createBrain({ dataRoot: dir })
  try {
    brain.config.backupIntervalHours = 0   // 立即触发（每次心跳都备份）
    await brain.tickAll({ at: Date.now() + 60e3 })
    const list = brain.rollingBackup.list()
    assert.equal(list.filter((x) => x.ok).length, 1, '心跳到点后出现了 slot-0')
  } finally { cleanup(dir) }
})

test('Q4 接线：没到点不触发备份', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-rb-brain2-'))
  const brain = createBrain({ dataRoot: dir })
  try {
    brain.config.backupIntervalHours = 12   // 12h 才备份
    await brain.tickAll({ at: Date.now() + 60e3 })   // 只过了 1 分钟
    const list = brain.rollingBackup.list()
    assert.equal(list.filter((x) => x.ok).length, 0, '没到 12h 不备份')
  } finally { cleanup(dir) }
})

test('Q4 接线：backupEnabled 关掉不备份', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-rb-brain3-'))
  const brain = createBrain({ dataRoot: dir })
  try {
    brain.config.backupEnabled = false
    brain.config.backupIntervalHours = 0
    await brain.tickAll({ at: Date.now() + 60e3 })
    const list = brain.rollingBackup.list()
    assert.equal(list.filter((x) => x.ok).length, 0, '开关关了不备份')
  } finally { cleanup(dir) }
})


test('中断轮换只在同槽成功替换后清理原封未动的自有暂存，损坏的和无主的一律保留',()=>{
  const {dir,store}=makeRoot()
  let tick=1,slots=1
  const rb=createRollingBackup({dataRoot:dir,store,slots:()=>slots,now:()=>tick++})
  const root=rb.backupRoot()
  const files=()=>readdirSync(root).filter(n=>n.startsWith('.writing-'))
  function interrupt(edge) {
    const prior=new Set(files())
    const out=spawnSync(process.execPath,['--input-type=module','-e',`
      import fs from 'node:fs'
      import {syncBuiltinESMExports} from 'node:module'
      import {DatabaseSync} from 'node:sqlite'
      import {join} from 'node:path'
      const [src,dataRoot,edge,tick]=process.argv.slice(1),rename=fs.renameSync
      const target=join(dataRoot+'.backup','slot-0')
      fs.renameSync=(a,b)=>{
        if(edge==='meta' && b===target+'.meta.json')process.exit(73)
        rename(a,b)
        if(edge==='move' && a===target)process.exit(73)
      }
      syncBuiltinESMExports()
      const {createRollingBackup}=await import(src)
      const store=new DatabaseSync(join(dataRoot,'state.db'))
      createRollingBackup({dataRoot,store,slots:1,now:()=>Number(tick)}).backup()
    `,new URL('./rolling-backup.js',import.meta.url).href,dir,edge,String(tick++)],{env:{},timeout:15000})
    assert.equal(out.status,73)
    const fresh=files().filter(name=>!prior.has(name))
    assert.equal(fresh.length,1)
    return join(root,fresh[0])
  }
  try {
    rb.backup()
    const unknown=mkdtempSync(join(root,'.writing-'))
    writeFileSync(join(unknown,'kept'),'original')
    const moved=interrupt('move')
    assert.equal(rb.list()[0].dir,join(moved,'previous'))
    slots=2
    assert.equal(rb.backup().slot,1)
    assert.equal(rb.list()[0].dir,join(moved,'previous'))
    slots=1
    store.exec('BEGIN IMMEDIATE')
    try { assert.throws(()=>rb.backup()) } finally { store.exec('ROLLBACK') }
    assert.ok(rb.list()[0].valid && existsSync(join(moved,'previous','state.db')))
    rb.backup()
    assert.ok(!existsSync(moved) && rb.list()[0].valid)
    const published=interrupt('meta')
    const repeated=interrupt('meta')
    const changed=interrupt('meta')
    writeFileSync(join(changed,'previous','keep.txt'),'untouched')
    const linked=interrupt('meta')
    if (process.platform==='win32') mkdirSync(join(linked,'unexpected'))
    else symlinkSync(join(dir,'note.txt'),join(linked,'previous','link'))
    assert.ok(rb.list()[0].valid)
    rb.backup()
    assert.ok(rb.list()[0].valid && !existsSync(published) && !existsSync(repeated))
    assert.equal(readFileSync(join(changed,'previous','keep.txt'),'utf8'),'untouched')
    assert.equal(readFileSync(join(unknown,'kept'),'utf8'),'original')
    assert.ok(existsSync(linked))
    if (process.platform!=='win32') assert.equal(readFileSync(join(linked,'previous','link'),'utf8'),'hello')
  } finally {store.close();cleanup(dir)}
})
