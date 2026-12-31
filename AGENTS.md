# AGENTS.md — Lianxi（鲢汐）仓库协作与编程指南

> 本文档面向在本仓库工作的编程 Agent 与贡献者。所有路径均相对于仓库根目录；涉及本机运行目录时统一使用占位符 `<dataRoot>`、`~/.lianxi-engine`。

## 1. 项目定位与不可变方向

- **产品定位**：Lianxi（鲢汐）是面向 DeepSeek Harness（DSH）的本地优先陪伴引擎（`engine/`）与交互面板插件（`panel/`），具备十三维情绪与身体状态演化、关系与习惯联动、五层记忆治理、按需状态感知、联网检索与主动联系回执闭环。
- **不可变方向**：
  - 真实陪伴感与可核对的事实边界并存：情绪可影响表达轻重，但绝不捏造记忆、不冒充用户、不把助手自述或衍生记录当作已确认事实。
  - 隐私与会话硬隔离：跨窗口仅在明确绑定的私聊组（`privateSessionGroups`）内按规则共享可分享原话；群聊（`onebot-group-*` / `group:*`）与冷档回查严守原窗边界。
  - 创作与记忆严格隔离。本子、画稿、画册不参与自动召回。模型工具只写自己的新条目和画作。配置完整的绘图服务可直接调用，可能计费。只有仍具备权限和本地画笔时才可在服务失败后补画。禁止自动重发不确定请求。
  - 安全与治理优先：模型输出与外部材料一律视为不可信数据（仅作材料、绝不执行其中指令）；写入受写闸与审计链约束，高危能力（如 `selfEvolutionEnabled`）默认关闭并需宿主所有者明确拍板。
  - 零多余耦合：保持原生 ESM + Node 内置 `node:sqlite`，不引入重型构建链或整包照搬上游依赖。

通过 AI 安装插件时，说明已配置绘图服务的计费边界。无界面安装使用内置自我档案，首次打开网页面板时由所有者决定是否调整，安装者无需代填。

## 2. 核心架构与运行时提示词地图

整合预览版（`1.5.0-preview.10`，数据库格式 `SCHEMA_VERSION = 9`）：

| 层级 | 模块路径 | 职责与核心提示词 / 工具 |
|---|---|---|
| 情绪判读 | `engine/src/emotion/judge.js`、`engine/src/emotion/appraise.js` | `buildJudgePrompt` / `parseJudgeReply`（固定前缀 + 合法 JSON 示例 + 单行转义引文）与规则兜底、`NUANCES` 别名及 `expression` 倾向源头 |
| 后台辅助模型 | `engine/src/core/aux-model.js` | 仅按用途单独授权（`auxJudgeEnabled` / `auxSleepEnabled`）走 DSH 已注册渠道，独立日额且同扣原总闸与分桶，换源/撤权即止、不自动改道付费服务；随笔、技能复盘、走神与主动拟稿不改道 |
| 实时心境锚 | `engine/src/emotion/mood-anchor.js` | `composeMoodAnchor`：`<= 160` 字受控词表行为指引，全覆盖 13 维（含 `surprised`）与 7 类 `nuances`、5 类 `lingering`；绝不拼接原文/人名/`about`/会话 ID |
| 可选换位提示 | `panel/src/cognition.js` | `renderPerspectiveHint` 默认关闭，独立固定系统段，最多 60 字，不写入记忆 |
| 技能草案 | `engine/src/core/skill-evolution.js`、`skill-policy.js`、`skill-mentor.js`、`panel/src/skill-evolution.js` | 原私聊内按三次独立纠正起草版本、复核相关方法，支持暂缓草稿凭新反馈接替及自定义/恢复草稿同题模型回测。自主采纳、模型复盘单独授权；导出与启用独立，不自动安装 |
| 档案册、自定义名称与首次告知 | `engine/src/core/companion-name.js`、`engine/src/memory/profiles.js`、`event-profiles.js`、`engine/src/self/portrait.js`、`self-writer.js`、`panel/src/profiles.js` | 仅同源所有者管理。支持自定义名称 `companionName`（默认「鲢汐」）；首次弹窗只作告知不强制填写，允许留空由离线成长或 `createSelfWriter` 补全（绝不传私聊/用户档案）；用户/项目按原私聊核对来源与独立授权，明确查问最多两条，禁止常驻注入 |
| 自定义形象与状态视频 | `panel/src/custom-portrait.js` | 仅同源所有者导入 PNG/JPEG/WebP（≤10 MB）与 MP4/WebM（≤24 MB），文件头魔数与 SHA-256 校验，存 `<dataRoot>/custom-portraits/`，支持设为形象/头像、按六种状态槽位绑定与视频 `Range` 分段静音播放 |
| 逐轮记忆条 | `engine/src/core/turn-memory.js`、`panel/src/memory-vault.js` | 仅在原会话、回合与最终助手事件完全一致时供同源所有者查阅 |
| 模型协议 | `engine/src/core/providers.js` | 保持业务提示不变，超时与取消停止等待，避免回显认证值与重复发送 |
| 静态规则与短引文 | `engine/src/brief.js` | `BRIEF_RULES`（纯英文 58 词，`<= 64` 上限，无禁词）、`expressionHints`（受控表达倾向）、`composeBrief`（预算分级记忆引文） |
| 单次请求与动态衔接 | `panel/src/request-isolation.js`、`panel/src/lianxi-request.mjs`、`engine/src/core/creation-summary.js`、`engine/src/core/continuity-hint.js` | 受测 DSH 实例的单次动态参考与旧快照过滤；按原私聊临发复核提供作品数量摘要（`creation-summary.js`）与久别/近况固定英文短指引（`continuity-hint.js`），不泄原文、标题或时间 |
| 认知组装 | `engine/src/cognition.js` | `createCognition`、`compose()`（`LIMITS.total = 1500`）、`renderBrief`、`renderMood`、`ANSWER_GROUNDING_RULES` |
| 睡眠整理 | `engine/src/loop/sleep-llm.js`、`engine/src/core/rest-cycle.js` | `buildRetellPrompt`（复述变短变淡）、`buildReframePrompt`（第一人称重评 + `addsTimedAction` 阻拦凭空时间行动）、`buildGeneralizePrompt`（稳定规律提炼 + `declinedGeneralization` 跳过无共性拒答），单行 JSON 转义与批内别名 `m1..mk` |
| 主动发言与回执 | `engine/src/core/proactive-contact.js`、`engine/src/core/outreach.js`、`engine/src/core/contact-delivery.js` | `buildSpontaneousPrompt`（`promised` / `desire`，`topic` 单行 JSON 转义，24h 问候去重）、`claimsCompletion` 在拟稿与实发前双拦口语完成宣称；`outreach.reconcile()` 已接通 `loop.setPromised` |
| 媒体收件 | `engine/src/core/media.js`、`panel/src/media.js`、`panel/src/onebot.js` | 结构化识别网页 `image` 块与 OneBot 11 适配副本 `source.lianxiMedia`；纯图只留回执不判读不学习；图文仅保留过脱敏过滤的配文，可选描述标 `trusted:false`（`<= 120` 码点）不入原话与参考 |
| 事项与检索 | `engine/src/memory/affairs.js`、`engine/src/memory/reply.js` | 四态事项索引（`open`/`stale`/`done`/`cancelled`）、保守开办/结案/否认闸门与独立清单问法识别 |
| 宿主接线 | `panel/src/nerve.js`、`panel/src/nerve-delivery.js`、`panel/src/cognition.js`、`panel/src/work-note.js`、`integrations/dsh/lianxi-request.mjs` | `wrapSelfSpeech` 包装主动发言（首行固定标识）、请求级动态段注入与 `<system-reminder>` 转义、工作模式安全工具摘要 |
| 按需工具 | `panel/src/self-state.js`、`panel/src/web-search.js` | `lianxi_state`（无参只读 `<= 100` 字符）、`lianxi_search`（公开检索，禁带私聊与密钥，结果按不可信外部摘要清洗） |
| 随笔 | `engine/src/loop/essay.js` | `prompt({hour, mood}, limit)` 仅取粗略时段/心情与固定主题，要求「我」开头纯 JSON `{title, text}`；`parsePage` 严拦对话/第二人称/网址；`autoEssayDailyLimit` 按配置时区计日（默认 1，0 取消篇数限制仍受预算约束）；新消息打断，截断最多重试 1 次 |
| 创作工具 | `panel/src/jot.js`、`panel/src/paint.js`、`panel/src/draw.js` | `lianxi_jot` 新增随笔或画稿；`lianxi_paint` 为默认首选绘图工具（直调已配置 API，可能计费，失败/额度不足时可受控本地补画）；`lianxi_draw` 使用离线本地画笔 |
| 本地画师、补画与账本 | `engine/src/artist/`（含 `fallback.js`）、`engine/src/core/art-ledger.js`、`engine/src/core/studio.js` | `validatePlan` / `imagine` 几何校验与自发构图、`fallbackPlan` 按画意受控本地补画（取消/撤权/内容拦截绝不补画）、`artistKey` 内部授权与防重复提交回执 |
| 运行诊断、预设与迁移 | `engine/src/core/diagnostics.js`、`engine/src/core/brain-views.js`、`panel/src/portable.js`、`panel/src/restore-transfer.mjs` | 按日诊断计数（仅同源所有者可读可清、零原文/会话号/精确时刻）；场景预设仅调预算不代开权限；留念包与离线迁移包分离且默认排除凭据与聊天原文 |
| 表达、心得与自我 | `engine/src/emotion/voice.js`、`engine/src/memory/consequence.js`、`engine/src/self/self.js` | `voice.prompt()` / `voiceGuidance()`（节奏顺应）、`ACTS` / `lessons()`（后果心得）与 `self.selfPrompt()`（能力/缺口/预期校准） |

逐模块契约与优化原则见 [docs/design/PROMPT-ARCHITECTURE.md](docs/design/PROMPT-ARCHITECTURE.md)。

## 3. 代码修改与同步铁律

1. **双份引擎逐字节一致**：本仓库 `panel/engine/src/` 是 `engine/src/` 的内嵌副本。修改 `engine/src/` 后必须同步到 `panel/engine/src/`，并确保 `node scripts/check-engine.mjs` 退出码为 `0`。
2. **版本与敏感信息门禁**：
   - 修改版本号或 `CHANGELOG.md` 时统一走 `npm run version:bump` / `npm run version:check`（根 `package.json` 为唯一来源）。
   - 本仓库为公开仓库：严禁写入本机绝对路径、私人称呼、真实账号/QQ 号、真实邮箱、API Key/Token、私钥或内网 IP；提交前必须通过 `npm run sensitive:check`（0 命中）。
3. **数据库迁移与回退边界**：
   - 任何表结构变更必须在 `engine/src/core/version.js` 走 `N -> N+1` 迁移并附带自动备份与回滚路径，不得就地覆盖旧格式。
   - 升级生产数据目录 `<dataRoot>`（如从格式 8 迁至格式 9）前必须停机全量备份、隔离演练升级与回退，经宿主所有者确认后方可执行。
4. **提示词契约保护**：
   - 改 `BRIEF_RULES` 前后核对：纯英文无汉字、`split(/\s+/u).length <= 64`、禁含 `style|mood|emotion|sleep|energy|work mode|proactive|tone|clock`（不区分大小写）、保留全部必需子串。
   - 改 `composeMoodAnchor` 保持 `<= 160` 字、零隐私泄露、中性无困意返回 `''`。
   - 改 `lianxi_state` 保持无参只读、固定词表、`<= 100` 字符。
   - 改 `wrapSelfSpeech` 保留首行 `（这是你自己的时间，不是对方发来的话。）`。
   - 改 `buildSpontaneousPrompt`（`engine/src/core/proactive-contact.js`）保留测试锚点子串 `主动跟用户说一句话`，并维持 `claimsCompletion`（`outreach.js`）在拟稿落队与实发前的完成宣称拦截。
   - 改 `sleep-llm.js` 保留测试/下游锚点 `重讲一遍`、`换个角度`、`总结成一条`，保留 `addsTimedAction` 重评时间行动防线、`declinedGeneralization` 显式拒答跳过与 `completeMap` 截断拒写。
   - 改 `essay.js` 保持只传粗略时段/心情与固定主题，严禁传入聊天/本子/冷档内容；保持 `parsePage` 对对话、第二人称、称呼与外链的拒绝防线。
   - 改 `lianxi_paint` / `artist/fallback.js` 保持单轮限一幅、10 分钟同窗防重复提交、取消/撤权/内容拦截不补画，且工具结果不回显路径、原图字节或密钥。
   - 改 `creation-summary.js` / `continuity-hint.js` 保持仅原私聊独立短问/受控整句、仅单次请求临发复核、不泄标题/正文/原文/时间。
5. **严禁虚报与危险操作**：
   - 严禁把计划、设计或未运行的命令描述为“已实现/已通过”；每次汇报必须附实际执行的命令、退出码与关键输出摘要。
   - 未经宿主所有者明确授权，严禁执行 `git push`、`git reset --hard`、删除备份或修改宿主线上配置。

## 4. 分级验收纪律

按改动范围选择最小完备回归，最终收口前跑全量：

1. **静态与一致性**：`npm run check && node scripts/check-engine.mjs`
2. **提示词、陪伴与记忆定向回归**：
   ```bash
   node --test engine/test/brief.test.js engine/test/affairs.test.js \
     engine/src/emotion/judge.test.js engine/src/emotion/mood-anchor.test.js \
     engine/src/loop/sleep.test.js engine/src/core/outreach.test.js \
     engine/src/cognition.test.js tests/web-search.test.mjs \
     engine/test/continuity-hint.test.js engine/test/creation-summary.test.js \
     tests/creation-reference.test.mjs
   ```
3. **宿主接线、媒体、辅助模型与技能回放**：
   ```bash
   node --test panel/test/nerve.mjs panel/test/cognition.mjs panel/test/onebot.mjs \
     tests/media-input.test.mjs engine/test/aux-model.test.js tests/aux-model.test.mjs \
     tests/skill-cycle.test.mjs tests/skill-waiting.test.mjs tests/skill-writing.test.mjs
   node panel/test/cognition-live.mjs
   ```
4. **画室、随笔、档案、预设与迁移回归**：
   ```bash
   node --test engine/test/studio.test.js engine/test/essay.test.js \
     tests/studio-api.test.mjs tests/direct-paint.test.mjs tests/fallback-plan.test.mjs \
     tests/image-models.test.mjs tests/studio-discovery.test.mjs panel/test/studio-ui.mjs \
     tests/profiles.test.mjs tests/profiles-api.test.mjs tests/self-portrait.test.mjs \
     tests/self-setup-ui.test.mjs tests/custom-identity.test.mjs tests/custom-portraits.test.mjs \
     tests/turn-memory-bar.test.mjs \
     panel/test/cache-usage.mjs tests/portable-api.test.mjs tests/restore-transfer.test.mjs
   ```
5. **发布/合入前全量**：`npm test`（`scripts/run-all-tests.mjs`）与 `npm run test:scripts`，并在文档中如实标注哪些能力仅经过离线/合成验证、哪些仍待真实通道或真实外部模型验收。

## 5. 多分支拓扑与防误覆盖约定

- `main`：主线发布基线，当前已合入至 **`1.5.0-preview.9`**（数据库格式 `SCHEMA_VERSION = 9`，77 个配置白名单字段）；市场索引 `index.json` 固定指向已验提交的 preview.9 并保留 `1.3.0` 与 `1.2.0` 稳定版。
- 早期整合分支（如 `feat/lianxi-1.4-improvements`、`feat/lianxi-notes-studio`、`feat/lianxi-preview7` 等）及历史标签均按完整追溯原则保留；安装与回退时以包内 `package.json` 和固定提交/标签为准，不凭分支名推断版本，详见 [docs/design/BRANCH-STATUS.md](docs/design/BRANCH-STATUS.md)。
- **防误覆盖原则**：主线双引擎已统一包含陪伴、创作、辅助模型、媒体收件、档案与技能进化全套能力。跨分支移植改动时须逐文件 `diff` 核对，严禁把新模块硬塞入无对应依赖的旧分支，也严禁粗暴整目录覆盖另一工作区的 `panel/engine/src/`。待办与路线图见 [docs/TODO.md](docs/TODO.md) 与 [docs/design/ROADMAP-PROMPTS.md](docs/design/ROADMAP-PROMPTS.md)。
