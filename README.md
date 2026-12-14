# 鲢汐 Lianxi · 伴侣引擎

版本 <!--v-->1.2.0<!--/v-->

> **状态声明（请先读）**
> 1.2.0 起，面板**已经装进真实的 DeepSeek Harness（DSH）里运行过**（引擎随面板内嵌，装上即用）。但下面的验证边界仍然成立，请如实看待：
> - 装的是**开发机上的 DSH 实例**，面板在真实浏览器里点开过、状态与设置页正常渲染；**没有在别人的机器 / 别的宿主版本上装过**；
> - 没有接过真实的大模型 / 画图 / 搜索 API（相关路径只用假的 HTTP 响应测过）；
> - 没有长时间连续运行过（没有跑过几天，快照、日志清理、审计链压缩都只在测试里的短时间尺度上验证）。
>
> 下面所有“已验证”都指**自动化测试通过**（外加上述一次实装），不等于“在一切生产环境里都好使”。安装说明（[docs/INSTALL.md](docs/INSTALL.md)）仍建议第一次装的人把实际遇到的问题补回来。
> 许可：**仅供非商业用途**（见 [LICENSE](LICENSE)，它不是标准 MIT）。

**English summary.** Lianxi (鲢汐) is an experimental single-instance "companion brain" for DeepSeek Harness (DSH) hosts: an inner loop that wakes on its own, emotion + neurochemistry, a growing associative memory (regions, tunnels, consolidation, recall competition, reconsolidation), a self model, and governed long-term memory (write gates, review, hash-chained audit). It ships as an `engine/` (plain Node.js ≥ 22.13, no npm dependencies) and a `panel/` (a DSH sidebar bundle with the engine bundled inside, so a market install runs on its own). Non-commercial use only. Many mechanisms are re-implementations of ideas from the MIT-licensed projects listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## 这是什么

一个跑在 DSH 上的**单实例“大脑”引擎**：没人说话时它会自己醒来、有情绪起伏、会记、会忘、会睡觉整理记忆；所有窗口共享同一个“我”。仓库里两个包：

| 目录 | 是什么 | 运行要求 |
|---|---|---|
| [`engine/`](engine/) | 引擎本体：纯 Node.js，**没有 npm 依赖**，存储用 `node:sqlite` | Node ≥ 22.13（本机在 v24.22.1 上跑；CI 在 22.23.5 上跑过） |
| [`panel/`](panel/) | DSH 的侧边栏插件包：状态（实时）+ 设置 + 小助手，三个平级入口；**引擎内嵌在 `panel/engine/`，市场装上即用** | 一个能装 bundle 的 DSH |
| [`docs/`](docs/) | 安装、发布流程、设计稿 | — |
| `scripts/`、`tests/` | 版本一致性检查、敏感信息扫描、一键跑全部测试 | Node |

## 引擎里有什么（都有自动化测试）

- **内循环与舞台**：无聊/冲动驱动的自主醒来；多窗口共享一个注意力焦点，串行调度。
- **情绪与神经化学**：13 维情绪（涨落、互压、封顶）；4 个递质 + 2 个激素，**受体适应**（长期偏高就耐受）；心境、压抑、反刍、混合感受。
- **身体**：时钟、困意、脑力疲劳、注意力、睡眠债。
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
| 引擎单元 / 集成测试 | ✅ 通过（见下方数字） |
| 引擎端到端（`engine/e2e-verify.mjs`） | ✅ 通过，但是**进程内**的，不是真部署 |
| 面板测试 | ✅ 通过，但在**假浏览器 + 一个 React 替身**里跑（`panel/test/mini-react.mjs`），不是真浏览器、不是真 React |
| 独立运行入口 | ✅ 子进程测试过（启动、SIGTERM 存快照退出、下次启动恢复） |
| 在真实 DSH 里安装面板 | ✅ 1.2.0 起在**开发机 DSH** 上装过并点开过（引擎内嵌，装上即用）；**没在别的宿主版本上装过** |
| 真实 LLM / 画图 / 搜索 API | ❌ **没做**（只用假响应测过请求格式与降级） |
| 长时间连续运行 | ❌ **没做** |
| Node 22 | ✅ GitHub Actions 上跑过 **Node 22.23.5，测试通过**（0.2.1 那次）。仍**没在真实部署环境**里用过 Node 22 |
| CI（`.github/workflows/ci.yml`） | ✅ 跑过（0.2.1）。4 个 job：Node 22/24 × UTC/纽约。**第一次跑就抓出了两个本地全绿的真实缺陷**（依赖机器时区、依赖墙钟时序）——见 `CHANGELOG.md`。0.2.1 首跑有 1 个 job 红（那条抖动），0.2.2 修掉 |

发布时（1.2.0）的测试数字：**scripts 自测 8 项；engine 单元/集成 717 项（`npm test` 里连跑两遍，专门抓抖动测试）；engine e2e 12/12 项；panel 14 个套件共 651 项检查**。`npm test` 会跑全部并打印当前数字。

engine 与 panel 的测试另外在 **7 个机器时区**（含 +5:45、+8:45、+14 这类非整点偏移）下跑过，CI 也设成 UTC + America/New_York 矩阵。**v0.2.0 和 v0.2.1 连续两版都在 CI 上暴露出「本地全绿、换环境就红」的问题**：一次是测试依赖机器时区，一次是测试依赖真实墙钟的时序（本机复现率 200 次里 183 次）。这就是本仓库反复强调「只跑了测试」的原因——**连测试本身都需要在不同环境里被验证**。

## 快速开始（只是跑测试）

```bash
node --version          # 需要 >= 22.13，推荐和测试时一致：24.x
npm test                # 版本一致性 + 敏感信息扫描 + scripts/engine/e2e/panel 全部测试
```

装进 DSH 见 [docs/INSTALL.md](docs/INSTALL.md)（1.2.0 起开发机已实装过一次）。

## 已知缺口（如实）

**完整清单见 [`docs/ARCHITECTURE-GAPS.md`](docs/ARCHITECTURE-GAPS.md)**——那份文档写给想判断这插件能不能用的人，逐条说明哪些机制还没做、为什么，以及解法。设计稿的逐轮记录在 [`engine/docs/gap-analysis.md`](engine/docs/gap-analysis.md) 第八、九节。

几条要紧的：

- **没有接模型时，联想 / 复述 / 重评只有“入口”**：浮现的联想只有字面起点，复述用要旨，重评不会写新看法（原版这些由模型完成）。**意思相近**现在有本地嵌入兜底（装好 bge 就现算）；复述 / 重评 / 泛化在接通模型后真用模型（2026-12-14 接上，见 gap-analysis 二十五）。
- 竞争里“对手”的判定**只用内容相似度**（没有原版的“贴合”机制）——贴合（contacts）已做，对手判定仍按相似度。
- 情绪的来源仍是规则（正则），不是模型判断，所以“在乎”的聚合比原版粗（接通模型后由模型读言外之意，规则兜底）。
- ~~空壳复用、说话方式顺应、后果学习（learning）、预料自己等尚未实现。~~ **这几项 2026-12-14 已实现并接进生产路径**（空壳复用还修了「空壳会浮现」「复用带旧痕迹」等正确性问题）；逐条见 [gap-analysis 二十五](engine/docs/gap-analysis.md)。仍开着的缺口以那份文档为准。
- 快照每分钟写整个精神网，记忆很多以后应改成增量（增量快照已做，见 gap-analysis 十一；全量序列化仍随记忆增长）。
- 画图适配 OpenAI 兼容 + 通义万相两种协议；搜索有 Tavily → 必应 → 360 的免费兜底（不是返回空结果）。
- **单大脑的舞台（注意力焦点）仍是纯 FIFO、不分来源**：宿主上跑自动化任务脚本时，脚本输入会挤占真人对话。已引入「鲢汐小助手」把自动化任务分流出舞台（**默认关**，由用户显式开启），但小助手**没有任务发现和调度能力**，只处理宿主推来的、以任务名开头的自动化输入——详见 [docs/ARCHITECTURE-GAPS.md](docs/ARCHITECTURE-GAPS.md) 第三节。

## 设计与来源

- 设计稿：[`docs/design/DESIGN-v1.1.md`](docs/design/DESIGN-v1.1.md)（最初的设计基线；**实现已经走在它前面**，以 `gap-analysis.md` 的“已实现 / 未做”为准）。
- 引擎文档：[`engine/docs/`](engine/docs/)；面板文档：[`panel/docs/DETAIL.md`](panel/docs/DETAIL.md)。
- 很多机制是对 [虚穹枢](https://github.com/mooxy3/xuqiongshu)（源墨衍，MIT）的**逐段对照重写**，治理型记忆对齐 [灵枢](https://github.com/FuRongJun-1999/dsh-memory)（FuRongJun-1999，MIT），学习层借鉴 [Hindsight](https://github.com/vectorize-io/hindsight) 的思路。**完整署名与上游许可证原文在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，分发时必须保留。**

## 更新与发布

版本号以根 `package.json` 为唯一来源，`node scripts/bump-version.mjs <x.y.z>` 一次改全，`node scripts/check-version.mjs` 检查。流程见 [docs/RELEASING.md](docs/RELEASING.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

仅供非商业用途，见 [LICENSE](LICENSE)；上游部分保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

*内容由 AI 辅助生成，已脱敏。*
