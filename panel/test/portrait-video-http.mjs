// 包内资源校验及隔离的 HTTP 读写夹具。无需编码器、浏览器或运行中的宿主。
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { CLIPS } from '../src/portrait/clips.js'
import { portraitPoster } from '../src/portrait-video.js'

const image = Buffer.from('synthetic-reference')
const video = Buffer.from('0123456789abcdef')
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const approved = { image: digest(image), video: digest(video) }
const bytes = async response => Buffer.from(await response.arrayBuffer())

test('十个原编号均打包同片源的校验首帧，旧原画与成片摘要不变',async()=>{
  const ids=['01','02','03','05','06','07','08','09','10','11']
  const asset=name=>new URL('../art/'+name,import.meta.url)
  assert.deepEqual(Object.keys(CLIPS).sort(),ids)
  assert.deepEqual((await fs.readdir(asset('posters/'))).sort(),ids.map(id=>id+'.jpg'))
  const manifest=JSON.parse(await fs.readFile(new URL('../package.json',import.meta.url),'utf8'))
  assert.ok(manifest.files.includes('art/posters/*.jpg'))
  for(const id of ids){
    const data=await fs.readFile(asset('posters/'+id+'.jpg'))
    assert.equal(data.readUInt16BE(0),0xffd8)
    assert.equal(digest(data),CLIPS[id].poster)
    assert.notEqual(CLIPS[id].poster,CLIPS[id].image)
    assert.equal(digest(await fs.readFile(asset(id+'.jpg'))),CLIPS[id].image)
    assert.equal(digest(await fs.readFile(asset('clips/'+id+'.mp4'))),CLIPS[id].video)
    const res=await portraitPoster(new Request('https://example.test/portrait?id='+id+'&poster=first'),id,CLIPS[id])
    assert.equal(res.status,200)
    assert.deepEqual(await bytes(res),data)
  }
})

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'portrait #视频-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'art', 'clips'), { recursive: true })
  mkdirSync(join(root, 'src'))
  const script = join(root, 'src', 'portrait-video.mjs')
  copyFileSync(new URL('../src/portrait-video.js', import.meta.url), script)
  const { portraitVideo,portraitPoster } = await import(pathToFileURL(script))
  const paths = id => [join(root, 'art', id + '.jpg'), join(root, 'art', 'clips', id + '.mp4')]
  // 故意为已移除的 04 也放入匹配摘要的测试字节，确认拒绝来自编号白名单。
  for (const id of ['01', '03', '04', '09', '10', '11']) {
    const [jpg, mp4] = paths(id)
    writeFileSync(jpg, image)
    writeFileSync(mp4, video)
  }
  const url = 'https://example.test/ui/api/lianxi/portrait/03.' + approved.video.slice(0, 16) + '.mp4'
  const get = (headers = {}, method = 'GET', id = '03', entry = approved) =>
    portraitVideo(new Request(url, { method, headers }), id, entry)
  return { get, paths, root, portraitPoster }
}

test('首帧独立校验，拒绝旧缓存、越界、符号链接和已移除编号',async t=>{
  const {root,portraitPoster}=await fixture(t)
  const path=join(root,'art','posters')
  mkdirSync(path)
  const bytes=Buffer.from('fixture-first-frame')
  const entry={poster:digest(bytes)}
  for(const id of ['04','09'])writeFileSync(join(path,id+'.jpg'),bytes)
  const get=(id='09',options={})=>portraitPoster(new Request('https://example.test/ui/api/lianxi/portrait?id=09&poster=first',options),id,entry)
  const response=await get()
  assert.equal(response.status,200)
  assert.equal(response.headers.get('content-type'),'image/jpeg')
  assert.equal(response.headers.get('cross-origin-resource-policy'),'same-origin')
  assert.match(response.headers.get('cache-control'),/private.*no-cache.*no-transform/)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes)
  const conditional={headers:{'if-none-match':response.headers.get('etag')}}
  assert.equal((await get('09',conditional)).status,304)
  assert.equal((await get('09',{method:'POST'})).status,405)
  for(const id of ['03','04','../09','9'])assert.equal((await get(id)).status,404)
  writeFileSync(join(path,'09.jpg'),Buffer.from('different-first-frame'))
  assert.equal((await get('09',conditional)).status,404)
  symlinkSync(join(path,'04.jpg'),join(path,'01.jpg'))
  assert.equal((await get('01')).status,404)
})

test('完整 GET、HEAD、条件请求及私有同源头', async t => {
  const { get } = await fixture(t)
  const full = await get()
  assert.equal(full.status, 200)
  assert.deepEqual(await bytes(full), video)
  const head = await get({ range: 'bytes=0-1' }, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
  for (const response of [full, head]) {
    assert.equal(response.headers.get('content-type'), 'video/mp4')
    assert.equal(response.headers.get('content-length'), '16')
    assert.equal(response.headers.get('accept-ranges'), 'bytes')
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.match(response.headers.get('cache-control'), /private.*no-transform/)
    assert.equal(response.headers.has('content-encoding'), false)
  }
  const etag = full.headers.get('etag')
  const cached = await get({ 'if-none-match': etag })
  assert.equal(cached.status, 304)
  assert.equal(cached.body, null)
  assert.equal((await get({ 'if-range': etag, range: 'bytes=0-1' })).status, 206)
  assert.deepEqual(await bytes(await get({ 'if-range': '"old"', range: 'bytes=0-1' })), video)
  const post = await get({}, 'POST')
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET, HEAD')
})

test('首两字节探测、拖动、末段与后缀按实际字节范围响应', async t => {
  const { get } = await fixture(t)
  for (const [range, start, end] of [
    ['bytes=0-1', 0, 1], ['bytes=5-5', 5, 5], ['bytes=3-8', 3, 8], ['bytes=0-', 0, 15],
    ['bytes=15-', 15, 15], ['bytes=-4', 12, 15], ['bytes=-100', 0, 15], ['BYTES=7-999', 7, 15],
  ]) {
    const response = await get({ range })
    assert.equal(response.status, 206, range)
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/16`)
    assert.equal(response.headers.get('content-length'), String(end - start + 1))
    assert.match(response.headers.get('cache-control'), /private.*no-transform/)
    assert.deepEqual(await bytes(response), video.subarray(start, end + 1))
  }
  for (const range of ['bytes=16-', 'bytes=9-4', 'bytes=-0', 'bytes=-', 'bytes=1-2,5-7', 'bytes=1.5-3', 'items=1-3']) {
    const response = await get({ range })
    assert.equal(response.status, 416, range)
    assert.equal(response.headers.get('content-range'), 'bytes */16')
    assert.equal(response.body, null)
  }
})

test('未登记或文件不可用时统一 404，不显示路径，不返回缓存的旧成片', async t => {
  const { get, paths } = await fixture(t)
  async function missing(call) {
    const response = await call
    assert.equal(response.status, 404)
    assert.equal(response.body, null)
    assert.equal(response.headers.has('etag'), false)
    assert.equal(response.headers.has('content-range'), false)
  }
  for (const id of ['00', '12', '3', '03/..', '../03', '03.mp4', '04', 3, ['03']]) await missing(get({}, 'GET', id))
  await missing(get({ range: 'bytes=0-1' }, 'HEAD', '04'))
  for (const id of ['10', '11']) {
    const ranged = await get({ range: 'bytes=0-1' }, 'GET', id)
    assert.equal(ranged.status, 206)
    assert.deepEqual(await bytes(ranged), video.subarray(0, 2))
  }
  const first = await get()
  const headers = { 'if-none-match': first.headers.get('etag'), range: 'bytes=0-1' }
  for (const entry of [null, {}, { ...approved, image: approved.image.toUpperCase() },
    { ...approved, video: approved.image }, { ...approved, image: approved.video }]) {
    await missing(get(headers, 'GET', '03', entry))
  }
  for (const [path, original] of [[paths('03')[0], image], [paths('03')[1], video]]) {
    assert.equal((await get()).status, 200)
    writeFileSync(path + '.new', Buffer.alloc(original.length, 1))
    renameSync(path + '.new', path)
    await missing(get(headers))
    await missing(get({}, 'HEAD'))
    writeFileSync(path, original)
    assert.equal((await get()).status, 200)
    rmSync(path)
    await missing(get())
    writeFileSync(path, original)
  }
})

test('恰好 8 MiB 的已核对字节可探测首尾，均只返回所求的两字节', async t => {
  const { get, paths } = await fixture(t)
  const data = Buffer.alloc(8 * 1024 * 1024)
  data[0] = 11
  data[data.length - 1] = 22
  writeFileSync(paths('03')[1], data)
  const entry = { ...approved, video: digest(data) }
  for (const [range, start] of [['bytes=0-1', 0], ['bytes=-2', data.length - 2]]) {
    const response = await get({ range }, 'GET', '03', entry)
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), `bytes ${start}-${start + 1}/${data.length}`)
    assert.deepEqual(await bytes(response), data.subarray(start, start + 2))
  }
})

test('空文件、超出 8 MiB 和符号链接在读取前拒绝', async t => {
  const { get, paths } = await fixture(t)
  const [, mp4] = paths('03')
  const open = t.mock.method(fs, 'open')
  for (const size of [0, 8 * 1024 * 1024 + 1]) {
    truncateSync(mp4, size)
    assert.equal((await get()).status, 404)
  }
  if (process.platform !== 'win32') {
    rmSync(mp4)
    symlinkSync(paths('01')[1], mp4)
    assert.equal((await get()).status, 404)
  }
  assert.equal(open.mock.callCount(), 0)
})

test('并发分段仅打开一对文件，重复访问只保留最近的两条已审核视频', async t => {
  const { get } = await fixture(t)
  const open = t.mock.method(fs, 'open')
  const ranges = await Promise.all(Array.from({ length: 8 }, (_, i) => get({ range: `bytes=${i}-${i}` })))
  for (const [i, response] of ranges.entries()) assert.deepEqual(await bytes(response), video.subarray(i, i + 1))
  assert.equal(open.mock.callCount(), 2)
  for (const id of ['01', '03', '09', '03']) assert.equal((await get({}, 'HEAD', id)).status, 200)
  assert.equal(open.mock.callCount(), 6)
  assert.equal((await get({}, 'HEAD', '01')).status, 200)
  assert.equal(open.mock.callCount(), 8)
})
