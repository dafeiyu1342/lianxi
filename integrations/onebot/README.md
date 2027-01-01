# QQ 主动联系与图片收件

普通 QQ 入站沿用 [dsh-onebot-qq](https://github.com/mario841859784/dsh-onebot)。原版 0.12.1 会在断线时缓存普通回复文本，重连时无法逐条核对鲢汐的主动联系编号。因此本版面板只向已绑定原会话且能核对回执的适配器移交 QQ 主动稿。没有接线或原窗离线时，稿件留在引擎内等待有效窗口，不改投其他窗口。网页主动联系独立处理。

兼容副本支持 OneBot 0.12.1 和 [0.14.0](https://github.com/mario841859784/dsh-onebot/releases/tag/v0.14.0)。只安装面板不会打开 QQ 主动联系。

## 单人授权

在独立副本的 `dsh-onebot` 配置中，`lianxiContactUser` 只接受一个私聊账号的十进制字符串。该账号还须在管理员名单中且满足原私聊策略。未配置、名单不匹配、群聊、机器人自己或脱离原会话时不移交。主动稿生成期间撤销授权，发送前会再次拦截。普通私聊和群聊仍使用原权限。账号只写本机私有配置，请勿写入代码、发布包或验收报告。

切换前保存原包、配置和锁文件，在独立环境复验安装、加载与回退。面板与副本须来自同一提交。新版发送前核对最终文本，旧副本不传正文时会拒绝发送。遇到连接异常时先关闭主动联系，恢复原包及配套配置。已提交且结果未知的消息不应手动重投。

还要确认桥接器解析到的 `@local/lianxi-panel` 就是宿主正在加载的那份面板。进程内的发送通道按模块实例登记。若桥接器和面板分别加载了同版本的两份文件，即使配置相同，草稿也可能一直停在待发送状态。

## 图片和撤回

单独安装面板不会改写原桥。独立副本在识别本人输入后保留原始媒体类型、配文与来源校验所需的标识。普通入站图片不调用图片描述器。只有能核对原窗、原发送者与消息号的撤回通知才参与取消。手动桥接命令和宿主自身的视觉功能仍受各自配置控制。详见[图片与表情边界](../../docs/design/MEDIA-INPUT.md)。

## 复验

以下步骤只用于离线验证。使用 DSH 0.3.0-rc.4、0.4.0-rc.1、0.4.0-rc.2 和 0.4.1-alpha.1 中的一个版本及其配套依赖。两个准备脚本校验受测代码，只写新目录。不要覆盖原安装或共享原数据目录。

从仓库根目录运行。将 `DSH_DIR` 设为 DSH 包的绝对路径，将 `BOT_MODULES` 设为含 `dsh-onebot-qq` 及其依赖的 `node_modules` 目录。可用 `TMPDIR` 指定数据盘上的私有临时目录。下面只链接代码依赖，使用仓库这份面板作为唯一模块实例。

```bash
(
  set -eu
  umask 077
  test -f "$DSH_DIR/package.json"
  test -f "$BOT_MODULES/dsh-onebot-qq/package.json"
  lab="$(mktemp -d)"
  mkdir -p "$lab/home" "$lab/tmp" "$lab/node_modules/@local"
  export HOME="$lab/home" TMPDIR="$lab/tmp" DSH_HOME="$lab/home/.dsh"
  export DSH_AGENTS_HOME="$lab/home/.agents" LIANXI_DATA_ROOT="$lab/data"
  export DSH_TELEMETRY_DISABLED=1 npm_config_offline=true
  node integrations/dsh/prepare.mjs "$DSH_DIR" "$lab/dsh"
  ln -s "$lab/dsh/node_modules/@deepseek-ai" "$lab/node_modules/@deepseek-ai"
  ln -s "$PWD/panel" "$lab/node_modules/@local/lianxi-panel"
  for pkg in @napi-rs fontkit ws schemastery silk-wasm; do
    ln -s "$BOT_MODULES/$pkg" "$lab/node_modules/$pkg"
  done
  node integrations/onebot/prepare.mjs "$BOT_MODULES/dsh-onebot-qq" "$lab/onebot"
  node scripts/verify-agent-loop.mjs --root "$lab/dsh" --request-only
  node panel/test/nerve-dsh.mjs --root "$lab/dsh" --onebot "$lab/onebot" --media
)
```

测试运行实际的 AgentLoop、工具注册表、ChatBridge 和 OneBotConnection。模型只回固定文本，WebSocket 在内存里模拟，未调用连接启动方法。检查 `external` 为 0、`oneBotReplay.pending` 为 0，以及新消息和旧件重放的区别。临时目录由运行者保留，退出不会启用副本。

## 怎样判读

- 模型只能为这次主动联系生成正文。该回合不执行工具，避免额外调用发送工具绕开原会话限制。普通真人回合继续使用原权限。
- 同一会话的真人新消息优先。主动稿不插入这次回复，也不会进入普通回复的图片重试、超时补发或断线队列。开启入站合并时，带编号的消息按原顺序分别处理，保留各自的编号。
- 只有原连接上匹配的 `echo`、成功状态、零返回码和有效消息编号共同出现，才记为 `sent`。这只能证明网关受理。该接口没有手机端送达凭据，不能产生 `delivered`。超时、断线、矛盾或缺失的回执均记为 `unknown`，不重试。
- 同一条已提交的 QQ 消息不会再次生成回复。宿主在模型步骤开启前中断并明确退回队首的原件仍可继续。原版 DSH 在空首步后可能让新件停在队尾，实验副本会检查剩余队列。见 [DSH 副本说明](../dsh/README.md)。

真实账号的收发、手机端送达、自然措辞和封闭测试群隔离仍须按[验收清单](../../docs/design/LIVE-ACCEPTANCE-CHECKLIST.md)逐项核对。不能把这组模拟回执作为上线依据。
