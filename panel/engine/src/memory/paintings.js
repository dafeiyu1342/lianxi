// 画册。图片先于元数据原子提交；删除先持久化编号，再清理图片和元数据。
// 老的 add/list/image/snapshot 继续可用。只在没有持久化或落盘失败时在内存保留图片。
import {
  constants, openSync, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync,
  readSync, readdirSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomUUID, randomInt, createHash } from 'node:crypto'
import { join } from 'node:path'
import { decodeBase64, imageFormat, IMAGE_MIME, IMAGE_BYTES } from '../core/painting-image.js'

export const MAX_PAINTINGS = 200
const MAX_META = 12 * 1024 * 1024 // 含旧版内嵌 base64
const EXTS = Object.keys(IMAGE_MIME)
const seq = id => typeof id === 'string' && /^p[1-9]\d{0,15}$/u.test(id)
  && Number(id.slice(1)) < Number.MAX_SAFE_INTEGER ? Number(id.slice(1)) : 0
const request = value => typeof value === 'string' && /^[A-Za-z0-9_-]{16,80}$/u.test(value)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fail = reason => ({ok:false,reason})
const stat = file => lstatSync(file,{throwIfNoEntry:false})

function regular(s, max) {
  return !!s && s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= max
}

// 只读有界普通文件。先拒绝链接与特殊文件，打开后再核对 inode，拒绝并发换入的目标。
function readBytes(file, max) {
  const before = stat(file)
  if (!regular(before,max)) throw Error('invalid-asset')
  const fd = openSync(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const opened = fstatSync(fd)
    if (!regular(opened,max) || before.dev !== opened.dev || before.ino !== opened.ino) throw Error('invalid-asset')
    const bytes = Buffer.alloc(opened.size)
    for (let i=0;i<bytes.length;) {
      const n = readSync(fd,bytes,i,bytes.length-i,i)
      if (!n) throw Error('short-read')
      i += n
    }
    return bytes
  } finally { closeSync(fd) }
}

function syncDirectory(dir) {
  if (process.platform === 'win32') return
  const fd = openSync(dir,constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
  try { fsyncSync(fd) } finally { closeSync(fd) }
}

function atomicWrite(dir, file, data) {
  const target=stat(file)
  if (target && (!target.isFile() || target.nlink!==1)) throw Error('invalid-target')
  const temp = join(dir,'.painting-' + randomUUID() + '.tmp')
  const fd = openSync(temp,'wx',0o600)
  let published=false
  try {
    try { writeFileSync(fd,data); fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temp,file)
    published=true
    syncDirectory(dir)
  } catch (err) {
    if (published) throw Error('sync-after-rename')
    try { unlinkSync(temp) } catch {}
    throw err
  }
}

function validMeta(raw) {
  if (!seq(raw?.id)) return null
  if (raw.version!==undefined && (!Number.isSafeInteger(raw.version) || raw.version<1)) return null
  const url = typeof raw.url === 'string' && raw.url.length <= 8192 && raw.url || null
  const ext = EXTS.includes(raw.ext) ? raw.ext : null
  const b64 = typeof raw.b64 === 'string' && raw.b64
  if (!url && !ext && !b64) return null
  const at = Number(raw.at)
  return {
    id:raw.id, prompt:String(raw.prompt ?? '').slice(0,4000), url, ext, at:Number.isFinite(at) ? at : 0,
    favorite:raw.favorite === true, version:raw.version ?? 1,
    ...(raw.ephemeral === true ? {ephemeral:true} : {}),
    ...(raw.imported === true ? {imported:true} : {}),
    ...(request(raw.requestId) ? {requestId:raw.requestId} : {}),
    ...(typeof raw.hash === 'string' ? {hash:raw.hash} : {}),
    ...(b64 ? {b64} : {}),
  }
}

export function createPaintings({ now = Date.now, dir = null } = {}) {
  const paintings = []
  const uncertain = new WeakSet()
  const checked = new WeakSet()
  let nextId = 1, identity, unavailable = false
  const file = (id, ext) => join(dir,id+'.'+ext)
  const meta = id => file(id,'json')
  const marker = dir && join(dir,'.removed')
  const find = id => seq(id) ? paintings.find(p => p.id === id) : null

  function checkRoot(create = false) {
    if (unavailable) throw Error('storage-failed')
    if (!identity && create) mkdirSync(dir,{recursive:true,mode:0o700})
    const s = stat(dir)
    if (!s?.isDirectory() || (identity && (s.dev!==identity.dev || s.ino!==identity.ino))) throw Error('storage-failed')
    identity = s
  }
  function load(id) {
    const p = validMeta(JSON.parse(readBytes(meta(id),MAX_META).toString('utf8')))
    return p?.id === id ? p : null
  }
  function save(p, bytes) {
    checkRoot(true)
    // 已有本地原件，不在元数据中保留来源签名或带认证信息的地址。
    if (p.ext && p.url && (p.requestId || /[?#@]/u.test(p.url))) p.url=null
    if (bytes) {
      p.hash = digest(bytes)
      atomicWrite(dir,file(p.id,p.ext),bytes)
    }
    const {persisted,b64,...record} = p
    try { atomicWrite(dir,meta(p.id),JSON.stringify(record)) } catch (err) {
      // 改名已成功但目录刷盘失败，仍按原编号追踪。用户删除时必须先写删除标记。
      if (err.message==='sync-after-rename') uncertain.add(p)
      throw err
    }
    p.persisted = true
    delete p.b64
  }

  // 退役编号合并为不相交区间，不在删除记录中留提示词、请求编号或链接。
  function retired() {
    if (!stat(marker)) return []
    const ranges = JSON.parse(readBytes(marker,1024*1024).toString('utf8'))
    let last=0
    if (!Array.isArray(ranges)) throw Error('invalid-marker')
    for (const pair of ranges) {
      if (!Array.isArray(pair) || pair.length!==2 || !pair.every(Number.isSafeInteger) ||
          pair[0]<=last || pair[1]<pair[0] || pair[1]>=Number.MAX_SAFE_INTEGER) throw Error('invalid-marker')
      last=pair[1]
    }
    return ranges
  }
  function markRemoved(id) {
    const n=seq(id), ranges=retired()
    ranges.push([n,n])
    ranges.sort((a,b)=>a[0]-b[0])
    const merged=[]
    for (const pair of ranges) {
      const last=merged.at(-1)
      if (last && pair[0]<=last[1]+1) last[1]=Math.max(last[1],pair[1])
      else merged.push(pair)
    }
    const data=JSON.stringify(merged)
    if (data.length>1024*1024) throw Error('too-many-ranges')
    atomicWrite(dir,marker,data)
  }
  const isRetired = id => retired().some(([a,b])=>seq(id)>=a && seq(id)<=b)
  function clean(id) {
    let pending = false
    for (const ext of ['json',...EXTS]) {
      try { unlinkSync(file(id,ext)) } catch (err) { if (err.code!=='ENOENT') pending=true }
    }
    return pending
  }

  // 旧目录按合法元数据迁移。删除记录损坏时不回退到裸文件扫描，避免复活已删作品。
  if (dir) {
    try {
      const names = stat(dir) ? readdirChecked() : []
      const ranges = names.length ? retired() : []
      nextId = (ranges.at(-1)?.[1] || 0)+1
      for (const name of names) {
        const [id,ext,...more] = name.split('.')
        const n=seq(id)
        if (!n || more.length || (ext!=='json' && !EXTS.includes(ext))) continue
        if (ranges.some(([start,end])=>n>=start && n<=end)) {
          try { unlinkSync(join(dir,name)) } catch {}
          continue
        }
        if (ext!=='json') continue
        try {
          const p = load(id)
          if (!p) continue
          nextId=Math.max(nextId,n+1)
          p.persisted=true
          if (p.b64) {
            const bytes=decodeBase64(p.b64)
            if (!bytes) continue
            p.ext=imageFormat(bytes) || p.ext || 'png'
            try { save(p,bytes) } catch { /* 元数据尚有内嵌原件，保留其删除与重试迁移能力 */ }
          }
          if (p.ext && !p.b64 && !regular(stat(file(id,p.ext)),IMAGE_BYTES)) p.ext=null
          if (p.ext || p.url) paintings.push(p)
        } catch { /* 坏的旧元数据不删除，不影响其他图 */ }
      }
      paintings.sort((a,b)=>seq(a.id)-seq(b.id))
      while (paintings.length>MAX_PAINTINGS) {
        const oldest=paintings.find(p=>!p.favorite)
        if (!oldest || !remove(oldest.id).ok) break
      }
    } catch { unavailable=true }
  }
  function readdirChecked() {
    checkRoot()
    return readdirSync(dir)
  }

  function add({prompt, url=null, b64=null, ext='png', ephemeral=false, imported=false, requestId}={}) {
    const previous = request(requestId) && paintings.find(p=>p.requestId===requestId)
    if (previous) return view(previous)
    const bytes = b64 ? decodeBase64(b64) : null
    const format = imageFormat(bytes)
    if ((!bytes && (!url || typeof url!=='string' || url.length>8192)) || (request(requestId) && b64 && !format)) return null
    const oldest = paintings.length>=MAX_PAINTINGS && !request(requestId) && paintings.find(p=>!p.favorite && (!dir || p.persisted))
    const overflow = paintings.length>=MAX_PAINTINGS && !oldest
    let ready=false
    if (dir && !overflow) {
      try {
        checkRoot(true)
        nextId=Math.max(nextId,(retired().at(-1)?.[1] || 0)+1)
        // 留下旧坏文件与孤立图，不覆盖已有编号。
        while (nextId<Number.MAX_SAFE_INTEGER && ['json',...EXTS].some(e=>stat(file('p'+nextId,e)))) nextId++
        ready=nextId<Number.MAX_SAFE_INTEGER
      } catch { /* 目录不可写，保留本次结果 */ }
    }
    const p = {
      id:'p'+nextId++, at:now(), prompt:String(prompt || '').slice(0,4000),
      url:typeof url==='string' && url.length<=8192 && url || null,
      ext:bytes ? format || (EXTS.includes(ext)?ext:'png') : null,
      favorite:false, version:1, persisted:false,
      ...(imported === true ? {imported:true} : {}),
      ...(request(requestId) ? {requestId} : {}),
      ...(ephemeral && !bytes ? {ephemeral:true} : {}),
    }
    if (bytes) {
      p.b64=bytes.toString('base64')
      if (request(requestId) || /[?#@]/u.test(p.url || '')) p.url=null
    }
    if (ready) {
      try { save(p,bytes) } catch {
        // 提交元数据之前失败的图片没有所有者，不能让它混入下次启动。
        try {
          checkRoot()
          if (!stat(meta(p.id)) && p.ext) unlinkSync(file(p.id,p.ext))
        } catch {}
      }
    }
    if (dir && !p.persisted && !uncertain.has(p)) {
      // 无法记下流水号时给本次临时作品独立编号，重启后不能误指向下一张正常入库的画。
      do { p.id='p'+(8_000_000_000_000_000+randomInt(2**47)) } while (find(p.id))
    }
    if (format) checked.add(p)
    paintings.push(p)
    if (oldest && (!dir || p.persisted)) remove(oldest.id)
    return view(p)
  }

  function view(p) {
    const {hash,b64,...record} = p
    if (!p.ext) delete record.ext
    return {...record, local:!!p.ext, hasImage:!!(p.url || p.ext)}
  }
  const list = () => paintings.map(view)
  const get = id => { const p=find(id); return p ? view(p) : null }
  const snapshot = () => ({ paintings:list(), count:paintings.length })

  function localBytes(p) {
    if (!p?.ext) return null
    if (p.b64 && !p.persisted) return decodeBase64(p.b64)
    try {
      checkRoot()
      if (isRetired(p.id)) return null
      if (p.b64) return decodeBase64(p.b64)
      const bytes=readBytes(file(p.id,p.ext),IMAGE_BYTES)
      return !p.hash || digest(bytes)===p.hash ? bytes : null
    } catch { return null }
  }
  // image 是旧引擎的原始接口。供面板使用的 read 只交付实际通过格式校验的图片。
  function image(id) {
    const p=find(id), bytes=localBytes(p)
    return bytes ? { b64:bytes.toString('base64'), ext:p.ext } : null
  }
  function read(id) {
    const p=find(id), bytes=localBytes(p)
    if (!bytes) return null
    // 有摘要的文件每次读取仍会核对字节，只有未变的图片可以免去重复解析。
    if (!(p.hash && checked.has(p))) {
      if (imageFormat(bytes)!==p.ext) return null
      checked.add(p)
    }
    return {bytes,ext:p.ext,mime:IMAGE_MIME[p.ext]}
  }

  function check(p,expectedVersion) {
    if (!p) return fail('not-found')
    if (expectedVersion!==undefined && expectedVersion!==p.version) return fail('conflict')
    if (p.persisted || uncertain.has(p)) {
      try {
        checkRoot()
        const disk=load(p.id)
        if (disk?.version!==p.version || isRetired(p.id)) return fail('conflict')
      } catch { return fail('storage-failed') }
    }
  }

  function setFavorite(id, favorite, expectedVersion) {
    if (!seq(id)) return fail('invalid-id')
    if (typeof favorite!=='boolean') return fail('invalid-favorite')
    const p=find(id), error=check(p,expectedVersion)
    if (error) return error
    if (p.favorite===favorite) return {ok:true,painting:view(p)}
    if (!Number.isSafeInteger(p.version+1)) return fail('conflict')
    const updated={...p,favorite,version:p.version+1}
    if (dir) {
      if (!p.persisted) return fail('storage-failed')
      try { save(updated,p.b64 && decodeBase64(p.b64)) } catch { return fail('storage-failed') }
    }
    Object.assign(p,updated)
    if (p.persisted) delete p.b64
    return {ok:true,painting:view(p)}
  }

  function remove(id, expectedVersion) {
    if (!seq(id)) return fail('invalid-id')
    const p=find(id), error=check(p,expectedVersion)
    if (error) return error
    const stored=dir && (p.persisted || uncertain.has(p))
    if (stored) {
      try { markRemoved(id) } catch { return fail('storage-failed') }
    }
    paintings.splice(paintings.indexOf(p),1)
    const pending=stored && clean(id)
    return { ok:true, id, ...(pending ? {cleanupPending:true} : {}) }
  }
  return { add, get, list, read, image, setFavorite, remove, snapshot, count:()=>paintings.length }
}
