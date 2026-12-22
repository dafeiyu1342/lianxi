# 发布流程与版本号

## 版本号只有一个来源

以根目录 `package.json` 的 `version` 为准。脚本检查包清单、更新日志和文档标记，发布者核对 Git 标签。

| 地方 | 怎么保证一致 |
|---|---|
| `engine/package.json`、`panel/package.json`、`panel/engine/package.json` | 与根目录版本号一起更新，保留内嵌引擎的依赖配置 |
| `engine/package-lock.json` | 只更新顶层与 `packages[""]` 的项目版本，不改变第三方依赖版本 |
| `CHANGELOG.md` 最新一节标题 `## [x.y.z]` | 自动结转未发布内容。提交前核对版本日期、功能说明和升级限制 |
| `README.md`、`docs/INSTALL.md` 里的 `<!--v-->x.y.z<!--/v-->` 标记 | `bump-version` 一起改 |
| git 标签 `vX.Y.Z` | 手动打，见下 |

```bash
node scripts/check-version.mjs          # 检查，不一致退出码 1（CI 里也会跑）
```

版本号采用 `x.y.z` 格式。发布前核对目标版本，避免回退到旧版本。

## 发一版

1. 改代码，补测试。
2. `node scripts/bump-version.mjs <x.y.z>`，**补全 `CHANGELOG.md` 新增的那一节**（写清楚改了什么、已知问题、**还有哪些没验证**）。
3. 更新 README 的验证范围、安装说明中的示例包名、插件中英文简介及详情图。历史验收记录保留当时使用的提交与版本。
4. 按下节同步内嵌引擎，确认 `node scripts/check-engine.mjs` 通过。
5. 运行 `npm run check` 和 `npm test`。记录跳过项。后者包括引擎双跑、合成回放和 6 组回复上下文检查。涉及记忆或情绪变更时另做同语料的召回对照。已安装 DSH 的验证机还应运行 `node scripts/verify-dsh.mjs` 与 `node scripts/verify-agent-loop.mjs`，记录实际宿主版本与未实测项。
6. 核对暂存区，确保新增文件均已用 `git add` 显式加入。先推送开发分支，按下文核对市场索引。通过合并请求并验证主分支后，给已确认的提交打标签，单独推送本次标签。
   ```bash
   git fetch origin main
   git tag -a vX.Y.Z <已验证的合并提交> -m "vX.Y.Z"
   git push origin refs/tags/vX.Y.Z
   ```
7. 需要源码包时：`git archive --format=tar.gz --prefix=lianxi-X.Y.Z/ -o lianxi-X.Y.Z.tar.gz vX.Y.Z`。

## 同步内嵌引擎

面板默认优先加载 `panel/engine/src/`。在仓库根目录执行以下步骤，确保面板使用经过测试的主引擎代码。

1. 运行 `node scripts/check-engine.mjs`。脚本只读，按相对路径和文件字节比较 `engine/src/` 与 `panel/engine/src/`，包括子目录和测试文件。检查范围不含两棵源码树之外的包清单、文档或脚本。
2. 若报告差异，先备份两棵源码树，逐项核对。将主引擎新增或修改的文件按相同相对路径同步到内嵌目录。遇到内嵌独有的改动，先确认用途，必要时合入主引擎并补测试。确认主引擎已删除且面板不再需要的文件才从内嵌目录移除。
3. 再次运行 `node scripts/check-engine.mjs`。退出码为 0 才继续发布。若仍有差异或目录无法读取，先解决报错。用 `git status --short` 核对两边的新增、修改和删除项，逐项暂存所有待发布的变更。

4. 如果同步涉及 `engine/test/`、`engine/scripts/`、`engine/e2e-verify.mjs` 或 `engine/docs/settings.md`，单独核对内嵌副本中的对应文件。保留 `panel/engine/package.json` 的打包特化，不要把可选依赖、模型文件、开发机配置或数据库复制进面板。
5. 面向旧数据的发布先用临时副本验证迁移和回滚。新旧代码不能同时运行在同一个数据目录上。操作顺序见[安装说明](INSTALL.md)。

## 面板独立安装包

1. 核对十幅原画、十段静音短片、头像和截图的使用范围。源码和安装包均含图片，公开分发前需确认授权。保留 `private: true`，市场通过 Git 源安装。
2. 执行 `node --test tests/standalone-panel.test.mjs`，核对实际 npm 文件清单与完整性。更新根目录许可内容时同步核对 `panel/LICENSE` 和 `panel/THIRD_PARTY_NOTICES.md`。保留 `panel/engine/.npmignore`，避免带入测试或运行数据。
3. 从仓库根目录执行 `npm pack ./panel --ignore-scripts --pack-destination <已存在的输出目录>`。在空目录解包，确认 `package/art/` 下的原图和 `clips/` 下的短片逐一匹配 01、02、03、05 至 11，`package/src/portrait/` 含六个展示模块，`package/engine/src/index.js` 可加载。替换成片时要对照原图核实人物、首尾衔接、触点与闭眼片段，校对 `clips.js` 中的尺寸和两份 SHA-256。用临时数据目录验证带前缀和不带前缀的访问、重连、触摸与睡醒。
4. 源码包另保留测试与文档。核对新增文件是否已进入本次提交，尤其是立绘、头像、介绍截图、动画脚本和新测试。
5. 先推送包含完整插件的提交，再在 `index.json` 中新增版本，使用该提交的 40 位 Git SHA 和秒级时间戳。保留历史版本。Git 来源的图标须使用绝对 HTTPS 地址或解码后不超过 32 KiB 的内嵌图片。两张介绍图随 `panel/docs/images/` 安装。
6. 检查市场索引和插件包的实际安装目标，合并后再给通过验收的主分支提交打版本标签。

## 提交前的敏感信息检查

`node scripts/check-sensitive.mjs` 查通用模式（密钥、私钥、个人目录绝对路径、邮箱、内网 IP）。**个人 / 项目专属的字样**（人名、内部称呼）不要写进公开仓库：放进一个私有文件，每行一个正则，用 `SENSITIVE_DENYLIST=/path/to/file` 指给脚本。`.sensitive-denylist` 已在 `.gitignore` 里。

## 回滚一个有问题的发布

不要改写已推送的标签。发一个修复版（`x.y.z+1`），在 CHANGELOG 里写明；确实有害的版本在 GitHub 上标成 pre-release / 在说明里加警告。
