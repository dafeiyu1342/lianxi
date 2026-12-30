// src/core/snapshot-incremental.test.js
// P2：增量快照。
//
// 要证明的是：省下来的是真的省（体积），而且省了之后恢复出来的东西一个字都没变（保真）、
// 坏了/缺了能退回（不比原来更脆）。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, unlinkSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { createWatchdog, splitParts, joinParts, CHUNK } from './watchdog.js'
import { createBrain } from './brain.js'
import { createTunnel } from '../memory/tunnel.js'
import { createRecall } from '../memory/recall.js'

const root = () => mkdtempSync(join(tmpdir(), 'lianxi-incr-'))

/** 一个只带必要接口的假大脑：tunnel 的状态由测试直接控制，其余是固定的小东西。 */
function fakeBrain() {
  const tun = { nodes: [], tunnels: [], development: { a: 1 } }
  const mood = { mood: 0 }
  return {
    tun, mood,
    emotion: { snapshot: () => ({ ...mood }), loadState: (s) => { mood.mood = s.mood } },
    neurochem: { snapshot: () => ({ da: 0.5 }) },
    clock: { snapshot: () => ({ last: 1 }) },
    loop: { status: () => ({ desires: [] }) },
    experience: { state: () => ({ head: { revision: 0 } }), loadState() {} },
    tunnel: {
      state: () => JSON.parse(JSON.stringify(tun)),
      loadState: (s) => { tun.nodes = s.nodes; tun.tunnels = s.tunnels; tun.development = s.development },
    },
  }
}
const items = (n, tag = 'x') => Array.from({ length: n }, (_, i) => ({ id: `${tag}${i}`, text: `第${i}条记忆，内容比较长一点，好让体积有点分量……` }))
const names = (dir) => readdirSync(join(dir, 'snapshots')).filter((f) => f.endsWith('.json')).sort()

test('切块 / 拼回：各种形状往返一致（空、小、正好 CHUNK、CHUNK+1、多个大数组、嵌套、非对象）', () => {
  const shapes = {
    空对象: {},
    小对象: { a: 1, b: [1, 2, 3], c: { d: 'x' } },
    正好一块: { arr: items(CHUNK) },
    多一个: { arr: items(CHUNK + 1) },
    两个大数组: { a: items(CHUNK * 2 + 5, 'a'), b: items(CHUNK + 3, 'b'), small: [1] },
    带下划线字段: { __weird: 1, arr: items(CHUNK + 1) },
    字符串: 'hello',
    数字: 42,
    数组本身: [1, 2, 3],
  }
  for (const [label, state] of Object.entries(shapes)) {
    const parts = splitParts('s', state)
    assert.deepEqual(joinParts('s', JSON.parse(JSON.stringify(parts))), state, label)
  }
  assert.deepEqual(splitParts('s', null), {}, 'null 不产生块')
  assert.equal(Object.keys(splitParts('s', { arr: items(CHUNK) })).length, 1, '正好一块不切')
  assert.equal(Object.keys(splitParts('s', { arr: items(CHUNK + 1) })).length, 3, '多一个就切成两块 + 主块')
})

test('拼回：缺了一块 / 块数写坏 → 返回 undefined（这份不能用），不拼出残缺的东西', () => {
  const parts = splitParts('s', { arr: items(CHUNK * 2 + 1) })
  delete parts['s#arr#1']
  assert.equal(joinParts('s', parts), undefined)
  assert.equal(joinParts('s', { s: { __chunks: { arr: -1 } } }), undefined)
  assert.equal(joinParts('s', { s: { __chunks: { arr: 'x' } } }), undefined)
  assert.equal(joinParts('s', {}), undefined, '主块都没有')
})

test('体积：精神网很大、只有情绪动了 → 增量只有整份的一点点；恢复出来的和整份一致', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(1200)
    b.tun.tunnels = Array.from({ length: 5000 }, (_, i) => ({ a: `x${i}`, b: `x${(i + 1) % 1200}`, length: 3, width: 1 }))
    const w = createWatchdog({ dataRoot: dir, brain: b })
    w.snapshot()
    const full = w.stats()
    assert.equal(full.kind, 'full')
    b.mood.mood = 0.4                                     // 只有情绪变了
    w.snapshot()
    const d = w.stats()
    assert.equal(d.kind, 'delta')
    assert.ok(d.bytes < full.bytes * 0.02, `增量 ${d.bytes} 字节，整份 ${full.bytes}`)
    assert.equal(d.changed, 1, '只变了 1 块（emotion）')
    assert.ok(Math.abs(d.fullBytes - full.bytes) < 50, '同样的内容整份要多大也记下来了（只差情绪那几个字符）')

    const b2 = fakeBrain()
    const w2 = createWatchdog({ dataRoot: dir, brain: b2 })
    assert.equal(w2.restore().ok, true)
    assert.equal(b2.mood.mood, 0.4, '增量里的变化回来了')
    assert.deepEqual(b2.tun, b.tun, '没变的大块（来自整份）也一个字不差')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('只改了几条记忆 → 增量里只有受影响的那几块，不是整个精神网', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK * 8)                        // 8 块
    const w = createWatchdog({ dataRoot: dir, brain: b })
    w.snapshot()
    b.tun.nodes[CHUNK * 3 + 5].text = '被改过'              // 落在第 4 块
    w.snapshot()
    const d = w.stats()
    assert.equal(d.kind, 'delta')
    assert.equal(d.changed, 1, '只有 tunnel#nodes#3 这一块')
    const file = readdirSync(join(dir, 'snapshots')).sort().pop()
    const raw = JSON.parse(readFileSync(join(dir, 'snapshots', file), 'utf8'))
    assert.deepEqual(Object.keys(raw.parts), ['tunnel#nodes#3'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('保真：一连串变化（增、改、删、缩小到少于原来的块数）→ 每一份都能恢复成当时的样子', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    const w = createWatchdog({ dataRoot: dir, brain: b, fullEvery: 4, keep: 50 })
    const expected = []
    const steps = [
      () => { b.tun.nodes = items(CHUNK * 3 + 10) },                         // 起步
      () => { b.tun.nodes.push(...items(20, 'n')) },                          // 增
      () => { b.tun.nodes[7].text = '改了' },                                  // 改
      () => { b.tun.nodes.splice(10, 5) },                                    // 删（后面的整体前移，多块跟着变）
      () => { b.tun.nodes = b.tun.nodes.slice(0, 100) },                      // 缩到不足一块（块数从 4 变 0）
      () => { b.tun.nodes = items(CHUNK * 2, 'z') },                          // 又长回来
      () => { b.tun.development = { a: 2, b: { c: [1, 2] } } },               // 小字段
      () => { b.tun.tunnels = Array.from({ length: CHUNK * 2 + 3 }, (_, i) => ({ a: i })) },
    ]
    for (const step of steps) {
      step()
      b.mood.mood = Math.round((b.mood.mood + 0.1) * 100) / 100
      const file = w.snapshot()
      expected.push({ file: basename(file), tun: JSON.parse(JSON.stringify(b.tun)), mood: b.mood.mood, kind: w.stats().kind })
    }
    assert.ok(expected.some((e) => e.kind === 'full') && expected.some((e) => e.kind === 'delta'), '整份和增量都出现过')
    for (const e of expected) {
      const got = w.read(e.file)
      assert.deepEqual(got.tunnel, e.tun, `${e.file}（${e.kind}）的精神网`)
      assert.equal(got.emotion.mood, e.mood, `${e.file}（${e.kind}）的情绪`)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('每 fullEvery 份重新写一份整份；整份写出来就不再依赖更早的基底', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK * 2)
    const w = createWatchdog({ dataRoot: dir, brain: b, fullEvery: 3, keep: 50 })
    const kinds = []
    for (let i = 0; i < 9; i++) { b.mood.mood = i / 10; w.snapshot(); kinds.push(w.stats().kind) }
    assert.deepEqual(kinds, ['full', 'delta', 'delta', 'delta', 'full', 'delta', 'delta', 'delta', 'full'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('增量比整份的一半还大（变了太多）→ 直接写整份，不为省而省', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK * 2)
    const w = createWatchdog({ dataRoot: dir, brain: b })
    w.snapshot()
    b.tun.nodes = items(CHUNK * 2, 'all-new')               // 全换了
    w.snapshot()
    assert.equal(w.stats().kind, 'full')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('基底整份被删 / 被截断 → 依赖它的增量算坏的，退到上一份能恢复的；不崩', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK * 2)
    const w = createWatchdog({ dataRoot: dir, brain: b, fullEvery: 2, keep: 50 })
    const files = []
    for (let i = 0; i < 5; i++) { b.mood.mood = i / 10; files.push(basename(w.snapshot())) }
    // 种类：full, delta, delta, full, delta —— 最新一份依赖第 4 份整份
    assert.equal(w.stats().kind, 'delta')
    unlinkSync(join(dir, 'snapshots', files[3]))                  // 删掉最新增量的基底
    const b2 = fakeBrain()
    const r = createWatchdog({ dataRoot: dir, brain: b2 }).restore()
    assert.equal(r.ok, true)
    assert.equal(r.skipped, 1, '最新那份（缺基底）被跳过')
    assert.equal(r.file, files[2], '退到上一份：它依赖的是第 1 份整份，还在')
    assert.equal(b2.mood.mood, 0.2)

    // 基底被截断也一样
    writeFileSync(join(dir, 'snapshots', files[0]), '{"v":2,"kind":"full","parts":{')
    const r2 = createWatchdog({ dataRoot: dir, brain: fakeBrain() }).restore()
    assert.equal(r2.ok, false, '整份都坏了，没有能恢复的')
    assert.equal(r2.reason, 'all_snapshots_corrupt')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('增量里的 base 写成路径（想读目录外的文件）→ 不认，算坏的', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    const w = createWatchdog({ dataRoot: dir, brain: b })
    w.snapshot()
    writeFileSync(join(dir, 'snapshots', 'snapshot-999999999999999-0000.json'), JSON.stringify({ v: 2, kind: 'delta', base: '../../etc/passwd', parts: {} }))
    const r = createWatchdog({ dataRoot: dir, brain: fakeBrain() }).restore()
    assert.equal(r.ok, true)
    assert.equal(r.skipped, 1)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('修剪：只留最近 keep 份 + 它们要用的基底；剪完最新一份照样能恢复', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK * 2)
    const w = createWatchdog({ dataRoot: dir, brain: b, fullEvery: 5, keep: 4 })
    for (let i = 0; i < 23; i++) { b.mood.mood = i / 100; w.snapshot() }
    const left = names(dir)
    assert.ok(left.length <= 4 + 1, `最近 4 份 + 至多一个基底，实际 ${left.length}`)
    const b2 = fakeBrain()
    assert.equal(createWatchdog({ dataRoot: dir, brain: b2 }).restore().ok, true)
    assert.equal(b2.mood.mood, 0.22)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('重启后第一份一定是整份（内存里没有基底）；基底文件中途被删了，下一份也改写整份', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK)
    const w = createWatchdog({ dataRoot: dir, brain: b })
    w.snapshot(); b.mood.mood = 0.1; w.snapshot()
    assert.equal(w.stats().kind, 'delta')
    const w2 = createWatchdog({ dataRoot: dir, brain: b })           // 「重启」
    w2.snapshot()
    assert.equal(w2.stats().kind, 'full')
    const w2Full = w2.stats().file
    b.mood.mood = 0.2; w2.snapshot()
    assert.equal(w2.stats().kind, 'delta')
    unlinkSync(join(dir, 'snapshots', w2Full))                         // 把 w2 的基底整份删掉
    b.mood.mood = 0.3; w2.snapshot()
    assert.equal(w2.stats().kind, 'full', '基底不在了就别再写依赖它的增量')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('按块编码的整份、空增量与含删除项的增量保持 v2 字节格式',t=>{
  const dir=root(),brain=fakeBrain(),at=1710000000000
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  t.mock.method(Date,'now',()=>at)
  const field='潮汐"\\𠮷'
  brain.tun.nodes=items(CHUNK*3)
  brain.tun[field]=items(CHUNK+1)
  const w=createWatchdog({dataRoot:dir,brain,keep:3,maxDeltaRatio:1})
  const save=()=>{
    const file=w.snapshot()
    const data=readFileSync(file)
    const raw=JSON.parse(data)
    assert.deepEqual(data,Buffer.from(JSON.stringify(raw)))
    assert.equal(w.stats().bytes,data.length)
    assert.deepEqual(w.read(basename(file)).tunnel,brain.tun)
    return raw
  }
  const full=save(),base=w.stats().file
  assert.equal(full.kind,'full')
  assert.deepEqual(save(),{v:2,kind:'delta',base,at,parts:{},removed:[]})
  delete brain.tun[field]
  brain.tun.nodes[0].text='弦月\n𠮷\u0000\ud800'
  const delta=save()
  assert.equal(delta.kind,'delta')
  assert.deepEqual(delta.removed,[field+'#0',field+'#1'].map(name=>'tunnel#'+name))
  const parts={...full.parts,...delta.parts}
  for(const key of delta.removed) delete parts[key]
  assert.equal(w.stats().fullBytes,Buffer.byteLength(JSON.stringify({v:2,kind:'full',at,parts})))
})

test('重启后修剪只读标准文件头，保留窗口外的基底与窗口内所有增量',t=>{
  const dir=root(),brain=fakeBrain()
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  brain.tun.nodes=items(3*CHUNK)
  const w=createWatchdog({dataRoot:dir,brain,keep:3})
  const base=basename(w.snapshot())
  for (let i=0;i<3;i++) {
    brain.mood.mood=i/10
    w.snapshot()
    assert.equal(w.stats().kind,'delta')
  }
  const pending=names(dir).slice(-2)
  const reads=[],read=fs.readSync
  const stub=t.mock.method(fs,'readSync',(...args)=>{
    const size=read(...args)
    reads.push(size)
    return size
  })
  const whole=t.mock.method(fs,'readFileSync')
  syncBuiltinESMExports()
  const retry=createWatchdog({dataRoot:dir,brain,keep:3})
  try {
    retry.snapshot()
    assert.equal(whole.mock.callCount(),0)
    assert.equal(reads.length,pending.length)
    assert.ok(reads.every(n=>n>0 && n<=256))
  } finally {stub.mock.restore();whole.mock.restore();syncBuiltinESMExports()}
  assert.deepEqual(names(dir),[base,...pending,retry.stats().file])
  for (const [i,name] of pending.entries()) {
    assert.equal(retry.read(name).emotion.mood,(i+1)/10)
    assert.deepEqual(retry.read(name).tunnel,brain.tun)
  }
})

test('非标准字段顺序的旧增量仍保留原基底，退出保留范围后再清理',t=>{
  const dir=root(),brain=fakeBrain()
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  brain.tun.nodes=items(300)
  const w=createWatchdog({dataRoot:dir,brain,keep:2})
  const base=basename(w.snapshot())
  brain.mood.mood=.5
  const file=w.snapshot()
  const {base:source,...old}=JSON.parse(readFileSync(file,'utf8'))
  assert.equal(source,base)
  writeFileSync(file,JSON.stringify({label:'旧文件'.repeat(50),...old,base:source},null,2))
  const next=createWatchdog({dataRoot:dir,brain,keep:2})
  // 同时覆盖读取文件头后文件位置已前进、UTF-8 字符被文件头边界截断的情况。
  const read=fs.readSync
  const sequential=t.mock.method(fs,'readSync',(fd,buffer,offset,length)=>read(fd,buffer,offset,length,null))
  syncBuiltinESMExports()
  try {next.snapshot()} finally {sequential.mock.restore();syncBuiltinESMExports()}
  assert.equal(next.read(basename(file)).emotion.mood,.5)
  assert.ok(names(dir).includes(base))
  next.snapshot()
  assert.ok(!names(dir).includes(base))
})

test('无法核对旧增量依赖时保留文件并报告清理失败，下一次继续检查',t=>{
  const dir=root(),brain=fakeBrain()
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  brain.tun.nodes=items(400)
  const w=createWatchdog({dataRoot:dir,brain,keep:3})
  const base=basename(w.snapshot())
  w.snapshot()
  const file=w.snapshot()
  const next=createWatchdog({dataRoot:dir,brain,keep:3})
  const fail=()=>{throw Object.assign(Error('injected'),{code:'EIO'})}
  const block=t.mock.method(fs,'readSync',fail)
  const blockFull=t.mock.method(fs,'readFileSync',fail)
  syncBuiltinESMExports()
  let latest
  try {latest=next.snapshot()}
  finally {block.mock.restore();blockFull.mock.restore();syncBuiltinESMExports()}
  assert.equal(next.health().problem.reason,'cleanup')
  assert.equal(next.health().failures,0)
  assert.equal(next.health().lastSavedAt,next.read(basename(latest)).at)
  assert.ok(next.read(next.stats().file))
  assert.ok(names(dir).includes(base))
  next.snapshot()
  assert.deepEqual(next.read(basename(file)).tunnel,brain.tun)
  assert.equal(next.health().problem,null)
})

test('长时间：50 份快照、每份只动一点点 → 总写盘量远小于 50 份整份', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    b.tun.nodes = items(CHUNK * 6)
    b.tun.tunnels = Array.from({ length: CHUNK * 10 }, (_, i) => ({ a: i, b: i + 1, length: 3 }))
    const w = createWatchdog({ dataRoot: dir, brain: b, keep: 1000 })
    let written = 0
    let fullSize = 0
    for (let i = 0; i < 50; i++) {
      b.mood.mood = i / 100
      if (i % 7 === 0) b.tun.tunnels[i].length += 1             // 偶尔有隧道变一点
      const f = w.snapshot()
      written += statSync(f).size
      fullSize = w.stats().fullBytes
    }
    assert.ok(written < fullSize * 50 * 0.25, `写了 ${written} 字节；50 份整份要 ${fullSize * 50}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('真大脑：几百条记忆 + 说话，增量快照 → 全新实例恢复，精神网与各子系统状态一致', async () => {
  const dir = root()
  try {
    const a = createBrain({ dataRoot: dir })
    // 各不相同的记忆（相似的现在会贴合成一团、不长隧道，体量就小了）：每条用一串互不重叠的汉字
    const uniq = (i) => Array.from({ length: 8 }, (_, j) => String.fromCharCode(0x4e00 + ((i * 8 + j) % 5000))).join('')
    for (let i = 0; i < 400; i++) a.tunnel.plant(`${uniq(i)}，第${i}件事`, { id: `m${i}` })
    a.watchdog.snapshot()
    assert.equal(a.watchdog.stats().kind, 'full')
    await a.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
    a.noteReply('抱歉，我弄错了')
    a.notebook.write('记一笔')
    a.watchdog.snapshot()
    const s = a.watchdog.stats()
    assert.equal(s.kind, 'delta', '只动了一点点，该是增量')
    assert.ok(s.bytes < s.fullBytes * 0.5)

    const b = createBrain({ dataRoot: dir })
    assert.equal(b.watchdog.restore().ok, true)
    for (const k of ['tunnel', 'consequence', 'notebook', 'psyche', 'self', 'recaller']) {
      assert.equal(JSON.stringify(b[k].state()), JSON.stringify(a[k].state()), k)
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('时间戳带小数 / 倒退 / 不是数：快照文件名照样按先后排序，恢复拿到的是最新一份', () => {
  const dir = root()
  try {
    const b = fakeBrain()
    const w = createWatchdog({ dataRoot: dir, brain: b, keep: 50 })
    const realNow = Date.now
    try {
      const odd = [1796979662413.7349, 1796979662999.5, 1796979663001, NaN, 1796979664000.25]
      for (let i = 0; i < odd.length; i++) {
        Date.now = () => odd[i]
        b.mood.mood = i / 10
        w.snapshot()
      }
    } finally { Date.now = realNow }
    const files = names(dir)
    assert.deepEqual([...files].sort(), files)
    assert.ok(files.every((f) => /^snapshot-\d{15}-\d{4}\.json$/.test(f)), `文件名都是 15 位整数：${files.join(' ')}`)
    const b2 = fakeBrain()
    const r = createWatchdog({ dataRoot: dir, brain: b2 }).restore()
    assert.equal(r.ok, true)
    assert.equal(b2.mood.mood, 0.4, '拿到的是最后写的那一份，不是文件名恰好排在最后的')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('最后一拍遇到回拨，重启后同一毫秒再拍也不会覆盖或错序', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const b = fakeBrain()
  const w = createWatchdog({ dataRoot: dir, brain: b })
  let now = 1700000000000
  t.mock.method(Date, 'now', () => now)
  const first = w.snapshot()
  now -= 120_000
  b.mood.mood = 0.2
  const second = w.snapshot()
  const next = createWatchdog({ dataRoot: dir, brain: b })
  assert.ok(second > first)
  assert.equal(next.restore().restoredAt, now)
  assert.equal(b.mood.mood, 0.2)
  const third = next.snapshot()
  assert.ok(third > second)
  assert.equal(names(dir).length, 3)
})

test('基底被截断后立即重建整份，轮换不删同目录的其他文件', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const b = fakeBrain()
  b.tun.nodes = items(CHUNK + 1)
  const w = createWatchdog({ dataRoot: dir, brain: b, keep: 2 })
  const base = w.snapshot()
  const other = join(dir, 'snapshots', 'other.json')
  writeFileSync(other, 'other')
  writeFileSync(base, '{')
  b.mood.mood = 0.1
  w.snapshot()
  assert.equal(w.stats().kind, 'full')
  b.mood.mood = 0.2
  w.snapshot()
  w.snapshot()
  assert.equal(w.restore().ok, true)
  assert.equal(readFileSync(other, 'utf8'), 'other')
})

test('子系统拒绝坏快照，部分写回的值不能污染旧版只含部分字段的快照', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const b = fakeBrain()
  const w = createWatchdog({ dataRoot: dir, brain: b, fullEvery: 0 })
  writeFileSync(w.snapshot(), JSON.stringify({ at: 100, stage: { pending: 0 } }))
  b.mood.mood = 0.8
  const file = w.snapshot()
  const raw = JSON.parse(readFileSync(file))
  raw.parts.tunnel.invalid = true
  writeFileSync(file, JSON.stringify(raw))
  const load = b.tunnel.loadState
  b.tunnel.loadState = (s) => { if (s.invalid) throw new Error('格式损坏'); load(s) }
  b.mood.mood = 0
  const restored = w.restore()
  assert.equal(restored.restoredAt, 100)
  assert.equal(restored.skipped, 1)
  assert.equal(b.mood.mood, 0)
})

test('中断的临时文件撞上重启后的同一毫秒，跳号发布后再回收', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const b = fakeBrain()
  t.mock.method(Date, 'now', () => 1700000000000)
  const w = createWatchdog({ dataRoot: dir, brain: b })
  w.snapshot()
  const old = join(dir, 'snapshots', 'snapshot-001700000000000-0001.json.tmp')
  writeFileSync(old, '{')
  const next = createWatchdog({ dataRoot: dir, brain: b })
  b.mood.mood = 0.3
  const saved = next.snapshot()
  assert.ok(saved > old)
  assert.ok(!readdirSync(join(dir, 'snapshots')).includes(basename(old)))
  assert.equal(next.restore().file, basename(saved))
})

test('浮现状态直接分块落盘和旧深拷贝逐字节一致，写盘不再生成额外的全量对象',t=>{
  const fast=root(),slow=root()
  t.after(()=>{for(const p of [fast,slow])rmSync(p,{recursive:true,force:true})})
  t.mock.method(Date,'now',()=>1710000000000)
  const tunnel=createTunnel()
  tunnel.loadState({nodes:items(CHUNK*3),tunnels:[]})
  const recaller=createRecall({tunnel})
  const initial={ctx:[['x2',1000]],primed:[['x42',.3]],tips:[{id:'x3',cue:'潮声'}],
    inhibitions:items(CHUNK*3-1).map(({id},i)=>({kind:'compete',from:id,to:'x'+(i+1),strength:.3,ctx:['x2']}))}
  recaller.loadState(initial)
  const legacy=createWatchdog({dataRoot:slow,brain:{...fakeBrain(),recaller:{state:recaller.state}}})
  const direct=createWatchdog({dataRoot:fast,brain:{...fakeBrain(),recaller}})
  const read=t.mock.method(recaller,'state')
  const copy=read()
  copy.inhibitions[0].ctx.length=0
  assert.deepEqual(read(),initial)
  for(const expected of ['full','delta']){
    if(expected==='delta')recaller.forget('x'+(CHUNK*3-1))
    const before=read.mock.callCount()
    const file=direct.snapshot()
    assert.equal(read.mock.callCount(),before)
    assert.equal(direct.stats().kind,expected)
    assert.deepEqual(readFileSync(file),readFileSync(legacy.snapshot()))
    assert.deepEqual(direct.read(basename(file)).recaller,read())
  }
})

test('直接序列化精神网与旧 state 接口的整份和增量逐字节一致，签出对象不与原件共享', (t) => {
  const fastRoot = root(), oldRoot = root()
  t.after(() => { for (const dir of [fastRoot, oldRoot]) rmSync(dir, { recursive: true, force: true }) })
  t.mock.method(Date, 'now', () => 1710000000000)
  const b = fakeBrain()
  const net = createTunnel()
  net.loadState({ nodes: items(CHUNK * 2 + 7), tunnels: [], contacts: [['x1', 'x2']] })
  const legacy = createWatchdog({ dataRoot: oldRoot, brain: { ...b, tunnel: { state: net.state } } })
  const direct = createWatchdog({ dataRoot: fastRoot, brain: { ...b, tunnel: net } })
  const copy = net.state()
  copy.nodes[0].text = '不会回写'
  assert.notEqual(net.nodes[0].text, copy.nodes[0].text)
  const entries = net.snapshotTexts()
  assert.ok(entries.every(([key, value]) => typeof key === 'string' && typeof value === 'string'))
  entries[0][1] = '不会回写'
  assert.ok(net.snapshotTexts().every(([, value]) => value !== '不会回写'))
  for (const expected of ['full', 'delta']) {
    if (expected === 'delta') { net.nodes.at(-1).text = '只动最后一个块'; net.nodes[1].note = undefined }
    const file = direct.snapshot()
    assert.equal(direct.stats().kind, expected)
    assert.deepEqual(readFileSync(file), readFileSync(legacy.snapshot()))
    assert.deepEqual(direct.read(basename(file)).tunnel, net.state())
    assert.equal(direct.stats().bytes, statSync(file).size)
  }
})
