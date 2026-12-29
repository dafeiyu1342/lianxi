// 只接受显式挑选的公开字段。包内不携带来源凭据、路径、模型设置或授权。
import {createHash} from 'node:crypto'
import {NOTEBOOK_LIMITS} from '../engine/src/memory/notebook.js'
import {MAX_PAINTINGS} from '../engine/src/memory/paintings.js'
import {decodeBase64,imageFormat} from '../engine/src/core/painting-image.js'
import {safeProfileText,safePrivateText} from '../engine/src/memory/profile-fields.js'

export const MAX_TRANSFER_BYTES=32*1024*1024
export const PROFILE_LIMIT=200
export const ITEM_LIMIT=PROFILE_LIMIT+NOTEBOOK_LIMITS.pieces+MAX_PAINTINGS
const fields=(row,names)=>Object.keys(row).length===names.length && names.every(k=>Object.hasOwn(row,k))
const day=at=>Number.isSafeInteger(at) && at>0 && at<=8640000000000000
const excluded=/密码|口令|密钥|令牌|验证码|(?:聊天|消息)(?:原文|记录)|(?:用户|对方|鲢汐|主人|Human|Assistant|System|AI)[:：]|(?:^|\s)(?:QQ|Web|OneBot)[:：]|[a-z\d]{32,}/iu
const identity=/姓名|称呼|别名|昵称|本名|真名|名字|联络|联系方式|住址|地址|生日|健康|就医|医疗|收件人|证件|收入|社交账号|网名|name|alias|contact|address|birthday|medical|phone|email/iu

// 全文归一后检查，跨空格或换行拆写也不放行。
function safe(text) {
  if (typeof text!=='string' || !text || text!==text.trim() || !text.isWellFormed() ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/[\t\r\n]/gu,''))) return false
  const compact=text.normalize('NFKC').replace(/\s/gu,'')
  return !!compact && !excluded.test(compact) && safePrivateText(compact)
}
export function safeHeading(s,max) {
  return typeof s==='string' && s.length<=max && !/[\r\n\t]/u.test(s) && safe(s)
}

export function safeProfile(row) {
  const {kind,field,value,project,pinned}=row
  return fields(row,['type','kind','project','field','value','pinned']) &&
    ['user','project','self'].includes(kind) && typeof pinned==='boolean' &&
    safeProfileText(field) && [...field].length<=24 && safe(field) && !identity.test(field.normalize('NFKC').replace(/\s/gu,'')) &&
    safeProfileText(value) && safe(value) &&
    (kind==='project' ? safeProfileText(project) && [...project].length<=36 && safe(project) : project===null)
}

export function safeNote(row) {
  return fields(row,['type','book','title','text','pinned','favorite','at']) &&
    typeof row.pinned==='boolean' && typeof row.favorite==='boolean' && day(row.at) &&
    safeHeading(row.book,NOTEBOOK_LIMITS.book) && safeHeading(row.title,NOTEBOOK_LIMITS.title) &&
    typeof row.text==='string' && row.text.length<=NOTEBOOK_LIMITS.totalChars && safe(row.text)
}

// 已有读图器先校验 PNG 长度、CRC、像素与解压上限。只留显示必需的块。
export function cleanPng(bytes) {
  if (imageFormat(bytes)!=='png') return null
  const parts=[bytes.subarray(0,8)]
  let palette=0,alpha=false,started=false
  for (let i=8;i<bytes.length;) {
    const name=bytes.toString('latin1',i+4,i+8)
    const length=bytes.readUInt32BE(i),end=i+12+length
    if (name==='PLTE') {
      if (palette || started || !length || length>768 || length%3!==0 || ![2,3,6].includes(bytes[25])) return null
      palette=length/3
    }
    if (name==='tRNS') {
      if (alpha || started || !length || !(bytes[25]===0 && length===2 ||
          bytes[25]===2 && length===6 || bytes[25]===3 && length<=palette)) return null
      alpha=true
    }
    if (name==='IDAT') started=true
    if (['IHDR','PLTE','IDAT','IEND','tRNS'].includes(name)) parts.push(bytes.subarray(i,end))
    else if (!/^[a-z][a-zA-Z]{3}$/u.test(name) || ['acTL','fcTL','fdAT'].includes(name)) return null
    i=end
  }
  return Buffer.concat(parts)
}

function safePainting(row) {
  if (!fields(row,['type','at','favorite','png']) || !day(row.at) || typeof row.favorite!=='boolean') return false
  const bytes=decodeBase64(row.png)
  return !!bytes && cleanPng(bytes)?.toString('base64')===row.png
}

function manifest(records) {
  if (!Array.isArray(records) || !records.length || records.length>ITEM_LIMIT) throw Error('invalid')
  const counts={profile:0,note:0,painting:0}
  let chars=0
  for (const row of records) {
    if (row?.type==='profile' && ++counts.profile<=PROFILE_LIMIT && safeProfile(row)) continue
    if (row?.type==='note' && ++counts.note<=NOTEBOOK_LIMITS.pieces && safeNote(row) &&
        (chars+=row.text.length)<=NOTEBOOK_LIMITS.totalChars) continue
    if (row?.type==='painting' && ++counts.painting<=MAX_PAINTINGS && safePainting(row)) continue
    throw Error('invalid')
  }
  return counts
}

export function encodeTransfer(records) {
  const counts=manifest(records)
  // 校验值用于发现传输损坏。任何文件都不能由此获得作者身份。
  const sha256=createHash('sha256').update(JSON.stringify(records)).digest('hex')
  const buf=Buffer.from(JSON.stringify({format:'lianxi.transfer',version:1,counts,sha256,records}))
  if (buf.length>MAX_TRANSFER_BYTES) throw Error('too-large')
  return buf
}

export function decodeTransfer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length>MAX_TRANSFER_BYTES) throw Error('invalid')
  const {records}=JSON.parse(buf.toString('utf8'))
  // 逐字节比较，也拒绝多余字段、重复键、隐式转码和损坏的清单。
  if (!encodeTransfer(records).equals(buf)) throw Error('invalid')
  return records
}
