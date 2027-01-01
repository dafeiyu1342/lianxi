// 与 panel/test/nerve-dsh.mjs 共用临时脑、AgentLoop 和固定答复。绝不调用连接的 start()。
import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { eventKey } from '../../engine/src/core/experience.js'

export async function verifyOneBot(root, { ctx, brain, nerve, dataRoot, fixture, advance }) {
  const load = name => import(pathToFileURL(resolve(root, 'lib', name + '.js')))
  const { ChatBridge } = await load('bridge')
  const { OneBotConnection, OneBotNotConnectedError, contactFrame } = await load('connection')
  assert.equal(typeof contactFrame, 'symbol', '请提供只用于测试的已接线副本')
  const windowId = 'onebot-private-123-fixture', chatId = 'private:123'
  const log = () => {}
  const connection = new OneBotConnection({ callTimeoutMs: 50, log })
  const config = { botQQ:'888', lianxiContactUser:'123', mediaDir:dataRoot, interimMessages:true, deferredTimeoutMs:500,
    sensitivePatterns:[], textImageThreshold:1, maxImageBytes:1024, chatTailsEnabled:false, sendErrorNotice:true }
  const bridge = new ChatBridge({ ctx, connection, config, dshHome:dataRoot, log, agents:ctx.agents,
    media:{async cleanupExpired(){}}, sessions:{flush:async()=>{}}, policy:{adminUsers:['123'],dmPolicy:'allowlist',allowFrom:['123']} })
  const frames = [], states = {}
  let mode
  connection.socket = { readyState:1, send(raw) {
    const frame = JSON.parse(raw)
    if (frame.action === 'set_input_status') {
      queueMicrotask(() => connection.onFrame(Buffer.from(JSON.stringify({echo:frame.echo,status:'ok',retcode:0,data:{}}))))
      return
    }
    frames.push(frame)
    if (mode === 'timeout') return
    if (mode === 'disconnect') {
      connection.setConnected(false)
      connection.failAllPending(new OneBotNotConnectedError())
      return
    }
    const response = { echo:frame.echo, status:'ok', retcode:0, data:{message_id:frames.length} }
    if (mode === 'rejected') Object.assign(response,{status:'failed',retcode:100,data:null})
    if (mode === 'conflict') response.retcode = 100
    if (mode === 'noId') response.data = {}
    if (mode === 'intercepted') response.data.message_id = -1
    if (mode === 'tooLarge') response.data.message_id = '99999999999999999999'
    if (mode === 'negative') response.data.message_id = -42
    if (mode === 'wrongEcho') response.echo += '-other'
    queueMicrotask(() => connection.onFrame(Buffer.from(JSON.stringify(response))))
  } }
  const idle = async () => {
    await handle.agent.whenIdle()
    await setImmediate()
    await bridge.outbound.chainTail(chatId)
    await setImmediate()
  }
  const handle = await ctx.agents.create({ sessionId:windowId, agentOptions:{provider:'in-memory',model:'fixed'},
    setup: c => bridge.installChannelScope(c,chatId) })
  bridge.start()
  try {
    await bridge.registry.mappingLoaded
    bridge.bySession.set(windowId,chatId)
    bridge.chats.set(chatId,bridge.registry.createChatAgent(chatId,handle,'Fixture'))
    connection.setConnected(true)
    const requestDraft = async name => {
      advance(86400e3)
      const request = await brain.receive({ source:'human', windowId, payload:'请提醒我浇花', eventId:name })
      return brain.enqueueSpeak('合成草稿',{ kind:'spontaneous', reason:'promised',
        windowId, requestId:request.memoryId, revision:request.revision })
    }
    // 原桥允许的管理员也须单独授权。等待中的稿件不能换发给另一人。
    const held = await requestDraft('without-permission')
    for (const target of [undefined, '', '456', '0123', '123,456', 123]) {
      config.lianxiContactUser = target
      await nerve.drainSpeak()
      await idle()
      assert.equal(brain.speakStatus(held.id,windowId).state, 'generated')
    }
    config.lianxiContactUser = '123'
    bridge.deps.policy.adminUsers = []
    await nerve.drainSpeak()
    assert.equal(brain.speakStatus(held.id,windowId).state, 'generated')
    bridge.deps.policy.adminUsers = ['123']
    fixture.beforeReply = () => { config.lianxiContactUser = '456' }
    await nerve.drainSpeak()
    await idle()
    assert.equal(brain.speakStatus(held.id,windowId).state, 'failed')
    assert.equal(frames.length, 0)
    config.lianxiContactUser = '123'
    // 草稿通过后宿主仍可能改写。提交给网关前再核对清理过的最终文本。
    const rewritten = await requestDraft('rewritten')
    fixture.output = '读书会那边我**订好座位**了，你记得到时候来啊。'
    await nerve.drainSpeak()
    await idle()
    delete fixture.output
    assert.equal(brain.speakStatus(rewritten.id,windowId).state, 'failed')
    assert.equal(bridge.outbound.pendingSends.size, 0)
    assert.equal(frames.length, 0)
    const partial = await requestDraft('partial')
    fixture.truncated=true
    fixture.output='已经到约定的时间，记得'
    await nerve.drainSpeak()
    await idle()
    delete fixture.truncated
    delete fixture.output
    const interrupted=brain.speakStatus(partial.id,windowId)
    assert.equal(interrupted.state,'unknown')
    assert.equal(interrupted.sentAt,null)
    assert.equal(interrupted.deliveredAt,null)
    assert.equal(bridge.outbound.pendingSends.size,0)
    assert.equal(frames.length,0)
    const expected = { ok:'sent', negative:'sent', tooLarge:'unknown', rejected:'failed', timeout:'unknown', disconnect:'unknown',
      conflict:'unknown', noId:'unknown', intercepted:'unknown', wrongEcho:'unknown', sameTool:'sent', otherTool:'sent' }
    for (const [name, state] of Object.entries(expected)) {
      mode = name
      if (mode === 'sameTool') fixture.tool = chatId
      if (mode === 'otherTool') fixture.tool = 'private:456'
      const { id } = await requestDraft(name)
      const before = frames.length
      await nerve.drainSpeak()
      await idle()
      connection.setConnected(true)
      await nerve.drainSpeak()
      await idle()
      assert.equal(fixture.tool, null)
      assert.equal(frames.length - before, 1, name)
      assert.equal(frames.at(-1).action, 'send_msg')
      assert.deepEqual(frames.at(-1).params, { user_id:123, message:[{ type:'text', data:{ text:'synthetic-output' } }] })
      const result = brain.speakStatus(id,windowId)
      assert.equal(result.state, state, name)
      assert.equal(result.sentAt !== null, state === 'sent')
      assert.equal(result.deliveredAt, null)
      states[name] = result.state
    }
    // 普通私聊必须抢在旧稿前面。两种上游策略都只回复新件，旧编号重放不撤销有效草稿。
    mode = 'ok'
    config.textImageThreshold = 0
    const incoming = mid => bridge.handleInbound({ post_type:'message', message_type:'private',
      user_id:123, message_id:mid, time:1767272400, sender:{nickname:'Fixture'},
      message:[{ type:'text', data:{ text:'到家啦' } }] })
    let mid = 80
    const races = {}
    for (const policy of ['queue', 'steer', 'replay', 'coldReplay']) {
      const replay = policy === 'replay' || policy === 'coldReplay'
      if (policy === 'coldReplay') {
        // 新接线接管已有历史的会话，第一回合只重放已收到的编号。
        bridge.lianxi.stop()
        const { connect } = await import(pathToFileURL(resolve(root, 'lib/lianxi-contact.mjs')))
        bridge.lianxi = connect(bridge)
      }
      config.newMessagePolicy = policy === 'queue' ? 'queue' : 'steer'
      const { id } = await requestDraft(policy)
      const before = frames.length
      fixture.beforeReply = () => incoming(replay ? mid : ++mid)
      await nerve.drainSpeak()
      await idle()
      assert.equal(fixture.beforeReply, null)
      assert.equal(frames.length - before, 1, policy)
      assert.equal(handle.agent.inbox.hasPending, false)
      races[policy] = brain.speakStatus(id,windowId).state
      assert.equal(races[policy], replay ? 'sent' : 'failed')
    }
    // 尚未移交就断线。拒绝发生在恢复之前，不得留下可重连补发的文本。
    connection.setConnected(false)
    const { id } = await requestDraft('offline')
    const before = frames.length
    await nerve.drainSpeak()
    assert.equal(brain.speakStatus(id,windowId).state, 'generated')
    await brain.receive({ source:'human', windowId, payload:'别主动找我了', eventId:'refused' })
    connection.setConnected(true)
    await nerve.drainSpeak()
    await idle()
    assert.equal(brain.speakStatus(id,windowId).state, 'cancelled')
    assert.equal(bridge.outbound.pendingSends.size, 0)
    assert.equal(frames.length, before)
    const reconnectAfterRefusal=frames.length-before
    if (process.argv.includes('--media')) {
      const image={type:'image',data:{file:'sensitive-image.png',url:'https://fixture.invalid/secret',summary:'晚安'}}
      for (const [idx,block,caption] of [[101,image,''],[102,image,'湖边的日落'],
          [103,{type:'face',data:{id:'14'}},''],[104,{type:'mface',data:{url:image.data.url}},'']]) {
        config.promptStyle=idx%2 ? 'plain':'tag'
        const event={post_type:'message',message_type:'private',user_id:123,message_id:idx,time:1767272400,
          sender:{nickname:'Fixture'},message:[block,...(caption?[{type:'text',data:{text:caption}}]:[])]}
        const copy=structuredClone(event)
        await bridge.handleInbound(event)
        await idle()
        assert.deepEqual(event,copy)
        const receipt=brain.experience.seen(eventKey(windowId,'onebot:'+idx))
        assert.ok(receipt,'未登记媒体 '+idx)
        if (caption) assert.equal(brain.memory.get(receipt.memoryId).content,'['+windowId+'] '+caption)
        else assert.equal(receipt.memoryId,null)
        assert.equal(brain.clock.snapshot().asleep,false)
        const prior=brain.experience.snapshot().revision
        await bridge.handleInbound(event)
        await idle()
        assert.equal(brain.experience.snapshot().revision,prior)
        if (caption) {
          const recall=user_id=>connection.onFrame(Buffer.from(JSON.stringify({
            post_type:'notice',notice_type:'friend_recall',user_id,message_id:idx,
          })))
          recall(456)
          assert.equal(brain.memory.isDetached(receipt.memoryId),false)
          recall(123)
          assert.ok(brain.memory.isDetached(receipt.memoryId),'已验证的原窗撤回应收回配文')
          await bridge.handleInbound(event)
          await idle()
          assert.equal(brain.experience.snapshot().revision,prior)
        }
      }
    }
    return { states, races, frames:frames.length, reconnectAfterRefusal }
  } finally {
    await bridge.stop()
    await bridge.outbound.auditChain
  }
}
