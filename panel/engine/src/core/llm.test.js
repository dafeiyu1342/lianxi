// src/core/llm.test.js
// LLM 接入层测试：预算闸 + 哑巴默认 + 可注入 provider。

import test from 'node:test'
import assert from 'node:assert/strict'
import { createLLM } from './llm.js'

test('LLM：默认哑巴实现，不真调但返回占位', async () => {
  const llm = createLLM()
  const r = await llm.call('你好')
  assert.equal(r.ok, true)
  assert.match(r.text, /LLM占位/)
})

test('LLM：可注入 provider', async () => {
  const llm = createLLM({ provider: async (p) => `回复:${p}` })
  const r = await llm.call('测试')
  assert.equal(r.text, '回复:测试')
})

test('LLM：预算闸——超过每日上限后 fail-closed（闸满了就不调 provider）', async () => {
  // 规格 v1.3 Q2 明确要 fail-closed：旧注释写的「fail-open，让上层自己降级」是自欺——
  // 闸满了还照调，预算就是摆设。
  let called = 0
  const llm = createLLM({ dailyLimit: 2, provider: async () => { called++; return 'ok' } })
  await llm.call('a')
  await llm.call('b')
  const r = await llm.call('c')
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'budget_exceeded')
  assert.equal(called, 2, '超预算那一次根本没调 provider')
  assert.equal(llm.usage().remaining, 0)
})

test('LLM：预算每日重置', async () => {
  const llm = createLLM({ dailyLimit: 1 })
  await llm.call('a')
  assert.equal(llm.usage().remaining, 0)
  // 模拟跨天（直接改内部 day 不现实，验证 usage 结构即可）
  assert.ok('day' in llm.usage() && 'limit' in llm.usage())
})

// ---------- 规格 v1.3 Q2：两独立闸 + 落库不清零 ----------

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from './store.js'
import { LLM_GATES, DEFAULT_LIMITS } from './llm.js'

// 注意必须 await：fn 是 async 的，直接 return 会在 promise 还没跑完时就把临时目录删掉
async function withStore(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'lianxi-llm-'))
  const store = openStore(dir)
  try { return await fn(store, dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('两闸独立：日常用光了不影响睡眠（规格 Q2：两个独立闸）', async () => {
  await withStore(async (store) => {
    const llm = createLLM({ limits: { daily: 2, sleep: 3 }, store })
    const r1 = await llm.call('a', { gate: 'daily' })
    const r2 = await llm.call('b', { gate: 'daily' })
    assert.equal(r1.ok && r2.ok, true)
    assert.equal((await llm.call('c', { gate: 'daily' })).ok, false, '日常闸满了')
    assert.equal((await llm.call('d', { gate: 'sleep' })).ok, true, '睡眠闸不受影响')
    const u = llm.usage()
    assert.deepEqual(Object.keys(u.gates).sort(), [...LLM_GATES].sort())
    assert.equal(u.gates.daily.used, 2)
    assert.equal(u.gates.sleep.used, 1)
  })
})

test('落库不清零：换一个进程（新实例）读回当天已用额度（规格 Q2）', async () => {
  await withStore(async (store) => {
    const a = createLLM({ limits: { daily: 3 }, store })
    await a.call('x'); await a.call('y')
    assert.equal(a.usage().gates.daily.used, 2)

    // 模拟重启：同一个库、新实例
    const b = createLLM({ limits: { daily: 3 }, store })
    assert.equal(b.usage().gates.daily.used, 0, '还没 hydrate 时内存是空的')
    b.hydrate()
    assert.equal(b.usage().gates.daily.used, 2, 'hydrate 之后接着用当天额度，不清零')
    assert.equal((await b.call('z')).ok, true, '第 3 次还允许')
    assert.equal((await b.call('w')).ok, false, '第 4 次超了')
  })
})

test('落库：两个闸分别记，互不串（meta key 带闸名和日期）', async () => {
  await withStore(async (store) => {
    const llm = createLLM({ limits: { daily: 5, sleep: 5 }, store })
    await llm.call('a', { gate: 'daily' })
    await llm.call('b', { gate: 'sleep' })
    await llm.call('c', { gate: 'sleep' })
    const rows = store.prepare("SELECT key, value FROM meta WHERE key LIKE 'llm:%' ORDER BY key").all()
    const byKey = Object.fromEntries(rows.map((r) => [r.key, Number(r.value)]))
    const dailyKey = Object.keys(byKey).find((k) => k.startsWith('llm:daily:'))
    const sleepKey = Object.keys(byKey).find((k) => k.startsWith('llm:sleep:'))
    assert.equal(byKey[dailyKey], 1)
    assert.equal(byKey[sleepKey], 2, '睡眠闸记了 2 次')
    assert.ok(dailyKey.endsWith(llm.usage().day), 'key 里带当天日期，跨天自然分开')
  })
})

test('闸值 0 = 不限（睡眠闸 0 表示不限）', async () => {
  await withStore(async (store) => {
    const llm = createLLM({ limits: { daily: 1, sleep: 0 }, store })
    for (let i = 0; i < 20; i++) assert.equal((await llm.call(`a${i}`, { gate: 'sleep' })).ok, true, `第 ${i + 1} 次仍放行`)
    assert.equal(llm.usage().gates.sleep.unlimited, true)
    assert.equal(llm.usage().gates.sleep.remaining, null, '不限的闸没有「还剩多少」')
    assert.equal((await llm.call('x', { gate: 'daily' })).ok, true)
    assert.equal((await llm.call('y', { gate: 'daily' })).ok, false, '别的闸照常封顶')
  })
})

test('跨天重置：日期变了从 0 开始（旧的一天留在库里不删）', async () => {
  await withStore(async (store) => {
    const t = { now: new Date('2026-12-09T04:00:00Z').getTime() }
    const llm = createLLM({ limits: { daily: 2 }, store, now: () => t.now })
    await llm.call('a'); await llm.call('b')
    assert.equal((await llm.call('c')).ok, false, '当天满了')
    t.now = new Date('2026-12-10T04:00:00Z').getTime()     // 过了一天
    assert.equal((await llm.call('d')).ok, true, '新的一天重新开始')
    assert.equal(llm.usage().gates.daily.used, 1)
    const rows = store.prepare("SELECT key FROM meta WHERE key LIKE 'llm:daily:%'").all()
    assert.equal(rows.length, 2, '前一天那条还在（不删历史）')
  })
})

test('fail-closed 只卡模型调用：闸满了纯计算照样跑，不抛错', async () => {
  await withStore(async (store) => {
    const llm = createLLM({ limits: { daily: 1 }, store })
    await llm.call('a')
    const r = await llm.call('b')
    assert.deepEqual({ ok: r.ok, reason: r.reason }, { ok: false, reason: 'budget_exceeded' })
    assert.equal(r.gate, 'daily', '告诉调用方是哪个闸拦的')
    assert.equal(typeof llm.checkBudget('daily'), 'boolean', '检查预算本身不抛错')
    assert.equal(llm.checkBudget('daily'), false)
  })
})

test('闸名写错要立刻报错，不能静默当作日常闸', () => {
  const llm = createLLM()
  assert.throws(() => llm.checkBudget('chat'), /未知的预算闸/)
  assert.equal(LLM_GATES.length, 2)
  assert.deepEqual(LLM_GATES, ['daily', 'sleep'])
  assert.deepEqual(DEFAULT_LIMITS, { daily: 30, sleep: 10 })
})

test('usage 保留旧字段（面板在用），同时给两闸明细和最紧的那个', () => {
  const llm = createLLM({ limits: { daily: 30, sleep: 10 } })
  const u = llm.usage()
  assert.equal(u.limit, 30, '旧字段 limit = 日常闸')
  assert.equal(u.used, 0)
  assert.equal(u.remaining, 30)
  assert.equal(u.tightest, 10, '最紧的是睡眠（还剩 10）')
  assert.equal(u.persisted, false, '没给 store：内存版')
})

test('账本缺行是当天未使用，读失败或损坏不能恢复成零', async () => {
  await withStore(async store => {
    let calls = 0
    const opts = { store, dailyLimit: 1, provider: async () => { calls++; return '好' } }
    const a = createLLM(opts)
    assert.equal(a.hydrate().used, 0)
    assert.ok((await a.call('甲')).ok)
    store.exec('ALTER TABLE meta RENAME TO meta_offline')
    const b = createLLM(opts)
    assert.equal(b.hydrate().used, null)
    assert.equal(b.checkBudget(), false)
    assert.equal((await b.call('乙')).reason, 'budget_unavailable')
    store.exec('ALTER TABLE meta_offline RENAME TO meta')
    assert.equal((await b.call('丙')).reason, 'budget_exceeded')
    store.exec("UPDATE meta SET value='broken' WHERE key LIKE 'llm:daily:%'")
    assert.equal(b.hydrate().remaining, null)
    assert.equal((await b.call('丁')).reason, 'budget_unavailable')
    assert.equal(calls, 1)
    assert.equal(store.prepare("SELECT value FROM meta WHERE key LIKE 'llm:daily:%'").get().value, 'broken')
  })
})

test('分桶写入失败会一并撤销日额度，不向模型派发，恢复后只记一次', async () => {
  await withStore(async store => {
    let calls = 0
    const llm = createLLM({ store, dailyLimit: 1, provider: async () => { calls++; return '好' } })
    store.exec("CREATE TRIGGER fail_bucket BEFORE INSERT ON meta WHEN new.key LIKE 'llm:bucket:%' BEGIN SELECT RAISE(ABORT,'busy'); END")
    assert.equal((await llm.call('甲',{ purpose:'muse' })).reason,'budget_unavailable')
    assert.equal(calls,0)
    assert.equal(llm.usage().used,0)
    assert.equal(store.prepare("SELECT count(*) n FROM meta WHERE key LIKE 'llm:%'").get().n,0)
    store.exec('DROP TRIGGER fail_bucket')
    assert.ok((await llm.call('乙',{ purpose:'muse' })).ok)
    assert.equal(calls,1)
    assert.equal(llm.usage().used,1)
    assert.equal(llm.usage().buckets.muse.used,1)
  })
})

test('同一个账本两个实例只能用掉一次剩余额度，分桶亦如此', async () => {
  for (const dailyLimit of [1, 3]) {
    await withStore(async (store, dir) => {
      const other = openStore(dir)
      let calls = 0
      const opts = { dailyLimit, provider: async () => { calls++; return '好' } }
      try {
        const a = createLLM({ ...opts,store }), b = createLLM({ ...opts, store:other })
        a.hydrate()
        b.hydrate()
        const results = await Promise.all([a.call('甲',{purpose:'muse'}), b.call('乙',{purpose:'muse'})])
        assert.equal(calls,1)
        assert.ok(results[0].ok)
        assert.equal(results[1].reason,dailyLimit===1 ? 'budget_exceeded' : 'bucket_exceeded')
        assert.equal(b.usage().buckets.muse.used,1)
        assert.equal(b.usage().used,1)
      } finally { other.close() }
    })
  }
})

test('同一本地日切换时区写法、跨实例重启后共用日额及主动份额', async () => {
  await withStore(async store => {
    let zone = null, sent = 0
    const at = new Date(2026, 0, 2, 12).getTime()
    const options = {
      store, now:() => at, timezone:() => zone, limits:{ daily:2, sleep:1 },
      bucketShares:{ speak:.5 }, provider:async () => { sent++; return '好' },
    }
    const first = createLLM(options)
    first.hydrate()
    assert.ok((await first.call('甲',{ purpose:'spontaneous' })).ok)
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    assert.equal(first.usage().used, 1)
    const second = createLLM(options)
    assert.equal(second.hydrate().buckets.speak.used, 1)
    assert.equal((await second.call('乙',{ purpose:'spontaneous' })).reason, 'bucket_exceeded')
    assert.ok((await second.call('丙',{ purpose:'judge' })).ok)
    zone = null
    assert.equal((await first.call('丁',{ purpose:'judge' })).reason, 'budget_exceeded')
    assert.equal(sent,2)
  })
})

test('新旧日期账按天相加，仅递增规范键，日常、睡眠、分桶和跨天独立', async () => {
  await withStore(async store => {
    const add = store.prepare('INSERT INTO meta(key,value) VALUES(?,?)')
    const read = key => store.prepare('SELECT value FROM meta WHERE key=?').get(key).value
    for (const name of ['daily','bucket:muse','sleep','bucket:sleep']) {
      add.run('llm:'+name+':2026-2-3','2')
      add.run('llm:'+name+':2026-02-03','1')
    }
    let at = Date.parse('2026-02-03T23:59:59Z')
    const opts = { store, now:() => at, timezone:'UTC', limits:{ daily:8,sleep:4 }, bucketShares:{ muse:.5 } }
    const llm = createLLM(opts)
    assert.equal(llm.hydrate().used,3)
    assert.ok((await llm.call('甲',{ purpose:'muse' })).ok)
    assert.ok((await llm.call('乙',{ purpose:'retell' })).ok)
    const repeated = createLLM(opts)
    assert.equal(repeated.hydrate().used,4)
    assert.equal((await repeated.call('丙',{ purpose:'muse' })).reason,'bucket_exceeded')
    assert.equal((await repeated.call('丁',{ purpose:'retell' })).reason,'budget_exceeded')
    for (const name of ['daily','bucket:muse','sleep','bucket:sleep']) {
      assert.equal(read('llm:'+name+':2026-2-3'),'2')
      assert.equal(read('llm:'+name+':2026-02-03'),'2')
    }
    at += 1000
    assert.equal(repeated.usage().used,0)
    assert.equal(repeated.usage().gates.sleep.used,0)
    assert.ok((await repeated.call('新日',{ purpose:'muse' })).ok)
    at -= 1000
    assert.equal(repeated.usage().used,4)
    assert.equal(repeated.usage().buckets.muse.used,4)
  })
})

test('单一日期键不重复扣，损坏旧账和溢出合计须拒绝调用', async () => {
  await withStore(async store => {
    const add = store.prepare('INSERT INTO meta(key,value) VALUES(?,?)')
    add.run('llm:daily:2026-12-23','5')
    add.run('llm:daily:2026-12-2','坏账')
    add.run('llm:daily:2026-12-02','1')
    add.run('llm:daily:2026-02-13',String(Number.MAX_SAFE_INTEGER-2))
    add.run('llm:daily:2026-2-13','3')
    let at = Date.parse('2026-12-23T00:00:00Z'), sent = 0
    const llm = createLLM({ store, now:() => at, timezone:'UTC', provider:async () => { sent++; return '好' } })
    assert.equal(llm.hydrate().used,5)
    for (const time of ['2026-12-02','2026-02-13']) {
      at = Date.parse(time+'T00:00:00Z')
      assert.equal(llm.usage().used,null)
      assert.equal((await llm.call('合成任务')).reason,'budget_unavailable')
    }
    assert.equal(sent,0)
  })
})

test('多步模型预算按实扣一次，每一步都核对共用账本，跨日按所选时区恢复', async () => {
  await withStore(async store => {
    let now = Date.UTC(2026, 11, 31, 15, 59, 59), calls = 0
    const config = { store, dailyLimit: 5, bucketShares: { muse: .8 }, now: () => now, timezone: 'Asia/Shanghai',
      provider: async () => { calls++; return '好' } }
    const first = createLLM(config), second = createLLM(config)
    const opts = { purpose: 'muse', minimumCalls: 4 }
    assert.equal(second.checkBudget('daily', 'muse', 4), true)
    assert.equal(first.hydrate().used, 0)
    assert.equal((await first.call('第一步', opts)).ok, true)
    assert.equal(first.usage().buckets.muse.used, 1)
    assert.equal(second.checkBudget('daily', 'muse', 4), false)
    assert.equal((await second.call('同时开始', opts)).reason, 'bucket_exceeded')
    assert.equal((await first.call('第二步', { ...opts, minimumCalls: 3 })).ok, true)
    now += 1000
    assert.equal(first.checkBudget('daily', 'muse', 4), true)
    assert.equal(first.usage().day, '2027-01-01')
    assert.equal((await second.call('次日', opts)).ok, true)
    assert.equal(createLLM(config).hydrate().used, 1)
    assert.equal(calls, 3)
  })
})

test('日常不限时兼容原规则，份额为零且有日限时不能调用，非法余量要求不能绕过限额', async () => {
  const limited = createLLM({ dailyLimit: 4, bucketShares: { muse: 0 } })
  const unlimited = createLLM({ dailyLimit: 0, bucketShares: { muse: 0 } })
  for (const n of [0, -1, NaN, 1.2, '1', null]) {
    assert.throws(() => limited.checkBudget('daily', 'muse', n), /minimumCalls/)
    assert.equal((await limited.call('异常', { minimumCalls: n })).ok, false)
  }
  assert.equal((await limited.call('零份额', { purpose: 'muse', minimumCalls: 4 })).reason, 'bucket_exceeded')
  assert.equal(limited.usage().used, 0)
  assert.equal((await unlimited.call('不限', { purpose: 'muse', minimumCalls: 4 })).ok, true)
  assert.equal(unlimited.usage().used, 1)
})

test('份额乘日限恰为整数时不因浮点误差少给一次，确有余数仍向下取整',async()=>{
  for(const [dailyLimit,share,expected] of [[90,.7,63],[100,.29,29],[50,.58,29],[90,.699999,62],[60,.19,11],[3,.01,1],[6,0,0]]){
    const llm=createLLM({dailyLimit,bucketShares:{muse:share}})
    assert.equal(llm.usage().buckets.muse.limit,expected)
    for(let i=0;i<expected;i++)assert.ok((await llm.call('样本',{purpose:'muse'})).ok)
    assert.equal((await llm.call('额外一次',{purpose:'muse'})).reason,'bucket_exceeded')
    assert.equal(llm.usage().used,expected)
  }
})
