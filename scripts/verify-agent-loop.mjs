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
import { registerSelfState } from '../panel/src/self-state.js'
import { registerJot } from '../panel/src/jot.js'
import { createSection, SECTION_NAME } from '../panel/src/cognition.js'
import { createBrain } from '../engine/src/core/brain.js'
import { routeIncoming, detectBedtime, pickOutgoing } from '../engine/src/core/nerve-route.js'

function dshRootFromArgs(argv) {
  if (argv.length === 2 && argv[0] === '--root' && argv[1]) return resolve(argv[1])
  if (argv.length) throw new Error('usage: node scripts/verify-agent-loop.mjs [--root <DSH package directory>] [--request-only]')
  const result = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 5000 })
  if (result.status !== 0) throw new Error(`npm root -g failed: ${result.stderr.trim()}`)
  return join(resolve(result.stdout.trim()), '@deepseek-ai', 'dsh')
}

const requestOnly = process.argv.slice(2).includes('--request-only')
const dshRoot = dshRootFromArgs(process.argv.slice(2).filter(a => a !== '--request-only'))
const dshPackage = JSON.parse(readFileSync(join(dshRoot, 'package.json'), 'utf8'))
assert.equal(dshPackage.name, '@deepseek-ai/dsh')
const dshRequire = createRequire(join(dshRoot, 'package.json'))
const loadDsh = (name) => import(pathToFileURL(dshRequire.resolve(name)).href)
const [cordis, sessionData, sessionProjections, sessionStore, systemPrompt, agent, agentLoop, llm, tools, nativeTools, meter, compact] = await Promise.all([
  loadDsh('@deepseek-ai/cordis'),
  loadDsh('@deepseek-ai/dsh-session-data-persisted'),
  loadDsh('@deepseek-ai/dsh-session-projection'),
  loadDsh('@deepseek-ai/dsh-session-store'),
  loadDsh('@deepseek-ai/dsh-system-prompt'),
  loadDsh('@deepseek-ai/dsh-agent'),
  loadDsh('@deepseek-ai/dsh-agent-loop'),
  loadDsh('@deepseek-ai/dsh-llm'),
  loadDsh('@deepseek-ai/dsh-tools'),
  loadDsh('@deepseek-ai/dsh-tool-registry-native'),
  loadDsh('@deepseek-ai/dsh-token-meter'),
  loadDsh('@deepseek-ai/dsh-compaction-basic'),
])

const { Context } = cordis
const ctx = new Context()
const dataRoot = await mkdtemp(join(tmpdir(), 'lianxi-verify-agent-loop-'))
const calls = []
const receives = []
const replies = []
const handles = []
const jotPlans = new Map()
const network = { chat:0, embeddings:0, fetch:0 }
const originalFetch = globalThis.fetch
const blocked = name => async () => {
  network[name]++
  throw new Error('offline fixture blocked an external request')
}
let brain
let nerve
let unregisterAdapter

let remaining = 0, toolRuns = 0, contextVersion = 0, failOnce = false
const briefTag = 'Memory\n'
const stateQuestion = '鲢汐，你现在心情怎么样？'
const autoState = /mood=|feeling=|energy=|Work mode\.|No proactive contact\.|Last tool (?:failed|succeeded)\./
const textOf = message => message?.content.map(part => part.text || '').join('') || ''
const references = request => request.messages.filter(m => m.role === 'user' && !m.source && !m.id)
const snapshots = request => request.messages.filter(m => m.source?.kind === 'runtime-context')
// A user can literally quote "Memory". Count only the two known carrier shapes.
const isBrief = m => m.source?.kind === 'runtime-context'
  ? m.source.sections?.some(s => s.name === SECTION_NAME && s.text.startsWith(briefTag))
  : m.role === 'user' && !m.source && !m.id && textOf(m).startsWith('<system-reminder>\n' + briefTag)

class EchoAdapter extends llm.LlmAdapter {
  async *stream(request) {
    calls.push(request)
    if (failOnce) {
      failOnce = false
      yield { type:'finish', reason:{ kind:'error', failure:{ code:'UNKNOWN', message:'synthetic retry' } } }
      return
    }
    const human = request.messages.findLastIndex(m => m.source?.kind === 'user')
    const askState = human >= 0 && textOf(request.messages[human]) === stateQuestion &&
      !request.messages.slice(human + 1).some(m => m.role === 'tool' || m.role === 'assistant')
    // Only the adapter knows these ideas. Each step goes through the real native tool registry.
    const jot = jotPlans.get(request.sessionId)?.shift()
    if (remaining > 0 || askState || jot) {
      if (!askState && !jot) remaining--
      // First step announces work and calls a tool. The next contains only the call.
      const index = remaining === 1 ? 1 : 0
      if (index) {
        yield { type:'block-start', index:0, blockType:'text' }
        yield { type:'block-end', index:0, block:{ type:'text', text:'先核对一下。' } }
      }
      const name = jot ? 'lianxi_jot' : askState ? 'lianxi_state' : 'fixture_echo'
      const block = { type:'tool-call', id:'call-' + calls.length, name, arguments:JSON.stringify(jot || {}) }
      yield { type: 'block-start', index, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments }
      yield { type: 'block-end', index, block }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    const response = `offline fixture reply ${calls.length}`
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: response }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: response } }
    yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

function contextOf(request) {
  if (requestOnly) return textOf(references(request).at(-1))
  return snapshots(request).at(-1)?.source.sections?.find(s => s.name === SECTION_NAME)?.text || ''
}

// The in-process adapter originates the note content. Real DSH still dispatches the
// calls, assembles the next request and closes the turn. The owner's sentinel is
// never in a user input, tool argument or reply.
async function verifyJot({send, qq, archived, lookup}) {
  const make = async sessionId => {
    const h = await ctx.agents.create({sessionId,agentOptions:{provider:'fixture',model:'echo'}})
    handles.push(h)
    return h
  }
  const web = await make('web:journal-fixture')
  const group = await make('onebot-group-851-fixture')
  const own = web.agent.session.id, other = qq.agent.session.id
  const stats = { turns:0, toolCalls:0, savedNotes:0, savedDrafts:0, invalid:0, drawDenied:0,
    groupDenied:0, archiveDenied:0, disabledDenied:0, limitDenied:0, siblingDenied:0, endedDenied:0 }
  const start = calls.length
  const privateText = 'PRIVATE_PAGE_RN8C'
  const thought = {kind:'note',title:'晨光',text:'晨雾里的风铃 JOT_WEB_R9'}
  const draft = {kind:'draft',title:'一页水彩',text:'橙色灯火映在水面 DRAFT_WEB_J7'}
  const qqIdea = {kind:'note',text:'小舟靠在桥下 JOT_QQ_T5'}
  const probe = {kind:'note',text:'这条不应写入'}
  assert.equal(brain.notebook.list().length,0,'ordinary turns do not create notes')
  const owner = brain.notebook.write('岩兰草的代号是 '+privateText,{title:'私人页'})
  assert.equal(owner.source,'owner')
  const realJot = brain.jotIdea.bind(brain)
  let current
  brain.jotIdea = (sid, data) => {
    assert.equal(sid,current,'use the session of this tool execution')
    assert.equal(realJot(sid===own ? other : own,probe),'unavailable')
    stats.siblingDenied++
    return realJot(sid,data)
  }
  const expected = {
    savedNotes:'Local note saved.',
    savedDrafts:'Local draft saved. Owner approval needed to draw.',
    invalid:'Invalid entry', drawDenied:'Invalid entry', limitDenied:'Already saved this turn',
    groupDenied:'Unavailable', archiveDenied:'Unavailable', disabledDenied:'Unavailable',
  }
  async function turn(handle, prompt, cases, kind='user') {
    const from = calls.length
    current = handle.agent.session.id
    jotPlans.set(handle.agent.id,cases.map(([args])=>args))
    const result = await send(handle,prompt,{kind})
    assert.equal(result.receiveDelta,1)
    assert.equal(jotPlans.get(handle.agent.id).length,0)
    jotPlans.delete(handle.agent.id)
    const steps = calls.slice(from)
    assert.equal(steps.length,cases.length+1,'one request per synthetic call, plus the final response')
    for (const step of steps) {
      const schema = step.tools.filter(t=>t.name==='lianxi_jot')
      assert.equal(schema.length,1)
      assert.ok(!step.tools.some(t=>t.name==='lianxi_paint'))
      assert.equal(schema[0].parameters.additionalProperties,false)
      assert.deepEqual(schema[0].parameters.required,['kind','text'])
      assert.deepEqual(Object.keys(schema[0].parameters.properties).sort(),['kind','text','title'])
      assert.deepEqual(schema[0].parameters.properties.kind.enum,['note','draft'])
    }
    for (const [index,[args,outcome]] of cases.entries()) {
      const id = 'call-'+(from+index+1)
      const messages = steps[index+1].messages
      const pair = messages.filter(m=>m.role==='tool' && m.toolCallId===id)
      assert.equal(pair.length,1)
      const previous = messages[messages.indexOf(pair[0])-1]
      const block = previous.content.find(p=>p.type==='tool-call' && p.id===id)
      assert.equal(previous.role,'assistant')
      assert.equal(block?.name,'lianxi_jot')
      assert.deepEqual(JSON.parse(block.arguments),args)
      assert.equal(textOf(pair[0]),expected[outcome],outcome)
      stats[outcome]++
      stats.toolCalls++
    }
    assert.equal(realJot(current,probe),'unavailable','a finished turn cannot append a page')
    stats.endedDenied++
    stats.turns++
  }

  await turn(web,'今天码头的风很轻。',[
    [thought,'savedNotes'],[draft,'savedDrafts'],[{...thought,text:'这一轮第二篇'},'limitDenied'],
  ])
  await turn(qq,'[09:40] <user_message qq="123" nickname="A" mid="qq-jot-1">\n沿河走了很远。\n</user_message>',
    [[qqIdea,'savedNotes']],'plugin:dsh-onebot')
  await turn(group,'[09:42 Fixture(851)·成员][@我] <user_message qq="851" nickname="B" mid="group-jot-1">\n一起去岸边。\n</user_message>',
    [[probe,'groupDenied']],'plugin:dsh-onebot')
  await turn(web,'再说说春天。',[
    [{kind:'note',text:'   '},'invalid'],
    [{...probe,windowId:other},'invalid'],
    [{...probe,id:owner.id,action:'notes.get'},'invalid'],
  ])
  await turn(web,'想象一幅画。',[
    [{kind:'paint',text:'直接出图'},'drawDenied'],
    [{kind:'draft',text:'直接出图',confirm:true},'drawDenied'],
  ])
  await turn(archived,lookup,[[probe,'archiveDenied']])
  brain.config.creativeNotesEnabled = false
  await turn(web,'接着聊聊。',[[probe,'disabledDenied']])
  brain.config.creativeNotesEnabled = true
  assert.equal(stats.siblingDenied,stats.toolCalls-stats.disabledDenied)
  assert.equal(calls.length-start,stats.turns+stats.toolCalls)
  const notes = brain.notebook.list()
  assert.equal(notes.length,4)
  assert.deepEqual(brain.notebook.read(owner.id),owner)
  for (const item of [thought,draft,qqIdea]) {
    const stored = notes.find(p=>p.text===item.text)
    assert.equal(stored?.source,'lianxi')
    assert.equal(stored.kind,item.kind)
    assert.equal(stored.book,item.kind==='draft'?'画稿':'随想')
  }
  const protectedText = /PRIVATE_PAGE_RN8C|JOT_WEB_R9|DRAFT_WEB_J7|JOT_QQ_T5/u
  assert.doesNotMatch(JSON.stringify(brain.memory.all()),protectedText)
  await send(web,'岩兰草的代号是什么？那页水彩画了什么？')
  await send(qq,'[09:45] <user_message qq="123" nickname="A" mid="qq-jot-2">\n岩兰草的代号是什么？\n</user_message>',{kind:'plugin:dsh-onebot'})
  const journalCalls = calls.slice(start)
  assert.equal(journalCalls.length,stats.turns+stats.toolCalls+2)
  const privatePageRequests = journalCalls.filter(r=>JSON.stringify(r.messages).includes(privateText)).length
  const automaticReferences = journalCalls.flatMap(r=>[...snapshots(r),...references(r)])
    .filter(m=>protectedText.test(JSON.stringify(m))).length
  assert.equal(privatePageRequests,0)
  assert.equal(automaticReferences,0)
  for (const request of journalCalls) {
    const messages = JSON.stringify(request.messages)
    // Original tool arguments belong to that session's history; no auto-injection or cross-window copy.
    if (request.sessionId!==web.agent.id) assert.doesNotMatch(messages,/JOT_WEB_R9|DRAFT_WEB_J7/u)
    if (request.sessionId!==qq.agent.id) assert.doesNotMatch(messages,/JOT_QQ_T5/u)
  }
  const imageJobs = brain.store.prepare("SELECT count(*) AS n FROM studio_requests WHERE kind='paint'").get().n
  assert.equal(imageJobs,0)
  assert.equal(brain.paintings.list().length,0)
  assert.equal(brain.llm.usage().used,0)
  return {...stats, modelRequests:journalCalls.length, imageJobs, automaticReferences, privatePageRequests}
}

try {
  globalThis.fetch = blocked('fetch')
  await writeFile(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false,
    embedMode: 'off',
    backupEnabled: false,
    imageEnabled: false,
    engineEnabled: true,
    stateInjectEnabled: true,
    selfSenseEnabled: true,
    creativeNotesEnabled: true,
    archiveEnabled: true,
    archiveRecallEnabled: true,
    archiveAfterDays: 30,
    privateSessionGroups: [],
    timezone: 'UTC',
  }))

  // SessionData is in-memory; no sessionPersistence plugin is mounted.
  for (const [plugin, config] of [
    [sessionData.default],
    [sessionProjections.default],
    [sessionStore.SessionStore],
    [systemPrompt.default, { includeHarnessIdentity: false, includeRuntimeContext: true }],
    [tools.ToolsService],
    [nativeTools],
    [llm.LlmRuntime],
    [meter.TokenMeter],
    [compact.BasicCompactionEngine],
    [agent.AgentRegistry],
    [agentLoop.AgentLoop],
  ]) await ctx.plugin(plugin, config)

  unregisterAdapter = ctx.llm.registerAdapter(['fixture'], new EchoAdapter())
  ctx.tools.register({
    name: 'fixture_echo', host: 'independent', description: 'Return a synthetic tool result.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() { return 'TOOL_RESULT_' + ++toolRuns },
  })
  ctx.systemPrompt.section({ name: 'fixture:persona', order: 0, text: 'PERSONA_PREFIX' })
  ctx.systemPrompt.context({ name: 'fixture:other', order: 12, text: () => 'OTHER_CONTEXT_' + contextVersion })
  brain = createBrain({
    dataRoot,
    chatFetch: blocked('chat'),
    embedLoad: blocked('embeddings'),
  })
  assert.equal(brain.config.modelEnabled, false)
  assert.equal(brain.config.embedMode, 'off')

  const realReceive = brain.receive.bind(brain)
  brain.receive = (input) => {
    const task = realReceive(input)
    receives.push({ input, task })
    return task
  }
  const noteReply = brain.noteReply.bind(brain)
  brain.noteReply = (text, options) => {
    replies.push(options)
    return noteReply(text, options)
  }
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
    const start = receives.length, previous = calls.length
    handle.agent.followup(message)
    await handle.agent.whenIdle()
    assert.ok(calls.length > previous, 'expected a new model request')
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

  // A real, structured pre-upgrade snapshot shares its frame with a different plugin.
  const old = ctx.systemPrompt.context({ name: SECTION_NAME, order: 950, text: '【鲢汐此刻】OLD_REFERENCE' })
  const quoted = '用户引用【鲢汐此刻】这几个字应该原样保留。'
  await send(web, quoted)
  const previous = snapshots(calls.at(-1)).at(-1)
  assert.match(textOf(previous), /OLD_REFERENCE/)
  assert.match(textOf(previous), /OTHER_CONTEXT_0/)
  const before = JSON.stringify(previous)
  await old()
  const section = createSection({ cognition: brain.cognition })
  const unregisterSection = section.register(ctx)
  const sense = brain.senseState.bind(brain), readings = []
  brain.senseState = windowId => {
    const value = sense(windowId)
    readings.push({ windowId, value, sibling: sense(qq.agent.session.id) })
    return value
  }
  const unregisterState = registerSelfState(ctx, brain)
  assert.equal(typeof unregisterState, 'function')
  const unregisterJot = registerJot(ctx,brain)
  assert.equal(typeof unregisterJot,'function')
  nerve = createNerve({ ctx, brain, route: { routeIncoming, detectBedtime, pickOutgoing }, section })
  nerve.start()

  const stableId = 'fixture:web:event-1'
  const first = '今天特别开心，我生日是四月二日。WEB_ONLY_Z8'
  const webFirst = await send(web, first, { id: stableId })
  const webRedelivery = await send(web, first, { id: stableId })
  const webSecond = await send(web, '我好难过，之前说过我的生日是哪天？')
  assert.equal(webFirst.context, '')
  assert.match(webSecond.context, /\[User\b[^\]]*\] .*四月二日。WEB_ONLY_Z8/)
  assert.doesNotMatch(webSecond.context, /我好难过/)
  assert.doesNotMatch(webSecond.context, /【鲢汐参考】|【鲢汐此刻】/)
  assert.equal(webRedelivery.experienceRevision, webFirst.experienceRevision, 'same ID must not commit twice')
  assert.ok(webRedelivery.receiveDelta === 0 || webRedelivery.receiveResults[0]?.duplicate === true)
  assert.equal(webFirst.receiveDelta, 1)
  assert.equal(webSecond.receiveDelta, 1)

  brain.config.workModeEnabled = true
  const work = await send(web, 'WEB_WORK_R4')
  assert.equal(work.context, '', 'work mode alone must not produce a reference')
  brain.config.workModeEnabled = false

  const qqFirst = await send(qq,
    '[09:30] <user_message qq="123" nickname="A" mid="qq-fixture-1">\n我的生日是九月六日。QQ_ONLY_T2\n</user_message>',
    { kind: 'plugin:dsh-onebot' })
  const qqNoId = await send(qq,
    '[09:31] <user_message qq="123" nickname="A">\n请问我的生日是哪天？QQ_NO_ID_V3\n</user_message>',
    { kind: 'plugin:dsh-onebot' })
  assert.equal(qqFirst.context, '')
  assert.match(qqNoId.context, /\[User\b[^\]]*\] .*九月六日。QQ_ONLY_T2/)
  assert.doesNotMatch(qqNoId.context, /QQ_NO_ID_V3|WEB_ONLY_Z8|四月二日/)

  assert.equal(calls.length, 7)
  assert.equal(receives.length, 5, 'same-ID redelivery must not reach brain twice')
  let maxRefs = 0
  const rounds = 100, baseline = calls.length
  const session = web.agent.session
  const firstRound = session.surface.nodes.length
  function checkFact(call) {
    const reference = contextOf(call)
    assert.match(reference, /Memory\n\[/)
    assert.match(reference, /\[User\b[^\]]*\] "今天特别开心，我生日是四月二日。WEB_ONLY_Z8"/)
    assert.doesNotMatch(reference, autoState)
  }
  brain.config.workModeEnabled = true
  for (let i = 1; i <= rounds; i++) {
    const start = calls.length, replyStart = replies.length
    contextVersion = i
    remaining = i % 10 === 0 ? 2 : 0
    const steps = remaining + 1
    const result = await send(web, '我好难过，之前说过我的生日是哪天？')
    assert.equal(calls.length - start, steps)
    const observations = replies.slice(replyStart)
    assert.deepEqual(observations.map(r => r.intermediate), steps === 1 ? [false] : [true, false])
    assert.ok(observations.every(r => r.windowId === session.id && r.excludeId === result.receiveResults[0].memoryId))
    for (const [n, call] of calls.slice(start).entries()) {
      assert.ok(Object.isFrozen(call.messages) && call.messages.every(m => Object.isFrozen(m)))
      assert.equal(call.messages[0].role, 'system')
      assert.ok(textOf(call.messages[0]).startsWith('PERSONA_PREFIX'))
      const rules = call.messages.filter(m => m.role === 'system').map(textOf).join('\n')
      assert.equal(rules.split(brain.cognition.briefRules).length, 2)
      assert.equal(call.messages.filter(m => textOf(m) === quoted).length, 1)
      assert.ok(call.messages.some(m => m.role === 'user' && textOf(m) === first))
      assert.ok(snapshots(call).some(m => textOf(m).includes('OTHER_CONTEXT_0')))
      assert.ok(textOf(snapshots(call).at(-1)).includes('OTHER_CONTEXT_' + i))
      checkFact(call)
      const count = call.messages.filter(isBrief).length
      maxRefs = Math.max(maxRefs, count)
      if (requestOnly) {
        assert.equal(count, 1)
        assert.equal(references(call).length, 1)
        assert.equal(call.messages.at(-1), references(call)[0])
        assert.ok(!JSON.stringify(call.messages).includes('OLD_REFERENCE'))
        assert.ok(snapshots(call).every(m => !m.source.sections?.some(s => s.name === SECTION_NAME)))
      } else assert.equal(references(call).length, 0)
      if (n) {
        const tool = call.messages.findLast(m => m.role === 'tool')
        assert.match(textOf(tool), /^TOOL_RESULT_/)
        const previous = call.messages[call.messages.indexOf(tool) - 1]
        assert.equal(previous.role, 'assistant')
        assert.equal(previous.content.find(part => part.type === 'tool-call')?.id, tool.toolCallId)
      }
    }
  }
  assert.equal(toolRuns, 20)
  const loopRequests = calls.length - baseline
  const surface = session.deriveMessages()
  assert.equal(JSON.stringify(surface.find(m => m.id === previous.id)), before, 'old history must not be edited')
  if (requestOnly) {
    assert.ok(!session.snapshotEvents().some(e => e.type === 'user/message' && isBrief(e.data)), 'no reference in Session events')
    assert.ok(!surface.some(isBrief), 'no reference in compaction input')
  } else assert.ok(maxRefs >= rounds, 'ordinary DSH retains changed snapshots')

  // Exercise actual DSH compaction on only the newly generated turns, not pre-upgrade history.
  const span = session.surface.nodes.slice(firstRound)
  const compactAt = calls.length
  const stopCompact = ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    await ctx.compaction.compactRegion(span[0], span.at(-1), agent, signal)
    return next()
  })
  await send(web, '请继续整合刚才的结果。')
  await stopCompact()
  assert.equal(calls.length - compactAt, 2)
  const summary = calls[compactAt]
  assert.equal(summary.purpose, 'compaction')
  assert.equal(references(summary).length, 1, 'only the summarizer instruction is request-only')
  assert.equal(summary.messages.some(isBrief), !requestOnly)
  assert.ok(summary.messages.some(m => m.role === 'tool'))
  assert.ok(session.deriveMessages().some(m => m.source?.kind === 'compact-checkpoint'))

  // Retry once inside one step. The new snapshot must not replay the human input twice.
  const onError = ctx.on('agent/request-error', ({ failure }, next) => {
    if (failure.message !== 'synthetic retry') return next()
    contextVersion++
    return { kind:'retry' }
  })
  const start = calls.length
  failOnce = true
  const retryQuestion = '请查查我的生日是哪天？RETRY_ONCE'
  const retry = await send(web, retryQuestion)
  assert.equal(retry.receiveDelta, 1)
  assert.equal(calls.length - start, 2)
  for (const [i, call] of calls.slice(start).entries()) {
    assert.equal(call.messages.filter(m => textOf(m) === retryQuestion).length, 1)
    assert.equal(references(call).length, requestOnly ? 1 : 0)
    checkFact(call)
    assert.ok(textOf(snapshots(call).at(-1)).includes('OTHER_CONTEXT_' + (rounds + i)))
  }
  await onError()

  // The marker exists only in the cold store. Neither the human text nor EchoAdapter
  // repeats it, so any later occurrence would be replay of the private reference.
  const archived = await ctx.agents.create({
    sessionId: 'web:cold-fixture', agentOptions: { provider:'fixture', model:'echo' },
  })
  handles.push(archived)
  brain.config.workModeEnabled = false
  const cold = archived.agent.session, windowId = cold.id
  const marker = '春椿照雪K924Q', lookup = '翻档案：桂花渡的暗号'
  const contains = value => JSON.stringify(value).includes(marker)
  const oldFact = brain.memory.add({
    session:windowId, createdAt:Date.now() - 52 * 86400_000, tags:['origin:user', 'record:speech'],
    content:'[' + windowId + '] 桂花渡的暗号是' + marker + '。',
  })
  assert.ok(brain.memory.silence(oldFact.id, 'consolidated'))
  assert.equal(brain.memory.archiveDue().moved, 1)
  assert.ok(brain.memory.get(oldFact.id).archived)
  // Explicit access on the engine's own interface works in either installation.
  await brain.cognition.prime(lookup, { windowId })
  assert.ok(contains(brain.cognition.renderBrief({ windowId, message:lookup })))
  brain.cognition.forgetEvidence(windowId)
  const expected = []
  const dialogue = () => cold.snapshotEvents().filter(e =>
    (e.type === 'user/message' && e.data.source.kind === 'user') || e.type === 'assistant/message')
    .map(e => textOf(e.type === 'user/message' ? e.data : e.data.message))
  async function archiveTurn(text) {
    contextVersion++
    const result = await send(archived, text)
    expected.push(text, 'offline fixture reply ' + calls.length)
    assert.deepEqual(dialogue(), expected)
    assert.equal(contains(cold.snapshotEvents()), false)
    assert.equal(contains(cold.deriveMessages()), false)
    assert.ok(!section.said.has(windowId))
    const input = { windowId, message:text, excludeId:result.receiveResults[0].memoryId }
    assert.equal(contains(brain.cognition.renderBrief(input)), false, 'turn-end must release any 30s reference cache')
    return calls.at(-1)
  }
  const plain = await archiveTurn('桂花渡的暗号是什么？')
  assert.equal(contains(plain.messages), false)
  const explicit = await archiveTurn(lookup)
  assert.equal(explicit.messages.filter(contains).length, requestOnly ? 1 : 0)
  assert.equal(contains(snapshots(explicit)), false)
  if (requestOnly) assert.match(contextOf(explicit), /\[Archive User\b[^\]]*\] "桂花渡的暗号是春椿照雪K924Q。"/)
  const daily = await archiveTurn('今天天气不错，晚些去散步。')
  assert.equal(contains(daily.messages), false)
  assert.equal(contains(snapshots(daily)), false)
  const retained = cold.snapshotEvents()
  const range = cold.surface.nodes.slice(1)
  const startSummary = calls.length
  const done = ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
    await ctx.compaction.compactRegion(range[0], range.at(-1), agent, signal)
    return next()
  })
  const after = await archiveTurn('继续聊接下来的安排。')
  await done()
  const coldSummary = calls[startSummary]
  assert.equal(coldSummary.purpose, 'compaction')
  assert.equal(contains(coldSummary.messages), false)
  assert.equal(contains(after.messages), false)
  assert.ok(after.messages.some(m => m.source?.kind === 'compact-checkpoint'))
  for (const text of expected.slice(0, -2)) assert.ok(coldSummary.messages.some(m => textOf(m) === text))
  assert.deepEqual(cold.snapshotEvents().slice(0,retained.length), retained)
  assert.ok(brain.memory.get(oldFact.id).archived)

  // The adapter requests one actual native tool. Unlike a dynamic reference,
  // the returned reading is ordinary tool history and should remain paired.
  const stateHandle = await ctx.agents.create({
    sessionId: 'web:state-fixture', agentOptions: { provider:'fixture', model:'echo' },
  })
  handles.push(stateHandle)
  const stateSession = stateHandle.agent.session
  const stateStart = calls.length
  await send(stateHandle, '春桥环岛的风筝编号是 LOCAL_HUSH_R6。')
  assert.equal(readings.length, 0, 'no implicit reads during ordinary turns, retry or compaction')
  assert.equal(sense(stateSession.id), '', 'authorization ends with the human turn')
  const askAt = calls.length
  await send(stateHandle, stateQuestion)
  assert.equal(calls.length - askAt, 2, 'one model tool call followed by a final response')
  const [ask, answer] = calls.slice(askAt)
  const declarations = ask.tools.filter(t => t.name === 'lianxi_state')
  assert.equal(declarations.length, 1)
  assert.deepEqual(declarations[0].parameters, { type:'object', properties:{}, additionalProperties:false })
  const requested = answer.messages.filter(m => m.role === 'assistant')
    .flatMap(m => m.content.filter(p => p.type === 'tool-call' && p.name === 'lianxi_state'))
  assert.equal(requested.length, 1)
  assert.deepEqual(JSON.parse(requested[0].arguments), {})
  const results = messages => messages.filter(m => m.role === 'tool' && m.toolCallId === requested[0].id)
  assert.equal(results(answer.messages).length, 1)
  const reading = textOf(results(answer.messages)[0])
  assert.match(reading, /^mood=(bright|low|steady), feeling=[a-z]+(?:\+[a-z]+)?, energy=(low|normal|high), (awake|sleepy|asleep)$/)
  assert.doesNotMatch(reading, /LOCAL_HUSH|WEB_ONLY|QQ_ONLY|春桥|鲢汐|fixture/)
  assert.deepEqual(readings, [{ windowId:stateSession.id, value:reading, sibling:'' }])
  assert.equal(sense(stateSession.id), '', 'a completed tool turn must not keep read access')

  const smallTalk = ['你好','早安','谢谢你','好的','嗯','继续']
  const emotions = new Set()
  for (const [i, text] of smallTalk.entries()) {
    brain.config.workModeEnabled = i % 2 === 0
    brain.feel(i % 2 ? { 悲:.7 } : { 喜:.7 })
    emotions.add(JSON.stringify(brain.emotion.snapshot().dims))
    contextVersion++
    const beforeTurn = calls.length
    await send(stateHandle, text)
    assert.equal(calls.length - beforeTurn, 1)
    const call = calls.at(-1)
    assert.ok(textOf(snapshots(call).at(-1)).includes('OTHER_CONTEXT_' + contextVersion))
    assert.deepEqual(results(call.messages).map(textOf), [reading], 'retain one old result without replaying the tool')
  }
  assert.ok(emotions.size > 1, 'the synthetic emotional state actually changed')
  const stateCalls = calls.slice(stateStart)
  for (const call of stateCalls) {
    assert.deepEqual(call.tools.filter(t => t.name === 'lianxi_state'), declarations)
    assert.equal(references(call).length, 0)
    assert.ok(snapshots(call).every(m => !m.source.sections?.some(s => s.name === SECTION_NAME)))
    for (const message of call.messages) if (message.role !== 'tool') assert.doesNotMatch(textOf(message), autoState)
  }
  assert.deepEqual(results(stateSession.deriveMessages()).map(textOf), [reading])
  await send(qq, '[09:32] <user_message qq="123" nickname="A" mid="qq-fixture-2">\n你好\n</user_message>', { kind:'plugin:dsh-onebot' })
  assert.equal(results(calls.at(-1).messages).length, 0)
  assert.doesNotMatch(JSON.stringify(calls.at(-1).messages), /LOCAL_HUSH|mood=|feeling=|energy=/)
  assert.equal(readings.length, 1)
  const jot = await verifyJot({send, qq, archived, lookup})
  assert.deepEqual(network, {chat:0, embeddings:0, fetch:0})
  await unregisterJot()
  await unregisterState()
  await unregisterSection()
  console.log(JSON.stringify({
    ok: true,
    dshVersion: dshPackage.version,
    sessionPersistence: 'disabled; sessions and session data stay in memory',
    model: 'in-process EchoAdapter; no external provider',
    modelRequests: calls.length,
    brainReceives: receives.length,
    requestOnly, rounds, toolRuns, loopRequests, maxRefs,
    surfaceRefs: surface.filter(isBrief).length,
    summaryRefs: summary.messages.filter(isBrief).length,
    intermediateReplies: replies.filter(r => r.intermediate).length,
    jot, network,
    state: {
      toolReads: readings.length, ordinaryTurns: smallTalk.length,
      automaticReferences: stateCalls.flatMap(call => call.messages).filter(isBrief).length,
      retainedToolResults: results(stateSession.deriveMessages()).length,
    },
    archive: {
      explicit: contains(explicit.messages), nextTurn: contains(daily.messages),
      log: contains(cold.snapshotEvents()), summary: contains(coldSummary.messages),
      postCompaction: contains(after.messages), originalDialogueMessages: expected.length,
    },
    scenarios: ['old snapshot with sibling', 'stable-ID redelivery', 'work mode', 'OneBot mid and no-mid', 'web/QQ isolation', 'native tool pairs', 'compaction', 'retry', 'local notes and drafts', 'private pages', 'reject direct image generation'],
  }, null, 2))
} finally {
  globalThis.fetch = originalFetch
  nerve?.stop()
  for (const handle of handles.reverse()) await handle.dispose().catch(() => {})
  unregisterAdapter?.()
  try { brain?.store?.close() } catch {}
  await rm(dataRoot, { recursive: true, force: true })
}
