// src/emotion/mood-anchor.test.js
// P1 实时心境锚、细分情绪识别、潜台词模型判读与跨轮余韵集成测试。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appraiseText, normalizeNuances } from './appraise.js'
import { buildJudgePrompt, parseJudgeReply } from './judge.js'
import { composeMoodAnchor, NUANCE_LABELS, LINGERING_LABELS, LINGERING_MS } from './mood-anchor.js'
import { EMOTIONS } from './emotion.js'
import { createBrain } from '../core/brain.js'

const SENSITIVE = ['小岚', '暗号红豆', '13800138000', 'onebot-private', 'secret.env']

test('规则细分情绪：吃醋、占有欲、激动兴奋、心疼怜悯与否定/防误抢', () => {
  const jealous = appraiseText('我觉得别的女生更好看，去陪别人聊了')
  assert.ok(jealous.feelings.怒 > 0 && jealous.feelings.悲 > 0)
  assert.ok(jealous.nuances.includes('jealous'))

  const poss = appraiseText('不用你管，我找别人聊')
  assert.ok(poss.feelings.怒 > 0 && poss.feelings.孤单 > 0)
  assert.ok(poss.nuances.includes('possessive'))

  const excited = appraiseText('哇塞终于抢到了，太激动了！！')
  assert.ok(excited.feelings.喜 >= 0.2 && excited.feelings.惊 > 0)
  assert.ok(excited.nuances.includes('excited'))

  const pity = appraiseText('我发烧胃痛，好难受')
  assert.ok(pity.feelings.忧 > 0 && pity.feelings.悲 > 0)
  assert.ok(pity.nuances.includes('pity'))

  // 防抢原有规则用例
  assert.equal(appraiseText('我今天被老板骂了，好难过').about, '被老板骂')
  assert.equal(appraiseText('烦死了，又加班').about, '加班')
  assert.deepEqual(normalizeNuances(['吃醋', 'jealous', '占有欲', '心疼', '火大']), ['jealous', 'possessive', 'pity'])
})

test('模型潜台词判读：提示词带亲近语境与未消气状态，仅 nuances 非空也解析成功', () => {
  const prompt = buildJudgePrompt('哦，你挺大度的嘛', {
    context: [{ who: '对方', text: '她比你有趣' }],
    closeness: 0.6,
    lingering: { kind: 'jealous', level: 0.8, soothed: false },
  })
  assert.match(prompt, /已经比较熟悉/)
  assert.match(prompt, /吃醋/)
  assert.match(prompt, /nuances/)
  assert.match(prompt, /还没完全消气/)
  assert.match(prompt, /阴阳怪气/)

  const parsed = parseJudgeReply('```json\n{"feelings":{},"nuances":["吃醋","占有欲"]}\n```')
  assert.ok(parsed)
  assert.deepEqual(parsed.nuances, ['jealous', 'possessive'])
  assert.equal(parseJudgeReply('{"nuances":["constructor","toString","__proto__"]}'), null)
  assert.deepEqual(normalizeNuances([['吃醋'], {}, '心疼']), ['pity'])
})

test('composeMoodAnchor：三档表达、全场景覆盖、静音与开关守门、硬截断且无原文', () => {
  const now = Date.parse('2026-12-22T12:00:00Z')
  const baseCfg = { engineEnabled: true, feelEnabled: true, liveMoodEnabled: true, workModeEnabled: false }

  // 纯平稳状态返回空串
  assert.equal(composeMoodAnchor({ config: baseCfg, emotion: { dims: {}, mood: 0 }, experience: { at: now, nuances: [] }, clock: { asleep: false, sleepiness: 0.2 } }, now), '')

  // 关闭或工作模式返回空串
  const angryState = { config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: { 怒: 0.52 }, mood: -0.4 }, experience: { at: now, nuances: ['furious'], about: '小岚暗号红豆', lingering: { kind: 'angry', level: 0.8, at: now, soothed: false } }, clock: { asleep: false, sleepiness: 0.2 } }
  assert.equal(composeMoodAnchor({ ...angryState, config: { ...baseCfg, liveMoodEnabled: false } }, now), '')
  assert.equal(composeMoodAnchor({ ...angryState, config: { ...baseCfg, workModeEnabled: true } }, now), '')

  for (const level of ['vivid', 'natural', 'restrained']) {
    const out = composeMoodAnchor({ ...angryState, config: { ...baseCfg, emotionExpression: level } }, now)
    assert.ok(out.length > 0 && out.length <= 160, `${level}: ${out}`)
    for (const s of SENSITIVE) assert.ok(!out.includes(s), out)
  }

  const vivid = composeMoodAnchor(angryState, now)
  assert.match(vivid, /很强/)
  assert.match(vivid, /禁客服腔/)

  const jealous = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: { 怒: 0.24 }, mood: -0.2 }, experience: { at: now, nuances: ['jealous', 'possessive'] }, clock: { asleep: false, sleepiness: 0.1 } }, now)
  assert.match(jealous, /吃醋/)
  assert.match(jealous, /醋意/)

  const excited = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: { 喜: 0.35, 惊: 0.2 }, mood: 0.3 }, experience: { at: now, nuances: ['excited'] }, clock: { asleep: false, sleepiness: 0.1 } }, now)
  assert.match(excited, /激动兴奋/)

  const pity = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: { 忧: 0.28 }, mood: -0.1 }, experience: { at: now, nuances: ['pity'] }, clock: { asleep: false, sleepiness: 0.1 } }, now)
  assert.match(pity, /心疼/)

  const soothed = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: { 感激: 0.15 }, mood: 0.1 }, experience: { at: now, nuances: [], lingering: { kind: 'angry', level: 0, at: now, soothed: true } }, clock: { asleep: false, sleepiness: 0.1 } }, now)
  assert.match(soothed, /哄/)

  const sleepy = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: {}, mood: 0 }, experience: { at: now, nuances: [] }, clock: { asleep: true, sleepiness: 0.95 } }, now)
  assert.match(sleepy, /睡醒迷糊/)

  const excitedLingering = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: {}, mood: 0 }, experience: { at: now, nuances: [], lingering: { kind: 'excited', level: 0.6, at: now, soothed: false } }, clock: { asleep: false, sleepiness: 0.1 } }, now)
  assert.match(excitedLingering, /兴奋余韵/)
  assert.match(excitedLingering, /雀跃|兴奋/)

  for (const [dim, re] of [['内疚', /认错|愧疚/], ['羞愧', /脸热|低头/], ['无聊', /没意思|新鲜/], ['思', /走神|余味/], ['惊', /意外|惊讶/]]) {
    const out = composeMoodAnchor({ config: { ...baseCfg, emotionExpression: 'vivid' }, emotion: { dims: { [dim]: 0.25 }, mood: 0 }, experience: { at: now, nuances: [] }, clock: { asleep: false, sleepiness: 0.1 } }, now)
    assert.ok(out.length > 0 && out.length <= 160, `${dim}: ${out}`)
    assert.match(out, re, `${dim}: ${out}`)
    assert.doesNotMatch(out, /顺着当下情绪自然反应/)
  }

  // 全组合压测：13 维 × 3 档 × 7 nuances/叠加 × 5 lingering/soothed/伪造 × sleepy 均 <= 160 且不被省略号硬截断
  const nuanceSets = [[], ...Object.keys(NUANCE_LABELS).map((k) => [k]), ['jealous', 'possessive', 'furious'], ['excited', 'pity', 'flustered']]
  const lingSets = [null, ...Object.keys(LINGERING_LABELS).map((kind) => ({ kind, level: 0.95, at: now, soothed: false })), { kind: 'angry', level: 0, at: now, soothed: true }, { kind: 'fake', level: 0.9, at: now, soothed: false }]
  for (const level of ['vivid', 'natural', 'restrained']) {
    for (const dim of EMOTIONS) {
      for (const nuances of nuanceSets) {
        for (const lingering of lingSets) {
          for (const asleep of [false, true]) {
            const out = composeMoodAnchor({
              config: { ...baseCfg, emotionExpression: level },
              emotion: { dims: { [dim]: 0.92 }, mood: -0.6 },
              experience: { at: now, nuances, about: '小岚暗号红豆', lingering },
              clock: { asleep, sleepiness: asleep ? 0.95 : 0.1 },
            }, now)
            assert.ok(out.length > 0 && out.length <= 160, `${level}/${dim}: len=${out.length} ${out}`)
            assert.ok(!out.endsWith('…'), `不应触发截断: ${level}/${dim} ${out}`)
            for (const s of SENSITIVE) assert.ok(!out.includes(s), out)
            assert.ok(!out.includes('fake'), out)
          }
        }
      }
    }
  }
})

test('判读和本轮反应只读有效私聊余韵，工作、群聊、其他私聊和到期首轮都不带入', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-lingering-'))
  let at = Date.UTC(2026, 0, 10)
  const brain = createBrain({ dataRoot, now: () => at })
  t.after(() => { brain.studio.close(); brain.store.close(); rmSync(dataRoot, {recursive:true, force:true}) })
  Object.assign(brain.config, { modelJudgeEnabled:true, embedMode:'off', sleepEnabled:false, speakEnabled:false })
  const prompts = []
  brain.model.configured = brain.model.connected = () => true
  brain.llm.call = async (prompt, { purpose }) => {
    if (purpose === 'judge') prompts.push(prompt)
    return { ok:true, text:'{"feelings":{},"cues":["观察"]}' }
  }
  const send = (windowId, payload, judged) => brain.receive({windowId, payload, judged})
  await send('rain', '你真笨，闭嘴', { feelings:{怒:1}, nuances:['火大'] })
  await send('other', '在吗')
  await send('onebot-group-guest', '晚上好')
  brain.config.workModeEnabled = true
  await send('rain', '核对表格')
  brain.config.workModeEnabled = false
  await send('rain', '现在呢')
  at += LINGERING_MS
  await send('rain', '没事啦，抱抱你')
  assert.deepEqual(prompts.map(p => p.includes('还没完全消气')), [false, false, false, true, false])
  assert.doesNotMatch(brain.experience.view('rain').reason, /被对方哄住/)
  assert.doesNotMatch(prompts.slice(0,2).join(''), /你真笨|闭嘴/)

  // 等待模型期间进入工作模式，不能继续采纳带有旧余韵的判读。
  await send('rain', '真让人生气', { feelings:{怒:1}, nuances:['火大'] })
  const before = brain.view().model.judge
  brain.llm.call = async () => {
    brain.config.workModeEnabled = true
    return { ok:true, text:'{"nuances":["吃醋"]}' }
  }
  await send('rain', '再看看')
  assert.equal(brain.config.workModeEnabled, true)
  assert.equal(brain.view().model.judge, before)
})

test('端到端：灵敏度、没哄好跨轮余韵与重启恢复、哄好软化、群聊隔离与模型判读开关', async (t) => {
  const mk = (cfg) => {
    const dir = mkdtempSync(join(tmpdir(), 'lianxi-p1-'))
    writeFileSync(join(dir, 'config.json'), JSON.stringify({
      modelEnabled: false, embedMode: 'off', backupEnabled: false, sleepEnabled: false, speakEnabled: false, ...cfg,
    }))
    return dir
  }

  // 1. 灵敏度倍率对比
  const dLow = mk({ emotionSensitivity: 0.7 })
  const dHigh = mk({ emotionSensitivity: 1.8 })
  const bLow = createBrain({ dataRoot: dLow })
  const bHigh = createBrain({ dataRoot: dHigh })
  t.after(() => { bLow.store.close(); bHigh.store.close(); rmSync(dLow, { recursive: true, force: true }); rmSync(dHigh, { recursive: true, force: true }) })
  await bLow.receive({ windowId: 'priv-a', eventId: '1', payload: '你真笨，烦死你' })
  await bHigh.receive({ windowId: 'priv-a', eventId: '1', payload: '你真笨，烦死你' })
  assert.ok(bHigh.emotion.snapshot().dims.怒 > bLow.emotion.snapshot().dims.怒,
    `高灵敏度怒(${bHigh.emotion.snapshot().dims.怒}) 应高于低灵敏度(${bLow.emotion.snapshot().dims.怒})`)

  // 2. 惹毛 -> 余韵跨轮 -> 群聊隔离 -> 重启恢复 -> 哄好变软
  const dir = mk({ emotionSensitivity: 1.35, emotionExpression: 'vivid' })
  let at = Date.parse('2026-12-22T12:00:00Z')
  let brain = createBrain({ dataRoot: dir, now: () => at })
  t.after(() => { if (brain.store.isOpen) brain.store.close(); rmSync(dir, { recursive: true, force: true }) })

  await brain.receive({ windowId: 'priv-1', eventId: 'e1', payload: '你真笨，闭嘴' })
  const l1 = brain.experience.view('priv-1').lingering
  assert.equal(l1?.kind, 'angry')
  assert.equal(l1?.soothed, false)
  assert.match(brain.cognition.renderMood({ windowId: 'priv-1' }), /还没消气/)

  // 群聊不泄漏私聊余韵，但 renderBrief 依然纯净
  assert.equal(brain.experience.view('onebot-group-999').lingering, undefined)
  assert.equal(brain.cognition.renderBrief({ windowId: 'priv-1', message: '你好' }), '')

  // 普通话题余韵仍在
  at += 60_000
  await brain.receive({ windowId: 'priv-1', eventId: 'e2', payload: '吃了吗' })
  assert.equal(brain.experience.view('priv-1').lingering?.kind, 'angry')

  // 重启恢复
  brain.watchdog.snapshot()
  brain.store.close()
  brain = createBrain({ dataRoot: dir, now: () => at })
  assert.equal(brain.watchdog.restore().ok, true)
  assert.equal(brain.experience.view('priv-1').lingering?.kind, 'angry')

  // 认真道歉/哄好 -> 软化
  at += 60_000
  await brain.receive({ windowId: 'priv-1', eventId: 'e3', payload: '对不起，刚才我话重了，抱抱别生气了' })
  at += 60_000
  await brain.receive({ windowId: 'priv-1', eventId: 'e4', payload: '抱歉啦，真的知道错了' })
  const afterSoothe = brain.experience.view('priv-1').lingering
  assert.ok(!afterSoothe || afterSoothe.soothed === true)

  // 3. modelJudgeEnabled 开关控制是否调用模型 judge
  let judgeCalls = 0
  const jd = mk({ modelEnabled: true, chatModel: 'mock-model', chatApiEndpoint: 'https://mock.invalid/v1', modelJudgeEnabled: false })
  const jb = createBrain({
    dataRoot: jd,
    chatFetch: async () => {
      judgeCalls++
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ choices: [{ message: { content: '{"feelings":{"怒":0.3},"nuances":["吃醋"]}' } }] }) }
    },
  })
  t.after(() => { jb.store.close(); rmSync(jd, { recursive: true, force: true }) })
  await jb.receive({ windowId: 'priv-j', eventId: 'j1', payload: '哦，随你吧' })
  assert.equal(judgeCalls, 0, 'modelJudgeEnabled=false 时不得调用模型判读')
})
