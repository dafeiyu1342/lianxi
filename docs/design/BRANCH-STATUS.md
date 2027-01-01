# 版本与分支核对

## 如何选版本

当前预览版 [1.6.0-preview.3](PREVIEW-1.6.0-3.md) 使用[固定提交 `5751377b`](https://github.com/dafeiyu1342/lianxi/tree/5751377b75263127c9617f9f4523edd7ac614f3d/panel)，沿用格式 9。索引保留 `1.6.0-preview.2`、`1.5.0-preview.9`、`1.3.0`、`1.2.0` 的安装目标。预览版需手动选择。

此前的 [1.6.0-preview.2](PREVIEW-1.6.0-2.md) 基于 [1.6.0-preview.1 的固定提交](https://github.com/dafeiyu1342/lianxi/tree/edcda76199630a1c7e78bcbf01c74a86a9a3ca87)，沿用数据库格式 9。市场索引固定到 [`df0eedba` 的插件目录](https://github.com/dafeiyu1342/lianxi/tree/df0eedba376e2c497dc4a6914c287d622f6a0011/panel)，不随分支移动。

[1.6.0-preview.1](PREVIEW-1.6.0-1.md)，基于 [1.5.0-preview.10](https://github.com/dafeiyu1342/lianxi/tree/67b61e45128caffc97b9d083e553b8012e0a8b84)。旧版保留原提交。较早版本可从 [1.5.0-preview.9](https://github.com/dafeiyu1342/lianxi/tree/a396145f550b90a5aec4e76caba67bc08e2516c9)、[1.5.0-preview.8](https://github.com/dafeiyu1342/lianxi/tree/804d1fd2f83620940f48efdcaf2d7bc0bfa7e742)、[1.5.0-preview.7](https://github.com/dafeiyu1342/lianxi/tree/8520bcc05a9f1c12381b78de1a0e610d081c5c14) 与下方标签取得。

下表为 preview.6 期间的恢复核对，按固定标签列出可复现的源码。每次验证都由对应历史版本创建临时数据，再由候选代码读回。覆盖早期单体快照、新版整份与增量快照、正常停机，以及支持事件回执的版本在最后一份快照之后的提交。

| 版本 | 标签指向的提交 | 原库格式 | 恢复场景通过数 |
|---|---|---:|---:|
| [v1.5.0-preview.5](https://github.com/dafeiyu1342/lianxi/tree/v1.5.0-preview.5) | [`0ddf396e`](https://github.com/dafeiyu1342/lianxi/commit/0ddf396ebe5781538b363abc0dfadb547582d3b9) | 9 | 4 |
| [v1.5.0-preview.4](https://github.com/dafeiyu1342/lianxi/tree/v1.5.0-preview.4) | [`3c632ebc`](https://github.com/dafeiyu1342/lianxi/commit/3c632ebcee0128a24f4bca7ddd7f5cdb6ab21e67) | 9 | 4 |
| [v1.5.0-preview.3](https://github.com/dafeiyu1342/lianxi/tree/v1.5.0-preview.3) | [`0e8cba7e`](https://github.com/dafeiyu1342/lianxi/commit/0e8cba7e61b8ce6454359c866b1a8c9832c3325d) | 9 | 4 |
| [v1.5.0-preview.2](https://github.com/dafeiyu1342/lianxi/tree/v1.5.0-preview.2) | [`cf38ea97`](https://github.com/dafeiyu1342/lianxi/commit/cf38ea97392e6ae46d515854c42a7096d63a742c) | 9 | 4 |
| [v1.5.0-preview.1](https://github.com/dafeiyu1342/lianxi/tree/v1.5.0-preview.1) | [`f76b3fce`](https://github.com/dafeiyu1342/lianxi/commit/f76b3fcece4f4b2b68e541fadba9ebbf1e14c9aa) | 9 | 4 |
| [v1.4.0-preview.9](https://github.com/dafeiyu1342/lianxi/tree/v1.4.0-preview.9) | [`7c2fa6bc`](https://github.com/dafeiyu1342/lianxi/commit/7c2fa6bcd5a817dd1458fe60dba7432df7386d54) | 9 | 4 |
| [v1.4.0-preview.8](https://github.com/dafeiyu1342/lianxi/tree/v1.4.0-preview.8) | [`de2fd568`](https://github.com/dafeiyu1342/lianxi/commit/de2fd56851c3f28cf81f4016f1029ca7bbc8b4c4) | 9 | 4 |
| [v1.3.0](https://github.com/dafeiyu1342/lianxi/tree/v1.3.0) | [`c2e5126e`](https://github.com/dafeiyu1342/lianxi/commit/c2e5126e4c595a6ed6d939630ee5cdfd7b2bd78c) | 3 | 4 |
| [v1.2.0](https://github.com/dafeiyu1342/lianxi/tree/v1.2.0) | [`0d1a5d60`](https://github.com/dafeiyu1342/lianxi/commit/0d1a5d606b02e07326b108619ca003f817aaf40a) | 1 | 3 |
| [v0.2.3](https://github.com/dafeiyu1342/lianxi/tree/v0.2.3) | [`ce74331b`](https://github.com/dafeiyu1342/lianxi/commit/ce74331b0bf6d063fdcb5077b8a0edb204059b33) | 1 | 3 |
| [v0.2.2](https://github.com/dafeiyu1342/lianxi/tree/v0.2.2) | [`7d8fe2d8`](https://github.com/dafeiyu1342/lianxi/commit/7d8fe2d83848b9aaefa8310e6dcad566899445ae) | 1 | 3 |
| [v0.2.1](https://github.com/dafeiyu1342/lianxi/tree/v0.2.1) | [`96ede16a`](https://github.com/dafeiyu1342/lianxi/commit/96ede16a85f07087a3a05fb23c7bad234c083710) | 1 | 3 |
| [v0.2.0](https://github.com/dafeiyu1342/lianxi/tree/v0.2.0) | [`ee166fed`](https://github.com/dafeiyu1342/lianxi/commit/ee166fed393d77a50b1f8974a22a57a5d58bd324) | 1 | 3 |

**要精确恢复 preview.9 请使用标签。** 同名远端分支 `1.4.0-preview.9` 与标签 `v1.4.0-preview.9` 指向不同提交。分支少四个提交。要恢复 preview.8，请选 `v1.4.0-preview.8`。代码历史不包含个人数据库、凭据或插件运行时产生的文件。回退需配合[升级前留存的同一份数据](../INSTALL.md#6-升级备份回滚)。

## 2026-12-28 preview.6 开始前

`main` 先合入 preview.4，再合入 preview.5，两个标签均保留。主线和标签的四组 CI 分别通过。可查看 [preview.4 主线](https://github.com/dafeiyu1342/lianxi/actions/runs/52282642927)、[preview.4 标签](https://github.com/dafeiyu1342/lianxi/actions/runs/52283221382)、[preview.5 主线](https://github.com/dafeiyu1342/lianxi/actions/runs/52283267676) 和 [preview.5 标签](https://github.com/dafeiyu1342/lianxi/actions/runs/52283891851)。此时公开历史共有 24 个分支、13 个标签和 199 个提交。

## 2026-12-28 preview.5 开始前

`main` 仍指向 `0e8cba7e`。新增的 [preview.4 功能分支](https://github.com/dafeiyu1342/lianxi/tree/feat/lianxi-reliable-learning) 指向 `3c632ebc`。原有 23 个分支和 11 个标签的提交均在本次开发起点的历史中。

## 2026-12-28 preview.4 开始前

`main`、`feat/lianxi-continuity` 与 `v1.5.0-preview.3` 对应同一提交 `0e8cba7e`。22 个分支和 11 个标签的原提交都可以从主线追溯。Node 22.13 和 24.24 分别通过上表 39 个合成升级、恢复与重启场景。老版本没有存储的数据无法从快照中补出。

## 2026-12-28 preview.3 分支盘点

下表记录推送 preview.3 候选前的 GitHub 分支。以 `main` 的 `cf38ea97` 为基准，原有 21 个分支的独有提交数均为 0，10 个历史标签的目标提交也都可从主线追溯。只保留和核对，不移动旧标签、强推或删除工作区。

| 远端分支 | 盘点提交 | 本地检出情况 |
|---|---|---|
| `main` | `cf38ea97` | 干净 |
| `1.4.0-preview.9` | `6ab0931f` | 干净，保留原始开发点 |
| `feat/config-hot-reload` | `ffe1d844` | 干净 |
| `feat/governance-switches` | `14659de6` | 干净 |
| `feat/lianxi-1.4-improvements` | `eef8c348` | 干净 |
| `feat/lianxi-context-cache` | `527b0a6d` | 干净 |
| `feat/lianxi-emotion` | `989c7de3` | 未检出 |
| `feat/lianxi-evolution-review` | `e9cc23f2` | 干净 |
| `feat/lianxi-memory-tiers` | `b000fa00` | 干净 |
| `feat/lianxi-notes-studio` | `76d8f157` | 干净 |
| `feat/lianxi-panel-layout` | `f76b3fce` | 干净 |
| `feat/lianxi-portrait-video` | `831170ba` | 干净 |
| `feat/lianxi-profiles` | `c9d96c8e` | 干净 |
| `feat/lianxi-roadmap` | `bd57d21c` | 干净 |
| `feat/memory-vault-manager` | `f19ea44e` | 干净 |
| `feat/recall-embed-and-settings` | `6a83bc3e` | 干净 |
| `feat/search-tool` | `9b061581` | 干净 |
| `feat/sleep-awake-reset` | `2ce69d3d` | 干净 |
| `fix/lianxi-host-connect` | `cf38ea97` | 干净 |
| `fix/lianxi-p0-acceptance` | `c137e38d` | 干净 |
| `integration/lianxi-1.4-preview.3` | `c44f9914` | 干净 |

本地同名 preview.9 开发分支仍在 `dad4e531`，落后远端 10 个提交，无独有提交。额外的保留分支已经在主线历史内。10 个独立检出的工作区中，9 个合计另有 14 个只在本机可见的提交。它们留在本机，未纳入公开版本。所有旧工作区在盘点时都没有未提交改动。

复核时先用 `git ls-remote --heads --tags origin` 确认标签对象和解引用后的提交，再运行 `git branch -r --no-merged origin/main` 和 `git worktree list --porcelain`。对每个工作区单独查看 `git status -sb`。分支合入并不代表工作区可以删除。

## 较早的整合关系

缓存分支 `feat/lianxi-context-cache` 基于[档案版](https://github.com/dafeiyu1342/lianxi/pull/7)的 `c9d96c8`。档案分支 `feat/lianxi-profiles` 从[技能版](https://github.com/dafeiyu1342/lianxi/pull/6)的 `e9cc23f` 分出，档案增量可独立审阅。技能版以 `0850d3b` 为基线，含已合入主线的 [P0](https://github.com/dafeiyu1342/lianxi/pull/4) 与 [preview.5](https://github.com/dafeiyu1342/lianxi/pull/5)。

## 先前的分支快照

2026-12-26 以主分支 `f860356` 为基线核对。下表列出现有分支的本地提交、相对主分支的独有提交数和工作区状态。本次新建的 `feat/lianxi-roadmap` 从 `c137e38` 出发，包含 [P0 的改动](https://github.com/dafeiyu1342/lianxi/pull/4)，作为独立候选保留。

| 分支 | 提交 | 独有提交 | 工作区 | 建议 |
|---|---|---:|---|---|
| `feat/config-hot-reload` | `ffe1d84` | 0 | 干净 | 已合入，保留待确认 |
| `feat/governance-switches` | `14659de` | 0 | 干净 | 已合入，保留待确认 |
| `feat/lianxi-1.4-improvements` | `eef8c34` | 0 | 干净 | 已合入，保留待确认 |
| `feat/lianxi-emotion` | `989c7de` | 0 | 未检出 | 已合入，保留待确认 |
| `feat/lianxi-memory-tiers` | `b000fa0` | 0 | 干净 | 已合入，保留待确认 |
| `feat/lianxi-notes-studio` | `76d8f15` | 0 | 干净 | 已合入，保留待确认 |
| `feat/lianxi-portrait-video` | `831170b` | 0 | 干净 | 已合入，保留待确认 |
| `feat/memory-vault-manager` | `f19ea44` | 0 | 干净 | 已合入，保留待确认 |
| `feat/recall-embed-and-settings` | `6a83bc3` | 0 | 干净 | 已合入，保留待确认 |
| `feat/search-tool` | `9b06158` | 0 | 干净 | 已合入，保留待确认 |
| `feat/sleep-awake-reset` | `2ce69d3` | 0 | 干净 | 已合入，保留待确认 |
| `fix/lianxi-p0-acceptance` | `c137e38` | 3 | 干净 | 保留 |
| `integration/lianxi-1.4-preview.3` | `c44f991` | 0 | 干净 | 已合入，保留待确认 |
| `main` | `f860356` | 0 | 干净 | 保留 |

所有列出分支的本地与远端提交一致。原有 11 个功能分支和一个整合分支均可从主线追溯。没有删除分支、工作区或备份。若日后清理，须先重新检查工作区和远端状态，并由所有者逐项确认。

发布 `1.5.0-preview.9` 时，数据库格式为 9。白名单共 77 个字段，包含 13 个主模型字段、7 个辅助模型字段、4 个预算字段、38 个其他所有者字段和 15 个常规字段。归档文档里保留各版本当时的数字。市场中的旧版仍使用原固定提交。
