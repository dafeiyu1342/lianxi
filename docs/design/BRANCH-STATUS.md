# 预览版分支核对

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

当前候选的数据库格式为 9。白名单共 68 个字段，包含 13 个模型字段、40 个其他所有者字段和 15 个常规字段。归档文档里保留各版本当时的数字。市场索引继续指向已发布版本。
