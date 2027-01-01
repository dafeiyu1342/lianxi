#!/usr/bin/env node
// 可选的本机 DSH 验收。仅创建进程内临时会话，无外部模型、传输、账号或服务。
// node panel/test/nerve-dsh.mjs --root <DSH package directory> [--onebot <isolated OneBot copy>]
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createNerve } from '../src/nerve.js'
import { createBrain } from '../../engine/src/core/brain.js'
import { eventKey } from '../../engine/src/core/experience.js'
import * as route from '../../engine/src/core/nerve-route.js'

if (process.argv[2] !== '--root' || !process.argv[3]) throw new Error('expected --root <DSH package directory>')
const file = resolve(process.argv[3], 'package.json')
const pkg = JSON.parse(readFileSync(file, 'utf8'))
assert.equal(pkg.name, '@deepseek-ai/dsh')
const local = createRequire(file)
const [{ Context }, data, projections, store, prompt, agent, loop, llm, tools, nativeTools] = await Promise.all(
  ['cordis', 'dsh-session-data-persisted', 'dsh-session-projection', 'dsh-session-store', 'dsh-system-prompt',
    'dsh-agent', 'dsh-agent-loop', 'dsh-llm', 'dsh-tools', 'dsh-tool-registry-native'].map(name => import(pathToFileURL(local.resolve('@deepseek-ai/' + name)))))
const ctx = new Context()
let requests = 0, external = 0
const noNetwork = async () => { external++; throw Error('no network in fixture') }
globalThis.fetch = noNetwork
const fixture = { tool: null }
class FixedReply extends llm.LlmAdapter {
  async *stream() {
    requests++
    if (fixture.tool) {
      const block = { type: 'tool-call', id: 'tool-' + requests, name: 'qq_send_text',
        arguments: JSON.stringify({ text: 'tool-output', chat_id: fixture.tool }) }
      fixture.tool = null
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (fixture.beforeReply) {
      const run = fixture.beforeReply
      fixture.beforeReply = null
      await run()
    }
    const text = fixture.output === undefined ? 'synthetic-output' : fixture.output
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: fixture.truncated ? 'max-tokens' : 'stop' } }
  }
}

const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-host-inbox-'))
let brain, nerve, handle, unregister
try {
  for (const [service, cfg] of [
    [data.default], [projections.default], [store.SessionStore],
    [prompt.default, { includeHarnessIdentity: false, includeRuntimeContext: true }],
    [tools.ToolsService], [nativeTools], [llm.LlmRuntime], [agent.AgentRegistry], [loop.AgentLoop],
  ]) await ctx.plugin(service, cfg)
  unregister = ctx.llm.registerAdapter(['in-memory'], new FixedReply())
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    timezone: 'UTC', modelEnabled: false, embedMode: 'off', backupEnabled: false, sleepEnabled: false,
  }))
  let time = Date.UTC(2026, 0, 1, 13)
  brain = createBrain({ dataRoot, now: () => time, chatFetch: noNetwork })
  nerve = createNerve({ ctx, brain, route })
  nerve.start()
  const windowId = 'web:contact-synthetic'
  handle = await ctx.agents.create({ sessionId: windowId, agentOptions: { provider: 'in-memory', model: 'fixed' } })
  const events = []
  ctx.on('session/event', (session, event) => {
    if (session.id === windowId && ['agent/inbox/spliced', 'turn/start', 'user/message', 'assistant/message', 'turn/end'].includes(event.type)) {
      events.push(event.type)
    }
  })
  const dispatch = async () => {
    const intent = brain.enqueueSpeak('synthetic-input', { kind: 'spontaneous', reason: 'desire', windowId, revision: brain.view().revision })
    await nerve.drainSpeak()
    await handle.agent.whenIdle()
    return brain.speakStatus(intent.id, windowId)
  }
  const first = await dispatch()
  assert.equal(first.state, 'output')
  assert.notEqual(first.queuedAt, null)
  assert.equal(first.sentAt, null)
  assert.equal(first.deliveredAt, null)
  assert.equal(brain.self.snapshot().pending, 0)
  assert.equal(brain.memory.count(), 0)
  assert.equal(requests, 1)
  time += 4 * 3600e3
  const offReject = ctx.on('agent/pre-step', () => ({ kind: 'reject' }))
  const second = await dispatch()
  assert.equal(second.state, 'failed')
  assert.equal(second.sentAt, null)
  assert.equal(requests, 1)
  offReject()
  if (process.argv.includes('--media')) {
    const image = {type:'image',attachment:{attachmentId:'b'.repeat(64),mediaType:'image/png',
      width:2,height:2,bytes:128,name:'private-fixture.png'}}
    for (const [id,caption] of [['image-only',''],['with-caption','窗台的花开了']]) {
      const input={id,role:'user',source:{kind:'user'},content:[image,...(caption?[{type:'text',text:caption}]:[])]}
      const before=structuredClone(input)
      handle.agent.followup(input)
      await handle.agent.whenIdle()
      assert.deepEqual(input,before)
      const receipt=brain.experience.seen(eventKey(windowId,id))
      assert.ok(receipt)
      if (caption) assert.equal(brain.memory.get(receipt.memoryId).content,'['+windowId+'] '+caption)
      else assert.equal(receipt.memoryId,null)
      assert.deepEqual(handle.agent.session.snapshotEvents().find(e=>e.type==='user/message' && e.data.id===id).data.content,input.content)
    }
  }
  let onebot
  if (process.argv[4] === '--onebot') {
    const { verifyOneBot } = await import('../../integrations/onebot/verify.mjs')
    onebot = await verifyOneBot(process.argv[5], { ctx, brain, nerve, dataRoot, fixture, advance: ms => { time += ms } })
  }
  assert.equal(external, 0)
  console.log(JSON.stringify({ dsh: pkg.version, states: [first.state, second.state], fixedReplies: requests, external, events, onebot }))
} finally {
  nerve?.stop()
  await handle?.dispose()
  unregister?.()
  brain?.store.close()
  rmSync(dataRoot, { recursive: true, force: true })
}
