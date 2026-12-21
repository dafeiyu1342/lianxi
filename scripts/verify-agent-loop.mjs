#!/usr/bin/env node
// Real DSH AgentLoop + Lianxi wiring, with an in-process echo model only.
// No DSH session persistence, account, provider, or network is used.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createNerve } from '../panel/src/nerve.js'
import { createSection } from '../panel/src/cognition.js'
import { createBrain } from '../engine/src/core/brain.js'
import { routeIncoming, detectBedtime, pickOutgoing } from '../engine/src/core/nerve-route.js'

function dshRootFromArgs(argv) {
  if (argv.length === 2 && argv[0] === '--root' && argv[1]) return resolve(argv[1])
  if (argv.length) throw new Error('usage: node scripts/verify-agent-loop.mjs [--root <DSH package directory>]')
  const result = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 5000 })
  if (result.status !== 0) throw new Error(`npm root -g failed: ${result.stderr.trim()}`)
  return join(resolve(result.stdout.trim()), '@deepseek-ai', 'dsh')
}

const dshRoot = dshRootFromArgs(process.argv.slice(2))
const dshPackage = JSON.parse(readFileSync(join(dshRoot, 'package.json'), 'utf8'))
assert.equal(dshPackage.name, '@deepseek-ai/dsh')
const dshRequire = createRequire(join(dshRoot, 'package.json'))
const loadDsh = (name) => import(pathToFileURL(dshRequire.resolve(name)).href)
const [cordis, sessionData, sessionProjections, sessionStore, systemPrompt, agent, agentLoop, llm] = await Promise.all([
  loadDsh('@deepseek-ai/cordis'),
  loadDsh('@deepseek-ai/dsh-session-data-persisted'),
  loadDsh('@deepseek-ai/dsh-session-projection'),
  loadDsh('@deepseek-ai/dsh-session-store'),
  loadDsh('@deepseek-ai/dsh-system-prompt'),
  loadDsh('@deepseek-ai/dsh-agent'),
  loadDsh('@deepseek-ai/dsh-agent-loop'),
  loadDsh('@deepseek-ai/dsh-llm'),
])

const { Context, Service } = cordis
const ctx = new Context()
const dataRoot = await mkdtemp(join(tmpdir(), 'lianxi-verify-agent-loop-'))
const calls = []
const receives = []
const handles = []
let brain
let nerve
let unregisterAdapter

class OfflineTools extends Service {
  constructor(context) { super(context, 'tools') }
  getAll() { return [] }
  async execute() { throw new Error('offline fixture has no tools') }
}

class EchoAdapter extends llm.LlmAdapter {
  async *stream(request) {
    calls.push(request)
    const response = `offline fixture reply ${calls.length}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: response }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: response } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function contextOf(request) {
  const snapshot = request.messages.findLast((message) => message.source?.kind === 'runtime-context')
  const text = snapshot?.content?.map((part) => part.text ?? '').join('') ?? ''
  assert.ok(text.includes('【鲢汐此刻】'), `missing cognition context for ${request.sessionId}`)
  return text
}

try {
  await writeFile(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false,
    embedMode: 'off',
    backupEnabled: false,
    imageEnabled: false,
    engineEnabled: true,
    stateInjectEnabled: true,
    privateSessionGroups: [],
    timezone: 'UTC',
  }))

  // SessionData is in-memory; no sessionPersistence plugin is mounted.
  for (const [plugin, config] of [
    [sessionData.default],
    [sessionProjections.default],
    [sessionStore.SessionStore],
    [systemPrompt.default, { includeHarnessIdentity: false, includeRuntimeContext: true }],
    [OfflineTools],
    [llm.LlmRuntime],
    [agent.AgentRegistry],
    [agentLoop.AgentLoop],
  ]) await ctx.plugin(plugin, config)

  unregisterAdapter = ctx.llm.registerAdapter(['fixture'], new EchoAdapter())
  brain = createBrain({
    dataRoot,
    chatFetch: async () => { throw new Error('offline fixture blocked external chat fetch') },
    embedLoad: async () => { throw new Error('offline fixture blocked embedding model load') },
  })
  assert.equal(brain.config.modelEnabled, false)
  assert.equal(brain.config.embedMode, 'off')

  const section = createSection({ cognition: brain.cognition })
  section.register(ctx)
  const realReceive = brain.receive.bind(brain)
  brain.receive = (input) => {
    const task = realReceive(input)
    receives.push({ input, task })
    return task
  }
  nerve = createNerve({
    ctx,
    brain,
    route: { routeIncoming, detectBedtime, pickOutgoing },
    section,
    log: { warn: () => {} },
  })
  nerve.start()

  const web = await ctx.agents.create({
    sessionId: 'web:agent-loop-fixture',
    agentOptions: { provider: 'fixture', model: 'echo' },
  })
  handles.push(web)
  const qq = await ctx.agents.create({
    sessionId: 'onebot-private-123-fixture',
    agentOptions: { provider: 'fixture', model: 'echo' },
  })
  handles.push(qq)

  async function send(handle, text, { id = null, kind = 'user' } = {}) {
    const message = { role: 'user', source: { kind }, content: [{ type: 'text', text }] }
    if (id !== null) message.id = id
    const start = receives.length
    handle.agent.followup(message)
    await handle.agent.whenIdle()
    const request = calls.at(-1)
    assert.equal(request.sessionId, handle.agent.id)
    const newReceives = receives.slice(start)
    const results = await Promise.all(newReceives.map(({ task }) => task))
    return {
      context: contextOf(request),
      receiveDelta: newReceives.length,
      receiveResults: results,
      experienceRevision: brain.status().experience.revision,
    }
  }

  const stableId = 'fixture:web:event-1'
  const webFirst = await send(web, '我今天特别开心，WEB_ONLY_Z8', { id: stableId })
  const webRedelivery = await send(web, '我今天特别开心，WEB_ONLY_Z8', { id: stableId })
  const webSecond = await send(web, '我今天好难过，WEB_SECOND_M6')
  assert.match(webFirst.context, /WEB_ONLY_Z8/)
  assert.match(webFirst.context, /情绪：喜/)
  assert.match(webSecond.context, /WEB_SECOND_M6/)
  assert.match(webSecond.context, /情绪：.*悲/)
  assert.equal(webRedelivery.experienceRevision, webFirst.experienceRevision, 'same ID must not commit twice')
  assert.ok(webRedelivery.receiveDelta === 0 || webRedelivery.receiveResults[0]?.duplicate === true)
  assert.equal(webFirst.receiveDelta, 1)
  assert.equal(webSecond.receiveDelta, 1)

  brain.config.workModeEnabled = true
  const work = await send(web, 'WEB_WORK_R4')
  assert.match(work.context, /WEB_WORK_R4/)
  assert.match(work.context, /你正在工作/)
  brain.config.workModeEnabled = false

  const qqFirst = await send(qq,
    '[09:30] <user_message qq="123" nickname="A" mid="qq-fixture-1">\nQQ_ONLY_T2\n</user_message>',
    { kind: 'plugin:dsh-onebot' })
  const qqNoId = await send(qq,
    '[09:31] <user_message qq="123" nickname="A">\nQQ_NO_ID_V3\n</user_message>',
    { kind: 'plugin:dsh-onebot' })
  assert.match(qqFirst.context, /QQ_ONLY_T2/)
  assert.doesNotMatch(qqFirst.context, /WEB_ONLY_Z8|WEB_SECOND_M6|WEB_WORK_R4/)
  assert.match(qqNoId.context, /QQ_NO_ID_V3/)

  assert.equal(calls.length, 6)
  assert.equal(receives.length, 5, 'same-ID redelivery must not reach brain twice')
  console.log(JSON.stringify({
    ok: true,
    dshVersion: dshPackage.version,
    sessionPersistence: 'disabled; sessions and session data stay in memory',
    model: 'in-process EchoAdapter; no external provider',
    modelRequests: calls.length,
    brainReceives: receives.length,
    scenarios: ['stable-ID redelivery', 'ID-less user input', 'joy then sadness', 'work mode', 'OneBot mid and no-mid', 'web/QQ isolation'],
  }, null, 2))
} finally {
  nerve?.stop()
  for (const handle of handles.reverse()) await handle.dispose().catch(() => {})
  unregisterAdapter?.()
  try { brain?.store?.close() } catch {}
  await rm(dataRoot, { recursive: true, force: true })
}
