# 适配性说明

> 本插件适配哪些环境、不适配哪些、依赖什么。脱敏版。

---

## 一、运行环境

| 项 | 要求 | 说明 |
|---|---|---|
| 宿主 | DeepSeek Harness (DSH) | 本插件基于 DSH 运行 |
| Node.js | ≥ 22.13 | 依赖 `node:sqlite`（22.x 为实验性 API，可能需要 `--experimental-sqlite` 标志，见下方说明） |
| 操作系统 | Linux（推荐 Ubuntu LTS） | DSH 官方环境 |
| 内存 | ≥ 4GB（推荐 16GB） | 单实例大脑 + 多服务混跑，16GB 更稳 |
| GPU | 基础功能不需要 | 可选的本地向量检索支持 CPU |

> ⚠️ **node:sqlite 说明**：`node:sqlite` 在 Node 22.x 是实验性 API。若运行时报 `No such built-in module: node:sqlite`，需加 `--experimental-sqlite` 启动标志，或升级到 Node 23+（sqlite 已稳定）。请部署时实测。

---

## 二、依赖清单

| 依赖 | 用途 | 许可 | 是否必需 |
|---|---|---|---|
| 虚穹枢仿生规则（port/） | 记忆生长/情绪/内循环 | MIT © 源墨衍 | ✅ 必需（核心） |
| 灵枢治理语义 | 审批/裁决/审计/自我 | MIT © FuRongJun-1999 | ✅ 必需（核心，逻辑对齐） |
| Hindsight 思路 | 检索融合/学习参考 | MIT © Vectorize（版权行以上游 LICENSE 为准） | ⚠️ 参考，非必需运行时 |
| bge-small-zh-v1.5 | 本地嵌入 | 模型自有许可 | ⚠️ 可选（失败退回字面检索） |
| `@huggingface/transformers` | 跑本地嵌入 | Apache-2.0 | ⚠️ 可选（装上才有语义召回） |
| `onnxruntime-node` | 推理后端（CPU，包内自带） | MIT | ⚠️ 可选（装它必须带 `ONNXRUNTIME_NODE_INSTALL=skip`，见第七节） |

---

## 三、适配（✅）

- DeepSeek Harness Web / 聊天软件 / 多窗口（单实例大脑统一接入）
- 灵枢记忆迁移（结构同构，直接迁）
- 虚穹枢记忆（需转换，并排对比）

## 四、不适配（❌）

- 非 DSH 宿主无法直接安装面板。核心引擎可以独立运行。
- Hindsight / Mem0 / Zep 等第三方记忆库直接迁移（格式私有，无标准接口）
- 无 Node ≥22.13 的环境（`node:sqlite` 依赖）
- 纯 Windows 环境（推荐 Linux，DSH 官方）

## 五、注意事项

1. **模型**　插件不附带生成式模型。可接入宿主渠道或自设兼容端点。未接入时仍可运行本地规则、字面检索和面板互动。
2. **密钥安全**：密钥只存凭据库，面板/日志不回显明文；上架仓库前确保无任何密钥泄露。
3. **来源署名**：本插件大量采用虚穹枢/灵枢/Hindsight 的开源设计，使用和分发必须保留原项目版权声明（见 README 致谢）。
4. **非商用**：本项目仅供非商业用途，禁止商业使用。
5. **升级**　先停机并备份完整数据目录。数据库格式升级至 3 后，回退须使用升级前的配套备份。

---

## 六、已知限制

- 单实例大脑是"串行调度"（一个时刻处理一件事），不是真并行
- 预算闸每日 30 次调用上限，重度使用可能排队
- 情绪/激素数值为参考值，需按实际运行校准

---

## 七、本地嵌入怎么装（bge-small-zh-v1.5）

基本引擎不需要安装第三方依赖。启用本地语义检索时，在源码根目录下安装可选依赖。面板内嵌引擎的清单省略了这些依赖，请按安装说明将 `LIANXI_ENGINE_ROOT` 指向已配置的独立引擎。

```bash
cd engine
ONNXRUNTIME_NODE_INSTALL=skip npm install     # ← 这个环境变量不能省
```

**为什么要 `ONNXRUNTIME_NODE_INSTALL=skip`**：`onnxruntime-node` 的 postinstall 脚本会去
GitHub release 拉一份构建清单，本机拿到 **302** 就整个装失败（顺带把 `@huggingface/transformers`
一起带走）。而它要下的只是 CUDA 那三个 `.so`——**没有 GPU 的人本来就用不上**。包内自带的
`bin/napi-v6/<平台>/<架构>/` 里已经有 CPU 版 `libonnxruntime.so.1` + `onnxruntime_binding.node`，
跳过脚本后 `require('onnxruntime-node')` 和真实推理都正常（已实测）。

模型文件（int8，24MB）放 `<数据目录>/models/Xenova/bge-small-zh-v1.5/`：

```
config.json  tokenizer.json  tokenizer_config.json  special_tokens_map.json  vocab.txt
quantize_config.json
onnx/model_int8.onnx
```

huggingface.co 本机直连会超时，用镜像（实测 0.75s）：

```bash
curl -sSL https://hf-mirror.com/Xenova/bge-small-zh-v1.5/resolve/main/<文件> -o <目标>
```

引擎**不联网下模型**（`allowRemoteModels=false`），找不到就当没装，绝不静默去拉。
