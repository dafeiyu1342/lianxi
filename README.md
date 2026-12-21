# 鲢汐 Lianxi · 伴侣引擎

版本 <!--v-->1.2.0<!--/v-->

> **当前工作树是情绪系统重构候选版，版本标记沿用上次发布号。**
> 鲢汐把同一个人的感受带进聊天和工作。一次输入就能形成经历，已经移除舞台、抢焦点和每秒出队。接入方式、迁移步骤与回滚见[安装说明](docs/INSTALL.md)。
>
> 已在独立的 DSH 0.3.0-rc.4 Web 实例中从本地安装包试装，验证左栏入口、九景互动、实时更新和重连。测试使用临时账号与数据目录。未改动用户实例，未向真实网页或 QQ 会话发消息。长期运行与外部服务仍需独立验证。
>
> 代码许可限非商业用途，参阅 [LICENSE](LICENSE)。九张形象图由使用者提供，公开分发原图或衍生动画前需另行确认授权。

**English summary.** Lianxi (鲢汐) is an experimental single-instance "companion brain" for DeepSeek Harness (DSH) hosts: an inner loop that wakes on its own, emotion + neurochemistry, a growing associative memory (regions, tunnels, consolidation, recall competition, reconsolidation), a self model, and governed long-term memory (write gates, review, hash-chained audit). It ships as an `engine/` (Node.js ≥ 22.13, optional local embeddings) and a `panel/` (a DSH sidebar bundle with the engine bundled inside, so a market install runs on its own). Non-commercial use only. Many mechanisms are re-implementations of ideas from the MIT-licensed projects listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## 这是什么

**引擎保存经历，DSH 插件接入消息和工具，Agent 负责表达。** 感受、疲劳和睡眠在同一实例里连续变化。聊天原文和关系按会话隔离。只有管理员明确绑定的私聊会话可以互相调取记忆，群聊不能加入绑定。

比如，网页里道歉后，鲢汐可能还有些委屈，也松了口气。此时在已绑定的 QQ 私聊说“在吗”，回复可以柔和一些，不必复述前因后果。切到工作模式后仍然有感受，但优先交代工作结果，并暂停主动联系。工作记录按来源会话隔离，不会被其他私聊或群聊召回。

| 目录 | 是什么 | 运行要求 |
|---|---|---|
| [`engine/`](engine/) | 核心用 `node:sqlite`，本地向量检索可选装 `@huggingface/transformers` | Node ≥ 22.13，本地验收使用 22.13.0 和 24.24.0 |
| [`panel/`](panel/) | DSH 侧边栏保留状态、设置两个入口；面板内有「此刻 / 工作 / 设置」导航、实时状态与安全互动；内嵌引擎在 `panel/engine/`，可安装本地 bundle | 一个能装 bundle 的 DSH |
| [`docs/`](docs/) | 安装、发布流程、设计稿 | — |
| `scripts/`、`tests/` | 版本一致性检查、敏感信息扫描、一键跑全部测试 | Node |

## 引擎里有什么（都有自动化测试）

- **直接接收经历**。同一会话有稳定消息 ID 时重投只处理一次。情绪评估有时限，本句的时间与感受随记忆保存。定时任务、回声与未知来源不当作真人。
- **[回复中的记忆与表达习惯](docs/design/CONTINUITY.md)**。近期明确更正可跨过寒暄，绑定私聊也会重新核对权限。单独的一句“这次简短点”只管本轮，明确说“忘记我之前的表达偏好”可以撤回。面板仅显示来往汇总。
- **回复参数审批**。默认关闭。宿主所有者可以建议调整记忆条数和摘录长度，核对差异后批准、拒绝或回退。代码和原话均不随审批改动。
- **主动联系**。仅向原私聊发起，遵守拒绝、安静时段、冷却、工作和睡眠。明确请求按记忆引用保留，普通“记得”不会生成约定。精确定时请使用宿主的定时任务。
- **[情绪与神经化学](docs/design/EMOTION.md)**。十三维感受同时结算，分别保留即时反应、余韵和心境。重复说同一件事时逐渐适应，对方情绪转折时重新响应。支持克制、反刍、混合感受及四种递质和两种激素的受体适应。
- **[身体与关系](docs/design/REGULATION.md)**。同一句话在不同精力、压力和熟悉程度下会有不同的影响。各私聊分别记录来往、明确支持、冲突与修复，只有管理员绑定的会话可合看。熟悉度与信任不用于授权，免打扰始终优先。
- **动态形象**　此刻页用九幅原画表现鲢汐的活动和感受。轻抚头顶、点脸颊或投喂，收到回执后她会做出相应动作。摸花冠、碰尾鳍和相册试播只改变本机画面。睡着时可以吹梦泡，唤醒由「叫醒」按钮控制。
- **相册与点阵**　点右上角相册可查看全幅动画、试播每幅的专属动作、固定形象或恢复自动切换。动效可关，系统减少动态也会生效。相册左侧可切换点阵形象。详见[九个场景](panel/docs/DETAIL.md#九个场景)。
- **记忆精神网**：8 个脑区（发育顺序、海马→皮层的巩固搬家、沉默旧份）、神经元与隧道、活跃度、久不用沉睡。
- **突触标记与捕获**；**浮现**（字面 IDF + 联想 + 意思相近 + 情境 + 心境 + 清晰度 + 注意力、话到嘴边、去甲增益）；**竞争抑制与消退**；**提取即再巩固（改写窗口）**；睡眠回放 / 定型 / REM / 复述 / 重评。
- **性格**由“在乎 / 习惯化 / 关切 / 感染 / 习惯清单”长出来（**故意没有性格轴**）；**自我模型**（能动感、利害、知不知道、“不对劲”信号）。
- **欲望**（接多巴胺）、**因果学习**（防僵化五条）、**治理型记忆**（写闸分层、审批裁决、哈希链审计、遗忘四态、演化账本）。
- **日志清理**：每类单独设保留天数；审计链**压缩而不是删除**（已签名的检查点，可验签）。
- **崩溃恢复**：快照原子写、坏快照退到上一份、启动时恢复；`node engine/src/index.js` 可独立运行，收到 SIGTERM/SIGINT 存快照后退出。
- 画图 / 搜索工具适配（没配 API 就静默降级）；API 密钥存凭据库，不进 `config.json`。

## 验证了什么、没验证什么

| 项目 | 状态 |
|---|---|
| 引擎单元 / 集成测试 | 本地双跑通过，缺少可选 BGE 模型时会有条件跳过 |
| 合成体验 | [7 组回放](docs/design/REFACTOR-REPLAY.md)、[6 组情绪轨迹](docs/design/EMOTION.md)、[6 组身体与关系回放](docs/design/REGULATION.md)、6 组回复上下文检查与 10 个连续事件均使用临时目录 |
| DSH 请求顺序 | 本机 0.3.0-rc.4 使用真实 AgentLoop 和回声适配器，可运行 `node scripts/verify-agent-loop.mjs` |
| 引擎端到端（`engine/e2e-verify.mjs`） | ✅ 通过，但是**进程内**的，不是真部署 |
| 面板测试 | 模拟浏览器套件与独立包检查。另用 Chrome 159、ReactDOM 18.3.1 和临时引擎验证同源服务、子路径、九幅动画、触摸、睡眠与工作模式 |
| 独立运行入口 | ✅ 子进程测试过（启动、SIGTERM 存快照退出、下次启动恢复） |
| 在真实 DSH 里安装面板 | 已从 `.tgz` 安装到全新 Web 配置，验证根路径与 `/ui/` 代理。测试宿主只有本机回环网络 |
| 真实 LLM / 画图 / 搜索 API | ❌ **没做**（只用假响应测过请求格式与降级） |
| 时间演化 | 已模拟 7 天。尚未在真实服务上连续运行候选版 |
| Node 22 | 已用最低声明版本 22.13.0 在独立环境验证。实际部署环境另验 |
| 持续集成 | [GitHub Actions](https://github.com/dafeiyu1342/lianxi/actions/workflows/ci.yml) 检查 Node 22 和 24 在 UTC 与纽约时区的行为。本地另测上海时区与可选模型 |

具体结果见[候选版验收记录](docs/design/REFACTOR-ACCEPTANCE.md)。运行 `npm test` 可查看当前计数。它会核对两份 `src` 的全部文件，引擎单元与集成套件连续执行两次。可选宿主验证脚本单独运行，不要求开发者安装 DSH。

## 快速开始（只是跑测试）

```bash
node --version          # 需要 >= 22.13，推荐和测试时一致：24.x
npm test                # 版本一致性 + 敏感信息扫描 + scripts/engine/e2e/panel 全部测试
node scripts/experience-trace.mjs   # 看同一实例从聊天、工作到次日重启的 10 次感受
node scripts/emotion-trace.mjs      # 比较密集重复、间隔重复、悲喜交集、道歉、夸奖与工作反馈
node scripts/regulation-trace.mjs   # 比较身体反馈、关系修复、反刍、意愿、互动和主动回忆
node scripts/continuity-trace.mjs   # 回放更正、表达、校准、模拟回执、关系汇总和参数回退
```

装进 DSH 前请阅读[安装说明](docs/INSTALL.md)。已有数据先停机备份，首次启动会升级到数据库格式 3。回退时使用升级前的完整目录。同一数据目录只能由一个运行中的引擎持有。

## 使用边界

- 网页和 QQ 要接入同一引擎实例才能共用情绪。不同机器和不同数据目录不会自动同步。匿名事件没有可靠 ID 时，无法保证跨重启去重。
- 聊天模型可以独立配置。感受判断在无模型、超时或输出无效时回到本地规则。语义检索还需要可选依赖和本地权重。没有这些条件也可使用字面检索。
- 只有可信的 DSH 管理员应访问面板。绑定私聊的配置只从数据目录读取。请勿把面板当成按聊天对象隔离的公共服务。
- 主动联系分别记录宿主接手、会话输出和传输回执。DSH 原生接线能确认入队和会话输出。只有可信传输适配器能确认发送或送达。结果不明时不会自动重发，已经对外发送的消息无法撤回。
- [历史缺口清单](docs/ARCHITECTURE-GAPS.md)记录早期设计问题。当前已验证范围与未验证项见[重构清单](docs/design/REFACTOR-v2.md)。

## 设计与来源

- [当前重构清单与迁移契约](docs/design/REFACTOR-v2.md)和[初始设计基线](docs/design/DESIGN-v1.1.md)。
- 引擎文档：[`engine/docs/`](engine/docs/)；面板文档：[`panel/docs/DETAIL.md`](panel/docs/DETAIL.md)。
- 很多机制是对 [虚穹枢](https://github.com/mooxy3/xuqiongshu)（源墨衍，MIT）的**逐段对照重写**，治理型记忆对齐 [灵枢](https://github.com/FuRongJun-1999/dsh-memory)（FuRongJun-1999，MIT），学习层借鉴 [Hindsight](https://github.com/vectorize-io/hindsight) 的思路。**完整署名与上游许可证原文在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，分发时必须保留。**

## 更新与发布

版本号以根 `package.json` 为唯一来源，`node scripts/bump-version.mjs <x.y.z>` 一次改全，`node scripts/check-version.mjs` 检查。流程见 [docs/RELEASING.md](docs/RELEASING.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

仅供非商业用途，见 [LICENSE](LICENSE)；上游部分保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

*内容由 AI 辅助生成，已脱敏。*
