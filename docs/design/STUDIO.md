# 随笔与画作

整合预览版 `1.4.0-preview.4` 在「此刻 → 记忆」提供本子、画室和画册。操作界面见[带图导览](../../panel/docs/DETAIL.md#随笔与画作)。

## 谁能做什么

| 入口 | 可以做的事 | 限制 |
|---|---|---|
| 已获准私聊的 `lianxi_jot` | 主动新建一条想法和一份画稿（受 `creativeNotesEnabled` 控制） | 同轮同类只写一次。不能读取、改写、删除或请求外部画图。群聊、查档回合、其他会话和已结束的回合均不可用 |
| 已获准私聊的 `lianxi_draw` | 按鲢汐选择的纸张、颜色和笔触在本地绘制 PNG | 每轮最多一张，不接受现成图片、外链和服务参数。禁用开关、查档、撤回及结束回合均会阻止入册 |
| 自主走神作画（`artist.muse()`） | 满足冷却与状态条件时离线画一幅无聊天依赖的原创新作 | 仅读时间、`mood` 与 `dims`，绝不读聊天、笔记、图库或冷档；全局单任务互斥 |
| 宿主所有者的本子 | 写、读、编辑、分册、标星、置顶、删除、导出 | 多个窗口编辑时核对版本，旧副本不能覆盖新内容 |
| 宿主所有者的画室 | 查看鲢汐的原稿、画幅和目标服务，逐张确认 | 原稿只读。模型、密钥、协议、地址或稿件版本变化后需重新确认 |
| 宿主所有者的画册 | 查看经核验的作品、下载、标星、删除 | 只认本地画笔和已确认服务的创作回执。旧图片及来源不明的文件单列为旧资料，不占 200 张作品名额 |
| 普通登录账号 | 只看到篇数和张数 | 无权获取工作室目录、正文、图片、文件位置或任务 |

开启 `creativeNotesEnabled` 后，支持工具的聊天模型可选择调用写入工具。能否主动使用取决于具体模型与宿主。写入内容对宿主所有者可见，工具参数仍会按宿主规则留在发起会话的历史中。不要把他人的私聊或凭据当作创作素材。本子和画稿不作为五层记忆或动态上下文的候选。

## 如何防止重复提交

1. 鲢汐写下画稿后，所有者在画室核对实际服务来源、模型、尺寸和全部原文。只有点击「同意绘制 1 张」才会发起请求。
2. 先持久化请求编号和摘要，再提交一次。相同编号与同一请求返回原进度，复用编号篡改请求会被拒绝。同一数据目录的外部绘制用独立的 `.studio.sqlite` 锁保护。只在提交和恢复期间持有，避免把另一个实例的在途任务当成崩溃遗留。
3. 断线后用原编号查询。重启只承认有签名回执且原图核验通过的任务。仅有文件或意图时显示结果未知，不自动重发。确认凭据绑定上次任务编号及状态。失败或取消后须重新读取此稿，运行中取得的旧确认也会失效。
4. 取消会中止本地等待并丢弃晚到结果。上游可能已经接受请求，取消不能保证免单。再次提交前请核对服务商的任务或账单。作品无法落盘时应在本次运行中另存文件。

每次只向配置的画图端点提交所选提示及生成参数。本子其他内容、聊天记录、来源和私人设置不会作为绘制材料打包。下载上游返回的图片时会单独核对目标地址，重定向也重新检查，不转发画图密钥。旧的纯链接记录保留提示，不直接在浏览器加载远端图片。

## 本地画师（`engine/src/artist/`）与 `lianxi_draw` 设计

`localDrawingEnabled`（默认 `true`）与外部收费绘图 `imageEnabled` 相互独立。本地画师纯离线生成 PNG，不依赖网络或外部画图服务。

### 几何与笔触契约（`plan.js`）
- **配色（`PALETTES`）**：`indigo`、`dawn`、`jade`、`peach`、`ink`（5 套）。
- **画幅（`PAPERS`）**：`square`（`960×960`）、`portrait`（`840×1120`）、`landscape`（`1120×840`）。
- **背景与地平线**：`background` 为 `wash | lake | plain`（默认 `wash`）；`horizon` 范围 `25–85`（默认 `60`）。
- **18 种笔触（`BRUSHES`）**：`stroke`、`fill`、`dot`、`moon`、`stars`、`mist`、`ridge`、`island`、`pine`、`boat`、`birds`、`fireflies`、`lotus`、`blossom`、`petals`、`koi`、`lantern`、`reeds`。
- **硬边界校验（`validatePlan`）**：`title` 单行 `1–80` 字，`description` 单行 `1–320` 字；`layers` 为 `1–36` 层、总开销 `effort <= 100`；`stroke` 须 `4–128` 偶数坐标、`fill` 须 `6–128` 偶数坐标（画布 `0–100`）；线条 `size` `0.06–10`、其余笔触 `0.1–130`；`opacity` `0.08–1`；`angle` `-180..180`；`color` 为 `#RRGGBB`。不接受任何资源路径、脚本或外链。

### 独立线程渲染隔离（`paint.js` + `worker.js`）
- 渲染运行在独立 `worker_threads` 线程：`env: {}`、`execArgv: []`、`resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 12 }`。
- 每次渲染超时上限 `15 s`，响应 `AbortSignal` 立即终止 Worker；全局同时仅允许 1 个渲染任务（并发返回 `'busy'`）。
- **两条调用通道**：
  1. `lianxi_draw` 工具（`panel/src/draw.js`）：经 `brain.drawOwn(windowId, args, signal)` 校验后落盘，仅返回固定短码（`'Local artwork saved.'` / `'Invalid drawing'` / `'Studio busy'` / `'Already drawn this turn'` / `'Gallery full'` / `'Drawing failed'` / `'Unavailable'`），绝不回显路径或内部错误。
  2. 自主走神作画 `artist.muse()`：启动满 `20 分钟`、距上次本地作画满 `24 小时`、非工作模式且允许走神时触发；`imagine()` 仅读取 `hour`、`mood`、`dims` 与独立随机源，**绝不读取聊天、本子、图库或冷档**。

## 原创署名账本（`art-ledger.js`）与数据库格式 6

当前数据库格式为 **7**。格式 4 逐级迁至 5、6 和 7，最后一级增加技能反馈与提案，保持下列画室表不变。

| 格式版本 | 新增 SQLite 表 | 用途 |
|---|---|---|
| 格式 5（`ensureStudioSchema`） | `studio_requests`、`studio_imports` | 持久化绘制/写入请求凭据、状态（含单 `running` 唯一索引）与导入记录 |
| 格式 6（`ensureArtistSchema`） | `art_signing_key`、`art_drafts`、`art_intents` | 独立签名密钥、画稿来源封印与本地/外部画作意图及完成回执 |

- **HMAC-SHA256 署名核验链**：
  1. `pageSeal`：写入原创画稿时签名 `[draft, source_request, size, note fields...]` 存入 `art_drafts`，防止手改来源字段冒充原创。
  2. `ticket`：发起本地或外部绘制前在 `art_intents` 登记并签名意图。
  3. `receipt`：作品落盘后核对实际文件 SHA-256 摘要（`paintings.digest(id)`）并写入一次性回执；`originals()` 仅认签名与哈希双通过的作品。
- **内部能力隔离**：`artistKey` 为进程内 `Symbol`，`studio.saveLocal()` 严格校验该 `Symbol` 且 `medium === 'local'`，绝不暴露给 HTTP 或模型工具。
- **旧版画稿回填**：首次创建 `art_signing_key` 时，仅当旧版 `studio_requests` 原始工具提交指纹可逐字核对时才承接，其余仍留在本子且不以来源字段单独授权。

## 恢复与数据范围

旧快照仅用于初始化未写入的本子，之后保存不必等待下一次快照。导入旧快照失败时暂缓写新页，避免把未恢复内容盖掉。删除最后一页后仍保留编号与初始化状态。画册按独立文件保存。旧导入记录与绘制任务分开保存。

升级前请先停止旧实例并备份完整数据目录，包括快照、图片和凭据。回滚需同时恢复旧版程序与旧数据。删除页面或作品不会清理已有备份、已导出的文件、剪贴板或模型端历史。

## 离线复验

```bash
node --test engine/test/notebook-store.test.js engine/test/studio.test.js engine/test/painting-storage.test.js engine/test/painting-tools.test.js
node --test tests/studio-api.test.mjs panel/test/studio-ui.mjs
node scripts/run-all-tests.mjs
```

宿主接线的完整命令见[独立 DSH 说明](../../integrations/dsh/README.md)。原版和单次请求副本分别通过 191 次进程内回声请求，覆盖状态、公开检索、写稿和本地画笔。每套生成两幅本地 PNG，单独保留一张旧资料，未调用真实模型、搜索或绘图服务。

服务协议使用固定响应复验。无法据此评价真实服务商的画面质量、可用型号、计费和实际送达。

## 合入回归

旧版直送提示词与导入接口均已撤下。验收同时检查主引擎与安装包内嵌引擎。

1. 在有效私聊、群聊、查档、取消和并发场景测试 `brain.drawOwn`；核对本地 PNG、重启后署名与 24 小时自主绘制间隔。
2. 比对两份引擎文件，并验证四个工具可分别登记、关闭和恢复。
3. 检查不同画稿不能串用确认、旧文件请求号冲突时零调用、旧回执不能重复收费、失效稿不计入待审数。

运行 `npm run check`、`node scripts/check-engine.mjs`、`npm test`、`node panel/test/verify.mjs ./engine` 与 `node panel/test/studio-ui.mjs`。
