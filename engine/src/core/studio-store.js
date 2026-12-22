// 只持久化请求凭据和简短状态。提示与正文各自留在画册和本子，不在请求表多存一份。
export function ensureStudioSchema(db) {
  db.exec(`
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
