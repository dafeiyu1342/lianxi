// 自定义形象（图片）与自定义状态动画（视频）的本机安全存储与流式访问。
// 存在 <dataRoot>/custom-portraits/ 下，随整库备份保留、升级插件不丢；绝不信任文件名或客户端 MIME。
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { constants, lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import { join } from 'node:path'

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
  'cache-control': 'private, no-cache, no-transform',
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
})

const sha256 = buf => createHash('sha256').update(buf).digest('hex')

/** 严格按文件头魔数识别图片与视频类型，不信任扩展名与 Content-Type。 */
export function detectMedia(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
      buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { kind: 'image', ext: 'png', mime: 'image/png' }
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'image', ext: 'jpg', mime: 'image/jpeg' }
  }
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { kind: 'image', ext: 'webp', mime: 'image/webp' }
  }
  // ISO BMFF (MP4 / M4V / QuickTime 兼容)：box size >= 12，offset 4..7 为 'ftyp'，brand 为可见 ASCII
  const boxSize = buf.readUInt32BE(0)
  if ((boxSize === 1 || (boxSize >= 12 && boxSize <= buf.length)) &&
      buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii')
    if (/^[A-Za-z0-9 _-]{4}$/.test(brand)) {
      return { kind: 'video', ext: 'mp4', mime: 'video/mp4' }
    }
  }
  // WebM：EBML 头 1A 45 DF A3 且头部包含 webm DocType
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const head = buf.subarray(0, Math.min(4096, buf.length))
    if (head.includes(Buffer.from('webm', 'ascii'))) {
      return { kind: 'video', ext: 'webm', mime: 'video/webm' }
    }
  }
  return null
}

function cleanLabel(raw, fallback) {
  if (typeof raw !== 'string') return fallback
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

async function readVerified(file, expectedHash, maxBytes) {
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
    if (sha256(data) !== expectedHash) throw new Error('hash-mismatch')
    return data
  } finally {
    await handle.close()
  }
}

export function createCustomPortraits({ dataRoot }) {
  const dir = join(dataRoot, 'custom-portraits')
  const manifestFile = join(dir, 'manifest.json')
  let revision = 1

  function normalizeState(raw) {
    const items = []
    const seen = new Set()
    if (Array.isArray(raw?.items)) {
      for (const entry of raw.items) {
        if (!entry || typeof entry !== 'object') continue
        const { id, name, kind, ext, size, sha256: digest, posterExt, posterSha256, createdAt } = entry
        if (typeof id !== 'string' || !ID_RE.test(id) || seen.has(id)) continue
        if (!['image', 'video'].includes(kind) || !Object.hasOwn(EXT_MIME, ext)) continue
        if (kind === 'image' !== IMAGE_EXTS.has(ext)) continue
        if (typeof digest !== 'string' || !DIGEST_RE.test(digest)) continue
        if (!Number.isSafeInteger(size) || size <= 0 || size > (kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) continue
        const validPoster = typeof posterExt === 'string' && IMAGE_EXTS.has(posterExt) &&
          typeof posterSha256 === 'string' && DIGEST_RE.test(posterSha256)
        const label = cleanLabel(name, kind === 'video' ? '自定义动画' : '自定义形象') || (kind === 'video' ? '自定义动画' : '自定义形象')
        seen.add(id)
        items.push({
          id,
          name: label,
          kind,
          mime: EXT_MIME[ext],
          ext,
          size,
          sha256: digest,
          posterExt: validPoster ? posterExt : null,
          posterSha256: validPoster ? posterSha256 : null,
          createdAt: Number.isSafeInteger(createdAt) ? createdAt : 0,
        })
        if (items.length >= MAX_CUSTOM_PORTRAITS) break
      }
    }
    const byId = new Map(items.map(i => [i.id, i]))
    const activeId = typeof raw?.activeId === 'string' && byId.has(raw.activeId) ? raw.activeId : null
    const avatarEntry = typeof raw?.avatarId === 'string' ? byId.get(raw.avatarId) : null
    const avatarId = avatarEntry && (avatarEntry.kind === 'image' || avatarEntry.posterExt) ? avatarEntry.id : null
    const slotMap = emptySlotMap()
    if (raw?.slotMap && typeof raw.slotMap === 'object') {
      for (const slot of PORTRAIT_SLOTS) {
        const mapped = raw.slotMap[slot]
        slotMap[slot] = typeof mapped === 'string' && byId.has(mapped) ? mapped : null
      }
    }
    return { version: 1, activeId, avatarId, slotMap, items }
  }

  function load() {
    try {
      const st = lstatSync(manifestFile)
      if (!st.isFile() || st.size > 256 * 1024) return normalizeState(null)
      return normalizeState(JSON.parse(readFileSync(manifestFile, 'utf8')))
    } catch {
      return normalizeState(null)
    }
  }

  let state = load()

  function save(next) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeAtomic(manifestFile, Buffer.from(JSON.stringify(next, null, 2), 'utf8'))
    state = next
    revision++
  }

  function publicItem(item) {
    return {
      id: item.id,
      name: item.name,
      kind: item.kind,
      mime: item.mime,
      size: item.size,
      hasPoster: item.kind === 'image' || !!item.posterExt,
      createdAt: item.createdAt,
    }
  }

  function summary() {
    return {
      revision,
      activeId: state.activeId,
      avatarId: state.avatarId,
      slotMap: { ...state.slotMap },
      items: state.items.map(publicItem),
    }
  }

  function list() {
    return {
      ok: true,
      ...summary(),
      limits: {
        maxItems: MAX_CUSTOM_PORTRAITS,
        maxImageBytes: MAX_IMAGE_BYTES,
        maxVideoBytes: MAX_VIDEO_BYTES,
        slots: [...PORTRAIT_SLOTS],
      },
    }
  }

  function upload({ bytes, name, bindSlot = null, activate = false, setAvatar = false }) {
    if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, reason: 'empty-file' }
    if (state.items.length >= MAX_CUSTOM_PORTRAITS) return { ok: false, reason: 'limit' }
    const detected = detectMedia(bytes)
    if (!detected) return { ok: false, reason: 'unsupported-media' }
    const maxBytes = detected.kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES
    if (bytes.length > maxBytes) return { ok: false, reason: 'too-large' }
    if (bindSlot !== null && bindSlot !== '' && !SLOT_SET.has(bindSlot)) return { ok: false, reason: 'invalid-slot' }

    const defaultLabel = (detected.kind === 'video' ? '自定义动画 ' : '自定义形象 ') + (state.items.length + 1)
    const label = name ? cleanLabel(name, defaultLabel) : defaultLabel
    if (!label) return { ok: false, reason: 'invalid-name' }

    const id = 'cp_' + randomBytes(8).toString('hex')
    const digest = sha256(bytes)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const mediaPath = join(dir, `${id}.${detected.ext}`)
    writeAtomic(mediaPath, bytes)

    const item = {
      id,
      name: label,
      kind: detected.kind,
      mime: detected.mime,
      ext: detected.ext,
      size: bytes.length,
      sha256: digest,
      posterExt: null,
      posterSha256: null,
      createdAt: Date.now(),
    }
    const next = {
      ...state,
      slotMap: { ...state.slotMap },
      items: [item, ...state.items],
    }
    if (activate) next.activeId = id
    if (bindSlot && SLOT_SET.has(bindSlot)) next.slotMap[bindSlot] = id
    if (setAvatar && detected.kind === 'image') next.avatarId = id
    try {
      save(next)
    } catch (err) {
      try { unlinkSync(mediaPath) } catch {}
      throw err
    }
    return { ok: true, item: publicItem(item), ...summary() }
  }

  function setPoster(id, bytes) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, reason: 'invalid-id' }
    const idx = state.items.findIndex(i => i.id === id)
    if (idx === -1) return { ok: false, reason: 'not-found' }
    const target = state.items[idx]
    if (target.kind !== 'video') return { ok: false, reason: 'invalid-input' }
    if (!Buffer.isBuffer(bytes) || !bytes.length) return { ok: false, reason: 'empty-file' }
    if (bytes.length > MAX_POSTER_BYTES) return { ok: false, reason: 'too-large' }
    const detected = detectMedia(bytes)
    if (!detected || detected.kind !== 'image') return { ok: false, reason: 'unsupported-media' }
    const digest = sha256(bytes)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const oldExt = target.posterExt
    const posterPath = join(dir, `${id}.poster.${detected.ext}`)
    writeAtomic(posterPath, bytes)
    const updated = { ...target, posterExt: detected.ext, posterSha256: digest }
    const items = state.items.slice()
    items[idx] = updated
    save({ ...state, items })
    if (oldExt && oldExt !== detected.ext) {
      try { unlinkSync(join(dir, `${id}.poster.${oldExt}`)) } catch {}
    }
    return { ok: true, item: publicItem(updated), ...summary() }
  }

  function select(activeId) {
    if (activeId !== null && (typeof activeId !== 'string' || !ID_RE.test(activeId) || !state.items.some(i => i.id === activeId))) {
      return { ok: false, reason: 'not-found' }
    }
    if (state.activeId === activeId) return { ok: true, ...summary() }
    save({ ...state, activeId })
    return { ok: true, ...summary() }
  }

  function bind(slot, id) {
    if (typeof slot !== 'string' || !SLOT_SET.has(slot)) return { ok: false, reason: 'invalid-slot' }
    if (id !== null && (typeof id !== 'string' || !ID_RE.test(id) || !state.items.some(i => i.id === id))) {
      return { ok: false, reason: 'not-found' }
    }
    if (state.slotMap[slot] === id) return { ok: true, ...summary() }
    save({ ...state, slotMap: { ...state.slotMap, [slot]: id } })
    return { ok: true, ...summary() }
  }

  function setAvatar(id) {
    if (id !== null) {
      const target = typeof id === 'string' && ID_RE.test(id) ? state.items.find(i => i.id === id) : null
      if (!target) return { ok: false, reason: 'not-found' }
      if (target.kind !== 'image' && !target.posterExt) return { ok: false, reason: 'no-poster' }
    }
    if (state.avatarId === id) return { ok: true, ...summary() }
    save({ ...state, avatarId: id })
    return { ok: true, ...summary() }
  }

  function rename(id, name) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, reason: 'invalid-id' }
    const idx = state.items.findIndex(i => i.id === id)
    if (idx === -1) return { ok: false, reason: 'not-found' }
    const label = cleanLabel(name, '')
    if (!label) return { ok: false, reason: 'invalid-name' }
    const items = state.items.slice()
    items[idx] = { ...items[idx], name: label }
    save({ ...state, items })
    return { ok: true, item: publicItem(items[idx]), ...summary() }
  }

  function remove(id) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return { ok: false, reason: 'invalid-id' }
    const target = state.items.find(i => i.id === id)
    if (!target) return { ok: false, reason: 'not-found' }
    const items = state.items.filter(i => i.id !== id)
    const slotMap = { ...state.slotMap }
    for (const slot of PORTRAIT_SLOTS) if (slotMap[slot] === id) slotMap[slot] = null
    const next = {
      ...state,
      activeId: state.activeId === id ? null : state.activeId,
      avatarId: state.avatarId === id ? null : state.avatarId,
      slotMap,
      items,
    }
    save(next)
    try { unlinkSync(join(dir, `${id}.${target.ext}`)) } catch {}
    if (target.posterExt) {
      try { unlinkSync(join(dir, `${id}.poster.${target.posterExt}`)) } catch {}
    }
    return { ok: true, ...summary() }
  }

  async function serveMedia(request, id, poster = false) {
    const method = request?.method || 'GET'
    if (method !== 'GET' && method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { ...RESPONSE_HEADERS, allow: 'GET, HEAD' } })
    }
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      return new Response(null, { status: 404, headers: RESPONSE_HEADERS })
    }
    const item = state.items.find(i => i.id === id)
    if (!item) return new Response(null, { status: 404, headers: RESPONSE_HEADERS })

    const usePoster = poster === true && item.kind === 'video'
    if (usePoster && (!item.posterExt || !item.posterSha256)) {
      return new Response(null, { status: 404, headers: RESPONSE_HEADERS })
    }
    const file = usePoster ? join(dir, `${id}.poster.${item.posterExt}`) : join(dir, `${id}.${item.ext}`)
    const expectedHash = usePoster ? item.posterSha256 : item.sha256
    const mime = usePoster ? EXT_MIME[item.posterExt] : item.mime
    const maxBytes = usePoster ? MAX_POSTER_BYTES : (item.kind === 'video' ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)

    let data
    try {
      data = await readVerified(file, expectedHash, maxBytes)
    } catch {
      return new Response(null, { status: 404, headers: RESPONSE_HEADERS })
    }

    const etag = '"' + expectedHash + '"'
    const meta = {
      ...RESPONSE_HEADERS,
      'content-type': mime,
      etag,
      ...(item.kind === 'video' && !usePoster ? { 'accept-ranges': 'bytes' } : {}),
    }
    if (request?.headers?.get?.('if-none-match') === etag) {
      return new Response(null, { status: 304, headers: meta })
    }
    const size = data.length
    if (item.kind === 'video' && !usePoster && method === 'GET') {
      const range = request?.headers?.get?.('range') ?? null
      const validator = request?.headers?.get?.('if-range') ?? null
      if (range !== null && (validator === null || validator === etag)) {
        const slice = byteRange(range, size)
        if (!slice) {
          return new Response(null, {
            status: 416,
            headers: { ...meta, 'content-range': 'bytes */' + size, 'content-length': '0' },
          })
        }
        const { start, end } = slice
        return new Response(data.subarray(start, end + 1), {
          status: 206,
          headers: { ...meta, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
        })
      }
    }
    return new Response(method === 'HEAD' ? null : data, {
      headers: { ...meta, 'content-length': String(size) },
    })
  }

  return { summary, list, upload, setPoster, select, bind, setAvatar, rename, remove, serveMedia }
}
