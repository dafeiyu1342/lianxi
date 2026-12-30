// 只生成独立副本。普通回复仍走 OneBot 原有通路，主动联系单独处理。
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const [input, output] = process.argv.slice(2)
if (process.argv.length !== 4 || !input || !output) {
  throw Error('用法 node integrations/onebot/prepare.mjs <dsh-onebot-qq 包目录> <尚不存在的副本目录>')
}
const source = realpathSync(input)
const dest = join(realpathSync(dirname(resolve(output))), basename(resolve(output)))
const project = realpathSync(fileURLToPath(new URL('../../', import.meta.url)))
for (const root of [source, project]) {
  if (dest === root || dest.startsWith(root + sep)) throw Error('目标须在安装和仓库之外')
}
const original = {
  index: 'c0e760873f60a4344cb50b63adbc2d34aa9c28a851d27a9ee07e0c0a4236ac6e',
  cq: '130b63e554b10244fc2e2a39be6cbd4b20f72df2b73c818a5c5eba2b34db5056',
  'inbound-queue': '93994113e65cc4250a74211ccc85232aa78c92b0a41dc12bb93719a03c2f1e39',
  inbound: '81dfcbf223773076803bdc57859ec959c30778800ce022a1c84c291b5a226bad',
  bridge: '73e38170c975640bed471c13e14a990220f81ff45e25e67ad07168db1c170cb3',
  connection: 'ee273f74f635524699cacd88c37f219a3684c62ca0cbb859497b4b8367bc1f6c',
  outbound: '0d18ee46e4641e28f7e5005712e0186d7552c4dbfa6183efdd69999487bd57ed',
  chat: '7ed5001c2e1798618705d674774f417e298a9e39d9a7c3fe58673c54bc213a61',
  interim: 'e1f962a5729edcb894e34d52bdf04962e80569516520cee6ffb9f0e4ea321e2e',
  deferred: 'a7dce317c2e044ee0db4a0221b370b4ab39ef46b138d555dc585f9feb9b7b777',
  split: '455c77dbc2e996defa5ee718b9bfd17318f41515dfca1cf21338b65c678558c7',
  inject: 'f03eba59a9e77dbdbc8f13463e3e8a2711f45d9fd10d55c898c6efabb7fdee48',
}
const supported = new Map([
  ['0.12.1', original],
  ['0.14.0', {
    ...original,
    index: 'a390877c32b11606e5611820627c129195cd53859252ec9072ca9ecc13599ffd',
    bridge: '885aa65641237b07c17fa482fb84e7f1bfd1f190a5500b1692acfff28de2070c',
    cq: '2c581ea180548ea7c1aa42201a6c6732ff25b02f299463ab62d1d8a40025d983',
    deferred: 'de795fd465bd548833629b3e56504742e57cfe7a4d059e370dc8994ad02c26c9',
    inbound: '97c01271a0e5ed52e327ee2cf293ead77457377a932e5988efbc3d481547c762',
  }],
])

function verify(root) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const hashes = supported.get(pkg.version)
  if (pkg.name !== 'dsh-onebot-qq' || !hashes) throw Error('仅支持 dsh-onebot-qq 0.12.1 与 0.14.0')
  for (const [name, digest] of Object.entries(hashes)) {
    const file = join(root, 'lib', name + '.js')
    if (realpathSync(file) !== file || createHash('sha256').update(readFileSync(file)).digest('hex') !== digest) {
      throw Error('未通过版本校验 ' + name)
    }
  }
  return pkg.version
}

function edit(name, prefix, replacements) {
  const file = join(dest, 'lib', name + '.js')
  let code = readFileSync(file, 'utf8')
  for (const [anchor, next] of replacements) {
    if (code.split(anchor).length !== 2) throw Error('接线位置缺失或重复 ' + name)
    code = code.replace(anchor, () => next)
  }
  writeFileSync(file, prefix + '\n' + code)
}

const version = verify(source)
const legacy = version === '0.12.1'
mkdirSync(dest, { mode: 0o700 })
for (const entry of ['package.json', 'LICENSE', 'lib', 'cordis.patch.yml']) {
  cpSync(join(source, entry), join(dest, entry), { recursive: true, force: false, errorOnExist: true, verbatimSymlinks: true })
}
if (verify(dest) !== version) throw Error('副本版本发生变化')
writeFileSync(join(dest, 'lib/lianxi-contact.mjs'), readFileSync(new URL('./contact.mjs', import.meta.url)), { flag: 'wx' })
edit('index', '', [
  ['botQQ: z.string()', "lianxiContactUser: z.string().description('仅允许鲢汐主动联系这一位私聊管理员，未指定则关闭'),\n    botQQ: z.string()"],
  ['botQQ: config.botQQ,', 'lianxiContactUser: config.lianxiContactUser,\n            botQQ: config.botQQ,'],
])
edit('bridge', "import { connect } from './lianxi-contact.mjs';", [
  ["content: [{ type: 'text', text: final }],\n            source: { kind: 'plugin:dsh-onebot' },",
   "content: [{ type: 'text', text: final }],\n            source: { kind: 'plugin:dsh-onebot', ...(options?.message?.lianxiMedia && { lianxiMedia: options.message.lianxiMedia }) },"],
  ['const { connection, ctx: sessionEvents } = this.deps;', 'const { connection, ctx: sessionEvents } = this.deps;\n        this.lianxi = connect(this);'],
  ['connection.onStatus = (connected) => {', 'connection.onStatus = (connected) => {\n            if (!connected) this.lianxi.disconnected();'],
  ['async stop() {', 'async stop() {\n        this.lianxi?.stop();'],
  ['async handleInbound(event, opts = {}) {',
   'async handleInbound(event, opts = {}) {\n        const finish = this.lianxi.incoming(event, opts);\n        if (finish === false) return;\n        try { return await this.routeInbound(event, opts); } finally { finish?.(); }\n    }\n    async routeInbound(event, opts) {'],
  ['const autoSteerAllowed = ', 'if (this.lianxi.active(chat.agent.session)) return false;\n        const autoSteerAllowed = '],
  ['this.deferred.onTurnStart(chatId, session.id);', 'if (!contact) this.deferred.onTurnStart(chatId, session.id);'],
  ["if (event.type === 'user/message') {", "const contact = this.lianxi.observe(session, chat, event);\n        if (contact && event.type === 'assistant/message') return;\n        if (event.type === 'user/message') {"],
  legacy
    ? ['const deferredTracked = this.deferred.onTurnEnd(', 'const deferredTracked = contact || this.deferred.onTurnEnd(']
    : ['const quiet = this.quietSessions.delete(session);', 'const quiet = this.quietSessions.delete(session) || contact;'],
])
// 只向通过原有门禁的收件附加来源。纯文本无法区分手打标签和真实表情。
edit('inbound', "import { oneBotMediaSource } from '@local/lianxi-panel';\nimport { parseCqString } from './cq.js';", [
  ...(legacy ? [
    ["import { describeImage } from './image-describer.js';", ''],
    ['const described = await describeImage(resolved.path);', "const described = '[图片]';"],
  ] : []),
  ["messageId: inbound.messageId ?? '',",
   "messageId: inbound.messageId ?? '',\n            lianxiMedia: oneBotMediaSource(inbound, inbound.segments?.length ? inbound.segments : parseCqString(inbound.raw)),"],
  ['const plain = inbound.media.length', 'const plain = !message.lianxiMedia && inbound.media.length'],
  ['async resolveMediaRef(ref, chatId) {',
   "async resolveMediaRef(ref, chatId) {\n        if (ref.kind === 'image') return ref.stickerLabel ? '[表情包]' : '[图片]';"],
  ['async quoteImageNote(url, file) {',
   "async quoteImageNote(url, file) {\n        if (url !== undefined || file !== undefined) return '[引用图片]';"],
])
edit('cq', '', [
  ['const label = data.file || data.url;', ''],
  ['ref.stickerLabel = label ? `[表情包:${label}]` : \'[表情包]\';', "ref.stickerLabel = '[表情包]';"],
  ['const stickerLabel = `[表情包:${seg.data.url}]`;', "const stickerLabel = '[表情包]';"],
])
// 保留调度器的延迟、顺序与队列上限。合并带编号的原件会丢失除末条外的所有 mid。
edit('inbound-queue', '', [
  ['const merged = slot.events.length === 1 ? slot.events[0] : mergeInboundEvents(slot.events);',
   "const batch = slot.events.length === 1 || slot.events.some(e => e.message_id != null) ? slot.events : [mergeInboundEvents(slot.events)];"],
  ['const task = this.enqueue(key, () => this.deliver(merged));',
   'const task = this.enqueue(key, async () => { for (const event of batch) await this.deliver(event); });'],
])
// Symbol 不随 JSON 发出，且不能由工具参数指定。只把本次 send_msg 的原始响应交给专用接线。
edit('connection', "export const contactFrame = Symbol('lianxi');", [
  ["if (noticeType === 'poke' || (noticeType === 'notify' && subType === 'poke')) {",
   "if (noticeType === 'friend_recall' || noticeType === 'group_recall') this.onLianxiRecall?.(event);\n                if (noticeType === 'poke' || (noticeType === 'notify' && subType === 'poke')) {"],
  ['this.pending.set(echo, { resolve, reject, timer });',
   "this.pending.set(echo, { resolve, reject, timer, contact: action === 'send_msg' && params?.[contactFrame] === true });"],
  ["if (frame.status === 'ok') {", "if (pending.contact) { pending.resolve(frame); return; }\n            if (frame.status === 'ok') {"],
])
verify(source)
console.log('dsh-onebot-qq ' + version + ' 独立副本已生成，未安装或连接')
