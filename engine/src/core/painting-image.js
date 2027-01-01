// 模型返回的图片和画册读图共用同一套上限。不依赖文件名、返回的扩展名或单独的 MIME。
import { crc32, inflateSync } from 'node:zlib'

export const IMAGE_BYTES = 8 * 1024 * 1024
export const IMAGE_MIME = Object.freeze({ png:'image/png', jpg:'image/jpeg', webp:'image/webp', gif:'image/gif' })
const pixels = (w,h) => w > 0 && h > 0 && w <= 8192 && h <= 8192 && w*h <= 16*1024*1024
const tag = (b,i,n=4) => b.toString('latin1',i,i+n)

// 按实际扫描线精确限制解压量。CRC 完好的 IDAT 也可能装着截断的压缩流或超量数据。
const ADAM7=[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]
function pngData(b,chunks) {
  const w=b.readUInt32BE(16), h=b.readUInt32BE(20), depth=b[24], color=b[25]
  const channels=[1,0,3,1,2,0,4][color]
  if (!channels || ![1,2,4,8,16].includes(depth) || (color===3 && depth>8)
      || (color!==0 && color!==3 && depth<8)) return false
  const lines=[]
  let total=0
  for (const [x,y,dx,dy] of b[28] ? ADAM7 : [[0,0,1,1]]) {
    if (w<=x || h<=y) continue
    const stride=1+Math.ceil(Math.ceil((w-x)/dx)*channels*depth/8)
    total+=stride*Math.ceil((h-y)/dy)
    lines.push({stride,end:total})
  }
  if (total>64*1024*1024+65536) return false
  try {
    const packed=Buffer.concat(chunks)
    const {buffer,engine}=inflateSync(packed,{maxOutputLength:total,info:true})
    if (buffer.length!==total || engine.bytesWritten!==packed.length) return false
    let offset=0
    for (const {stride,end} of lines) {
      for (;offset<end;offset+=stride) if (buffer[offset]>4) return false
    }
    return true
  } catch { return false }
}

function png(b) {
  if (b.length<57 || b.readUInt32BE(8)!==13 || tag(b,12)!=='IHDR' ||
      !pixels(b.readUInt32BE(16),b.readUInt32BE(20)) || b[26] || b[27] || b[28]>1) return false
  const chunks=[]
  let palette=false
  for (let i=8; i+12<=b.length;) {
    const n=b.readUInt32BE(i), end=i+8+n, name=tag(b,i+4)
    if (end+4>b.length || crc32(b.subarray(i+4,end))!==b.readUInt32BE(end)) return false
    if (name==='IHDR' && i!==8) return false
    if (name==='PLTE') palette=n>0 && n<=768 && n%3===0
    if (name==='IDAT') {
      if (chunks.length>=4096 || (b[25]===3 && !palette)) return false
      chunks.push(b.subarray(i+8,end))
    }
    if (name==='IEND') return !n && chunks.length>0 && end+4===b.length && pngData(b,chunks)
    i=end+4
  }
  return false
}

// 允许渐进式 JPEG 的多次扫描。段长含自身两字节，压缩数据内的 FF 00 和重启标记不是新段。
function jpeg(b) {
  if (b.readUInt16BE(b.length-2)!==0xffd9) return false
  let frame=false
  for (let i=2; i+4<b.length;) {
    if (b[i++]!==255) return false
    while (b[i]===255) i++
    const m=b[i++]
    if (i+2>b.length) return false
    const length=b.readUInt16BE(i)
    if (length<2 || i+length>b.length-2) return false
    if (m>=0xc0 && m<=0xcf && ![0xc4,0xc8,0xcc].includes(m)) {
      if (length<11 || length!==8+3*b[i+7] || !pixels(b.readUInt16BE(i+5),b.readUInt16BE(i+3))) return false
      frame=true
    }
    if (m===0xda) return frame && length>=8 && length===6+2*b[i+2] && i+length<b.length-2
    i+=length
  }
  return false
}

function gif(b) {
  if (!pixels(b.readUInt16LE(6),b.readUInt16LE(8))) return false
  const table = packed => packed & 128 ? 6 << (packed & 7) : 0
  let i=13+table(b[10]), frames=0, area=0
  while (i<b.length) {
    const type=b[i++]
    if (type===0x3b) return i===b.length && frames>0
    if (type===0x21) i++ // 扩展标签
    else if (type===0x2c) {
      if (i+9>b.length) return false
      const w=b.readUInt16LE(i+4), h=b.readUInt16LE(i+6)
      area+=w*h
      if (!pixels(w,h) || ++frames>256 || area>64*1024*1024) return false
      i+=9+table(b[i+8])
      if (b[i]<2 || b[i]>8 || !b[i+1]) return false
      i++
    } else return false
    while (i<b.length && b[i]) i+=1+b[i]
    i++
  }
  return false
}

function webp(b) {
  if (b.readUInt32LE(4)!==b.length-8 || tag(b,8)!=='WEBP') return false
  const size = (i) => 1+b.readUIntLE(i,3)
  let image=false, canvas=false, area=0, frames=0
  for (let i=12; i<b.length;) {
    if (i+8>b.length) return false
    const name=tag(b,i), n=b.readUInt32LE(i+4)
    i+=8
    if (i+n+(n&1)>b.length) return false
    if (name==='VP8X') {
      if (n!==10 || !pixels(size(i+4),size(i+7))) return false
      canvas=true
    } else if (name==='VP8L') {
      if (n<=5 || b[i]!==0x2f) return false
      const wh=b.readUInt32LE(i+1)
      if (!pixels((wh&0x3fff)+1,((wh>>>14)&0x3fff)+1)) return false
      image=true
    } else if (name==='VP8 ') {
      if (n<=10 || b.readUIntBE(i+3,3)!==0x9d012a || !pixels(b.readUInt16LE(i+6)&0x3fff,b.readUInt16LE(i+8)&0x3fff)) return false
      image=true
    } else if (name==='ANMF') {
      if (!canvas || n<=24 || !pixels(size(i+6),size(i+9))) return false
      area+=size(i+6)*size(i+9)
      if (++frames>256 || area>64*1024*1024) return false
      image=true
    }
    i+=n+(n&1)
  }
  return image
}

export function imageFormat(bytes, maxBytes = IMAGE_BYTES) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes<=0) return null
  if (!Buffer.isBuffer(bytes) || bytes.length<16 || bytes.length>maxBytes) return null
  if (bytes.readUInt32BE(0)===0x89504e47 && bytes.readUInt32BE(4)===0x0d0a1a0a && png(bytes)) return 'png'
  if (bytes.readUInt16BE(0)===0xffd8 && jpeg(bytes)) return 'jpg'
  if (['GIF87a','GIF89a'].includes(tag(bytes,0,6)) && gif(bytes)) return 'gif'
  if (tag(bytes,0)==='RIFF' && webp(bytes)) return 'webp'
  return null
}

// Buffer.from 对非法字符、截断和错误填充非常宽容。先限长，再核对标准编码。
export function decodeBase64(input) {
  if (typeof input!=='string' || !input || input.length>4*Math.ceil(IMAGE_BYTES/3)
      || /[^A-Za-z0-9+/=]/u.test(input)) return null
  const bytes=Buffer.from(input,'base64')
  if (!bytes.length || bytes.length>IMAGE_BYTES) return null
  const canonical=bytes.toString('base64')
  return input===canonical || input===canonical.replace(/=+$/u,'') ? bytes : null
}
