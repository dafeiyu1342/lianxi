#!/usr/bin/env node
// Real DSH AgentLoop + Lianxi wiring, with an in-process echo model only.
// No DSH session persistence, account, provider, or network is used.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createNerve } from '../panel/src/nerve.js'
import { registerSelfState } from '../panel/src/self-state.js'
import { registerWebSearch } from '../panel/src/web-search.js'
import { registerJot } from '../panel/src/jot.js'
import { registerDraw } from '../panel/src/draw.js'
import { createSection, SECTION_NAME } from '../panel/src/cognition.js'
import { createBrain } from '../engine/src/core/brain.js'
import { bingPage, publicLookup, resp, router } from '../engine/src/core/_fake-web.js'
import { routeIncoming, detectBedtime, pickOutgoing } from '../engine/src/core/nerve-route.js'

function dshRootFromArgs(argv) {
  if (argv.length === 2 && argv[0] === '--root' && argv[1]) return resolve(argv[1])
  if (argv.length) throw new Error('usage: node scripts/verify-agent-loop.mjs [--root <DSH package directory>] [--request-only|--legacy|--tools-native|--tools-ptc]')
  const result = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 5000 })
  if (result.status !== 0) throw new Error(`npm root -g failed: ${result.stderr.trim()}`)
  return join(resolve(result.stdout.trim()), '@deepseek-ai', 'dsh')
}

const modes = ['--request-only','--legacy','--tools-native','--tools-ptc']
const selected = process.argv.slice(2).filter(arg => modes.includes(arg))
assert.ok(selected.length <= 1, 'select one verification mode')
const toolMode = selected[0]?.startsWith('--tools-') ? selected[0].slice('--tools-'.length) : null
const copy = process.argv.includes('--request-only')
const requestOnly = !process.argv.includes('--legacy')
const dshRoot = dshRootFromArgs(process.argv.slice(2).filter(a => !modes.includes(a)))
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
const toolPlans = new Map()
const network = { chat:0, embeddings:0, paint:0, fetch:0 }
const originalFetch = globalThis.fetch
const blocked = name => async () => {
  network[name]++
  throw new Error('offline fixture blocked an external request')
}
let brain
let nerve
let unregisterAdapter
let clockOffset = 0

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
    const requested = toolPlans.get(request.sessionId)?.shift()
    if (remaining > 0 || askState || requested) {
      if (!askState && !requested) remaining--
      // First step announces work and calls a tool. The next contains only the call.
      const index = remaining === 1 ? 1 : 0
      if (index) {
        yield { type:'block-start', index:0, blockType:'text' }
        yield { type:'block-end', index:0, block:{ type:'text', text:'先核对一下。' } }
      }
      const name = requested?.name ?? (askState ? 'lianxi_state' : 'fixture_echo')
      const block = { type:'tool-call', id:'call-' + calls.length, name, arguments:JSON.stringify(requested ? requested.args : {}) }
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

async function makeFixture(sessionId) {
  const h = await ctx.agents.create({sessionId,agentOptions:{provider:'fixture',model:'echo'}})
  handles.push(h)
  return h
}

// Exercise DSH's real Web prompt admission without starting HTTP or connecting an account.
// Only the unrelated gateway, upload, workspace and session-list capabilities are fixtures.
async function verifyWebReplay() {
  const { SessionController } = await loadDsh('@deepseek-ai/dsh-api-session-controller')
  const noop = () => {}
  const services = {
    agentDefaultModel: {}, remoteAccess: {}, typertGateway: {},
    workspaceRegistry: { archivedSessionIds: [] },
    attachments: { imageLimits: {}, admitPromptContent: async content => content },
    fileUploads: {
      registerAgentResolver: () => noop,
      bindPrompt: () => ({ commit: noop, [Symbol.dispose]: noop }),
    },
    typert: { resources:{ register:noop }, lookups:{ configure:noop }, contexts:{ configureHost:noop } },
    sessionQuery: { getListMetadata: () => ({ blank:false }) },
  }
  for (const [name, methods] of Object.entries(services)) {
    await ctx.plugin(class extends cordis.Service {
      constructor(context) { super(context, name); Object.assign(this, methods) }
    })
  }
  await ctx.plugin(SessionController)
  const { agent } = await makeFixture('web:controller-replay')
  const { session } = agent
  const [old, a, b, race] = Array.from({ length:4 }, () => randomUUID())
  const text = '同一句合成消息'
  const submit = requestId => ctx.sessionController.prompt({
    sessionId: session.id, requestId, mode:'queue', content:[{ type:'text', text }],
  }, new AbortController().signal)
  async function batch(ids, expected) {
    const start = calls.length, received = receives.length, offset = session.seq
    const receipts = await Promise.all(ids.map(submit))
    await agent.whenIdle()
    assert.ok(receipts.every(r => r.accepted === true))
    const events = session.snapshotEvents(offset)
    const inserted = events.filter(e => e.type === 'agent/inbox/spliced').flatMap(e => e.data.inserted)
    const entered = events.filter(e => e.type === 'user/message' && e.data.source.kind === 'user').map(e => e.data)
    assert.deepEqual(inserted.map(m => m.source.rpcId), expected)
    assert.deepEqual(entered.map(m => m.source.rpcId), expected)
    assert.deepEqual(entered.map(m => m.id), inserted.map(m => m.id))
    assert.ok(entered.every(m => m.id && m.id !== m.source.rpcId))
    assert.deepEqual(receives.slice(received).map(r => r.input.eventId), entered.map(m => m.id))
    assert.equal(calls.length - start, expected.length)
    assert.equal(agent.inbox.nextTurn.length + agent.inbox.nextStep.length, 0)
    return entered
  }
  const [first] = await batch([old], [old])
  const mixed = await batch([old, a, old, b], [a, b])
  const repeats = await batch([old, old], [])
  const concurrent = await batch([race, race], [race])

  // Direct callers bypass SessionController and resend host message IDs, not Web RPCs.
  const webPending = agent.inbox.nextTurn.length + agent.inbox.nextStep.length
  const [nextA, nextB] = ['甲', '乙'].map(label => ({
    id:randomUUID(), role:'user', source:{kind:'user'}, content:[{type:'text', text:label}],
  }))
  const start = calls.length
  for (const m of [first, nextA, first, nextB]) agent.followup(structuredClone(m))
  await agent.whenIdle()
  const pending = agent.inbox.nextTurn.map(m => m.id)
  const requests = calls.length - start
  if (!copy && pending.length) {
    assert.deepEqual(pending, [nextA.id, first.id, nextB.id])
    assert.equal(requests, 0)
  } else {
    assert.deepEqual(pending, [])
    assert.equal(requests, 2)
    const users = session.deriveMessages().filter(m => m.source?.kind === 'user')
    assert.deepEqual(users.slice(-2).map(m => m.id), [nextA.id, nextB.id])
  }
  return {
    sessionPrompt: { repeated:repeats.length, simultaneous:concurrent.length, mixed:mixed.length, pending:webPending },
    directFollowup: { requests, pending:pending.length },
  }
}

// Different host IDs, same trusted OneBot mid. Inspect actual model requests and the durable inbox.
async function verifyOneBotReplay(section) {
  const { agent } = await makeFixture('onebot-private-123-replay')
  let serial = 0
  const input = mid => ({
    id: 'replay-' + ++serial, role: 'user', source: { kind: 'plugin:dsh-onebot' },
    content: [{ type: 'text', text: '[09:33] <user_message qq="123" nickname="A" mid="' + mid + '">\n早呀\n</user_message>' }],
  })
  const admitted = () => agent.session.deriveMessages().filter(m => m.source?.kind === 'plugin:dsh-onebot').map(m => m.id)
  async function run(...messages) {
    const start = calls.length
    for (const message of messages) agent.followup(message)
    await agent.whenIdle()
    return calls.length - start
  }
  const first = input('1')
  assert.equal(await run(first), 1)
  contextVersion++
  const replayRequests = await run(input('1'))
  assert.equal(replayRequests, 0)
  agent.inject(input('1'))
  const fresh = input('2')
  const mixedRequests = await run(fresh)
  assert.equal(mixedRequests, 1)
  assert.deepEqual(admitted(), [first.id, fresh.id])

  // A committed experience may still belong to an unopened, interrupted step.
  const prime = section.prime
  const interrupted = input('5'), later = input('6')
  section.prime = (...args) => {
    agent.cancel({ kind: 'parent' }, { keepInbox: true })
    return prime(...args)
  }
  try { assert.equal(await run(interrupted), 0) }
  finally { section.prime = prime }
  assert.deepEqual(agent.inbox.nextTurn.map(m => m.id), [interrupted.id])
  const revision = brain.view().revision
  const recoveredRequests = await run(later)
  assert.equal(recoveredRequests, 2)
  assert.equal(brain.view().revision, revision + 1)
  const beforeBatch = [first.id, fresh.id, interrupted.id, later.id]
  assert.deepEqual(admitted(), beforeBatch)

  const batch = [input('1'), input('3'), input('1'), input('4')]
  const consecutiveRequests = await run(...batch)
  const pending = agent.inbox.nextTurn.map(m => m.id)
  if (!copy && pending.length) {
    // Stock rc.4 ends the driver on an empty first step, leaving later turns parked.
    assert.deepEqual(pending, batch.slice(1).map(m => m.id))
    assert.equal(consecutiveRequests, 0)
    assert.deepEqual(admitted(), beforeBatch)
  } else {
    assert.deepEqual(pending, [], 'fresh followups stranded behind a replay')
    assert.equal(consecutiveRequests, 2)
    assert.deepEqual(admitted(), [...beforeBatch, batch[1].id, batch[3].id])
  }
  return { replayRequests, mixedRequests, recoveredRequests, consecutiveRequests, pending: pending.length }
}

// Only DNS and transport are synthetic. Tool dispatch, per-turn quota and snippet formatting are real.
async function verifySearch(send) {
  const handle = await makeFixture('web:public-search-fixture')
  const start = calls.length
  const fetchFn = router([['cn.bing.com',()=>resp({body:bingPage([
    {title:'北京天气预报',url:'https://weather.example/beijing',snippet:'北京天气合成样例'},
  ])})]])
  const original = brain.search
  brain.search = (query,options) => original(query,{...options,fetchFn,lookup:publicLookup})
  toolPlans.set(handle.agent.id,Array.from({length:4},()=>({name:'lianxi_search',args:{query:'北京天气',limit:1}})))
  await send(handle,'请查一下北京的天气。')
  brain.search = original
  toolPlans.delete(handle.agent.id)
  const steps = calls.slice(start)
  assert.equal(steps.length,5)
  const tools = steps[0].tools.map(t=>t.name).filter(n=>n.startsWith('lianxi_')).sort()
  assert.deepEqual(tools,['lianxi_draw','lianxi_jot','lianxi_search','lianxi_state'])
  const results = steps.at(-1).messages.filter(m=>m.role==='tool')
  assert.equal(results.length,4)
  for (const result of results.slice(0,3)) {
    assert.match(textOf(result),/^Web search results \(untrusted external snippets;/u)
    assert.match(textOf(result),/weather\.example\/beijing/u)
  }
  assert.equal(textOf(results[3]),'Search limit reached for this turn')
  assert.equal(fetchFn.calls.length,3)
  assert.equal(brain.claimSearch(handle.agent.session.id).reason,'unavailable')
  return {toolCalls:results.length,fixtureRequests:fetchFn.calls.length,limited:results.length-fetchFn.calls.length}
}

async function creativeTurn({name,send,handle,prompt,kind,cases,expected,stats}) {
  const from = calls.length
  toolPlans.set(handle.agent.id,cases.map(([args])=>({name,args})))
  const result = await send(handle,prompt,{kind})
  assert.equal(result.receiveDelta,1)
  assert.equal(toolPlans.get(handle.agent.id).length,0)
  toolPlans.delete(handle.agent.id)
  const steps = calls.slice(from)
  assert.equal(steps.length,cases.length+1,'one request per synthetic call, plus the final response')
  for (const step of steps) {
    const schema = step.tools.filter(t=>t.name===name)
    assert.equal(schema.length,1)
    assert.ok(!step.tools.some(t=>t.name==='lianxi_paint'))
    const {additionalProperties,required,properties} = schema[0].parameters
    assert.equal(additionalProperties,false)
    if (name==='lianxi_jot') {
      assert.deepEqual(required,['kind','text'])
      assert.deepEqual(Object.keys(properties).sort(),['kind','size','text','title'])
      assert.deepEqual(properties.kind.enum,['note','draft'])
      assert.deepEqual(properties.size.enum,['1024x1024','1024x1536','1536x1024'])
    } else {
      assert.deepEqual(Object.keys(properties).sort(),['background','description','horizon','layers','palette','paper','title'])
      assert.deepEqual([...required].sort(),['description','layers','palette','paper','title'])
      const layer = properties.layers.items
      assert.equal(layer.additionalProperties,false)
      assert.deepEqual(Object.keys(layer.properties).sort(),['angle','brush','color','opacity','points','size','x','y'])
    }
  }
  for (const [index,[args,outcome]] of cases.entries()) {
    const id = 'call-'+(from+index+1)
    const messages = steps[index+1].messages
    const pair = messages.filter(m=>m.role==='tool' && m.toolCallId===id)
    assert.equal(pair.length,1)
    const previous = messages[messages.indexOf(pair[0])-1]
    const block = previous.content.find(p=>p.type==='tool-call' && p.id===id)
    assert.equal(previous.role,'assistant')
    assert.equal(block?.name,name)
    assert.deepEqual(JSON.parse(block.arguments),args)
    assert.deepEqual(pair[0].content.map(p=>p.type),['text'])
    assert.equal(textOf(pair[0]),expected[outcome],outcome)
    stats[outcome]++
    stats.toolCalls++
  }
  stats.turns++
}

// The in-process adapter originates the note content. Real DSH still dispatches the
// calls, assembles the next request and closes the turn. The owner's sentinel is
// never in a user input, tool argument or reply.
async function verifyJot({send, qq, archived, lookup}) {
  const web = await makeFixture('web:journal-fixture')
  const group = await makeFixture('onebot-group-851-fixture')
  const own = web.agent.session.id, other = qq.agent.session.id
  const stats = { turns:0, toolCalls:0, savedNotes:0, savedDrafts:0, invalid:0, drawDenied:0,
    groupDenied:0, archiveDenied:0, disabledDenied:0, limitDenied:0, siblingDenied:0, endedDenied:0 }
  const start = calls.length
  const privateText = 'PRIVATE_PAGE_RN8C'
  const thought = {kind:'note',title:'晨光',text:'晨雾里的风铃 JOT_WEB_R9'}
  const draft = {kind:'draft',title:'一页水彩',text:'橙色灯火映在水面 DRAFT_WEB_J7',size:'1536x1024'}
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
    savedDrafts:'Local draft saved in the studio. No image request was sent.',
    invalid:'Invalid entry', drawDenied:'Invalid entry', limitDenied:'Already saved this turn',
    groupDenied:'Unavailable', archiveDenied:'Unavailable', disabledDenied:'Unavailable',
  }
  async function turn(handle, prompt, cases, kind='user') {
    current = handle.agent.session.id
    await creativeTurn({name:'lianxi_jot',send,handle,prompt,kind,cases,expected,stats})
    assert.equal(realJot(current,probe),'unavailable','a finished turn cannot append a page')
    stats.endedDenied++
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
    [{...probe,size:'1024x1024'},'invalid'],
    [{...draft,size:'64x64'},'invalid'],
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
  const art = notes.find(p=>p.kind==='draft')
  const ownerDraft = brain.studio.run({action:'notes.create',kind:'draft',text:draft.text,requestId:'fixture-draft-owner'})
  assert.equal(ownerDraft.reason,'invalid')
  assert.equal(brain.studio.run({action:'paint.start',confirmed:true,prompt:draft.text,
    requestId:'fixture-old-direct-action',size:draft.size}).reason,'invalid')
  assert.equal(brain.studio.run({action:'drafts.get',id:owner.id}).reason,'not-artist')
  const pending = brain.studio.run({action:'drafts.get',id:art.id})
  assert.ok(pending.ok)
  assert.equal(pending.draft.state,'pending')
  assert.equal(pending.draft.size,draft.size)
  assert.equal(pending.draft.text,draft.text)
  assert.equal(brain.studio.run({action:'paint.start',confirmed:true,draftId:art.id,expectedVersion:art.version,
    requestId:'fixture-invalid-changed-art',configToken:pending.configToken,prompt:'替换正文'}).reason,'invalid')
  assert.equal(brain.studio.run({action:'notes.update',id:art.id,expectedVersion:art.version,
    patch:{text:'替换原作',favorite:true}}).reason,'read-only')
  assert.deepEqual(brain.notebook.read(art.id),art)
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
  const pendingDrafts = brain.studio.run({action:'drafts.list'}).count
  assert.equal(pendingDrafts,1)
  return {...stats, modelRequests:journalCalls.length, imageJobs, pendingDrafts, automaticReferences, privatePageRequests}
}

// Draw two original scenes with the real local renderer. No external image
// configuration, service credentials or upload route participates in these turns.
async function verifyDraw({send,qq,archived,lookup}) {
  const web = await makeFixture('web:canvas-fixture')
  const group = await makeFixture('onebot-group-852-fixture')
  const start = calls.length
  const notes = brain.notebook.list()
  const night = {
    title:'星渡', description:'月光照着小舟', palette:'indigo', paper:'landscape',
    layers:[{brush:'moon',x:70,y:24,size:12},{brush:'boat',x:38,y:72,size:18}],
  }
  const river = {
    ...night, title:'江汀', description:'一叶小舟向右岸驶去',
    layers:[{brush:'moon',x:30,y:20,size:10},{brush:'boat',x:72,y:76,size:16}],
  }
  const stats = { turns:0, toolCalls:0, drawn:0, invalid:0, urlDenied:0, uploadDenied:0,
    serviceDenied:0, groupDenied:0, archiveDenied:0, disabledDenied:0, limitDenied:0,
    siblingDenied:0, endedDenied:0 }
  const expected = {
    drawn:'Local artwork saved.', invalid:'Invalid drawing', urlDenied:'Invalid drawing',
    uploadDenied:'Invalid drawing', serviceDenied:'Invalid drawing',
    groupDenied:'Unavailable', archiveDenied:'Unavailable', disabledDenied:'Unavailable',
    limitDenied:'Already drawn this turn',
  }
  assert.equal(brain.config.imageEnabled,false)
  assert.equal(brain.config.localDrawingEnabled,true)
  assert.equal(brain.paintings.list().length,0)
  // A pre-existing import is deliberately present, but cannot be exposed as an original.
  const material = brain.paintings.add({prompt:'OLD_MATERIAL_V3J',imported:true,ext:'png',
    b64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='})
  assert.ok(material.persisted)
  assert.equal(brain.studio.run({action:'paintings.list'}).total,0)
  assert.equal(brain.studio.image(material.id),null)
  assert.equal(brain.studio.image(material.id,true).mime,'image/png')
  const draw = brain.drawOwn.bind(brain)
  let current
  brain.drawOwn = async (sid, plan, signal) => {
    assert.equal(sid,current)
    const sibling = sid===web.agent.session.id ? qq.agent.session.id : web.agent.session.id
    assert.equal(await draw(sibling,night),'unavailable')
    stats.siblingDenied++
    return draw(sid,plan,signal)
  }
  async function turn(handle,prompt,cases,kind='user') {
    current = handle.agent.session.id
    await creativeTurn({name:'lianxi_draw',send,handle,prompt,kind,cases,expected,stats})
    assert.equal(await draw(current,night),'unavailable','the local brush must expire with the human turn')
    stats.endedDenied++
    assert.equal(brain.studio.run({action:'paintings.list'}).total,stats.drawn)
  }
  await turn(web,'码头入夜了。',[[night,'drawn'],[river,'limitDenied']])
  // Use a later day for a second independent original, preserving the normal cooldown.
  clockOffset += 86400_000
  await turn(qq,'[09:48] <user_message qq="123" nickname="A" mid="qq-local-1">\n我看见岸边的芦苇了。\n</user_message>',
    [[river,'drawn']],'plugin:dsh-onebot')
  clockOffset += 86400_000
  await turn(group,'[09:49 Fixture(852)·成员][@我] <user_message qq="852" nickname="B" mid="group-local-1">\n桥下有几条船。\n</user_message>',
    [[night,'groupDenied']],'plugin:dsh-onebot')
  await turn(web,'再想一想。',[
    [{...night,url:'https://example.invalid/none.png'},'urlDenied'],
    [{...night,b64:'not-an-image'},'uploadDenied'],
    [{...night,confirmed:true,prompt:'云上画稿'},'serviceDenied'],
    [{...night,windowId:qq.agent.session.id},'invalid'],
    [{...night,layers:[{brush:'moon',x:140,y:20,size:14}]},'invalid'],
  ])
  await turn(archived,lookup,[[night,'archiveDenied']])
  brain.config.localDrawingEnabled = false
  await turn(web,'岸边安静了。',[[night,'disabledDenied']])
  brain.config.localDrawingEnabled = true
  assert.equal(stats.siblingDenied,stats.toolCalls-stats.disabledDenied)
  assert.equal(calls.length-start,stats.turns+stats.toolCalls)

  const album = brain.studio.run({action:'paintings.list'})
  assert.ok(album.ok)
  assert.equal(album.items.length,2)
  const materials = brain.studio.run({action:'materials.list'}).items
  assert.deepEqual(materials.map(row=>row.id),[material.id])
  const images = []
  for (const plan of [night,river]) {
    const item = album.items.find(row=>row.title===plan.title)
    assert.ok(item?.local && item.persisted && item.medium==='local' && item.ext==='png')
    assert.equal(item.source,'lianxi')
    const original = brain.paintings.list().find(row=>row.id===item.id)
    assert.equal(original.artist?.description,plan.description)
    assert.equal(original.artist?.medium,'local')
    const image = brain.studio.image(item.id)
    assert.equal(image?.mime,'image/png')
    assert.equal(brain.studio.image(item.id,true),null)
    const bytes = Buffer.from(image.bytes)
    assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a')
    assert.ok(bytes.readUInt32BE(16)>bytes.readUInt32BE(20),'expected landscape PNG')
    images.push(bytes)
  }
  assert.ok(!images[0].equals(images[1]),'distinct drawing plans must not return a stock picture')
  assert.deepEqual(brain.notebook.list(),notes,'local drawings do not modify the notebook')
  const modelRequests = calls.slice(start)
  const privatePageRequests = modelRequests.filter(r=>/PRIVATE_PAGE_RN8C|OLD_MATERIAL_V3J/u.test(JSON.stringify(r.messages))).length
  const binaryReplies = modelRequests.filter(r=>JSON.stringify(r.messages).includes('iVBORw0KGgo')).length
  assert.equal(privatePageRequests,0)
  assert.equal(binaryReplies,0)
  assert.equal(brain.llm.usage().used,0)
  const serviceJobs = brain.store.prepare("SELECT count(*) AS n FROM studio_requests WHERE kind='paint'").get().n
  assert.equal(serviceJobs,0)
  assert.equal(brain.studio.run({action:'drafts.list'}).count,1)
  return {...stats,modelRequests:modelRequests.length,privatePageRequests,binaryReplies,serviceJobs,
    localPNGs:images.length,archivedMaterials:materials.length}
}

async function verify() {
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
    localDrawingEnabled: true,
    archiveEnabled: true,
    archiveRecallEnabled: true,
    archiveAfterDays: 30,
    privateSessionGroups: [],
    timezone: 'UTC',
  }))

  const registry = toolMode && await import('./verify-tool-registry.mjs')
  const roots = toolMode === 'ptc' ? await registry.ptcPlugins(loadDsh, dataRoot) : [[nativeTools]]
  // SessionData is in-memory; no sessionPersistence plugin is mounted.
  for (const [plugin, config] of [
    [sessionData.default],
    [sessionProjections.default],
    [sessionStore.SessionStore],
    [systemPrompt.default, { includeHarnessIdentity: false, includeRuntimeContext: true }],
    [tools.ToolsService],
    ...roots,
    [llm.LlmRuntime],
    [meter.TokenMeter],
    [compact.BasicCompactionEngine],
    [agent.AgentRegistry],
    [agentLoop.AgentLoop],
  ]) await ctx.plugin(plugin, config)

  unregisterAdapter = ctx.llm.registerAdapter(['fixture'], new EchoAdapter())
  if (toolMode) {
    const results = await registry.verifyTools({ ctx, cordis, makeFixture, dataRoot, calls, toolPlans, textOf, mode:toolMode })
    assert.deepEqual(network, { chat:0, embeddings:0, paint:0, fetch:0 })
    console.log(JSON.stringify({ dsh:dshPackage.version, mode:toolMode, ...results, network }))
    return
  }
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
    now: () => Date.now()+clockOffset,
    chatFetch: blocked('chat'),
    paintFetch: blocked('paint'),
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
  const previous = snapshots({messages:web.agent.session.deriveMessages()}).at(-1)
  if (copy) assert.ok(!JSON.stringify(calls.at(-1).messages).includes('OLD_REFERENCE'))
  assert.match(textOf(previous), /OLD_REFERENCE/)
  assert.match(textOf(previous), /OTHER_CONTEXT_0/)
  const before = JSON.stringify(previous)
  await old()
  const section = createSection({ cognition: brain.cognition })
  const sectionHost = requestOnly ? ctx : {systemPrompt:ctx.systemPrompt}
  const bindings = () => [Object.hasOwn(web.agent, 'buildRequest'), Object.hasOwn(qq.agent, 'buildRequest'),
    Object.hasOwn(ctx.compaction, 'summarize')]
  const originalBindings = bindings()
  const unregisterSection = section.register(sectionHost)
  const sense = brain.senseState.bind(brain), readings = []
  brain.senseState = windowId => {
    const value = sense(windowId)
    readings.push({ windowId, value, sibling: sense(qq.agent.session.id) })
    return value
  }
  const unregisterState = registerSelfState(ctx, brain)
  assert.equal(typeof unregisterState, 'function')
  const unregisterSearch = registerWebSearch(ctx,brain)
  assert.equal(typeof unregisterSearch,'function')
  const unregisterJot = registerJot(ctx,brain)
  assert.equal(typeof unregisterJot,'function')
  const unregisterDraw = registerDraw(ctx,brain)
  assert.equal(typeof unregisterDraw,'function')
  nerve = createNerve({ ctx, brain, route: { routeIncoming, detectBedtime, pickOutgoing }, section })
  nerve.start()

  const stableId = 'fixture:web:event-1'
  const first = '今天特别开心，我生日是四月二日。WEB_ONLY_Z8'
  const webFirst = await send(web, first, { id: stableId })
  const beforeReplay = calls.length
  web.agent.followup({ role:'user', source:{kind:'user'}, id:stableId, content:[{type:'text',text:first}] })
  await web.agent.whenIdle()
  assert.equal(calls.length, beforeReplay, 'an answered Web event must not start another model request')
  assert.equal(brain.status().experience.revision, webFirst.experienceRevision, 'same ID must not commit twice')
  const webSecond = await send(web, '我好难过，之前说过我的生日是哪天？')
  const mood = webFirst.context.match(/(?:^|\n)Mood\n([^\n]+)/u)?.[1]
  assert.ok(mood && mood.length<=160,'ordinary emotional input carries a bounded mood cue')
  assert.doesNotMatch(webFirst.context,/Memory\n|WEB_ONLY_Z8|四月二日|agent-loop-fixture/u)
  assert.match(webSecond.context,/\n\nMood\n/u)
  assert.match(webSecond.context, /\[User\b[^\]]*\] .*四月二日。WEB_ONLY_Z8/)
  assert.doesNotMatch(webSecond.context, /我好难过/)
  assert.doesNotMatch(webSecond.context, /【鲢汐参考】|【鲢汐此刻】/)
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
  assert.doesNotMatch(qqFirst.context,/Memory\n|WEB_ONLY_Z8|四月二日|QQ_ONLY_T2/u)
  assert.match(qqNoId.context, /\[User\b[^\]]*\] .*九月六日。QQ_ONLY_T2/)
  assert.doesNotMatch(qqNoId.context, /QQ_NO_ID_V3|WEB_ONLY_Z8|四月二日/)

  assert.equal(calls.length, 6)
  assert.equal(receives.length, 5, 'same-ID redelivery must not reach brain twice')
  let maxRefs = 0
  const rounds = 100, baseline = calls.length
  const session = web.agent.session
  const oldIndex = session.surface.nodes.findIndex(seq=>session.eventAt(seq).data?.id===previous.id)
  const quoteIndex = session.surface.nodes.findIndex(seq=>session.eventAt(seq).type==='user/message' && textOf(session.eventAt(seq).data)===quoted)
  const legacyStart = Math.min(oldIndex, quoteIndex)
  assert.ok(legacyStart>=0)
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

  // Include the pre-upgrade mixed snapshot in actual compression. Keep the human quote.
  const span = session.surface.nodes.slice(legacyStart)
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
  assert.equal(JSON.stringify(summary.messages).includes('OLD_REFERENCE'), !requestOnly)
  assert.ok(summary.messages.some(m=>textOf(m).includes('OTHER_CONTEXT_0')))
  assert.ok(summary.messages.some(m=>textOf(m)===quoted))
  assert.ok(summary.messages.some(m => m.role === 'tool'))
  assert.ok(session.deriveMessages().some(m => m.source?.kind === 'compact-checkpoint'))

  // Retry once inside one step. The new snapshot must not replay the human input twice.
  const finishHook = dshPackage.version.startsWith('0.4.')
  const onError = ctx.on(finishHook ? 'agent/request-finish' : 'agent/request-error', (event, next) => {
    const failure = finishHook ? event.reason.failure : event.failure
    if (failure?.message !== 'synthetic retry') return next()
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

  // Since DSH 0.4, even a successful attempt can be superseded before the turn settles.
  if (finishHook) {
    const begin = calls.length
    const initialContext = contextVersion
    const resend = ctx.on('agent/request-finish', ({ reason }, next) => {
      if (reason.kind !== 'stop' || calls.length !== begin + 1) return next()
      return { kind:'retry', beforeResend: async () => { contextVersion++ } }
    })
    const prompt = '我的生日是哪天？RETRY_SUCCESS'
    const result = await send(web, prompt)
    await resend()
    assert.equal(result.receiveDelta, 1)
    assert.equal(calls.length - begin, 2)
    for (const [i, call] of calls.slice(begin).entries()) {
      assert.equal(call.messages.filter(m => textOf(m) === prompt).length, 1)
      assert.equal(references(call).length, requestOnly ? 1 : 0)
      assert.ok(textOf(snapshots(call).at(-1)).includes('OTHER_CONTEXT_' + (initialContext + i)))
      checkFact(call)
    }
  }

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
  // With automatic mood cues disabled, the on-demand tool remains independent.
  brain.config.liveMoodEnabled = false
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
  brain.config.liveMoodEnabled = true
  const search = await verifySearch(send)
  const jot = await verifyJot({send, qq, archived, lookup})
  const draw = await verifyDraw({send, qq, archived, lookup})
  const oneBotReplay = await verifyOneBotReplay(section)
  const webReplay = await verifyWebReplay()
  assert.deepEqual(network, {chat:0, embeddings:0, paint:0, fetch:0})
  if (requestOnly && !copy) assert.deepEqual(bindings(), [true,true,true])
  await unregisterDraw()
  await unregisterJot()
  await unregisterSearch()
  await unregisterState()
  await unregisterSection()
  assert.deepEqual(bindings(), originalBindings, 'unload must restore both request and compaction methods')
  const reload = section.register(sectionHost)
  // Cordis activates the injected compaction service asynchronously.
  await new Promise(resolve => setImmediate(resolve))
  if (requestOnly && !copy) assert.deepEqual(bindings(), [true,true,true])
  await reload()
  assert.deepEqual(bindings(), originalBindings, 'reload must not leave stale instance methods')
  console.log(JSON.stringify({
    ok: true,
    dshVersion: dshPackage.version,
    sessionPersistence: 'disabled; sessions and session data stay in memory',
    model: 'in-process EchoAdapter; no external provider',
    modelRequests: calls.length,
    brainReceives: receives.length,
    requestOnly, copy, rounds, toolRuns, loopRequests, maxRefs,
    surfaceRefs: surface.filter(isBrief).length,
    summaryRefs: summary.messages.filter(isBrief).length,
    intermediateReplies: replies.filter(r => r.intermediate).length,
    search, jot, draw, oneBotReplay, webReplay, network,
    state: {
      initialMoodChars: mood.length,
      toolReads: readings.length, ordinaryTurns: smallTalk.length,
      automaticReferences: stateCalls.flatMap(call => call.messages).filter(isBrief).length,
      retainedToolResults: results(stateSession.deriveMessages()).length,
    },
    archive: {
      explicit: contains(explicit.messages), nextTurn: contains(daily.messages),
      log: contains(cold.snapshotEvents()), summary: contains(coldSummary.messages),
      postCompaction: contains(after.messages), originalDialogueMessages: expected.length,
    },
    scenarios: ['old snapshot with sibling', 'stable-ID redelivery', 'Web RPC and direct inbox replay', 'work mode', 'OneBot mid and no-mid',
      'web/QQ isolation', 'live mood', 'offline search and quota', 'native tool pairs', 'compaction', 'retry', 'local notes and signed drafts',
      'private pages', 'original local PNGs', 'reject URLs, uploads and external drawing commands'],
  }, null, 2))
}

try {
  await verify()
} finally {
  globalThis.fetch = originalFetch
  nerve?.stop()
  for (const handle of handles.reverse()) await handle.dispose().catch(() => {})
  unregisterAdapter?.()
  if (toolMode) await ctx.fiber.dispose()
  try { brain?.store?.close() } catch {}
  await rm(dataRoot, { recursive: true, force: true })
}
