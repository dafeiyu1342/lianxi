import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../core/store.js'
import { createNotebook } from '../memory/notebook.js'
import { createEssayWriter } from './essay.js'

test('essay：剥离单层合法 json 围栏并保留禁用词与结构校验', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-essay-'))
  const store = openStore(dir)
  const artistKey = Symbol('artist')
  const notebook = createNotebook({ store, artistKey })
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })

  let nextReply = ''
  const receivedOpts = []
  const writer = createEssayWriter({
    store, notebook, artistKey,
    config: { engineEnabled: true, creativeNotesEnabled: true, modelTimeoutMs: 10000, workModeEnabled: false },
    model: { connected: () => true },
    llm: {
      usage: () => ({ buckets: { muse: { used: 0, limit: 12 } } }),
      checkBudget: () => true,
      call: async (_p, opts) => { receivedOpts.push(opts); return { ok: true, text: nextReply } },
    },
    frame: () => ({ hour: 21, mood: 0.2, ready: true, idle: true }),
    notify: () => {},
  })
  t.after(() => writer.close())

  // 1. 单层 ```json ... ``` 围栏应正常解析入本
  nextReply = '```json\n{"title":"窗边微光","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}\n```'
  const okRes = await writer.write('manual_essay_req_000001')
  assert.equal(okRes.ok, true)
  assert.equal(receivedOpts[0].maxTokens, undefined)
  assert.equal(receivedOpts[0].includeMeta, true)
  assert.equal(notebook.count(), 1)

  // 2. 围栏前后夹废话仍拒绝
  nextReply = '好的：\n```json\n{"title":"多余前缀","text":"我听见风吹过树梢，把云朵慢慢推向天边。"}\n```'
  assert.deepEqual(await writer.write('manual_essay_req_000002'), { ok: false, reason: 'bad_response' })

  // 3. 含禁用称呼/对话词仍拒绝
  nextReply = '```json\n{"title":"违规词","text":"我觉得你今天看起来很累，记得早点休息。"}\n```'
  assert.deepEqual(await writer.write('manual_essay_req_000003'), { ok: false, reason: 'bad_response' })

  // 4. 大写 JSON 围栏与裸围栏尾随空格按 skill-mentor 对齐解析通过（正文互不重复以避开去重）
  for (const [i, okFenced] of [
    '```JSON\n{"title":"大写围栏","text":"我听见晚风穿过廊下的纸灯笼，影子在地面轻摇。"}\n```',
    '```   \n{"title":"尾随空格","text":"我看见晨露停在窗台薄荷叶尖，闪着细碎的光。"}\n```',
  ].entries()) {
    nextReply = okFenced
    const res = await writer.write('manual_essay_req_ok_f_' + i)
    assert.equal(res.ok, true, okFenced)
  }
  assert.equal(notebook.count(), 3)

  // 5. 重复 JSON 键、内嵌反引号、C1 控制符、不可见空白/占位符、\u0085/\u2028/\u2029 行分隔符仍严格拒绝
  for (const [i, bad] of [
    '{"title":"重复键","title":"覆盖键","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}',
    '{"title":"反引号","text":"我听见`风声`轻轻吹过玻璃窗，把安静拉长。"}',
    '{"title":"单行\u0085换了行","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"正文换行","text":"我听见雨滴\u0085轻轻落在玻璃上，把安静拉得很长。"}',
    '{"title":"行分隔","text":"我听见雨滴\u2028轻轻落在玻璃上，把安静拉得很长。"}',
    '{"title":"段分隔","text":"我听见雨滴\u2029轻轻落在玻璃上，把安静拉得很长。"}',
    '{"title":"控制\x80符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"控制\x9b符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"控制\x9f符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"不换行\u00a0空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"欧甘\u1680空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"全角\u3000空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"组合\u034f符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"韩文\u115f空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"韩文\u3164空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"盲文\u2800空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"变体\ufe0f符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"增补\u{e0100}符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"高棉\u17b4符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"高棉\u17b5符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"半宽\uffa0空","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"重音\u0301符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"圆圈\u20dd符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"\u00a0首尾空\u00a0","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"\u3000全角首","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"\ufeff首字符","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"\t制表首","text":"我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"正常标题","text":"\n我听见风声穿过树梢，把夜晚拉得很长很长。"}',
    '{"title":"正常标题","text":"   \n我安静地看着窗外的雨停下来，屋檐边的水珠慢慢滴在青石板上。"}',
    '{"title":"正常标题","text":"我安静地看着窗外的雨停下来，屋檐边的水珠慢慢滴在青石板上。\n   "}',
    '{"title":"正常标题","text":"我听见风声穿过树梢，把夜晚拉得很长很长。\u00a0"}',
  ].entries()) {
    nextReply = bad
    assert.deepEqual(await writer.write('manual_essay_req_bad_0' + i), { ok: false, reason: 'bad_response' }, bad)
  }
  for (const [i, text] of [
    '我刚才收到了合成标记的口信，他 说今晚一定会来。',
    '我刚才收到了合成标记的口信，她\n说今晚一定会来。',
    '我想把这条小路画在 HTTPS://example.invalid/ 里。',
    '我想把这条小路画在 ＷＷＷ．example.invalid/ 里。',
  ].entries()) {
    const json = JSON.stringify({ title:'纸船', text })
    for (const [j, form] of [json, '\x60\x60\x60json\n' + json + '\n\x60\x60\x60'].entries()) {
      nextReply = form
      assert.equal((await writer.write('essay_reject_0000_' + i + '_' + j)).reason, 'bad_response')
    }
  }
  assert.equal(notebook.count(), 3)
  const text = '我把风折成纸船，搁在一页空白里。\n\n我想  让它沿着月光慢慢漂。'
  nextReply = JSON.stringify({ title:'纸船', text })
  assert.equal((await writer.write('essay_keep_prose_0001')).ok, true)
  assert.equal(notebook.list()[0].text, text)
})

test('essay：截断不保存残缺随笔，按预算/超时/取消有界重试最多 1 次', async (t) => {
  const mk = (overrides = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'lianxi-essay-tr-'))
    const store = openStore(dir)
    const artistKey = Symbol('artist')
    const notebook = createNotebook({ store, artistKey })
    const config = { engineEnabled: true, creativeNotesEnabled: true, modelTimeoutMs: 10000, workModeEnabled: false, ...overrides.config }
    let nowVal = 1_000_000
    let used = 0
    let limit = overrides.limit ?? 12
    const calls = [], metrics=[]
    const writer = createEssayWriter({
      store, notebook, artistKey, config,
      diagnostics:{count:(group,reason)=>metrics.push([group,reason])},
      now: () => nowVal,
      model: { connected: () => true },
      llm: {
        usage: () => ({ buckets: { muse: { used, limit } } }),
        checkBudget: () => overrides.checkBudget ? overrides.checkBudget(used) : used < limit,
        call: async (prompt, opts) => {
          calls.push({ ...opts, prompt })
          used++
          return overrides.handler(calls.length, opts, { advance: (ms) => { nowVal += ms }, setLimit: (n) => { limit = n } })
        },
      },
      frame: () => ({ hour: 21, mood: 0.2, ready: true, idle: true }),
      notify: () => {},
    })
    t.after(() => { writer.close(); store.close(); rmSync(dir, { recursive: true, force: true }) })
    return { writer, notebook, calls, metrics }
  }

  // 1. 首次非空截断不落库，重试 1 次成功
  const ok1 = mk({
    handler: (n) => n === 1
      ? { ok: true, truncated: true, finishReason: 'length', text: '{"title":"残缺","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}' }
      : { ok: true, truncated: false, finishReason: 'stop', text: '{"title":"重来一次","text":"我听见雨滴慢慢停下来，檐角透出一线柔和微光。"}' },
  })
  assert.equal((await ok1.writer.write('essay_retry_nonempty_01')).ok, true)
  assert.equal(ok1.calls.length, 2)
  assert.equal(ok1.calls[1].prompt, ok1.calls[0].prompt, '截断重试仍写同一篇随笔')
  assert.equal(ok1.calls[0].includeMeta, true)
  assert.equal(ok1.calls[0].maxTokens, undefined)
  assert.equal(ok1.notebook.count(), 1)
  assert.match(ok1.notebook.list()[0].title, /重来一次/)

  for (const errorCode of ['budget', 'rate_limit', 'auth', 'aborted', 'network']) {
    const refused = mk({ handler: () => ({ ok: false, errorCode, truncated: true }) })
    const result = await refused.writer.write('essay_blocked_0001')
    assert.equal(result.reason, errorCode === 'budget' ? 'budget' : 'failed')
    assert.equal(refused.calls.length, 1, errorCode)
    assert.equal(refused.notebook.count(), 0)
  }

  // 2. 首次空文本截断重试 1 次成功
  const ok2 = mk({
    handler: (n) => n === 1
      ? { ok: false, errorCode: 'bad_response', truncated: true, finishReason: 'length' }
      : { ok: true, truncated: false, finishReason: 'stop', text: '{"title":"完整收尾","text":"我看见夜色里的云朵慢慢散开，露出一颗安静的星。"}' },
  })
  assert.equal((await ok2.writer.write('essay_retry_empty_0001')).ok, true)
  assert.equal(ok2.calls.length, 2)
  assert.equal(ok2.notebook.count(), 1)

  // 3. 连续 2 次截断严格停在 2 次且绝不落库
  const fail2 = mk({
    handler: () => ({ ok: true, truncated: true, finishReason: 'length', text: '{"title":"仍残缺","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}' }),
  })
  assert.deepEqual(await fail2.writer.write('essay_retry_twice_0001'), { ok: false, reason: 'bad_response' })
  assert.equal(fail2.calls.length, 2)
  assert.equal(fail2.notebook.count(), 0)

  // 4. 首次截断但预算已满时不重试且拒绝落库
  const noBud = mk({
    limit: 1,
    handler: () => ({ ok: true, truncated: true, finishReason: 'length', text: '{"title":"满额","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}' }),
  })
  assert.deepEqual(await noBud.writer.write('essay_retry_budget_001'), { ok: false, reason: 'budget' })
  assert.equal(noBud.calls.length, 1)
  assert.deepEqual(noBud.metrics,[['essay','truncated'],['essay','retryBudget']])
  assert.equal(noBud.notebook.count(), 0)

  // 5. 首次截断后已超时不重试并返回 cancelled
  const timedOut = mk({
    config: { modelTimeoutMs: 500 },
    handler: (_n, _o, { advance }) => {
      advance(600)
      return { ok: true, truncated: true, finishReason: 'length', text: '{"title":"超时","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}' }
    },
  })
  assert.deepEqual(await timedOut.writer.write('essay_retry_timeout_01'), { ok: false, reason: 'cancelled' })
  assert.equal(timedOut.calls.length, 1)
  assert.equal(timedOut.notebook.count(), 0)

  // 6. 首次截断后收到外部 abort 信号不重试并返回 cancelled
  const ac = new AbortController()
  const aborted = mk({
    handler: () => {
      ac.abort()
      return { ok: true, truncated: true, finishReason: 'length', text: '{"title":"中止","text":"我听见雨滴轻轻落在玻璃上，把安静拉得很长。"}' }
    },
  })
  assert.deepEqual(await aborted.writer.write('essay_retry_abort_0001', ac.signal), { ok: false, reason: 'cancelled' })
  assert.equal(aborted.calls.length, 1)
  assert.equal(aborted.notebook.count(), 0)
})

test('关停中止写作，晚到的结果不碰已关的库或在重启后重复生成', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-essay-stop-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const artistKey = Symbol('artist')
  const result = Promise.withResolvers()
  let calls = 0
  function open() {
    const store = openStore(dir)
    const notebook = createNotebook({ store, artistKey })
    const writer = createEssayWriter({
      store, notebook, artistKey,
      config: { engineEnabled: true, creativeNotesEnabled: true, modelTimeoutMs: 10000 },
      model: { connected: () => true },
      llm: {
        usage: () => ({ buckets: { muse: { used: calls, limit: 12 } } }),
        checkBudget: () => true,
        call: () => { calls++; return result.promise },
      },
      frame: () => ({ hour: 21, mood: 0.2, ready: true }),
    })
    return { store, notebook, writer }
  }
  const a = open()
  const id = 'manual_essay_stop_0001'
  const pending = a.writer.write(id)
  assert.equal(calls, 1)
  a.writer.close()
  a.store.close()
  result.resolve({ ok: true, text: '{"title":"窗前","text":"我听见小雨把窗沿敲得柔和，风慢慢静了下来。"}' })
  assert.equal((await pending).reason, 'cancelled')
  const b = open()
  t.after(() => { b.writer.close(); b.store.close() })
  assert.equal(b.store.prepare("SELECT state FROM studio_requests WHERE kind='note'").get().state, 'cancelled')
  assert.equal((await b.writer.write(id)).reason, 'duplicate')
  assert.equal(calls, 1)
  assert.equal(b.notebook.count(), 0)
})

test('鉴权失败阻止自动随笔和自动截断重投，不拦主人手动创作', async t => {
  const dir = mkdtempSync(join(tmpdir(),'essay-paused-'))
  const store = openStore(dir), artistKey = Symbol('artist')
  const notebook = createNotebook({ store, artistKey })
  let now = 0, calls = 0
  const model = { connected:() => true, autoPaused:true }
  const writer = createEssayWriter({
    store, notebook, artistKey, now:() => now, model,
    config:{engineEnabled:true, creativeNotesEnabled:true, museEnabled:true, autoEssayEnabled:true, modelTimeoutMs:1000},
    frame:() => ({ready:true, idle:true, hour:13, mood:0}), notify:() => {},
    llm:{
      usage:() => ({buckets:{muse:{limit:10,used:calls}}}), checkBudget:() => true,
      async call() {
        if (++calls === 1) {
          model.autoPaused = true
          return { ok:true, truncated:true }
        }
        return { ok:true, text:JSON.stringify({title:'小船',text:'我想让一只纸船顺着月光驶入春天。'}) }
      },
    },
  })
  t.after(() => { writer.close(); store.close(); rmSync(dir,{recursive:true,force:true}) })
  now += 21*60000
  assert.equal((await writer.muse()).ok,false)
  assert.equal(calls,0)
  model.autoPaused = false
  assert.equal((await writer.muse()).ok,false)
  assert.equal(calls,1)
  assert.equal((await writer.write('manual-essay-confirmed')).ok,true)
  assert.equal(calls,2)
})
