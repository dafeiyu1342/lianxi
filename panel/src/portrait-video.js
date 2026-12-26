// DSH 在进入此资源前完成鉴权。文件名只由登记的两位编号生成，不接收请求中的路径。
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'

const DIGEST = /^[0-9a-f]{64}$/
const MAX_BYTES = 8n * 1024n * 1024n
const clips = new Map()
const headers = {
  'cache-control': 'private, no-cache, no-transform',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
}

function stamp(stat) {
  if (!stat.isFile() || stat.size <= 0n || stat.size > MAX_BYTES) throw new Error('invalid asset')
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

async function verified(file, expected, version) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat({ bigint: true })
    if (stamp(stat) !== version) throw new Error('asset changed')
    // 限定一次读取的总量。只返回实际通过核对的字节，不重新打开路径。
    const data = Buffer.alloc(Number(stat.size))
    for (let offset = 0; offset < data.length;) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw new Error('short read')
      offset += bytesRead
    }
    if (createHash('sha256').update(data).digest('hex') !== expected) throw new Error('unapproved asset')
    return data
  } finally { await handle.close() }
}

async function clip(id, image, video) {
  const jpg = new URL('../art/' + id + '.jpg', import.meta.url)
  const mp4 = new URL('../art/clips/' + id + '.mp4', import.meta.url)
  const [picture, movie] = await Promise.all([jpg, mp4].map(async file => stamp(await fs.lstat(file, { bigint: true }))))
  const key = [image, video, picture, movie].join('/')
  // 同一文件的并发分段共用一次校验。切图时最多保留最近两条成片。
  let entry = clips.get(id)
  if (entry?.key !== key) {
    const ready = verified(jpg, image, picture).then(() => verified(mp4, video, movie))
    entry = { key, ready }
  }
  clips.delete(id)
  clips.set(id, entry)
  if (clips.size > 2) clips.delete(clips.keys().next().value)
  try { return await entry.ready } catch (error) {
    if (clips.get(id) === entry) clips.delete(id)
    throw error
  }
}

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? { start, end } : null
}

// 同号视频的完整首帧。独立校验，视频损坏、拒播或减少动态时仍可使用。
export async function portraitPoster(request, id, approved) {
  if (request.method !== 'GET') return new Response(null, { status:405,headers:{...headers,allow:'GET'} })
  const hash = approved?.poster
  if (typeof id !== 'string' || !/^(?:0[1235-9]|1[01])$/.test(id) || typeof hash !== 'string' || !DIGEST.test(hash)) {
    return new Response(null, {status:404,headers})
  }
  try {
    const file = new URL('../art/posters/' + id + '.jpg', import.meta.url)
    const data = await verified(file, hash, stamp(await fs.lstat(file,{bigint:true})))
    const etag = '"'+hash+'"'
    const meta = {...headers,'content-type':'image/jpeg',etag}
    if (request.headers.get('if-none-match') === etag) return new Response(null,{status:304,headers:meta})
    return new Response(data,{headers:{...meta,'content-length':String(data.length)}})
  } catch { return new Response(null,{status:404,headers}) }
}

export async function portraitVideo(request, id, approved) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } })
  }
  const { image, video } = approved ?? {}
  let data
  if (typeof id === 'string' && /^(?:0[1235-9]|1[01])$/.test(id) &&
      [image, video].every(value => typeof value === 'string' && DIGEST.test(value))) {
    try { data = await clip(id, image, video) } catch { /* 文件缺失、更新或校验失败都回退静态图 */ }
  }
  if (!data) return new Response(null, { status: 404, headers })

  const etag = '"' + video + '"'
  const meta = { ...headers, 'content-type': 'video/mp4', 'accept-ranges': 'bytes', etag }
  if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: meta })
  const range = request.headers.get('range')
  const validator = request.headers.get('if-range')
  const size = data.length
  if (request.method === 'GET' && range !== null && (validator === null || validator === etag)) {
    const slice = byteRange(range, size)
    if (!slice) return new Response(null, { status: 416, headers: {
      ...meta, 'content-range': 'bytes */' + size, 'content-length': '0',
    } })
    const { start, end } = slice
    return new Response(data.subarray(start, end + 1), { status: 206, headers: {
      ...meta, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1),
    } })
  }
  return new Response(request.method === 'HEAD' ? null : data, {
    headers: { ...meta, 'content-length': String(size) },
  })
}
