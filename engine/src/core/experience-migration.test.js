import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createBrain } from './brain.js'
import { openStore, getMeta, setMeta } from './store.js'
import { createMemory } from '../memory/memory.js'
import { dayKey } from './day.js'
import { SCHEMA_VERSION } from './version.js'

const root = () => mkdtempSync(join(tmpdir(), 'lianxi-experience-migration-'))
const sha = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function seedV1(dir) {
  const db = openStore(dir)
  db.exec(`CREATE TABLE stage_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1), current TEXT, updated_at INTEGER NOT NULL
  )`)
  db.prepare('INSERT INTO stage_state(singleton, current, updated_at) VALUES (1, ?, ?)')
    .run('{"pending":3}', 123)
  setMeta(db, 'SCHEMA_VERSION', '1')
  const memory = createMemory(db)
  const day1 = Date.parse('2026-02-03T12:00:00Z')
  const day2 = Date.parse('2026-02-04T12:00:00Z')
  const day3 = Date.parse('2026-02-05T12:00:00Z')
  const speech = (id, session, at, extra = {}) => memory.add({
    id, layer: 'contextual', content: `[${session}] 真人原话 ${id}`, session, createdAt: at,
    // The released v1 receive path wrote only origin:user on raw rows.
    tags: ['origin:user'], ...extra,
  })
  speech('speech-a1', 'A', day1)
  speech('speech-a2', 'A', day1)
  speech('speech-a3-silent', 'A', day2, { silent: true })
  speech('speech-b1', 'B', day1)
  memory.add({ id: 'speech-new-unlinked', layer: 'contextual', content: '[A] 新格式未关联回执', session: 'A', createdAt: day3,
    tags: ['origin:user', 'record:speech'] })
  memory.add({ id: 'jot-a1', layer: 'contextual', content: '[A] 重复 jot', session: 'A', createdAt: day3,
    tags: ['origin:user', 'jot'] })
  memory.add({ id: 'jot-a2', layer: 'contextual', content: '[A] 重复 jot', session: 'A', createdAt: day3 + 1,
    tags: ['origin:user', 'jot'] })
  memory.add({ id: 'assistant', layer: 'contextual', content: '[A] 助手话', session: 'A', createdAt: day3,
    tags: ['origin:self', 'record:speech'] })
  memory.add({ id: 'unknown', layer: 'contextual', content: '[A] 未知来源', session: 'A', createdAt: day3,
    tags: ['origin:unknown', 'record:speech'] })
  memory.add({ id: 'bad-prefix', layer: 'contextual', content: '没有会话前缀', session: 'A', createdAt: day3,
    tags: ['origin:user', 'record:speech'] })
  memory.add({ id: 'work-old', layer: 'contextual', content: '[A] 旧格式工作行', session: 'A', createdAt: day3,
    tags: ['origin:self', 'why:干活留下的痕迹（改了哪个文件）'] })
  memory.add({ id: 'work-record', layer: 'contextual', content: '[A] 新格式工作行', session: 'A', createdAt: day3,
    tags: ['origin:user', 'record:work'] })
  memory.add({ id: 'derived-record', layer: 'contextual', content: '[A] 泛化产物', session: 'A', createdAt: day3,
    tags: ['origin:user', 'record:generalization'] })
  memory.add({ id: 'speech-jot', layer: 'contextual', content: '[A] 明确带 speech 标签的 jot', session: 'A', createdAt: day3,
    tags: ['origin:user', 'record:speech', 'jot'] })
  db.close()
  return { day1, day2, day3 }
}

function legacySnapshot(dir) {
  const snapshots = join(dir, 'snapshots')
  mkdirSync(snapshots, { recursive: true })
  const file = join(snapshots, 'snapshot-000000000000123-0000.json')
  writeFileSync(file, JSON.stringify({ at: 123, stage: { pending: 2, lanes: { human: 2 } } }))
  return file
}

test('v1 migration backs up before changes, reconstructs only genuine speech contacts, and is idempotent', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { day1, day2, day3 } = seedV1(dir)
  const snapshot = legacySnapshot(dir)

  const brain = createBrain({ dataRoot: dir })
  let closed = false
  t.after(() => { if (!closed) brain.store.close() })

  assert.equal(getMeta(brain.store, 'SCHEMA_VERSION'), String(SCHEMA_VERSION))
  assert.equal(brain.store.prepare('SELECT count(*) AS n FROM nodes').get().n, 14, 'migration leaves every original memory in the live database')
  assert.equal(brain.store.prepare('SELECT current FROM stage_state WHERE singleton=1').get().current, '{"pending":3}',
    'legacy stage table is retained')
  const backups = readdirSync(join(dir, 'backups')).filter((name) => name.endsWith('.db'))
  assert.equal(backups.length, 1, 'first v1 boot must create one VACUUM INTO backup')
  const copy = new DatabaseSync(join(dir, 'backups', backups[0]), { readOnly: true })
  assert.equal(getMeta(copy, 'SCHEMA_VERSION'), '1', 'backup is the untouched pre-migration database')
  assert.equal(copy.prepare('SELECT count(*) AS n FROM nodes').get().n, 14, 'backup retains all original memories')
  assert.equal(copy.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='contact_days'").get().n, 0)
  const oldStage = copy.prepare('SELECT current, updated_at FROM stage_state WHERE singleton=1').get()
  assert.equal(oldStage.current, '{"pending":3}')
  assert.equal(oldStage.updated_at, 123)
  copy.close()

  const contactsA = brain.store.prepare('SELECT day, turns FROM contact_days WHERE session_hash = ? ORDER BY day')
    .all(sha('A')).map(({ day, turns }) => ({ day, turns })).sort((a, b) => Date.parse(a.day) - Date.parse(b.day))
  assert.deepEqual(contactsA, [
    { day: dayKey(day1), turns: 2 },
    { day: dayKey(day2), turns: 1 },
    { day: dayKey(day3), turns: 1 },
  ], 'legacy and current unlinked speech count; jot, assistant, unknown, malformed, work, and derived rows do not; silenced speech still counts')
  assert.equal(brain.experience.relationship('A').turns, 4)
  assert.equal(brain.experience.relationship('A').chatDays, 3)
  assert.equal(brain.experience.relationship('B').turns, 1)
  assert.equal(brain.experience.relationship('B').chatDays, 1)
  assert.equal(brain.status().experience.revision, 0, 'contact reconstruction creates no new experience receipt/revision')
  assert.equal(readFileSync(snapshot, 'utf8'), JSON.stringify({ at: 123, stage: { pending: 2, lanes: { human: 2 } } }))
  assert.equal(brain.watchdog.restore().ok, true)
  assert.equal(brain.status().experience.legacyPending, 2, 'old stage snapshot is read without replaying its queue')

  brain.store.close()
  closed = true
  const again = createBrain({ dataRoot: dir })
  let againClosed = false
  t.after(() => { if (!againClosed) again.store.close() })
  assert.equal(getMeta(again.store, 'SCHEMA_VERSION'), String(SCHEMA_VERSION))
  assert.equal(readdirSync(join(dir, 'backups')).filter((name) => name.endsWith('.db')).length, 1,
    'second v2 boot does not create another migration backup')
  assert.equal(again.experience.relationship('A').turns, 4, 'backfilled contact counts do not double on restart')
  assert.equal(again.experience.relationship('A').chatDays, 3)
  assert.equal(again.status().experience.revision, 0)
  again.store.close()
  againClosed = true
})

test('failed pre-migration backup stops migration and leaves the v1 schema/data intact', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  seedV1(dir)
  writeFileSync(join(dir, 'backups'), 'not a directory')
  assert.throws(() => createBrain({ dataRoot: dir }), /备份失败|EEXIST|ENOTDIR/)
  const db = openStore(dir)
  assert.equal(getMeta(db, 'SCHEMA_VERSION'), '1')
  assert.equal(db.prepare('SELECT count(*) AS n FROM nodes').get().n, 14)
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='contact_days'").get().n, 0)
  db.close()
})

test('v2 backfill repairs stale counts once and avoids double-counting linked speech', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = openStore(dir)
  const memory = createMemory(db)
  const at = Date.parse('2026-03-11T12:00:00Z')
  const add = (id, tags, session = 'A') => memory.add({
    id, layer: 'contextual', session, createdAt: at, content: `[${session}] fixture ${id}`, tags,
  })
  add('linked-speech', ['origin:user', 'record:speech'])
  add('unlinked-legacy-speech', ['origin:user'])
  add('jot', ['origin:user', 'jot'])
  add('work', ['origin:self', 'why:干活留下的痕迹'])
  add('derived', ['origin:user', 'record:generalization'])
  db.exec(`CREATE TABLE experiences (
    revision INTEGER PRIMARY KEY AUTOINCREMENT, event_key TEXT UNIQUE, at INTEGER NOT NULL,
    session_hash TEXT, day TEXT, source TEXT NOT NULL, memory_id TEXT, tone TEXT
  );
  CREATE INDEX experiences_by_session ON experiences(session_hash, day);
  CREATE TABLE contact_days (
    session_hash TEXT NOT NULL, day TEXT NOT NULL, turns INTEGER NOT NULL,
    PRIMARY KEY (session_hash, day)
  );`)
  db.prepare(`INSERT INTO experiences(event_key, at, session_hash, day, source, memory_id)
    VALUES (?, ?, ?, ?, ?, ?)`).run('legacy-receipt', at, sha('A'), dayKey(at), 'human', 'linked-speech')
  db.prepare('INSERT INTO contact_days(session_hash, day, turns) VALUES (?, ?, ?)').run(sha('A'), dayKey(at), 99)
  setMeta(db, 'SCHEMA_VERSION', '2')
  db.close()

  const brain = createBrain({ dataRoot: dir })
  let closed = false
  t.after(() => { if (!closed) brain.store.close() })
  assert.equal(getMeta(brain.store, 'SCHEMA_VERSION'), String(SCHEMA_VERSION), 'v2 receives all migrations before contact repair')
  assert.equal(readdirSync(join(dir, 'backups')).filter(name => name.startsWith('state-v2-')).length, 1)
  assert.equal(brain.experience.relationship('A').turns, 2,
    'existing receipt and one unlinked legacy speech count once; stale count and excluded rows are discarded')
  assert.equal(brain.experience.relationship('A').chatDays, 1)
  assert.equal(getMeta(brain.store, 'experience:contact-backfill-v1-legacy-tags'), '1')
  brain.store.close()
  closed = true

  const again = createBrain({ dataRoot: dir })
  let againClosed = false
  t.after(() => { if (!againClosed) again.store.close() })
  assert.equal(again.experience.relationship('A').turns, 2, 'restart is idempotent')
  assert.equal(again.experience.relationship('A').chatDays, 1)
  again.store.close()
  againClosed = true
})

test('pre-migration VACUUM copy remains a valid v1 rollback source', (t) => {
  const dir = root()
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  seedV1(dir)
  const brain = createBrain({ dataRoot: dir })
  const backupName = readdirSync(join(dir, 'backups')).find((name) => name.endsWith('.db'))
  const backupFile = join(dir, 'backups', backupName)
  brain.store.close()

  // Restore only within this temporary fixture: preserve the migrated file and replace state.db from the v1 copy.
  const migrated = join(dir, 'state-v3.db')
  const live = new DatabaseSync(join(dir, 'state.db'))
  live.exec(`VACUUM INTO '${migrated.replace(/'/g, "''")}'`)
  live.close()
  rmSync(join(dir, 'state.db'))
  copyFileSync(backupFile, join(dir, 'state.db'))
  const old = new DatabaseSync(join(dir, 'state.db'), { readOnly: true })
  assert.equal(getMeta(old, 'SCHEMA_VERSION'), '1')
  assert.equal(old.prepare('SELECT count(*) AS n FROM nodes').get().n, 14)
  assert.equal(old.prepare('SELECT current FROM stage_state WHERE singleton=1').get().current, '{"pending":3}')
  old.close()
  // The original v1 code can open the copied rollback database; no migration or shim is involved.
  const restored = new DatabaseSync(backupFile, { readOnly: true })
  assert.equal(getMeta(restored, 'SCHEMA_VERSION'), '1')
  restored.close()
  const newVersion = new DatabaseSync(migrated, { readOnly: true })
  assert.equal(newVersion.prepare('SELECT count(*) AS n FROM nodes').get().n, 14)
  newVersion.close()
})
