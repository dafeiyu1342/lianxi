// src/memory/paintings.test.js
// 画册测试：存画 + 列表。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPaintings, MAX_PAINTINGS } from './paintings.js'

test('画册：能存画、能列表', () => {
  let t = 0
  const ps = createPaintings({ now: () => t })
  ps.add({ prompt: '一只猫', url: 'https://x.com/cat.png' })
  assert.equal(ps.list().length, 1)
  assert.equal(ps.list()[0].prompt, '一只猫')
  assert.equal(ps.snapshot().count, 1)
})

test('画册：没画时为空（面板显示还没画过）', () => {
  const ps = createPaintings()
  assert.equal(ps.snapshot().count, 0)
  assert.deepEqual(ps.list(), [])
})

const tmp = () => mkdtempSync(join(tmpdir(), 'lianxi-paint-'))

test('画册持久化：画了几张 → 全新实例读回，内容、顺序、编号都在；接着画编号往后走', () => {
  const dir = tmp()
  try {
    const a = createPaintings({ now: () => 7, dir })
    a.add({ prompt: '猫', url: 'https://x/1.png' })
    a.add({ prompt: '狗', b64: 'QUJD' })
    const b = createPaintings({ now: () => 9, dir })
    assert.deepEqual(b.list(), a.list())
    assert.equal(b.add({ prompt: '鱼', url: 'https://x/3.png' }).id, 'p3', '编号接着往后')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('画册持久化：退掉的画文件也删；编号只增不回头（退掉的号不复用）', () => {
  const dir = tmp()
  try {
    const a = createPaintings({ dir })
    for (let i = 0; i < MAX_PAINTINGS + 3; i++) a.add({ prompt: `画${i}`, url: `https://x/${i}.png` })
    assert.equal(readdirSync(dir).filter((f) => f.endsWith('.json')).length, MAX_PAINTINGS, '盘上也只留上限那么多')
    assert.equal(existsSync(join(dir, 'p1.json')), false, '最旧的文件删了')
    const b = createPaintings({ dir })
    assert.equal(b.list().length, MAX_PAINTINGS)
    assert.equal(b.add({ prompt: '新', url: 'u' }).id, `p${MAX_PAINTINGS + 4}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('画册持久化：坏文件 / 没图的 / 文件名和编号对不上 / 残留的 .tmp → 跳过，不崩，也不删', () => {
  const dir = tmp()
  try {
    const a = createPaintings({ dir })
    a.add({ prompt: '好的', url: 'https://x/ok.png' })
    writeFileSync(join(dir, 'p5.json'), '{半截')
    writeFileSync(join(dir, 'p6.json'), JSON.stringify({ id: 'p6', prompt: '没图' }))
    writeFileSync(join(dir, 'p7.json'), JSON.stringify({ id: 'p99', prompt: 'x', url: 'u' }))
    writeFileSync(join(dir, 'p8.json.tmp'), '{')
    writeFileSync(join(dir, 'notes.txt'), 'hi')
    const b = createPaintings({ dir })
    assert.deepEqual(b.list().map((p) => p.prompt), ['好的'])
    assert.ok(existsSync(join(dir, 'p5.json')), '坏文件留着，不替人删')
    assert.equal(b.add({ prompt: '后来', url: 'u' }).id, 'p2', '坏文件占的号不影响（只按读得出来的往后排）')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('画册持久化：目录写不了（被文件占了位置）→ 画册照常工作只是不落盘，不抛', () => {
  const dir = tmp()
  try {
    const blocked = join(dir, 'paintings')
    writeFileSync(blocked, '我是个文件，不是目录')
    const a = createPaintings({ dir: blocked })
    assert.doesNotThrow(() => a.add({ prompt: '猫', url: 'u' }))
    assert.equal(a.list().length, 1, '还在内存里')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('没给 dir：纯内存（和以前一样）', () => {
  const a = createPaintings()
  a.add({ prompt: '猫', url: 'u' })
  assert.equal(createPaintings().list().length, 0)
})

// ---- 图片落盘、不占内存（P2：为通义万相的大图）----

test('有目录：图片写成文件、元数据另存；内存里和对外返回的都不带 b64；image(id) 按需读盘', () => {
  const dir = tmp()
  try {
    const a = createPaintings({ now: () => 7, dir })
    const big = Buffer.alloc(300000, 7).toString('base64')
    const p = a.add({ prompt: '猫', b64: big, ext: 'png' })
    assert.deepEqual(Object.keys(p).sort(), ['at','ext','favorite','hasImage','id','local','persisted','prompt','url','version'])
    assert.equal(p.persisted,true)
    assert.equal(p.favorite,false)
    assert.equal(p.version,1)
    assert.equal(JSON.stringify(a.list()).includes(big.slice(0, 50)), false, 'list() 不带图片')
    assert.equal(JSON.stringify(a.snapshot()).length < 500, true)
    assert.equal(a.image(p.id).b64, big)
    assert.equal(a.image(p.id).ext, 'png')
    assert.equal(a.read(p.id),null,'旧 image 可读字节，但不能把任意字节当作图交给浏览器')
    assert.equal(readFileSync(join(dir, 'p1.png')).length, 300000, '落盘的是图片字节，不是 base64 文本')
    assert.equal(JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8')).b64, undefined, '元数据文件里没有图')
    const b = createPaintings({ dir })
    assert.equal(b.image('p1').b64, big, '重启后还在')
    assert.deepEqual(b.list(), a.list())
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('图片格式：png / jpg / webp / gif 各存各的扩展名；不认识的按 png；只有链接的没有图', () => {
  const dir = tmp()
  try {
    const a = createPaintings({ dir })
    for (const ext of ['png', 'jpg', 'webp', 'gif', 'bmp', undefined]) a.add({ prompt: ext || 'none', b64: 'QUJD', ext })
    assert.deepEqual(a.list().map((p) => p.ext), ['png', 'jpg', 'webp', 'gif', 'png', 'png'])
    assert.ok(existsSync(join(dir, 'p2.jpg')) && existsSync(join(dir, 'p3.webp')) && existsSync(join(dir, 'p4.gif')))
    a.add({ prompt: '只有链接', url: 'https://x/1.png' })
    assert.equal(a.image('p7'), null, '没有图片文件')
    assert.equal(a.list()[6].hasImage, true, '但有链接就算有图可看')
    assert.equal(a.image('不存在'), null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('旧格式（b64 直接写在 json 里）读回时迁移：拆成图片文件，json 里不再带 b64', () => {
  const dir = tmp()
  try {
    writeFileSync(join(dir, 'p1.json'), JSON.stringify({ id: 'p1', prompt: '旧的', b64: 'QUJD', url: null, at: 5 }))
    const a = createPaintings({ dir })
    assert.equal(a.list().length, 1)
    assert.equal(a.image('p1').b64, 'QUJD')
    assert.equal(JSON.parse(readFileSync(join(dir, 'p1.json'), 'utf8')).b64, undefined, '迁移完 json 里没有图')
    assert.ok(existsSync(join(dir, 'p1.png')))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('图片文件丢了：有链接就当只有链接，没链接就不算画；退掉的画连图片文件一起删', () => {
  const dir = tmp()
  try {
    const a = createPaintings({ dir })
    a.add({ prompt: '有链接有图', url: 'https://x/1.png', b64: 'QUJD' })
    a.add({ prompt: '只有图', b64: 'QUJD' })
    unlinkSync(join(dir, 'p1.png')); unlinkSync(join(dir, 'p2.png'))
    const b = createPaintings({ dir })
    assert.deepEqual(b.list().map((p) => [p.id, p.hasImage, p.ext]), [['p1', true, undefined]], '只剩有链接的那张，且不再说有本地图')
    const c = createPaintings({ dir })
    for (let i = 0; i < MAX_PAINTINGS + 1; i++) c.add({ prompt: `画${i}`, b64: 'QUJD' })
    assert.equal(readdirSync(dir).filter((f) => f.endsWith('.png')).length, MAX_PAINTINGS, '图片文件也只留上限那么多')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('纯内存模式（没给 dir）：b64 留在内存里，image() 照样能取', () => {
  const a = createPaintings()
  const p = a.add({ prompt: '猫', b64: 'QUJD', ext: 'jpg' })
  assert.equal(a.image(p.id).b64, 'QUJD')
  assert.equal(a.image(p.id).ext, 'jpg')
  assert.ok(!('b64' in a.list()[0]))
})
