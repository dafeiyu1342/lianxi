// 固定时钟、合成输入。每组使用空库，走实际接收、工作和心跳路径。
// node scripts/emotion-trace.mjs 打印简表；加 --json 导出逐步数据。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../engine/src/core/brain.js'

const start = Date.parse('2026-12-10T13:00:00+08:00')
const repeat = (n, minutes) => Array.from({ length: n }, (_, i) => [i ? minutes : 0, '我好怕黑'])
const rest = [[5], [10], [15], [30], [60], [120]]
const cases = [
  ['反复说起', '恐', [...repeat(20, 1), ...rest]],
  ['隔一阵再说', '恐', [...repeat(5, 30), ...rest]],
  ['悲喜交集', '喜', [[0, '我很开心，但我又很难过'], ...rest]],
  ['听到道歉', '怒', [[0, '你太差劲了，我很失望'], [1, '对不起，刚才我话重了'], [2, '谢谢你'], ...rest]],
  ['被夸奖', '自豪', [[0, '你做得太好了，真棒'], [2, '明天还有一个任务'], ...rest]],
  ['工作受阻后恢复', '忧', [[0, '检查出现错误', false], [3, '有结果了吗？'], [2, '检查已通过', true], ...rest]],
]

async function replay([title, focus, events]) {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-affect-'))
  const frames = []
  let brain, time = start, revision = 0
  try {
    writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
      timezone: 'Asia/Shanghai', modelEnabled: false, embedMode: 'off', sleepEnabled: false,
      speakEnabled: false, museEnabled: false, selfEvolutionEnabled: false, backupEnabled: false,
      retentionEnabled: false, workModeEnabled: events.some(step => typeof step[2] === 'boolean'),
    }))
    brain = createBrain({ dataRoot, now: () => time, chatFetch: () => assert.fail('离线回放') })
    for (const [wait, payload, ok] of events) {
      for (let left = wait; left > 0; left -= 2) {
        time += Math.min(left, 2) * 60000
        await brain.tickAll()
      }
      if (payload) {
        const source = { windowId: 'example', eventId: ++revision }
        if (typeof ok === 'boolean') brain.noteWork('', { ...source, ok })
        else await brain.receive({ ...source, payload })
      }
      const v = brain.view()
      assert.equal(v.revision, revision)
      const { mood, dims } = v.emotion
      assert.ok(Object.values(dims).every(x => Number.isFinite(x) && x >= 0 && x <= 1))
      frames.push({ minute: (time - start) / 60000, event: payload ?? '', revision,
        mood, dims, ...v.psyche.coreAffect, reason: payload ? v.experience.reason : '' })
    }
    return { title, focus, frames }
  } finally {
    if (brain?.store.isOpen) brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  }
}

const results = []
for (const scenario of cases) results.push(await replay(scenario))

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2))
} else {
  for (const { title, focus, frames } of results) {
    console.log(title, '·', focus)
    console.table(frames.map(f => ({
      分钟: f.minute, 经历: f.event || '静置', [focus]: f.dims[focus].toFixed(3),
      心境: f.mood, 效价: f.valence, 唤醒度: f.arousal, 感受: f.text,
    })))
  }
  const [dense, spaced, mixed, apology, praise, work] = results.map(r => r.frames)
  assert.ok(dense[19].dims.恐 < .6 && dense[19].dims.恐 > dense[0].dims.恐)
  assert.ok(spaced[4].dims.恐 > dense[4].dims.恐)
  assert.equal(mixed[0].text, '心绪交织')
  assert.ok(apology[1].dims.怒 > 0 && apology[1].dims.怒 < apology[0].dims.怒 && apology[1].dims.感激 > 0)
  assert.ok(praise[0].dims.自豪 > 0 && praise[0].dims.喜 > 0)
  assert.ok(work[0].dims.忧 > 0 && work[2].dims.自豪 > 0)
  for (const { frames, focus } of results) assert.ok(frames.at(-1).dims[focus] < frames.at(-7).dims[focus])
  console.log('情绪轨迹通过，共', results.length, '组')
}
