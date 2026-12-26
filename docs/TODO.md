# Lianxi（鲢汐）待办清单

> 本文档是仓库级路线图索引；每项待办对应 [ROADMAP-PROMPTS.md](design/ROADMAP-PROMPTS.md) 中的结构化执行提示词（Prompt Spec）。
> 优先级：**P0**（收口阻塞 / 影响真实使用）→ **P1**（重要质量、运维与认知闭环）→ **P2**（引擎本体稳定后的长期演进，方向不变）。
> 状态说明：只标记已实证完成的事项；未跑真实通道或真实外部模型的项保持 `[ ]`。

## P0（收口阻塞）

- [ ] **P0-1：`feat/lianxi-1.4-improvements` 合入 `main` 与 1.3→1.4 升级收口** — [设计提示词](design/ROADMAP-PROMPTS.md#1-p0-1featlianxi-14-improvements-合入-main-与-1314-升级收口)
  - 综合能力与画室已在 1.4.0-preview.3 整合。线上切换另行确认，先停机、备份并演练格式 3 → 4 → 5 → 6 及回退。
- [x] **P0-2：`feat/lianxi-notes-studio`（本子/画室/本地画师）收尾、内嵌同步与合入** — [设计提示词](design/ROADMAP-PROMPTS.md#2-p0-2featlianxi-notes-studio-收尾内嵌同步与合入)
  - `brain.drawOwn` 和内嵌画笔已接通，工作室测试通过原稿确认、重启、并发与旧资料隔离回归。真实服务商质量另验。
- [ ] **P0-3：授权测试账号网页 / QQ 真实入站与主动联系送达回执闭环验收** — [设计提示词](design/ROADMAP-PROMPTS.md#3-p0-3授权测试账号网页--qq-真实入站与主动联系送达回执闭环验收)
  - 原版与单次参考副本通过隔离回声验证。真实网页与 QQ 入站、重连、送达及措辞尚未实测，见[真人验收清单](design/LIVE-ACCEPTANCE-CHECKLIST.md)。

## P1（近期推进）

- [x] **P1-4：停机恢复命令与审计巡检告警** — [设计提示词](design/ROADMAP-PROMPTS.md#4-p1-4灾难恢复与审计校验生产运维入口与巡检告警)
  - 可查看同源所有者审计告警并停机预演恢复。旧版格式 3、4、5 的合成槽均已在两个 Node 版本完成恢复，详见[恢复说明](INSTALL.md#审计检查和停机恢复)。
- [x] **P1-5：待办事项（`affairs`）与主动联系承诺（`outreach.reconcile -> loop.setPromised`）边界梳理与可选联动** — [设计提示词](design/ROADMAP-PROMPTS.md#5-p1-5affairs-与主动联系承诺边界梳理与可选联动)
  - 保持两类记录独立，未增加主动轻问。可核对的同一原件办完或取消时只撤销未发提醒，重新打开事项不会恢复旧提醒。
- [ ] **P1-6：真实外部模型质量/成本采样、跨天长期实机运行（soak）与 `scars`/`detours` 常数校准** — [设计提示词](design/ROADMAP-PROMPTS.md#6-p1-6真实外部模型质量成本采样长期-soak-与常数校准)
  - 已完成[离线模板检查与压力演练](design/EVAL-AND-SOAK-REPORT.md)，但真实付费模型下的 `judge` / `sleep-llm` 质量与费用、跨天大记忆量 soak 稳定性以及 `tunnel.js` 中 `scars` / `detours` 阈值校准尚待实证。
- [ ] **P1-7：Agent 轻量换位思考认知提示（来源 `engine/docs/gap-analysis.md`）** — [设计提示词](design/ROADMAP-PROMPTS.md#7-p1-7agent-轻量换位思考认知提示)
  - 已实现默认关闭的独立短句，测试确认不改写记忆和心境段。八题用例见[换位提示](design/PROMPT-ARCHITECTURE.md#210-可选的换位提示)，真实回复质量待盲评。
- [ ] **P1-8：多功能分支合入后的分支与文档口径归整** — [设计提示词](design/ROADMAP-PROMPTS.md#8-p1-8多功能分支合入后的分支与文档口径归整)
  - 文档、版本和分支归属已核对。保留原分支与工作区，清理另需所有者逐项确认。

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

- [x] **1.4.0-preview.3**：合并综合改进、画稿与本地画师，数据库格式 6。
- [x] **1.4.0-preview.2**：本子即时落库与单次请求凭据，数据库格式 5。
- [x] **1.4 改进分支核心能力合入**：治理开关全接通、配置热更新、`lianxi_search`、Owner 五层记忆管理、入睡清空醒着时长、破 200 条检索上限 + 本地/云端嵌入双通道、P1 实时心境锚/细分情绪/跨轮余韵/潜台词判读（待合入 `main` 与线上部署）。
- [x] **提示词与文档治理审计优化**：完成 `judge.js`（合法 JSON 示例与单行转义）、`mood-anchor.js`（13 维全覆盖含 `surprised`）、`brief.js`（`BRIEF_RULES` 精炼至 58 词）、`cognition.js`、`sleep-llm.js`（单行转义与三锚点锁定）、`buildSpontaneousPrompt`、`wrapSelfSpeech`、`web-search.js`、`affairs.js`、`reply.js` 优化及回归测试加固，同步内嵌引擎并对齐 `AGENTS.md`、`PROMPT-ARCHITECTURE.md`、`ROADMAP-PROMPTS.md`。
- [x] **1.4.0-preview.1**：`lianxi_state`、五层记忆与四态事项状态机、十景本地短片、数据库格式 4。
- [x] **1.3.0**：移除旧舞台调度，完成 `receive` 原子事务与写锁、十三维情绪/身体与关系联动、空壳复用/`scars`/`detours`/后果学习/自我预测闭环与回复参数审批回退。
