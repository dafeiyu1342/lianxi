import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boot, createBrain } from '../src/index.js'

const base = Date.UTC(2026, 11, 28, 0, 30)
const hour = 3600e3

function fixture(t, create, now) {
  const dataRoot = mkdtempSync(join(tmpdir(),'clock-rewind-'))
  writeFileSync(join(dataRoot,'config.json'),JSON.stringify({ timezone:'UTC', modelEnabled:false, embedMode:'off',
    sleepEnabled:false, speakEnabled:false, museEnabled:false, retentionEnabled:false, backupEnabled:false }))
  const service = create({ dataRoot, now, chatFetch:()=>assert.fail('offline') })
  const brain = service.brain ?? service
  t.after(() => {
    if (create === boot) assert.equal(service.stop(),true)
    else { brain.studio.close(); brain.store.close() }
    rmSync(dataRoot,{recursive:true,force:true})
  })
  const elapsed = []
  const tick = brain.emotion.tick
  brain.emotion.tick = (dt,...args) => { elapsed.push(dt*60e3); return tick(dt,...args) }
  return { brain, elapsed }
}

test('闹钟整理让步时遇到墙钟回拨，仍按单调时间累计清醒时长',async t=>{
  let at=base,steady=0
  t.mock.method(Date,'now',()=>at)
  t.mock.method(performance,'now',()=>steady)
  const {brain,elapsed}=fixture(t,createBrain,Date.now)
  brain.config.sleepEnabled=true
  brain.config.deepTidyHour=0
  const job=brain.maybeDeepTidy()
  assert.ok(job)
  for(const shift of [-hour,-hour+1000,3000]){
    steady+=1000
    at=base+shift
    await brain.tickAll()
    assert.equal(brain.clock.snapshot().livedMs,steady)
  }
  assert.ok((await job).offline)
  assert.deepEqual(elapsed,[1000,1000,1000])
})

for (const create of [boot,createBrain]) {
  test(create.name + ' 注入时钟倒拨后不重复演化，不另计清醒或离线时间', async t => {
    let at = base
    const { brain, elapsed } = fixture(t,create,()=>at)
    for (const shift of [0, -90e3, -89e3, 1000, -hour, -hour + 1000, 2000]) {
      at = base + shift
      await brain.tickAll()
      assert.ok(brain.clock.gapHours() >= 0)
    }
    assert.deepEqual(elapsed,[1000,1000])
    assert.equal(brain.clock.snapshot().awakeMs,2000)
    assert.equal(brain.clock.snapshot().livedMs,2000)
    assert.equal(brain.clock.snapshot().absentMin,0)
    at += 180e3
    await brain.tickAll()
    assert.equal(brain.clock.snapshot().absentMin,1)
    assert.equal(brain.clock.snapshot().awakeMs,2000)
  })

  test(create.name + ' 默认时钟回拨期间按实际秒数继续，报时使用墙钟，校准时不再补算', async t => {
    let at = base, steady = 0
    t.mock.method(Date,'now',()=>at)
    t.mock.method(performance,'now',()=>steady)
    const { brain, elapsed } = fixture(t,create)
    for (const shift of [-hour, -hour + 1000, 3000]) {
      steady += 1000
      at = base + shift
      await brain.tickAll()
      assert.equal(brain.clock.hourOf(),shift < 0 ? 23 : 0)
      assert.equal(brain.clock.snapshot().awakeMs,steady)
      assert.equal(brain.clock.snapshot().absentMin,0)
      assert.equal(brain.clock.gapHours(),steady/hour)
    }
    assert.deepEqual(elapsed,[1000,1000,1000])
    brain.clock.meet()
    assert.equal(brain.clock.gapHours(),0)
  })
}
