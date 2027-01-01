// 自定义形象（图片）与自定义状态动画（视频）的本机安全存储与流式访问。
// 存在 <dataRoot>/custom-portraits/ 下，随整库备份保留、升级插件不丢；绝不信任文件名或客户端 MIME。
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { join } from 'node:path'

// 与媒体收件相同，宿主只读插件入口时可能尚未装好内嵌引擎。
const imageRules = new URL('../engine/src/core/painting-image.js', import.meta.url)
const images = existsSync(imageRules) ? await import(imageRules.href) : null

export const MAX_CUSTOM_PORTRAITS = 32
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
export const MAX_VIDEO_BYTES = 24 * 1024 * 1024
export const MAX_POSTER_BYTES = 4 * 1024 * 1024
export const PORTRAIT_SLOTS = Object.freeze(['awake', 'happy', 'listening', 'working', 'drowsy', 'asleep'])

const SLOT_SET = new Set(PORTRAIT_SLOTS)
const ID_RE = /^cp_[0-9a-f]{16}$/
const DIGEST_RE = /^[0-9a-f]{64}$/
const EXT_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
})
const IMAGE_EXTS = new Set(['png', 'jpg', 'webp'])
const BAD_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/u

const RESPONSE_HEADERS = Object.freeze({
  'cache-control': 'private, no-store, no-transform',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
})

const sha256 = buf => createHash('sha256').update(buf).digest('hex')

// MP4 只沿视频轨核对样本描述和数据区；不递归解析未知 box，也不扫描压缩内容找标签。
function mp4Boxes(bytes, offset = 0) {
  const boxes = []
  while (offset < bytes?.length) {
    if (offset + 8 > bytes.length || boxes.length >= 4096) return []
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    let size = bytes.readUInt32BE(offset)
    const header = size === 1 ? 16 : 8
    if (offset + header > bytes.length) return []
    if (size === 1) size = Number(bytes.readBigUInt64BE(offset + 8))
    else if (size === 0) size = bytes.length - offset
    if (size < header || offset + size > bytes.length) return []
    boxes.push({ type, data: bytes.subarray(offset + header, offset + size) })
    offset += size
  }
  return boxes
}

const field = (entries, type) => entries.find(entry => entry.type === type)?.data
const dimensions = (w, h) => w > 0 && h > 0 && w <= 8192 && h <= 8192 && w * h <= 16 * 1024 * 1024
const VIDEO_CONFIG = new Map([
  ['avc1', 'avcC'], ['avc3', 'avcC'], ['hvc1', 'hvcC'], ['hev1', 'hvcC'],
  ['vp09', 'vpcC'], ['av01', 'av1C'], ['mp4v', 'esds'],
])

function mp4Video(bytes) {
  const boxes = mp4Boxes(bytes)
  const brand = field(boxes, 'ftyp')
  if (!brand || brand.length < 8 || brand.length % 4 ||
      !/^(?:isom|iso[2-9]|mp4[12]|avc1|av01|M4V |MSNV|dash|cmfc)$/.test(brand.toString('latin1', 0, 4))) return false
  const movie = mp4Boxes(field(boxes, 'moov'))
  const media = boxes.filter(box => box.type === 'mdat' && box.data.length > 0)
  if (!media.length || !field(movie, 'mvhd')) return false
  const fragmented = boxes.some(box => box.type === 'moof' && mp4Boxes(box.data).some(fragment => {
    if (fragment.type !== 'traf') return false
    const run = field(mp4Boxes(fragment.data), 'trun')
    return run?.length >= 8 && run.readUInt32BE(4) > 0
  }))
  return movie.some(track => {
    if (track.type !== 'trak') return false
    const mdia = mp4Boxes(field(mp4Boxes(track.data), 'mdia'))
    if (field(mdia, 'hdlr')?.toString('latin1', 8, 12) !== 'vide') return false
    const table = mp4Boxes(field(mp4Boxes(field(mdia, 'minf')), 'stbl'))
    const description = field(table, 'stsd')
    if (!description || description.length < 8 || !description.readUInt32BE(4)) return false
    const [sample] = mp4Boxes(description, 8)
    if (!sample || sample.data.length < 78 || !dimensions(sample.data.readUInt16BE(24), sample.data.readUInt16BE(26))) return false
    const config = field(mp4Boxes(sample.data, 78), VIDEO_CONFIG.get(sample.type))
    if (!config?.length) return false
    const sizes = field(table, 'stsz')
    if (!sizes || sizes.length < 12) return false
    const count = sizes.readUInt32BE(8), fixed = sizes.readUInt32BE(4)
    if (!count) return fragmented
    if (!fixed && sizes.length < 12 + 4 * count) return false
    const size = fixed || sizes.readUInt32BE(12)
    const short = field(table, 'stco'), long = field(table, 'co64')
    const offset = short?.length >= 12 ? short.readUInt32BE(8) : long?.length >= 16 ? Number(long.readBigUInt64BE(8)) : -1
    return size > 0 && media.some(({ data }) => {
      const start = data.byteOffset - bytes.byteOffset
      return start <= offset && offset + size <= start + data.length
    })
  })
}

// EBML 长度使用变长整数。流式录制允许 Segment / Cluster 长度未知。
function vint(bytes, offset) {
  const width = Math.clz32(bytes[offset]) - 23
  if (width > 8 || offset + width > bytes.length) return null
  const mask = 0xff >>> width
  let value = bytes[offset] & mask, unknown = value === mask
  for (let i = 1; i < width; i++) {
    value = value * 256 + bytes[offset + i]
    unknown &&= bytes[offset + i] === 255
  }
  return { width, value, unknown }
}

function ebmlElements(bytes) {
  const entries = []
  for (let i = 0; i < bytes?.length;) {
    const id = vint(bytes, i)
    if (!id || id.width > 4 || entries.length >= 16384) return []
    const type = bytes.readUIntBE(i, id.width)
    i += id.width
    const size = vint(bytes, i)
    if (!size || (size.unknown && type !== 0x18538067 && type !== 0x1f43b675)) return []
    i += size.width
    const end = size.unknown ? bytes.length : i + size.value
    if (end > bytes.length) return []
    entries.push({ type, data: bytes.subarray(i, end) })
    i = end
  }
  return entries
}

function webmVideo(bytes) {
  const root = ebmlElements(bytes)
  const header = ebmlElements(field(root, 0x1a45dfa3))
  if (field(header, 0x4282)?.toString('latin1') !== 'webm') return false
  const segment = ebmlElements(field(root, 0x18538067))
  const tracks = new Set()
  const uint = buf => buf?.length && buf.length <= 4 ? buf.readUIntBE(0, buf.length) : null
  for (const entry of ebmlElements(field(segment, 0x1654ae6b))) {
    if (entry.type !== 0xae) continue
    const track = ebmlElements(entry.data)
    const id = uint(field(track, 0xd7))
    const video = ebmlElements(field(track, 0xe0))
    if (id && uint(field(track, 0x83)) === 1 && /^V_(VP8|VP9|AV1)$/.test(field(track, 0x86)?.toString('latin1')) &&
        dimensions(uint(field(video, 0xb0)), uint(field(video, 0xba)))) tracks.add(id)
  }
  return tracks.size > 0 && segment.some(cluster => cluster.type === 0x1f43b675 && ebmlElements(cluster.data).some(entry => {
    const block = entry.type === 0xa3 ? entry.data : entry.type === 0xa0 ? field(ebmlElements(entry.data), 0xa1) : null
    if (!block) return false
    const track = vint(block, 0)
    return track && tracks.has(track.value) && block.length > track.width + 3
  }))
}

// 服务器检查结构、尺寸和视频样本，浏览器在导入前实际解码图片或视频首帧。
export function detectMedia(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16 || bytes.length > MAX_VIDEO_BYTES) return null
  if (bytes.toString('latin1', 4, 8) === 'ftyp' && mp4Video(bytes)) return { kind: 'video', ext: 'mp4', mime: EXT_MIME.mp4 }
  if (bytes.readUInt32BE(0) === 0x1a45dfa3 && webmVideo(bytes)) return { kind: 'video', ext: 'webm', mime: EXT_MIME.webm }
  const ext = images?.imageFormat(bytes, MAX_IMAGE_BYTES)
  return IMAGE_EXTS.has(ext) ? { kind: 'image', ext, mime: EXT_MIME[ext] } : null
}

function cleanLabel(raw) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || !trimmed.isWellFormed() || BAD_NAME.test(trimmed)) return null
  const chars = [...trimmed]
  if (chars.length > 32) return chars.slice(0, 32).join('')
  return trimmed
}

function emptySlotMap() {
  return Object.fromEntries(PORTRAIT_SLOTS.map(s => [s, null]))
}

function writeAtomic(file, bytes) {
  const tmp = file + '.' + randomUUID() + '.tmp'
  try {
    writeFileSync(tmp, bytes, { mode: 0o600 })
    renameSync(tmp, file)
  } catch (err) {
    try { unlinkSync(tmp) } catch {}
    throw err
  }
}

function byteRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return start <= end ? { start, end } : null
}

async function readVerified(file, expectedHash, maxBytes, ext) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat({ bigint: true })
    if (!stat.isFile() || stat.size <= 0n || stat.size > BigInt(maxBytes)) throw new Error('invalid-asset')
    const data = Buffer.alloc(Number(stat.size))
    for (let offset = 0; offset < data.length;) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset)
      if (!bytesRead) throw new Error('short-read')
      offset += bytesRead
    }
    if (sha256(data) !== expectedHash || detectMedia(data)?.ext !== ext) throw new Error('invalid-asset')
    return data
  } finally {
    await handle.close()
  }
}

const fail = reason => ({ ok: false, reason })
const validId = id => typeof id === 'string' && ID_RE.test(id)
const digest = value => typeof value === 'string' && DIGEST_RE.test(value)

function parseManifest(text) {
  if (text === null) return { version: 1, revision: 1, activeId: null, avatarId: null, slotMap: emptySlotMap(), items: [] }
  const raw = JSON.parse(text)
  if (raw?.version !== 1 || !Array.isArray(raw.items) || raw.items.length > MAX_CUSTOM_PORTRAITS) return null
  // 早期 v1 清单只有进程内修订号。第一次修改时才将它持久化。
  const { revision = 1, activeId, avatarId, slotMap, items } = raw
  if (!Number.isSafeInteger(revision) || revision < 1 || revision >= Number.MAX_SAFE_INTEGER) return null
  const seen = new Set()
  for (const item of items) {
    if (!validId(item?.id) || seen.has(item.id) || !cleanLabel(item.name)) return null
    const { kind, ext, size, posterExt, posterSha256 } = item
    if (!['image', 'video'].includes(kind) || typeof ext !== 'string' || !Object.hasOwn(EXT_MIME, ext) ||
        (kind === 'image') !== IMAGE_EXTS.has(ext) || !digest(item.sha256) || !Number.isSafeInteger(item.createdAt) ||
        !Number.isSafeInteger(size) || size <= 0 || size > (kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) return null
    if ((posterExt !== null || posterSha256 !== null) &&
        (kind !== 'video' || !IMAGE_EXTS.has(posterExt) || !digest(posterSha256))) return null
    if (item.id === avatarId && kind === 'video' && !posterExt) return null
    seen.add(item.id)
  }
  const valid = id => id === null || seen.has(id)
  if (!valid(activeId) || !valid(avatarId) || !PORTRAIT_SLOTS.every(slot => valid(slotMap?.[slot]))) return null
  return { version: 1, revision, activeId, avatarId, slotMap, items }
}

function publicItem({ id, name, kind, ext, size, posterExt, createdAt }) {
  return { id, name, kind, mime: EXT_MIME[ext], size, hasPoster: kind === 'image' || !!posterExt, createdAt }
}

export function createCustomPortraits({ dataRoot }) {
  const dir = join(dataRoot, 'custom-portraits')
  const manifestFile = join(dir, 'manifest.json')
  const cache = new Map()

  function readManifest() {
    const directory = lstatSync(dir, { throwIfNoEntry: false })
    if (directory && !directory.isDirectory()) throw new Error('invalid-directory')
    const stat = lstatSync(manifestFile, { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile() || stat.size > 256 * 1024) throw new Error('invalid-manifest')
    return readFileSync(manifestFile, 'utf8')
  }

  let manifest, state
  try {
    manifest = readManifest()
    state = parseManifest(manifest)
  } catch { /* 读盘或解析失败时只禁用自定义素材，保留原始清单。 */ }
  if (!state) {
    const unavailable = () => fail('storage-error')
    return {
      summary: () => null, list: unavailable, upload: unavailable, setPoster: unavailable, select: unavailable,
      bind: unavailable, setAvatar: unavailable, rename: unavailable, remove: unavailable,
      serveMedia: async () => new Response(null, { status: 503, headers: RESPONSE_HEADERS }),
    }
  }

  const find = id => state.items.find(item => item.id === id)
  const asset = (item, poster) => join(dir, item.id + (poster
    ? '.poster.' + (item.posterAlt ? 'alt.' : '') + item.posterExt
    : '.' + item.ext))

  function summary() {
    const { revision, activeId, avatarId, slotMap, items } = state
    return { revision, activeId, avatarId, slotMap: { ...slotMap }, items: items.map(publicItem) }
  }

  function list() {
    return {
      ok: true, ...summary(),
      limits: {
        maxItems: MAX_CUSTOM_PORTRAITS, maxImageBytes: MAX_IMAGE_BYTES,
        maxVideoBytes: MAX_VIDEO_BYTES, slots: [...PORTRAIT_SLOTS],
      },
    }
  }

  function discard(file) {
    cache.delete(file)
    try { unlinkSync(file) } catch { /* 清单已解除引用，文件可能已丢失。 */ }
  }

  // 整个提交同步完成。写清单前不覆盖旧封面，提交失败只清理本次新文件。
  function save(patch, item, bytes) {
    if (readManifest() !== manifest) return fail('stale')
    const next = { ...state, ...patch, revision: state.revision + 1 }
    const text = JSON.stringify(next, null, 2)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const file = bytes && asset(item, !!item.posterExt)
    if (file) writeAtomic(file, bytes)
    try {
      writeAtomic(manifestFile, text)
    } catch (error) {
      if (file) discard(file)
      throw error
    }
    manifest = text
    state = next
    return { ok: true, ...summary(), ...(item && { item: publicItem(item) }) }
  }

  function upload({ bytes, name, bindSlot = null, activate = false, setAvatar = false }) {
    if (!Buffer.isBuffer(bytes) || !bytes.length) return fail('empty-file')
    if (state.items.length >= MAX_CUSTOM_PORTRAITS) return fail('limit')
    if (bindSlot !== null && !SLOT_SET.has(bindSlot)) return fail('invalid-slot')
    const detected = detectMedia(bytes)
    if (!detected) return fail(bytes.length > MAX_IMAGE_BYTES ? 'too-large' : 'unsupported-media')
    if (setAvatar && detected.kind === 'video') return fail('no-poster')
    const label = name === undefined || name === ''
      ? (detected.kind === 'video' ? '自定义动画 ' : '自定义形象 ') + (state.items.length + 1) : cleanLabel(name)
    if (!label) return fail('invalid-name')
    const id = 'cp_' + randomBytes(8).toString('hex')
    const item = {
      id, name: label, ...detected, size: bytes.length, sha256: sha256(bytes),
      posterExt: null, posterSha256: null, createdAt: Date.now(),
    }
    const patch = { items: [item, ...state.items] }
    if (bindSlot) {
      patch.slotMap = { ...state.slotMap, [bindSlot]: id }
      patch.activeId = null
    }
    if (activate) patch.activeId = id
    if (setAvatar) patch.avatarId = id
    return save(patch, item, bytes)
  }

  function setPoster(id, bytes) {
    if (!validId(id)) return fail('invalid-id')
    const target = find(id)
    if (!target) return fail('not-found')
    if (target.kind !== 'video') return fail('invalid-input')
    if (!Buffer.isBuffer(bytes) || !bytes.length) return fail('empty-file')
    if (bytes.length > MAX_POSTER_BYTES) return fail('too-large')
    const detected = detectMedia(bytes)
    if (detected?.kind !== 'image') return fail('unsupported-media')
    const updated = {
      ...target, posterExt: detected.ext, posterSha256: sha256(bytes),
      posterAlt: target.posterExt === detected.ext && !target.posterAlt,
    }
    const result = save({ items: state.items.map(item => item === target ? updated : item) }, updated, bytes)
    if (result.ok && target.posterExt) discard(asset(target, true))
    return result
  }

  function select(activeId) {
    if (activeId !== null && !find(activeId)) return fail('not-found')
    return state.activeId === activeId ? { ok: true, ...summary() } : save({ activeId })
  }

  function bind(slot, id) {
    if (!SLOT_SET.has(slot)) return fail('invalid-slot')
    if (id !== null && !find(id)) return fail('not-found')
    const activeId = id === null ? state.activeId : null
    if (state.slotMap[slot] === id && state.activeId === activeId) return { ok: true, ...summary() }
    return save({ activeId, slotMap: { ...state.slotMap, [slot]: id } })
  }

  function setAvatar(avatarId) {
    if (avatarId !== null) {
      const target = find(avatarId)
      if (!target) return fail('not-found')
      if (target.kind !== 'image' && !target.posterExt) return fail('no-poster')
    }
    return state.avatarId === avatarId ? { ok: true, ...summary() } : save({ avatarId })
  }

  function rename(id, name) {
    if (!validId(id)) return fail('invalid-id')
    const target = find(id)
    if (!target) return fail('not-found')
    const label = cleanLabel(name)
    if (!label) return fail('invalid-name')
    const updated = { ...target, name: label }
    return save({ items: state.items.map(item => item === target ? updated : item) }, updated)
  }

  function remove(id) {
    if (!validId(id)) return fail('invalid-id')
    const target = find(id)
    if (!target) return fail('not-found')
    const slotMap = { ...state.slotMap }
    for (const slot of PORTRAIT_SLOTS) if (slotMap[slot] === id) slotMap[slot] = null
    const result = save({
      activeId: state.activeId === id ? null : state.activeId,
      avatarId: state.avatarId === id ? null : state.avatarId,
      slotMap, items: state.items.filter(item => item !== target),
    })
    if (result.ok) {
      discard(asset(target, false))
      if (target.posterExt) discard(asset(target, true))
    }
    return result
  }

  // 同一文件的并发 Range 只开一次。复用前核对文件版本，最多保留两个已校验素材。
  async function verified(item, poster) {
    const file = asset(item, poster)
    const expected = poster ? item.posterSha256 : item.sha256
    const ext = poster ? item.posterExt : item.ext
    const max = poster ? MAX_POSTER_BYTES : item.kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES
    if (!lstatSync(dir).isDirectory()) throw new Error('invalid-directory')
    const stat = await fs.lstat(file, { bigint: true })
    if (!stat.isFile() || stat.size <= 0n || stat.size > BigInt(max) ||
        (!poster && stat.size !== BigInt(item.size))) throw new Error('invalid-asset')
    const key = [expected, stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
    let entry = cache.get(file)
    if (entry?.key !== key) entry = { key, ready: readVerified(file, expected, max, ext) }
    cache.delete(file)
    cache.set(file, entry)
    if (cache.size > 2) cache.delete(cache.keys().next().value)
    try {
      const data = await entry.ready
      const current = find(item.id)
      if ((poster ? current?.posterSha256 : current?.sha256) !== expected) throw new Error('removed')
      return data
    } catch (error) {
      if (cache.get(file) === entry) cache.delete(file)
      throw error
    }
  }

  async function serveMedia(request, id, poster = false) {
    const { method, headers } = request
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { ...RESPONSE_HEADERS, allow: 'GET, HEAD' } })
    }
    const item = find(id)
    const usePoster = poster && item?.kind === 'video'
    if (!item || (usePoster && !item.posterExt)) return new Response(null, { status: 404, headers: RESPONSE_HEADERS })
    let data
    try { data = await verified(item, usePoster) }
    catch { return new Response(null, { status: 404, headers: RESPONSE_HEADERS }) }

    const video = !usePoster && item.kind === 'video'
    const etag = '"' + (usePoster ? item.posterSha256 : item.sha256) + '"'
    const meta = { ...RESPONSE_HEADERS, 'content-type': EXT_MIME[usePoster ? item.posterExt : item.ext], etag }
    if (video) meta['accept-ranges'] = 'bytes'
    if (headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: meta })
    const size = data.length
    const range = headers.get('range'), validator = headers.get('if-range')
    if (video && method === 'GET' && range !== null && (validator === null || validator === etag)) {
      const slice = byteRange(range, size)
      if (!slice) return new Response(null, {
        status: 416, headers: { ...meta, 'content-range': 'bytes */' + size, 'content-length': '0' },
      })
      const { start, end } = slice
      return new Response(data.subarray(start, end + 1), {
        status: 206,
        headers: { ...meta, 'content-range': 'bytes ' + start + '-' + end + '/' + size, 'content-length': String(end - start + 1) },
      })
    }
    return new Response(method === 'HEAD' ? null : data, { headers: { ...meta, 'content-length': String(size) } })
  }

  return { get revision() { return state.revision }, summary, list, upload, setPoster, select, bind, setAvatar, rename, remove, serveMedia }
}
