// 媒体只信宿主附件块，或经过版本核验的 OneBot 副本在分段尚未扁平化时给出的来源。
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { oneBotEnvelope } from './onebot.js'

// 宿主可在引擎装好之前单独读取面板清单。缺少媒体规则时不接手附件。
const rules=new URL('../engine/src/core/media.js',import.meta.url)
const policy=existsSync(rules) ? await import(rules.href) : null

const annotation = /\[(?:图片(?:内容)?|引用里的图片|表情包|动图分帧|文件|语音|视频|CQ)[：:]/iu
const identity = /^\d{1,20}$/u

function attachment(kind,description) {
  const item=policy.mediaInfo({kind,description})
  return item?.quote ? {kind,description:item.quote.text} : {kind}
}

function captionOf(blocks,value) {
  return blocks.filter(b=>b?.type==='text').map(b=>policy.mediaText(value(b))).filter(Boolean).join('\n')
}

// 只在独立桥接副本调用。分段里的 text 是本条配文，reply/forward 和媒体描述都不是。
export function oneBotMediaSource(inbound,segments) {
  const {chatId:chat,userId:sender,messageId:mid}=inbound
  if (!policy || !identity.test(sender) || !Array.isArray(segments)) return
  const image=segments.find(s=>s.type==='image' || s.type==='mface')
  const face=segments.some(s=>s.type==='face')
  if (!image && !face && !segments.some(s=>s.type==='reply' || s.type==='forward')) return
  const sticker=image && (image.type==='mface' || String(image.data?.sub_type ?? image.data?.['sub-type'])==='1')
  const kind=image ? (sticker?'sticker':'image') : face ? 'face':'quote'
  const caption=captionOf(segments,s=>s.data?.text)
  const summary=image?.data?.summary
  const description=summary===image?.data?.file ? undefined : summary
  return {version:1,chat,sender,mid:mid ?? '',caption,...(policy.mediaInfo({kind,description}) ?? {kind:'quote'})}
}

function oneBotMedia(windowId,envelope,media,hostId) {
  if (!policy) return null
  const match=/^onebot-(private|group)-(\d+)(?:-|$)/.exec(windowId)
  if (!match || media.version!==1 || !identity.test(media.sender) || media.chat!==match[1]+':'+match[2] ||
      typeof media.mid!=='string' || envelope.eventId!==(media.mid?'onebot:'+media.mid:null)) return null
  const text=policy.mediaText(media.caption)
  const eventId=envelope.eventId ?? (hostId ? 'onebot-host:'+hostId : null)
  if (media.kind==='quote') return text ? {text,eventId} : null
  if (!policy.mediaInfo(media)) return null
  return {text,eventId,media:attachment(media.kind,media.quote?.trusted===false ? media.quote.text : undefined)}
}

// 仅从已校验的信封计算。降回旧桥后仍能匹配原消息，不以相同正文替代发送者和编号。
function receipt(windowId,{sender,eventId}) {
  return createHash('sha256').update(JSON.stringify([windowId,sender,eventId])).digest('hex')
}

// 旧桥自动标注不构成真人输入。这里只核对撤回，绝不返回正文或创建新凭据。
export function legacyMediaReceipt(windowId,msg,text) {
  if (msg?.source?.kind!=='plugin:dsh-onebot' || msg.source.lianxiMedia || msg.role!=='user') return null
  const envelope=oneBotEnvelope(windowId,text)
  return envelope?.eventId && annotation.test(envelope.text) ? receipt(windowId,envelope) : null
}

export function humanInput(windowId,msg,route,text) {
  const kind=msg.source?.kind
  if (kind==='plugin:dsh-onebot') {
    const media=msg.source.lianxiMedia
    const envelope=oneBotEnvelope(windowId,text,media?.sender)
    if (!envelope) return null
    // 旧桥只留下混合文本。不能从占位符证明来源，也不把设备路径和视觉转述写成真人原话。
    if (!media && annotation.test(envelope.text)) return null
    const input=media ? oneBotMedia(windowId,envelope,media,msg.id) : {text:envelope.text,eventId:envelope.eventId}
    if (input && envelope.eventId) input.mediaReceipt=receipt(windowId,envelope)
    return input
  }
  if (route.routeIncoming(kind)!=='receive') return null
  const blocks=Array.isArray(msg.content) ? msg.content : []
  const image=blocks.find(b=>b?.type==='image' && typeof b.attachment?.attachmentId==='string' &&
    b.attachment.attachmentId.trim() && /^image\/(?:png|jpeg|webp|gif)$/u.test(b.attachment.mediaType))
  // 旧 QQ 消息号已有 onebot: 前缀，网页自定义编号不能占用它。
  const eventId=typeof msg.id==='string' && /^(?:onebot|onebot-host|web):/u.test(msg.id) ? 'web:'+msg.id : msg.id
  if (!image) {
    if (annotation.test(text) && (!policy || !policy.mediaText(text.replace(annotation,'')))) return null
    return text ? {text,eventId} : null
  }
  if (!policy) return null
  const caption=captionOf(blocks,b=>b.text)
  const description=image.description ?? image.alt
  return {text:policy.mediaText(caption),eventId,media:attachment('image',description===image.attachment.name ? undefined : description)}
}

// 撤回只认宿主交给该 Agent 的同一份 QQ 记录，不从正文提取发送者或消息号。
export function recalledMedia(agent,event) {
  const session=agent?.session
  if (!session || event?.post_type!=='notice' || agent.disposed) return null
  const group=event.notice_type==='group_recall'
  if (!group && event.notice_type!=='friend_recall') return null
  const sender=String(event.user_id), mid=String(event.message_id)
  if (!identity.test(sender) || !/^-?[1-9]\d{0,19}$/u.test(mid)) return null
  const chat=group ? 'group:'+event.group_id : 'private:'+sender
  const events=session.snapshotEvents()
  for (let i=events.length-1;i>=0;i--) {
    const {type,data}=events[i]
    const batch=type==='user/message' ? [data] : type==='agent/inbox/spliced' ? data.inserted : []
    for (const msg of batch) {
      const media=msg.source?.lianxiMedia
      if (msg.source?.kind!=='plugin:dsh-onebot' || media?.chat!==chat || media.mid!==mid ||
          media.sender!==sender || media.kind==='quote') continue
      const text=msg.content?.length===1 && msg.content[0].type==='text' && msg.content[0].text
      const envelope=oneBotEnvelope(session.id,text,sender)
      if (envelope && oneBotMedia(session.id,envelope,media)) {
        return {eventId:envelope.eventId,mediaReceipt:receipt(session.id,envelope)}
      }
    }
  }
  return null
}
