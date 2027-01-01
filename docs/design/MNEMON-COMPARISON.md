# 鲢汐与 dsh-mnemon 的设计对照

这次对照关注两个问题。鲢汐怎么从纠正里改进陪伴和做事方法，又怎么让所有者核对依据，同时让私聊材料留在获准的范围里？

## 1.6.0-preview.1 与 Mnemon 1.0.12

本轮核对 [Mnemon 1.0.12 源码](https://github.com/omdsh-dev/dsh-mnemon/tree/9c8cf15a563e2593077f00e34ff0c05e4289ef71)。具体行为以[技能说明](SKILL-EVOLUTION.md)为准。

| 参考 | 在鲢汐中的做法 |
|---|---|
| [用户级目标与技能任务](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.12/src/host/skill-evolution.ts) | 新技能默认放到 DSH 用户级技能目录。保留旧私聊许可和本机草稿。仅发布经核验的方法文档，不发布任意脚本 |
| [复盘活跃度](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.12/src/host/review-activity.ts) 与[信号](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.12/src/host/skill-review.ts) | 参考回合、输入长度、工具次数与种类，区分明确指示、方法纠正、成功反馈、流程与替代办法。只提取允许的动作和结果，不外发完整轨迹 |
| [证据分类](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.12/plugins/dsh-mnemon-source-skills/src/triage.ts) | 使用三段证据、二十步和 0.8 的参考线。鲢汐以原私聊完整回合作为证据单元。自动处理另行校验授权和有效性 |
| [采纳判据](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.12/plugins/dsh-mnemon-source-skills/src/auto-adoption.ts) | 同题比较当前版与草稿版，逐个检查项把关，自主采纳还需适用题出现改善。保留鲢汐每天 30 次的共享额度 |

## 1.5.0-preview.8 与 Mnemon 1.0.12

对照 [Mnemon v1.0.10 至 v1.0.12 的提交](https://github.com/omdsh-dev/dsh-mnemon/compare/v1.0.10...v1.0.12)，技能扩展和宿主技能进化模块没有变更。本版主要补上鲢汐在同一原私聊继续学习的步骤。新证据积累到三份时，可为符合授权的暂缓稿另起一版。保留旧稿、重新盲评、明确撤回的边界见[技能进化与撤回](SKILL-EVOLUTION.md#暂缓后怎么继续)。

## 1.5.0-preview.7 与 Mnemon 1.0.10

本轮核对 [Mnemon v1.0.10](https://github.com/omdsh-dev/dsh-mnemon/tree/v1.0.10)。在 v1.0.8 和 v1.0.10 标签之间，技能扩展、宿主技能接线和技能页没有源码差异。对照后增加了[可编辑草稿和模型同题回测](SKILL-EVOLUTION.md#自己写或让鲢汐起草)。

| 源码依据 | 鲢汐的处理 |
|---|---|
| [宿主编排](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.10/src/host/skill-evolution.ts) | 允许从零写、按意见改写，编辑期间旧版继续工作。模型任务只能返回结构化内容 |
| [技能服务](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.10/plugins/dsh-mnemon-source-skills/src/service.ts) | 保存私聊归属、正文、版本和用例。改稿或编辑测试后原成绩失效。历史版本取回后重新验收 |
| [对照判据](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.10/plugins/dsh-mnemon-source-skills/src/auto-adoption.ts) | 草稿与当前版同题比较，任一关键项失败即阻止采纳。委托自动采纳还要求实际改善，双零分不能通过 |
| [审阅界面](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.10/plugins/dsh-mnemon-source-skills/src/client/evolution-page.tsx) | 同页编辑正文、按意见重写、查看原版差异与逐题结果。窄屏纵向展开 |
| [文件格式](https://github.com/omdsh-dev/dsh-mnemon/blob/v1.0.10/plugins/dsh-mnemon-source-skills/src/frontmatter.ts) | 已采纳的做法可单独导出兼容的 Markdown 文档，不自动安装到宿主技能目录 |

## 早期对照版本

- 鲢汐基线为 [1.4.0-preview.5，提交 0850d3b](https://github.com/dafeiyu1342/lianxi/tree/0850d3beeac251443a4633eb1ff28cf453b5e2f4)。本文把当时的行为和 preview.6 的改动分开记录。
- 上游依据为 [dsh-mnemon 1.0.6，提交 bb3781b](https://github.com/omdsh-dev/dsh-mnemon/tree/bb3781be30b1be4301757357d03bd5cdc8895b6c)。同时核对过配套安装的 1.0.5 版本。两者的 [source-skills 模块](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-source-skills/package.json) 均标为 0.6.5。下文描述的宿主调度取自固定的 1.0.6 源码，模块版本相同不能证明两个宿主的调度完全一致。

## 从纠正到可撤回的做法

| 环节 | preview.5 的起点 | Mnemon 的做法 | preview.6 的选择 |
|---|---|---|---|
| 何时复盘 | 上一答过长或结论放在末行，下一句又明确纠正，才有机会形成两类候选 | 宿主在回合结束后统计轮次、文本量和工具活动，结合空闲、冷却和复盘阈值安排审阅 | 沿用原私聊三次独立纠正。新增倾听、一次一步、核实和确认范围。日常闲聊频繁或工具失败本身不会生成技能 |
| 谁起草 | 引擎按固定类别填写模板 | 宿主模型结合轨迹、现有技能、用例和反馈起草，来源模块负责记录、校验和版本管理 | 本机整理适用范围、做法、例外和边界。另获模型授权后，模型只能在本机提供的做法中选择，或保留原状 |
| 怎样留证 | 关联原件和发言回执，不复制整段对话到技能表 | 建议引用轨迹中的步骤，校验后可合并证据，起草时可取相邻步骤 | 保留可核验的原窗回执。所有者看到纠正日期和进度。复盘仅短时保留合规方法词，关闭或重启后不从历史聊天补取 |
| 怎样验收 | 八项字符串整理示例，实际回复另用风格提示 | 对照当前方案与草稿，在同一模型和题集上逐项判定，缺测或退步时停止自动采纳 | 同一决策函数用于本地回测与当轮选择。常规采纳要求全部合格、有改善且不损害相关做法。获准的复盘另对合成问题生成两组答复并盲评 |
| 采纳后怎样改进 | 已采纳项会阻挡同类反馈继续形成候选。手动导出还可能附带自动使用许可 | 区分新建与更新，追踪相关的技能、活动、版本与回测记录 | 已启用的方法可继续积累新纠正。替换前核验父版和受影响的关联规则。仅导出不替换生效版，撤回当前版时只恢复仍合格的上一版 |
| 怎样限制操作 | 每天用量由各窗口共享 | 自动采纳有单独的预约额度，可指定技能目录并维护文件版本 | 保留每日默认 30 次的技能额度。引擎只提供受控短句，导出需所有者确认。没有从上游引入市场、插件安装或脚本执行权 |

Mnemon 的[宿主复盘管线](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/src/host/skill-evolution.ts)负责调度、审阅、生成及判分。[轨迹采集](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/src/host/skill-trajectory.ts)和[提案准入](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-source-skills/src/policy.ts)分别处理步骤与证据。上游的[持久性分级](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-source-skills/src/triage.ts)把至少三个轨迹窗口、二十个步骤和 0.8 置信度作为一项分类标准。这些数字不等同于[自动采纳的对照条件](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-source-skills/src/auto-adoption.ts)，也没有用来跨私聊汇总鲢汐的纠正。

历史实现见 [preview.5 规则](https://github.com/dafeiyu1342/lianxi/blob/0850d3beeac251443a4633eb1ff28cf453b5e2f4/engine/src/core/skill-rules.js)和[审批](https://github.com/dafeiyu1342/lianxi/blob/0850d3beeac251443a4633eb1ff28cf453b5e2f4/engine/src/core/skill-evolution.js)。现行代码将[情境选择](../../engine/src/core/skill-policy.js)、[关联复查](../../engine/src/core/skill-context.js)、[复盘协议](../../engine/src/core/skill-mentor.js)及[版本和授权](../../engine/src/core/skill-evolution.js)分开维护。

## 管理页和查档

Mnemon 的[默认三层策略](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-strategy-default-three-tier/src/strategy.ts)按工作上下文、叙事材料和长期证据划分读取角色，并限制给模型展示的内容。鲢汐沿用身份、规则、知识、近期经历和沉淀档案五层，以及原有的隧道联想。管理页可查到的内容不因此取得对话引用许可。

| preview.5 的限制 | preview.6 的处理 |
|---|---|
| 管理页跨层查找不便，事项列表只展示一批 | 关键词可跨常用四层查找，结果标出来源和有效性。按需展开正文，事项另有分页和状态筛选 |
| 档案先取两项再核验，无效记录可能占满名额 | 原私聊明确提出主题后，最多核对六个候选，跳过损坏或不允许回查的原件，最多提供两条。没有结果时留空 |
| 浏览、逐轮回执和聊天检索的用途容易混淆 | 所有者管理、同一回合的读写凭据和模型输入各自核验。浏览不刷新引用时间，常用四层搜索不包含沉淀档案 |

对照起点可查 [preview.5 记忆管理](https://github.com/dafeiyu1342/lianxi/blob/0850d3beeac251443a4633eb1ff28cf453b5e2f4/engine/src/memory/memory.js)、[档案](https://github.com/dafeiyu1342/lianxi/blob/0850d3beeac251443a4633eb1ff28cf453b5e2f4/engine/src/memory/archive.js)和[逐轮回执](https://github.com/dafeiyu1342/lianxi/blob/0850d3beeac251443a4633eb1ff28cf453b5e2f4/engine/src/core/turn-memory.js)。新版范围见[记忆分层与查档](MEMORY-TIERS.md)。这次没有接管 Mnemon 的数据，也没有将聊天、工作记录、本子和画册合并为统一的复盘材料。

## preview.7 的档案册

查阅 [Mnemon 存储说明](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/docs/zh-CN/reference/storage-model.md)、[运行时资料](https://github.com/omdsh-dev/dsh-mnemon/blob/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-source-runtime/src/controller.ts)和[项目文档模块](https://github.com/omdsh-dev/dsh-mnemon/tree/bb3781be30b1be4301757357d03bd5cdc8895b6c/plugins/dsh-mnemon-source-documents)后，选择了按资料用途拆分、保留来源和处理修订的做法。

| 用途 | Mnemon | 鲢汐的处理 |
|---|---|---|
| 个人资料 | 用户画像与工作记忆分开，按照配置选取使用范围 | 每个私聊单独核对本人原话。已绑定窗口的档案也不合并 |
| 项目资料 | 独立项目文档、来源和修订记录 | 按项目名分组管理目标、约定、决策和进度。替换前对照，旧版进历史 |
| 助手自我 | 此次核对的运行时目标包括用户与工作记忆 | 结合鲢汐已有自我模型，另设反思、主人补充和当前私聊真正生效的方法 |
| 进入上下文 | 运行时按配置生成资料投影，项目文档另行查阅 | 不附整份档案。明确查问时只允许单次使用获准字段 |

操作与边界见[档案册](PROFILES.md)。两者的数据、工具、存储目录和授权保持独立。

## 怎样读验收结果

源码对照说明机制差异。本地回测检查提示选择，模拟接口测试检查授权和流程，真实模型对合成情境的回答只代表该次运行。三者都不能替代真实私聊效果判断。具体结果和操作入口见[技能进化与撤回](SKILL-EVOLUTION.md)。本次未以记忆题库衡量检索质量变化。
