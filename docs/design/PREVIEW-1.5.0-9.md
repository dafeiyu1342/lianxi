# 1.5.0-preview.9 使用与验收

**升级前核对「设置 → 工具与服务 → 本子与画图」。** 启用外部绘图并配好服务、模型和密钥后，鲢汐可以直接作画，也能在空闲时主动调用。绘图提供方可能按张计费。只用本地画笔时先关闭外部服务。安装、建立档案、浏览作品都不需要发起绘图。

## 在哪里使用

| 入口 | 可以看到什么 |
|---|---|
| 第一次打开面板 | [默认档案](../../panel/docs/images/setup-9.png)已填入鲢汐的形象。可直接使用，或调整形象、性格、偏好和习惯。无界面安装等所有者打开网页时引导 |
| 此刻 → 档案册 | [自我档案](PROFILES.md)展示鲢汐自己的描述和成长。用户和项目各自记录。事件档案按单件事情展示原判断、实际结果与下次做法。旧综合反思保留原件 |
| 此刻 → 本子与画册 | 预览最新随笔和画作，打开画室或进画册放大原图。私聊中也可请她先记一个点子 |
| 技能 → 待审核 | 候选、草拟与回测、可采纳分开查看。允许手写和让她起草。[生效和撤回条件](SKILL-EVOLUTION.md)保持不变 |
| 设置 → 工具与服务 → 本子与画图 | 自动随笔使用已连接的对话模型。按配置时区每天默认 1 次，设为 0 可取消此项次数上限。模型预算和本子容量仍有效。画图支持手填模型或从已保存的服务拉取列表 |

## 画室与聊天

- 在允许的私聊里，`lianxi_paint` 按新画意调用已配置的服务，`lianxi_draw` 在本机用笔触构图，`lianxi_jot` 保留想法或画稿。私聊一轮最多尝试一幅。群聊不开放这些工具。
- [API 额度不足或调用失败](STUDIO.md)时，可由已开启的本地画笔补画。保留上游状态和本地作品回执。取消、配置变化、权限拒绝、内容拦截都不会以补画继续。服务结果未知时即使已看到本地作品，也请先查服务商账单。
- 网页原私聊在答复下显示作品，另一个会话不获得图片或画意。旧版中没有对应回合凭据的画留在画册。作品不自动转发给 QQ 联系人。

<p align="center">
  <img src="../../panel/docs/images/rain-art-9.png" alt="额度不足后在原网页私聊看到本地补画" width="36%">
  <img src="../../panel/docs/images/rain-gallery-9.png" alt="画册里同一作品标注了本地画笔" width="36%">
</p>

## 验收范围

- 在隔离的 DSH 0.4.0-rc.2 网页首次建档，切换每日次数 1、0、3，手填绘图模型和获取目录。模拟服务分别返回成功、429 以及带额度错误的 400 和 403。各轮只有一笔绘图请求，三次额度不足都用本地画笔补画。320、390、1420 像素宽度核对了网页原图。切换私聊、查看画册和重启后均未重新绘图。
- 在 Node 22.13.0 和 24.24.0 的临时目录内，分别使用 1.4.0-preview.8、1.5.0-preview.6、preview.7、preview.8 建立合成旧库。复核原窗技能、额度、数据库完整性与审计。用新版读取后添加草稿、重启，再用旧代码恢复旧副本。原副本内容保持一致。数据库仍为格式 9。
- 使用本机模拟模型和图片接口，未连接付费图像服务或真实 QQ。目录能列出型号不保证每个型号都支持出图。隐私检查有覆盖范围，画意请勿包含私人资料。复杂人物和数量不保证还原。

- 另在 1.5.0-preview.7 和 preview.8 合成库中重现已确认和待确认的混合反思。两种 Node 版本升级、重启后均可查看旧原件，已有形象与用户偏好保持各自归属。
- 用真实的 DSH 0.4.0-rc.2 和 0.4.1-alpha.1 市场模块解析索引，默认版本为 1.3.0。手选预览版后，从固定提交的隔离 Git 副本试装，核对插件目录和版本。未测试第三方市场的抓取与缓存刷新。

## 复验

在隔离目录运行以下检查。网页测试另需安装 [DSH 插件包](../INSTALL.md)。

```bash
npm run check
node scripts/check-engine.mjs
node --test tests/direct-paint.test.mjs tests/fallback-plan.test.mjs tests/image-models.test.mjs tests/studio-discovery.test.mjs
node --test tests/profiles.test.mjs tests/profiles-api.test.mjs tests/self-portrait.test.mjs tests/self-setup-ui.test.mjs
node --test tests/turn-memory-bar.test.mjs engine/test/essay.test.js panel/test/studio-ui.mjs
npm run test:scripts
npm test
```

[上一版源码](https://github.com/dafeiyu1342/lianxi/tree/804d1fd2f83620940f48efdcaf2d7bc0bfa7e742) · [安装与回退](../INSTALL.md) · [版本说明](BRANCH-STATUS.md)
