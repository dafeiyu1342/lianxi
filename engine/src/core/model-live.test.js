// src/core/model-live.test.js
// 接上模型之后，「有人在跟她说话」这条路真的用上模型了（规格 2.5）。
//
// 这是接模型这件事的验收点：不是「配置里有个开关」，而是**一句话进来，模型参与了判断**。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { router, resp } from './_fake-web.js'

const KEY = 'sk-live-abcdefghijklmnop'

/** 一台假的 OpenAI 兼容服务：每次按顺序吐 replies 里的下一条。 */
function fakeModel(replies) {
  let i = 0
  return router([[/\/chat\/completions$/, () => resp({
    status: 200,
    body: JSON.stringify({ choices: [{ message: { role: 'assistant', content: replies[Math.min(i++, replies.length - 1)] } }] }),
  })]])
}

const judged = (obj) => '```json\n' + JSON.stringify(obj) + '\n```'

function makeBrain(config = {}, f) {
  const root = mkdtempSync(join(tmpdir(), 'lianxi-live-'))
  const brain = createBrain({ dataRoot: root, chatFetch: f })
  Object.assign(brain.config, { modelEnabled: true, chatModel: 'm', ...config })
  brain.saveSecret('main', KEY)
  return { root, brain }
}

test('接上模型：一句话进来，感受是模型判的（规则版读不出的反话）', async () => {
  // 规则版：「你可真行啊」里的「真行」不在触发词里，规则判出的是空的 / 或很弱。
  // 模型说：这是反话，她听出来了，有点难受。
  const f = fakeModel([judged({ feelings: { 悲: 0.45 }, about: '他在阴阳我' })])
  const { root, brain } = makeBrain({}, f)
  assert.equal(await brain.model.connect(), true, '探针通了')

  const before = brain.emotion.snapshot().dims.悲
  await brain.receive({ windowId: 'A', payload: '你可真行啊' })
  const after = brain.emotion.snapshot().dims.悲
  assert.ok(after > before, `模型判的难受起来了：${before} → ${after}`)

  const m = brain.status().model
  assert.ok(m.judge >= 1, '记成「模型判的」')
  assert.equal(m.connected, true)
  rmSync(root, { recursive: true, force: true })
})

test('接上模型：模型说没感觉 → 规则版不替它加（不跑规则）', async () => {
  // 第一条回复给 connect() 的探针，第二条给情绪判断。
  // 「没感觉」但给一个 cues，让 parseJudgeReply 认它是「说出来了」（全空会被当没说出来 → 退回规则）。
  const f = fakeModel(['在', judged({ feelings: {}, cues: ['寒暄', '客套'] })])
  const { root, brain } = makeBrain({}, f)
  assert.equal(await brain.model.connect(), true)

  const joy0 = brain.emotion.snapshot().dims.喜
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
  assert.equal(brain.emotion.snapshot().dims.喜, joy0, '规则版本该给喜，但模型说了没感觉，所以不动')
  assert.equal(brain.status().model.judge, 1, '这一条记在「模型判的」名下')
  assert.equal(brain.status().model.rules, 0)
  rmSync(root, { recursive: true, force: true })
})

test('接上模型：模型挂了（连不上）→ 自动退回规则版，照样给出感受，不炸', async () => {
  const broken = router([[/\/chat\/completions$/, (url, init) => {
    // 探针放行，之后的判断全部 500（模拟「接上了但之后挂了」）
    if (!broken.seen) { broken.seen = true; return resp({ status: 200, body: JSON.stringify({ choices: [{ message: { content: '在' } }] }) }) }
    return resp({ status: 500, body: JSON.stringify({ error: { message: 'boom' } }) })
  }]])
  const { root, brain } = makeBrain({}, broken)
  assert.equal(await brain.model.connect(), true)

  const before = brain.emotion.snapshot().dims.喜
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
  assert.ok(brain.emotion.snapshot().dims.喜 > before, '规则版兜住了，感受照样起来')
  assert.equal(brain.status().model.rules, 1, '这一次记在规则版')
  assert.equal(brain.status().model.judge, 0)
  rmSync(root, { recursive: true, force: true })
})

test('没接模型：一句话进来走规则，一次都不调模型', async () => {
  const f = fakeModel([judged({ feelings: { 悲: 0.9 } })])
  const { root, brain } = makeBrain({ modelEnabled: false }, f)
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
  assert.equal(f.calls.length, 0, '开关关着：一条请求都不发')
  assert.equal(brain.status().model.judge, 0)
  assert.ok(brain.status().model.rules >= 1)
  rmSync(root, { recursive: true, force: true })
})

test('惰性接通：配好了不用手动 connect()，第一条消息自己接通并走模型', async () => {
  // 第一条回复给探针，第二条给情绪判断
  const f = fakeModel(['在', judged({ feelings: { 悲: 0.45 }, about: '他在阴阳我' })])
  const { root, brain } = makeBrain({}, f)
  // 不显式调 connect()——真实运行时没人调它，第一条消息要自己接上
  assert.equal(brain.status().model.connected, false, '还没接上')

  await brain.receive({ windowId: 'A', payload: '你可真行啊' })
  assert.equal(brain.status().model.connected, true, '第一条消息自动接通了')
  assert.equal(brain.status().model.judge, 1, '接上后这条走模型判')
  assert.equal(f.calls.length, 2, '探针一次 + 判断一次')
  rmSync(root, { recursive: true, force: true })
})

test('惰性接通失败：密钥错了退回规则，30 秒内不重复试', async () => {
  const broken = router([[/\/chat\/completions$/, () => resp({ status: 401, body: JSON.stringify({ error: { message: 'bad key' } }) })]])
  const { root, brain } = makeBrain({}, broken)
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
  assert.equal(brain.status().model.connected, false)
  assert.ok(brain.status().model.rules >= 1, '退回规则版，感受照样起来')
  const callsAfterFirst = broken.calls.length
  assert.equal(callsAfterFirst, 1, '接通失败只试了一次探针')

  // 紧接着再来一条：30 秒内不再试，直接规则
  await brain.receive({ windowId: 'A', payload: '你真好' })
  assert.equal(broken.calls.length, 1, '节流期内没再试')
  rmSync(root, { recursive: true, force: true })
})

test('后台探针发出后被上层取消仍退避，手工连接可用且不占业务预算', async t => {
  let sent = 0
  const { brain, root } = makeBrain({}, async () => {
    if (++sent === 1) return new Promise(() => {})
    return Response.json({ choices:[{ message:{ content:'正常' } }] })
  })
  t.after(() => { brain.store.close(); rmSync(root, { recursive:true, force:true }) })
  const ctrl = new AbortController()
  const pending = brain.model.ensureConnected({ signal:ctrl.signal })
  assert.equal(sent, 1)
  ctrl.abort()
  assert.equal(await pending, false)
  assert.equal(await brain.model.ensureConnected(), false)
  assert.equal(sent, 1)
  assert.equal(await brain.model.connect(), true)
  assert.equal(sent, 2)
  assert.equal(brain.llm.usage().used, 0)
})

test('鉴权失败只暂停这条连接的自动任务，真实来信或手工重连成功后恢复', async t => {
  let status = 200
  const { brain, root } = makeBrain({ embedMode:'off' }, async () => status === 200
    ? Response.json({ choices:[{ message:{ content:judged({feelings:{喜:.15}}) } }] })
    : Response.json({ error:{ message:'PRIVATE_DETAIL' } }, { status }))
  t.after(() => { brain.store.close(); rmSync(root,{ recursive:true, force:true }) })
  const model = brain.model
  const ask = () => brain.llm.call('合成请求',{purpose:'judge'})
  assert.equal(await model.connect(),true)
  for (const code of [429,503]) {
    status = code
    assert.equal((await ask()).ok,false)
    assert.equal(model.status().connected,true)
  }
  status = 401
  assert.equal((await ask()).errorCode,'auth')
  assert.equal(model.autoPaused,true)
  assert.equal(model.status().lastErrorCode,'auth')
  assert.doesNotMatch(model.status().lastError,/PRIVATE_DETAIL/)
  assert.equal(brain.view().model.connected,false)
  assert.equal(brain.view().model.autoPaused,true)
  status = 503
  await ask()
  assert.equal(model.autoPaused,true)
  status = 200
  await brain.receive({ source:'human', windowId:'web:fixture', payload:'我刚刚回来。', meaning:new Map() })
  assert.equal(model.autoPaused,false)
  assert.equal(brain.view().model.autoPaused,undefined)
  assert.equal(model.status().connected,true)
  assert.equal(model.status().lastError,null)
  for (const next of ['m','other']) {
    status = 403
    assert.equal((await ask()).errorCode,'auth')
    assert.equal(model.autoPaused,true)
    status = 200
    brain.config.chatModel = next
    assert.equal(await model.connect(),true)
    assert.equal(model.autoPaused,false)
  }
})

test('同一运行实例显式断开后可立即重新连接，仍共用一个在途探针', async t => {
  let sent = 0
  const { brain, root } = makeBrain({}, async () => {
    sent++
    return Response.json({ choices:[{ message:{ content:'好' } }] })
  })
  t.after(() => { brain.store.close(); rmSync(root, { recursive:true, force:true }) })
  assert.equal(await brain.model.ensureConnected(), true)
  assert.equal(brain.model.disconnect(), true)
  const connect = () => brain.model.ensureConnected()
  assert.deepEqual(await Promise.all([connect(), connect()]), [true, true])
  assert.equal(sent, 2)
})

test('同一连接乱序完成，旧成功不能解除新鉴权暂停，旧拒绝也不能覆盖新成功', async t => {
  let pending, status=200
  const { brain, root } = makeBrain({embedMode:'off'}, async () => {
    const deferred=pending
    pending=null
    const code=deferred ? await deferred.promise : status
    return Response.json(code===200 ? {choices:[{message:{content:'ok'}}]} : {error:{message:'private'}},{status:code})
  })
  t.after(()=>{brain.studio.close();brain.store.close();rmSync(root,{recursive:true,force:true})})
  assert.equal(await brain.model.connect(),true)
  const ask=()=>brain.llm.call('合成请求',{purpose:'judge'})
  for (const failureFirst of [true,false]) {
    const deferred=pending=Promise.withResolvers()
    const older=ask()
    status=failureFirst?401:200
    const recent=await ask()
    assert.equal(recent.ok,!failureFirst)
    assert.equal(brain.model.autoPaused,failureFirst)
    deferred.resolve(failureFirst?200:401)
    assert.equal((await older).ok,failureFirst)
    assert.equal(brain.model.autoPaused,failureFirst)
    assert.equal(brain.model.status().connected,!failureFirst)
  }
})
