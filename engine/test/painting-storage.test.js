// 只使用隔离目录和合成的单色 PNG。
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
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
function album(t,artistKey) {
  const root=mkdtempSync(join(tmpdir(),'painting-store-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'album')
  const open=()=>createPaintings({dir,now:()=>1000,artistKey})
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

const local = Object.freeze({medium:'local',title:'初春的水面',description:'柳枝下有一片涟漪。'})
const service = Object.freeze({...local,medium:'service',draftId:'n17',draftVersion:3})
const sha = createHash('sha256').update(bytes).digest('hex')
const noCredit = p => assert.ok(p && !Object.hasOwn(p,'artist'))

test('新创作绑定本地图、请求与画稿版本，重启收藏保持署名，返回的副本不能改写来源', t=>{
  const key=Symbol('artist')
  const {dir,book}=album(t,key)
  const credit={...service}
  const p=book.add({b64,requestId,artist:credit,prompt:'仅限本人查看的画图提示'},key)
  assert.deepEqual(p.artist,service)
  credit.draftVersion=999
  p.artist.title='篡改'
  book.get(p.id).artist.medium='local'
  book.list()[0].artist.description='篡改'
  book.albumEntries()[0].artist.draftId='n99'
  assert.deepEqual(book.get(p.id).artist,service)
  assert.equal(book.digest(p.id),sha)
  assert.deepEqual(book.albumEntries(),[{id:p.id,requestId,artist:service,hash:sha,local:true,persisted:true}])
  const again=()=>createPaintings({dir,artistKey:Symbol('after-restart')})
  const restored=again()
  assert.deepEqual(restored.list()[0].artist,service)
  const favorite=restored.setFavorite(p.id,true,1)
  assert.equal(favorite.painting.version,2)
  assert.deepEqual(favorite.painting.artist,service)
  assert.deepEqual(again().get(p.id).artist,service)
  assert.equal(restored.remove(p.id,1).reason,'conflict')
  assert.equal(restored.remove(p.id,2).ok,true)
  assert.equal(restored.digest(p.id),null)
  assert.deepEqual(again().albumEntries(),[])
  assert.deepEqual(again().counts(),{total:0,created:0,imported:0,legacy:0})
})

test('创作请求重放必须来自同一画笔、同一画稿，导入资料不能取得别人的作品凭据',t=>{
  const key=Symbol('artist')
  const {book,open}=album(t,key)
  const other='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4XmNkYmICAAAUAAivtlBjAAAAAElFTkSuQmCC'
  const data={b64,requestId,artist:service,prompt:service.description}
  const original=book.add(data,key)
  for (const album of [book,open()]) {
    assert.deepEqual(album.add(data,key),original)
    assert.equal(album.add(data),null)
    assert.equal(album.add(data,Symbol('artist')),null)
    for (const changed of [{imported:true},{ephemeral:true},{artist:local},{b64:other},
      {artist:{...service,draftVersion:4}},{prompt:'另一个画稿'},{b64:null}]) {
      assert.equal(album.add({...data,...changed},key),null)
    }
    assert.deepEqual(album.list(),[original])
  }
})

test('同一文件时间刻度内等长替换原图，作者、计数和重复请求都不能沿用之前的校验',t=>{
  const key=Symbol('artist')
  const {book,open,dir}=album(t,key)
  const data={b64,requestId,artist:local}
  const {id}=book.add(data,key)
  const file=join(dir,id+'.png'), original=fs.lstatSync, stamp=original(file)
  const patch=t.mock.method(fs,'lstatSync',(path,opts)=>path===file ? stamp : original(path,opts))
  t.mock.method(Date,'now',()=>Math.ceil(stamp.ctimeMs))
  syncBuiltinESMExports()
  try {
    const restored=open()
    assert.equal(restored.counts().created,1)
    const replaced=Buffer.from(bytes)
    replaced[45]^=1
    writeFileSync(file,replaced)
    assert.equal(restored.counts().created,0)
    noCredit(restored.get(id))
    noCredit(restored.albumEntries()[0])
    assert.equal(restored.add(data,key),null)
    assert.equal(restored.setFavorite(id,true,1).reason,'conflict')
  } finally { patch.mock.restore(); syncBuiltinESMExports() }
})

test('文件时间稳定后，频繁核对作者和计数无需重新读取原图、提示词或元数据',t=>{
  const key=Symbol('artist')
  const {book,open}=album(t,key)
  book.add({b64,requestId,artist:local,prompt:'不需要展开的完整内容'},key)
  const restored=open()
  const later=Date.now()+2000
  t.mock.method(Date,'now',()=>later)
  assert.equal(restored.counts().created,1)
  const patch=t.mock.method(fs,'readSync')
  syncBuiltinESMExports()
  try {
    for (let i=0;i<10;i++) {
      assert.equal(restored.counts().created,1)
      assert.deepEqual(restored.albumEntries()[0].artist,local)
    }
    assert.equal(patch.mock.callCount(),0)
  } finally { patch.mock.restore(); syncBuiltinESMExports() }
})

test('只有同一内部凭据能标记作者。导入、外部链接、旧记录、请求重放和无效来源均不获得署名', t=>{
  const key=Symbol('artist')
  const {book,open}=album(t,key)
  let serial=0
  const fresh=()=>({b64,requestId:requestId+'_'+(++serial),artist:local})
  noCredit(book.add(fresh()))
  noCredit(book.add(fresh(),Symbol('artist')))
  noCredit(createPaintings({artistKey:'text-key'}).add(fresh(),'text-key'))
  noCredit(book.add({b64,artist:local},key))
  noCredit(book.add({...fresh(),imported:true},key))
  noCredit(book.add({...fresh(),ephemeral:true},key))
  noCredit(book.add({...fresh(),b64:null,url:'https://example.invalid/temporary'},key))
  const before=fresh()
  noCredit(book.add({...before,artist:undefined}))
  noCredit(book.add(before,key))
  assert.equal(book.add({...fresh(),b64:'QUJD'},key),null)
  for (const invalid of [
    null,[],true,'artist',{},Object.create(local),{...local,medium:'import'},
    {...local,title:''},{...local,title:'\u200b'},{...local,title:'不\n可'},{...local,title:'长'.repeat(81)},
    {...local,description:' '},{...local,description:'长'.repeat(4001)},{...local,description:'损坏\ud800'},
    {...local,other:'外部字段'},{...local,draftId:'n1'},{...local,draftVersion:1},
    ...['n01','p1','n0','../n2','n2\n',null,'n9007199254740993'].map(draftId=>({...service,draftId})),
    ...[0,-1,null,'1',1.5,Number.MAX_SAFE_INTEGER+1].map(draftVersion=>({...service,draftVersion})),
  ]) noCredit(book.add({...fresh(),artist:invalid},key))
  assert.equal(open().counts().created,0)
  open().list().forEach(noCredit)
})

test('不能从旧 JSON 的作者字段、移植来的凭据或换过原图的元数据恢复作者',t=>{
  const key=Symbol('artist')
  const {book,dir,open}=album(t,key)
  const original=book.add({b64,artist:service,requestId},key)
  const raw=JSON.parse(readFileSync(join(dir,original.id+'.json'),'utf8'))
  const write=(id,fields)=>{
    writeFileSync(join(dir,id+'.json'),JSON.stringify({...raw,id,...fields}))
    writeFileSync(join(dir,id+'.png'),bytes)
  }
  write('p2',{artistBinding:undefined})
  write('p3',{})
  write('p4',{artistBinding:'v1:'+sha,requestId:requestId+'4'})
  write('p5',{b64,imported:true,artistBinding:'v1:'+sha})
  assert.deepEqual(open().counts(),{total:5,created:1,imported:1,legacy:3})
  assert.deepEqual(open().list().filter(p=>p.artist).map(p=>p.id),['p1'])
  for (const edit of [
    {artist:{...service,draftVersion:4}},{artist:{...service,title:'别的画'}},{requestId:requestId+'2'},
    {artist:{...service,description:service.description+' '}},
    {version:7},{hash:'0'.repeat(64)},{imported:true},{ephemeral:true},{artistBinding:undefined},
  ]) {
    write('p1',edit)
    noCredit(open().get('p1'))
    noCredit(book.get('p1'))
    assert.equal(book.counts().created,0)
  }
  write('p1',{})
  assert.deepEqual(open().get('p1').artist,service)
  const changed=Buffer.from(bytes)
  changed[45]^=1
  writeFileSync(join(dir,'p1.png'),changed)
  noCredit(book.get('p1'))
  noCredit(open().get('p1'))
  assert.equal(book.digest('p1'),null)
  assert.equal(book.setFavorite('p1',true,1).reason,'conflict')
  assert.equal(book.remove('p1',1).ok,true)
})

test('导入与旧作不占新画册容量，重启不滚掉旧图，临时画作仍能下载',t=>{
  const key=Symbol('artist')
  const {dir,open,book}=album(t,key)
  const old=book.add({b64,prompt:'已有作品'})
  for (let i=2;i<=MAX_PAINTINGS+1;i++) {
    const id='p'+i
    writeFileSync(join(dir,id+'.json'),JSON.stringify({id,imported:true,ext:'png'}))
    writeFileSync(join(dir,id+'.png'),bytes)
  }
  const full=open()
  assert.equal(full.count(),MAX_PAINTINGS+1)
  const created=full.add({b64,artist:local,requestId},key)
  assert.ok(created.persisted && created.local)
  assert.deepEqual(created.artist,local)
  const restored=open()
  assert.deepEqual(restored.counts(),{total:MAX_PAINTINGS+2,created:1,imported:MAX_PAINTINGS,legacy:1})
  assert.deepEqual(restored.get(old.id),old)
  assert.ok(restored.get('p2').imported)
  const blocked=join(dir,'p1.png')
  const memory=createPaintings({dir:blocked,artistKey:key})
  const temporary=memory.add({b64,artist:local,requestId},key)
  assert.equal(temporary.persisted,false)
  assert.deepEqual(temporary.artist,local)
  assert.equal(memory.digest(temporary.id),sha)
  assert.deepEqual(memory.read(temporary.id).bytes,bytes)
  assert.equal(memory.counts().created,1)
  assert.equal(memory.remove(temporary.id).ok,true)
  assert.equal(memory.counts().created,0)
})
