// 只接受渠道已核实的分类。媒体正文、文件头、附件编号和文件名都不是用户配文。
import { containsSearchCredential } from './web.js'

const metadata = /(?:\b(?:file|data|base64|blob|https?|ftp):|www\.|[\\/]|%(?:2f|5c)|\.(?:jpe?g|png|gif|webp|avif|bmp|heic|svg|tiff?|mov|mp4|pdf|docx?|xlsx?|zip|txt)\b|iVBORw0KGgo|R0lGOD|UklGR|[a-z0-9+_-]{48,}={0,2})/iu
const marker = /\[(?:图片(?:内容)?|引用里的图片|表情包|动图分帧|文件|语音|视频|CQ):/iu

export function mediaText(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  const normalized = text.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu,'')
  if (!text || metadata.test(normalized) || marker.test(normalized) || containsSearchCredential(text)) return ''
  return text
}

export function mediaInfo(value) {
  const kind = value?.kind
  if (!['image','sticker','face'].includes(kind)) return null
  // 引文仅供本地本次事件使用，不能拼入 payload、历史、模型或工具。
  if (typeof value.description !== 'string' || value.description.length>4096) return {kind}
  const quote = mediaText(value.description).replace(/[\p{C}\s]+/gu,' ').trim()
  return quote && !/[\d@]{5,}|[\w.+-]+@[\w.-]+|身份证|家庭住址|病历|真名|姓名|手机号|口令|密码|密钥|验证码|保密/u.test(quote)
    ? {kind,quote:{trusted:false,text:Array.from(quote).slice(0,120).join('')}} : {kind}
}
