const SESSION = /^onebot-(private|group)-(\d+)(?:-[A-Za-z0-9][A-Za-z0-9-]{0,63})?$/
const PLAIN_HEADER = /^(\d{2}:\d{2}) ([^（\n]{1,40})（QQ (\d{1,20})(?:，(?:成员|管理员)(?:，只回答问题)?)?）(私聊你|在群里说|在群里@了你)(?:，这条编号 (-?\d{1,20}))?：$/
const TAG_OPEN = /^<user_message qq="(\d{1,20})" nickname="([^"\r\n]{0,100})"(?: mid="([A-Za-z0-9._:-]{1,80})")?>\n/

// 旧引擎没有群聊判定时沿用宿主信封的私聊格式。后缀可含 group。
export function groupSessionFallback(id) {
  if (typeof id !== 'string' || SESSION.exec(id)?.[1] === 'private') return false
  return /^(?:[a-z0-9_]+[-:])*group(?:[-:]|$)/i.test(id.trim())
}

function parseTag(text, kind, target, sender) {
  let rest = text
  if (kind === 'private') {
    const prefix = rest.match(/^\[\d{2}:\d{2}\] /)
    if (!prefix) return null
    rest = rest.slice(prefix[0].length)
  } else {
    if (rest.startsWith('[受限用户:仅问答] ')) rest = rest.slice('[受限用户:仅问答] '.length)
    const prefix = rest.match(/^\[\d{2}:\d{2} .*\(\d{1,20}\)·(?:管理员|成员)\](?:\[@我\])? /)
    if (!prefix) return null
    rest = rest.slice(prefix[0].length)
  }
  const opening = rest.match(TAG_OPEN)
  if (!opening || (kind === 'private' && opening[1] !== target) || (sender && opening[1]!==sender)) return null
  const close = '\n</user_message>'
  if (!rest.endsWith(close)) return null
  const body = rest.slice(opening[0].length, -close.length)
  if (!body.trim()) return null
  return { sender: opening[1], text: body, eventId: opening[3] ? `onebot:${opening[3]}` : null }
}

function parsePlain(text, kind, target, sender) {
  const lines = text.split('\n')
  if (lines.length < 2) return null
  const header = lines[0].match(PLAIN_HEADER)
  if (!header || (sender && header[3]!==sender)) return null
  const isPrivate = header[4] === '私聊你'
  if ((kind === 'private') !== isPrivate || (kind === 'private' && header[3] !== target)) return null
  const indented = lines.slice(1)
  if (!indented.every((line) => line === '' || line.startsWith('\u3000\u3000'))) return null
  const body = indented.map((line) => line.startsWith('\u3000\u3000') ? line.slice(2) : line).join('\n')
  if (!body.trim()) return null
  return { sender: header[3], text: body, eventId: header[5] ? `onebot:${header[5]}` : null }
}

/** Parse only framework-wrapped OneBot human input for a trusted host session. */
export function oneBotEnvelope(windowId, text, sender) {
  if (typeof windowId !== 'string' || typeof text !== 'string') return null
  const session = windowId.match(SESSION)
  if (!session) return null
  const kind = session[1]
  const target = session[2]
  const parse = (input) => parseTag(input, kind, target, sender) ?? parsePlain(input, kind, target, sender)
  if (!text.startsWith('【当前目标】')) return parse(text)
  let offset = 0
  while ((offset = text.indexOf('\n', offset)) !== -1) {
    const result = parse(text.slice(offset + 1))
    if (result) return result
    offset++
  }
  return null
}

// 公开接口只返回配文和原消息号，维持桥接调用约定。
export function oneBotInput(windowId, text, sender) {
  const value = oneBotEnvelope(windowId, text, sender)
  return value && { text:value.text, eventId:value.eventId }
}
