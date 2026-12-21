import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBrain } from '../core/brain.js'

test('cross-window recall blocks legacy self-derived summaries but keeps authorized user memories', async (t) => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'lianxi-derived-scope-'))
  writeFileSync(join(dataRoot, 'config.json'), JSON.stringify({
    modelEnabled: false,
    embedMode: 'off',
    sleepEnabled: false,
    backupEnabled: false,
    retentionEnabled: false,
    privateSessionGroups: [['A', 'B']],
  }))
  const brain = createBrain({ dataRoot })
  t.after(() => {
    if (brain.store?.isOpen) brain.store.close()
    rmSync(dataRoot, { recursive: true, force: true })
  })

  brain.memory.add({ id: 'legacy-self-derived-A', layer: 'knowledge', session: 'A',
    content: '# 旧沉淀\nLEGACY_DERIVED_B_CANARY_93', tags: ['origin:self'] })
  brain.memory.add({ id: 'ordinary-user-A', layer: 'contextual', session: 'A',
    content: '[A] ORDINARY_USER_MEMORY_46', tags: ['origin:user', 'record:speech'] })
  brain.memory.add({ id: 'safe-user-summary-A', layer: 'knowledge', session: 'A',
    content: '# 整理摘要\nSAFE_USER_SUMMARY_28', tags: ['origin:user', 'record:summary'] })
  brain.memory.add({ id: 'self-derived-B', layer: 'knowledge', session: 'B',
    content: '# 当前窗口整理\nCURRENT_WINDOW_DERIVED_37', tags: ['origin:self'] })

  const crossWindow = await brain.cognition.recall({ windowId: 'B',
    message: 'LEGACY_DERIVED_B_CANARY_93 ORDINARY_USER_MEMORY_46 SAFE_USER_SUMMARY_28' })
  const recalledText = crossWindow.map((row) => row.content).join('\n')
  assert.doesNotMatch(recalledText, /LEGACY_DERIVED_B_CANARY_93/, 'B must not receive the old self-derived A summary')
  assert.match(recalledText, /ORDINARY_USER_MEMORY_46/, 'ordinary user speech remains shareable in an authorized group')
  assert.match(recalledText, /SAFE_USER_SUMMARY_28/, 'new user-origin summary remains shareable in an authorized group')

  const ownWindow = await brain.cognition.recall({ windowId: 'A', message: 'LEGACY_DERIVED_B_CANARY_93' })
  assert.ok(ownWindow.some((row) => row.content.includes('LEGACY_DERIVED_B_CANARY_93')),
    'the summary remains available to its recorded window')
  const currentWindow = await brain.cognition.recall({ windowId: 'B', message: 'CURRENT_WINDOW_DERIVED_37' })
  assert.ok(currentWindow.some((row) => row.content.includes('CURRENT_WINDOW_DERIVED_37')),
    'same-window self-derived recall still works')
})
