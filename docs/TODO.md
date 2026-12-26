# Lianxi（鲢汐）待办清单

> 本文档是仓库级路线图索引；每项待办对应 [ROADMAP-PROMPTS.md](design/ROADMAP-PROMPTS.md) 中的结构化执行提示词（Prompt Spec）。  
> 优先级：**P0**（收口阻塞 / 影响真实使用）→ **P1**（重要质量、运维与认知闭环）→ **P2**（引擎本体稳定后的长期演进，方向不变）。  
> 状态说明：只标记已实证完成的事项；未跑真实通道或真实外部模型的项保持 `[ ]`。

## P0（收口阻塞）

- [ ] **P0-1：`feat/lianxi-1.4-improvements` 合入 `main` 与 1.3→1.4 升级收口** — [设计提示词](design/ROADMAP-PROMPTS.md#1-p0-1featlianxi-14-improvements-合入-main-与-1314-升级收口)
  - 现状：`feat/lianxi-1.4-improvements`（`1.4.0-preview.1`，数据库格式 4）已整合治理开关、配置热更新、`lianxi_search`、Owner 五层记忆管理、入睡清空醒着时长、破 200 条检索上限 + 本地/云端嵌入双通道、实时心境锚/细分情绪/跨轮余韵/潜台词判读，待全量回归评审后合入 `main`；线上升级前须停机全量备份 `<dataRoot>` 并隔离演练格式 3→4 升级与回退。
- [ ] **P0-2：`feat/lianxi-notes-studio`（本子/画室/本地画师）收尾、内嵌同步与合入** — [设计提示词](design/ROADMAP-PROMPTS.md#2-p0-2featlianxi-notes-studio-收尾内嵌同步与合入)
  - 现状：本分支（数据库格式 6）已推送至远端，但仍存在三处收尾断点——`engine/src/` 尚未将 `drawOwn` 挂接到 `brain`，`panel/engine/src/` 尚未同步 `engine/src/artist/`、`engine/src/core/art-ledger.js` 与 11 个在制修改文件（导致 `panel/test/studio-ui.mjs` 找不到内嵌 `artist/render.js`），以及 `engine/test/studio.test.js` 既有 7 项待收尾失败。
- [ ] **P0-3：授权测试账号网页 / QQ 真实入站与主动联系送达回执闭环验收** — [设计提示词](design/ROADMAP-PROMPTS.md#3-p0-3授权测试账号网页--qq-真实入站与主动联系送达回执闭环验收)
  - 现状：既有 OneBot 与 DSH 传输验证均为离线回放或合成注入；真实账号入站、断线重连、主动联系送达回执与措辞分寸尚待人工闭环验收。

## P1（近期推进）

- [ ] **P1-4：灾难恢复 `rollingBackup.restore()` 与 `audit.verify()` 生产运维入口与巡检告警** — [设计提示词](design/ROADMAP-PROMPTS.md#4-p1-4灾难恢复与审计校验生产运维入口与巡检告警)
  - 现状：`engine/src/core/rolling-backup.js` 的 `restore()` 与 HMAC 哈希链 `audit.verify()` 已有实现与单测，但生产启动/运维链路尚无显式恢复入口与定期巡检告警（RPO=12h）。
- [ ] **P1-5：待办事项（`affairs`）与主动联系承诺（`outreach.reconcile -> loop.setPromised`）边界梳理与可选联动** — [设计提示词](design/ROADMAP-PROMPTS.md#5-p1-5affairs-与主动联系承诺边界梳理与可选联动)
  - 现状注记：**`engine/src/core/outreach.js` 的 `reconcile()` 已为明确联系请求接通 `loop.setPromised(!!next(null, true))`**（含冷却/静默/拒绝/重启恢复约束），无需重复从零接通；本项聚焦明确区分「一般待办事项（`affairs`）」与「明确要求主动联系的承诺（`contact_requests`）」，评估是否需要低频温和的可选联动而不越界打扰。
- [ ] **P1-6：真实外部模型质量/成本采样、跨天长期实机运行（soak）与 `scars`/`detours` 常数校准** — [设计提示词](design/ROADMAP-PROMPTS.md#6-p1-6真实外部模型质量成本采样长期-soak-与常数校准)
  - 现状：时间演化已做离线模拟，但真实付费模型下的 `judge` / `sleep-llm` 质量与费用、跨天大记忆量 soak 稳定性以及 `tunnel.js` 中 `scars` / `detours` 阈值校准尚待实证。
- [ ] **P1-7：Agent 轻量换位思考认知提示（来源 `engine/docs/gap-analysis.md`）** — [设计提示词](design/ROADMAP-PROMPTS.md#7-p1-7agent-轻量换位思考认知提示)
  - 现状：`engine/docs/gap-analysis.md` 记录了轻量 / 中量 / 重量三条候选路径；优先评估轻量认知引导（回答前先理解用户诉求与处境），避免侵入推理框架或增加额外 LLM 往返成本。
- [ ] **P1-8：多功能分支合入后的分支与文档口径归整** — [设计提示词](design/ROADMAP-PROMPTS.md#8-p1-8多功能分支合入后的分支与文档口径归整)
  - 现状：存在多个功能分支/工作区与历史设计文档；待 P0-1、P0-2 合入 `main` 后，经宿主所有者确认归整多余工作区，统一版本、数据库格式（4/6）与验收边界表述。

## P2（长期演进，方向不变）

- [ ] **P2-9：Live2D 13 维情绪驱动立绘** — [设计提示词](design/ROADMAP-PROMPTS.md#9-p2-9live2d-13-维情绪驱动立绘)
  - 方向：借鉴 MIT 许可的 `dsh-whale-girl-live2d` 状态驱动与 `dsh-live2d-avatar` 模型导入；**严禁搬运保留所有权利的素材**。现阶段已先落地十景本地静音循环短片。
- [ ] **P2-10：TTS 情绪语音 + 后续 ASR 耳朵** — [设计提示词](design/ROADMAP-PROMPTS.md#10-p2-10tts-情绪语音--后续-asr-耳朵)
  - 方向：由情绪决定语速、音高、停顿；后续再叠加 ASR 语音输入。
- [ ] **P2-11：玩游戏（Minecraft `mineflayer` / Factorio `RCON`）** — [设计提示词](design/ROADMAP-PROMPTS.md#11-p2-11玩游戏minecraft--factorio)
  - 方向：欲望驱动 + 独立执行通道 + 额度/权限硬闸（旧舞台与内置小助手已在 1.3 移除）。
- [ ] **P2-12：LLM Provider 抽象层** — [设计提示词](design/ROADMAP-PROMPTS.md#12-p2-12llm-provider-抽象层)
  - 方向：借鉴 `xsai` 极简统一 chat 接口按配置分发，不搬整包（保留现有 `chatChannel: host` 与双通道嵌入能力）。
- [ ] **P2-13：技能自进化** — [设计提示词](design/ROADMAP-PROMPTS.md#13-p2-13技能自进化)
  - 方向：对话复盘 → 发现纠正 / 可复用流程 → 起草技能 → 回测打分 → **必须人工采纳**；`selfEvolutionEnabled` 默认关闭，沿用 DSH `SKILL.md` 体系。
- [ ] **P2-14：逐轮记忆条** — [设计提示词](design/ROADMAP-PROMPTS.md#14-p2-14逐轮记忆条)
  - 方向：引擎侧收集本轮读/写/归档的受控节点 ID 随消息带出，面板侧在回复下方渲染可点击记忆条并跳转记忆详情。

## 已完成里程碑

- [x] **1.4 改进分支核心能力合入**：治理开关全接通、配置热更新、`lianxi_search`、Owner 五层记忆管理、入睡清空醒着时长、破 200 条检索上限 + 本地/云端嵌入双通道、P1 实时心境锚/细分情绪/跨轮余韵/潜台词判读（待合入 `main` 与线上部署）。
- [x] **提示词与文档治理审计优化（本分支适用项）**：完成 `lianxi_jot`、`lianxi_draw`（含 `draw.js` 可选链防护与 `registerDraw` 门控单测）、`STUDIO.md` 格式 6 同步、`judge.js`（合法 JSON 示例与单行转义）、`brief.js`（58 词）、`cognition.js`（四态事项边界）、`sleep-llm.js`（单行转义与三锚点锁定）、`buildSpontaneousPrompt`、`wrapSelfSpeech`、`affairs.js`、`reply.js` 优化及回归测试加固，对齐 `AGENTS.md`、`PROMPT-ARCHITECTURE.md`、`TODO.md`、`ROADMAP-PROMPTS.md`（未引入不存在的 `mood-anchor.js`）。
- [x] **1.4.0-preview.1**：`lianxi_state`、五层记忆与四态事项状态机、十景本地短片、数据库格式 4。
- [x] **1.3.0**：移除旧舞台调度，完成 `receive` 原子事务与写锁、十三维情绪/身体与关系联动、空壳复用/`scars`/`detours`/后果学习/自我预测闭环与回复参数审批回退。
