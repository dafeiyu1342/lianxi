# 鲢汐（Lianxi）现行总体设计方案 v1.4（画室分支）

> 适用分支：`feat/lianxi-notes-studio`（`1.4.0-preview.2`，数据库格式 `SCHEMA_VERSION = 6`）。  
> 本文档统领当前画室预览分支的架构、创作子系统（随笔本 / 画室 / 画册 / 本地画师 / 原创署名账本）与整合路线。工作室专项细节见 [STUDIO.md](STUDIO.md)，提示词与创作工具契约见 [PROMPT-ARCHITECTURE.md](PROMPT-ARCHITECTURE.md)，全部 14 项待办与施工蓝图见 [../TODO.md](../TODO.md) 与 [ROADMAP-PROMPTS.md](ROADMAP-PROMPTS.md)。

---

## 1. 产品定位与不可变方向

`feat/lianxi-notes-studio` 在五层记忆、四态事项与按需状态感知（`lianxi_state`）的基础上，引入**创作与陪伴严格隔离**的随笔本、画室、画册、本地画师（`engine/src/artist/`）与原创署名账本（`engine/src/core/art-ledger.js`）。

四条永久红线：

1. **真实陪伴与事实边界并存**：情绪与作息影响表达轻重，但不捏造记忆、不冒充用户、不把助手自述当作已确认事实。
2. **创作与记忆严格隔离**：本子、画稿与画册**不进入五层记忆或动态上下文候选**；模型侧 `lianxi_jot` / `lianxi_draw` 仅能追加原创本地记录，绝无读/改/删所有者私页或直接调用收费外部画图 API 的权限。
3. **隐私、防重复与外部确认硬闸**：跨窗口仅在管理员离线配置 `privateSessionGroups` 绑定的同人私聊组内共享普通记忆；外部收费绘图必须由宿主所有者在确认页显式点击「发送并绘制 1 张」，且先持久化请求凭据防重复扣费。
4. **零重型依赖与明确在制边界**：保持原生 ESM + Node.js（`>= 22.13`）内置 `node:sqlite`，本分支与 `feat/lianxi-1.4-improvements` 分支职责清晰，**不含** `mood-anchor.js`、`nuances`、`lingering` 与 `lianxi_search`。

---

## 2. 总体三层架构与数据流

```text
+-------------------------------------------------------------------------+
|  宿主与交互层：panel/src/（API 前缀 /api/lianxi/*，50 字段配置白名单）    |
|  - index.js / nerve.js / cognition.js / work-note.js / self-state.js    |
|  - studio.js : POST /api/lianxi/studio、GET /api/lianxi/painting        |
|                （仅所有者且同源，不并入状态帧 / SSE）                    |
|  - jot.js    : lianxi_jot 本地原创随笔/画稿写入工具（每轮同类限 1 条）   |
|  - draw.js   : lianxi_draw 本地离线 18 笔触画笔工具（依赖 brain.drawOwn）|
+------------------------------------+------------------------------------+
                                     | 同进程 brain 接口（.writer.sqlite 写锁）
                                     v
+-------------------------------------------------------------------------+
|  陪伴引擎与本地画师内核：engine/src/（待同步 13 项差异至 panel/engine/src）|
|  - core/     : brain、config、clock、outreach、studio、studio-store、   |
|                art-ledger（HMAC 原创署名账本）、version（格式 6）       |
|  - artist/   : plan（纯几何校验/imagine）、brushes、landscape、pond、    |
|                surface、render、worker、paint（独立线程资源隔离）       |
|  - emotion/  : 13 维结算、judge 潜台词判读、appraise 规则兜底、voice     |
|  - memory/   : 五层记忆、affairs 四态、archive、notebook、paintings      |
|  - loop/     : 自主欲望/走神/睡眠整理（sleep-llm.js）                   |
|  - governance/ : review 写闸、audit HMAC 哈希链审计                     |
+------------------------------------+------------------------------------+
                                     | SQLite 事务 + 独立图片文件 + 凭据库
                                     v
+-------------------------------------------------------------------------+
|  本地持久化层：<dataRoot>/（升级前停机全量备份）                          |
|  - state.db (+ WAL) : SCHEMA_VERSION = 6（格式 5 工作室 + 格式 6 账本） |
|  - config.json      : creativeNotesEnabled / localDrawingEnabled 等      |
|  - paintings 文件   : 独立字节存储，与确认绘制请求表分离                 |
+-------------------------------------------------------------------------+
```

---

## 3. 核心子系统现行设计

### 3.1 基础陪伴与运行时提示词（已与通用契约对齐）
- **五层记忆与四态事项**：身份/规则/长期知识/近期经历/沉淀档案；`open`/`stale`/`done`/`cancelled`；按需无参状态工具 `lianxi_state`（`<= 100` 字符）。
- **已移植通用提示词优化**：`judge.js`（纯合法 JSON 示例 + 单行转义）、`brief.js`（`BRIEF_RULES` 58/64 词）、`cognition.js`（四态事项边界）、`sleep-llm.js`（统一第一人称「我」+ 三锚点锁定）、`buildSpontaneousPrompt`（`topic` 单行转义 + 锚点保留）、`wrapSelfSpeech`、`affairs.js`、`reply.js`。
- **分支边界声明**：本分支**不包含** `mood-anchor.js`、`nuances`、`lingering`、`emotionSensitivity`、`lianxi_search`、`memory-vault` 或云端嵌入接口 `/api/lianxi/embed-test`。

### 3.2 随笔本、画室、画册与外部绘图确认链
- **隔离边界**：`/api/lianxi/status` 与 SSE 仅暴露 `notebook.count`、`paintings.count`；正文、目录、图片字节与任务详情仅经所有者同源路由 `/api/lianxi/studio` 与 `/api/lianxi/painting` 访问。
- **配置开关**：`creativeNotesEnabled`（默认 `true`，仅授权当前私聊新增本地想法/画稿）与 `imageEnabled`（外部绘图总开关，`imageProtocol` 支持 `openai` 与 `dashscope`）。
- **防重复提交**：先持久化 `studio_requests` 凭据（格式 5）与指纹，再单次提交；图片落盘先于状态完成；重启或断线标 `unknown` 绝不自动重绘；取消等待不保证免单。

### 3.3 本地画师（`engine/src/artist/`）、`lianxi_draw` 与原创署名账本（格式 6）
- **离线笔触引擎**：支持 5 配色、3 画幅、3 背景、18 种笔触、1–36 层、`effort <= 100` 与 `0–100` 画布坐标，绝不接受路径、脚本或外链。
- **线程隔离**：`paint.js` 启动无环境变量（`env: {}`）、堆限制 `64 MB / 12 MB`、超时 `15 s` 的 `worker_threads` 渲染 PNG；全局单任务互斥。
- **原创署名账本（`art-ledger.js`）**：格式 6 新增 `art_signing_key`、`art_drafts`、`art_intents` 三表，通过 HMAC-SHA256 签名链（`pageSeal` → `ticket` → 图片 SHA-256 `receipt`）核实原创作品与待审画稿；内部 Symbol `artistKey` 隔绝外部篡改。完整设计见 [STUDIO.md](STUDIO.md)。

### 3.4 配置白名单与数据库迁移链
- **面板配置白名单**：当前 `panel/src/index.js` 共校验 **50 个允许字段**（13 个模型字段 + 25 个 Owner 字段 + 12 个常规字段）。
- **迁移链（`engine/src/core/version.js`）**：
  - `1 -> 2`：`migrateContacts`
  - `2 -> 3`：`ensureAuditSchema`
  - `3 -> 4`：记忆分层与归档
  - `4 -> 5`：`ensureStudioSchema`（`studio_requests`、`studio_imports`）
  - `5 -> 6`：`ensureArtistSchema`（`art_signing_key`、`art_drafts`、`art_intents`）

---

## 4. 与 `feat/lianxi-1.4-improvements` 的差异及整合路线

| 维度 | `feat/lianxi-notes-studio`（本分支） | `feat/lianxi-1.4-improvements` |
|---|---|---|
| 版本 / 格式 | `1.4.0-preview.2` / `SCHEMA_VERSION = 6` | `1.4.0-preview.1` / `SCHEMA_VERSION = 4` |
| 白名单字段数 | 50 | 61 |
| 独有功能 | 随笔本、画室、画册、本地画师、`art-ledger.js`、`lianxi_jot`、`lianxi_draw` | `mood-anchor.js`、`nuances`/`lingering`、`emotionSensitivity`、`lianxi_search`、`memory-vault`、云端嵌入与治理热更新 |

整合顺序：**先收尾本分支 3 处实证断点（见下节）并同步内嵌引擎 → 再与 `feat/lianxi-1.4-improvements` 三方合并**，严守 `4 -> 5 -> 6` 顺序迁移，不得丢失任一分支功能。

---

## 5. 当前实证在制断点与验证边界

以下断点截至当前文档编写时**尚未修复，严禁误报为已完成**（详见 [ROADMAP-PROMPTS.md §2](ROADMAP-PROMPTS.md#2-p0-2featlianxi-notes-studio-收尾内嵌同步与合入)）：

1. `engine/src/core/brain.js` 尚未挂载 `brain.drawOwn(windowId, args, signal)`（`panel/test/verify.mjs ./engine` 有 3 项 `lianxi_draw` 注册断言失败）。
2. `panel/engine/src/` 相对 `engine/src/` 尚存在 **13 项差异**（缺 `artist/` 8 文件、`art-ledger.js` 及 11 个在制修改文件不同），导致 `panel/test/studio-ui.mjs` 找不到内嵌 `artist/render.js`。
3. `engine/test/studio.test.js` 尚有 7 项既有待收尾失败。
4. 真实付费画图 API、授权账号网页/QQ 实机闭环与长期 soak 仍待外部环境验收。
