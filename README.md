<p align="center">
  <img src="assets/icon-180.png" width="104" height="104" alt="鲢汐的花冠头像">
</p>

<h1 align="center">鲢汐 · Lianxi</h1>

<p align="center">DeepSeek Harness 的陪伴插件 · v<!--v-->1.6.0-preview.3<!--/v--> · 整合预览</p>
<p align="center">
  <a href="docs/INSTALL.md">安装与升级</a> ·
  <a href="panel/docs/DETAIL.md">面板导览</a> ·
  <a href="docs/design/PROFILES.md">档案册</a> ·
  <a href="docs/design/MEMORY-TIERS.md">五层记忆与隐私</a> ·
  <a href="docs/design/PROMPT-CACHE.md">缓存与用量</a> ·
  <a href="docs/design/PREVIEW-1.6.0-3.md">本版验收</a> ·
  <a href="docs/design/PREVIEW9-REVIEW.md">十轮复核</a> ·
  <a href="CHANGELOG.md">更新记录</a>
</p>

鲢汐会记住你说过的事，听懂后来那句“我说错了”，也会在你忙的时候安静下来。打开面板，能看到她现在的心情、精力和困意。摸摸头，或等她睡着时轻点画面，看看梦泡飘起来。

![鲢汐的此刻页。左侧是立绘和摸头、戳脸、投喂、哄睡四个动作，右侧显示精力、困意、脑疲劳和情绪变化。](panel/docs/images/now.jpg)

## 让 DSH 的 AI 安装

先让 AI 用 `plugin_manager` 的 `list_bundles` 核对是否已经装过。确认安装范围后，将下面的 JSON 作为工具参数。复制时保留完整提交号和 `&path:/panel`。

```json
{
  "action": "install_bundle",
  "target": "git+https://github.com/dafeiyu1342/lianxi.git#4c74c8e9d29c57f3792d4bd35974fd87230a0a28&path:/panel"
}
```

这是 Git 仓库的子目录安装地址。`@local/lianxi-panel` 是安装后的包名，在 npm 按名字搜索可能返回 404。`index.json` 供市场读取，不能作为安装包。已安装的服务升级前请[停机备份](docs/INSTALL.md#6-升级备份回滚)。[查看安装结果和排查方法](docs/INSTALL.md#ai-安装与核对)

## 这次更新了什么

**每人一份全局档案。** 打开「此刻 → 档案册」，最先看到的是「我的档案」。同一个 QQ 换窗口仍归在一起。如果这个 QQ 也是你的，在「管理来源」里把它归到「我的档案」。项目按名称查看，单件反思按时间集中展示。普通聊天记忆仍遵守原有可见范围。

**提醒就绪后直接通知宿主。** 到期时如果鲢汐还在回答你，她会等一会儿再核对。你在这期间说不用提醒，撤销仍然有效。QQ 主动联系需要[配套的桥接副本](integrations/onebot/README.md)。

## 此前的改进

**画不出来时能查原因。** 打开「设置 → 工具与服务 → 本子与画图」，先看本地画笔和外部绘图工具是否已注册。切换服务后检查绘图密钥。画室会提示额度、权限、地址或保存失败等原因。[第一次安装与绘图准备](docs/INSTALL.md#在另一台设备上准备绘图)

**提醒跟着最新对话走。** 例如先请鲢汐提醒买车票，接着告诉她“我已经买好去杭州的车票了”。原私聊只有一件相符事项时，鲢汐会更新状态，拦住失效提醒。遇到两条不同日期的同名事项，查待办时会提示先确认日期。

## 形象与技能

**一种做法，可以带到其他项目。** 在私聊里说“以后修复问题，先复现，再定位原因，改完后跑回归测试”。到「技能 → 待审核 → 候选」查看依据，起草并做同题回测。新稿默认全局，采纳后支持技能的 DSH 项目和 Agent 可以加载通用方法。原有私聊记录、回测题和凭据不会写进技能文件。

**形象与成长由你决定。** 初次打开可跳过、沿用默认档案，也可以改名或逐项留空。性格、偏好和习惯有反复发生的真实记录才补写。外貌不会自动编造。到「档案册 → 自我档案」导入图片或视频，可单独设置头像、固定形象或为六种状态绑定不同素材。

**请鲢汐画一幅画。** 在网页私聊里说“画一叶小舟，远处有一轮月亮”。配置好的绘图服务会优先出图，服务没额度或暂时失败时可由本地画笔另画一幅。完成后在原对话里看图，也可以从「此刻」直接打开本子与画册。

**升级前请核对绘图设置。** 已启用并配好模型、地址和密钥的服务可以直接接收画意，包含鲢汐空闲时的自主创作，可能按张收费。想只用本地画笔，请先关闭「启用外部绘图服务」。

<p align="center">
  <img src="panel/docs/images/settings-16.png" width="31%" alt="模型、调用预算与新手指导">
  <img src="panel/docs/images/guide-16.png" width="31%" alt="新手指导的六个入口">
  <img src="panel/docs/images/profile-16.png" width="31%" alt="自我档案与导入媒体入口">
</p>

在「事件档案」查看单件事情的判断、结果和下次做法。首次告知和「设置」首页都可以打开新手指导。详见[本版验收与限制](docs/design/PREVIEW-1.6.0-3.md)。

**一次没学好，还能再试吗？** 同时授权自主采纳和模型复盘后，符合条件的暂缓稿会显示「有效新纠正」。原私聊再积累 3 条有效依据，鲢汐可以另起一稿。新稿必须通过独立回测，旧稿与成绩可在「历史」中查看。[暂缓稿回测说明](docs/design/PREVIEW-1.5.0-8.md)

**学到的习惯会听从你当下的要求。** 即使平时更喜欢她先听，这次明确要结论，她也会优先回答。全局方法按情境使用，私聊专用方法留在原会话。详见[使用与撤回](docs/design/SKILL-EVOLUTION.md)。

**“你今天画了什么？”** 在创作发生的原私聊中单独问起时，鲢汐可以核对[已完成的作品数量](docs/design/CREATION-SUMMARY.md)。标题和内容留在本子与画册。隔了几天回来，只有原私聊的证据足够时，才会在当轮给她一条[简短的回应建议](docs/design/RETURN-HINTS.md)。

**她收到图片了吗？** 网页发来的图片有了独立收件记录。纯图只确认类型，配文按原话处理。QQ 需要[配套桥接](integrations/onebot/README.md)才能区分图片、表情和手打占位符。鲢汐插件不会另传图片给视觉服务。

**为什么没主动联系？** 打开「设置 → 记忆与维护 → 运行诊断」，按天查看判读超时、额度不足、静默时段等原因。拟稿、宿主成文、网关受理和设备送达分开显示。诊断只存最近七天的次数。

**哪些任务可以用另一个模型？** 「设置 → 工具与服务 → 辅助模型」可分别授权情绪判读与睡眠整理。默认都关闭。两项有独立日额，仍受原预算约束。辅助服务失败时不向其他服务转发。主聊、随笔、技能复盘和主动拟稿沿用已有路径。

**夜间整理期间也能收件。** 定时整理分批提交。真人消息、撤回和叫醒可中断后续批次。重启后首次清理优先读取旧快照的文件头，大库同步保存时仍可能短暂停顿。

**最近一次备份成功了吗？** 打开「设置 → 记忆与维护 → 自动备份」，点「检查备份与快照」。可以同时看到最近通过初检的全量备份和本次启动后的快照。遇到[读取受限或保存失败](docs/design/PREVIEW-1.5.0-7.md#备份与快照)时，先保留原文件。

<p align="center">
  <img src="assets/settings-aux.png" width="40%" alt="辅助模型页，展示 DSH 渠道和两项独立授权">
  <img src="assets/settings-diagnostics.png" width="40%" alt="七天运行诊断，展示文字判读和主动联系原因">
</p>

*图中为离线演示数据。辅助模型的判读开关仅在示例中开启。*

[preview.7 验证与限制](docs/design/PREVIEW-1.5.0-7.md) · [上一版提速与授权说明](docs/design/PREVIEW-1.5.0-6.md) · [版本与分支](docs/design/BRANCH-STATUS.md)

## 调整模型和预算

从宿主渠道选定模型后，点「保存并连接」。看到「已接通」才表示模型确实回复。若提示「已保存，但未接通」，可以根据提示核对登录、额度或输出上限。查看[模型连接与排查](docs/design/PROVIDERS.md#模型连接与排查)。

没有窗口查看时，面板暂停状态采样。鲢汐的作息和引擎心跳继续运行。重新打开即可看到当前状态。

打开「设置」，前两项是**对话模型**和**调用预算**。手机上可以在两页之间直接切换，宽屏上点左侧目录即可。想改温度或查看额度分配，也可以直接搜「温度」或「份额」。

<p align="center">
  <img src="assets/settings-menu.png" width="31%" alt="手机设置首页，模型和预算在搜索框下方">
  <img src="assets/settings-model.png" width="31%" alt="对话模型的渠道、模型选择和高级参数">
  <img src="assets/settings-budget.png" width="31%" alt="调用预算、缓存命中率和每日额度分配">
</p>

*图中模型、额度和缓存统计均为离线演示数据。相关设置仅宿主所有者可见。*

想减少后台调用，在「设置 → 日常节律 → [场景预设](docs/design/SCENE-PRESETS.md)」比较修改前后的每日上限。**节省调用**把日常和睡眠上限分别收紧到 12 次和 3 次，保留已经更低的限额。**少打扰**将主动份额设为零，新提醒也会暂停。两种预设都需要确认，保留模型和权限，可以在本次设置页内撤销。

## 鲢汐自己的本子和画册

首页预览只请求最近一篇署名随笔和一幅作品。进入目录后，本子、画稿每页 6 条，画册每页 8 张，搜索先匹配全部可见记录再分页。点标题或缩略图才打开详情。

在「此刻 → 本子与画册 → 本子」点「让鲢汐写一篇」。确认后，她用接通的对话模型写一页自己的随想。你可以读、置顶、标星和导出，不能替她填写正文。旧手记保留原署名。

也可以在「设置 → 工具与服务 → 本子与画图」开启「空闲时自己写随笔」。这项默认关闭。她会在空闲走神时动笔，默认按设置的时区每天最多尝试一次，填 1–999 可改上限，填 0 取消这项次数限制。手动写作不占自动次数。本子和画稿仍合计最多 200 篇、2 万字符单元。手动和自动写作在模型明确截断且预算、时限允许时最多再试一次。每次请求都计入日常和走神额度。只向模型提供固定写作要求、创作主题、时段和心情，不发送聊天、旧笔记或档案。

在「此刻 → 本子与画册」打开画册，看看鲢汐画了什么。她可以在私聊中挑选配色和笔触，也会趁空闲自己画一幅。内置画笔在设备上生成 PNG，不需要绘图密钥。

<p align="center">
  <img src="panel/docs/images/note-pinned.png" width="31%" alt="鲢汐署名的随笔，可置顶、标星与导出">
  <img src="panel/docs/images/rain-art-9.png" width="31%" alt="网页私聊中显示的本地补画">
  <img src="panel/docs/images/rain-gallery-9.png" width="31%" alt="画册保留同一幅原图和本地画笔署名">
</p>

*网页示例用合成对话模拟绘图额度不足，画面由鲢汐的本地画笔实际绘制。*

**画册只收鲢汐自己的作品。** 旧图单独放在「旧资料」。随笔和画稿不会自动进入聊天记忆。模型名可以手填，也可保存地址和密钥后获取列表。本地补画会按画意选择有限的笔触，复杂人物和精细构图可能差异较大。断线、超时或取消时，先查上游任务和费用。详见[画室与调用规则](docs/design/STUDIO.md)。

### 离线留念与换机

在「设置 → 记忆与维护 → 留念与迁移」挑选本机手填档案、署名随笔和签名 PNG 画作，预览清单后确认下载。HTML 可断网阅读。JSON 只能在停机后导入尚未创建的新目录。新库的手记与图片作为资料保存，模型、自动连接和主动发言默认关闭。

<p align="center">
  <img src="assets/settings-presets.png" width="40%" alt="对比节省调用方案与当前额度">
  <img src="assets/settings-portable.png" width="40%" alt="在三类合成资料中逐项选择留念或迁移内容">
</p>

**下载文件是明文。** 默认排除聊天历史、凭据、姓名、草稿和授权。文字和图片仍须自己核对。请保管好原文件，需要完整恢复历史时继续使用整库备份。详见[离线迁移和回退步骤](panel/docs/TRANSFER.md)。

## 鲢汐怎么知道自己累了？

心情、精力、睡意一直在本地更新，影响表情、作息和主动联系。普通聊天不再每轮附带完整状态表或关系分；在开启「实时心境锚（`liveMoodEnabled`）」且非工作模式下，确有明显情绪波动或困意时，会附带一段 `<= 160` 字的受控词表语气指引（绝不拼接原话、人名或会话 ID；纯平稳时为空）。你问“你现在累吗？”时，模型仍可在私聊中调用只读工具 `lianxi_state`。工具只返回当前感受，不接受查询词、联系人或会话编号。

「设置 → 日常节律」里可以分别切换「按需感知状态」「对话中引用记忆」「实时心境锚」和「潜台词判读」。关闭状态工具不会关掉记忆。工具定义有固定开销，主动调用的结果遵循宿主原有的工具历史规则。

## 档案、记忆和技能

### 用户、项目、自我和事件

从 **此刻 → 档案册** 进入。用户档案记录你的称呼和习惯，项目档案记录目标与进度。自我档案属于鲢汐，事件档案分开呈现她和你的单件复盘。

<p align="center">
  <img src="panel/docs/images/profile-edit-16.png" width="31%" alt="逐项选择保留、填写或留空">
  <img src="panel/docs/images/video-16.png" width="31%" alt="绑定自定义状态视频">
  <img src="panel/docs/images/events-16.png" width="31%" alt="只打开要查看的那次反思">
</p>

<p align="center">
  <img src="panel/docs/images/profile-390-mine-preview3.png" width="30%" alt="置顶的我的档案">
  <img src="panel/docs/images/profile-390-sources-preview3.png" width="30%" alt="管理来源和归属">
  <img src="panel/docs/images/profile-global-projects-preview3.png" width="30%" alt="按项目查看不同来源的记录">
</p>

新建议先等你确认。你可以展开原件，点「管理」更正、置顶或归档。新旧有冲突时先暂停引用，确认替换后仍能找到旧版。整份档案留在本机。仅在本人明确查档且宿主支持单次参考时提供最多两项获准字段。旧授权仍限原窗口，新授权可在同一人已核实的私聊使用。

[档案册使用说明](docs/design/PROFILES.md) · [查看替换前的对照](panel/docs/images/profile-compare-390.png)

### 看看这一轮参考了什么

在网页私聊里，宿主所有者可以点开回复下方的[逐轮记忆条](docs/design/TURN-MEMORY.md)。查看哪些原话进了本轮参考、这次写下了什么、有没有按要求翻档。只显示已完成的回复，点开才取正文。切换会话、权限变化或记录撤回时会重新核对。

![合成会话的逐轮记忆条，显示本轮读取和写入的近期经历](panel/docs/images/turn-details.png)

### 让鲢汐学习可复用的做法

<p align="center">
  <img src="panel/docs/images/candidate-16.png" width="31%" alt="查看候选生成原因">
  <img src="panel/docs/images/compare-16.png" width="31%" alt="对比已用方法与草稿">
  <img src="panel/docs/images/active-16.png" width="31%" alt="使用与撤回用户级全局技能">
</p>

*图中是隔离的 DSH 网页与合成题。结果用来检查流程，不代表真实供应商评分。*

从「技能 → 待审核」查看建议。明确的长期做法、被认可的步骤和确实换方案后成功的流程都可能形成候选。点击「为什么建议起草」可以看判断信号和证据强度。没有足够依据时，也能由你决定是否另写一份。

点顶部的**技能**，可以直接选 **自己写** 或 **让鲢汐起草**。写明哪些话适用、怎样回答、何时让路，再各加一道适用题和例外题。**手写稿、模型稿和取回的旧版都必须通过模型同题回测才能采纳。** 没有连接模型时可以先保存草稿。本地检查只能预检触发条件。

在「待审核」可直接筛选「候选」「草拟与回测」「可采纳」，查看新旧做法的差异和每道题的结果。让鲢汐改写时会保留旧题、判据和例外。**所有题都通过但打平时，只能由你确认采纳。** 委托鲢汐采纳还要至少一道适用题有改善。新版生效前，旧版仍然可用。「使用中」支持改写、撤回和下载 `SKILL.md`，下载不安装。也能在「历史」中把旧版取回为草稿。

比如你说“别急着分析，先听我说”。开启持续进化、审批裁决和审计后，同一私聊里三次独立纠正能形成候选。她会对比新旧做法，也会检查“先倾听”和“一次一步”能否并用。只想倾诉时先听，明确想要下一步时再答。同类问题再出现，可以继续改版。

在「技能 → 授权与每日限额」分开设置自主采纳和模型复盘，默认都关闭。整理、起草、检查和采纳默认共享每天 30 次，可调 0–300 次。查看、拒绝和撤回免费。模型起草或改写最多调用 1 次，同题回测最多 3 次，自动复盘最多 4 次。提供方可能收费。

[采纳与撤回规则](docs/design/SKILL-EVOLUTION.md) · [与 dsh-mnemon 的对照](docs/design/MNEMON-COMPARISON.md) · [查看技能联动](panel/docs/images/skill-review.png) · [了解换位提示](docs/design/PROMPT-ARCHITECTURE.md#210-可选的换位提示) · [模型与向量接口](docs/design/PROVIDERS.md)

### 日常陪伴与工具

- **潜台词判读与实时心境锚**：复用对话模型读取反话、吃醋、委屈与跨轮余韵（区分诚恳哄好与敷衍），并按 `vivid` / `natural` / `restrained` 三档输出 `<= 160` 字受控语气锚；无模型或超时自动退回本地规则。
- **按需公开联网检索（`lianxi_search`）**：单回合限 3 次，支持 Tavily → 必应 → 360 降级；结果按不可信外部摘要清洗截断且禁传私密信息。
- **Owner 五层记忆管理后台**：新增 `/api/lianxi/memory-vault`（仅限所有者且同源），支持五层与四态事项分页检索、保护开关、撤回、档案恢复与手动归档。
- **破 200 条检索上限与双通道嵌入**：最近 200 条满额时自动按关键词、更正标签、受控字段与时间约定扩展检索；本地（默认 1024 维 `Xenova/bge-large-zh-v1.5`）与云端 OpenAI 兼容 `/embeddings` 并存热切换（含 `/api/lianxi/embed-test` 探活与独立加密密钥 `secret:embed`）。
- **治理开关、滚动备份与热更新**：接通 `reviewEnabled`、`auditEnabled`、`encryptionEnabled`（AES-256-GCM）、每 12h 三格滚动全量备份与预算/意志力/分桶比例/时区热更新；入睡时清零 `awakeMs` 并以独立 `sleepDriveMs` 防止重启误醒。

完整架构与契约见 [现行架构与数据契约](docs/design/ARCHITECTURE-v1.4.md)。

**升级和恢复。** 引擎在启动、每日维护和备份前检查审计。所有者可以查看异常编号，停机后先在副本中试恢复。见[备份、审计和恢复](docs/INSTALL.md#审计检查和停机恢复)。

## 旧事什么时候进档案？

“明天要买去杭州的车票”是待办。过了 30 天没再提，鲢汐把它标成「久未确认」。问“车票买好了吗？”不会结案。在同一私聊里明确说“去杭州的车票已经买好了”，且只对应这一件事，才会记作「已办」。办完后再过 30 天没有提及或用于回复，才会沉淀。

打开「此刻 → 记忆」可以看五层数量和事项状态。在「设置 → 记忆与维护 → 记忆沉淀」调整基础周期。详细经历保留两个周期，反复引用的经历保留三个周期。日常聊天不查档，隧道继续联想可用的记忆。模型只在需要时收到记忆片段，英文标签后保留原文和日期。

需要找回旧事时，在原私聊说“翻档案，找一下那次旅行的车票”。开启对话记忆引用与按主题翻档后，最多附上两条。已验证的原版 DSH 可直接使用。未具备请求隔离能力的宿主不会获得冷档正文。详见[分层与撤回](docs/design/MEMORY-TIERS.md)和[宿主兼容范围](integrations/dsh/README.md)。

**待办和提醒分开。** “明天要买票”会进入清单，只有明确让鲢汐提醒并能判断时间，才有机会主动联系。发出提醒不会把车票标成已买。原事项明确办完或取消后，尚未移交的同一条提醒随之撤回。

## 十景视频预览

「08 窗边小憩」从原画重新制作。她会轻轻眨眼、闭目休息，再抬眼看你。[查看新版静音短片](panel/art/clips/08.mp4)

![鲢汐在工作页的窗边小憩横幅](panel/docs/images/window-rest.png)

在「此刻」打开相册，选「03 侧耳倾听」看她轻轻眨眼，或在「10 花庭鲸影」轻点尾鳍看水纹。选择「随心情变化」后，开心时显示「02 花冠轻语」，入睡后显示「09 枕边好梦」。十段短片随插件安装，静音循环播放。睡着时临时切到 09，醒来恢复原先选择。静态模式和加载期间使用同一段成片的首帧，面板不绘制眼皮或改动五官。手机拦截播放时可点「重试视频」。

在 DSH 插件市场添加[鲢汐索引](https://raw.githubusercontent.com/dafeiyu1342/lianxi/main/index.json)，刷新后展开版本列表，手动选择 [1.6.0-preview.3](https://github.com/dafeiyu1342/lianxi/tree/4c74c8e9d29c57f3792d4bd35974fd87230a0a28/panel)。受测宿主默认选中的是稳定版 1.3.0。

## 一起过一天

**聊到一半，也可以改口。** 你先说“我的生日是四月六号”，聊了两句天气，又补了一句“不对，是四月九号”。只要近期对话里指向明确，鲢汐下次会优先引用更正后的日期。你也可以说“这次简短一点”，或者“以后先说结论”记下表达偏好（1.4 普通回复为减少重复提示不自动附带偏好，该偏好在主动联系和独立表达视图中生效，随时可撤回）。

**专心工作时，少一点打扰。** 打开工作模式，鲢汐会暂停主动联系。你仍可以继续对话、追问工具执行结果。任务记录留在原窗口，即使另一个私聊已经绑定，也不能调取这些工作内容。

**到点休息，按你的节奏来。** 可以分别设置主动联系和免打扰时段，支持跨午夜。相册里有十个场景，可以随状态自动切换。喜欢哪一幅可以固定，也可以改用点阵形象或关闭动效。

![手机技能页。关闭持续进化后仍可查看示例以及未拒绝、未撤回的记录。](panel/docs/images/mobile.jpg)

*以上界面取自本版面板的离线演示，使用合成数据。*

## 同一句话也要看刚才发生了什么

约好给朋友一个惊喜，鲢汐却提前把安排告诉了大家。这时一句“你考虑得可真周到”，更值得先停下来核对自己哪里没做到。若上一步确实遵守了约定，她可以照常接住称赞。判断只看当前私聊里刚才的经过，不把反话记成支持，也不会因此认定对方在生气。

## 这次如何减少重复输入

情绪判读先给固定规则，再给本轮语境和消息。工具精简了重复说明，保留原来的参数与授权要求。收件与回复预取可以共用同一次查询编码。没有缩小五层记忆的检索范围，也没有调低引用条数或原话长度。

主人可以在**设置 → 调用预算**查看输入缓存命中率。私聊步骤和后台模型调用分别计数。没有可靠计数时显示“未知”。查看[服务商实测和统计范围](docs/design/PROMPT-CACHE.md)。

**原版 DSH 0.3.0-rc.4、0.4.0-rc.1、0.4.0-rc.2 和 0.4.1-alpha.1** 已在隔离环境验证。受支持的请求与压缩入口会过滤能确认来源的旧快照片段，但不会删除历史记录、改写已有摘要或抹去模型曾经复述的内容。可选的[独立副本](integrations/dsh/README.md)另处理首步重放时的队尾问题。缓存命中率仍取决于服务商。

## 开始使用

**使用独立配置和数据目录试装。** 升级前先停机备份，核对外部绘图和全局技能权限。市场保留 1.5.0-preview.9、1.3.0 和 1.2.0 的原安装目标。

使用面板时，请先核对 `dsh --version` 和 `node --version`。受测的 [DSH 0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.4.0-rc.2) 等版本要求 Node.js 24.22.3 及以后的 24.x，或 26.13.1 及以上。只运行鲢汐引擎时最低为 Node.js 22.13。面板已内嵌引擎。

1. 在安装 DSH 的账号下核对 `pnpm --version`，再使用 `local-lianxi-panel-1.6.0-preview.3.tgz` 或解压本版源码包。需要回退时可选择 [1.6.0-preview.2](https://github.com/dafeiyu1342/lianxi/tree/df0eedba376e2c497dc4a6914c287d622f6a0011)、[1.6.0-preview.1](https://github.com/dafeiyu1342/lianxi/tree/edcda76199630a1c7e78bcbf01c74a86a9a3ca87)、[1.5.0-preview.10](https://github.com/dafeiyu1342/lianxi/tree/67b61e45128caffc97b9d083e553b8012e0a8b84)、[1.5.0-preview.9](https://github.com/dafeiyu1342/lianxi/tree/a396145f550b90a5aec4e76caba67bc08e2516c9)、[1.5.0-preview.8 源码](https://github.com/dafeiyu1342/lianxi/archive/804d1fd2f83620940f48efdcaf2d7bc0bfa7e742.zip)、[1.5.0-preview.7 源码](https://github.com/dafeiyu1342/lianxi/archive/8520bcc05a9f1c12381b78de1a0e610d081c5c14.zip) 或 [1.5.0-preview.6 源码](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.5.0-preview.6.zip)。更早版本可选 [1.5.0-preview.5](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.5.0-preview.5.zip)、[1.5.0-preview.4](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.5.0-preview.4.zip)、[1.5.0-preview.3](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.5.0-preview.3.zip)、[1.5.0-preview.2](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.5.0-preview.2.zip)、[1.5.0-preview.1](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.5.0-preview.1.zip)、[1.4.0-preview.9](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.4.0-preview.9.zip) 或 [1.4.0-preview.8](https://github.com/dafeiyu1342/lianxi/archive/refs/tags/v1.4.0-preview.8.zip)。
2. 在 DSH 插件管理器中安装解压后的 `panel/` 目录。也可以按[安装说明](docs/INSTALL.md)打包后在独立配置中试用。
3. 从侧栏唯一的「鲢汐 · 状态」入口进入，再在顶部切换「此刻」「工作」「技能」「设置」。

> **从旧版升级前，请先停机并备份完整数据目录。** 本版继续使用数据库格式 9。由 `1.5.0-preview.7` 或其他格式 9 的版本升级无需迁表。低于格式 9 的数据库会逐级升级。回退时要恢复配套的旧代码和升级前的数据。详见[升级与回滚](docs/INSTALL.md#6-升级备份回滚)。

## 她能记住什么

同一实例中的情绪和作息会延续。对话原文按会话隔离，只有管理员明确绑定的同一人的私聊才能共享普通记忆。群聊不能加入私聊绑定。回复最多引用五条历史片段，区分谁说过、什么时候说过。主动联系需要尊重拒绝和免打扰，外部送达还需可信的传输回执。

引擎在本地保存经历、计算状态，DSH 提供会话和工具接线，聊天模型负责组织语言。没有接入外部模型时仍能体验规则判断、字面检索和面板互动。详见[回复与表达习惯](docs/design/CONTINUITY.md)、[十三维情绪](docs/design/EMOTION.md)和[身体与关系](docs/design/REGULATION.md)。

<details>
<summary>English introduction</summary>

Lianxi is a companion plugin for DeepSeek Harness. This preview includes ten locally stored, silent video loops. Mood, energy and sleep stay in the local engine. In a private chat, the model can check how Lianxi feels by calling `lianxi_state`. Work mode pauses proactive messages. Ordinary memories stay in their original session unless an administrator links private conversations belonging to the same person. Archive searches require the original private chat and a [verified request boundary](integrations/dsh/README.md).

Open Profiles from Now to find your own profile first. Link a verified QQ account in Manage sources. Each person keeps a separate profile across their chats. A field needs explicit permission before it can be returned on request.

Open Notebook & Gallery from Now. The owner can set up Lianxi’s profile on first use. In a private chat, `lianxi_jot` saves a note or draft, `lianxi_paint` uses the configured service and `lianxi_draw` uses local brushes. An enabled and configured service can be charged without a separate approval, including for idle paintings. Local brushes can create a new interpretation if the service runs out of quota or fails. Disable the external service to keep drawing offline.

Select [1.6.0-preview.3](https://github.com/dafeiyu1342/lianxi/tree/4c74c8e9d29c57f3792d4bd35974fd87230a0a28/panel) explicitly in the [DSH market index](https://raw.githubusercontent.com/dafeiyu1342/lianxi/main/index.json), or install the matching package. The tested host defaults to stable 1.3.0. New global skills install under the DSH user skills directory after adoption. Other projects and agents with skill support may load them. Private chat records and test cases stay out of the file. Existing chat-specific permissions stay local. See the [installation guide](docs/INSTALL.md) and [license](LICENSE).

</details>

## 项目结构

| 目录 | 是什么 | 运行要求 |
|---|---|---|
| [`engine/`](engine/) | 核心用 `node:sqlite`，本地向量检索可选装 `@huggingface/transformers` | Node ≥ 22.13，本地验收使用 22.13.0 和 24.24.0 |
| [`panel/`](panel/) | DSH 侧栏只显示「鲢汐 · 状态」。面板内有「此刻 / 工作 / 技能 / 设置」导航、实时状态与互动。内嵌引擎在 `panel/engine/`，可安装本地 bundle | 一个能装 bundle 的 DSH |
| [`docs/`](docs/) | 安装、发布流程、设计稿 | — |
| `scripts/`、`tests/` | 版本一致性检查、敏感信息扫描、一键跑全部测试 | Node |

## 引擎与验证

- **情绪与作息**　同时计算十三维感受，保留即时反应、余韵和心境。一天里的睡眠、疲劳和互动会影响下一次回应。
- **记忆与审批**　本地字面检索可搭配 BGE 向量。回复参数审批默认关闭。开启后，宿主所有者可调整引用条数和长度，每项建议需单独批准，七天后到期。可以逐项回退。
- **恢复**　SQLite 保存经历和审计记录。快照用于恢复状态。保存设置时如遇中断，下次启动会核对文件与事务结果。

### 验证范围

| 项目 | 状态 |
|---|---|
| 创作和安装 | [首次建档、原窗出图、服务异常时的本地画作](docs/design/PREVIEW-1.5.0-9.md)。真实 DSH 网页只接隔离模拟服务 |
| 档案与授权 | 隔离 DSH、双窗口冲突、手机端管理、原私聊单次请求和撤权。模型请求仅用合成资料和本机模拟服务 |
| 引擎单元 / 集成测试 | 仓库 CI 双跑，缺少可选 BGE 模型时会有条件跳过 |
| 合成体验 | [7 组回放](docs/design/REFACTOR-REPLAY.md)、[6 组情绪轨迹](docs/design/EMOTION.md)、[6 组身体与关系回放](docs/design/REGULATION.md)、6 组回复上下文检查与 10 个连续事件均使用临时目录 |
| DSH 请求顺序 | 0.4.0-rc.1、0.4.0-rc.2 和 0.4.1-alpha.1 的真实 AgentLoop 搭配进程内回声模型。100 轮对话与 20 次工具调用中每次最多一份动态参考，后续历史与摘要输入均为零份。 |
| 引擎端到端（`engine/e2e-verify.mjs`） | 已通过进程内回放 |
| 1.5 模型连接 | preview.4 在隔离配置中检查服务切换、凭据配对、重复提交与取消。preview.2 曾用合成短句在一个实际渠道验证。 |
| 1.5 设置页 | 隔离 DSH 在 390 像素宽的页面中，设置目录高 1172 像素，原版高 3093 像素。另用中英文合成配置验证窄屏返回、预算切换与渠道密钥隔离，未向服务商发出请求 |
| 面板测试 | 模拟浏览器套件与独立包检查。另用 Chrome 159、ReactDOM 18.3.1 和临时引擎验证同源服务、子路径、十景视频、触摸、睡眠与工作模式 |
| 独立运行入口 | 子进程验证了启动、SIGTERM 存快照退出和下次恢复 |
| 在真实 DSH 里安装面板 | 已从 `.tgz` 安装到全新 Web 配置，验证根路径与 `/ui/` 代理。测试宿主只有本机回环网络 |
| 模型、画图和搜索 | [DeepSeek 输入缓存实测](docs/design/PROMPT-CACHE.md)使用 4 个成功的合成请求。情绪样例在本机判读，画图与搜索通道仍使用模拟服务 |
| 时间演化 | preview.3 覆盖 30 日对照、两组 120 虚拟日和两套各 4 小时 10 分钟的真实时钟测试。仍需跨天实机观察。[前版数据](docs/design/PREVIEW-1.5.0-3.md) · [早期压力测试](docs/design/EVAL-AND-SOAK-REPORT.md) |
| Node 22 | 已用最低声明版本 22.13.0 在独立环境验证。实际部署环境另验 |
| 持续集成 | [GitHub Actions](https://github.com/dafeiyu1342/lianxi/actions/workflows/ci.yml) 检查 Node 22 和 24 在 UTC 与纽约时区的行为。本地另测上海时区与可选模型 |

历史结果见[分阶段验收记录](docs/design/REFACTOR-ACCEPTANCE.md)。运行 `npm test` 可查看当前计数。它会核对两份 `src` 的全部文件，引擎单元与集成套件连续执行两次。可选宿主验证脚本单独运行，不要求开发者安装 DSH。

### 在源码目录复验

```bash
node --version          # 需要 >= 22.13，推荐和测试时一致：24.x
npm test                # 版本一致性 + 敏感信息扫描 + scripts/engine/e2e/panel 全部测试
node scripts/experience-trace.mjs   # 看同一实例从聊天、工作到次日重启的 10 次感受
node scripts/emotion-trace.mjs      # 比较密集重复、间隔重复、悲喜交集、道歉、夸奖与工作反馈
node scripts/regulation-trace.mjs   # 比较身体反馈、关系修复、反刍、意愿、互动和主动回忆
node scripts/continuity-trace.mjs   # 回放更正、表达、校准、模拟回执、关系汇总和参数回退
node scripts/memory-trace.mjs       # 回放待办、久未确认、结案、归档和按需查档
```

装进 DSH 前请阅读[安装说明](docs/INSTALL.md)。已有数据先停机备份，首次启动会升级到数据库格式 9。回退时使用升级前的完整目录。同一数据目录只能由一个运行中的引擎持有。

## 使用边界

- 网页和 QQ 要接入同一引擎实例才能共用情绪。不同机器和不同数据目录不会自动同步。匿名事件没有可靠 ID 时，无法保证跨重启去重。
- 聊天模型可以独立配置。感受判断在无模型、超时或输出无效时回到本地规则。语义检索还需要可选依赖和本地权重。没有这些条件也可使用字面检索。
- 只有可信的 DSH 管理员应访问面板。绑定私聊的配置只从数据目录读取。请勿把面板当成按聊天对象隔离的公共服务。
- 主动联系分别记录宿主接手、会话输出和传输回执。DSH 原生接线能确认入队和会话输出。普通 QQ 收发沿用原桥，QQ 主动联系需要[独立的回执接线](integrations/onebot/README.md)。网关确认发送后仍无法判断手机是否收到。结果不明时不会自动重发。
- [历史缺口清单](docs/ARCHITECTURE-GAPS.md)记录早期设计问题。当前已验证范围与未验证项见[重构清单](docs/design/REFACTOR-v2.md)。

## 设计与来源

- [现行架构与数据契约](docs/design/ARCHITECTURE-v1.4.md)、[随笔与画作设计](docs/design/STUDIO.md)、[提示词与工具架构](docs/design/PROMPT-ARCHITECTURE.md)、[待办清单](docs/TODO.md)与 [路线图与验收条件](docs/design/ROADMAP-PROMPTS.md)。
- [当前重构清单与迁移契约](docs/design/REFACTOR-v2.md)和[初始设计基线](docs/design/DESIGN-v1.1.md)。
- 引擎文档：[`engine/docs/`](engine/docs/)；面板文档：[`panel/docs/DETAIL.md`](panel/docs/DETAIL.md)。
- 很多机制是对 [虚穹枢](https://github.com/mooxy3/xuqiongshu)（源墨衍，MIT）的**逐段对照重写**，治理型记忆对齐 [灵枢](https://github.com/FuRongJun-1999/dsh-memory)（FuRongJun-1999，MIT），学习层借鉴 [Hindsight](https://github.com/vectorize-io/hindsight) 的思路。**完整署名与上游许可证原文在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，分发时必须保留。**

## 更新与发布

版本号以根 `package.json` 为唯一来源，`node scripts/bump-version.mjs <x.y.z>` 一次改全，`node scripts/check-version.mjs` 检查。流程见 [docs/RELEASING.md](docs/RELEASING.md)，变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 许可

代码仅供非商业用途，见 [LICENSE](LICENSE)。上游部分保留各自许可，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。十幅形象原画及原版 Gemini 视频由使用者提供。新版 08 以对应原画在 Gemini 中重新生成。面板使用经剪辑、静音的循环片段，头像以其中的花冠形象为参考生成。原画、头像、截图与衍生动效的使用和再分发权限需另行核实。

*内容由 AI 辅助生成，已脱敏。*
