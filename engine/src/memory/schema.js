// src/memory/schema.js
// 记忆 schema —— 结构对齐灵枢（节点分层 + CCG 六要素 + 验证基底）。
//
// 灵枢的节点分层：anchor / self / structural / knowledge / contextual / rejected
// 本模块复刻这套分层，但存储用 sqlite（不再是 md 文件系统）。

export const LAYERS = [
  'anchor',        // 锚点层：不可遗忘的身份锚（失忆=毁灭性）
  'self',          // 自我层：人格/身份/状态
  'structural',    // 结构层：规则、契约、判据面
  'knowledge',     // 知识层：跨会话复用的事实与结论
  'contextual',    // 情景层：现场记录
  'rejected',      // 负记忆：被证伪的假设
]

export const LAYER_TIER = {
  contextual: 0,
  rejected: 0,
  knowledge: 1,
  structural: 2,
  self: 3,
  anchor: 3,
}

export const CCG_ELEMENTS = [
  '功能名', '生效条件', '子功能', '执行', '验证方式', '不适用条件',
]

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS nodes (
  id TEXT PRIMARY KEY,
  layer TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  importance REAL NOT NULL DEFAULT 0.5,
  verification_basis TEXT,
  verification_state TEXT DEFAULT 'unverified',
  protected INTEGER NOT NULL DEFAULT 0,
  sensitivity TEXT DEFAULT 'internal',
  session TEXT,
  tags TEXT DEFAULT '[]',          -- JSON array
  condition_space TEXT DEFAULT '{}', -- JSON object
  non_applicable_conditions TEXT DEFAULT '[]', -- JSON array
  access_count INTEGER NOT NULL DEFAULT 0,
  last_access INTEGER NOT NULL DEFAULT 0,
  silenced INTEGER NOT NULL DEFAULT 0  -- 沉寂≠删除
);

CREATE INDEX IF NOT EXISTS idx_nodes_layer ON nodes(layer);
CREATE INDEX IF NOT EXISTS idx_nodes_created ON nodes(created_at);
CREATE INDEX IF NOT EXISTS idx_nodes_session_active ON nodes(session, created_at) WHERE silenced = 0;

-- 记忆向量：一条记忆一个向量，int8 量化后 base64 存 q；t 是编码指纹（模型/模板变了旧向量作废）。
-- 向量覆盖【全库】，持久化（重启不丢）；「召回多少条」是另一回事，不在这里限制。
CREATE TABLE IF NOT EXISTS vectors (
  node_id TEXT PRIMARY KEY,
  h TEXT NOT NULL,        -- 内容哈希：内容变了重算
  q TEXT NOT NULL,        -- base64 的 int8 向量
  s REAL NOT NULL,        -- 量化比例
  t TEXT NOT NULL         -- 编码指纹
);
`
