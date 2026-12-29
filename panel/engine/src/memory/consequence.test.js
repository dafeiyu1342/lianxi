// src/memory/consequence.test.js
// 后果学习（规格 2.3，对齐虚穹枢 learning.js）。
//
// 验收点：认出做法 / 预期从实际后果学出来 / 意外 / 心得要够多次够多天 / 过期反应不算。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createConsequence, ACTS, LESSON, SURPRISE } from './consequence.js'

const HOUR = 3600e3
const DAY = 24 * HOUR

test('认出做法：短句 / 反问 / 分条 / 贴代码 / 道歉 / 共情', () => {
  const c = createConsequence()
  assert.deepEqual(c.tagsOf('好'), ['short'])
  assert.ok(c.tagsOf('你觉得呢？').includes('ask'))
  assert.ok(c.tagsOf('1. 第一点\n2. 第二点').includes('list'))
  assert.ok(c.tagsOf('```js\nx\n```').includes('code'))
  assert.ok(c.tagsOf('抱歉，我弄错了').includes('sorry'))
  assert.ok(c.tagsOf('抱抱你，辛苦了').includes('empathy'))
  assert.deepEqual(c.tagsOf(''), [], '空文本认不出')
})

test('act：记下这次怎么做的，返回预期（没试过 = 说不准 = 0）', () => {
  const c = createConsequence({ now: () => 0 })
  const r = c.act('抱歉，我弄错了')
  assert.ok(r, '认得出道歉')
  assert.ok(r.tags.includes('sorry'))
  assert.equal(r.expected, 0, '第一次：说不准')
})

test('consequence：用户反应好 → 预期往正挪；反应坏 → 往负挪', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  c.act('抱歉，我弄错了')
  time.t = 60e3
  const good = c.consequence(0.5)
  assert.equal(good.result, 1, 'scale 2 × 0.5 = 1')
  assert.ok(good.expected === 0)
  // 道歉的预期现在变正了
  assert.ok(c.expect(['sorry']) > 0, `预期变正：${c.expect(['sorry'])}`)

  // 再来一次坏反应
  time.t = 120e3
  c.act('抱歉，又弄错了')
  time.t = 180e3
  c.consequence(-1)
  assert.ok(c.expect(['sorry']) < good.result, '坏反应把预期往下拉')
})

test('consequence：差值够大就是意外（吃惊量 > 0）', () => {
  const time = { t: 0 }
  const surprises = []
  const c = createConsequence({ now: () => time.t, onSurprise: (a) => surprises.push(a) })
  c.act('好')                      // expected = 0
  time.t = 60e3
  c.consequence(1)                 // result = 1，差值 1，surprise = 0.5 ≥ 0.3
  assert.equal(surprises.length, 1, '意外触发')
  assert.ok(surprises[0] > 0, `吃惊量 ${surprises[0]}`)
})

test('consequence：没有上一次做法 / 过期反应 / 反应不是数 → 不算（不硬猜）', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  assert.equal(c.consequence(1), null, '没有上一次做法')

  c.act('好')
  time.t = (LESSON.windowHours + 1) * HOUR      // 过了窗口
  assert.equal(c.consequence(1), null, '太久了的反应不算这次后果')

  c.act('好')
  time.t += 60e3
  assert.equal(c.consequence('不是数'), null, '非数字不算')
})

test('心得：不够多次 / 不够多天 就不叫心得', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  // 同一天试 2 次（LESSON.uses=3，不够）
  for (let i = 0; i < 2; i++) {
    c.act('抱歉，我弄错了')
    time.t += 60e3
    c.consequence(1)
  }
  assert.equal(c.lessons().length, 0, '只试过 2 次，还不算心得')

  // 再试一次，凑够 3 次但都在同一天（LESSON.days=2，不够）
  c.act('抱歉，我弄错了')
  time.t += 60e3
  c.consequence(1)
  assert.equal(c.lessons().length, 0, '都在同一天，还不够格')
})

test('心得：够多次 + 分在好几天 + 预期明确 → 长成心得', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  // 3 次，分在 3 天，都是好反应（道歉让人满意）
  for (let day = 0; day < 3; day++) {
    time.t = day * DAY
    c.act('抱歉，我弄错了')
    time.t += 60e3
    c.consequence(1)
  }
  // 「抱歉，我弄错了」不到 80 字，同时认成 short 和 sorry 两种做法，各长一条
  const sorry = c.lessons().find((l) => l.tag === 'sorry')
  assert.ok(sorry, '道歉长成了心得')
  assert.ok(sorry.value > 0, '正向心得')
  assert.match(sorry.text, /多半让人满意/)
  assert.equal(sorry.days, 3)
})

test('心得会不灵：预期回到模糊，心得就消失', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  for (let day = 0; day < 3; day++) {
    time.t = day * DAY
    c.act('抱歉，我弄错了')
    time.t += 60e3
    c.consequence(1)
  }
  assert.ok(c.lessons().some((l) => l.tag === 'sorry'))
  // 之后连着几次坏反应，把预期拉回模糊
  for (let i = 0; i < 6; i++) {
    time.t += DAY
    c.act('抱歉，我弄错了')
    time.t += 60e3
    c.consequence(-1)
  }
  assert.ok(!c.lessons().some((l) => l.tag === 'sorry' && l.value > 0), '正向心得不灵了')
})

test('习惯清单：统计用过哪些做法（不看好坏）+ 各自的预期', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  c.act('好')
  c.act('好')
  time.t += 60e3
  c.consequence(1)
  const habits = c.habits()
  const short = habits.find((h) => h.tag === 'short')
  assert.ok(short, '简短回答进了习惯清单')
  assert.ok(short.used >= 2, `用了 ${short.used} 次`)
  assert.ok(typeof short.expect === 'number', '带预期后果（摘要 2.3 的关键）')
})

test('进快照、能恢复（学到的预期不丢）', () => {
  const time = { t: 0 }
  const c = createConsequence({ now: () => time.t })
  for (let day = 0; day < 3; day++) {
    time.t = day * DAY
    c.act('抱歉，我弄错了')
    time.t += 60e3
    c.consequence(1)
  }
  const snap = c.state()
  const restored = createConsequence({ now: () => time.t })
  restored.loadState(JSON.parse(JSON.stringify(snap)))
  assert.ok(restored.lessons().some((l) => l.tag === 'sorry'), '恢复后心得还在')
  assert.ok(restored.expect(['sorry']) > 0, '恢复后预期还在')
})

test('ACTS 覆盖虚穹枢的做法清单（去掉工具类，鲢汐没有工具上下文）', () => {
  const tags = ACTS.map((a) => a.tag)
  for (const t of ['short', 'medium', 'long', 'ask', 'list', 'code', 'sorry', 'joke', 'empathy', 'advise', 'tease', 'feelings', 'unsure']) {
    assert.ok(tags.includes(t), `有 ${t}`)
  }
})

test('drop：反应不带好坏 → 放掉这次做法，不算试过、不动预期；之后的反应不再认领它', () => {
  let t = 0
  const c = createConsequence({ now: () => t })
  c.act('抱歉，我弄错了')
  assert.equal(c.pending(), true)
  assert.equal(c.drop(), true, '放掉了一次')
  assert.equal(c.pending(), false)
  assert.equal(c.expect(['sorry']), 0, '没动预期')
  t += HOUR
  assert.equal(c.consequence(0.5), null, '放掉之后，后面的反应没有可结算的做法')
  assert.equal(c.habits().find((h) => h.tag === 'sorry').expect, null, '没试过（n=0）：习惯里仍是「用过但没有预期」')
  assert.equal(c.drop(), false, '没有东西可放返回 false')
})

test('会话 scope：待回应动作互相隔离，状态恢复保留 scope，公开快照不含 scope', () => {
  const time = { t: 1000 }
  const c = createConsequence({ now: () => time.t })
  const scopeA = 'a'.repeat(64)
  const scopeB = 'b'.repeat(64)
  c.act('抱歉，我弄错了', scopeA)
  time.t += 1000
  c.act('```js\nconst x = 1\n```', scopeB)
  assert.equal(c.pending(), true, 'pending() 汇总所有 scope')
  assert.equal(c.pendingAt(scopeA), 1000)
  assert.equal(c.pendingAt(scopeB), 2000)
  assert.equal(c.pendingAt(), null, '旧 null scope 独立')
  assert.doesNotMatch(JSON.stringify(c.snapshot()), /a{64}|b{64}/, '公开视图不带 scope')

  const restored = createConsequence({ now: () => time.t })
  restored.loadState(JSON.parse(JSON.stringify(c.state())))
  assert.equal(restored.pendingAt(scopeA), 1000)
  assert.equal(restored.pendingAt(scopeB), 2000)
  assert.equal(restored.consequence(0.5, scopeB).tags.includes('code'), true)
  assert.equal(restored.expect(['sorry']), 0, 'B 的反应不能更新 A 的道歉做法')
  assert.equal(restored.pendingAt(scopeA), 1000)
  assert.equal(restored.drop(scopeA), true)
  assert.equal(restored.pending(), false)
})

test('快照兼容：旧 lastAct 只恢复到 null scope', () => {
  let t = 60e3
  const c = createConsequence({ now: () => t })
  c.loadState({
    acts: {},
    lastAct: { tags: ['short'], at: 1000, expected: 0 },
    fadedAt: 0,
  })
  assert.equal(c.pendingAt(), 1000)
  assert.equal(c.pendingAt('a'.repeat(64)), null)
  assert.equal(c.consequence(0.5, 'a'.repeat(64)), null, '有 scope 的回应不能结算旧 null 记录')
  assert.equal(c.pending(), true)
  assert.ok(c.consequence(0.5), '旧调用可结算旧 null 记录')
  assert.equal(c.pending(), false)
})

test('会话 scope：最多保留最近 100 份 pending', () => {
  const c = createConsequence({ now: () => 1 })
  const scopes = Array.from({ length: 101 }, (_, i) => `scope-${i}`)
  for (const scope of scopes) c.act('好', scope)
  assert.equal(c.pending(), true)
  assert.equal(c.pendingAt(scopes[0]), null, '最早的 scope 被淘汰')
  assert.equal(c.pendingAt(scopes[100]), 1)
  assert.equal(c.state().pendingActs.length, 100)
})

// ---- 防僵化：预期随时间淡化 ----

/** 让「道歉」得到 k 次好反应、分在不同天，长成一条心得。返回 [c, setNow]。 */
function learnedSorry(k = 4) {
  let t = 0
  const c = createConsequence({ now: () => t })
  for (let i = 0; i < k; i++) {
    c.act('抱歉，我弄错了')
    c.consequence(0.5)
    t += DAY
  }
  return [c, (x) => { t = x }, () => t]
}

test('fade：第一次只记起点，不动；没过时间 / 时钟倒退也不动', () => {
  const [c, setNow, nowOf] = learnedSorry()
  const v0 = c.expect(['sorry'])
  assert.deepEqual(c.fade(), { days: 0, faded: 0 }, '第一次：只记起点')
  assert.equal(c.expect(['sorry']), v0)
  assert.deepEqual(c.fade(), { days: 0, faded: 0 }, '没过时间')
  setNow(nowOf() - 5 * DAY)
  assert.deepEqual(c.fade(), { days: 0, faded: 0 }, '时钟倒退：不动')
  assert.equal(c.expect(['sorry']), v0)
})

test('fade：过一个半衰期，预期淡一半；已有的心得随之失效（很久没印证，不再当真）', () => {
  const [c, setNow, nowOf] = learnedSorry(5)
  assert.ok(c.lessons().some((l) => l.tag === 'sorry'), '起初是条心得')
  const v0 = c.expect(['sorry'])
  c.fade()                                          // 记起点
  setNow(nowOf() + LESSON.halfLifeDays * DAY)
  const r = c.fade()
  assert.ok(r.faded >= 1)
  assert.ok(Math.abs(c.expect(['sorry']) - v0 / 2) < 0.02, `淡了一半：${v0} → ${c.expect(['sorry'])}`)
  assert.ok(!c.lessons().some((l) => l.tag === 'sorry'), '预期回到不够明确，心得没了')
  // 试过几回、分在几天是事实，不因时间淡掉
  assert.equal(c.habits().find((h) => h.tag === 'sorry').used, 5)
})

test('fade：淡化之后，新的反应照样能把预期推回来（淡化不是遗忘开关）', () => {
  const [c, setNow, nowOf] = learnedSorry(5)
  c.fade()
  setNow(nowOf() + 3 * LESSON.halfLifeDays * DAY)
  c.fade()
  assert.ok(Math.abs(c.expect(['sorry'])) < 0.15, '三个半衰期后几乎说不准了')
  for (let i = 0; i < 4; i++) { c.act('抱歉'); c.consequence(-0.4); setNow(nowOf() + DAY) }
  assert.ok(c.expect(['sorry']) < 0, '环境变了：新的难受反应改写了旧结论（value 可更新）')
})

test('fade：没试过的做法（n=0）、预期恰好为 0 的，不动；半衰期内每天淡一点是连续的', () => {
  let t = 0
  const c = createConsequence({ now: () => t })
  c.act('抱歉，我弄错了')                            // 只用过，没结算过 → n=0
  c.fade(); t += 90 * DAY
  assert.deepEqual(c.fade(), { days: 90, faded: 0 })
  assert.equal(c.habits()[0].expect, null)
})

test('fade：起点进快照，重启后接着算（关机那段也该淡）；坏的 fadedAt 当没有', () => {
  const [c, setNow, nowOf] = learnedSorry(5)
  c.fade()
  const saved = JSON.parse(JSON.stringify(c.state()))
  assert.equal(typeof saved.fadedAt, 'number')
  const t0 = nowOf()
  let t = t0 + LESSON.halfLifeDays * DAY
  const d = createConsequence({ now: () => t })
  d.loadState(saved)
  const before = d.expect(['sorry'])
  assert.ok(d.fade().faded >= 1, '重启后第一次 fade 就把关机期间的时间算上')
  assert.ok(d.expect(['sorry']) < before)
  for (const bad of [null, 'x', NaN, undefined, {}]) {
    const e = createConsequence({ now: () => t })
    e.loadState({ ...saved, fadedAt: bad })
    assert.deepEqual(e.fade(), { days: 0, faded: 0 }, `fadedAt=${String(bad)}：当没有，只记起点`)
  }
})

test('fade：逐日淡化、中途重启与一次跨过半衰期一致，小幅变化不会丢失', () => {
  function run(sign, step) {
    let t = 0
    const make = () => createConsequence({ now: () => t })
    let c = make()
    c.act('好')
    c.consequence(sign * .5)
    assert.equal(c.expect(['short']), sign * .3)
    c.fade()
    while (t < LESSON.halfLifeDays * DAY) {
      t += step * DAY
      c.fade()
      if (t === LESSON.halfLifeDays * DAY / 2) {
        const saved = c.state()
        c = make()
        c.loadState(saved)
      }
    }
    return c
  }
  for (const sign of [1, -1]) {
    const daily = run(sign, 1)
    const once = run(sign, LESSON.halfLifeDays)
    assert.equal(daily.expect(['short']), sign * .15)
    assert.deepEqual(daily.snapshot(), once.snapshot())
    assert.ok(Math.abs(daily.state().acts.short.v - once.state().acts.short.v) < 1e-12)
    assert.equal(daily.act('好').expected, sign * .15)
  }
})

test('fade：小数留在快照，习惯、心得和下一句预期仍显示两位精度', () => {
  const [c, setNow, nowOf] = learnedSorry(5)
  c.fade()
  setNow(nowOf() + DAY)
  c.fade()
  const expected = c.expect(['sorry'])
  assert.notEqual(c.state().acts.sorry.v, expected)
  assert.equal(c.habits().find(h => h.tag === 'sorry').expect, expected)
  assert.equal(c.lessons().find(l => l.tag === 'sorry').value, expected)
  assert.equal(c.act('抱歉').expected, expected)
})

test('fade：显示为 0.50 的门槛下方预期不能获得心得资格', () => {
  const [c, setNow, nowOf] = learnedSorry(5)
  c.fade()
  const days = LESSON.halfLifeDays * Math.log2(c.expect(['sorry']) / (LESSON.at - .001))
  setNow(nowOf() + days * DAY)
  c.fade()
  assert.equal(c.expect(['sorry']), LESSON.at)
  assert.equal(c.lessons().some(l => l.tag === 'sorry'), false)
})
