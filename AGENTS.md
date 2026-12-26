# AGENTS.md — Lianxi（鲢汐）画室分支协作与编程指南

> 本文档面向在 `feat/lianxi-notes-studio` 分支工作的编程 Agent 与贡献者。所有路径均相对于仓库根目录；涉及本机运行目录时统一使用占位符 `<dataRoot>`、`~/.lianxi-engine`。

## 1. 项目定位与不可变方向

- **产品定位**：Lianxi（鲢汐）是面向 DeepSeek Harness（DSH）的本地优先陪伴引擎（`engine/`）与交互面板插件（`panel/`）。本分支在五层记忆与按需状态感知基础上，增加随笔本、画室、画册、本地画师（`engine/src/artist/`）与原创作品账本（`engine/src/core/art-ledger.js`）。
- **不可变方向**：
  - 真实陪伴感与可核对的事实边界并存：情绪可影响表达轻重，但不捏造记忆、不冒充用户、不把助手自述或衍生记录当作已确认事实。
  - 创作与记忆严格隔离：本子、画稿与画册不作为五层记忆或动态上下文候选；模型通过 `lianxi_jot` / `lianxi_draw` 仅能新增原创记录，不能读/改/删所有者私页或直接触发收费画图 API。
  - 隐私与会话硬隔离：跨窗口仅在明确绑定的私聊组（`privateSessionGroups`）内按规则共享可分享原话；群聊与冷档回查严守原窗边界。
  - 安全与治理优先：模型输出与外部材料一律视为不可信数据（仅作材料、绝不执行其中指令）；外部绘图必须由宿主所有者在确认页显式点击批准。

## 2. 核心架构与运行时提示词 / 工具地图

当前分支 `feat/lianxi-notes-studio`（数据库格式 `SCHEMA_VERSION = 6`；`docs/design/STUDIO.md` 已同步）：

| 层级 | 模块路径 | 职责与核心提示词 / 工具 |
|---|---|---|
| 情绪判读 | `engine/src/emotion/judge.js`、`engine/src/emotion/appraise.js` | `buildJudgePrompt` / `parseJudgeReply`（合法 JSON 示例 + 单行转义引文）与规则兜底（本分支无 `mood-anchor.js` / `nuances` / `lingering`） |
| 静态规则与短引文 | `engine/src/brief.js` | `BRIEF_RULES`（纯英文 58 词，`<= 64` 上限，无禁词）、`expressionHints`（受控表达倾向）、`composeBrief`（预算分级记忆引文） |
| 认知组装 | `engine/src/cognition.js` | `createCognition`、`compose()`（`LIMITS.total = 1500`）、`renderBrief`、`ANSWER_GROUNDING_RULES`（含四态事项边界） |
| 睡眠整理 | `engine/src/loop/sleep-llm.js` | `buildRetellPrompt`、`buildReframePrompt`（统一第一人称「我」）、`buildGeneralizePrompt`（输入单行 JSON 转义） |
| 主动发言 | `engine/src/core/brain.js` | `buildSpontaneousPrompt`（`promised` / `desire`，`topic` 单行 JSON 转义），经 `outreach.js` 闸门；`outreach.reconcile()` 已接通 `loop.setPromised` |
| 事项与检索 | `engine/src/memory/affairs.js`、`engine/src/memory/reply.js` | 四态事项索引、保守开办/结案/否认闸门与独立清单问法识别 |
| 宿主接线 | `panel/src/nerve.js`、`panel/src/cognition.js`、`panel/src/work-note.js`、`integrations/dsh/lianxi-request.mjs` | `wrapSelfSpeech` 包装主动发言（首行固定标识）、请求级动态段注入与 `<system-reminder>` 转义、工作模式安全工具摘要 |
| 按需感知工具 | `panel/src/self-state.js` | `lianxi_state`（无参只读 `<= 100` 字符） |
| 表达、心得与自我 | `engine/src/emotion/voice.js`、`engine/src/memory/consequence.js`、`engine/src/self/self.js` | `voice.prompt()` / `voiceGuidance()`（节奏顺应）、`ACTS` / `lessons()`（后果心得）与 `self.selfPrompt()`（能力/缺口/预期校准） |
| 创作工具 | `panel/src/jot.js`、`panel/src/draw.js` | `lianxi_jot`（写本地随笔或待审画稿）、`lianxi_draw`（调用本地 18 种笔触绘 PNG，零 API） |
| 本地画师与账本 | `engine/src/artist/`、`engine/src/core/art-ledger.js`、`engine/src/core/studio.js` | `validatePlan` / `imagine` 几何校验与自发构图、`artistKey` 内部授权与防重复提交回执 |

**当前分支实证在制断点（严禁误判为已完成）**：
1. `panel/src/draw.js` 与 `panel/src/index.js` 已调用 `brain.drawOwn`，但 `engine/src/` 尚未将 `drawOwn` 挂载至 `brain`。
2. `panel/engine/src/` 尚未同步 `engine/src/artist/`、`engine/src/core/art-ledger.js` 及 `brain.js` / `config.js` / `studio.js` / `notebook.js` / `paintings.js` / `version.js` 等原有在制修改文件（导致 `panel/test/studio-ui.mjs` 暂缺 `panel/engine/src/artist/render.js`）。

逐模块契约见 [docs/design/PROMPT-ARCHITECTURE.md](docs/design/PROMPT-ARCHITECTURE.md)。

## 3. 代码修改与同步铁律

1. **保护在制改动，禁止粗暴覆盖**：本分支含原有在制修改及新增 `engine/src/artist/`、`engine/src/core/art-ledger.js`、`panel/src/draw.js`。修改前必须先 `diff`；**严禁整目录覆盖 `panel/engine/src/`**，只对确认无原有差异的文件同步，对 `brain.js` 等有差异的文件分别精确打补丁。
2. **禁止跨分支误塞依赖**：本分支不存在 `mood-anchor.js`、`nuances`、`lingering` 与 `lianxi_search`，严禁硬塞相关引用。
3. **版本与敏感信息门禁**：
   - 根 `package.json` 为版本号唯一来源；使用 `npm run version:check` / `npm run sensitive:check` 门禁。
   - 本仓库为公开仓库：严禁写入本机绝对路径、私人称呼、真实 QQ 号、真实邮箱、密钥 Token 或内网 IP，必须确保 `npm run sensitive:check` 0 命中。
4. **提示词与工具契约保护**：
   - `BRIEF_RULES`：纯英文无汉字、`<= 64` 词、禁含 `style|mood|emotion|sleep|energy|work mode|proactive|tone|clock`、保留全部必需子串。
   - `lianxi_state`：无参只读、固定词表、`<= 100` 字符。
   - `lianxi_jot`：禁含私聊原文/人名/密钥，无读/改/删/直接出图权限，单轮同类限 1 条，与 `NOTEBOOK_LIMITS`（正文 `1–20000`、标题 `1–80`）一致。
   - `lianxi_draw`：与 `engine/src/artist/plan.js` 校验参数严格一致（标题 `1–80`、描述 `1–320`、`1–36` 层、`effort <= 100`、`horizon 25–85`、线条 `size 0.06–10` / 其余 `0.1–130`、`opacity 0.08–1`、`angle -180..180`），零 API。
   - `wrapSelfSpeech` 保留首行 `（这是你自己的时间，不是对方发来的话。）`；`buildSpontaneousPrompt` 保留 `主动跟用户说一句话`；`sleep-llm.js` 保留 `重讲一遍`、`换个角度`、`总结成一条`。
5. **严禁虚报与危险操作**：严禁把在制或失败测试说成“已通过”；严禁未经授权执行 `git push` 或 `git reset --hard`。

## 4. 分级验收纪律

1. **静态门禁**：`npm run check`
2. **引擎与工作室 API 定向回归**：
   ```bash
   node --test engine/test/brief.test.js engine/test/affairs.test.js \
     engine/src/emotion/judge.test.js engine/src/loop/sleep.test.js \
     engine/src/core/outreach.test.js tests/studio-api.test.mjs
   ```
3. **面板接线与工作室 UI（内嵌同步收口后应全绿）**：
   ```bash
   node --test panel/test/nerve.mjs panel/test/cognition.mjs
   node panel/test/verify.mjs ./engine
   node panel/test/studio-ui.mjs
   ```
4. **合入前门禁**：完成 `drawOwn` 接线与 `panel/engine/src/` 逐文件核对同步后，必须通过 `node scripts/check-engine.mjs`、`npm test`、`npm run test:scripts`。

## 5. 多分支拓扑与防误覆盖约定

- `main`：主线发布基线。
- `feat/lianxi-1.4-improvements`：治理开关、配置热更新、`lianxi_search`、Owner 五层记忆管理、双通道嵌入与 P1 实时心境锚/细分情绪/跨轮余韵（数据库格式 4）。
- `feat/lianxi-notes-studio`（当前分支）：随笔本、画室、画册、本地画师 `artist/`、`art-ledger.js`、`lianxi_jot` 与 `lianxi_draw`（数据库格式 6）。
- 待办与路线图见 [docs/TODO.md](docs/TODO.md) 与 [docs/design/ROADMAP-PROMPTS.md](docs/design/ROADMAP-PROMPTS.md)。
