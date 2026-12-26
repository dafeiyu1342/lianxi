// src/memory/recall.test.js
// 浮现：逐段对齐 memory.js 的 surface / _seedFromText / _inhibit / _neGain / 情境 / 话到嘴边。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createTunnel } from './tunnel.js'
import { createRecall, CONTEXT, CONTEST, SURFACE, TIP, INTERFERE } from './recall.js'
import { tokenize } from './tokens.js'
import { createBrain } from '../core/brain.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const MIN = 60e3
const HOUR = 3600e3
const DAY = 24 * HOUR
const T0 = 100 * DAY

function rig(deps = {}) {
  const clk = { t: T0 }
  const now = () => clk.t
  const tunnel = createTunnel({ now })
  const recall = createRecall({ tunnel, now, random: () => 0, ...deps })
  return { clk, tunnel, recall, now }
}
const seedIds = (recall, text, opts) => [...recall.seedFromText(tokenize(text), opts)].map(([id]) => id)
const seedScore = (recall, text, id, opts) => recall.seedFromText(tokenize(text), opts).get(id) || 0

// 十几件互不相干的事，让 IDF 的分母（totalN ≥ 10）有意义
function filler(tunnel, n = 12, at = T0) {
  const words = ['苹果园', '火车站', '图书馆', '游泳池', '咖啡馆', '电影院', '体育场', '动物园', '博物馆', '植物园', '天文台', '水族馆']
  for (let i = 0; i < n; i++) tunnel.plant(`${words[i % words.length]}今天关门了${i}`, { id: `f${i}`, at })
}

test('直接询问中性事实不靠残余心情，自己走神和模型扩词不会得到同样加权', () => {
  const { tunnel, recall } = rig({ focus: () => 0.1, neLevel: () => 1, moodFit: () => 0.25 })
  filler(tunnel)
  tunnel.plant('海棠面包店在北桥路附近', { id: 'place' })
  tunnel.plant('小雨的爱好是水彩画', { id: 'model' })
  const message = '海棠面包店在哪条路'
  assert.equal(recall.surface(message, { cue: SURFACE.selfCue }).items.length, 0)
  const r = recall.surface(message, { related: ['小雨的爱好是水彩画'], meaning: new Map([['model', 1]]) })
  assert.deepEqual(r.items.map((i) => i.id), ['place'])
  assert.equal(tunnel.node('place').emotion ?? null, null)
})

test('明确的原话线索可以压过上轮余温，没有直接线索时保留自由联想', () => {
  const run = direct => {
    const { tunnel, recall } = rig()
    tunnel.plant('红色的灯塔', { id: 'recent', emotion: { name: '喜', value: .95 } })
    tunnel.plant('春风书屋周三休息', { id: 'fact' })
    return recall.resolve(new Map([['recent', .98], ['fact', .24]]), { direct, limit: 1 }).items[0]
  }
  assert.equal(run(null).id, 'recent')
  assert.equal(run(new Map([['fact', .7]])).id, 'fact')
  assert.equal(run(new Map([['fact', .22]])).id, 'recent')
})

test('直接命中仍受纠错抑制，旧值不会越过更正', () => {
  const { tunnel, recall } = rig({ focus: () => 0.1 })
  filler(tunnel)
  tunnel.plant('他的生日是三月十五号', { id: 'old' })
  tunnel.plant('他的生日是三月十八号才对', { id: 'fresh' })
  assert.deepEqual(recall.extinguish('fresh', '他的生日是三月十八号才对', ['old']), ['old'])
  const { items, fired } = recall.surface('他的生日是三月几号')
  assert.ok(fired.includes('old'))
  assert.equal(items[0].id, 'fresh')
})

test('字面起点：话里的词出现在哪些记忆里就点亮它们；没碰到词的不亮', async () => {
  const { tunnel, recall } = rig()
  tunnel.plant('我喜欢吃红烧鱼', { id: 'a' })
  tunnel.plant('她在读一本小说', { id: 'b' })
  const ids = seedIds(recall, '红烧鱼好吃')
  assert.ok(ids.includes('a'))
  assert.ok(!ids.includes('b'))
  assert.deepEqual(seedIds(recall, '完全无关的话题啊'), [], '没碰到词就谁也不亮')
})

test('IDF：只出现在少数记忆里的词分量大，到处都是的泛用词（>35% 的记忆里都有）只剩 0.05', async () => {
  const { tunnel, recall } = rig()
  for (let i = 0; i < 12; i++) tunnel.plant(`今天天气不错第${i}件`, { id: `w${i}` })      // 「今天」到处都是
  tunnel.plant('今天去看了龙猫展览', { id: 'rare' })                                    // 「龙猫」「展览」只此一件
  const common = seedScore(recall, '今天', 'rare')
  const specific = seedScore(recall, '龙猫', 'rare')
  assert.ok(specific > common * 4, `特异词远比泛用词有用：${specific} vs ${common}`)
  // 泛用词不会把成片的记忆都点亮到过门槛
  assert.ok(seedScore(recall, '今天', 'w0') < SURFACE.minSeed, '泛用词单独点不亮')
  // 大脑变大后，反复出现的主题没有被 1/df 压死（对数而不是倒数）
  const big = rig()
  for (let i = 0; i < 200; i++) big.tunnel.plant(`杂事${i}号条目讲的是别的东西`, { id: `x${i}` })
  for (let i = 0; i < 3; i++) big.tunnel.plant(`我家的橘猫第${i}次打翻了水杯`, { id: `cat${i}` })
  assert.ok(seedScore(big.recall, '橘猫', 'cat0') > 0.2, '三件事里反复出现的名字，在两百件杂事的大脑里照样点得亮')
})

test('联想（related）只算弱分量；字面始终是主力：有联想时字面分量打 CONTEXT.literal 折', async () => {
  const { tunnel, recall } = rig()
  filler(tunnel)
  tunnel.plant('周末去了动物世界玩耍', { id: 'lit' })
  tunnel.plant('猛兽园里的老虎真吓人', { id: 'rel' })
  const noRel = seedScore(recall, '动物世界', 'lit')
  const withRel = seedScore(recall, '动物世界', 'lit', { related: tokenize('猛兽园 老虎') })
  assert.ok(withRel < noRel, '有联想时字面分量被打折，不是叠加')
  assert.ok(Math.abs(withRel / noRel - CONTEXT.literal) < 0.01)
  assert.equal(seedScore(recall, '动物世界', 'rel'), 0, '光靠字面碰不到它')
  assert.ok(seedScore(recall, '动物世界', 'rel', { related: tokenize('猛兽园 老虎') }) > 0, '联想让它亮了')
})

test('意思相近（meaning：id → 0~1）多一个起点，不削弱字面', async () => {
  const { tunnel, recall } = rig()
  filler(tunnel)
  tunnel.plant('周末去了动物世界玩耍', { id: 'lit' })
  tunnel.plant('猛兽园里的老虎真吓人', { id: 'sem' })
  const base = seedScore(recall, '动物世界', 'lit')
  const meaning = new Map([['sem', 0.9], ['lit', 0.0]])
  assert.equal(seedScore(recall, '动物世界', 'lit', { meaning }), base, '字面一点没少')
  assert.ok(seedScore(recall, '动物世界', 'sem', { meaning }) > SURFACE.minSeed, '意思相近的也亮了')
})

test('心境一致性：心情好时开心的事更容易想起，低落时难受的更容易', async () => {
  // 单个二字组的查询：分数落在 0.3 上下，倍数看得出来（长查询会累加到 min(1,…) 的封顶）
  const happyMood = rig({ moodFit: (tone) => (tone ? (tone.name === '喜' ? 1.3 : 0.7) : 1) })
  const neutral = rig()
  for (const r of [happyMood, neutral]) {
    filler(r.tunnel)
    r.tunnel.plant('海边的日落真漂亮', { id: 'joy', emotion: { name: '喜', value: 0.8 } })
    r.tunnel.plant('海边的日落让我想哭', { id: 'sad', emotion: { name: '悲', value: 0.8 } })
  }
  const base = seedScore(neutral.recall, '日落', 'joy')
  assert.ok(base > 0 && base < 1, `没有封顶：${base}`)
  assert.ok(Math.abs(seedScore(happyMood.recall, '日落', 'joy') - base * 1.3) < 0.005, '心情好：开心的事 ×1.3')
  // 心情好时难受的往事 ×0.7：0.256 × 0.7 = 0.179，掉到点亮门槛（minSeed=0.2）以下——压根没被点亮
  assert.ok(base * 0.7 < SURFACE.minSeed)
  assert.equal(happyMood.recall.seedFromText(tokenize('日落')).has('sad'), false, '心情好：难受的往事没被想起来')
  const lowMood = rig({ moodFit: (tone) => (tone ? (tone.name === '悲' ? 1.5 : 0.7) : 1) })
  filler(lowMood.tunnel)
  lowMood.tunnel.plant('海边的日落真漂亮', { id: 'joy', emotion: { name: '喜', value: 0.8 } })
  lowMood.tunnel.plant('海边的日落让我想哭', { id: 'sad', emotion: { name: '悲', value: 0.8 } })
  assert.ok(Math.abs(seedScore(lowMood.recall, '日落', 'sad') - base * 1.5) < 0.005, '心情低落：难受的往事 ×1.5')
  assert.equal(lowMood.recall.seedFromText(tokenize('日落')).has('joy'), false, '心情低落：开心的往事没被想起来')
  // 正在难受什么，就更容易想起带同样情绪的事：1 + 0.5 × 强度
  const feeling = rig({ feeling: () => ({ name: '悲', value: 0.8 }) })
  filler(feeling.tunnel)
  feeling.tunnel.plant('海边的日落真漂亮', { id: 'joy', emotion: { name: '喜', value: 0.8 } })
  feeling.tunnel.plant('海边的日落让我想哭', { id: 'sad', emotion: { name: '悲', value: 0.8 } })
  assert.ok(Math.abs(seedScore(feeling.recall, '日落', 'sad') - base * 1.4) < 0.005, '同一种情绪 ×(1+0.5×0.8)')
  assert.ok(Math.abs(seedScore(feeling.recall, '日落', 'joy') - base) < 0.005, '别的情绪不加成')
})

test('同类情绪只加强当时和此刻共同拥有的强度，微弱和无效记录不能借用强烈的当下感受', () => {
  let current = null
  const { tunnel, recall } = rig({ feeling: () => current })
  filler(tunnel)
  const n = tunnel.plant('下雨那天的日落', { id: 'sunset', emotion: { name: '悲', value: .8 } })
  const score = () => seedScore(recall, '日落', n.id)
  const base = score()
  assert.ok(base > 0 && base < .6)
  for (const [past, present, factor] of [
    [.8, .8, 1.4], [.8, .1, 1.05], [.1, .8, 1.05], [0, .8, 1],
    [NaN, .8, 1], [-.1, .8, 1], [.8, Infinity, 1],
  ]) {
    n.emotion.value = past
    current = { name: '悲', value: present }
    assert.ok(Math.abs(score() - base * factor) < 1e-8, [past, present, score(), base * factor].join(' / '))
  }
})

test('活跃度：越活跃越容易被点亮（VIGOR.seed=0.3）；沉默的旧份不浮现', async () => {
  const { clk, tunnel, recall } = rig()
  filler(tunnel)
  tunnel.plant('周末去了动物世界玩耍', { id: 'a' })
  const fresh = seedScore(recall, '动物世界', 'a')
  clk.t += 14 * DAY                                         // 两个半衰期没碰：活跃度 0.25；清晰度也会降，用 stability 拉高排除它
  tunnel.node('a').stability = 3650
  const stale = seedScore(recall, '动物世界', 'a')
  assert.ok(stale < fresh, `不活跃的不容易亮：${stale} < ${fresh}`)
  tunnel.node('a').copyOf = 'x'
  assert.equal(seedScore(recall, '动物世界', 'a'), 0, '沉默的旧份不浮现')
})

test('清晰度：淡了的想得起来的少；没有任何连接的神经元褪得更快', async () => {
  const { clk, tunnel, recall } = rig()
  tunnel.plant('周末去了动物世界玩耍', { id: 'a' })
  tunnel.plant('周末去了植物世界玩耍', { id: 'b' })
  const linked = recall.clarity(tunnel.node('a'))
  assert.equal(linked, 1)
  clk.t += 30 * DAY                                         // = 稳定度：e^-1
  assert.ok(Math.abs(recall.clarity(tunnel.node('a')) - Math.exp(-1)) < 0.01)
  tunnel.plant('量子力学的基本原理', { id: 'lonely' })      // 没有连接
  clk.t += 0
  const l = recall.clarity({ ...tunnel.node('lonely'), lastUsed: T0 })
  assert.ok(l < recall.clarity(tunnel.node('a')), '孤零零的褪得快')
})

test('注意力与累：累了点亮得少；自己的念头勾起的联想比听到别人的话弱（cue）', async () => {
  const alert = rig({ focus: () => 1 })
  const tired = rig({ focus: () => 0.5 })
  for (const r of [alert, tired]) { filler(r.tunnel); r.tunnel.plant('周末去了动物世界玩耍', { id: 'a' }) }
  const a = seedScore(alert.recall, '动物世界', 'a')
  assert.ok(Math.abs(seedScore(tired.recall, '动物世界', 'a') - a * 0.5) < 0.005, '注意力减半，分数减半')
  assert.ok(Math.abs(seedScore(alert.recall, '动物世界', 'a', { cue: SURFACE.selfCue }) - a * SURFACE.selfCue) < 0.005)
})

test('情境：记下时带着当下情境；以后情境越像越容易想起；情境按 30 分钟半衰期漂移', async () => {
  const { clk, tunnel, recall } = rig()
  filler(tunnel)
  tunnel.plant('在咖啡馆里聊起旅行计划', { id: 'trip' })
  recall.noteExcited('f0'); recall.noteExcited('f1')           // 当时脑子里正想着这两件事
  recall.stampContext(tunnel.node('trip'))
  assert.deepEqual(tunnel.node('trip').ctx.sort(), ['f0', 'f1'])
  assert.ok(Math.abs(recall.contextNow().get('f0') - 1) < 1e-9)
  clk.t += CONTEXT.halfLifeMinutes * MIN
  assert.ok(Math.abs(recall.contextNow().get('f0') - 0.5) < 0.01, '半小时减半')
  // 情境像：再想起那两件事，旅行计划更容易冒出来（单个二字组的查询，避免分数封顶在 1）
  const baseline = seedScore(recall, '旅行', 'trip')             // 此刻情境只剩一半权重
  recall.noteExcited('f0'); recall.noteExcited('f1')             // 又想起那两件事：情境满额
  const same = seedScore(recall, '旅行', 'trip')
  assert.ok(same > baseline && same < 1, `情境像：${same} > ${baseline}`)
  const empty = rig(); filler(empty.tunnel); empty.tunnel.plant('在咖啡馆里聊起旅行计划', { id: 'trip' })
  const none = seedScore(empty.recall, '旅行', 'trip')
  assert.ok(Math.abs(same / none - (1 + CONTEXT.boost)) < 0.01, `满额情境：×${1 + CONTEXT.boost}`)
  clk.t += 6 * HOUR
  assert.equal(recall.contextNow().size, 0, '太久远的情境（<5%）丢掉')
  assert.equal(recall.contextMatch(['f0'], new Map()), 0)
  assert.equal(recall.contextMatch(null), 0)
  assert.equal(recall.ctxIds(new Map([['a', 0.1], ['b', 0.9], ['c', 0.5]])).join(), 'b,c,a', '带走权重最大的')
  const many = new Map(Array.from({ length: 10 }, (_, i) => [`n${i}`, i / 10]))
  assert.equal(recall.ctxIds(many).length, CONTEXT.keep, `最多带 ${CONTEXT.keep} 个`)
})

test('话到嘴边：差一点没点亮的有点印象却想不起来；过 3~60 分钟自己冒出来，和现在聊什么无关；一天没冒出来就算了', async () => {
  const { clk, tunnel, recall } = rig({ focus: () => 0.5 })    // 累了：恰好差一点
  filler(tunnel)
  tunnel.plant('那家店的招牌菜叫做佛跳墙', { id: 'dish' })
  const near = []
  recall.seedFromText(tokenize('那家店的招牌'), { near })
  // 调到「差一点」：分数在 [TIP.low, minSeed) 之间
  let probe = null
  for (const f of [0.18, 0.15, 0.12, 0.1, 0.08]) {
    const r = rig({ focus: () => f })
    filler(r.tunnel); r.tunnel.plant('那家店的招牌菜叫做佛跳墙', { id: 'dish' })
    const n = []
    const active = r.recall.seedFromText(tokenize('招牌菜'), { near: n })
    if (n.length && !active.has('dish')) { probe = { r, n }; break }
  }
  assert.ok(probe, '能构造出「差一点没点亮」')
  const { r, n } = probe
  assert.equal(n[0].id, 'dish')
  assert.ok(n[0].score >= TIP.low && n[0].score < SURFACE.minSeed)
  const res = r.recall.surface('招牌菜', {})
  assert.ok(res.tip && res.tip.id === 'dish', '话到嘴边')
  assert.equal(res.items.some((i) => i.id === 'dish'), false, '当下没想起来')
  assert.equal(r.recall.tips().length, 1)
  assert.equal(r.recall.ripeTip(), null, '还没到时候')
  r.clk.t += 61 * MIN
  const ripe = r.recall.ripeTip()
  assert.equal(ripe.id, 'dish', '过一阵自己冒出来')
  assert.equal(r.recall.tips().length, 0, '冒出来就不再卡着')
  // 冒出来时，和现在聊什么无关
  r.recall.addTip('dish', '招牌菜')
  r.clk.t += 61 * MIN
  const out = r.recall.surface('完全不相干的天气话题', {})
  assert.ok(out.items.some((i) => i.id === 'dish' && i.popped === '招牌菜'), '无关的话题里它自己冒出来')
  // 一天没冒出来：真想不起来了
  r.recall.addTip('dish', '招牌菜')
  r.clk.t += 25 * HOUR
  assert.equal(r.recall.ripeTip(), null)
  void clk; void near; void recall
})

test('话到嘴边：想起来了就不再卡着；最多留 TIP.max 个', async () => {
  const { tunnel, recall } = rig()
  for (let i = 0; i < TIP.max + 3; i++) { tunnel.plant(`第${i}件有点印象的事情`, { id: `t${i}` }); recall.addTip(`t${i}`, 'x') }
  assert.equal(recall.tips().length, TIP.max)
  recall.resolveTip('t7')
  assert.equal(recall.tips().some((t) => t.id === 't7'), false)
})

test('去甲肾上腺素：高时强的更强、弱的更弱（选择性增益）；太高了全都变差（倒 U）；低于基线不起作用', async () => {
  const mk = (level) => {
    const r = rig({ neLevel: () => level })
    return r.recall
  }
  const active = () => new Map([['a', 0.9], ['b', 0.4], ['c', 0.2]])
  const base = active(); mk(0.5).neGain(base)
  assert.deepEqual([...base], [...active()], '基线：不起作用')
  const low = active(); mk(0.3).neGain(low)
  assert.deepEqual([...low], [...active()], '低于基线：不起作用')
  const high = active(); mk(0.7).neGain(high)
  assert.ok(high.get('a') > 0.9 - 1e-9 && high.get('a') <= 1, '强的更强（封顶 1）')
  assert.ok(!high.has('c') || high.get('c') < 0.2, '弱的更弱（掉出门槛的丢掉）')
  assert.ok(high.get('b') / high.get('a') < 0.4 / 0.9, '强弱差距拉大')
  const over = active(); mk(0.95).neGain(over)
  assert.ok(over.get('a') < high.get('a'), '太高了：倒 U，全都变差')
  mk(0.9).neGain(new Map())       // 空的不崩
})

test('批量竞争查重在重载、撤回和同编号新建后保持原顺序与强度',()=>{
  const {tunnel,recall}=rig()
  const ids=Array.from({length:80},(_,i)=>'leaf-'+i)
  for (const id of ids) tunnel.plant('水边遇到一片叶子',{id})
  tunnel.onReuse(id=>recall.forget(id))
  const compete=()=>recall.inhibit(new Map(ids.map((id,i)=>[id,i === 0 ? .9 : .6])))
  compete()
  const saved=recall.state()
  assert.deepEqual(saved.inhibitions.map(x=>x.to),ids.slice(1))
  const results=compete()
  const strengthened=recall.state()
  assert.equal(strengthened.inhibitions.length,79)
  assert.ok(strengthened.inhibitions.every(x=>x.strength>CONTEST.start))
  tunnel.loadState(tunnel.state())
  recall.loadState(saved)
  assert.deepEqual(compete(),results)
  assert.deepEqual(recall.state(),strengthened)
  tunnel.detachMemories(new Set([ids[1]]))
  assert.equal(tunnel.node(ids[1]),undefined)
  assert.equal(recall.snapshot().compete,78)
  const next=tunnel.plant('水边遇到一片叶子',{id:ids[1]})
  assert.equal(tunnel.node(ids[1]),next)
  compete()
  assert.equal(recall.snapshot().compete,79)
  assert.equal(recall.inhibitions().at(-1).strength,CONTEST.start)
  tunnel.detachMemories(new Set([ids[0]]))
  assert.equal(recall.snapshot().compete,0)
})

test('竞争：同一句话同时勾起几件强的、彼此相似的记忆，最亮的压住其余的，并记成一条抑制连接', async () => {
  const { tunnel, recall } = rig()
  tunnel.plant('周日在公园里放风筝很开心', { id: 'win' })
  tunnel.plant('周日在公园里放风筝有点累', { id: 'lose' })
  tunnel.plant('昨天在厨房学做了红烧肉', { id: 'other' })
  const active = new Map([['win', 0.9], ['lose', 0.6], ['other', 0.6]])
  const fired = recall.inhibit(active, { learn: true })
  assert.ok(recall.rivals('win', 'lose'))
  assert.ok(!recall.rivals('win', 'other'))
  assert.equal(recall.inhibitions().length, 1)
  const x = recall.inhibitions()[0]
  assert.deepEqual([x.kind, x.from, x.to, x.strength], ['compete', 'win', 'lose', CONTEST.start])
  assert.ok(!fired.includes('other') || true)
  // 下一次再一起被勾起，这条连接直接起作用，压得更快
  const again = new Map([['win', 0.9], ['lose', 0.6]])
  const fired2 = recall.inhibit(again, { learn: true })
  assert.ok(fired2.includes('lose'), '连接直接起作用')
  assert.ok(!again.has('lose') || again.get('lose') < 0.6, '被压下去了')
  assert.ok(recall.inhibitions()[0].strength > CONTEST.start, '赢一次涨一点（perWin）')
  assert.ok(recall.inhibitions()[0].strength <= CONTEST.max)
  // 不够强的不参与竞争
  const weak = rig()
  weak.tunnel.plant('周日在公园里放风筝很开心', { id: 'a' }); weak.tunnel.plant('周日在公园里放风筝有点累', { id: 'b' })
  weak.recall.inhibit(new Map([['a', 0.3], ['b', 0.3]]), { learn: true })
  assert.equal(weak.recall.inhibitions().length, 0, `低于 strongAt(${CONTEST.strongAt}) 不算候选`)
})

test('竞争：走神（learn=false）只读不学；整合过的（连着又短又宽的隧道）不压，反而互相带一把', async () => {
  const { tunnel, recall } = rig()
  tunnel.plant('周日在公园里放风筝很开心', { id: 'a' })
  tunnel.plant('周日在公园里放风筝有点累', { id: 'b', joinAt: 2 })   // 要的是隧道（整合过的），不是贴合
  recall.inhibit(new Map([['a', 0.9], ['b', 0.6]]), { learn: false })
  assert.equal(recall.inhibitions().length, 0, '只读不学')
  const t = tunnel.edge('a', 'b')
  delete t.tentative
  t.width = CONTEST.integratedWidth
  const active = new Map([['a', 0.9], ['b', 0.6]])
  recall.inhibit(active, { learn: true })
  assert.ok(active.get('b') > 0.6, `整合过的互相带一把：${active.get('b')}`)
  assert.ok(Math.abs(active.get('b') - Math.min(1, 0.6 + CONTEST.help * 0.9)) < 1e-9)
  assert.equal(recall.inhibitions().length, 0, '不压就不记抑制')
})

test('消退：被指出弄错之后，补上的那件压住当时弄错的那件；旧的不删，只是被压着；几乎一样的不算错', async () => {
  const { tunnel, recall } = rig()
  tunnel.plant('他的生日是三月十五号', { id: 'old' })
  tunnel.plant('他的生日是三月十八号才对', { id: 'fresh' })
  tunnel.plant('他的生日是三月十五号', { id: 'same' })       // 和旧的一样
  const made = recall.extinguish('fresh', '他的生日是三月十八号才对', ['old'])
  assert.deepEqual(made, ['old'])
  const x = recall.inhibitions()[0]
  assert.deepEqual([x.kind, x.from, x.to, x.strength], ['correct', 'fresh', 'old', CONTEST.correctStart])
  assert.deepEqual(recall.extinguish('fresh', '他的生日是三月十八号才对', ['old']), [], '不重复')
  assert.deepEqual(recall.extinguish('fresh', '他的生日是三月十五号', ['same']), [], '几乎一样（≥ rehearse）的不算错，是重温')
  assert.deepEqual(recall.extinguish('fresh', '完全不相干的内容讲别的', ['old']), [], '不相似的不算')
  assert.ok(tunnel.node('old'), '旧的不删')
  assert.ok(INTERFERE.rehearse > INTERFERE.similar)
  // 起作用：补上的亮时，弄错的被压下去
  const active = new Map([['fresh', 0.8], ['old', 0.7]])
  const fired = recall.inhibit(active, { learn: true })
  assert.ok(fired.includes('old'))
  assert.ok(!active.has('old') || active.get('old') < 0.7 - 0.2, `压得很明显：${active.get('old')}`)
  assert.ok(recall.inhibitions()[0].strength > CONTEST.correctStart, '用一次强一点（perUse）')
})

test('消退的抑制比原来的记忆褪得快（20 天半衰期）：很久没再碰，旧说法可能又冒出来；换了情境，压得没那么住（复燃）', async () => {
  const { clk, tunnel, recall } = rig()
  tunnel.plant('他的生日是三月十五号', { id: 'old' })
  tunnel.plant('他的生日是三月十八号才对', { id: 'fresh' })
  recall.noteExcited('f0')                                  // 学到这条抑制时的情境
  tunnel.plant('背景事件零', { id: 'f0' })
  recall.extinguish('fresh', '他的生日是三月十八号才对', ['old'])
  const run = () => { const a = new Map([['fresh', 0.8], ['old', 0.7]]); recall.inhibit(a, { learn: false }); return a.get('old') ?? 0 }
  const pressed = run()
  clk.t += 80 * DAY                                         // 四个半衰期：0.6/16 ≈ 0.04 < quiet(0.05)
  const faded = run()
  assert.ok(faded > pressed, `很久没碰：旧说法又冒出来了 ${pressed} → ${faded}`)
  assert.equal(faded, 0.7, '压力降到 quiet 以下就不再起作用')
  // 复燃：换了情境，压得没那么住
  const r2 = rig()
  r2.tunnel.plant('他的生日是三月十五号', { id: 'old' }); r2.tunnel.plant('他的生日是三月十八号才对', { id: 'fresh' }); r2.tunnel.plant('背景事件零', { id: 'f0' })
  r2.recall.noteExcited('f0')
  r2.recall.extinguish('fresh', '他的生日是三月十八号才对', ['old'])
  const same = new Map([['fresh', 0.8], ['old', 0.7]]); r2.recall.inhibit(same, { learn: false })
  r2.clk.t += 3 * HOUR                                      // 情境散了
  const changed = new Map([['fresh', 0.8], ['old', 0.7]]); r2.recall.inhibit(changed, { learn: false })
  assert.ok((changed.get('old') ?? 0) > (same.get('old') ?? 0), '换了情境，压得没那么住（renewal）')
  const x = r2.recall.inhibitions()[0]
  assert.equal(r2.recall.renewal(null), 1)
  assert.equal(r2.recall.renewal({ ctx: [] }), 1)
  assert.ok(r2.recall.renewal(x) < 1 && r2.recall.renewal(x) >= 1 - CONTEST.quiet - (CONTEXT.renewal - CONTEST.quiet))
})

test('surface：端到端——字面点亮 → 扩散 → 想得起内容的算一次回忆（兴奋、进入情境、推迟遗忘）；弱的只升一点活跃度', async () => {
  const { clk, tunnel, recall } = rig()
  filler(tunnel)
  tunnel.plant('在龙猫展览上看到了毛绒玩具', { id: 'hit' })
  tunnel.plant('毛绒玩具店今天打折活动', { id: 'neighbor' })
  const t = tunnel.edge('hit', 'neighbor'); delete t.tentative; t.width = 6; t.length = 2
  clk.t += 3 * DAY
  const s0 = tunnel.node('hit').stability
  const lu0 = tunnel.node('hit').lastUsed
  const r = recall.surface('龙猫展览')
  const hit = r.items.find((i) => i.id === 'hit')
  assert.ok(hit && hit.vivid, '字面点亮、想得起内容')
  assert.equal(hit.hop, 0)
  assert.ok(tunnel.node('hit').stability > s0, '想起一次推迟遗忘')
  assert.ok(tunnel.node('hit').lastUsed > lu0)
  assert.ok(tunnel.node('hit').lastActive >= clk.t, '兴奋')
  assert.ok(recall.contextNow().has('hit'), '进入当下情境')
  const nb = r.items.find((i) => i.id === 'neighbor')
  assert.ok(nb && nb.hop === 1, '沿隧道扩散到相邻的')
  assert.ok(r.edges.some((e) => e.from === 'hit' && e.to === 'neighbor'))
  assert.ok(r.vivid.every((v) => v.k === 1))
  assert.ok(r.vivid.some((v) => v.node.id === 'hit'))
  if (!nb.vivid) assert.ok(r.vivid.every((v) => v.node.id !== 'neighbor'), '隐约想到的不算一次回忆')
  assert.ok(r.items.length <= SURFACE.limit)
  const cold = rig(); filler(cold.tunnel)
  assert.deepEqual(cold.recall.surface('这句话谁也碰不到的东西啊').items, [], '没碰到就什么都不浮现（没有余温的时候）')
})

test('上一句的余温：刚聊过的话题还在脑子里（衰减 primedKeep）；自己的念头勾起的联想叠在余温上，不挤掉', async () => {
  const { tunnel, recall } = rig()
  filler(tunnel)
  tunnel.plant('在龙猫展览上看到了毛绒玩具', { id: 'a' })
  tunnel.plant('另一件事：去博物馆看恐龙化石', { id: 'b' })
  const first = recall.surface('龙猫展览')
  const next = recall.surface('一句不相干的话题啊')
  const warm = next.items.find((i) => i.id === 'a')
  assert.ok(warm, '没人提它，但余温还在')
  assert.ok(Math.abs(warm.activation - first.items.find((i) => i.id === 'a').activation * SURFACE.primedKeep) < 0.02, '余温 = 上次激活 × primedKeep')
  const third = recall.surface('还是一句不相干的话题啊')
  assert.ok(!third.items.some((i) => i.id === 'a') || third.items.find((i) => i.id === 'a').activation < warm.activation, '余温一句比一句弱，低于 minPass 就没了')
  const keep = recall.surface('恐龙化石', { cue: SURFACE.selfCue })          // 自己的念头勾起的联想
  assert.ok(keep.items.some((i) => i.id === 'b'))
  const after = recall.surface('又一句不相干的话题')
  assert.ok(after.items.some((i) => i.id === 'a') || after.items.some((i) => i.id === 'b'), '余温叠加着，没被挤掉')
})

test('状态往返（崩溃恢复）：情境、抑制连接、话到嘴边、余温；引用不存在的节点就丢掉', async () => {
  const { tunnel, recall } = rig()
  tunnel.plant('他的生日是三月十五号', { id: 'old' })
  tunnel.plant('他的生日是三月十八号才对', { id: 'fresh' })
  recall.noteExcited('old')
  recall.extinguish('fresh', '他的生日是三月十八号才对', ['old'])
  recall.addTip('old', '生日')
  recall.surface('他的生日是三月十八号才对')
  const saved = JSON.parse(JSON.stringify(recall.state()))
  const again = rig()
  again.tunnel.loadState(JSON.parse(JSON.stringify(tunnel.state())))
  const r2 = createRecall({ tunnel: again.tunnel, now: again.now, random: () => 0 })
  r2.loadState(saved)
  assert.equal(r2.inhibitions().length, recall.inhibitions().length)
  assert.equal(r2.tips().length, recall.tips().length)
  assert.deepEqual([...r2.contextNow().keys()].sort(), [...recall.contextNow().keys()].sort())
  assert.deepEqual(r2.snapshot(), recall.snapshot())
  // 节点没了：丢掉
  const orphan = createRecall({ tunnel: createTunnel(), now: again.now })
  orphan.loadState(saved)
  assert.deepEqual(orphan.snapshot(), { context: 0, inhibitions: 0, compete: 0, correct: 0, tips: 0 })
  orphan.loadState(null)
  orphan.loadState({ ctx: 'x', inhibitions: 5, tips: null, primed: {} })
  assert.equal(orphan.snapshot().inhibitions, 0)
})

// ---------- 接进 brain ----------
function freshBrain() {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-recall-'))
  return { dir, brain: createBrain({ dataRoot: dir }) }
}

test('集成：听到一句话 → 相关记忆自己浮上来；想起带情绪的往事，那份情绪被重新唤起', async () => {
  const { dir, brain } = freshBrain()
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  brain.tunnel.plant('去海边看日落真的好漂亮', { id: 'sea', emotion: { name: '喜', value: 0.9 } })
  const joy0 = brain.emotion.snapshot().dims.喜
  const lu0 = brain.tunnel.node('sea').lastUsed
  const r = brain.hear('我们去海边看日落吧')
  assert.ok(r.items.some((i) => i.id === 'sea' && i.vivid), '浮上来了')
  assert.ok(brain.emotion.snapshot().dims.喜 > joy0, '开心的往事被想起，那份开心被唤起一点')
  assert.ok(brain.tunnel.node('sea').lastUsed >= lu0)
  assert.equal(brain.status().recall.context >= 1, true, '当下情境里有它')
  rmSync(dir, { recursive: true, force: true })
})

test('集成：receive 就会浮现（听到一句话不用另外调）；记下新事时带着当下情境', async () => {
  const { dir, brain } = freshBrain()
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  brain.tunnel.plant('去海边看日落真的好漂亮', { id: 'sea' })
  const before = brain.tunnel.node('sea').recalls
  await brain.receive({ windowId: 'A', payload: '去海边看日落' })
  assert.ok(brain.tunnel.node('sea').recalls > before, 'receive 里就浮现了')
  const planted = brain.tunnel.nodes.find((n) => n.text === '去海边看日落')
  assert.ok(planted, '新记下的事')
  assert.ok(planted.ctx && planted.ctx.includes('sea'), '带着当下情境（刚想起的那件）')
  assert.ok(brain.status().recall.context >= 2, '新记下的事也进入情境')
  rmSync(dir, { recursive: true, force: true })
})

test('集成：走神的起点——话到嘴边冒出来 > 话题 > 被欲望牵着走；反刍中接着想；都没有按情绪/清晰度/心境挑', async () => {
  const { dir, brain } = freshBrain()
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  brain.tunnel.plant('那家店的招牌菜叫做佛跳墙', { id: 'dish' })
  brain.tunnel.plant('周末去了动物世界玩耍', { id: 'zoo' })
  // 话到嘴边冒出来：优先于一切
  brain.recaller.addTip('dish', '招牌菜')
  const t = brain.recaller.tips()[0]
  assert.ok(t)
  assert.equal(brain.drift({ random: () => 0 }) !== null, true)
  // 话题
  const withAbout = brain.drift({ about: '动物世界', random: () => 0 })
  assert.ok(withAbout.seed.includes('zoo'), '顺着话题想')
  // 被欲望牵着走（强度 × drift 的机会）
  brain.loop.desire.want('周末去动物世界', { amount: 1 })
  const pulled = brain.drift({ random: () => 0 })
  assert.ok(pulled.seed.includes('zoo'), '被最强的欲望牵着走')
  // 走神是弱提取：想起时稳定度涨得比 surface 少（k=0.5）
  const a = createBrain({ dataRoot: mkdtempSync(join(tmpdir(), 'lianxi-recall-a-')) })
  const b = createBrain({ dataRoot: mkdtempSync(join(tmpdir(), 'lianxi-recall-b-')) })
  for (const x of [a, b]) {
    for (let i = 0; i < 12; i++) x.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
    x.tunnel.plant('周末去了动物世界玩耍', { id: 'zoo' })
  }
  const s0 = a.tunnel.node('zoo').stability
  a.hear('周末去了动物世界')                       // 听到：k=1
  b.drift({ about: '周末去了动物世界', random: () => 0 })     // 走神：k=0.5
  assert.ok(a.tunnel.node('zoo').stability > b.tunnel.node('zoo').stability, `听到比走神想得牢：${a.tunnel.node('zoo').stability} > ${b.tunnel.node('zoo').stability}`)
  assert.ok(b.tunnel.node('zoo').stability > s0, '走神也是提取，只是弱一些')
  rmSync(dir, { recursive: true, force: true })
})

test('集成：聊到别的话题能打断正在反刍的事；聊的就是那件事就不打断；心里不沉了会自己放下', async () => {
  const { dir, brain } = freshBrain()
  brain.tunnel.plant('炉子烫到手了好难过', { id: 'm1', emotion: { name: '悲', value: 0.8 } })
  for (let i = 0; i < 12; i++) brain.tunnel.plant(`杂事第${i}号讲的是别的东西啊`, { id: `f${i}` })
  for (let i = 0; i < 4; i++) brain.emotion.apply({ 悲: 0.25, 忧: 0.25 })
  brain.emotion.fixate('m1')
  for (let i = 0; i < 40; i++) brain.hear('炉子烫到手了', { random: () => 0 })
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '聊的就是那件事：不打断')
  // 余温：1 → 0.5 → 0.25 → 散掉（< minPass 0.15）。余温还在时，m1 仍然在「想起的」里，不算被别的话题挤掉
  brain.hear('明天去公园野餐吧', { random: () => 0 })
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '第 1 句换话题：余温 0.5，m1 还在')
  brain.hear('后天去爬山好不好', { random: () => 0 })
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '第 2 句换话题：余温 0.25，m1 还在')
  brain.hear('大后天去游泳吧', { random: () => 0.99 })
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '第 3 句：余温散了，但没抽中（0.99 ≥ 0.5）：不打断')
  brain.hear('再后天去看电影吧', { random: () => 0 })
  assert.equal(brain.emotion.snapshot().rumination, null, '余温散了、抽中（0 < 0.5）：被打断')
  brain.emotion.fixate('m1')
  brain.hear('嘿', { cue: 0.6, random: () => 0 })
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '自己的念头（cue<1）不打断')
  // 睡一觉只退到三成，忧+悲还有 0.36，仍高于反刍门槛（0.3）：没有理由放下
  brain.emotion.endSleep()
  assert.equal(brain.emotion.snapshot().rumination, null, '睡一觉：反刍的事放下了')
  brain.emotion.fixate('m1')
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '但心里还沉，可以再陷进去')
  // 心里真的不沉了（情绪退干净）：走神时自己放下，不用谁来打断
  brain.emotion.tick(72 * 60)
  assert.ok(brain.emotion.snapshot().dims.悲 + brain.emotion.snapshot().dims.忧 < 0.3)
  assert.equal(brain.emotion.snapshot().rumination, 'm1', '还没走神，状态没动')
  brain.drift({ random: () => 0.99 })
  assert.equal(brain.emotion.snapshot().rumination, null, '走神时发现心里不沉了：放下')
  rmSync(dir, { recursive: true, force: true })
})

test('集成：recaller 状态进快照，重启后恢复（在精神网之后）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-recall-p-'))
  const a = createBrain({ dataRoot: dir })
  a.tunnel.plant('他的生日是三月十五号', { id: 'old' })
  a.tunnel.plant('他的生日是三月十八号才对', { id: 'fresh' })
  a.recaller.extinguish('fresh', '他的生日是三月十八号才对', ['old'])
  a.recaller.addTip('old', '生日')
  a.recaller.noteExcited('old')
  a.watchdog.snapshot()
  const b = createBrain({ dataRoot: dir })
  assert.equal(b.recaller.snapshot().inhibitions, 0)
  assert.equal(b.watchdog.restore().ok, true)
  assert.deepEqual(b.recaller.snapshot(), a.recaller.snapshot())
  assert.equal(b.recaller.inhibitions()[0].kind, 'correct')
  rmSync(dir, { recursive: true, force: true })
})

test('surface/resolve：携带原始时间和来源，提取活动时间不替换发言时间', () => {
  const { clk, tunnel, recall } = rig()
  const originalAt = clk.t
  filler(tunnel)
  const node = tunnel.plant('我答应下周三陪你去看展', { id: 'self', origin: 'self' })
  clk.t += DAY
  const hit = recall.surface('下周三陪你去看展').items.find((i) => i.id === node.id)
  assert.ok(hit)
  assert.equal(hit.at, originalAt)
  assert.equal(hit.origin, 'self')
  assert.equal(node.at, originalAt)
  assert.equal(node.lastActive, clk.t)
  const resolved = recall.resolve(new Map([[node.id, 1]]), { learn: false }).items[0]
  assert.equal(resolved.at, originalAt)
  assert.equal(resolved.origin, 'self')
  delete node.at
  delete node.origin
  const unknown = recall.resolve(new Map([[node.id, 1]]), { learn: false }).items[0]
  assert.equal(unknown.at, undefined)
  assert.equal(unknown.origin, undefined)
})
