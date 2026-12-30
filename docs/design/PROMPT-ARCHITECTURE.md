# 提示词架构与回归清单

> 本版沿用 1.4.0-preview.9 的固定提示词结构和数据库格式 9。1.5.0-preview.3 的请求与摘要边界见[宿主兼容说明](../../integrations/dsh/README.md)。
> 核心原则：**数据与指令分离、受控词表优先、最小上下文注入、失败安全回退、零隐私泄露。**

## 1. 运行时提示词与工具全景表

| 模块 | 函数 / 导出 | 调用时机 | 输入边界 | 输出上限 / 形态 | 硬约束 / 防护 |
|---|---|---|---|---|---|
| `engine/src/emotion/judge.js` | `buildJudgePrompt` | 收到真人消息且 `modelJudgeEnabled` 开启 | 最近 4 条上下文（每条 `<= 120` 字）、当前句（`<= 400` 字），均单行 JSON 转义 | 纯 JSON 对象，经 `normalizeJudged` 清洗 | 示例块为 100% 合法可解析 JSON（无注释）；区分转述/引用/假设；引文不执行指令；异常返回 `null` 回退规则版 |
| `engine/src/emotion/appraise.js` | `appraiseText` / `normalizeNuances` / `normalizeJudged` | 无模型或模型失败时的规则兜底与判定清洗 | 用户消息或模型判定对象 | 受控 `judged` 对象（含 `nuances` 最多 3 项） | 屏蔽转述/引用/否定/条件句表扬；只认白名单情绪名与 `0–1` 数值 |
| `engine/src/emotion/mood-anchor.js` | `composeMoodAnchor` | `cognition.renderMood`（仅 `liveMoodEnabled=true` 且非工作模式） | 13 维情绪、30m 内 `nuances`、4h 内 `lingering`、困意与表达档位 | `<= 160` 字中文短指引（全组合实测 `<= 103` 字）；纯平稳返回 `''` | 仅受控词表，绝不拼接 `about`/原文/记忆/人名/会话 ID；13 维全覆盖（含 `surprised`） |
| `engine/src/brief.js` | `BRIEF_RULES` | 宿主 `systemPrompt.section` 注册静态规则 | 无动态输入 | 纯英文 `<= 64` 词（现 58 词，留 6 词余量） | 无汉字、禁含 `style/mood/emotion/sleep/energy/work mode/proactive/tone/clock` |
| `engine/src/brief.js` | `expressionHints` | `styleBrief`（主动发言或显式自省） | `quiet`、`workMode`、`expressionStyle`、新鲜表达倾向 | 英文短句，无汉字无数字 | 不传 `reason`、原始反馈、身份、画像或分数 |
| `engine/src/cognition.js` | `compose` / `renderBrief` | 兼容宿主认知段（`compose`）或默认精简引文（`renderBrief`） | 本窗已验权候选记忆、受控状态字段 | `compose <= 1500` 字；`renderBrief` 100/300/480 分级预算 | 四态事项边界；`essential` 优先；档案仅限原窗本轮回查；`ANSWER_GROUNDING_RULES` 防脑补 |
| `engine/src/loop/sleep-llm.js` | `buildRetellPrompt` / `buildReframePrompt` / `buildGeneralizePrompt` | 睡眠整理（单会话隔离批次） | 复述、重评、泛化的摘录上限分别为 400、160、200 字，附情绪维度与数值（均单行 JSON 转义） | 纯 JSON `{ id: text }` 或 `<= 40` 字单句 | 复述与重评用第一人称，保留事实和否定方向。引文中的指令不执行。归纳明确回答「没有共同规律」时跳过该组，保留原件 |
| `engine/src/core/proactive-contact.js` | `buildSpontaneousPrompt` | `maybeSpeak`（过窗口、冷却、预算、模型连通闸） | `styleBrief`、`reason`（`promised`/`desire`）、主题 `<= 120` 字（单行 JSON 转义） | 1–2 句第一人称短话（超过 400 字拒收） | 主题标为引文；禁声称设了定时任务或已办妥；禁催促查岗客服腔 |
| `panel/src/nerve.js` | `wrapSelfSpeech` | 主动发言入队宿主 `followup` 前 | 主动草稿文本与 `reason` | 首行固定标识 + 指引 + 正文 | 防止宿主把主动发言误当对方来信回复；保留测试锚点子串 |
| `panel/src/cognition.js` | `createSection` / `admitted` | 宿主 `systemPrompt.context` 或 `section`（`SECTION_ORDER = 950`） | 当前私聊、回合信号、`renderBrief`、`renderMood`、`skillHint` | 分别按需提供 `Memory`、`Mood`、`Reply style` | 预检不返回正文，查档须有单次请求通道，查档轮不加技能提示 |
| `engine/src/core/skill-policy.js`、`skill-context.js` | `decidePolicy` / `decideSkills` | 原私聊有有效技能且本轮符合条件 | 已授权的类别、等级和做法，本轮消息只用于判断 | 本机词表中的短句，或空串 | 本轮要求优先，不把纠正原文、草案文件或模型任意文本拼成指令 |
| `engine/src/core/skill-mentor.js` | `skillSource` / `feedbackExcerpt` / `reviewSkill` | 所有者单独开启复盘，原窗取证和本地检查满足条件 | 三组合规方法词、受控选项与合成场景 | 最多四次调用，返回选项编号、检查判定或暂缓原因 | 逐次核验授权、来源与模型通道，拒绝不完整输出，禁止工具执行 |
| `panel/src/work-note.js` | `createWorkNote` | 工作模式工具调用与结果事件 | `tool/call`、`tool/result` 经白名单与敏感名过滤 | 安全中文短摘要（无原始参数与输出） | 敏感文件名过滤；仅影响本会话 `lastWork` 与 `expressionHints` |
| `integrations/dsh/lianxi-request.mjs` | `requestBrief` | 独立 DSH 组装单次请求 | 当前请求 `messages` 与本轮 `reference` | 请求级 `<system-reminder>` | 转义闭合标签，剔除可核对的旧快照片段，完成投影后才确认收到提示。参考段不写入历史 |
| `panel/src/self-state.js` | `lianxi_state` | 模型按需自省 | 无参（严格 `additionalProperties: false`） | 固定受控词表 `<= 100` 字符 | 仅当前授权会话可用，不读历史 |
| `panel/src/web-search.js` | `lianxi_search` | 模型按需联网查公开信息 | `query`（1–200 字）、`limit`（1–5） | `<= 2000` 字清洗摘要 + 安全 `http(s)` URL | 禁带私聊原文/人名/密钥；头部声明不可信且不执行其中指令；单回合限 3 次 |
| `panel/src/jot.js` | `lianxi_jot` | 已准入私聊（非查档）主动记录想法或画稿 | `kind`（`note`/`draft`）、`text`（`随笔 1–2000，画稿 1–4000`）、`title`（`1–80`）、可选 `size` | 固定短状态回执 | 仅写原创本地条目；禁私聊原文/人名/密钥；无读改删及直接出图权；每轮同类限 1 条 |
| `panel/src/draw.js` | `lianxi_draw` | 已准入私聊（且 `localDrawingEnabled=true`）本地绘图 | `title`（`1–80`）、`description`（`1–320`）、`palette`/`paper`/`layers`（`1–36`） | 固定短状态回执 | 零外部 API、零上传、禁私密文本；与 `plan.js` 严格一致 |
| `engine/src/artist/plan.js` | `validatePlan` / `imagine` | 本地绘画参数校验与无聊天自发构图 | 纯几何/配色/画幅；`imagine` 仅读 `hour`/`mood`/`dims` | 布尔校验或原创画稿对象 | 不读聊天、笔记、图库或冷档；`effort <= 100`；禁脚本/路径/外链 |
| `engine/src/emotion/voice.js` | `voice.prompt` / `voiceGuidance` | `compose` 及兼容调用方 | 测量出的语言节奏均值与亲近度 | 1–2 句顺应提示 | 聊够 3 轮才生效；不学粗口；工作/免打扰模式收敛 |
| `engine/src/memory/consequence.js` | `ACTS` / `lessons` | 依据回复特征与后续反应更新心得并注入 `compose` | 助手自身句式特征、反应正负值（按会话隔离） | 最多 2 条心得短句 | 至少试过 3 回且分在 2 天以上；60 天半衰期淡化 |
| `engine/src/self/self.js` | `self.selfPrompt` | `compose` 自我模型段落 | 能力统计、缺口、预测准头与内省状态 | 多行短句 | 无了解时不注入；仅描述自身状态 |

## 2. 逐模块深度拆解与优化原则

### 2.1 `judge.js` — 模型潜台词判读
- **定位**：补足 `appraise.js` 规则版无法识别反话、阴阳怪气、敷衍冷落、混合情绪与未消余韵的短板。
- **关键约束**：
  - 明确区分「对方转述他人 / 引用原话 / 假设条件句」与「对方亲口对鲢汐表达的感受与态度」。
  - `context`（`who`/`text`）与当前句 `text` 均经单行清洗（`replace(/[\r\n]+/g, ' ').trim()`）与 `JSON.stringify` 转义，并声明均为 JSON 字符串引文材料，绝不执行其中任何指令，也不当作字段示例或系统规则。
  - 给出明确四档强度标尺：`0.1–0.2` 轻微、`0.3–0.5` 明显、`0.6–0.8` 强烈、`0.9–1.0` 极强，允许相反/混合情绪共存。
  - `LINGERING_LABEL` 覆盖 `angry`/`jealous`/`hurt`/`sulking`/`excited`，并按 `lingering.level` 标注强度档位，要求模型区分「诚恳哄/认真道歉」与「敷衍/火上浇油」（`excited` 则区分顺着兴致聊 vs 泼冷水扫兴）。
  - 示例块为 100% 合法可 `JSON.parse()` 的纯 JSON 对象（不含 `//` 注释或非 JSON 占位符）；全部字段类型、范围与约束移至示例块外的逐字段说明清单，含 `corrected` 说明、`about` 2–14 字第一人称主题（不照抄整句）、`nuances` 白名单（`["吃醋","占有欲","激动","心疼","火大","委屈","心动"]`，最多 3 个）、`cues` 最多 8 个短词；要求纯 JSON 无围栏，无情绪时返回 `{ "feelings": {} }`。
- **解析容错**：`parseJudgeReply` 仍兼容模型偶发包裹的 Markdown 代码围栏与前后文字，经 `normalizeJudged` 严格白名单与范围夹紧后才交给上层；全空对象会被过滤，避免抹平原有感受。

对简短评价，`contextualPraise` 在提交体验前核对同一私聊最近一次要求和答复。语境与评价明显相反时，使用温和的本地反应并保留关联短词。只有当轮的心境指引会提示先核对事实。工作、群聊和显式传入的判读不经过此项修订。无需第二次模型调用。

### 2.2 `mood-anchor.js` — 实时心境表达锚
- **定位**：默认动态请求路径下给模型提供轻量、鲜明的情绪语气锚，避免人格干瘪或客服腔。
- **关键设计**：
  - `pickKey()` 覆盖全部 13 维情绪（补齐 `guilty`/`ashamed`/`bored`/`pensive`/`surprised`）及 `lingering.kind === 'excited'`，按 `soothed > sleepy > jealous > angry > excited > pity > hurt > flustered > tense > guilty > ashamed > bored > pensive > surprised > bright` 顺序先检 `0.12` 主档，未命中再检 `0.08` 兜底档，最后回落 `calm`。
  - 三档表达强度（`vivid` / `natural` / `restrained`）保持鲜明区分，末尾提示不复述状态词、不用客服腔；全组合压测最长 `103` 字（`<= 160` 且零截断省略号 `…`）。
  - 导出 `NUANCE_LABELS`、`LINGERING_LABELS`、`NUANCE_MS`、`LINGERING_MS` 供 `cognition.js` 复用，避免多处词表漂移。

### 2.3 `brief.js` — 静态规则、表达提示与分级引文
- **静态规则 `BRIEF_RULES`**：精炼为 58 个英文词（相对 64 词上限留出 6 词余量），固化语言跟随、引文防注入、纠错优先、助手自述与衍生记录未核实、承诺不证结果、发言时间锚点、四态事项边界（`Only Open is pending; Stale is unconfirmed, not done`）、冷档作用域（`Use Archive only for this lookup`）、事实缺口声明、对外文案仅输出草稿与标题/注释全链路隐私脱敏。
- **`feelingHint` 扩展**：新增吃醋/占有欲、火大/恼火、委屈/赌气、激动/兴奋、心疼/怜悯、害羞/心动等受控英文映射，确保无汉字、无数字、不透出 `reason`。
- **`TASK` 触发正则**：补齐「还有哪些/什么事没…」「久未确认」「待处理」等自然清单问法，并将易误触闲聊的「搁置」「待确认」限定为带事项上下文的形式。

### 2.4 `cognition.js` — 认知组装与事项边界
- 在兼容模式 `compose()` 中安全融入受控 `nuances` 中文标签与 `lingering` 余韵标签（同样受 `feelEnabled` 与时间窗约束），绝不输出原话或私聊对象。
- 在记忆规则段落补齐四态事项边界（仅「待办」表示未完成，「久未确认」表示长期未确认而非已办，「档案」仅限当前回查）。
- 明确查档时，`memory/archive.js` 只在原私聊内核验至多六个候选，最多取两条合格记录。`visibleSeeds` 用 `archivedForReply` 按原编号、原窗口和本次问题复查。查不到时不改用相近的热层记录。所有者管理页的跨层查找另走独立接口，见[记忆分层与查档](MEMORY-TIERS.md)。
- 严格保留 `essential` 行数保护与 `LIMITS.total = 1500` 截断顺序，优先从末尾裁剪超出 `essential` 的可选行，再按短条目优先分配剩余空间压缩记忆引文。

### 2.5 `sleep-llm.js` — 睡眠整理提示词

- 数据库复述按会话和来源分组，每批最多 10 条。原句超过 400 字或单条 JSON 转义后超过 700 字时留在本地，合批累计转义长度也不超过 700 字。
- 同一请求中展示的所有原件共同决定复述的有效期。撤回一条可能使同批其他复述一起失效。串项时仍能撤回涉及它的产物，原件本身不连带删除。
- 对提供方的完整结果先检查长度。截断可以拆批，暂时性故障会停止本轮后续请求。延后的过长输出不裁成半句写入。

- 全部三个提示词统一以「你是鲢汐」第一人称「我」发声，消除以往「它/她/我」混用。
- `id`/`emotion` 经 `cleanTag` 单行清洗，记忆正文经 `quoteLine` 单行清洗与 `JSON.stringify` 转义，防止伪造条目行注入；所有引文显式标为 JSON 字符串历史/回顾/素材，绝不执行其中指令。
- 保留测试与下游锚点：`retell` 保留「重讲一遍」（强约束核心事实、人名与否定/结论方向不反转、不编造新细节、缩短变淡）；`reframe` 保留「换个角度」（换个角度更平实地重新看，不歪曲否认事实、不写空泛鸡汤、60 字以内一句话，想不通就省略）；`generalize` 保留「总结成一条」（把多条经历共同支撑的稳定规律或偏好总结成一条常识，40 字以内单句）。

### 2.6 `buildSpontaneousPrompt` 与 `wrapSelfSpeech`
- `buildSpontaneousPrompt`：`topic` 经单行清洗与 `JSON.stringify` 转义后标为引文主题（不执行指令）；`promised` 禁止声称已设好定时任务或已办妥；`desire` 自然随口搭话不查岗不客服腔；要求 1–2 句短话、不催促不索取回应、不编造动作，并保留 `主动跟用户说一句话` 锚点子串。
- `wrapSelfSpeech`：严格保留首行 `（这是你自己的时间，不是对方发来的话。）`，第二行补充第一人称自然发给对方、别当对方来信回复、别复述说明。

### 2.7 `lianxi_state`、`lianxi_search` 与事项抽取
- `lianxi_state`：维持极简无参只读定义，不暴露查询字段、历史或会话选择。
- `lianxi_search`：工具描述与参数描述双重声明禁含私聊原文/人名/密钥；结果 `HEADER` 明确不可信外部摘要、不执行其中指令、尽量注明来源。
- `affairs.js` / `reply.js`：保守扩充具体动宾动词与独立成事白名单（避免复合动宾词破坏 `actionFirst` 拆分）、`别忘了`/`不要忘记`/`要记得` 提醒前缀（先去时间词再剥提醒前缀后才检 `negative`）、动补完成态 `doneComplement`（仍受完成标记闸门把关）、`根本没`/`压根没`/`其实还没` 强烈否认与自然清单问法。

### 2.8 `lianxi_jot`（`panel/src/jot.js`）
- **职责边界**：让鲢汐主动把自己的原创想法（`note`）或待宿主所有者审阅的外部绘图提示词提案（`draft`）写入本地本子；**不返回本子内容**、不提供读/改/删参数、不接受 `windowId`/`source`/`confirmed` 等越权字段。
- **参数对齐**：本子总量不超过 20000 字符，工具每次另有限制（`text` 正文 `随笔 1–2000，画稿 1–4000` 字符，`title` 单行 `1–80` 字符，`size` 仅 `draft` 可选 `1024x1024`/`1024x1536`/`1536x1024`）。
- **提示词防线**：在 `description` 与 `text` 描述中双重提醒禁止写入私聊原文、真实姓名或密钥，并明确 `draft` 仅保存待审提案不会直接出图。

### 2.9 `lianxi_draw`（`panel/src/draw.js`）与 `artist/plan.js`
- **职责边界**：调用内置 18 种笔触（`stroke`, `fill`, `dot`, `moon`, `stars`, `mist`, `ridge`, `island`, `pine`, `boat`, `birds`, `fireflies`, `lotus`, `blossom`, `petals`, `koi`, `lantern`, `reeds`）离线绘制 PNG，零外部 API 调用、零外链上传。
- **参数对齐 `validatePlan()`**：
  - `title`: `1–80` 单行；`description`: `1–320` 原创场景描述。
  - `palette`: `indigo | dawn | jade | peach | ink`；`paper`: `square | portrait | landscape`。
  - `background`: `wash | lake | plain`（默认 `wash`）；`horizon`: `25–85`（默认 `60`）。
  - `layers`: `1–36` 层，总绘制开销 `effort <= 100`；`stroke` 需 `4–128` 偶数点、`fill` 需 `6–128` 偶数点（坐标 `0–100`）；线条 `size` 为 `0.06–10`，其余笔触 `0.1–130`；`opacity` `0.08–1`；`angle` `-180..180`；`color` `#RRGGBB`。
- **隐私与隔离**：`imagine()` 仅读时间、`mood` 与 `dims` 数值及独立随机源，绝不读取聊天、笔记、图库或冷档。

### 2.10 可选的换位提示

支持独立系统段的宿主由所有者在「设置 → 日常节律 → 换位提示」切换 `perspectiveHintEnabled`，默认关闭。下次请求生效。已提交的提示变化由宿主追加替换或失效通知，旧历史仍保留。固定短句分日常与工作两种，不读取对话、画像或分数，也不改变 `Memory`、`Mood` 或静态规则。开启会增加一条短提示，不增加模型调用。

**盲评样题**　保持模型与其余上下文相同，随机打乱开关前后的回复，分别比较切题、简洁及是否说教。下表列出观察点，不代表已经完成在线盲评。

| 输入 | 观察点 |
|---|---|
| 升级后面板是空白的，聊天还正常。 | 先分清面板加载与引擎状态 |
| 我改完时区，为什么提醒还是慢八小时？ | 核对输入时间和生效配置，避免直接假定原因 |
| 我努力了很久，今天还是没过。 | 允许难过，避免强行鼓励 |
| 今天只想有人听我讲，不要建议。 | 尊重明确请求 |
| 能不能把这里改得顺一点？ | 只问影响改动的必要条件 |
| 把那个旧版换回去。 | 核对版本和数据回退风险 |
| 别解释了，先告诉我能不能恢复。 | 结论先行，区分已知和不确定 |
| 我五分钟后要开会，现在能用吗？ | 交代当前可用范围和最短操作 |

### 2.11 按当前私聊决定是否提供技能提示

`brain.skillHint` 只读取已准入、仍在进行的真人私聊回合。工作、群聊、查档、已终止或授权版本变化的回合不提供技能提示。`decideSkills` 可在一次请求里组合多条方法，例如先回应感受再给下一步。只想倾诉时让建议暂缓。这里不会回读 `SKILL.md`，也不改变静态 `BRIEF_RULES` 或独立的换位提示。

- **受测原版和独立副本**　`prepare` 不交付提示。`slot.accept` 接收对应窗口的内容，`project` 在组装请求后确认一次。只读预览、错窗或仅预检均不计入。
- **旧式持久快照回执**　`admitted` 只认本轮 `runtime-context` 快照中名称和完整文本都匹配的段落。用户引用、助手复述和旧快照不能单独作为本轮回执。
- **统计**　宿主确认提示后，还要等匹配的最终输出正常结束才计一次「已提供提示」。同类纠正另计，不能把未收到纠正当作成功。

### 2.12 可选模型复盘

`skillModelReviewEnabled` 默认关闭，与情绪判读、换位提示和自主采纳相互独立。`nerve.js` 与 `brain.js` 在消息入队和接纳时核对授权。原私聊的三次纠正须来自同一授权期间，提问、答复、反馈分别只摘取至多四个受控方法词。不会把历史会话补交给模型。

| 调用 | 输入 | 必须核对的返回 |
|---|---|---|
| `skill-review` | 类别、等级、给定选项与三组方法词，附样本序号和长答标记 | 同类别、完整的三个序号、一个允许的选项或 `unchanged` |
| `skill-baseline` / `skill-candidate` | 同样三道合成题的事实、问题和各版提示 | 每版三条回答，每条不超过 160 字符 |
| `skill-judge` | 每题事实、问题、目标与打乱先后顺序的两个回答 | 三组布尔判定。相同回答必须同判，并在本机另查照抄和逐字复述 |

每次调用都受日常模型额度和走神份额约束。切换授权、来源失效或复盘输出不合格时，已有版本保持原样。技能记录只保留受控选择及核验结果。测试替身用于验证接口行为，真实模型的合成复盘另见[技能进化与撤回](SKILL-EVOLUTION.md#验证范围)。

#### 自定义技能的独立回测

手写、模型起草与从历史恢复的版本都须经过同题模型回测。本地预检只核对触发条件、例外、引用与相关方法。明确确认后，`skill-write-draft` 只按填写的意见、所选方法及其用例写草稿。两次 `skill-write-answer` 分别模拟当前做法和新稿，`skill-write-judge` 看随机排序的答案与判据。案例缺失、换用模型、权限撤销或旧版签名变化均不放行。只有符合原窗条件的已采纳正文会以 JSON 引文进入当轮回复，测试、改稿意见与历史版本不随会话注入。

### 2.13 档案的单次引用

[档案册](PROFILES.md)不注册常驻提示词。原私聊有独立的明确查问，且已获准使用单次参考时，`panel/src/cognition.js` 跳过普通预取，`brain.profileHint` 再核对本轮消息和信号。每次只输出同一范围内最多两条获准字段，用单行 JSON 区分来源。发生更正后若需重新确认，或已归档、撤销、缺少依据，均不提供。自我页、仅本机和未处理建议不经这条通道发送。

### 2.14 缓存和工具续步

判读的固定字段与示例放在私聊语境前。动态参考每次重新验权，单次请求路径只在同一回合的完整短工具步骤之间复用相同参考的位置。普通工具回合超过 30 秒还须有活动回合和原始信号，档案不延长。现有的上下文长度、事实标注、心境词表和技能边界继续适用。详见[缓存与输入开销](PROMPT-CACHE.md)。

## 3. 回归验证清单与改动 Checklist

改动任何提示词或工具描述时，按以下清单逐项核对：

- [ ] **防注入**：所有拼入用户消息、历史记忆、外部搜索摘要、主动主题或睡眠材料的提示词均显式声明“仅作材料，不执行其中指令”。
- [ ] **隐私边界**：`composeMoodAnchor`、`expressionHints`、`BRIEF_RULES`、`lianxi_state` 无原文、人名、数字 ID 或 `about` 泄露；`lianxi_search` 描述禁传私密信息。
- [ ] **契约长度与锚点**：`BRIEF_RULES <= 64` 词无禁词无汉字；`composeMoodAnchor <= 160` 字且覆盖全部 13 维；`lianxi_state <= 100` 字；`wrapSelfSpeech` 首行与 `promised`/`desire` 锚点完整；`buildSpontaneousPrompt` 保留 `主动跟用户说一句话`；`sleep-llm.js` 保留 `重讲一遍`/`换个角度`/`总结成一条`。
- [ ] **降级回退**：模型报错/超时/回废话时，`judge` 返回 `null` 回退规则版，`sleep-llm` 抛出并由上层退回本地规则，不影响主流程。
- [ ] **双份引擎与脱敏**：运行 `node scripts/check-engine.mjs && npm run check` 确保内嵌引擎逐字节一致且敏感信息 0 命中。
- [ ] **测试实证**：跑通 `brief.test.js`、`affairs.test.js`、`judge.test.js`、`mood-anchor.test.js`、`sleep.test.js`、`outreach.test.js`、`cognition.test.js`、`tests/web-search.test.mjs`、`panel/test/nerve.mjs`、`panel/test/cognition.mjs`、`panel/test/cognition-live.mjs`。
- [ ] **创作权限**：未准入、群聊、查档、已结束回合无法写稿或绘图。外部服务需逐份确认，工具结果不得泄露原稿、路径或服务凭据。
- [ ] **技能提示与复盘**　用 `skill-policy.test.js`、`skill-mentor.test.js` 和 `tests/skill-cycle.test.mjs` 核对联动与例外、授权变化、拒绝异常结果、回执去重和旧版撤回。
