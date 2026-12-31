# 鲢汐（Lianxi）架构与数据契约

> **`1.5.0-preview.10`** 沿用 1.4 的整体三层架构与数据库格式 9，在 `1.5.0-preview.9` 基础上新增自定义陪伴名称（`companionName`）、非强制自我档案告知弹窗与留空自主补全（`self-writer.js`），以及本机魔数校验的自定义形象与状态动画视频导入（`custom-portrait.js`）。前版验收范围见 [1.5.0-preview.9 验收](PREVIEW-1.5.0-9.md)。
> 本文档说明子系统、数据契约和演进边界。逐模块提示词契约见 [PROMPT-ARCHITECTURE.md](PROMPT-ARCHITECTURE.md)，待办与施工提示词见 [../TODO.md](../TODO.md) 与 [ROADMAP-PROMPTS.md](ROADMAP-PROMPTS.md)。历史演进参考 [DESIGN-v1.1.md](DESIGN-v1.1.md)、[REFACTOR-v2.md](REFACTOR-v2.md) 与 [../ARCHITECTURE-GAPS.md](../ARCHITECTURE-GAPS.md)。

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
|  - index.js        : 认证/同源/owner 门禁、78 字段白名单配置、SSE 推送   |
|  - custom-portrait.js : 本机自定义形象与状态视频魔数核验、状态绑定与流播放 |
|  - nerve.js / nerve-delivery.js / onebot.js / media.js                 |
|                    : 入站分流、结构化媒体收件、wrapSelfSpeech、回执跟踪  |
|  - cognition.js / request-isolation.js / lianxi-request.mjs            |
|                    : 系统提示词段（SECTION_ORDER=950）、单次请求动态参考 |
|  - work-note.js    : 工作模式工具调用/结果安全摘要过滤                   |
|  - self-state.js   : lianxi_state 无参只读按需状态工具（<= 100 字符）    |
|  - web-search.js   : lianxi_search 公开联网检索工具（单轮 <= 3 次）      |
|  - jot.js / paint.js / draw.js / studio.js                             |
|                    : 私聊写想法/画稿、API 优先直绘、本地补画与画室路由   |
|  - profiles.js / skill-evolution.js / memory-vault.js / portable.js    |
|                    : Owner 档案册、技能审阅、五层记忆与留念/换机迁移     |
|  - portrait*       : 十景静音循环短片与立绘资源                          |
+-----------------------------------+------------------------------------+
                                    | 同进程 brain 接口（单实例 .writer.sqlite 写锁）
                                    v
+------------------------------------------------------------------------+
|  陪伴引擎内核：engine/src/（内嵌副本 panel/engine/src/ 逐字节同步）       |
|  - core/       : brain 编排、proactive-contact、rest-cycle、brain-views |
|                  config 原子写/恢复、clock、outreach、contact-delivery、 |
|                  llm 分桶、aux-model、providers、diagnostics、media、    |
|                  continuity-hint、creation-summary、turn-memory、        |
|                  skill-*、art-ledger、studio、rolling-backup、version   |
|  - emotion/    : 13 维结算、judge 潜台词判读、appraise 规则兜底、        |
|                  experience 适应/克制/余韵、mood-anchor 心境锚、voice    |
|  - memory/     : 五层记忆、affairs 四态、archive 沉淀、recall/reply、    |
|                  profiles/event-profiles、embed 双通道、tunnel、cause    |
|  - loop/       : 自主欲望/走神/睡眠整理（sleep-llm.js）/随笔（essay.js） |
|  - artist/     : 18 笔触离线渲染（plan/paint/worker）与受控补画 fallback |
|  - self/       : 内置默认自我 portrait.js、能力/缺口/预期校准 self.js    |
|  - governance/ : 写闸复核 review.js、HMAC 哈希链审计 audit.js            |
+-----------------------------------+------------------------------------+
                                    | SQLite 事务 + 原子快照 + 独立密钥文件
                                    v
+------------------------------------------------------------------------+
|  本地持久化层：<dataRoot>/（升级前停机全量备份）                          |
|  - state.db (+ WAL)         : SCHEMA_VERSION = 9（35 张业务与治理表）    |
|  - config.json              : 精确字段合并配置（含 .config.pending 恢复）|
|  - 凭据库 + .credentials.key : AES-256-GCM 加密 main/image/search/embed |
|  - paintings/               : 图片与元数据，署名另由数据库回执核对       |
|  - 快照与 <dataRoot>.backup/slot-{0,1,2} : 每 12h 滚动全量备份（RPO=12h）|
+------------------------------------------------------------------------+
```

---

## 3. 核心子系统现行设计

### 3.1 情绪、潜台词判读与实时心境锚

- **十三维连续结算**：按同一份事前状态计算即时反应、余韵、心境与底色；保留混合感受（如悲喜交集）、压抑（`pent`）与饱和保护（单次单维最多接纳 `0.25`，合计最多 `0.55`），详见 [EMOTION.md](EMOTION.md)。
- **潜台词判读（`modelJudgeEnabled`，默认 `true`）**：收到真人消息时默认使用后台对话模型（或经 `auxJudgeEnabled` 单独授权的 [后台辅助模型](AUX-MODEL.md)）调用 `buildJudgePrompt`（`engine/src/emotion/judge.js`），识别反话、阴阳怪气、敷衍冷落、混合情绪与余韵哄好/火上浇油。等待超时由离线字段 `judgeWaitMs` 控制（默认 `2500 ms`，夹紧 `50–5000 ms`）；未接模型、超时、撤权或解析失败时返回 `null` 并自动回退 `appraise.js` 规则兜底，绝不自动切换其他收费服务。
- **结构化媒体收件（`engine/src/core/media.js`、`panel/src/media.js`）**：仅认网页 `image` 块与经摘要核验的 OneBot 11 适配副本 `source.lianxiMedia`；纯图仅记收件回执不触发判读/向量/提醒/技能学习，图文仅保留脱敏配文，不打开附件也不新增外部视觉调用，详见 [MEDIA-INPUT.md](MEDIA-INPUT.md)。
- **7 类细分情绪 `nuances`**：白名单为 `jealous`（吃醋）、`possessive`（占有欲）、`excited`（激动兴奋）、`pity`（心疼怜悯）、`furious`（火大）、`sulking`（委屈赌气）、`flustered`（心动害羞）。每次判定最多保留 3 项，有效窗 `NUANCE_MS = 30 min`。
- **5 类跨轮余韵 `lingering`**：覆盖 `angry`、`jealous`、`hurt`、`sulking`、`excited`，有效窗 `LINGERING_MS = 4 h`（按类型保留 `3–5` 轮，其中 `jealous`/`angry` 5 轮、`sulking`/`hurt` 4 轮、`excited` 3 轮）。若遇诚恳道歉/哄抚且不含新敌意或醋意，则标记 `soothed = true` 推动心境回软。
- **灵敏度与表达档位**：
  - `emotionSensitivity`（默认 `1.35`，范围 `0.5–2.0`）：仅在非工作模式且 `feelEnabled=true` 时缩放情绪响应倍率。
  - `emotionExpression`（默认 `'vivid'`，支持 `vivid | natural | restrained`）：控制语气鲜活度。
- **实时心境锚（`liveMoodEnabled`，默认 `true`）**：`composeMoodAnchor`（`engine/src/emotion/mood-anchor.js`）仅在开启且非工作模式、且存在情绪波动、有效 `nuances`/`lingering`、显著心境或困意时，随动态参考附带一段 `<= 160` 字（全组合实测最长 `103` 字）的受控词表指引。全覆盖 13 维（含 `surprised`）与全部 7 类 `nuances`、5 类 `lingering`；纯平稳无困意返回 `''`，绝不拼接原文、`about`、人名或会话 ID。

### 3.2 身体时钟、睡眠与主动联系闭环

- **入睡清零醒着时长与分段夜间整理**：`clock.fallAsleep()` 入睡即清零 `awakeMs`；同时用独立字段 `sleepDriveMs` 持久化困意里的清醒压力分量，避免进程重启时误把 `awakeMs = 0` 当作已睡够而立刻惊醒。仅当 `tidyOnly` 整理任务结束时按原值恢复。睡眠整理编排已拆入 `engine/src/core/rest-cycle.js` 并支持分段整理（[ALARM-SLICES.md](ALARM-SLICES.md)）及经 `auxSleepEnabled` 单独授权的辅助模型通道；重评经 `addsTimedAction` 拦阻凭空新增时间行动，归纳经 `declinedGeneralization` 跳过明确无共同规律拒答。
- **自主循环优先级**：`loop.js` 中 `chooseAction` 遵循 `promised > desire > muse > idle`。
- **主动联系与送达回执（`engine/src/core/proactive-contact.js`、`outreach.js`）**：`outreach.reconcile()` 已为明确联系请求（`contact_requests`）接通 `loop.setPromised(!!next(null, true))`。`maybeSpeak()` 依次核验说话时段（`speakStart`–`speakEnd`）、免打扰（`quietStart`–`quietEnd`，优先拦截）、拒绝列表、工作模式、睡眠状态、冷却、预算与模型连通性；普通问候 24 小时内去重，拟稿落队与临发许可（`canTransmitSpeak`）均经 `claimsCompletion` 拦截口语完成宣称。移交通过 `wrapSelfSpeech` 包装（首行固定 `（这是你自己的时间，不是对方发来的话。）`）并严分宿主接手（`queued`/`processing`）、输出完成（`output`）与传输回执（`sent`/`delivered`）；结果不明标 `unknown`，绝不自动重发。
- **久别与近况自然衔接（`engine/src/core/continuity-hint.js`）**：仅对原私聊受控独立整句（回归问候 `>= 72h`、主动分享 `2h–7d`）按单次请求临发复核提供固定英文短指引，不报时、不揣测、不追问，`meta` 仅存整数版本，详见 [RETURN-HINTS.md](RETURN-HINTS.md)。

### 3.3 五层记忆、四态事项、破 200 条检索与双通道嵌入

- **五层结构**：身份与自我（`anchor`/`self`）→ 规则与约定（`structural`）→ 长期知识（`knowledge`）→ 近期经历（`contextual`）→ 沉淀档案（`memory_archive`，热表留空占位，仅原私聊明确查档可回查最多 2 条），详见 [MEMORY-TIERS.md](MEMORY-TIERS.md)。
- **四态事项（`memory_affairs`）**：`open`（待办）、`stale`（久未确认，默认超 `archiveAfterDays = 30` 天，不等于办完也不自动催办）、`done`（已办）、`cancelled`（已取消）。只有同窗唯一对应完整主题的明确陈述才可结案；提问、转述、假设与抽象心理词不会误建或误结案。
- **破 200 条检索上限（`engine/src/memory/reply.js`）**：先取最近 `200` 条候选；当命中满额时，自动按关键词及更正标签扩展检索（`limit: 1000`；短查询退回 `limit: 200`），按受控字段扩展检索（`limit: 100`），按见面/时间问法扩展检索（`limit: 50`），确保旧事与更正不因对话超过 200 条而失联。
- **本地与云端双通道嵌入（`engine/src/memory/embed.js`）**：`embedMode` 支持 `local | cloud | off`，本地与云端配置独立保存、可热切换：
  - `local`（默认）：`@huggingface/transformers` 本地模型，默认 1024 维 `Xenova/bge-large-zh-v1.5`（兼容 `bge-base-zh-v1.5` 768 维与 `bge-small-zh-v1.5` 512 维，防路径穿越）；
  - `cloud`：OpenAI 兼容 `/embeddings` 接口（`embedApiEndpoint`、`embedModel`、可选 `embedDimensions` 64–4096、独立密钥 `secret:embed`），支持面板 `POST /api/lianxi/embed-test` 探活；
  - 任一通道缺依赖、未配齐或失败时均 fail-open 退回字面与关键词检索。
- **Owner 专属五层记忆管理后台（`panel/src/memory-vault.js`）**：路由 `GET/POST /api/lianxi/memory-vault`，强校验 `owner` 身份与同源请求（非 Owner/跨站一律 403）。支持按五层/四态分页检索，以及 `protect`（保护开关）、`withdraw`（撤回）、`restore-archive`（恢复档案）、`sweep-archive`（立即执行一批归档）与 `affair-state`（手动改写 `open`/`done`/`cancelled`）。

[档案册](PROFILES.md)按同一私聊分开管理用户、项目、自我与事件四类视图：
- 内置 `DEFAULT_SELF`（`engine/src/self/portrait.js`）供首次打开网页面板或无界面安装直接使用；自我页只读呈现身份、内置/主人补充描述、成长特点与当前原私聊生效的方法。
- 事件档案（`engine/src/memory/event-profiles.js`）按单件事情记录原判断、实际结果与下次做法，区分用户原私聊明确复盘（`personalEvent`）与鲢汐行动/预测/纠正复盘（一次本地补画仅记一次本地绘画经历），旧综合反思单列于「仅本机」。
- 档案记录用编号、签名和当前可见性核对来源。日常对话不增加档案正文，明确查问还要通过单条授权与单次请求检查（自我页、事件档案、仅本机记录与未确认建议不经引用通道发送）。

### 3.4 工具、工作模式与外部服务边界

| 能力 | 入口 / 路由 | 核心约束 |
|---|---|---|
| 按需状态自省 | `lianxi_state`（`panel/src/self-state.js`） | 无参只读（`additionalProperties: false`）、受控词表 `<= 100` 字符、受 `selfSenseEnabled` 控制 |
| 公开联网检索 | `lianxi_search`（`panel/src/web-search.js`） | `query` 1–200 字、`limit` 1–5、单回合限 3 次；优先 Tavily，失败/未填/`free` 依次降级必应与 360；结果清洗 `<= 2000` 字、仅保留 `http(s)` URL、声明为不可信摘要且禁传私密词与密钥 |
| 创作与绘图工具 | `lianxi_jot` / `lianxi_paint` / `lianxi_draw` + `POST /api/lianxi/image-models` | `lianxi_paint` 为默认首选（直调 `openai` 或 `dashscope` 服务，可能计费，失败/额度不足可由 `artist/fallback.js` 受控本地补画）；`lianxi_draw` 纯离线 18 笔触；`lianxi_jot` 仅写本地随笔或画稿；私聊每轮限画 1 幅、群聊/工作模式/查档禁用 |
| 工作模式安全摘要 | `panel/src/work-note.js` | 仅记录白名单且过敏感名过滤的工具摘要；工作记录严格隔离在来源会话 |
| 宿主单次请求投影 | `panel/src/request-isolation.js`、`panel/src/lianxi-request.mjs` | 在已核对的请求和摘要入口中过滤本插件旧参考；承接原私聊明确翻档（最多 2 条）、档案单次引用（最多 2 条）、[原私聊作品摘要](CREATION-SUMMARY.md)与[久别近况衔接](RETURN-HINTS.md) |
| 场景预设与留念换机 | `panel/src/portable.js`、`panel/src/restore-transfer.mjs` | [场景预设](SCENE-PRESETS.md)仅调后台预算上限并校验 `configRevision`，绝不代开权限；[留念与换机](../../panel/docs/TRANSFER.md)分开提供可阅读留念包与可恢复迁移包，默认排除凭据与聊天原文 |

### 3.5 治理、配置热更新与 SQLite 表全景（`SCHEMA_VERSION = 9`）

- **治理开关全接通**：
  - `writeGate`（`warn | enforce | off`）与 `reviewEnabled`（写闸复核与参数审批；关闭前需二次确认，参数仍允许拒绝/回退）。
  - `auditEnabled`（日常变更审计开关；配置修改与审批裁决作为安全底线仍保留 HMAC 哈希链验签）。
  - `encryptionEnabled`（默认 `true`）：以 `<dataRoot>/.credentials.key` 或环境变量 `LIANXI_ENCRYPTION_KEY` 提供密钥，使用 AES-256-GCM 加密凭据库中的 4 把独立密钥（`main` / `image` / `search` / `embed`），兼容读取历史明文并在开关切换时同步。
  - 滚动全量备份（`backupEnabled` / `backupIntervalHours` 默认 12h / `backupSlots` 默认 3）：备份至 `<dataRoot>.backup/slot-{0,1,2}`，实际备份年龄由巡检报告给出。恢复需停机并先在副本预演。
- **原子配置写入与热更新**：`saveConfig(patch)` / `commitConfig` 走同目录临时文件 + `.config.pending` 标志 + 崩溃恢复；面板 `POST /api/lianxi/config` 逐项校验 **78 个允许字段**（13 个模型连接字段 + 7 个辅助模型字段 + 4 个预算字段 + 39 个其他所有者字段含 `companionName` + 15 个常规字段），任一非法整批拒绝；支持带 `configRevision` 并发校验及实时热更新 `companionName`、`dailyLimit`、`willpowerLimit`、`llmLimits.sleep`、`bucketShares`、`timezone`、`autoEssayDailyLimit`、`aux*`、`skill*`、`embedMode`/`embedLocalModel`/`embedApiEndpoint`/`embedModel`/`embedDimensions`、`liveMoodEnabled`、`emotionExpression`、`emotionSensitivity`、`modelJudgeEnabled`、`parallelJudgeEnabled`、`perspectiveHintEnabled`、`backup*` 等。
- **面板路由清单（27 个注册入口）**：`GET /api/lianxi/ops`（同源所有者只读审计与备份巡检）、`GET/POST /api/lianxi/ops/diagnostics`（同源所有者运行诊断读取与清零）、`GET /api/lianxi/status`、`GET /api/lianxi/events`（变化驱动 SSE）、`GET/POST /api/lianxi/config`、`POST /api/lianxi/secret`、`GET/POST /api/lianxi/evolution`、`GET/POST /api/lianxi/skill-evolution`、`GET/POST /api/lianxi/profiles`、`GET/POST /api/lianxi/memory-vault`、`POST /api/lianxi/studio`、`POST /api/lianxi/portable`、`GET /api/lianxi/painting`、`GET /api/lianxi/models`、`POST /api/lianxi/model-models`、`POST /api/lianxi/image-models`、`POST /api/lianxi/model-test`、`POST /api/lianxi/embed-test`、`POST /api/lianxi/model-connect`、`POST /api/lianxi/interact`、`POST /api/lianxi/sleep`、`GET /api/lianxi/portrait`、`GET /api/lianxi/portrait/*.js`、`GET/HEAD /api/lianxi/portrait/*.mp4`、`GET/POST /api/lianxi/custom-portraits`、`POST /api/lianxi/custom-portraits/upload`、`GET/HEAD /api/lianxi/custom-portraits/media`。
- **SQLite 表全景（`SCHEMA_VERSION = 9`，共 35 张表）**：
  - 核心与事件：`meta`、`events`
  - 记忆、向量与档案：`nodes`、`vectors`、`profile_entries`（含用户/项目/自我与事件档案）
  - 事项、档案与来源：`memory_affairs`、`memory_archive`、`archive_terms`、`memory_settled`、`memory_sources`
  - 因果学习：`cause_evidence`、`cause_edges`
  - 经历、关系与表达：`experiences`、`observed_replies`、`quiet_sessions`、`contact_days`、`relationship_days`、`expression_pending`、`expression_feedback`
  - 主动联系与回执：`contact_requests`、`contact_delivery`
  - 审批与治理：`skill_proposals`、`skill_feedback`、`skill_versions`、`skill_usage`、`reply_tuning`、`reply_approvals`、`pending`、`audit_log`、`audit_log_tip`
  - 本子与画室：`notebook_meta`、`notebook_entries`、`studio_requests`、`studio_imports`、`art_signing_key`、`art_drafts`、`art_intents`

---

### 3.6 审计巡检与备份

启动、每日维护与自动轮换之前调用 `audit.verify()`。常规刷新读取缓存摘要，异常编号仅显示给所有者。数据库用当前连接执行 `VACUUM INTO`，不复制持锁的文件。备份时间跨重启保留，优先空槽或无效槽再替换最旧的正常槽。恢复只允许在独立本地命令中显式确认，详见[停机操作](../INSTALL.md#审计检查和停机恢复)。

## 4. 创作与记忆隔离

### 4.1 本子、画稿、服务优先与本地补画

随笔由鲢汐自己写，`engine/src/loop/essay.js` 受独立授权（`autoEssayEnabled`）、配置时区每日篇数上限（`autoEssayDailyLimit`，默认 1，0 取消篇数限制仍受模型预算约束）、日常额度与 `muse` 份额约束；截断时在剩余时限与预算内最多重试 1 次，新消息入队立即打断。本子与画册不参加五层检索；「此刻 → 本子与画册」提供最新随笔与画作预览，目录、正文、原图和任务仅由所有者按需读取。`lianxi_jot` 只在当前私聊追加想法或画稿，`lianxi_draw` 只调用本地画笔。

启用 `imageEnabled` 且服务配置完整时，`lianxi_paint` 为私聊默认首选绘图工具（自主走神作画也优先调用服务），无需逐张确认、可能计费，与 `lianxi_draw` 共用私聊每轮一幅名额。遇到额度不足、服务失败、超时或成品不可取且仍具权限与本地画笔时，由 `engine/src/artist/fallback.js` 按原画意受控本地补画，上游状态与本地回执分开记账；取消、撤权、参数非法、内容拦截与不安全地址绝不补画。原窗同一画意在结果未知、取消或保存异常后 10 分钟内禁止自动重提。网页原私聊回复下由签名 `turnPainting` 展示成品，不自动转发 QQ；若通过 `lianxi_jot` 先留画稿，仍在画室绑定版本、画幅、服务配置与上次请求由所有者点击绘制。

### 4.2 本地画师与署名
- **离线笔触引擎与受控补画**：支持 5 配色、3 画幅、3 背景、18 种笔触、1–36 层、`effort <= 100` 与 `0–100` 画布坐标，绝不接受路径、脚本或外链；`artist/fallback.js` 仅从已验证画意提取有限画材生成合规本地计划。
- **线程隔离**：`paint.js` 启动无环境变量（`env: {}`）、堆限制 `64 MB / 12 MB`、超时 `15 s` 的 `worker_threads` 渲染 PNG；全局单任务互斥。
- **原创署名账本（`art-ledger.js`）**：格式 6 新增 `art_signing_key`、`art_drafts`、`art_intents` 三表，通过 HMAC-SHA256 签名链（`pageSeal` → `ticket` → 图片 SHA-256 `receipt`）核实原创作品与待审画稿；内部 Symbol `artistKey` 隔绝外部篡改。完整设计见 [STUDIO.md](STUDIO.md)。

### 4.3 升级与回退

按格式 3 → 4 → 5 → 6 → 7 → 8 → 9 逐级迁移，依次加入冷档和事项、即时本子和请求记录、原创署名账本、技能反馈与提案、技能版本及使用记录、档案条目。已有旧图保留在旧资料。回滚须恢复旧版程序和完整的迁移前目录。详见[升级说明](../INSTALL.md#6-升级备份回滚)与[工作室契约](STUDIO.md)。

### 4.4 跨模块约束

- [协议适配](PROVIDERS.md)统一宿主与兼容接口的取消和错误边界。主动联系、睡眠和情绪判读沿用原有分桶；[辅助模型](AUX-MODEL.md)仅按用途授权，失败不自动转其他收费服务。
- [技能进化](SKILL-EVOLUTION.md)由同一私聊的三次明确纠正触发。可由主人审核，或在明确授权后由鲢汐对六类陪伴与做事方法自动回测和采纳；支持暂缓草稿凭新反馈接替及自定义/恢复版本独立同题回测。模型复盘须另行授权。默认每天共用 30 次，拒绝、撤回免费。
- [逐轮记忆条](TURN-MEMORY.md)按最终助手消息与回合绑定，只在内存保存受控编号。工作模式排队时以原会话和消息编号摘要保留范围，不缓存正文。
- 运行诊断（`engine/src/core/diagnostics.js`）按自然日统计判读、主动联系、投递与随笔重试截断，仅同源所有者经 `/api/lianxi/ops/diagnostics` 可读可清，不保存原文、会话号或精确时刻。

## 5. 演进路线图与当前实证边界

[单次请求](../../integrations/dsh/README.md)只改变模型当前收到的临时数组。用于重启的磁盘快照在 `core/watchdog.js` 中独立保存。按发布顺序选择快照，核对 SQLite 回执，缺块或来源不符时回退。复述、沉淀和因果整理各自批量提交本地同步写入，等待模型时不占用这些事务。

- **离线与隔离实证（截至 `1.5.0-preview.9`）**：双引擎逐字节一致；根目录全量测试、两套 Node（22.13 / 24.24）隔离升级与回退演练、DSH 0.4 网页首次建档与模拟绘图/补画、订阅模型 30 题合成回测、上海真实午夜与 4 轮 120 虚拟日模拟均已实证留档，详见 [PREVIEW-1.5.0-9.md](PREVIEW-1.5.0-9.md) 与 [EVAL-AND-SOAK-REPORT.md](EVAL-AND-SOAK-REPORT.md)。
- **尚未真实环境实证（严禁虚报）**：授权测试账号的网页 / QQ 真实入站、日常自主触发与语气闭环验收（P0-3，群测暂缓）、真实付费外部模型账单采样与跨多日实机 soak 及 `scars`/`detours` 常数校准（P1-6）、个人档案跨 Agent 共享设计与接入（P2-15）。
- [当前待办](../TODO.md)与[路线图施工蓝图](ROADMAP-PROMPTS.md)分别记录最新验收状态与待办设计提示词。
