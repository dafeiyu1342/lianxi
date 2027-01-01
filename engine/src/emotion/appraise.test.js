// src/emotion/appraise.test.js
// 听到一句话的感受判断（规格 2.5）：规则版 + 模型接口（judged）。
//
// 规则版要的是「少犯傻」：不拿一个字当触发、会看否定、分得清对她还是对别的事。
// 接口要的是：模型/宿主传 judged 进来，规则版整个不跑，下游照常。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appraiseText, normalizeJudged, aboutOf, toHerView } from './appraise.js'
import { createBrain } from '../core/brain.js'

const feel = (t) => appraiseText(t).feelings
const none = (t) => assert.deepEqual(feel(t), {}, `「${t}」不该带来感受，实际：${JSON.stringify(feel(t))}`)

test('道歉的方向与受委屈的人分别核对',()=>{
  for (const line of ['刚才我太冲了，让你受委屈了。认真跟你道个歉。','我想给你道个歉。','向你道歉。','刚才让你受了委屈，我跟你道歉。']) {
    const reading=appraiseText(line)
    assert.ok(reading.soothing,line)
    assert.ok(reading.feelings.喜>0 && reading.userFeels.内疚>0,line)
    assert.equal(reading.userFeels.悲,undefined,line)
  }
  for (const line of ['你该向我道个歉','先给我道个歉','你想让我跟你道歉吗？','我没跟你道个歉',
    '她跟你道个歉','他想给你道歉','如果我跟你道个歉呢','我向朋友道个歉','我给你道个歉，行了吧',
    '那要我跟你道个歉？','我不想给你道歉','他说“跟你道个歉”。','我替她跟你道个歉','我给你道歉了还不行吗？']) {
    assert.ok(!appraiseText(line).soothing,line)
  }
  assert.ok(appraiseText('这次我受委屈了。').userFeels.悲>0)
  assert.equal(appraiseText('你受委屈了。').userFeels.悲,undefined)
})

test('规则版：该有感受的有（喜 / 感激 / 恐 / 悲 / 惊 / 思 / 无聊 / 自豪）', () => {
  assert.deepEqual(feel('我爱你呀，抱抱'), { 喜: 0.2, 感激: 0.1 })
  assert.equal(feel('我怕炉子烫').恐, 0.2)
  assert.ok(feel('我今天好难过').悲 > 0)
  assert.ok(feel('谢谢你，辛苦了').感激 >= 0.2)
  assert.ok(feel('我考上了！').喜 > 0)
  assert.ok(feel('居然是真的').惊 > 0)
  assert.ok(feel('晚安').思 > 0)
  assert.ok(feel('好无聊啊').无聊 > 0)
  assert.ok(feel('你真厉害').自豪 > 0)
  assert.ok(feel('我担心明天的考试').忧 > 0)
})

test('不拿一个字当触发：想吃饭 / 天气 / 客气 / 力气 / 恐怕 / 我去吃饭 / 睡眠 都不带来感受（原来的正则会）', () => {
  for (const t of ['我想吃饭', '今天天气不错', '你太客气了', '他很有力气', '恐怕要下雨了', '我去吃饭了', '睡眠质量怎么样', '空气很好', '这个问题想了很久', '刚才回滚了版本', '滚动备份完成']) none(t)
  assert.ok(feel('滚！').怒 > 0)
})

test('否定：不难过 / 没生气 / 不怕 / 并不开心 / 不是很累 → 不算；「别难过」是安慰不是难过', () => {
  for (const t of ['我不难过', '我没生气', '我一点都不怕', '并不开心', '我不是很累', '没有伤心']) none(t)
  const c = feel('别难过')
  assert.equal(c.悲, undefined, '「别难过」不是难过')
  assert.ok(c.感激 > 0, '是在安慰她')
  assert.equal(feel('别担心，没事的').忧, undefined)
})

test('「特别」不是否定（原来「特别」里的「别」会让「特别开心」整句作废）；分别 / 告别 / 区别 也不是', () => {
  assert.ok(feel('特别开心').喜 > 0)
  assert.ok(feel('我特别难过').悲 > 0)
  assert.ok(feel('告别的时候好难过').悲 > 0)
  assert.ok(feel('分别那天我哭了').悲 > 0)
})

test('分得清对她还是对别的事：骂她 → 她委屈生气；用户发牢骚 → 她担心，不跟着生气', () => {
  const insult = appraiseText('你真笨')
  assert.ok(insult.feelings.悲 > 0 && insult.feelings.怒 > 0)
  assert.equal(insult.about, '被骂')
  const vent = appraiseText('烦死了，又加班')
  assert.equal(vent.feelings.怒, undefined, '用户烦的是加班，不是她')
  assert.ok(vent.feelings.忧 > 0)
  assert.ok(vent.userFeels.怒 > 0, '但她看得出用户在生气')
  assert.equal(vent.about, '加班')
})

test('冲着她的几类：说她弄错了 / 说她不在乎 / 夸她 / 感谢', () => {
  const w = appraiseText('你错了，不是这样')
  assert.ok(w.feelings.羞愧 > 0)
  assert.equal(w.corrected, true)
  const r = appraiseText('你是不是不爱我了')
  assert.ok(r.feelings.内疚 > 0 && r.feelings.忧 > 0)
  assert.equal(r.about, '被说不在乎')
  assert.equal(appraiseText('你真厉害').about, '被夸')
  assert.equal(appraiseText('谢谢你').about, '被感谢')
  assert.equal(appraiseText('今天天气好').corrected, false)
})

test('道歉规则：对方道歉给出温和正向与内疚线索；否定不触发且不抢「你错了」', () => {
  const a1 = appraiseText('刚才我话重了，对不起')
  assert.ok(a1.feelings.感激 > 0 && a1.feelings.喜 > 0)
  assert.ok(a1.userFeels.内疚 > 0)
  assert.equal(a1.about, '收到道歉')
  assert.equal(a1.corrected, false)
  const a2 = appraiseText('抱歉，是我不对')
  assert.ok(a2.feelings.感激 > 0)
  assert.equal(a2.corrected, false)
  assert.deepEqual(appraiseText('别不好意思').feelings, {})
  const w = appraiseText('你错了，不是这样')
  assert.equal(w.corrected, true)
  assert.ok(w.feelings.羞愧 > 0)
})

test('程度：特别 > 平常 > 有点；连着的感叹号再放大一点；一维最多 0.4', () => {
  const k = (t) => feel(t).悲
  assert.ok(k('特别难过') > k('难过'))
  assert.ok(k('难过') > k('有点难过'))
  assert.ok(feel('开心！！！').喜 > feel('开心').喜)
  assert.ok(feel('特别特别超级非常开心！！！！').喜 <= 0.4)
})

test('用户情绪（userFeels）：规则版也读，用来按熟悉程度传染一点过来', () => {
  assert.ok(appraiseText('我好难过').userFeels.悲 > 0.5)
  assert.ok(appraiseText('我考上了！').userFeels.喜 > 0.5)
  assert.deepEqual(appraiseText('今天天气不错').userFeels, {})
})

test('同一句话里有好几个触发：各维取最大，不叠加；被前一条占了的字不被后一条重复算', () => {
  const j = appraiseText('我好怕，又担心，还很难过')
  assert.ok(j.feelings.恐 > 0 && j.feelings.忧 > 0 && j.feelings.悲 > 0)
  const j2 = appraiseText('我爱你，爱你，爱你')
  assert.equal(j2.feelings.喜, 0.2, '重复不叠加')
  const j3 = appraiseText('你是不是不爱我了')
  assert.equal(j3.feelings.孤单, undefined, '「不理我」那类被「不爱我」占了，不重复算孤单')
})

// ---- about ----

test('about：提取「那件事」，不是整句话', () => {
  const about = (t) => appraiseText(t).about
  assert.equal(about('我怕炉子烫'), '炉子烫', '去掉触发词和头上的「我」')
  assert.equal(about('我今天被老板骂了，好难过'), '被老板骂', '事在前一小句')
  assert.equal(about('烦死了，又加班'), '加班', '事在后一小句')
  assert.equal(about('我爱你呀，抱抱'), '被喜欢', '没有别的事，用标签')
  assert.equal(about('我好怕'), '你好怕', '没有事也没有标签：用整句，视角换成她的')
  assert.equal(about('真的假的？居然这样'), '没想到的事', '剩下的是「这样」之类的指代，不算事')
  assert.equal(about('今天天气不错'), '', '没带来感受就没有 about')
  assert.ok(about('我今天特别难过因为' + '很长的原因'.repeat(20)).length <= 14, '最多 14 个字')
})

test('about 是她的视角：你↔我互换（「你们 / 我们」不动）', () => {
  assert.equal(toHerView('你错了'), '我错了')
  assert.equal(toHerView('我爱你'), '你爱我')
  assert.equal(toHerView('我们去你家'), '我们去我家')
  assert.equal(toHerView('您好'), '我好')
  assert.equal(toHerView('你们好'), '你们好')
})

test('about 的健壮：空 / 只有标点 / 只有表情 / 没有命中', () => {
  assert.equal(aboutOf('', []), '')
  assert.equal(aboutOf('！！！', []), '')
  assert.doesNotThrow(() => aboutOf('😭😭😭', []))
  assert.doesNotThrow(() => aboutOf('难过', [{ index: 99, text: '难过' }]), '命中位置越界')
  for (const t of ['', '   ', '😭', '！！', '\n\n', null, undefined, 123]) assert.doesNotThrow(() => appraiseText(t), String(t))
})

test('很长的输入不会卡（没有灾难性回溯）', () => {
  const t0 = Date.now()
  appraiseText('我'.repeat(100000) + '难过')
  appraiseText('不'.repeat(50000) + '开心')
  appraiseText('哈'.repeat(100000))
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0}ms`)
})

// ---- 外面传进来的 judged ----

test('normalizeJudged：只认已知情绪名、夹到 0~1、文字截断、列表限长；不是对象返回 null（退回规则版）', () => {
  const j = normalizeJudged({
    feelings: { 喜: 0.5, 惊: 9, 愤怒: 1, 悲: -1, 怒: 'x', 忧: NaN, 恐: '0.3' },
    user_feels: { 悲: 0.7, 乱写: 1 },
    about: 'a'.repeat(200), why: '因为', hold: 1, corrected: 'yes',
    cues: ['猫', '', '  狗  ', 'x'.repeat(50), ...Array(20).fill('词')],
    wants: ['一', '二', '三', '四'], got: 'not a list',
  })
  assert.deepEqual(j.feelings, { 喜: 0.5, 惊: 1, 恐: 0.3 }, '未知名 / 负数 / 非数 都丢掉，超 1 夹到 1，数字字符串认')
  assert.deepEqual(j.userFeels, { 悲: 0.7 }, 'snake_case 的 user_feels 也认')
  assert.equal(j.about.length, 60)
  assert.equal(j.hold, true)
  assert.equal(j.corrected, true)
  assert.equal(j.cues.length, 8)
  assert.equal(j.cues[0], '猫')
  assert.equal(j.cues[1], '狗', '空的丢掉、两头空白去掉')
  assert.equal(j.cues[2].length, 20)
  assert.equal(j.wants.length, 3)
  assert.deepEqual(j.got, [])
  assert.equal(j.source, 'model')
  for (const bad of [null, undefined, 'x', 42, [], true]) assert.equal(normalizeJudged(bad), null, String(bad))
  assert.deepEqual(normalizeJudged({}).feelings, {}, '空对象是「模型说没感觉」，不是「没判」')
})

// ---- 接进 brain ----

const withBrain = async (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-appraise-'))
  try { return await fn(createBrain({ dataRoot: dir }), dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('接线：同一件事换个说法，聚合到同一条「在乎」上（原来每句话都是一条新的）', () => withBrain(async (brain) => {
  await brain.receive({ windowId: 'A', payload: '我怕炉子烫' })
  await brain.receive({ windowId: 'A', payload: '真的好怕炉子啊！' })
  await brain.receive({ windowId: 'A', payload: '又怕炉子烫着' })
  const cares = brain.psyche.caresView()
  assert.equal(cares.length, 1, `三种说法是同一件事：${JSON.stringify(cares.map((c) => c.text))}`)
  assert.equal(cares[0].n, 3)
}))

test('接线：没传 judged → 走规则，计数在 rules；status().model 显示未接模型', () => withBrain(async (brain) => {
  // 接口在扩容（真实模型接入加了 enabled / configured / provider / endpoint 这些字段）：
  // 这里只钉住「接通状态」这件事，不去枚举整份状态——但 rules 这些计数器必须还在，下面几行就是在用它们
  const m0 = brain.status().model
  assert.equal(m0.rules, 0)
  assert.equal(m0.judge, 0)
  assert.equal(m0.connected, false)
  assert.equal(m0.configured, false, '没配密钥没填模型名：不算配好')
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱' })
  const m = brain.status().model
  assert.equal(m.rules, 1)
  assert.equal(m.judge, 0)
  assert.equal(m.connected, false)
}))

test('接线：传了 judged → 用它，规则版不跑——哪怕文字里有触发词，模型说「没感觉」就是没感觉', () => withBrain(async (brain) => {
  const joy0 = brain.emotion.snapshot().dims.喜
  await brain.receive({ windowId: 'A', payload: '我爱你呀，抱抱', judged: { feelings: {} } })
  assert.equal(brain.emotion.snapshot().dims.喜, joy0, '模型说没感觉，规则不替它加')
  assert.deepEqual(brain.psyche.caresView(), [], '没动情就没有在乎')
  // 反过来：文字里什么都没有，模型说有惊
  await brain.receive({ windowId: 'A', payload: '嗯', judged: { feelings: { 惊: 0.3 }, about: '她突然问起这个' } })
  assert.ok(brain.emotion.snapshot().dims.惊 > 0)
  assert.equal(brain.psyche.caresView()[0].text, '她突然问起这个', '在乎的是模型说的那件事')
  const m = brain.status().model
  assert.equal(m.judge, 2)
  assert.equal(m.rules, 0)
  // connected 只说「这个引擎自己接上的模型」（model.enabled/connected）。
  // 这句测的「judged 是外面递进来的判定」——宿主接线层直接喂判定，和引擎有没有接模型是两件事，
  // 所以这里不再断言 connected。真正的接通语义在 src/core/model.test.js 里钉。
}))

test('接线：judged 是垃圾（字符串 / null / 乱写）→ 当没传，退回规则版，不崩', () => withBrain(async (brain) => {
  for (const bad of ['乱写', null, 42, []]) {
    await assert.doesNotReject(brain.receive({ windowId: 'A', payload: '我怕炉子烫', judged: bad }))
  }
  assert.equal(brain.status().model.judge, 0)
  assert.equal(brain.status().model.rules, 4)
}))

test('接线：judged.hold=true → 难受的感受被压住一部分（花意志力，最低保留 30%）', () => withBrain(async (brain, dir) => {
  const other = createBrain({ dataRoot: mkdtempSync(join(tmpdir(), 'lianxi-appraise-')) })
  await brain.receive({ windowId: 'A', payload: '嗯', judged: { feelings: { 悲: 0.4 } } })
  await other.receive({ windowId: 'A', payload: '嗯', judged: { feelings: { 悲: 0.4 }, hold: true } })
  const free = brain.emotion.snapshot().dims.悲
  const held = other.emotion.snapshot().dims.悲
  assert.ok(held < free, `压住了：${held} < ${free}`)
  assert.ok(held >= free * 0.3 - 0.01, `最低保留 30%：${held} vs ${free}`)
  assert.equal(other.willpower.remaining() < brain.willpower.remaining(), true, '压抑花了意志力')
}))

test('接线：用户情绪——宿主明确给的 userFeels 优先；没给就用判断读出来的', () => withBrain(async (brain) => {
  const seen = []
  const orig = brain.psyche.contagion
  brain.psyche.contagion = (x) => { seen.push(x); return orig(x) }
  await brain.receive({ windowId: 'A', payload: '我好难过' })
  assert.ok(seen[0] && seen[0].悲 > 0.5, '规则读出的用户情绪传过去了')
  await brain.receive({ windowId: 'A', payload: '我好难过', userFeels: { 喜: 1 } })
  assert.deepEqual(seen[1], { 喜: 1 }, '宿主给的优先')
  await brain.receive({ windowId: 'A', payload: '今天天气不错' })
  assert.equal(seen.length, 2, '没读出用户情绪就不传')
}))

test('接线：judged.cues 进「联想」、meaning 进「意思相近」；计数 related / meaning', () => withBrain(async (brain) => {
  const calls = []
  const orig = brain.recaller.surface
  brain.recaller.surface = (msg, opts) => { calls.push(opts); return orig(msg, opts) }
  await brain.receive({ windowId: 'A', payload: '今天吃了鱼', judged: { feelings: {}, cues: ['鱼汤', '海鲜'] }, meaning: async () => [] })
  assert.deepEqual(calls[0].related, ['鱼汤', '海鲜'])
  assert.ok(calls[0].meaning)
  const m = brain.status().model
  assert.equal(m.related, 1)
  assert.equal(m.meaning, 1)
  await brain.receive({ windowId: 'A', payload: '你好' })           // 规则版：没有 cues
  assert.deepEqual(calls[1].related, [])
  assert.equal(brain.status().model.related, 1, '没给就不计')
}))

test('接线：judged.wants 生出想要，judged.got 让想要的得到（退下去）', () => withBrain(async (brain) => {
  await brain.receive({ windowId: 'A', payload: '嗯', judged: { feelings: {}, wants: ['去看海'] } })
  const w = brain.status().loop.desires.find((d) => d.text === '去看海')
  assert.ok(w, '想要的生出来了')
  const before = w.w ?? w.weight ?? w.level
  await brain.receive({ windowId: 'A', payload: '嗯', judged: { feelings: {}, got: ['去看海'] } })
  const after = brain.status().loop.desires.find((d) => d.text === '去看海')
  assert.ok(after, '得到了不会没有')
  assert.ok((after.w ?? after.weight ?? after.level) < before, '但退下去了')
}))

test('接线：睡一觉传了 llm / reframe 才计 retell / reframe；没传不计', () => withBrain(async (brain) => {
  await brain.sleepCycle()
  assert.equal(brain.status().model.retell, 0)
  await brain.sleepCycle({ llm: async () => null })
  await brain.sleepCycle({ reframe: async () => [] })
  const m = brain.status().model
  assert.equal(m.retell, 1)
  assert.equal(m.reframe, 1)
}))
