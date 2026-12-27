# Lianxi（鲢汐）待办清单

> 本文档是仓库级路线图索引；每项待办对应 [ROADMAP-PROMPTS.md](design/ROADMAP-PROMPTS.md) 中的结构化执行提示词（Prompt Spec）。
> 优先级：**P0**（收口阻塞 / 影响真实使用）→ **P1**（重要质量、运维与认知闭环）→ **P2**（引擎本体稳定后的长期演进）。
> 状态按每项的验收范围标记。必须使用真实通道、外部费用或人工确认而尚未完成的项目保持 `[ ]`。

## P0（收口阻塞）

- [x] **P0-1：`feat/lianxi-1.4-improvements` 合入 `main` 与 1.3→1.4 升级收口** — [设计提示词](design/ROADMAP-PROMPTS.md#1-p0-1featlianxi-14-improvements-合入-main-与-1314-升级收口)
  - 综合能力与画室已合入主分支。1.3 → 1.4.0-preview.3 在两个 Node 版本完成[隔离升级和完整回退](INSTALL.md#6-升级备份回滚)。验收范围截至候选版，未停机或切换线上。
- [x] **P0-2：`feat/lianxi-notes-studio`（本子/画室/本地画师）收尾、内嵌同步与合入** — [设计提示词](design/ROADMAP-PROMPTS.md#2-p0-2featlianxi-notes-studio-收尾内嵌同步与合入)
  - `brain.drawOwn` 和内嵌画笔已接通，工作室测试通过原稿确认、重启、并发与旧资料隔离回归。真实服务商质量另验。
- [ ] **P0-3：授权测试账号网页 / QQ 真实入站与主动联系送达回执闭环验收** — [设计提示词](design/ROADMAP-PROMPTS.md#3-p0-3授权测试账号网页--qq-真实入站与主动联系送达回执闭环验收)
  - 隔离网页实测、QQ 内存传输和中断回放通过。仍待授权测试账号核验真实收发、封闭群隔离、设备送达和语气。见[分通道验收记录](design/LIVE-ACCEPTANCE-CHECKLIST.md)。

## P1（近期推进）

- [x] **P1-4：停机恢复命令与审计巡检告警** — [设计提示词](design/ROADMAP-PROMPTS.md#4-p1-4灾难恢复与审计校验生产运维入口与巡检告警)
  - 可查看同源所有者审计告警并停机预演恢复。旧版格式 3、4、5 的合成槽均已在两个 Node 版本完成恢复，详见[恢复说明](INSTALL.md#审计检查和停机恢复)。
- [x] **P1-5：待办事项（`affairs`）与主动联系承诺（`outreach.reconcile -> loop.setPromised`）边界梳理与可选联动** — [设计提示词](design/ROADMAP-PROMPTS.md#5-p1-5affairs-与主动联系承诺边界梳理与可选联动)
  - 保持两类记录独立，未增加主动轻问。可核对的同一原件办完或取消时只撤销未发提醒，重新打开事项不会恢复旧提醒。
- [ ] **P1-6：真实外部模型质量/成本采样、跨天长期实机运行（soak）与 `scars`/`detours` 常数校准** — [设计提示词](design/ROADMAP-PROMPTS.md#6-p1-6真实外部模型质量成本采样长期-soak-与常数校准)
  - 已加入[本机模型采样与限额保护](design/LOCAL-PROMPT-REVIEW.md)，并保留[历史压力数据](design/EVAL-AND-SOAK-REPORT.md)。未调用外部付费渠道，真实费用、跨天实机运行和常数校准仍待验证。
- [x] **P1-7：Agent 轻量换位思考认知提示（来源 `engine/docs/gap-analysis.md`）** — [设计提示词](design/ROADMAP-PROMPTS.md#7-p1-7agent-轻量换位思考认知提示)
  - 默认关闭，所有者可在「设置 → 日常节律」切换。[八题对照和代理盲审](design/LOCAL-PROMPT-REVIEW.md)已完成，切题表现有波动，不能保证某个模型的回复质量。
- [ ] **P1-8：多功能分支合入后的分支与文档口径归整** — [设计提示词](design/ROADMAP-PROMPTS.md#8-p1-8多功能分支合入后的分支与文档口径归整)
  - 已核对版本、68 个配置字段和[分支归属](design/BRANCH-STATUS.md)。保留全部旧分支和工作区，实际清理仍需所有者逐项确认。

## P2（长期演进）

- [x] **P2-12：LLM Provider 抽象层** — [设计提示词](design/ROADMAP-PROMPTS.md#12-p2-12llm-provider-抽象层)
  - 已接入[统一协议层](design/PROVIDERS.md)，覆盖宿主、兼容聊天和本地／云端向量。取消或错误停止等待，不盲目重试。
- [x] **P2-13：技能自进化** — [设计提示词](design/ROADMAP-PROMPTS.md#13-p2-13技能自进化)
  - [技能进化](design/SKILL-EVOLUTION.md)按原私聊的三次独立纠正生成候选。支持手动审核和单独授权的自主采纳，包含六类陪伴与做事方法，默认每日 30 次。
- [x] **P2-14：逐轮记忆条** — [设计提示词](design/ROADMAP-PROMPTS.md#14-p2-14逐轮记忆条)
  - [逐轮记忆条](design/TURN-MEMORY.md)绑定原会话与完整回复，支持所有者按需查看、撤权失效和关闭清空。

- [ ] **P2-15 个人档案跨 Agent 共享（待设计，未接入）**
  - 安装时提供可跳过的连接向导，默认仅本机。先评估 Google Drive 的应用专用文件和独立私有 Git 仓库。公共源码仓库只放代码与格式说明。
  - 由所有者选择允许共享的用户、项目和自我档案字段，逐个 Agent 授予只读范围。按需取用，保留来源和修订，能审计、撤销、断开和清理本地缓存。明确说明已交付给其他客户端的副本无法保证收回。
  - 不自动上传历史聊天、未确认资料、冷档、凭据或整个数据库。离线仍能使用本机资料。接入前验证授权隔离、删除与冲突处理、备份恢复和安装时跳过连接。

## 已完成里程碑

- [x] **1.5.0-preview.2**　[对话模型连接](design/PROVIDERS.md#模型连接与排查)。宿主请求携带独立临时标识，测试遵守配置上限，区分配置已保存和实际接通。数据库格式 9。
- [x] **1.5.0-preview.1**　[设置与偏好](INSTALL.md#找到模型与预算)。对话模型和调用预算从首页直达，手机逐项编辑，宽屏左右分栏。数据库格式 9。
- [x] **1.4.0-preview.9**　[减少重复输入与十轮复核](design/PREVIEW9-REVIEW.md)。检查同轮撤权、群聊工具、后台额度、技能审批和随笔重试。数据库格式 9。
- [x] **1.4.0-preview.8**　[对话缓存](design/PROMPT-CACHE.md)、短工具步骤的位置复用、判读和创作前缀、单次编码与宿主用量兼容。数据库格式 9。
- [x] **1.4.0-preview.7**　[三类档案册](design/PROFILES.md)、原件核对、逐项授权与按需引用。数据库格式 9。
- [x] **1.4.0-preview.6**　独立技能页、持续改进、原窗联动和可选模型复盘。数据库格式 8。
- [x] **1.4.0-preview.5**　统一面板入口、十景首帧、鲢汐自主随笔与可撤回的技能进化。仍使用数据库格式 7。
- [x] **1.4.0-preview.4**：协议适配、技能审批、逐轮记忆条、工作范围与换位提示。数据库格式 7。

- [x] **1.4.0-preview.3**：合并综合改进、画稿与本地画师，数据库格式 6。
- [x] **1.4.0-preview.2**：本子即时落库与单次请求凭据，数据库格式 5。
- [x] **1.4 改进分支核心能力合入**：治理开关全接通、配置热更新、`lianxi_search`、Owner 五层记忆管理、入睡清空醒着时长、破 200 条检索上限 + 本地/云端嵌入双通道、P1 实时心境锚/细分情绪/跨轮余韵/潜台词判读（已合入 `main`，尚未切换线上）。
- [x] **提示词与文档治理审计优化**：完成 `judge.js`（合法 JSON 示例与单行转义）、`mood-anchor.js`（13 维全覆盖含 `surprised`）、`brief.js`（`BRIEF_RULES` 精炼至 58 词）、`cognition.js`、`sleep-llm.js`（单行转义与三锚点锁定）、`buildSpontaneousPrompt`、`wrapSelfSpeech`、`web-search.js`、`affairs.js`、`reply.js` 优化及回归测试加固，同步内嵌引擎并对齐 `AGENTS.md`、`PROMPT-ARCHITECTURE.md`、`ROADMAP-PROMPTS.md`。
- [x] **1.4.0-preview.1**：`lianxi_state`、五层记忆与四态事项状态机、十景本地短片、数据库格式 4。
- [x] **1.3.0**：移除旧舞台调度，完成 `receive` 原子事务与写锁、十三维情绪/身体与关系联动、空壳复用/`scars`/`detours`/后果学习/自我预测闭环与回复参数审批回退。
