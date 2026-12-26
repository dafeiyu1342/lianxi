# 鲢汐面板实现方案 v1.1（给面板实现者的实现规格）

> **v1.1（2026-12-06）**：面板已落地并扩展，见 `lianxi-panel/docs/DETAIL.md`。本规格里 §2/§5/§6 的「暂不展示 / 先留坑位」已经过期——
> 神经化学、心境、欲望、脑区、性格、自我、本子、画册都已展示，画图/搜索的设置、具名密钥、取值校验也已做完（§7 有对照表）。
> 以下正文保留 v1.0 原文作为需求出处，**以 §7 为准**。

> 2026-12-05 · 鲢汐的面板需求定稿 · 两个独立侧边栏入口，脑图不做
> 本方案自研（不照抄虚穹枢），只定义「要什么、数据从哪来、长什么样」

---

## 0. 一句话需求

在 DSH 侧边栏注册**两个独立入口**：

```
侧边栏
├── 【鲢汐 · 状态】   ← 实时可视化：情绪 / 身体 / 内循环 / 记忆 / 治理
└── 【鲢汐 · 设置】   ← 配置管理：功能开关 / 参数 / 密钥
```

两个入口**平级、独立**，不是"设置页里嵌套可视化"。

---

## 1. 数据源（唯一真相）

面板**只读** `brain.status()` 返回的结构，不直接碰 sqlite、不碰配置文件的写。

```jsonc
// brain.status() 完整返回
{
  "config": {
    "engineEnabled": true, "museEnabled": true, "speakEnabled": true,
    "sleepEnabled": true, "feelEnabled": true, "stateInjectEnabled": true,
    "selfEvolutionEnabled": false,          // 持续进化：默认关
    "quietStart": "22:00", "quietEnd": "07:00",
    "speakStart": "12:00", "speakEnd": "19:00",
    "deepTidyHour": 4,
    "dailyLimit": 30,
    "bucketShares": { "muse":0.4, "speak":0.2, "sleep":0.2, "feel":0.2 },
    "embedMode": "cloud", "timezone": null,
    "writeGate": "warn", "reviewEnabled": true,
    "auditEnabled": true, "encryptionEnabled": true
  },
  "stage": { "current": {...}, "pending": 1 },      // 舞台当前 + 排队
  "emotion": {
    "dims": { "喜":0.18, "怒":0, ... 13维 ... },
    "freshWindowOpen": true
  },
  "loop": { "resting":false, "nextWake":0, "urge":..., "restless":..., "promised":... },
  "memory": 123,           // 记忆节点总数
  "reviewPending": 5,      // 待裁决数
  "auditCount": 456        // 审计记录数
}
```

**注意**：`emotion.dims` 是 13 维中文键；神经化学（transmitters/hormones）与因果学习（`cause`）**已并进 brain.status()**——引擎侧已补齐：`status()` 现含 `neurochem`、`clock`（含 debt/absentMin）、`tunnel`、`notebook`、`paintings`、`embed`、`cause`、`lastDeepTidy`。面板实现者可按此结构对接。

---

## 2. 面板一【鲢汐 · 状态】（可视化）

**定位**：实时看"她现在是什么状态"，只读，不改任何东西。

### 2.1 布局（侧边栏窄，纵向排列）

```
┌─────────────────────┐
│  😊 脸/情绪主色      │  ← 由 13 维情绪里最高的一维决定颜色/表情
│  喜 ████████░░ 0.18 │  ← 情绪条（只显示当前 >0 的维度，按值降序）
│  思 ███░░░░░░░ 0.07 │
│                     │
│  身体时钟            │
│  现在 14:32 · 白天   │  ← 来自 clock（circadian）
│  困意 ██░░░░ 0.2    │
│  疲劳 █░░░░░ 0.1    │
│  距上次见面 5.2 小时 │  ← gapHours
│                     │
│  内循环              │
│  状态：清醒 / 休息中  │
│  urge 0.35          │
│                     │
│  记忆 & 治理         │
│  记忆节点 123        │
│  待裁决 5            │
│  审计记录 456        │
└─────────────────────┘
```

### 2.2 各模块交互

| 模块 | 数据来源 | 展示 |
|---|---|---|
| 脸/情绪主色 | `emotion.dims` 最高维 | 一个圆形，颜色=最高情绪映射色，hover 显示全部13维数值 |
| 情绪条 | `emotion.dims` 值>0的维度 | 降序排列，每维一条进度条 |
| 身体时钟 | `clock`（需并入 status） | 现在几点、昼夜、困意、疲劳、gapHours |
| 内循环 | `loop` | resting/awake、urge |
| 记忆&治理 | `memory`/`reviewPending`/`auditCount` | 三个数字卡片 |

### 2.3 刷新

- 面板打开时拉一次 `brain.status()`
- 每 2 秒轮询一次（轻量，只是读内存对象，不碰磁盘）

---

## 3. 面板二【鲢汐 · 设置】（配置管理）

**定位**：改配置。**改配置 = 写 config.json，不是写代码**，走 `saveConfig(patch)`。

### 3.1 布局

```
┌─────────────────────┐
│ 功能开关             │
│ [开] 引擎总开关       │
│ [开] 内循环          │
│ [开] 主动说话        │
│ [开] 睡眠整理        │
│ [开] 情绪感受        │
│ [关] 持续进化 ⚠️     │  ← 高危，需二次确认
│                     │
│ 时段                 │
│ 免打扰 22:00-07:00   │
│ 可说话 12:00-19:00   │
│                     │
│ 预算                 │
│ 每日上限 30          │
│                     │
│ 治理                 │
│ 写闸 [warn ▾]        │
│ 审核 [开] 审计 [开]  │
│                     │
│ 密钥                 │
│ API密钥 [已配置 ●]   │  ← 只显示状态，不回显明文
└─────────────────────┘
```

### 3.2 关键规则（安全）

| 项 | 规则 |
|---|---|
| 持续进化开关 | 默认关；开启时**必须弹二次确认**（明确警告"她将获得自我改代码能力"） |
| 密钥 | **只显示"已配置/未配置"，绝不回显明文**；输入后存凭据库，不进 config.json |
| 治理开关 | 写闸/审核/审计默认全开，关闭需二次确认 |
| 改配置 | 走 `saveConfig(patch)`，精确字段合并，绝不整段重写 |

---

## 4. 目录结构（面板实现者往里填）

```
src/panel/
├── status.js       # 面板一：状态可视化（客户端组件）
├── settings.js     # 面板二：设置（客户端组件）
├── register.js     # 注册两个侧边栏入口
└── style.css       # 样式（可选）
```

**注册入口**：DSH 侧边栏两个 tab，名字分别是「鲢汐 · 状态」「鲢汐 · 设置」。

---

## 5. 给面板实现者的明确指令

1. **两个独立入口**，不是嵌套
2. **状态面板只读**，数据来自 `brain.status()`，2秒轮询
3. **设置面板写配置**，走 `saveConfig(patch)`，密钥只显示状态不回显
4. **脑图不做**（本方案已明确）
5. **不照抄虚穹枢**，按上面 2.x/3.x 的布局做，简洁为主
6. 情绪维度是**中文键**（喜/怒/忧/思/悲/恐/惊/羞愧/内疚/自豪/感激/孤单/无聊）
7. 神经化学（transmitters/hormones）**暂不展示**（引擎还没并进 status，后续补）

---

## 6. 新增需求（2026-12-06 用户要求，引擎侧还没做，面板先留要求）

> 这几块引擎侧是「未做/待做」状态（见 docs/gap-analysis.md），
>面板实现者先按下面的要求把面板结构和配置项**留好坑位**，引擎侧补齐后直接对接。

### 6.1 画图（尽量兼容多种 API，空则默认不画）

| 项 | 要求 |
|---|---|
| 配置项 | `imageProvider`（provider 名）、`imageApiKey`（可选）、`imageApiEndpoint`（可选）、`imageModel`（可选）、`imageEnabled`（默认 true） |
| 兼容性 | **尽量兼容多家画图 API**（OpenAI 系 / 阿里通义 / 百度 / Stable Diffusion / 其他 OpenAI 兼容格式）。用 `imageProvider` 区分，不同 provider 走不同适配；**优先用 OpenAI 兼容协议**（多数 API 都兼容这个格式） |
| 行为 | **API 空 → 默认不画**（fail-open，静默跳过，不报错） |
| 面板 | 设置页加「画图」组：provider 下拉（openai/aliyun/baidu/sd/自定义…）+ API key 输入框（掩码）+ endpoint 输入框 + model 输入框 + 开关 |
| 注意 | provider 未填时，先按「OpenAI 兼容」尝试；失败再逐个试其他适配，都不行就静默不画 |

### 6.2 搜索（优先塔利维 Tavily，可独立配置 API，空用免费）

| 项 | 要求 |
|---|---|
| 配置项 | `searchApiKey`（可选）、`searchApiEndpoint`（可选） |
| 优先级 | **API 优先用塔利维 Tavily**（`tavily` 是默认 searchProvider，之前已在 DSH 里配过） |
| 行为 | **API 空 → 用免费搜索**（降级，不报错） |
| 面板 | 设置页加「搜索」组：provider 下拉（tavily/免费）+ API key 输入框 + endpoint 输入框 |
| 注意 | 搜索是**独立配置**，不跟主对话模型共用 key |

### 6.3 本子（notebook）

| 项 | 要求 |
|---|---|
| 是什么 | 她的记事本（她随手记下的话、待办、想法） |
| 面板 | 状态页加「本子」模块：列出她最近记的几条 |
| 数据源 | `brain.status()` 里加 `notebook`（引擎侧待做，先留坑位） |

### 6.4 画册（paint）

| 项 | 要求 |
|---|---|
| 是什么 | 她画的画（图片列表） |
| 面板 | 状态页加「画册」模块：缩略图网格，点开看大图 |
| 数据源 | `brain.status()` 里加 `paintings`（引擎侧待做，先留坑位） |
| 行为 | 没配画图 API → 画册为空，显示「（还没画过）」 |

### 6.5 面板结构更新

```
src/panel/
├── status.js       # 状态可视化（加：本子 + 画册 两个模块）
├── settings.js     # 设置（加：画图组 + 搜索组）
├── register.js
└── style.css
```

**这些新增模块的配置字段（imageApiKey/searchApiKey 等）都进设置面板的白名单。**
引擎侧会在 gap-analysis 的第 6/7/8 步补齐，面板实现者先按此规格留好坑位。

---

## 7. v1.1 落地对照（2026-12-06）

> 数据源由 `brain.status()` 改为引擎的轻量 `brain.view()`（同构，精神网/本子/画册只给摘要，图片 b64 不进帧）；老引擎没有 `view()` 就退回 `status()`。

| 原规格 | 状态 | 说明 |
|---|---|---|
| §2 状态页：脸/情绪/身体/内循环/记忆治理 | ✅ | 保持；**修了两处**：时间显示（引擎时钟带分钟，原来会显示成 `14.5:00`）、困意条（原来读布尔的 `tired`，现在读 `pressure`） |
| §2.3 每 2 秒轮询 | ✅ 改为 SSE | 变化驱动推送，断线自动退回轮询；状态页和设置页**共用一条连接** |
| §5-7 神经化学「暂不展示」 | ✅ 已展示 | 4 递质 + 2 激素 |
| 新增（不在原规格） | ✅ | 心境 / 混合感受 / 压着的 / 反刍；想要的（欲望）；脑区（发育顺序 + 活跃度）；性格（在乎 / 习惯 / 亲近度）；自我（能动感 / 利害 / 知不知道 / 不对劲） |
| §6.3 本子 | ✅ | 最近 6 篇的标题 + 开头 + 字数 |
| §6.4 画册 | ✅ | 缩略图网格（只认 http(s)）；没画过显示「（还没画过）」；只有 b64 的显示占位 |
| §6.1 画图设置 | ✅ | 开关 / 服务 / API 地址 / 模型 / **画图密钥**；**API 空就默认不画**。**与原规格的偏差**：密钥不叫 `imageApiKey`、不进 `config.json`，而是存凭据库（U1 铁律：敏感值只存凭据库）；`imageProvider` 目前只有 `openai` / `custom`，都走 OpenAI 兼容协议，阿里/百度/SD 的专有协议**没有适配** |
| §6.2 搜索设置 | ✅ | 服务（tavily / free）/ API 地址 / **搜索密钥**，独立配置。**偏差**：免费降级返回的是**空结果**（`provider:'free'`），不是真的去搜了一个免费引擎；密钥同样存凭据库 |
| §3.2 白名单 | ✅ 扩展 | 加了 `imageEnabled / imageProvider / imageApiEndpoint / imageModel / searchProvider / searchApiEndpoint`；**另加取值校验**（端点必须是空或 `http(s)://`、枚举、布尔、长度），一个值非法整个 patch 都不写 |
| §3.2 密钥只显示状态 | ✅ 加固 | 三把密钥（main / image / search）各自独立；保存后徽标立刻更新；明文不出现在任何响应、推送帧、`config.json` |

### 引擎侧配套（本轮新增）

| 能力 | 位置 |
|---|---|
| `brain.view()` | 轻量状态：给面板推送用 |
| `brain.drawOwn` / `brain.studio.run` | 本地画笔不联网。使用外部服务只能逐稿确认并登记请求，取消或断线不会自动重发。 |
| `brain.search(query)` | 缺少密钥时可降级到公开搜索 |
| `brain.secretState(name)` / `brain.saveSecret(name, value)` | 独立凭据包括 `main`、`image`、`search` 和 `embed` |
| 精神网 `state()/loadState()` + watchdog 快照 | 脑区发育、沉默旧份、回放夜数重启后回来 |
| `boot()` 启动时恢复、定时快照、停机落最后一份 | 原来 `boot()` 从不恢复、也不启动定时快照；快照改为原子写、恢复遇坏文件退到上一份 |
