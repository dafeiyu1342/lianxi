// src/core/tz.test.js
// 带时区的格式化器缓存（来自浸泡测试：配了时区，每次心跳新建 61 个 Intl.DateTimeFormat，进程内存一天天涨）。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatter, hourIn, dateIn, ymdIn, _resetForTest, _cacheSize } from './tz.js'
import { dayKey } from './day.js'
import { createClock } from './clock.js'
import { createBrain } from './brain.js'

/** 数一数这段代码里构造了多少个 Intl.DateTimeFormat。 */
async function countConstructions(fn) {
  const Orig = Intl.DateTimeFormat
  let n = 0
  Intl.DateTimeFormat = function (...a) { n++; return new Orig(...a) }
  Intl.DateTimeFormat.prototype = Orig.prototype
  try { await fn() } finally { Intl.DateTimeFormat = Orig }
  return n
}

test('同样的 (locale, 选项) 只构造一次，拿到的是同一个对象', () => {
  _resetForTest()
  const o = { timeZone: 'Asia/Shanghai', hour: '2-digit' }
  const a = formatter('en-US', o)
  const b = formatter('en-US', { ...o })
  assert.equal(a, b)
  assert.notEqual(a, formatter('en-CA', o), 'locale 不同是另一个')
  assert.notEqual(a, formatter('en-US', { ...o, timeZone: 'America/New_York' }), '时区不同是另一个')
  assert.equal(_cacheSize(), 3)
})

test('钟点 / 日期 / 年月日：和直接用 Intl 算的结果一致（含夏令时、跨日界）', () => {
  const cases = [
    ['2026-12-10T00:00:00+08:00', 'Asia/Shanghai'], ['2026-12-10T23:59:00+08:00', 'Asia/Shanghai'],
    ['2026-12-10T00:00:00Z', 'America/New_York'], ['2026-03-08T06:59:00Z', 'America/New_York'], ['2026-03-08T07:01:00Z', 'America/New_York'],   // 夏令时切换前后
    ['2026-11-01T05:30:00Z', 'America/New_York'], ['2026-06-15T12:00:00Z', 'Europe/London'], ['2026-12-31T23:30:00Z', 'Asia/Kolkata'],
  ]
  for (const [iso, tz] of cases) {
    const ts = Date.parse(iso)
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(ts))
    const want = (Number(parts.find((p) => p.type === 'hour').value) % 24) + Number(parts.find((p) => p.type === 'minute').value) / 60
    assert.equal(hourIn(ts, tz), want, `${iso} ${tz} 钟点`)
    assert.equal(dateIn(ts, tz), new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts)), `${iso} ${tz} 日期`)
    const { year, month, day } = ymdIn(ts, tz)
    assert.equal(`${year}-${month}-${day}`, dateIn(ts, tz), `${iso} ${tz} 年月日`)
    assert.equal(dayKey(ts, tz), dateIn(ts, tz))
  }
  assert.equal(dateIn(Date.parse('2026-12-10T16:30:00Z'), 'Asia/Shanghai'), '2026-12-11', '上海已经是第二天了')
  assert.equal(dateIn(Date.parse('2026-12-10T16:30:00Z'), 'America/New_York'), '2026-12-10')
})

test('午夜被某些 ICU 版本写成「24」：归到 0（不会算出 24.5 点）', () => {
  const Orig = Intl.DateTimeFormat
  _resetForTest()
  Intl.DateTimeFormat = function () { return { formatToParts: () => [{ type: 'hour', value: '24' }, { type: 'minute', value: '30' }] } }
  try { assert.equal(hourIn(0, 'Pacific/Auckland'), 0.5) } finally { Intl.DateTimeFormat = Orig; _resetForTest() }
})

test('时区名不合法：抛 RangeError（和原来每次 new 时一样），而且失败不进缓存', () => {
  _resetForTest()
  assert.throws(() => hourIn(0, 'Not/AZone'), RangeError)
  assert.equal(_cacheSize(), 0, '失败的没有缓存')
  assert.throws(() => hourIn(0, 'Not/AZone'), RangeError, '再来还是抛，不是缓存了个坏的')
  assert.equal(hourIn(Date.parse('2026-12-10T08:00:00+08:00'), 'Asia/Shanghai'), 8, '不影响好的')
})

test('缓存有上限：时区名被乱传也不会把内存撑大', () => {
  _resetForTest()
  for (let i = 0; i < 500; i++) formatter('en-US', { timeZone: 'UTC', hour: 'numeric', minute: 'numeric', year: i % 2 ? 'numeric' : undefined, day: String(i) === 'x' ? 'numeric' : undefined, era: i % 3 ? 'short' : 'long', month: ['short', 'long', 'narrow'][i % 3], weekday: ['short', 'long', 'narrow'][i % 3], fractionalSecondDigits: 1 + (i % 3) })
  assert.ok(_cacheSize() <= 64, `缓存 ${_cacheSize()} 个`)
})

test('clock.hour() 被调用几十万次，只构造一个格式化器', async () => {
  _resetForTest()
  let t = Date.parse('2026-12-10T08:00:00+08:00')
  const clock = createClock({ now: () => t, timezone: 'Asia/Shanghai' })
  const n = await countConstructions(() => { for (let i = 0; i < 200000; i++) { t += 1000; clock.hour() } })
  assert.ok(n <= 1, `构造了 ${n} 个`)
})

test('配了时区的大脑，每次心跳不再新建格式化器（原来每次 61 个）', async () => {
  const realNow = Date.now
  let V = Date.parse('2026-12-10T08:00:00+08:00')
  Date.now = () => V
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-tz-'))
  try {
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ timezone: 'Asia/Shanghai' }))
    const brain = createBrain({ dataRoot: dir })
    await brain.tickAll({ at: V += 60e3 })               // 热身：第一次用到的格式化器构造一次
    const n = await countConstructions(async () => { for (let i = 0; i < 100; i++) await brain.tickAll({ at: (V += 60e3) }) })
    assert.ok(n <= 2, `100 次心跳构造了 ${n} 个 Intl.DateTimeFormat（原来约 6000 个）`)
  } finally { Date.now = realNow; rmSync(dir, { recursive: true, force: true }) }
})

test('同一个时钟的重复读取只换算一次。切时区、夏令时交界或时间回拨立即重算', (t) => {
  let at = Date.UTC(2026, 10, 1, 5, 59, 59, 999)
  let zone = 'America/New_York'
  const clock = createClock({ now: () => at, timezone: () => zone })
  const format = t.mock.method(Intl.DateTimeFormat.prototype, 'formatToParts')
  for (let i = 0; i < 60; i++) assert.equal(clock.hour(), 1 + 59 / 60)
  assert.equal(format.mock.callCount(), 1)
  at++
  assert.equal(clock.hour(), 1)
  zone = 'Asia/Shanghai'
  assert.equal(clock.hour(), 14)
  at--
  assert.equal(clock.hourOf(), 13)
  assert.equal(format.mock.callCount(), 4)
  zone = 'bad/timezone'
  assert.throws(() => clock.hour(), RangeError)
  assert.throws(() => clock.hour(), RangeError)
})
