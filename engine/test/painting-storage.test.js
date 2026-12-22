// 只使用隔离目录和合成的单色 PNG。
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import fs, {
  existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync,
  symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { createPaintings, MAX_PAINTINGS } from '../src/memory/paintings.js'
import { IMAGE_BYTES } from '../src/core/painting-image.js'

const b64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const bytes=Buffer.from(b64,'base64')
const requestId='painting-001_test'
function album(t) {
  const root=mkdtempSync(join(tmpdir(),'painting-store-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'album')
  const open=()=>createPaintings({dir,now:()=>1000})
  return {root,dir,open,book:open()}
}

test('状态计数无需读图、提示词或外部地址',t=>{
  const {book,open}=album(t)
  assert.equal(book.count(),0)
  const {id}=book.add({b64})
  assert.equal(open().count(),1)
  book.list=book.snapshot=book.read=()=>assert.fail('计数不应遍历正文')
  assert.equal(book.count(),1)
  book.remove(id)
  assert.equal(book.count(),0)
  assert.equal(open().count(),0)
})

test('旧接口与本地图并存，元数据不带签名、原图或磁盘路径，请求编号重启后仍能核对', t=>{
  const {dir,book,open}=album(t)
  const p=book.add({prompt:'初春',b64,url:'https://cdn.example.test/test?sig=private-signature',requestId})
  assert.deepEqual(p,{id:'p1',at:1000,prompt:'初春',url:null,hasImage:true,local:true,
    persisted:true,version:1,favorite:false,ext:'png',requestId})
  assert.deepEqual(book.read(p.id),{bytes,ext:'png',mime:'image/png'})
  const meta=readFileSync(join(dir,'p1.json'),'utf8')
  assert.doesNotMatch(meta,/private-signature|cdn\.example|base64|b64|iVBOR/)
  assert.ok(!JSON.stringify(book.snapshot()).includes(dir))
  const restored=open()
  assert.deepEqual(restored.add({requestId,prompt:'新请求不能覆盖原图',b64}),p)
  assert.deepEqual(restored.list(),[p])
  const read=restored.read(p.id)
  read.bytes.fill(0)
  restored.get(p.id).prompt='不能改写'
  assert.deepEqual(restored.read(p.id).bytes,bytes)
  assert.equal(restored.get(p.id).prompt,'初春')
  const link=restored.add({prompt:'云',url:'https://cdn.example.test/p.png',requestId:'../unknown'})
  assert.ok(!Object.hasOwn(link,'requestId'))
  assert.equal(link.local,false)
  assert.equal(restored.read(link.id),null)
})

test('仅显式导入保留 imported，收藏、重启与重复确认不丢来源，旧画不增加标记', t=>{
  const {book,dir,open}=album(t)
  const picture=book.add({prompt:'手机上生成的画',b64,requestId,imported:true})
  assert.equal(picture.imported,true)
  assert.equal(book.setFavorite(picture.id,true,1).painting.imported,true)
  const disk=id=>JSON.parse(readFileSync(join(dir,id+'.json'),'utf8'))
  assert.equal(disk(picture.id).imported,true)
  for (const imported of [false,undefined,'true',1]) {
    const p=book.add({prompt:'原有作品',b64,imported})
    assert.ok(!Object.hasOwn(p,'imported') && !Object.hasOwn(disk(p.id),'imported'))
  }
  const restored=open()
  assert.equal(restored.list().filter(p=>p.imported).length,1)
  assert.equal(restored.get(picture.id).imported,true)
  assert.equal(restored.add({requestId,b64}).imported,true)
  assert.deepEqual(restored.read(picture.id).bytes,bytes)
})

test('收藏版本幂等，过时的收藏与删除均被拒绝，包括另一份旧实例', t=>{
  const {book,open}=album(t)
  const {id}=book.add({prompt:'莲池',b64})
  const stale=open()
  assert.equal(book.setFavorite(id,1,1).reason,'invalid-favorite')
  assert.equal(book.remove(id,0).reason,'conflict')
  const updated=book.setFavorite(id,true,1)
  assert.ok(updated.ok && updated.painting.favorite)
  assert.equal(updated.painting.version,2)
  assert.deepEqual(book.setFavorite(id,true,2),updated)
  assert.equal(book.setFavorite(id,false,1).reason,'conflict')
  assert.equal(stale.remove(id,1).reason,'conflict')
  assert.deepEqual(open().get(id),updated.painting)
  assert.deepEqual(book.remove(id,2),{ok:true,id})
  assert.equal(book.remove(id,2).reason,'not-found')
  assert.equal(stale.setFavorite(id,true,1).ok,false)
  assert.equal(open().add({b64}).id,'p2')
})

test('删除落盘后在第一次清理文件前中断，重启不能复活画作或复用编号', t=>{
  const {book,open,dir}=album(t)
  const p=book.add({prompt:'隔离测试',b64,requestId})
  const worker=[
    "import fs from 'node:fs'",
    "import {syncBuiltinESMExports} from 'node:module'",
    "fs.unlinkSync = target=>{ if(String(target).endsWith('p1.json')) process.exit(73); throw Error('unexpected cleanup') }",
    "syncBuiltinESMExports()",
    "const {createPaintings}=await import(process.argv[1])",
    "createPaintings({dir:process.argv[2]}).remove('p1',1)",
  ].join('\n')
  const child=spawnSync(process.execPath,['--input-type=module','-e',worker,
    new URL('../src/memory/paintings.js',import.meta.url).href,dir],{timeout:10000})
  assert.equal(child.status,73,child.stderr?.toString())
  assert.ok(existsSync(join(dir,'p1.json')) && existsSync(join(dir,'p1.png')))
  assert.equal(book.read(p.id),null)
  const recovered=open()
  assert.deepEqual(recovered.list(),[])
  assert.equal(recovered.image('p1'),null)
  assert.ok(!existsSync(join(dir,'p1.json')) && !existsSync(join(dir,'p1.png')))
  assert.equal(recovered.add({prompt:'新画',b64}).id,'p2')
  assert.deepEqual(open().list().map(x=>x.id),['p2'])
})

test('拒绝路径、非规范编号、链接、超大文件和文件内容替换，外部原件不受影响', t=>{
  const {book,open,root,dir}=album(t)
  const {id}=book.add({prompt:'云',b64})
  const external=join(root,'outside')
  const target=join(dir,'p1.png')
  writeFileSync(external,bytes)
  for (const bad of [null,1,{},'../outside','p0','p01','p1/../outside','p1.json','p1\n','p1\0','p99999999999999999']) {
    assert.equal(book.read(bad),null)
    assert.equal(book.get(bad),null)
    assert.equal(book.remove(bad).reason,'invalid-id')
    assert.equal(book.setFavorite(bad,true).reason,'invalid-id')
  }
  truncateSync(target,IMAGE_BYTES+1)
  assert.equal(book.image(id),null)
  writeFileSync(target,Buffer.from('<html>'))
  assert.equal(book.read(id),null)
  if (process.platform!=='win32') {
    unlinkSync(target)
    linkSync(external,target)
    assert.equal(book.read(id),null)
    unlinkSync(target)
    symlinkSync(external,target)
    assert.equal(book.image(id),null)
    assert.equal(open().read(id),null)
    const other=join(root,'other')
    renameSync(dir,other)
    symlinkSync(other,dir)
    assert.equal(book.remove(id).ok,false)
    assert.equal(book.read(id),null)
    assert.equal(open().add({b64}).persisted,false)
    assert.ok(!existsSync(join(other,'p2.json')))
  }
  assert.deepEqual(readFileSync(external),bytes)
})

test('写盘失败时只保留临时原图，恢复后不会误认新图。坏删除标记拒绝所有旧文件',t=>{
  const {dir,open}=album(t)
  writeFileSync(dir,'blocked')
  const blocked=open()
  const p=blocked.add({b64,requestId})
  assert.ok(!p.persisted && p.local)
  assert.equal(blocked.setFavorite(p.id,true).reason,'storage-failed')
  assert.deepEqual(blocked.read(p.id).bytes,bytes)
  unlinkSync(dir)
  const recovered=open()
  const q=recovered.add({b64})
  assert.ok(q.persisted && q.id!==p.id)
  writeFileSync(join(dir,'.removed'),'{')
  assert.equal(recovered.remove(q.id).reason,'storage-failed')
  assert.deepEqual(open().list(),[])
  assert.equal(open().add({b64}).persisted,false)
  assert.ok(existsSync(join(dir,q.id+'.json')))
})

test('图片已经写入而元数据改名失败，图仍可临时读取，不遗留孤立图片和临时文件',t=>{
  const {dir,open,book}=album(t)
  const original=fs.renameSync
  const patch=t.mock.method(fs,'renameSync',(from,to)=>{
    if (to===join(dir,'p1.json')) throw Error('simulated metadata failure')
    return original(from,to)
  })
  syncBuiltinESMExports()
  let p
  try { p=book.add({b64,requestId}) }
  finally { patch.mock.restore(); syncBuiltinESMExports() }
  assert.equal(p.persisted,false)
  assert.equal(book.add({b64,requestId}).id,p.id)
  assert.deepEqual(book.read(p.id).bytes,bytes)
  assert.deepEqual(readdirSync(dir),[])
  assert.equal(open().count(),0)
})

test('元数据改名后目录刷盘失败，删除仍要覆盖可能存在的元数据', {skip:process.platform==='win32'}, t=>{
  const {dir,open,book}=album(t)
  const original=fs.fsyncSync
  const patch=t.mock.method(fs,'fsyncSync',fd=>{
    if (fs.fstatSync(fd).isDirectory() && existsSync(join(dir,'p1.json'))) throw Error('simulated fsync failure')
    return original(fd)
  })
  syncBuiltinESMExports()
  let p
  try { p=book.add({b64,requestId}) }
  finally { patch.mock.restore(); syncBuiltinESMExports() }
  assert.equal(p.persisted,false)
  assert.deepEqual(book.read(p.id).bytes,bytes)
  assert.equal(book.remove(p.id).ok,true)
  const restored=open()
  assert.equal(restored.count(),0)
  assert.notEqual(restored.add({b64}).id,p.id)
})

test('达到上限时新面板请求和全部收藏不会淘汰已有作品，旧滚动也优先保留收藏',t=>{
  const {dir,open,book}=album(t)
  book.add({prompt:'首张',b64})
  book.setFavorite('p1',true)
  for (let i=2;i<=MAX_PAINTINGS;i++) {
    const id='p'+i
    writeFileSync(join(dir,id+'.json'),JSON.stringify({id,url:'https://cdn.example.test/a.png',favorite:true}))
  }
  const full=open()
  const extra=full.add({b64,requestId})
  assert.equal(extra.persisted,false)
  assert.deepEqual(full.read(extra.id).bytes,bytes)
  assert.equal(open().list().length,MAX_PAINTINGS)
  assert.equal(open().add({b64}).persisted,false)
  const old=open()
  old.setFavorite('p2',false)
  assert.ok(old.add({b64}).persisted)
  assert.equal(old.get('p2'),null)
  assert.equal(old.get('p1').favorite,true)
  assert.equal(readdirSync(dir).filter(f=>f.endsWith('.json')).length,MAX_PAINTINGS)
})
