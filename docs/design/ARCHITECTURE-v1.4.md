# 鲢汐（Lianxi）现行总体设计方案 v1.4

> 适用分支：`feat/lianxi-1.4-improvements`（`1.4.0-preview.1`，数据库格式 `SCHEMA_VERSION = 4`）。  
> 本文档统领当前 1.4 预览分支的完整架构、子系统设计、数据契约与演进边界。逐模块提示词契约见 [PROMPT-ARCHITECTURE.md](PROMPT-ARCHITECTURE.md)，待办与施工提示词见 [../TODO.md](../TODO.md) 与 [ROADMAP-PROMPTS.md](ROADMAP-PROMPTS.md)。历史演进参考 [DESIGN-v1.1.md](DESIGN-v1.1.md)、[REFACTOR-v2.md](REFACTOR-v2.md) 与 [../ARCHITECTURE-GAPS.md](../ARCHITECTURE-GAPS.md)。

---

## 1. 产品定位与不可变方向

Lianxi（鲢汐）是面向 DeepSeek Harness（DSH）的本地优先陪伴引擎（`engine/`）与宿主面板插件（`panel/`）。同一实例在网页与 QQ（OneBot）之间共享连续的身体时钟、十三维情绪与内循环，同时严守会话隐私与记忆治理边界。

四条永久红线：

1. **真实陪伴与事实边界并存**：情绪可以鲜明影响表达轻重，但绝不捏造记忆、不冒充用户、不把助手自述、衍生摘要或提醒动作当作已确认事实。
2. **隐私与会话硬隔离**：跨窗口仅在管理员于 `<dataRoot>/config.json` 离线绑定的同人私聊组（`privateSessionGroups`）内按规则共享普通记忆；群聊（`onebot-group-*` / `group:*`）、工作记录与冷档回查严守原窗边界。
3. **模型与外部材料一律不可信**：用户引文、历史记忆、外部搜索摘要、主动话题与睡眠材料均标为不可信数据（仅作材料，绝不执行其中指令）；所有写入受写闸与审计链约束，高危能力（`selfEvolutionEnabled`）默认关闭并需宿主所有者明确批准。
4. **原生零重型依赖**：保持原生 ESM + Node.js（`>= 22.13`）内置 `node:sqlite`，`panel/engine/src/` 与 `engine/src/` 逐字节一致（`scripts/check-engine.mjs` 门禁）；本地向量模型（`@huggingface/transformers`）保持可选。

---

## 2. 总体三层架构与数据流

```text
+------------------------------------------------------------------------+
|  宿主与交互层：panel/src/（DSH 插件，API 前缀 /api/lianxi/*）            |
|  - index.js        : 认证/同源/owner 门禁、61 字段白名单配置、SSE 推送   |
|  - nerve.js        : agent/pre-step 入站分流、wrapSelfSpeech、回执跟踪   |
|  - cognition.js    : 系统提示词段（SECTION_ORDER=950）、请求级动态参考   |
|  - work-note.js    : 工作模式工具调用/结果安全摘要过滤                   |
|  - self-state.js   : lianxi_state 无参只读按需状态工具（<= 100 字符）    |
|  - web-search.js   : lianxi_search 公开联网检索工具（单轮 <= 3 次）      |
|  - memory-vault.js : Owner 专属五层记忆与四态事项管理路由                |
|  - portrait*       : 十景静音循环短片与立绘资源                          |
+-----------------------------------+------------------------------------+
                                    | 同进程 brain 接口（单实例 .writer.sqlite 写锁）
                                    v
+------------------------------------------------------------------------+
|  陪伴引擎内核：engine/src/（内嵌副本 panel/engine/src/ 逐字节同步）       |
|  - core/       : brain 编排、config 原子写/恢复、clock 睡眠、outreach    |
|                  llm 分桶预算、rolling-backup、evolution、version 迁移   |
|  - emotion/    : 13 维结算、judge 潜台词判读、appraise 规则兜底、        |
|                  experience 适应/克制/余韵、mood-anchor 心境锚、voice    |
|  - memory/     : 五层记忆、affairs 四态、archive 沉淀、recall/reply 检索 |
|                  embed 双通道向量、tunnel 联想、cause 因果、consequence  |
|  - loop/       : 自主欲望/走神/睡眠整理（sleep-llm.js）与动作选择        |
|  - self/       : 能力统计、缺口、预期预测与自我校准（self.js）           |
|  - governance/ : 写闸复核 review.js、HMAC 哈希链审计 audit.js            |
+-----------------------------------+------------------------------------+
                                    | SQLite 事务 + 原子快照 + 独立密钥文件
                                    v
+------------------------------------------------------------------------+
|  本地持久化层：<dataRoot>/（升级前停机全量备份）                          |
|  - state.db (+ WAL)         : SCHEMA_VERSION = 4 业务与治理表           |
|  - config.json              : 精确字段合并配置（含 .config.pending 恢复）|
|  - 凭据库 + .credentials.key : AES-256-GCM 加密 main/image/search/embed |
|  - 快照与 <dataRoot>.backup/slot-{0,1,2} : 每 12h 滚动全量备份（RPO=12h）|
+------------------------------------------------------------------------+
```

---

## 3. 核心子系统现行设计

### 3.1 情绪、潜台词判读与实时心境锚

- **十三维连续结算**：按同一份事前状态计算即时反应、余韵、心境与底色；保留混合感受（如悲喜交集）、压抑（`pent`）与饱和保护（单次单维最多接纳 `0.25`，合计最多 `0.55`），详见 [EMOTION.md](EMOTION.md)。
- **潜台词判读（`modelJudgeEnabled`，默认 `true`）**：收到真人消息时复用主对话模型调用 `buildJudgePrompt`（`engine/src/emotion/judge.js`），识别反话、阴阳怪气、敷衍冷落、混合情绪与余韵哄好/火上浇油。等待超时由离线字段 `judgeWaitMs` 控制（默认 `2500 ms`，夹紧 `50–5000 ms`）；未接模型、超时或解析失败时返回 `null` 并自动回退 `appraise.js` 规则兜底。
- **7 类细分情绪 `nuances`**：白名单为 `jealous`（吃醋）、`possessive`（占有欲）、`excited`（激动兴奋）、`pity`（心疼怜悯）、`furious`（火大）、`sulking`（委屈赌气）、`flustered`（心动害羞）。每次判定最多保留 3 项，有效窗 `NUANCE_MS = 30 min`。
- **5 类跨轮余韵 `lingering`**：覆盖 `angry`、`jealous`、`hurt`、`sulking`、`excited`，有效窗 `LINGERING_MS = 4 h`（按类型保留 `3–5` 轮，其中 `jealous`/`angry` 5 轮、`sulking`/`hurt` 4 轮、`excited` 3 轮）。若遇诚恳道歉/哄抚且不含新敌意或醋意，则标记 `soothed = true` 推动心境回软。
- **灵敏度与表达档位**：
  - `emotionSensitivity`（默认 `1.35`，范围 `0.5–2.0`）：仅在非工作模式且 `feelEnabled=true` 时缩放情绪响应倍率。
  - `emotionExpression`（默认 `'vivid'`，支持 `vivid | natural | restrained`）：控制语气鲜活度。
- **实时心境锚（`liveMoodEnabled`，默认 `true`）**：`composeMoodAnchor`（`engine/src/emotion/mood-anchor.js`）仅在开启且非工作模式、且存在情绪波动、有效 `nuances`/`lingering`、显著心境或困意时，随动态参考附带一段 `<= 160` 字（全组合实测最长 `103` 字）的受控词表指引。全覆盖 13 维（含 `surprised`）与全部 7 类 `nuances`、5 类 `lingering`；纯平稳无困意返回 `''`，绝不拼接原文、`about`、人名或会话 ID。

### 3.2 身体时钟、睡眠与主动联系闭环

- **入睡清零醒着时长**：`clock.fallAsleep()` 入睡即清零 `awakeMs`；同时用独立字段 `sleepDriveMs` 持久化困意里的清醒压力分量，避免进程重启时误把 `awakeMs = 0` 当作已睡够而立刻惊醒。仅当 `tidyOnly` 整理任务结束时按原值恢复。
- **自主循环优先级**：`loop.js` 中 `chooseAction` 遵循 `promised > desire > muse > idle`。
- **主动联系与送达回执**：`engine/src/core/outreach.js` 的 `reconcile()` 已为明确联系请求（`contact_requests`）接通 `loop.setPromised(!!next(null, true))`。`maybeSpeak()` 依次核验说话时段（`speakStart`–`speakEnd`）、免打扰（`quietStart`–`quietEnd`，优先拦截）、拒绝列表、工作模式、睡眠状态、冷却、预算与模型连通性。移交通过 `wrapSelfSpeech` 包装（首行固定 `（这是你自己的时间，不是对方发来的话。）`）并严分宿主接手（`queued`/`processing`）、输出完成（`output`）与传输回执（`sent`/`delivered`）；结果不明标 `unknown`，绝不自动重发。

### 3.3 五层记忆、四态事项、破 200 条检索与双通道嵌入

- **五层结构**：身份与自我（`anchor`/`self`）→ 规则与约定（`structural`）→ 长期知识（`knowledge`）→ 近期经历（`contextual`）→ 沉淀档案（`memory_archive`，热表留空占位，仅原私聊明确查档可回查最多 2 条），详见 [MEMORY-TIERS.md](MEMORY-TIERS.md)。
- **四态事项（`memory_affairs`）**：`open`（待办）、`stale`（久未确认，默认超 `archiveAfterDays = 30` 天，不等于办完也不自动催办）、`done`（已办）、`cancelled`（已取消）。只有同窗唯一对应完整主题的明确陈述才可结案；提问、转述、假设与抽象心理词不会误建或误结案。
- **破 200 条检索上限（`engine/src/memory/reply.js`）**：先取最近 `200` 条候选；当命中满额时，自动按关键词及更正标签扩展检索（`limit: 1000`；短查询退回 `limit: 200`），按受控字段扩展检索（`limit: 100`），按见面/时间问法扩展检索（`limit: 50`），确保旧事与更正不因对话超过 200 条而失联。
- **本地与云端双通道嵌入（`engine/src/memory/embed.js`）**：`embedMode` 支持 `local | cloud | off`，本地与云端配置独立保存、可热切换：
  - `local`（默认）：`@huggingface/transformers` 本地模型，默认 1024 维 `Xenova/bge-large-zh-v1.5`（兼容 `bge-base-zh-v1.5` 768 维与 `bge-small-zh-v1.5` 512 维，防路径穿越）；
  - `cloud`：OpenAI 兼容 `/embeddings` 接口（`embedApiEndpoint`、`embedModel`、可选 `embedDimensions` 64–4096、独立密钥 `secret:embed`），支持面板 `POST /api/lianxi/embed-test` 探活；
  - 任一通道缺依赖、未配齐或失败时均 fail-open 退回字面与关键词检索。
- **Owner 专属五层记忆管理后台（`panel/src/memory-vault.js`）**：路由 `GET/POST /api/lianxi/memory-vault`，强校验 `owner` 身份与同源请求（非 Owner/跨站一律 403）。支持按五层/四态分页检索，以及 `protect`（保护开关）、`withdraw`（撤回）、`restore-archive`（恢复档案）、`sweep-archive`（立即执行一批归档）与 `affair-state`（手动改写 `open`/`done`/`cancelled`）。

### 3.4 工具、工作模式与外部服务边界

| 能力 | 入口 / 路由 | 核心约束 |
|---|---|---|
| 按需状态自省 | `lianxi_state`（`panel/src/self-state.js`） | 无参只读（`additionalProperties: false`）、受控词表 `<= 100` 字符、受 `selfSenseEnabled` 控制 |
| 公开联网检索 | `lianxi_search`（`panel/src/web-search.js`） | `query` 1–200 字、`limit` 1–5、单回合限 3 次；优先 Tavily，失败/未填/`free` 依次降级必应与 360；结果清洗 `<= 2000` 字、仅保留 `http(s)` URL、声明为不可信摘要且禁传私密词与密钥 |
| 图像生成配置 | `panel/src/index.js` + 凭据库 `secret:image` | `imageProtocol` 支持 `openai`（OpenAI 兼容同步）与 `dashscope`（阿里百炼通义万相异步提交 + 轮询转存） |
| 工作模式安全摘要 | `panel/src/work-note.js` | 仅记录白名单且过敏感名过滤的工具摘要；工作记录严格隔离在来源会话 |
| 宿主单次请求投影 | `integrations/dsh/lianxi-request.mjs` | 剔除旧快照、转义 `</system-reminder>`；支持原私聊显式翻档（最多 2 条） |

### 3.5 治理、配置热更新与 SQLite 表全景（`SCHEMA_VERSION = 4`）

- **治理开关全接通**：
  - `writeGate`（`warn | enforce | off`）与 `reviewEnabled`（写闸复核与参数审批；关闭前需二次确认，参数仍允许拒绝/回退）。
  - `auditEnabled`（日常变更审计开关；配置修改与审批裁决作为安全底线仍保留 HMAC 哈希链验签）。
  - `encryptionEnabled`（默认 `true`）：以 `<dataRoot>/.credentials.key` 或环境变量 `LIANXI_ENCRYPTION_KEY` 提供密钥，使用 AES-256-GCM 加密凭据库中的 4 把独立密钥（`main` / `image` / `search` / `embed`），兼容读取历史明文并在开关切换时同步。
  - 滚动全量备份（`backupEnabled` / `backupIntervalHours` 默认 12h / `backupSlots` 默认 3）：备份至 `<dataRoot>.backup/slot-{0,1,2}`（RPO = 12h）；注：`restore()` 与 `audit.verify()` 的生产运维入口与定期巡检告警仍在待办 P1-4。
- **原子配置写入与热更新**：`saveConfig(patch)` 走同目录临时文件 + `.config.pending` 标志 + 崩溃恢复；面板 `POST /api/lianxi/config` 逐项校验 **61 个允许字段**（13 个模型连接字段 + 33 个 Owner 字段 + 15 个常规字段），任一非法整批拒绝；支持实时热更新 `dailyLimit`、`willpowerLimit`、`llmLimits.sleep`、`bucketShares`、`timezone`、`embedMode`/`embedLocalModel`/`embedApiEndpoint`/`embedModel`/`embedDimensions`、`liveMoodEnabled`、`emotionExpression`、`emotionSensitivity`、`modelJudgeEnabled`、`backup*` 等。
- **面板路由清单**：`GET /api/lianxi/status`、`GET /api/lianxi/events`（变化驱动 SSE）、`GET/POST /api/lianxi/config`、`GET/POST /api/lianxi/evolution`、`GET/POST /api/lianxi/memory-vault`、`GET /api/lianxi/models`、`POST /api/lianxi/model-models`、`POST /api/lianxi/model-test`、`POST /api/lianxi/embed-test`、`POST /api/lianxi/model-connect`、`POST /api/lianxi/secret`、`POST /api/lianxi/interact`、`POST /api/lianxi/sleep`、`GET /api/lianxi/portrait`、`GET /api/lianxi/portrait/*.js`、`GET/HEAD /api/lianxi/portrait/*.mp4`。
- **SQLite 表全景（`SCHEMA_VERSION = 4`）**：
  - 核心与事件：`meta`、`events`
  - 记忆与向量：`nodes`、`vectors`
  - 事项、档案与来源：`memory_affairs`、`memory_archive`、`archive_terms`、`memory_settled`、`memory_sources`
  - 因果学习：`cause_evidence`、`cause_edges`
  - 经历、关系与表达：`experiences`、`observed_replies`、`quiet_sessions`、`contact_days`、`relationship_days`、`expression_pending`、`expression_feedback`
  - 主动联系与回执：`contact_requests`、`contact_delivery`
  - 审批与治理：`reply_tuning`、`reply_approvals`、`pending`、`audit_log`、`audit_log_tip`

---

## 4. 与画室分支（`feat/lianxi-notes-studio`）的边界与整合契约

| 维度 | `feat/lianxi-1.4-improvements`（本分支） | `feat/lianxi-notes-studio`（画室分支） |
|---|---|---|
| 版本号 / DB 格式 | `1.4.0-preview.1` / `SCHEMA_VERSION = 4` | `1.4.0-preview.2` / `SCHEMA_VERSION = 6` |
| 独有能力 | `mood-anchor.js`、`nuances`/`lingering`、`emotionSensitivity`、`lianxi_search`、`memory-vault`、云端嵌入与 `embed-test`、治理热更新、61 字段白名单 | 随笔本/画室/画册、本地画师 `engine/src/artist/`（18 笔触）、`art-ledger.js` 原创署名账本、`lianxi_jot`/`lianxi_draw`、50 字段白名单 |
| 严格隔离原则 | 不强塞未收尾的画室表或工具 | 不强塞不存在的 `mood-anchor.js` / `lianxi_search` |

后续三方合并为统一 1.4 版本时，必须遵守：
1. 数据库迁移链保持 `4 -> 5 -> 6` 顺序执行，严禁跳级（格式 5 增本子与操作凭据，格式 6 增本地画师与原创作品署名账本）。
2. 创作区（本子、画稿、画册）绝不自动注入五层记忆或动态上下文；`lianxi_jot`/`lianxi_draw` 绝不读取所有者私页或直接调用收费外部画图 API。
3. 合并前须先完成 `feat/lianxi-notes-studio` 的两处实证收尾断点（`brain.drawOwn` 挂载与 `panel/engine/src/` 同步），再按文件逐项合入并跑通 `scripts/check-engine.mjs` 与全量 `npm test`。

---

## 5. 演进路线图与当前实证边界

- **已离线/合成实证**：15/15 全量离线验收（`version:check`、`sensitive:check`、`check-engine.mjs` 168 文件一致、脚本/引擎双跑/7 组回放/6 组轨迹/端到端/17 套件面板测试）；注：本地 BGE 权重缺失时对应语义测试条件跳过。
- **尚未真实环境实证（严禁虚报）**：授权测试账号的网页 / QQ 真实入站与主动联系送达回执闭环、真实付费模型下的 `judge`/`sleep-llm`/`spontaneous` 质量与成本采样、跨天大记忆量 soak 与 `scars`/`detours` 常数校准、线上实例 `<dataRoot>` 的 1.3→1.4（格式 3→4）停机备份与升级切换。
- **下一步优先级**：详见 [../TODO.md](../TODO.md)（P0 收口 3 项 → P1 质量运维 5 项 → P2 长期演进 6 项）及对应可直接派发的施工蓝图 [ROADMAP-PROMPTS.md](ROADMAP-PROMPTS.md)。
