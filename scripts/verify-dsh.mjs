#!/usr/bin/env node
// Offline integration seam for the optional DSH host wiring.
// No DSH process, account, provider, or network is contacted.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createNerve } from '../panel/src/nerve.js'
import { createSection, SECTION_NAME } from '../panel/src/cognition.js'
import { createBrain } from '../engine/src/core/brain.js'
import { routeIncoming, detectBedtime, pickOutgoing } from '../engine/src/core/nerve-route.js'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..')

function parseArgs(argv) {
  const options = { root: null }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') {
      if (!argv[i + 1]) throw new Error('--root requires a path')
      options.root = resolve(argv[++i])
    } else if (argv[i] === '--help' || argv[i] === '-h') {
      options.help = true
    } else {
      throw new Error(`unknown argument: ${argv[i]}`)
    }
  }
  return options
}

function isDshPackage(path) {
  try {
    return JSON.parse(readFileSync(join(path, 'package.json'), 'utf8')).name === '@deepseek-ai/dsh'
  } catch {
    return false
  }
}

function dshCandidates(root) {
  return [
    root,
    join(root, '@deepseek-ai', 'dsh'),
    join(root, 'node_modules', '@deepseek-ai', 'dsh'),
  ]
}

function findDshRoot(requestedRoot) {
  const roots = []
  if (requestedRoot) roots.push(requestedRoot)
  else {
    const result = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', timeout: 5000 })
    if (result.status !== 0) throw new Error(`npm root -g failed: ${result.stderr.trim()}`)
    roots.push(resolve(result.stdout.trim()))
  }
  for (const candidateRoot of roots) {
    for (const candidate of dshCandidates(candidateRoot)) {
      if (isDshPackage(candidate)) return candidate
    }
  }
  throw new Error(`could not locate @deepseek-ai/dsh under ${roots.join(', ')}; pass --root <DSH package root or npm global root>`)
}

function assertLocalPackage(dshRoot) {
  const dshRequire = createRequire(join(dshRoot, 'package.json'))
  const resolvePackage = (name) => pathToFileURL(dshRequire.resolve(name)).href
  return { resolvePackage }
}

function textOf(message) {
  const content = message?.content
  if (Array.isArray(content)) return content.filter((item) => item?.type === 'text').map((item) => item.text ?? '').join('')
  return typeof content === 'string' ? content : ''
}

function runtimeText(assembly, renderContextSections, joinContextSections) {
  const sections = renderContextSections(assembly)
  return { sections, text: joinContextSections(sections) }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log('Usage: node scripts/verify-dsh.mjs [--root <DSH package root or npm global root>]')
    return
  }

  const dshRoot = findDshRoot(options.root)
  const { resolvePackage } = assertLocalPackage(dshRoot)
  const cordisUrl = resolvePackage('@deepseek-ai/cordis')
  const promptUrl = resolvePackage('@deepseek-ai/dsh-system-prompt')
  const [{ Context, Service }, promptModule] = await Promise.all([
    import(cordisUrl),
    import(promptUrl),
  ])
  const { default: SystemPrompt, renderPrompt, renderContextSections, joinContextSections } = promptModule

  // The prompt service registers an admission projection during init. This
  // isolated no-op supplies that dependency because these synthetic agents do
  // not persist or reopen Sessions. The prompt service itself is real DSH code.
  class OfflineSessionProjections extends Service {
    constructor(ctx) { super(ctx, 'sessionProjections') }
    async register() { return { stateOf: () => undefined, readerFor: () => undefined } }
  }

  const dataRoot = await mkdtemp(join(tmpdir(), 'lianxi-verify-dsh-'))
  const configPath = join(dataRoot, 'config.json')
  await writeFile(configPath, JSON.stringify({
    modelEnabled: false,
    embedMode: 'off',
    backupEnabled: false,
    imageEnabled: false,
    engineEnabled: true,
    stateInjectEnabled: true,
  }, null, 2))

  const ctx = new Context()
  let projectionsFiber
  let promptFiber
  let nerve
  let brain
  let removePreStep
  const calls = []
  const receiveTasks = []
  const preStepAudit = []
  const rejectIds = new Set()

  try {
    projectionsFiber = ctx.plugin(OfflineSessionProjections)
    await projectionsFiber
    promptFiber = ctx.plugin(SystemPrompt, { includeHarnessIdentity: false, includeRuntimeContext: true })
    await promptFiber

    // These throwing adapters make an accidental engine network attempt fail
    // locally. modelEnabled=false and embedMode=off keep them unused.
    brain = createBrain({
      dataRoot,
      chatFetch: async () => { throw new Error('offline verification blocked chat network access') },
      embedLoad: async () => { throw new Error('offline verification blocked embed model loading') },
    })
    assert.equal(brain.config.modelEnabled, false)
    assert.equal(brain.config.embedMode, 'off')

    const section = createSection({ cognition: brain.cognition })
    section.register(ctx)
    const realReceive = brain.receive.bind(brain)
    brain.receive = (input) => {
      const task = realReceive(input)
      receiveTasks.push({ input, task })
      return task
    }

    const route = { routeIncoming, detectBedtime, pickOutgoing }
    nerve = createNerve({ ctx, brain, route, section, log: { warn: () => {} } })
    nerve.start()

    removePreStep = ctx.on('agent/pre-step', (state, next) => {
      preStepAudit.push({ sessionId: state.agent?.id, turn: state.turn, step: state.step })
      if (rejectIds.has(state.agent?.id)) return { kind: 'reject', reason: 'fixture rejection' }
      return next()
    })

    const sessions = {
      web: { id: 'web:synthetic-1', channel: 'web' },
      qq: { id: 'onebot-private-12345-synthetic', channel: 'qq' },
      rejected: { id: 'web:synthetic-rejected', channel: 'web' },
    }

    let generatedId = 0
    async function modelTurn(session, text, { reject = false, id = null, mid = '88' } = {}) {
      if (reject) rejectIds.add(session.id)
      const admittedMessage = {
        id: id ?? `${session.id}:message:${++generatedId}`,
        role: 'user',
        source: { kind: session.channel === 'qq' ? 'plugin:dsh-onebot' : 'user-rpc' },
        content: [{ type: 'text', text: session.channel === 'qq'
          ? '[12:34] <user_message qq="12345" nickname="Fixture" mid="' + mid + '">\n' + text + '\n</user_message>'
          : text }],
      }
      const receiveStart = receiveTasks.length
      const assembly = await ctx.systemPrompt.assemble({ agent: session })
      const decision = await ctx.waterfall(ctx, 'agent/pre-step', {
        agent: session,
        messages: [admittedMessage],
        turn: 1,
        step: 1,
        signal: new AbortController().signal,
        modelSelection: { provider: 'fixture', model: 'echo' },
      }, async () => ({ kind: 'enter', messages: [admittedMessage] }))
      if (decision.kind === 'reject') return { decision, request: null }

      // AgentLoop refreshes BEFORE appending user/message. Waiting for that event
      // here would conceal an off-by-one-turn bug in the production hook.
      const refreshed = ctx.systemPrompt.refreshContext(assembly, { agent: session })
      const context = runtimeText(refreshed, renderContextSections, joinContextSections)
      const brief = context.sections.find(s => s.name === SECTION_NAME)?.text || ''
      assert.ok(!brief.includes(text), 'the input itself must not be repeated')
      if (brief) assert.ok(brief.startsWith('Memory\n['))
      assert.doesNotMatch(brief, /【鲢汐参考】|【鲢汐此刻】|输入摘录|刚才的感受|表达倾向|mood=|feeling=|energy=|Work mode\./)
      assert.equal(renderPrompt(assembly).split(brain.cognition.briefRules).length, 2)
      ctx.emit('session/event', session, { type: 'user/message', data: structuredClone(admittedMessage) })
      await Promise.all(receiveTasks.slice(receiveStart).map(({ task }) => task))
      const request = {
        sessionId: session.id,
        provider: 'fixture',
        model: 'echo',
        messages: [
          { role: 'system', content: renderPrompt(assembly) },
          ...decision.messages,
          ...(context.text ? [{ role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: context.text }] }] : []),
        ],
      }
      calls.push(request)
      return { decision, request, brief, response: `echo:${session.id}` }
    }

    // Same turn: two accepted inputs on one Session both reach the local model.
    const webMessageId = 'web:synthetic-1:message:stable'
    const webText = '我的生日是四月二日。WEBONLY_Z7'
    const webOne = await modelTurn(sessions.web, webText, { id: webMessageId })
    const count = brain.memory.count()
    const webRepeat = await modelTurn(sessions.web, webText, { id: webMessageId })
    assert.equal(webOne.decision.kind, 'enter')
    assert.equal(webOne.brief, '', 'no automatic state on a new web session')
    assert.equal(webRepeat.decision.kind, 'enter')
    assert.equal(textOf(webOne.request.messages[1]), webText)
    assert.equal(textOf(webRepeat.request.messages[1]), webText)
    assert.equal(brain.memory.count(), count)
    assert.equal(receiveTasks.length, 1, 'repeated message id should be consumed once by the real nerve')
    const webQuestion = await modelTurn(sessions.web, '我的生日是哪天？')
    assert.match(webQuestion.brief, /\[User\b[^\]]*\] "我的生日是四月二日。WEBONLY_Z7"/)

    // A sibling QQ Session must render its own current input, not the web text.
    const qqText = '我的生日是九月六日。QQONLY_P8'
    const qqOne = await modelTurn(sessions.qq, qqText)
    assert.equal(qqOne.brief, '', 'no automatic state or web history on a new QQ session')
    assert.equal(receiveTasks.at(-1).input.eventId, 'onebot:88')
    assert.equal(receiveTasks.at(-1).input.payload, qqText)
    const qqQuestion = await modelTurn(sessions.qq, '我的生日是哪天？', { mid:'89' })
    assert.match(qqQuestion.brief, /\[User\b[^\]]*\] "我的生日是九月六日。QQONLY_P8"/)
    assert.doesNotMatch(qqQuestion.brief, /WEBONLY_Z7|四月二日|user_message|12345|Fixture/)

    // Rejection happens before session/event and model invocation.
    const priorCalls = calls.length
    const priorReceives = receiveTasks.length
    const blocked = await modelTurn(sessions.rejected, 'must not be admitted', { reject: true })
    assert.equal(blocked.decision.kind, 'reject')
    assert.equal(calls.length, priorCalls)
    assert.equal(receiveTasks.length, priorReceives)
    assert.equal(section.said.has(sessions.rejected.id), false)

    assert.equal(calls.length, 5)
    assert.equal(preStepAudit.length, 6)
    assert.equal(receiveTasks.length, 4)
    assert.equal(brain.view().revision, 4)
    console.log(JSON.stringify({
      ok: true,
      dshRoot,
      scenarios: ['same-session repeated turn', 'web/QQ isolation', 'pre-step rejection'],
      modelCalls: calls.map((call) => call.sessionId),
      receiveEvents: receiveTasks.length,
      preStepEvents: preStepAudit.length,
    }, null, 2))
  } finally {
    removePreStep?.()
    nerve?.stop()
    if (brain?.store?.isOpen !== false) {
      try { brain?.store?.close() } catch {}
    }
    await rm(dataRoot, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error?.stack ?? error)
  process.exitCode = 1
})
