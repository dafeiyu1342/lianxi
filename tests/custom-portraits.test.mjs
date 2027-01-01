import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { imageFormat, IMAGE_BYTES } from '../engine/src/core/painting-image.js'
import { createCustomPortraits, detectMedia, MAX_IMAGE_BYTES, PORTRAIT_SLOTS } from '../panel/src/custom-portrait.js'
import { apply } from '../panel/src/index.js'
import { invokeJson, invokeRoute, TEST_OWNER as owner } from '../panel/test/mock-http.mjs'

// FFmpeg 合成的 16×16 蓝色图片及两帧无声短片（第二帧左半变白）。运行测试无需编解码器。
const jpg = Buffer.from(
  '/9j/4AAQSkZJRgABAgAAAQABAAD//gAQTGF2YzYwLjMxLjEwMgD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcG' +
  'BgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABMAAEBAAAAAAAAAAAAAAAAAAAABwEBAQAAAAAAAAAAAAAAAAAABQcQAQAAAAAA' +
  'AAAAAAAAAAAAAAARAQAAAAAAAAAAAAAAAAAAAAD/wAARCAAQABADASIAAhEAAxEA/9oADAMBAAIRAxEAPwCOAL+Lf//Z', 'base64')
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAFUlEQVR4nGNgYPhHIhrVMKph2GoA' +
  'AAvM/gFuVngMAAAAAElFTkSuQmCC', 'base64')
const webp = Buffer.from(
  'UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoQABAAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==', 'base64')
const mp4 = Buffer.from(
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAMxbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAA' +
  'AAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAlt0cmFr' +
  'AAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAA' +
  'AABAAAAAABAAAAAQAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAAAAABAAAAAAHTbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAA' +
  'AABAAAAAQABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABfm1pbmYAAAAUdm1oZAAAAAEA' +
  'AAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAT5zdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAA' +
  'AAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAA' +
  'NGF2Y0MBZAAK/+EAF2dkAAqs2V7ARAAAAwAEAAADABA8SJZYAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAA' +
  'AAHAAAABwAAAABhzdHRzAAAAAAAAAAEAAAACAAAgAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAACAAAA' +
  'AQAAABxzdHN6AAAAAAAAAAAAAAACAAAAGQAAAB8AAAAUc3RjbwAAAAAAAAABAAADYQAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIA' +
  'AAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjAuMTYuMTAwAAAACGZyZWUA' +
  'AABAbWRhdAAAABVliIQAEv/+6Mn8yy155nUaiZZaD50AAAAbQZohbER/tk43///v0KkWUM5IH8Fq3cAgtx6f', 'base64')
const webm = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIPEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtT' +
  'rIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggH57AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYu' +
  'MTAwV0GNTGF2ZjYwLjE2LjEwMESJiECPQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYh9A69xHVHyiZyBACK1nIN1bmSIgQCGhVZfVlA5' +
  'g4EBI+ODhB3NZQDgibCBELqBEJqBAhJUw2dAgHNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjAuMTYuMTAwc3PaY8CLY8WIfQOvcR1R' +
  '8olnyKVFo4dFTkNPREVSRIeYTGF2YzYwLjMxLjEwMiBsaWJ2cHgtdnA5Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAA' +
  'H0O2ddDngQCjroEAAICCSYNCAADwAPYAOCQcGAAAACAAABC////nOUAY/////bIwHD///+MVAACjm4EB9ACGAECSnABAAAACAABi0T//' +
  '/+0T4AyhABxTu2uRu4+zgQC3iveBAfGCAaTwgQM=', 'base64')

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-portrait-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function replace(bytes, pattern, replacement) {
  const result = Buffer.from(bytes)
  const offset = result.indexOf(pattern)
  assert.notEqual(offset, -1)
  result.write(replacement, offset, 'latin1')
  return result
}

test('接受可解码的五种合成素材，拒绝假文件头、截断、无视频轨、错误封装和无画面', () => {
  for (const [ext, bytes] of Object.entries({ jpg, png, webp, mp4, webm })) {
    const kind = ['webm', 'mp4'].includes(ext) ? 'video' : 'image'
    const mime = kind + '/' + (ext === 'jpg' ? 'jpeg' : ext)
    assert.deepEqual(detectMedia(bytes), { kind, ext, mime })
    for (const end of [0, 12, 32, bytes.length - 1]) assert.equal(detectMedia(bytes.subarray(0, end)), null, ext)
  }
  for (const bad of [
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), Buffer.from('<script>alert(1)</script>'),
    Buffer.concat([mp4.subarray(0, 32), Buffer.from('mdat12345678')]),
    replace(png, 'IDAT', 'xxxx'), replace(mp4, 'vide', 'soun'), replace(mp4, 'mdat', 'free'),
    replace(mp4, 'avcC', 'none'), replace(webm, 'V_VP9', 'A_OPU'),
    replace(webm, Buffer.from('1f43b675', 'hex'), 'xxxx'), replace(webm, 'webm', 'fake'),
  ]) assert.equal(detectMedia(bad), null)
})

test('形象图片支持完整 10 MiB，画室默认上限维持 8 MiB', t => {
  const chunk = Buffer.alloc(MAX_IMAGE_BYTES - png.length)
  chunk.writeUInt32BE(chunk.length - 12)
  chunk.write('tEXt', 4)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  const image = Buffer.concat([png.subarray(0, -12), chunk, png.subarray(-12)])
  assert.equal(IMAGE_BYTES, 8 * 1024 * 1024)
  assert.equal(imageFormat(image), null)
  for (const size of [0, Infinity, NaN, '1000']) assert.equal(imageFormat(png, size), null)
  const store = createCustomPortraits({ dataRoot: directory(t) })
  assert.equal(store.upload({ bytes: image }).ok, true)
  assert.equal(store.upload({ bytes: Buffer.concat([image, Buffer.alloc(1)]) }).reason, 'too-large')
})

test('形象、头像、六种自动状态和修订号重启后保留，删除只解除相关绑定', async t => {
  const dataRoot = directory(t)
  const store = createCustomPortraits({ dataRoot })
  const first = store.upload({ bytes: png, name: '蓝天', activate: true, setAvatar: true })
  assert.equal(first.revision, 2)
  assert.equal(first.activeId, first.item.id)
  assert.equal(first.avatarId, first.item.id)
  const movie = store.upload({ bytes: mp4, name: '窗边', bindSlot: 'working' })
  const id = movie.item.id
  assert.equal(movie.activeId, null)
  assert.equal(movie.slotMap.working, id)
  assert.equal(store.setAvatar(id).reason, 'no-poster')
  assert.equal(store.setPoster(id, jpg.subarray(0, 15)).reason, 'unsupported-media')
  assert.equal(store.setPoster(id, jpg).item.hasPoster, true)
  assert.equal(store.setAvatar(id).avatarId, id)
  assert.deepEqual(PORTRAIT_SLOTS, ['awake', 'happy', 'listening', 'working', 'drowsy', 'asleep'])
  for (const slot of PORTRAIT_SLOTS) assert.equal(store.bind(slot, id).slotMap[slot], id)
  assert.equal(store.bind('happy', first.item.id).slotMap.happy, first.item.id)
  assert.equal(store.bind('unknown', id).reason, 'invalid-slot')
  assert.equal(store.select(id).activeId, id)
  const restarted = createCustomPortraits({ dataRoot })
  assert.deepEqual(restarted.list(), store.list())
  const poster = await restarted.serveMedia(new Request('https://panel.invalid'), id, true)
  assert.equal(poster.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await poster.arrayBuffer()), jpg)
  assert.equal(restarted.remove(id).ok, true)
  const after = createCustomPortraits({ dataRoot }).summary()
  assert.equal(after.avatarId, null)
  assert.equal(after.activeId, null)
  for (const slot of PORTRAIT_SLOTS) assert.equal(after.slotMap[slot], slot === 'happy' ? first.item.id : null)
  assert.equal(after.items.length, 1)
  assert.ok(readdirSync(join(dataRoot, 'custom-portraits')).every(name => !name.includes(id)))
})

test('旧版清单兼容，坏清单和符号链接拒绝写入且保留现场', async t => {
  const dataRoot = directory(t)
  const dir = join(dataRoot, 'custom-portraits')
  const path = join(dir, 'manifest.json')
  const first = createCustomPortraits({ dataRoot }).upload({ bytes: webp, activate: true })
  const legacy = JSON.parse(readFileSync(path))
  delete legacy.revision
  writeFileSync(path, JSON.stringify(legacy))
  const store = createCustomPortraits({ dataRoot })
  assert.equal(store.summary().activeId, first.item.id)
  assert.equal(store.summary().revision, 1)
  assert.equal((await store.serveMedia(new Request('https://panel.invalid'), first.item.id)).status, 200)
  for (const bad of ['{', '{"version":2,"items":[]}', '{"version":1,"items":[{"id":"../bad"}]}']) {
    writeFileSync(path, bad)
    const broken = createCustomPortraits({ dataRoot })
    assert.equal(broken.summary(), null)
    assert.equal(broken.upload({ bytes: jpg }).reason, 'storage-error')
    assert.equal(readFileSync(path, 'utf8'), bad)
  }
  if (process.platform !== 'win32') {
    const outside = directory(t)
    symlinkSync(dir, join(outside, 'custom-portraits'))
    assert.equal(createCustomPortraits({ dataRoot: outside }).upload({ bytes: jpg }).reason, 'storage-error')
    assert.equal(readFileSync(path, 'utf8'), '{"version":1,"items":[{"id":"../bad"}]}')
  }
})

test('并发探测、拖动和续播共用一次核验，篡改、替换、删除后不能重放旧字节', async t => {
  const dataRoot = directory(t)
  const store = createCustomPortraits({ dataRoot })
  const { id } = store.upload({ bytes: mp4 }).item
  store.setPoster(id, png)
  const get = (headers = {}, method = 'GET', poster = false) =>
    store.serveMedia(new Request('https://panel.invalid', { method, headers }), id, poster)
  const open = t.mock.method(fs, 'open')
  const ranges = await Promise.all(['bytes=0-1', 'bytes=2-20', 'bytes=21-'].map(range => get({ range })))
  assert.equal(open.mock.callCount(), 1)
  assert.ok(ranges.every(response => response.status === 206))
  assert.equal(ranges[0].headers.get('content-range'), 'bytes 0-1/' + mp4.length)
  assert.deepEqual(Buffer.concat(await Promise.all(ranges.map(async r => Buffer.from(await r.arrayBuffer())))), mp4)
  const head = await get({}, 'HEAD')
  assert.equal(head.status, 200)
  assert.equal(head.body, null)
  assert.equal(head.headers.get('content-type'), 'video/mp4')
  assert.equal(head.headers.get('content-length'), String(mp4.length))
  assert.equal(head.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(head.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.match(head.headers.get('cache-control'), /no-store/)
  const etag = head.headers.get('etag')
  assert.equal((await get({ 'if-none-match': etag })).status, 304)
  assert.equal((await get({ range: 'bytes=2-3', 'if-range': '"old"' })).status, 200)
  assert.deepEqual(Buffer.from(await (await get({ range: 'bytes=-8' })).arrayBuffer()), mp4.subarray(-8))
  for (const range of ['bytes=9999-', 'bytes=8-2', 'bytes=-0', 'bytes=1-2,4-5']) {
    const response = await get({ range })
    assert.equal(response.status, 416)
    assert.equal(response.headers.get('content-range'), 'bytes */' + mp4.length)
  }
  const file = join(dataRoot, 'custom-portraits', id + '.mp4')
  writeFileSync(file, Buffer.alloc(mp4.length))
  assert.equal((await get({ 'if-none-match': etag })).status, 404)
  assert.equal((await get({}, 'GET', true)).status, 200)
  if (process.platform !== 'win32') {
    const external = join(dataRoot, 'external.mp4')
    writeFileSync(external, mp4)
    rmSync(file)
    symlinkSync(external, file)
    assert.equal((await get()).status, 404)
    rmSync(file)
  }
  writeFileSync(file, mp4)
  assert.equal((await get()).status, 200)
  const inFlight = get()
  store.remove(id)
  assert.equal((await inFlight).status, 404)
  assert.equal((await get({}, 'GET', true)).status, 404)
})

const base = '/api/lianxi/custom-portraits'
const member = { principal: { kind: 'authenticated' } }
const origin = 'http://panel.invalid'

async function panel(t) {
  const dataRoot = directory(t)
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    embedMode: 'off', modelEnabled: false, backupEnabled: false, sleepEnabled: false, speakEnabled: false, museEnabled: false,
  }))
  const routes = new Map(), effects = []
  t.after(async () => { for (const off of effects.reverse()) await off() })
  await apply({
    tools: { register: () => () => {} }, agents: { list: () => [] }, on: () => () => {},
    effect(fn) { const off = fn(); if (off) effects.push(off) },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }, { engineRoot: join(import.meta.dirname, '..', 'engine'), dataRoot })

  function call(path = base, { body, method = body ? 'POST' : 'GET', headers, peer = owner } = {}) {
    const binary = Buffer.isBuffer(body)
    const request = new Request(origin + path, {
      method, headers: { host: 'panel.invalid', origin, 'content-type': binary ? 'application/octet-stream' : 'application/json', ...headers },
      body: binary ? body : JSON.stringify(body),
    })
    const route = routes.get(path.split('?')[0])
    return (path.startsWith(base + '/media') ? invokeRoute : invokeJson)(route, request, peer)
  }
  function events(peer, headers = {}) {
    const req = Object.assign(new EventEmitter(), { method: 'GET', headers: { host: 'panel.invalid', origin, ...headers } })
    const frames = []
    const res = Object.assign(new EventEmitter(), {
      writeHead(code) { assert.equal(code, 200) },
      write(chunk) { if (chunk.startsWith('data: ')) frames.push(JSON.parse(chunk.slice(6))) },
      end() { this.writableEnded = true },
    })
    routes.get('/api/lianxi/events').handler(req, res, peer)
    return frames
  }
  return { call, events, routes }
}

test('私有形象仅同源所有者可见，列表、状态、SSE、原片、封面、HEAD 和 Range 同步撤权', async t => {
  const { call, events } = await panel(t)
  const upload = base + '/upload'
  const privateName = '合成私密形象'
  const result = await call(upload + '?name=' + privateName + '&slot=drowsy&activate=1', { body: webm })
  assert.equal(result.status, 200)
  const { id } = result.body.item
  const media = base + '/media?id=' + id
  assert.equal(result.body.activeId, id)
  assert.equal(result.body.slotMap.drowsy, id)
  assert.equal((await call(upload + '?role=poster&id=' + id, { body: jpg })).status, 200)
  const video = await call(media)
  assert.equal(video.status, 200)
  assert.equal(video.headers.get('content-type'), 'video/webm')
  assert.deepEqual(Buffer.from(await video.arrayBuffer()), webm)
  assert.equal((await call(media + '&poster=1')).status, 200)
  const status = '/api/lianxi/status'
  const config = '/api/lianxi/config'
  const setName = companionName => ({ patch: { companionName } })
  assert.equal((await call(config, { body: setName('越权名'), peer: member })).status, 403)
  assert.equal((await call(config, { body: setName('a'.repeat(30)) })).status, 400)
  assert.equal((await call(config, { body: setName('星铃') })).body.config.companionName, '星铃')
  const snapshot = (await call(status)).body.status
  assert.equal(snapshot.config.companionName, '星铃')
  assert.equal(snapshot.customPortraits.activeId, id)
  assert.equal((await call()).body.items[0].name, privateName)
  const cross = { 'sec-fetch-site': 'cross-site' }
  const visible = events(owner)
  const hidden = [events(member), events(owner, cross)]
  for (const options of [
    { peer: null }, { peer: member }, { peer: { ...owner, signal: AbortSignal.abort() } },
    { headers: cross }, { headers: { origin: 'https://other.invalid' } },
  ]) {
    assert.equal((await call(base, options)).status, 403)
    assert.equal((await call(base, { ...options, body: { action: 'select', id: null } })).status, 403)
    assert.equal((await call(upload, { ...options, body: webm })).status, 403)
    assert.equal((await call(media, options)).status, 403)
    assert.equal((await call(media, { ...options, method: 'HEAD' })).status, 403)
    assert.equal((await call(media + '&poster=1', options)).status, 403)
    assert.equal((await call(media, { ...options, headers: { ...options.headers, range: 'bytes=0-1' } })).status, 403)
    assert.equal((await call(status, options)).body.status.customPortraits, undefined)
  }
  const controller = new AbortController()
  const revocable = { ...owner, signal: controller.signal }
  const stopped = events(revocable)
  const pending = call(media, { peer: revocable })
  controller.abort()
  assert.equal((await pending).status, 403)
  const renamed = await call(base, { body: { action: 'rename', id, name: '新形象' } })
  assert.equal(renamed.status, 200)
  assert.equal(stopped.length, 1)
  assert.ok(visible.some(f => f.reason === 'custom-portraits' && f.status.customPortraits.items[0].name === '新形象'))
  for (const frames of hidden) {
    assert.ok(frames.length > 0)
    assert.ok(frames.every(f => !('customPortraits' in f.status) && f.reason !== 'custom-portraits'))
  }
})

test('两台设备并发操作只有一个生效，过期封面、删除、上传和非法请求不改变状态', async t => {
  const { call } = await panel(t)
  const upload = base + '/upload'
  const request = body => call(base, { body })
  const current = async () => (await call()).body
  const initial = await current()
  const attempts = await Promise.all([mp4, webm].map(body => call(upload + '?revision=' + initial.revision, { body })))
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409])
  const result = attempts.find(r => r.status === 200).body
  const { id } = result.item
  const { revision } = result
  const actions = await Promise.all(['晴天', '雨天'].map(name => request({ action: 'rename', id, name, revision })))
  assert.deepEqual(actions.map(r => r.status).sort(), [200, 409])
  const saved = await current()
  const poster = upload + '?role=poster&id=' + id
  for (const stale of [
    await request({ action: 'delete', id, confirmed: true, revision }),
    await call(poster + '&revision=' + revision, { body: jpg }),
    await call(upload + '?revision=' + revision, { body: png }),
  ]) {
    assert.equal(stale.status, 409)
    assert.equal(stale.body.reason, 'stale')
  }
  for (const bad of [
    { action: 'select' }, { action: 'avatar' }, { action: 'bind', slot: 'working' },
    { action: 'rename', id, name: '<bad>' }, { action: 'delete', id }, { action: 'select', id, revision: null },
    { action: 'select', id, revision: '3' }, { action: 'avatar', id, owner: true },
  ]) assert.equal((await request(bad)).status, 400)
  for (const query of ['?role=unknown', '?role=poster', '?revision=1&revision=1', '?avatar=yes', '?slot=bad']) {
    assert.equal((await call(upload + query, { body: jpg })).status, 400)
  }
  assert.equal((await call(poster, { body: webm })).status, 415)
  assert.equal((await call(upload, { body: mp4.subarray(0, 40) })).status, 415)
  assert.deepEqual(await current(), saved)
  const after = await call(poster + '&revision=' + saved.revision, { body: jpg })
  assert.equal(after.body.item.hasPoster, true)
  assert.equal((await request({ action: 'avatar', id, revision: after.body.revision })).body.avatarId, id)
  assert.equal((await request({ action: 'avatar', id: null })).body.avatarId, null)
  assert.equal((await request({ action: 'delete', id, confirmed: true })).body.items.length, 0)
})

test('上传过程中撤权，不等剩余请求体立即停止且不落盘', async t => {
  const { routes, call } = await panel(t)
  const route = routes.get(base + '/upload')
  const controller = new AbortController()
  const req = Object.assign(new EventEmitter(), { method: 'POST', url: route.path, headers: {} })
  const res = { writeHead(code) { this.status = code }, end() {} }
  const pending = route.handler(req, res, { ...owner, signal: controller.signal })
  req.emit('data', png)
  controller.abort()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(res.status, 403)
  req.emit('end')
  await pending
  assert.deepEqual((await call()).body.items, [])
})

test('拒绝长度不符、中断和超限上传，未知长度可多段导入', async t => {
  const { routes, call } = await panel(t)
  const route = routes.get(base + '/upload')
  async function upload(headers, chunks, end = 'end') {
    const req = Object.assign(new EventEmitter(), { method: 'POST', url: route.path, headers })
    const res = { writeHead(code) { this.status = code }, end() {} }
    const pending = route.handler(req, res, owner)
    for (const chunk of chunks) req.emit('data', chunk)
    req.emit(end)
    await pending
    return res.status
  }
  for (const size of [png.length + 1, png.length - 1]) {
    assert.equal(await upload({ 'content-length': String(size) }, [png]), 400)
  }
  assert.equal(await upload({ 'content-length': String(24 * 1024 * 1024 + 1) }, []), 413)
  assert.equal(await upload({}, [png], 'aborted'), 400)
  assert.equal((await call()).body.items.length, 0)
  assert.equal(await upload({}, Array.from(png, byte => Buffer.from([byte]))), 200)
  assert.equal((await call()).body.items.length, 1)
})

test('更新同格式封面保留最新文件，旧实例和超出 32 项的导入不可覆盖已有资料', async t => {
  const dataRoot = directory(t)
  const store = createCustomPortraits({ dataRoot })
  const { id } = store.upload({ bytes: webm }).item
  assert.equal(store.setPoster(id, jpg).ok, true)
  const stale = createCustomPortraits({ dataRoot })
  const newer = replace(jpg, 'Lavc', 'Test')
  assert.equal(store.setPoster(id, newer).ok, true)
  assert.equal(stale.setPoster(id, jpg).reason, 'stale')
  const result = await createCustomPortraits({ dataRoot }).serveMedia(new Request('https://panel.invalid'), id, true)
  assert.deepEqual(Buffer.from(await result.arrayBuffer()), newer)
  const files = readdirSync(join(dataRoot, 'custom-portraits'))
  assert.equal(files.filter(name => name.includes('.poster.')).length, 1)
  assert.ok(!files.some(name => name.endsWith('.tmp')))
  for (let i = 1; i < 32; i++) assert.equal(store.upload({ bytes: png }).ok, true)
  const full = store.list()
  assert.equal(store.upload({ bytes: jpg }).reason, 'limit')
  assert.deepEqual(createCustomPortraits({ dataRoot }).list(), full)
})
