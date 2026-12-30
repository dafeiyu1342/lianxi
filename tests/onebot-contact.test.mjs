import assert from 'node:assert/strict'
import test from 'node:test'
import { createNerve } from '../panel/src/nerve.js'
import { registerOneBotTransport } from '../panel/src/nerve-delivery.js'

function fixture(t) {
  const session = { id: 'onebot-private-123-fixture' }
  const inbox = [], reports = [], listeners = {}
  const agent = { session, followup: m => { inbox.push(m) } }
  const ctx = {
    agents: { list: () => [agent] },
    on: (name, listener) => { listeners[name] = listener },
  }
  const intent = { windowId: session.id, id: 'draft', text: '合成草稿' }
  const queue = [intent]
  const brain = {
    pendingSpeak: () => queue.length,
    speakIntent: () => ({ ok: true, intent: queue.shift() }),
    putDownSpeak: m => queue.push(m),
    admitSpeak: id => id === intent.id,
    canSpeak: () => true,
    canTransmitSpeak: (id, windowId, revision) => id === intent.id && windowId === session.id && revision === 3,
    experience: { snapshot: () => ({ revision: 3 }) },
    reportSpeak: (...args) => { reports.push(args); return true },
  }
  const nerve = createNerve({ ctx, brain, route: { pickOutgoing: agents => agents[0] } })
  nerve.start()
  t.after(() => nerve.stop())
  const admit = () => listeners['agent/pre-step']({ agent, turn: 1, messages: inbox }, () => ({ kind: 'enter', messages: inbox }))
  return { session, inbox, reports, nerve, queue, admit }
}

test('原 QQ 插件没有回执接线、另一个同名会话或当前断线时不移交', async t => {
  const { session, inbox, nerve, queue } = fixture(t)
  await nerve.drainSpeak()
  assert.equal(inbox.length, 0)
  const other = { ...session }
  t.after(registerOneBotTransport({ ready: s => s === other }))
  await nerve.drainSpeak()
  assert.equal(inbox.length, 0)
  let online = false
  t.after(registerOneBotTransport({ ready: s => s === session && online }))
  await nerve.drainSpeak()
  assert.equal(queue.length, 1)
  online = true
  await nerve.drainSpeak()
  assert.equal(queue.length, 0)
  assert.equal(inbox.length, 1)
})

test('QQ 交接后若桥断开，旧消息不会交给普通回复路径', async t => {
  const { session, nerve, reports, admit } = fixture(t)
  const off = registerOneBotTransport({ ready: s => s === session })
  t.after(off)
  await nerve.drainSpeak()
  off()
  assert.deepEqual((await admit()).messages, [])
  assert.deepEqual(reports, [['draft', session.id, 'failed']])
})

test('传输端只拿到原件的单次权限，不能越级确认送达或卸载后发出', async t => {
  const { nerve, session, reports, admit, inbox } = fixture(t)
  let grant
  t.after(registerOneBotTransport({
    ready: s => s === session,
    begin(s, contact) { assert.equal(s, session); grant = contact },
  }))
  await nerve.drainSpeak()
  assert.deepEqual((await admit()).messages, inbox)
  assert.equal(grant.id, 'draft')
  assert.equal(grant.turn, 1)
  assert.equal(grant.report('delivered'), false)
  assert.equal(grant.canSend(), false)
  assert.equal(grant.canSend('  '), false)
  assert.equal(grant.canSend('长'.repeat(401)), false)
  assert.equal(grant.canSend('我订好座位了。'), false)
  assert.equal(grant.report('sent'), false)
  assert.equal(grant.canSend('你要订的座位订好了吗？'), true)
  assert.equal(grant.canSend('再提醒你一下。'), false)
  assert.equal(grant.report('sent'), true)
  assert.equal(grant.report('failed'), false)
  assert.deepEqual(reports, [['draft', session.id, 'sent']])
  nerve.stop()
  assert.equal(grant.canSend('再提醒你一下。'), false)
})
