// 只持久化请求凭据和简短状态。提示与正文各自留在画册和本子，不在请求表多存一份。
import { META_SCHEMA } from './store.js'

export function ensureStudioSchema(db) {
  db.exec(META_SCHEMA + `
    CREATE TABLE IF NOT EXISTS studio_requests(
      request_id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK(kind IN ('note','paint')),
      fingerprint TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('running','succeeded','failed','cancelled','unknown')),
      result_id TEXT, reason TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS studio_history ON studio_requests(kind, created DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS studio_running ON studio_requests(kind) WHERE state='running';
    CREATE TABLE IF NOT EXISTS studio_imports(
      request_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, painting_id TEXT, created INTEGER NOT NULL
    );
  `)
}

// 画稿保存原始来源和画幅。作品只在完成本地写入并核实来源后签名，不把提示词抄进状态表。
export function ensureArtistSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS art_signing_key(
      singleton INTEGER PRIMARY KEY CHECK(singleton=1), secret BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS art_drafts(
      note_id TEXT PRIMARY KEY, source_request TEXT UNIQUE NOT NULL,
      size TEXT NOT NULL, seal TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS art_intents(
      request_id TEXT PRIMARY KEY, medium TEXT NOT NULL CHECK(medium IN ('local','service')),
      note_id TEXT, note_version INTEGER, created INTEGER NOT NULL, ticket TEXT NOT NULL,
      painting_id TEXT UNIQUE, receipt TEXT
    );
    CREATE INDEX IF NOT EXISTS art_draft_history ON art_intents(note_id,created DESC);
    CREATE INDEX IF NOT EXISTS art_local_history ON art_intents(medium,created DESC);
  `)
}
