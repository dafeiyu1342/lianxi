import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { createCustomPortraits, detectMedia } from '../panel/src/custom-portrait.js'

const SAMPLE_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const SAMPLE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])
const SAMPLE_WEBP = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'ascii'), Buffer.alloc(16)])
const SAMPLE_MP4 = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from('ftypisom', 'ascii'), Buffer.alloc(12), Buffer.from('mdat12345678', 'ascii')])
const SAMPLE_WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84]), Buffer.from('webm', 'ascii'), Buffer.alloc(24)])

test('魔数校验准确识别图片与视频，拒绝伪装文件与脚本', () => {
  assert.deepEqual(detectMedia(SAMPLE_PNG), { kind: 'image', ext: 'png', mime: 'image/png' })
  assert.deepEqual(detectMedia(SAMPLE_JPG), { kind: 'image', ext: 'jpg', mime: 'image/jpeg' })
  assert.deepEqual(detectMedia(SAMPLE_WEBP), { kind: 'image', ext: 'webp', mime: 'image/webp' })
  assert.deepEqual(detectMedia(SAMPLE_MP4), { kind: 'video', ext: 'mp4', mime: 'video/mp4' })
  assert.deepEqual(detectMedia(SAMPLE_WEBM), { kind: 'video', ext: 'webm', mime: 'video/webm' })

  for (const bad of [
    Buffer.alloc(0),
    Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
    Buffer.from('<html><script>alert(1)</script></html>'),
    Buffer.from('not-a-real-mp4-file-at-all'),
  ]) {
    assert.equal(detectMedia(bad), null)
  }
})

test('自定义形象与状态视频支持上传、状态绑定、封面与头像、Range 分段播放及防篡改', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-cp-'))
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }))
  const store = createCustomPortraits({ dataRoot })

  // 1. 导入自定义图片并设为头像
  const imgRes = store.upload({ bytes: SAMPLE_PNG, name: '夏日晴空', activate: true, setAvatar: true })
  assert.equal(imgRes.ok, true)
  assert.equal(imgRes.item.kind, 'image')
  assert.equal(imgRes.activeId, imgRes.item.id)
  assert.equal(imgRes.avatarId, imgRes.item.id)

  // 2. 导入自定义状态视频并绑定到 working 和 asleep
  const vidRes = store.upload({ bytes: SAMPLE_MP4, name: '窗边工作动画', bindSlot: 'working' })
  assert.equal(vidRes.ok, true)
  assert.equal(vidRes.item.kind, 'video')
  assert.equal(vidRes.item.hasPoster, false)
  assert.equal(vidRes.slotMap.working, vidRes.item.id)
  // 无封面视频不能直接设为头像
  assert.equal(store.setAvatar(vidRes.item.id).reason, 'no-poster')
  // 补传视频首帧封面后可设为头像
  const posterRes = store.setPoster(vidRes.item.id, SAMPLE_JPG)
  assert.equal(posterRes.ok, true)
  assert.equal(posterRes.item.hasPoster, true)
  assert.equal(store.setAvatar(vidRes.item.id).ok, true)
  assert.equal(store.bind('asleep', vidRes.item.id).ok, true)

  // 3. 流式播放：GET 200、HEAD 200、ETag 304、Range 206、越界 416
  const full = await store.serveMedia(new Request('https://panel.invalid/media'), vidRes.item.id)
  assert.equal(full.status, 200)
  assert.equal(full.headers.get('content-type'), 'video/mp4')
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(full.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), SAMPLE_MP4)

  const etag = full.headers.get('etag')
  assert.equal((await store.serveMedia(new Request('https://panel.invalid/media', { headers: { 'if-none-match': etag } }), vidRes.item.id)).status, 304)
  const head = await store.serveMedia(new Request('https://panel.invalid/media', { method: 'HEAD' }), vidRes.item.id)
  assert.equal(head.status, 200)
  assert.equal(head.body, null)

  const partial = await store.serveMedia(new Request('https://panel.invalid/media', { headers: { range: 'bytes=0-7' } }), vidRes.item.id)
  assert.equal(partial.status, 206)
  assert.equal(partial.headers.get('content-range'), `bytes 0-7/${SAMPLE_MP4.length}`)
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), SAMPLE_MP4.subarray(0, 8))

  const badRange = await store.serveMedia(new Request('https://panel.invalid/media', { headers: { range: 'bytes=9999-' } }), vidRes.item.id)
  assert.equal(badRange.status, 416)

  // 封面读取
  const posterHttp = await store.serveMedia(new Request('https://panel.invalid/media'), vidRes.item.id, true)
  assert.equal(posterHttp.status, 200)
  assert.equal(posterHttp.headers.get('content-type'), 'image/jpeg')
  assert.deepEqual(Buffer.from(await posterHttp.arrayBuffer()), SAMPLE_JPG)

  // 4. 重启后完整恢复
  const reopened = createCustomPortraits({ dataRoot })
  const listed = reopened.list()
  assert.equal(listed.items.length, 2)
  assert.equal(listed.activeId, imgRes.item.id)
  assert.equal(listed.avatarId, vidRes.item.id)
  assert.equal(listed.slotMap.working, vidRes.item.id)
  assert.equal(listed.slotMap.asleep, vidRes.item.id)

  // 5. 篡改磁盘文件或替换为符号链接时，哈希与 O_NOFOLLOW 拒绝返回 404
  const videoFile = join(dataRoot, 'custom-portraits', `${vidRes.item.id}.mp4`)
  writeFileSync(videoFile, Buffer.from('tampered-video-bytes'))
  assert.equal((await reopened.serveMedia(new Request('https://panel.invalid/media'), vidRes.item.id)).status, 404)
  if (process.platform !== 'win32') {
    rmSync(videoFile)
    symlinkSync(join(dataRoot, 'custom-portraits', `${imgRes.item.id}.png`), videoFile)
    assert.equal((await reopened.serveMedia(new Request('https://panel.invalid/media'), vidRes.item.id)).status, 404)
  }

  // 6. 删除自动清理绑定、固定与头像
  assert.equal(reopened.remove(vidRes.item.id).ok, true)
  assert.equal(reopened.summary().avatarId, null)
  assert.equal(reopened.summary().slotMap.working, null)
  assert.equal(reopened.summary().slotMap.asleep, null)
  assert.equal(reopened.summary().items.length, 1)
})

test('HTTP 路由鉴权：普通成员可读但禁止上传/修改，所有者可上传并改名，拒绝非法媒体与非法名称', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-cp-http-'))
  t.after(() => rmSync(dataRoot, { recursive: true, force: true }))
  const { apply } = await import(pathToFileURL(join(process.cwd(), 'panel/src/index.js')).href)
  const routes = new Map()
  const effects = []
  const ctx = {
    tools: { register: () => () => {} },
    logger: { warn: () => {} },
    effect: fn => { const d = fn(); if (typeof d === 'function') effects.push(d); return d },
    on: () => () => {},
    agents: { list: () => [] },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }
  await apply(ctx, { engineRoot: join(process.cwd(), 'engine'), dataRoot })
  t.after(() => { for (const d of effects.reverse()) d() })

  const callHandler = (path, { method = 'GET', headers = {}, body = null, query = '' } = {}, peer = { principal: { kind: 'owner' } }) =>
    new Promise((resolve, reject) => {
      const route = routes.get(path)
      const req = Readable.from(body ? [Buffer.isBuffer(body) ? body : Buffer.from(body)] : [])
      req.method = method
      req.url = path + query
      req.headers = { host: '127.0.0.1', origin: 'http://127.0.0.1', ...headers }
      let status = 200
      const chunks = []
      const res = {
        headersSent: false,
        writeHead(s) { status = s; this.headersSent = true },
        end(data) {
          if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data))
          const raw = Buffer.concat(chunks).toString('utf8')
          resolve({ status, body: raw ? JSON.parse(raw) : null })
        },
      }
      Promise.resolve(route.handler(req, res, peer)).catch(reject)
    })

  const memberPeer = { principal: { kind: 'authenticated' } }
  // 成员只读
  assert.equal((await callHandler('/api/lianxi/custom-portraits', {}, memberPeer)).status, 200)
  assert.equal((await callHandler('/api/lianxi/custom-portraits/upload', { method: 'POST', body: SAMPLE_WEBM }, memberPeer)).status, 403)
  assert.equal((await callHandler('/api/lianxi/config', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ patch: { companionName: '越权名' } }),
  }, memberPeer)).status, 403)

  // 所有者上传非法伪装视频 → 415
  assert.equal((await callHandler('/api/lianxi/custom-portraits/upload', {
    method: 'POST', query: '?name=bad', body: Buffer.from('<script>alert(1)</script>'),
  })).status, 415)

  // 所有者上传 WebM 状态动画并激活
  const up = await callHandler('/api/lianxi/custom-portraits/upload', {
    method: 'POST', query: '?name=夜雨动画&slot=drowsy&activate=1', body: SAMPLE_WEBM,
  })
  assert.equal(up.status, 200)
  assert.equal(up.body.ok, true)
  assert.equal(up.body.item.kind, 'video')
  assert.equal(up.body.activeId, up.body.item.id)
  assert.equal(up.body.slotMap.drowsy, up.body.item.id)

  // 通过 resource 路由访问媒体
  const mediaRoute = routes.get('/api/lianxi/custom-portraits/media')
  const mediaRes = await mediaRoute.resource(new Request(`http://127.0.0.1/api/lianxi/custom-portraits/media?id=${up.body.item.id}`))
  assert.equal(mediaRes.status, 200)
  assert.equal(mediaRes.headers.get('content-type'), 'video/webm')
  assert.deepEqual(Buffer.from(await mediaRes.arrayBuffer()), SAMPLE_WEBM)

  // 所有者通过 /config 修改自定义名称（合法与非法校验）
  const badName = await callHandler('/api/lianxi/config', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ patch: { companionName: 'a'.repeat(30) } }),
  })
  assert.equal(badName.status, 400)

  const goodName = await callHandler('/api/lianxi/config', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ patch: { companionName: '星铃' } }),
  })
  assert.equal(goodName.status, 200)
  assert.equal(goodName.body.config.companionName, '星铃')

  // /status 中反映自定义名与自定义形象摘要
  const stRoute = routes.get('/api/lianxi/status')
  const stRes = await stRoute.resource(new Request('http://127.0.0.1/api/lianxi/status', {
    headers: { host: '127.0.0.1', origin: 'http://127.0.0.1' },
  }), { principal: { kind: 'owner' } })
  assert.equal(stRes.status, 200)
  const stBody = await stRes.json()
  assert.equal(stBody.status.config.companionName, '星铃')
  assert.equal(stBody.status.customPortraits.activeId, up.body.item.id)
})
