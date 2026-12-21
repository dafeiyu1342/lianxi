// 主动联系回归：明确约定才进入队列；拒绝、发送接受与冷却跨重启保持一致。
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from './brain.js'
import { contactDue, isContactRequest } from './outreach.js'

const MINUTE = 60e3
const KEY = 'sk-outreach-fixture-abcdefghij'
const BASE_TIME = Date.parse('2026-12-10T14:00:00+08:00')

function response(text = '在的') {
  const body = JSON.stringify({ choices: [{ message: { content: text } }] })
  return { ok: true, status: 200, text: async () => body }
}

function fixture(t, { connected = false, privateSessionGroups = [], fetchFn = null } = {}) {
  let time = BASE_TIME
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-outreach-'))
  const calls = []
  const config = {
    timezone: 'Asia/Shanghai', embedMode: 'off', sleepEnabled: false,
    backupEnabled: false, modelEnabled: connected,
    chatModel: connected ? 'fixture-model' : '',
    chatApiEndpoint: 'https://fixture.invalid/v1',
    speakStart: '12:00', speakEnd: '19:00', quietStart: '22:00', quietEnd: '07:00',
    privateSessionGroups,
  }
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify(config))
  const chatFetch = async (url, init, options) => {
    calls.push(JSON.parse(init.body))
    return fetchFn ? fetchFn(url, init, options) : response()
  }
  const brain = createBrain({ dataRoot, now: () => time, chatFetch })
  if (connected) brain.saveSecret('main', KEY)
  t.after(() => {
    try { if (brain.store.isOpen !== false) brain.store.close() } catch {}
    rmSync(dataRoot, { recursive: true, force: true })
  })
  const requestCount = () => brain.store.prepare('SELECT count(*) AS n FROM contact_requests').get().n
  return { brain, dataRoot, calls, now: () => time, advance: (ms) => { time += ms }, requestCount }
}

async function receive(brain, windowId, payload) {
  return brain.receive({ source: 'human', windowId, payload,
    judged: { feelings: {}, wants: [], got: [] }, meaning: new Map() })
}

async function waitFor(predicate, message) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return
    await new Promise((resolve) => setImmediate(resolve))
  }
  assert.fail(message)
}

async function connect(brain) {
  assert.equal(await brain.model.connect(), true, '本地假模型应通过真实 model probe')
}

function enqueueRequest(brain, result, windowId = 'web:outreach') {
  return brain.enqueueSpeak('fixture promise reminder', {
    kind: 'spontaneous', reason: 'promised', windowId,
    requestId: result.memoryId, revision: brain.view().revision,
  })
}

test('“记得/下周”普通叙述不建立主动联系约定', async (t) => {
  const { brain, requestCount } = fixture(t)
  await receive(brain, 'web:outreach', '我记得下周要去看牙')
  await receive(brain, 'web:outreach', '记得我下周要交报告')
  await receive(brain, 'web:outreach', '下周我可能比较忙')
  assert.equal(requestCount(), 0)
  assert.equal(brain.loop.status().promised, 0)
})

test('以配置时区的日历为准，明天、下周和明确钟点前不主动提醒', () => {
  const zone = 'Asia/Shanghai'
  const due = (text, date) => contactDue(text, BASE_TIME, Date.parse(date + '+08:00'), zone)
  assert.equal(due('答应我，明天提醒我喝水', '2026-12-10T23:59:00'), false)
  assert.equal(due('答应我，明天提醒我喝水', '2026-12-11T00:00:00'), true)
  assert.equal(due('下周三下午三点半提醒我出门', '2026-12-16T15:29:00'), false)
  assert.equal(due('下周三下午三点半提醒我出门', '2026-12-16T15:30:00'), true)
  assert.equal(due('明晚八点联系我', '2026-12-11T19:59:00'), false)
  assert.equal(due('后天14:15通知我', '2026-12-12T14:14:00'), false)
  assert.equal(due('稍后通知我', '2026-12-10T14:29:00'), false)
  assert.equal(due('请提醒我，明早八点取书', '2026-12-11T07:59:00'), false)
  assert.equal(due('请提醒我，明早八点取书', '2026-12-11T08:00:00'), true)
  assert.equal(due('提醒我明天下午三点半出门', '2026-12-11T15:29:00'), false)
  assert.equal(due('提醒我稍后去取书', '2026-12-10T14:20:00'), false)
  assert.equal(due('今天下午三点提醒我下周的事', '2026-12-10T15:00:00'), true)
  assert.equal(isContactRequest('明天25:99提醒我'), false)
  for (const text of ['联系我的是小林', '提醒我三天后取件', '提醒我明天25:99去取书', '提醒我周三开会', '你通知我了吗']) {
    assert.equal(isContactRequest(text), false, text)
  }
  assert.equal(isContactRequest('她说“提醒我喝水”'), false)
})

test('未到期的请求不花模型预算，也不挡住另一会话已经到期的提醒', async (t) => {
  const { brain, calls, requestCount, advance } = fixture(t, { connected: true })
  await receive(brain, 'later', '明天提醒我去取书')
  await connect(brain)
  const afterProbe = calls.length
  await brain.tickAll()
  assert.equal(brain.pendingSpeak(), 0)
  assert.equal(calls.length, afterProbe)
  assert.equal(brain.loop.status().promised, 1)
  assert.equal(requestCount(), 1)
  await receive(brain, 'now', '请提醒我倒水')
  advance(31 * MINUTE)
  await brain.tickAll()
  await brain.tickAll()
  await waitFor(() => brain.pendingSpeak() > 0, '当前请求应能先送到原会话')
  const sent = brain.speakIntent()
  assert.equal(sent.intent.windowId, 'now')
  brain.acceptSpeak(sent.intent)
  assert.equal(requestCount(), 1)
})

test('明确请求经过睡眠整理和快照重启后仍在约定队列', async (t) => {
  const { brain: first, dataRoot, now, requestCount } = fixture(t)
  const req = await receive(first, 'web:outreach', '下周三提醒我给小王打电话')
  assert.ok(req.memoryId)
  assert.equal(requestCount(), 1)
  assert.equal(first.loop.status().promised, 1)
  await first.sleepCycle({ reason: 'manual' })
  assert.equal(requestCount(), 1, '睡眠整理不能删除仍未送达的约定')
  first.watchdog.snapshot()
  first.store.close()

  const restored = createBrain({ dataRoot, now })
  t.after(() => { try { if (restored.store.isOpen !== false) restored.store.close() } catch {} })
  assert.equal(restored.watchdog.restore().ok, true)
  assert.equal(restored.store.prepare('SELECT count(*) AS n FROM contact_requests').get().n, 1)
  assert.equal(restored.loop.status().promised, 1)
})

test('绑定会话拒绝会撤销组内约定；重新允许也不复活旧约定', async (t) => {
  const { brain, requestCount } = fixture(t, { privateSessionGroups: [['web:a', 'web:b']] })
  await receive(brain, 'web:a', '下周提醒我去买药')
  assert.equal(requestCount(), 1)
  await receive(brain, 'web:b', '以后别主动找我了')
  assert.equal(requestCount(), 0, '组内任何会话拒绝都撤销已排队约定')
  assert.equal(brain.loop.status().promised, 0)
  await receive(brain, 'web:a', '恢复主动联系')
  assert.equal(requestCount(), 0, '重新开放只影响未来约定，不恢复旧记录')
  assert.equal(brain.loop.status().promised, 0)
})

for (const gate of ['refusal', 'work mode', 'sleep']) {
  test(`生成中切换到${gate}会丢弃尚未入队的主动话`, async (t) => {
    let release
    let generationStarted = false
    let generationReturned = false
    const deferred = new Promise((resolve) => { release = resolve })
    const fetchFn = async (_url, init) => {
      const body = JSON.parse(init.body)
      const prompt = body.messages.map((m) => m.content).join('\n')
      if (prompt.includes('主动跟用户说一句话')) {
        generationStarted = true
        await deferred
        generationReturned = true
      }
      return response('我记得这件事')
    }
    const { brain, calls } = fixture(t, { connected: true, fetchFn })
    await receive(brain, 'web:outreach', '请提醒我去体检')
    await connect(brain)
    brain.loop.setPromised(true)
    await brain.tickAll({ at: BASE_TIME + MINUTE })
    await waitFor(() => generationStarted, '应启动真实 LLM 层的异步主动生成')

    if (gate === 'refusal') {
      await receive(brain, 'web:outreach', '以后别主动找我了')
    } else if (gate === 'work mode') {
      brain.config.workModeEnabled = true
    } else {
      brain.forceAsleep()
    }
    release()
    await waitFor(() => generationReturned, '假模型响应应已结束')
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    assert.equal(brain.pendingSpeak(), 0, '生成结果应被过期检查挡住')
    assert.ok(calls.length >= 2, '探针和延迟生成均走本地假模型')
    if (gate === 'refusal') {
      assert.equal(brain.loop.status().promised, 0)
      assert.equal(brain.store.prepare('SELECT count(*) AS n FROM contact_requests').get().n, 0)
    } else {
      assert.equal(brain.loop.status().promised, 1, '工作/睡眠只延后，不撤销明确约定')
    }
  })
}

test('无模型时不生成或消耗明确约定', async (t) => {
  const { brain, calls, requestCount } = fixture(t)
  await receive(brain, 'web:outreach', '下周提醒我回电话')
  brain.loop.setPromised(true)
  await brain.tickAll({ at: BASE_TIME + MINUTE })
  assert.equal(brain.model.connected(), false)
  assert.equal(calls.length, 0)
  assert.equal(brain.pendingSpeak(), 0)
  assert.equal(requestCount(), 1)
  assert.equal(brain.loop.status().promised, 1)
})

test('主动联系后重启，别的窗口不能替原窗口确认回应', async (t) => {
  const { brain: first, dataRoot, now } = fixture(t)
  const req = await receive(first, 'web:outreach', '请提醒我喝水')
  enqueueRequest(first, req)
  const sent = first.speakIntent()
  assert.equal(sent.ok, true)
  first.acceptSpeak(sent.intent)
  assert.equal(first.self.snapshot().pending, 1)
  assert.doesNotMatch(JSON.stringify(first.self.state().me.pending), /web:outreach/)
  first.watchdog.snapshot()
  first.store.close()

  const restored = createBrain({ dataRoot, now })
  t.after(() => restored.store.close())
  assert.equal(restored.watchdog.restore().ok, true)
  await receive(restored, 'other', '收到啦')
  assert.equal(restored.self.snapshot().pending, 1)
  await receive(restored, 'web:outreach', '收到啦')
  assert.equal(restored.self.snapshot().pending, 0)
  assert.equal(restored.self.snapshot().agency.find(a => a.name === 'reach').hit, 1)
})

test('失败 putDown 保留约定；acceptSpeak 完成约定并将冷却跨快照重启保留', async (t) => {
  const { brain: first, dataRoot, now, calls } = fixture(t, { connected: true })
  const req = await receive(first, 'web:outreach', '请提醒我续药')
  const intent = enqueueRequest(first, req)
  const admitted = first.speakIntent()
  assert.equal(admitted.ok, true)
  assert.equal(first.putDownSpeak(admitted.intent), true)
  assert.equal(first.pendingSpeak(), 1)
  assert.equal(first.loop.status().promised, 1, '发送失败重排不能清除原约定')

  const sent = first.speakIntent()
  assert.equal(sent.ok, true)
  first.acceptSpeak(sent.intent)
  assert.equal(first.pendingSpeak(), 0)
  assert.equal(first.loop.status().promised, 0, '宿主接受该意图后完成约定')
  assert.equal(first.store.prepare("SELECT value FROM meta WHERE key = 'outreach:sent'").get().value, String(now()))
  first.watchdog.snapshot()
  first.store.close()

  const restored = createBrain({ dataRoot, now, chatFetch: async (_url, init) => {
    calls.push(JSON.parse(init.body))
    return response()
  } })
  t.after(() => { try { if (restored.store.isOpen !== false) restored.store.close() } catch {} })
  assert.equal(restored.watchdog.restore().ok, true)
  assert.equal(restored.store.prepare('SELECT count(*) AS n FROM contact_requests').get().n, 0)
  assert.equal(restored.store.prepare("SELECT value FROM meta WHERE key = 'outreach:sent'").get().value, String(now()))
  await connect(restored)
  await receive(restored, 'web:outreach', '请提醒我看书')
  const afterProbe = calls.length
  restored.loop.setPromised(true)
  await restored.tickAll({ at: now() + MINUTE })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(calls.length, afterProbe, 'accept 后四小时冷却在重启后阻止新生成')
  assert.equal(intent.requestId, req.memoryId)
})
