// src/core/config.test.js
// 配置的合并规则（U1 铁律：精确字段合并，绝不整段重写）。
//
// 有一层嵌套的配置（retentionDays：{ 类别: 天数 }）改其中一个子字段时，
// 其余子字段必须留着；浅合并会把整个字典换掉，等于没声没响地丢了别的类别。
// 这里锁住「只合并一层、别的不动」。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { saveConfig, loadConfig, mergeNested, NESTED_CONFIG, DEFAULT_CONFIG } from './config.js'

const root = () => mkdtempSync(join(tmpdir(), 'lianxi-config-'))

test('普通字段仍是浅合并（原来那条规矩不变）：改一个不碰别的；顶层对象整体换（合并只对它登记过的键做）', () => {
  const dir = root()
  try {
    let c = saveConfig({ dailyLimit: 9, timezone: 'Asia/Shanghai' }, dir)
    c = saveConfig({ dailyLimit: 11 }, dir)
    assert.equal(c.dailyLimit, 11)
    assert.equal(c.timezone, 'Asia/Shanghai', '别的顶层字段没被动')
    assert.ok(c.retentionDays.events > 0)
    // retentionDays 是登记过的：改一类，别的类还在
    c = saveConfig({ retentionDays: { events: 7 } }, dir)
    assert.equal(c.retentionDays.events, 7)
    assert.equal(c.retentionDays.audit, DEFAULT_CONFIG.retentionDays.audit, '别的类别还在')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('怪输入不崩、不写坏文件：嵌套字段传成数字 / 数组 / null 时原样交给调用方校验，配置文件仍然能读回来', () => {
  const dir = root()
  try {
    for (const bad of [5, 'x', [], null, true]) {
      assert.doesNotThrow(() => saveConfig({ retentionDays: bad }, dir), JSON.stringify(bad))
      const back = loadConfig(dir)
      assert.ok(back && typeof back === 'object')
      assert.ok(back.retentionDays !== undefined)
    }
    // 文件里是合法 JSON，且没有整段丢失别的字段
    const raw = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'))
    assert.equal(typeof raw.dailyLimit, 'number')
    assert.ok(raw.retentionDays !== undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('配置损坏不覆盖、不崩：读到坏 JSON 用默认值兜底，原文件不被改写', () => {
  const dir = root()
  try {
    writeFileSync(join(dir, 'config.json'), '{ 坏掉的 JSON')
    const before = readFileSync(join(dir, 'config.json'), 'utf8')
    const c = loadConfig(dir)
    assert.equal(c.dailyLimit, DEFAULT_CONFIG.dailyLimit)
    assert.equal(readFileSync(join(dir, 'config.json'), 'utf8'), before, '没有覆盖原文件')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('mergeNested 本身：只碰登记过的键；patch 里没有的不动；不是对象就跳过', () => {
  const current = { retentionDays: { events: 1, audit: 2 }, other: { x: 1, y: 2 } }
  const out = mergeNested(current, { retentionDays: { events: 9 } })
  assert.deepEqual(out.retentionDays, { events: 9, audit: 2 })
  assert.ok(!('other' in out), 'patch 里没有的键，mergeNested 不会自己带出来（它只处理 patch 有的）')
  assert.deepEqual(mergeNested(current, { other: { y: 9 } }).other, { y: 9 }, '没登记的对象：整体替换（不做合并）')
  assert.deepEqual(mergeNested(current, { retentionDays: 'nope' }).retentionDays, 'nope', '不是对象：原样交给校验')
  assert.deepEqual(mergeNested({}, { retentionDays: { events: 1 } }).retentionDays, { events: 1 }, '现在没有也要合并得出来')
  assert.deepEqual(mergeNested(current, {}), {}, '空 patch')
  assert.deepEqual(Object.keys(NESTED_CONFIG).sort(), ['retentionDays'])
})

test('config：embedMode 默认能用上本地嵌入，embedFloor 有默认门槛', () => {
  const d = DEFAULT_CONFIG
  assert.equal(d.embedMode, 'local', '默认应当是 local（模型没装会自己退回字面检索，不会崩）')
  assert.equal(typeof d.embedFloor, 'number')
  assert.ok(d.embedFloor > 0 && d.embedFloor < 1, '门槛是 0~1 之间的小数')
})
