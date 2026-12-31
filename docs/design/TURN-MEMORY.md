# 逐轮记忆条

宿主所有者在已完成的私聊回复下可以看到本轮读取、写入和翻档的数量。点开后按编号选择一条记录，再从记忆库读取当下仍可查看的原文。收起或切换会话会清掉当前详情。

## 三种计数

| 显示 | 依据 |
|---|---|
| 读取 | `cognition.takeReplyEvidence` 中真正进入精简参考的普通记录。只统计最终回复消费的引文，不推断模型是否采纳。 |
| 写入 | 该轮实际保存的用户原件、独立摘记及最终回复留存。原件和摘记如果都保存，各有独立编号，因此一条消息可能产生两次写入。 |
| 翻档 | 本轮获准引用的原会话冷档，单独计数，不延长热度。需要[单次请求支持](../../integrations/dsh/README.md)。本版已验证两个原版 DSH 和对应独立副本。 |

诊断检索、预取候选、工具中间输出和生成失败不产生单独的记忆条。触达列表只包含答复流程成功调用 `memory.touch` 的直接参考。展示和点开不调用它，也不改 `access_count`。本子、画稿和画作不参与上述统计。

网页回复下的画作预览复用原私聊与最终答复的校验入口。它有独立的[作品来源记录](CREATION-SUMMARY.md)，可在重启后核验。预览不要求开启记忆引用，不延长记忆条寿命，图片字节只经所有者接口读取。

## 绑定和期限

DSH 0.3.0-rc.4 的原生 `conversation.chat.turnTail` 扩展点提供当前会话、回合与结束节点序号。实现依据为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 随安装包分发的 `packages/client/ui-chat/src/client/chat/TurnTailNodeView.tsx`、`conversation-nodes/assistant.ts` 和 `contract/slots.ts`。

面板读取 `turn.data.get('turn-tail').closing.finalNode`，逐一匹配会话、助手消息编号、回合号和助手消息的事件序号。宿主必须已经发布完整的模型答复，且 `turn/end` 原因为 `completed`。缺少扩展点或任一标识、回合错配、流式中断和群聊都不显示。不会按时间、正文或最近窗口猜测。

记录仅保存在引擎内存中，最多 256 轮，30 分钟后查询失效。单轮超过 128 个写入编号时整条不展示。关闭引擎或记忆注入会清空已发布回执，重新开启或重启不会恢复旧条。回执不写入数据库、快照、宿主消息、状态推送或对话模型提示。原有聊天与记忆的保存规则不变。

## 只读接口

沿用同源、已认证且为所有者的 `GET /api/lianxi/memory-vault`。浏览器等到所有者身份确认后才会取摘要。服务端独立验证身份与来源，普通成员、撤权请求和跨站请求均返回 403。

- `view=turn&session=…&turnId=…&turn=…&seq=…` 中的 `turnId` 是持久的最终助手消息编号。返回 `receipt`，仅含 `turnId`、`read`、`wrote`、`touched`。前两组节点列出编号与层级，读取项另有 `archived` 标志。无有效匹配时 `receipt` 为空。
- `view=item&id=…` 用于单条可见的热记录。记忆条入口还会带齐上述四个定位字段，服务端重新核对该编号仍属本轮。冷档只允许通过已获准的原会话回执查看。
- 详情只返回编号、层级、来源、记录类别、时间、档案标志和去掉会话前缀的正文。每次都按当前绑定、工作范围、原件有效性与敏感内容规则重新判断。已撤回、删除、沉寂、失效或不可用时返回 404 和 `withdrawn-or-unavailable`，不回退到旧文。权限变化时取消在途响应。

## 离线复验

```bash
node --test tests/turn-memory-bar.test.mjs engine/src/cognition.test.js panel/test/nerve.mjs
npm run check
node scripts/check-engine.mjs
```

实测使用空白 Web 配置、合成会话和回环固定回复。两轮真实 DSH 会话的消息编号与事件序号逐条吻合，初次只请求摘要，点击后才请求单条详情。第二个浏览器标签页撤回原件后，原页不再显示正文，旧链接返回 404。宽度 320 和 390 像素下，按钮高度至少 44 像素，开启减少动态效果后没有动画。跨权限、同号异窗、群聊及延迟回包通过隔离的路由与组件测试核对。
