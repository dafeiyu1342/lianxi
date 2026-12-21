# 重构合成回放（scripts/refactor-replay.mjs）

用途：在**不接真实模型/外网、只用临时数据目录**的前提下，用固定虚拟时钟和模拟 `judged` 跑的七组合成场景，给“情绪系统重构、移除舞台”留下可重复的旧版差异记录与新版断言。

脚本只读引擎代码，数据目录在运行结束后清理。

## 场景与契约期望

1. **连发且情绪相反**：连续两条相反情绪的消息，每句记忆必须绑定**自己接收时**的情绪与注入时间；两句各写一次；`revision` 前进。
2. **网页切到 QQ**：同一个脑实例，跨窗口延续刚才的情绪；各窗口经历按各自 `windowId` 落库；`revision` 前进。
3. **不同窗口**：共享单一脑状态，但每段经历按自己的 `windowId` 落库、互不覆盖。
4. **自动化不干扰**：`source: 'automation'` 不改变情绪、不写记忆、不把睡着的她叫醒、不推进 `revision`；之后真人消息照常生效。
5. **重复投递**：同一 `eventId` 再投一次，只保留一份记忆、情绪不二次增益，`receive` 返回同一 `revision`。
6. **睡眠唤醒**：睡着时收到真人消息会醒来，并照常产生情绪与记忆。
7. **重启**：快照恢复情绪与 sqlite 里的记忆；`revision` 恢复并能在重启后继续前进。

## 运行方式

```bash
# 基线：从原始仓库副本导入旧版引擎，记录客观差异（预期会有 DIFF；退出码默认 0）
node scripts/refactor-replay.mjs --root /path/to/lianxi-pre

# 基线 + 严格模式：有差异时退出码 1
node scripts/refactor-replay.mjs --root /path/to/lianxi-pre --strict

# 新版：从当前项目 engine/src/core/brain.js 导入并断言；全部通过才退出 0，否则退出 1
node scripts/refactor-replay.mjs

# 需要留存完整报告时
node scripts/refactor-replay.mjs --json /tmp/refactor-replay.json
```

- `--root` 只接受命令行传入，脚本内不硬编码任何备份/个人路径。
- 不带 `--root` 时导入当前项目的 `engine/src/core/brain.js`。
- 新旧接口差异由脚本内的薄适配处理：旧版 `receive` 后按需调用 `brain.step()`；新版 `brain.receive({ windowId, eventId, payload, judged })` 直接写入，不调用 `step`/`stage`，返回 `{ revision, ... }`。
- 全部数据落在 `mkdtemp` 临时目录，场景结束删除；`chatFetch`/`chatSleep` 只计数并抛错，`modelEnabled=false`、`embedMode='off'`，并断言调用次数为 0。

## 说明

- 旧版与新版的检查项相同：基线模式会打印每项的 PASS/DIFF 与客观观测值（情绪维、记忆绑定、时间、窗口 session、revision 等），便于对照；新版模式直接以这些断言退出。
- `node scripts/experience-trace.mjs` 用同一个临时实例连续运行 10 个事件。依次检查私聊约定、失望与道歉、跨窗余韵、群聊隔离、工作失败与重试、拒绝主动联系和次日重启。输出的 JSON 包含合成原话、情绪值、变化缘由和表达倾向。
- 当前版本 7 个场景共 43 项断言。另运行 `node scripts/context-samples.mjs` 输出 6 组合成输入的实际回复上下文。使用 `--root <可信旧版目录>` 可提取对照样本。两个脚本都会导入指定目录里的代码。
- 上下文样本覆盖道歉、本人切窗、其他人群聊、工作失败、拒绝主动联系、过夜重启。脚本只断言输入模型之前能验证的事实。模型实际回复需单独评阅。
- 固定注入的 `now` 用于接收时间和虚拟时钟；引擎内部少数位置（如 sqlite `created_at`、快照文件名）仍读真实 `Date.now()`，脚本只断言与注入时钟直接相关的 `node.at`，不把其余墙钟值当断言依据。

## 旧版基线当前观测到的客观差异（原始副本 9654361）

跑 `--root <原始副本>` 得到 7 个场景、12 项 DIFF（其余 31 项通过），要点：

- **连发且情绪相反**：第一句收到时最强情绪是「悲」，但等第二句进来、`step()` 写记忆时，第一句记忆绑定成了「喜」；第二句也绑定「喜」。
- **重复投递**：同一 `eventId` 被当成两条新消息，记忆节点 1→2，情绪「悲」从 0.15 涨到 0.28。
- **revision 缺失**：旧版 `receive` 不返回 `revision`，`view/status` 也没有 `revision`，重启恢复里同样没有可延续的 revision（因此相关断言在原版全部为 DIFF）。
- **旧版本身已通过的部分**：跨窗口共享同一脑情绪、每段经历按 `windowId` 落库、自动化不改情绪/不写记忆/不叫醒、睡眠中真人消息唤醒并写记忆、重启恢复情绪与 sqlite 记忆、记忆时间使用注入的 `now`。
