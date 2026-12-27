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
  assert.equal(receivedOpts[0].maxTokens, 600)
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
  assert.equal(notebook.count(), 3)
})
