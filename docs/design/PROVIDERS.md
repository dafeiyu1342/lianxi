# 模型与向量调用

鲢汐的业务入口是 `brain.llm.call(prompt, options)`。情绪判读、睡眠整理和主动发言仍由原模块构造提示词。协议层参考 [xsai 的按协议适配方式](https://github.com/moeru-ai/xsai)，只使用原生 JavaScript、`fetch` 和 `AbortSignal`，没有新增依赖或设置项。

## 调用路径

| 入口 | 适配 | 用途和限制 |
|---|---|---|
| `generateText` | `openai-compatible` | 向指定端点发一次非流式 POST，保留原始消息、采样温度和输出上限 |
| `generateText` | `host` | 只调用指定的 DSH 渠道，按宿主格式分离系统消息和对话，汇总文本片段。宿主不可用时停止 |
| `embed` | `local` | 复用现有本地加载器和已下载模型，不自动下载或切换云端 |
| `embed` | `openai-compatible` | 校验批量向量、编号及维度一致性，按原顺序返回，由记忆层做 L2 归一化和量化 |
| `listModels` | 宿主或 HTTP | 只返回模型标识和名称。仅目录 GET 在明确收到 404 且地址未带版本时，可在同一截止时间内查询一次 `/v1/models` |

传输实现位于 [providers.js](../../engine/src/core/providers.js)。`generateText` 成功时返回文本、用量和结束原因。上游没有提供的用量保持为 `null`。没有可显示正文的响应按失败处理。HTTP POST 禁止自动重投和重定向，地址应填写准确的 API 基址。

调用者可传入 `signal` 和 `timeoutMs`。等待时限覆盖响应正文读取、宿主流和本地计算。取消会通知支持中断的实现，同时停止等待。已发出的请求或本地原生计算可能继续执行，不能据此认定上游未计费。切换模型会撤销旧连接探针，迟到的旧结果不能重新挂回。

## 模型连接与排查

在「设置 → 对话模型」选择宿主渠道时，鲢汐使用 DSH 为该渠道管理的登录。选择模型后可以直接「保存并连接」。这会保存配置并进行一次真实调用，只有收到可用正文才显示「已接通」。「测试调用」单独发起一次请求，不会代替连接。两种操作都可能计费。

- **已保存，但未接通**。保留了配置，当前仍用规则。按提示核对渠道、模型、凭据和服务状态。切换时若尚未提交，新渠道的模型、地址和请求头不会因失焦写入旧渠道。
- **渠道或模型不可用**。重新获取列表，确认选择的渠道确实提供该模型。同名模型可能有不同的账号权限、型号和计费方式。
- **输出达到上限**。推理模型有时会先用掉可用的输出额度。测试与连接均遵守模型设置中的上限，未配置时默认 800，合法范围为 16 到 32000。宿主或模型仍可按上下文容量进一步限制。不会自动提高上限重试。
- **凭据、额度与限流**。核对对应渠道的登录、可用额度或冷却时间。错误分类只使用已知的机器码，未知错误不会原样展示。

每次独立的 DSH 测试、连接和后台调用都向宿主提供临时 `sessionId`。具体请求头由 DSH 适配器处理。这个标识不关联真人聊天、不读取对话，也不会创建 DSH 聊天窗口。自定义 HTTP 接口仍使用配置的地址和请求头。

### 验证范围

在 DSH 0.3.0-rc.4 的一个宿主渠道上，修复前的独立请求收到 HTTP 400 和 `MissingSessionID`。补充标识后，测试调用和保存连接均得到 HTTP 200、非空正文和正常结束信号。连接后从隔离实例的状态接口读到 `connected: true`。此次使用合成短句，结果只适用于当次渠道。

另用原版宿主和回环网关检查了两条连接路径、登录与权限、重启自动重连、推理截断、限流及额度。在要求会话标识的模拟网关上，旧版缺少标识而失败。修订版在测试、连接和业务调用中均携带独立标识。

## 缓存输入的计数

DSH 宿主单列 `inputTokens`、`cacheReadTokens` 与 `cacheWriteTokens`，输入总量要把实际提供的三部分合并。OpenAI 兼容 HTTP 的 `prompt_tokens` 已是输入总量，不再叠加缓存明细。计数缺失、格式非法与总量矛盾须分别处理，不能把未知命中率显示为 0%。[本地对照](PROMPT-CACHE.md)将输入长度与可复用前缀分开报告。

## 分桶与失败

| 业务用途 | 预算 | 计数桶 |
|---|---|---|
| judge、related、meaning | daily | feel |
| spontaneous、speak | daily | speak |
| muse、drift | daily | muse |
| retell、reframe、generalize、reflect | sleep | sleep |

业务请求只在 [llm.js](../../engine/src/core/llm.js) 记账。预先取消或超限不会调用模型；成功发起后即记一次，失败和中途取消不退回。日常调用受总额度限制，muse 和 speak 还受各自份额限制。首次接通探针、手动渠道测试和嵌入沿用原有计费边界，不占对话预算，外部服务仍可能产生费用。

失败只返回固定的 `errorCode`，其中 `auth` 表示鉴权，`rate_limit` 表示限流，`budget` 表示额度不足，`timeout` 和 `aborted` 区分超时与主动取消，`bad_response` 和 `network` 区分响应格式与传输故障。HTTP 失败可附数字状态码。旧接口保留安全的 `reason` 或返回 `null` 让业务退回规则计算，不透传上游正文、请求头或密钥。

若接口返回 HTTP 200 但正文同时报告错误、失败状态或互相矛盾的 token 计数，调用按 `bad_response` 结束。鉴权检查覆盖面板最终合并的自定义头。自定义头请只填写真正需要的值，避免把普通短语当作凭据，导致正常回复被拦。切换配置前先停用旧连接，迟到的请求不能将旧通道重新挂回。

## 离线复验

```sh
node --test engine/src/core/providers.test.js tests/provider-panel.test.mjs \
  engine/src/core/chat.test.js engine/src/core/llm.test.js engine/src/core/model.test.js \
  engine/src/memory/embed.test.js engine/src/emotion/judge.test.js \
  engine/src/loop/sleep.test.js engine/src/core/outreach.test.js
npm run check
node scripts/check-engine.mjs
```

核心测试使用进程内模拟响应和本地向量样本。面板测试启动临时引擎并注入假 HTTP 网络与宿主流。真实服务的可用性与费用仍由实际渠道决定。
