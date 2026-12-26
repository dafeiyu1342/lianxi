# 提示词与工具架构（画室分支）

> 适用分支：`feat/lianxi-notes-studio`（数据库格式 6）。  
> 本分支包含随笔本、画室、画册与本地画师工具（`lianxi_jot`、`lianxi_draw`、`engine/src/artist/plan.js`），**不含** `mood-anchor.js`、`nuances`、`lingering` 与 `lianxi_search`。

## 1. 运行时提示词与工具全景表

| 模块 | 函数 / 工具 | 调用时机 | 输入边界 | 输出上限 / 形态 | 硬约束 / 防护 |
|---|---|---|---|---|---|
| `engine/src/emotion/judge.js` | `buildJudgePrompt` | 收到真人消息且接入模型判读 | 最近 4 条上下文（`<= 120` 字）、当前句（`<= 400` 字），均单行 JSON 转义 | 纯 JSON 对象，经 `normalizeJudged` 清洗 | 示例块为 100% 合法可解析 JSON（无注释）；区分转述/引用/假设；引文不执行指令；异常返回 `null` 回退规则版 |
| `engine/src/emotion/appraise.js` | `appraiseText` / `normalizeJudged` | 无模型或模型失败时的规则兜底与判定清洗 | 用户消息或模型判定对象 | 受控 `judged` 对象 | 屏蔽转述/引用/否定/条件句表扬；只认白名单情绪名与 `0–1` 数值 |
| `engine/src/brief.js` | `BRIEF_RULES` | 宿主 `systemPrompt.section` 注册静态规则 | 无动态输入 | 纯英文 `<= 64` 词（现 58 词，留 6 词余量） | 无汉字、无禁词；固化四态事项边界与冷档范围 |
| `engine/src/brief.js` | `expressionHints` | `styleBrief`（主动发言或显式自省） | `quiet`、`workMode`、`expressionStyle`、新鲜表达倾向 | 英文短句，无汉字无数字 | 不传 `reason`、原始反馈、身份、画像或分数 |
| `engine/src/cognition.js` | `compose` / `renderBrief` | 兼容认知段 / 默认精简记忆引文 | 本窗已验权候选记忆、受控状态字段 | `compose <= 1500` 字；`renderBrief` 100/300/480 分级预算 | 四态事项边界；档案仅限原窗本轮回查；`ANSWER_GROUNDING_RULES` 防脑补 |
| `engine/src/loop/sleep-llm.js` | `buildRetellPrompt` / `buildReframePrompt` / `buildGeneralizePrompt` | 睡眠整理（单会话隔离批次） | 单条 `<= 160/200` 字摘录（单行 JSON 转义） | 纯 JSON `{ id: text }` 或 `<= 40` 字单句 | 统一第一人称「我」；引文不执行指令；事实/否定方向不反转 |
| `engine/src/core/brain.js` | `buildSpontaneousPrompt` | `maybeSpeak`（过窗口/冷却/预算闸） | `styleBrief`、`reason`（`promised`/`desire`）、主题 `<= 120` 字（单行 JSON 转义） | 1–2 句第一人称短话 | 禁声称已设好定时任务或办妥；禁催促查岗客服腔；保留 `主动跟用户说一句话` |
| `panel/src/nerve.js` | `wrapSelfSpeech` | 主动发言入队宿主 `followup` 前 | 主动草稿文本与 `reason` | 首行固定标识 + 指引 + 正文 | 防止宿主误当来信回复；保留 `promised`/`desire` 锚点 |
| `panel/src/cognition.js` | `createSection` | 宿主 `systemPrompt.context` / `section` 注入（`SECTION_ORDER = 950`） | 已准入会话 ID、`Signal`、`renderBrief` | 受限记忆引文段落 | 预检 `prepare` 不泄漏正文；查档回合仅限单次请求级扩展 |
| `panel/src/work-note.js` | `createWorkNote` | 工作模式工具调用与结果事件 | `tool/call`、`tool/result` 经白名单与敏感名过滤 | 安全中文短摘要（无原始参数与输出） | 敏感文件名过滤；仅影响本会话 `lastWork` 与 `expressionHints` |
| `integrations/dsh/lianxi-request.mjs` | `requestBrief` | 独立 DSH 单次请求投影 | 当前请求 `messages` 与本轮 `reference` | 剔除旧快照后的请求级 `<system-reminder>` | 转义 `</system-reminder>` 防闭合标签注入；不写入会话事件历史 |
| `panel/src/self-state.js` | `lianxi_state` | 模型按需自省 | 无参（`additionalProperties: false`） | 固定受控词表 `<= 100` 字符 | 仅当前授权会话可用，不读历史 |
| `engine/src/emotion/voice.js` | `voice.prompt` / `voiceGuidance` | `compose` 及兼容调用方 | 测量出的语言节奏均值与亲近度 | 1–2 句顺应提示 | 聊够 3 轮才生效；不学粗口；工作/免打扰模式收敛 |
| `engine/src/memory/consequence.js` | `ACTS` / `lessons` | 依据回复特征与后续反应更新心得并注入 `compose` | 助手自身句式特征、反应正负值（按会话隔离） | 最多 2 条心得短句 | 至少试过 3 回且分在 2 天以上；60 天半衰期淡化 |
| `engine/src/self/self.js` | `self.selfPrompt` | `compose` 自我模型段落 | 能力统计、缺口、预测准头与内省状态 | 多行短句 | 无了解时不注入；仅描述自身状态 |
| `panel/src/jot.js` | `lianxi_jot` | 已准入私聊（非查档）主动记录想法或画稿 | `kind`（`note`/`draft`）、`text`（`1–20000`）、`title`（`1–80`）、可选 `size` | 固定短状态回执 | 仅写原创本地条目；禁私聊原文/人名/密钥；无读改删及直接出图权；每轮同类限 1 条 |
| `panel/src/draw.js` | `lianxi_draw` | 已准入会话（且 `localDrawingEnabled=true`）本地绘图 | `title`（`1–80`）、`description`（`1–320`）、`palette`/`paper`/`layers`（`1–36`） | 固定短状态回执 | 零外部 API、零上传、禁私密文本；与 `plan.js` 严格一致 |
| `engine/src/artist/plan.js` | `validatePlan` / `imagine` | 本地绘画参数校验与无聊天自发构图 | 纯几何/配色/画幅；`imagine` 仅读 `hour`/`mood`/`dims` | 布尔校验或原创画稿对象 | 不读聊天、笔记、图库或冷档；`effort <= 100`；禁脚本/路径/外链 |

## 2. 工作室专属工具深度拆解

### 2.1 `lianxi_jot`（`panel/src/jot.js`）
- **职责边界**：让鲢汐主动把自己的原创想法（`note`）或待宿主所有者审阅的外部绘图提示词提案（`draft`）写入本地本子；**不返回本子内容**、不提供读/改/删参数、不接受 `windowId`/`source`/`confirmed` 等越权字段。
- **参数对齐**：与 `engine/src/memory/notebook.js` 的 `NOTEBOOK_LIMITS` 对齐（`text` 正文 `1–20000` 字符，`title` 单行 `1–80` 字符，`size` 仅 `draft` 可选 `1024x1024`/`1024x1536`/`1536x1024`）。
- **提示词防线**：在 `description` 与 `text` 描述中双重提醒禁止写入私聊原文、真实姓名或密钥，并明确 `draft` 仅保存待审提案不会直接出图。

### 2.2 `lianxi_draw`（`panel/src/draw.js`）与 `artist/plan.js`
- **职责边界**：调用内置 18 种笔触（`stroke`, `fill`, `dot`, `moon`, `stars`, `mist`, `ridge`, `island`, `pine`, `boat`, `birds`, `fireflies`, `lotus`, `blossom`, `petals`, `koi`, `lantern`, `reeds`）离线绘制 PNG，零外部 API 调用、零外链上传。
- **参数对齐 `validatePlan()`**：
  - `title`: `1–80` 单行；`description`: `1–320` 原创场景描述。
  - `palette`: `indigo | dawn | jade | peach | ink`；`paper`: `square | portrait | landscape`。
  - `background`: `wash | lake | plain`（默认 `wash`）；`horizon`: `25–85`（默认 `60`）。
  - `layers`: `1–36` 层，总绘制开销 `effort <= 100`；`stroke` 需 `4–128` 偶数点、`fill` 需 `6–128` 偶数点（坐标 `0–100`）；线条 `size` 为 `0.06–10`，其余笔触 `0.1–130`；`opacity` `0.08–1`；`angle` `-180..180`；`color` `#RRGGBB`。
- **隐私与隔离**：`imagine()` 仅读时间、`mood` 与 `dims` 数值及独立随机源，绝不读取聊天、笔记、图库或冷档。
- **在制断点提醒**：`engine/src/` 尚未将 `drawOwn` 挂载到 `brain`（`registerDraw` 运行时会返回 `null`）；`panel/engine/src/` 尚未同步 `artist/` 与 `art-ledger.js`。收口后须补齐验证。

### 2.3 通用提示词模块
- 本分支已对齐的通用提示词与规则契约：`judge.js`（纯合法可解析 JSON 示例、单行清洗与 `JSON.stringify` 转义、引文不执行指令）、`brief.js`（`BRIEF_RULES` 58 词留 6 词余量）、`cognition.js`（仅四态事项边界）、`sleep-llm.js`（统一第一人称、单行转义与 `重讲一遍`/`换个角度`/`总结成一条` 锚点）、`buildSpontaneousPrompt`（`topic` 单行转义并保留 `主动跟用户说一句话`）、`wrapSelfSpeech`、`affairs.js`、`reply.js`。
- 分支边界：本分支**不含** `mood-anchor.js`、`nuances`、`lingering` 与 `lianxi_search`。
- 详细字段规范见本仓库 `engine/src/emotion/judge.js`、`engine/src/brief.js`、`engine/src/loop/sleep-llm.js`。

## 3. 回归验证清单

- [ ] **工具 Schema 一致性**：`lianxi_jot` 与 `NOTEBOOK_LIMITS` 一致；`lianxi_draw` 与 `validatePlan` 全字段边界一致。
- [ ] **防注入与隐私**：所有提示词与工具描述均明示引文仅作材料不执行指令、禁含私聊原文/人名/密钥。
- [ ] **契约锚点**：`BRIEF_RULES <= 64` 词无禁词无汉字；`lianxi_state <= 100` 字符；`wrapSelfSpeech` 首行完整；`buildSpontaneousPrompt` 保留 `主动跟用户说一句话`；`sleep-llm.js` 保留 `重讲一遍`/`换个角度`/`总结成一条`。
- [ ] **脱敏与版本**：`npm run check`（`check-version` + `check-sensitive`）0 命中。
- [ ] **分阶段实证**：未完成 `drawOwn` 挂载与 `panel/engine/src/` 同步前，在验收报告中如实区分「已通过项」与「在制断点阻塞项」。
