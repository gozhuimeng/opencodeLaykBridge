# OpenCodeLarkBridge

OpenCode 服务端插件通知与远程交互工具（飞书的英文品牌名称为 Lark）。

## 目标

1. 将 OpenCode 的任务/权限通知发送到飞书（替代或补充当前局域网 ntfy）。
2. 为后续自动化预留能力：
   - 保留 `ask` 语义，通过服务端插件对 `permission.asked` 自动回复 `permission.reply({ decision: "once" })`；
   - 显式 `deny` 永远保持默认（不会产生 `permission.asked`，插件不干涉）；
   - 后续可通过飞书应用机器人长连接接收消息/卡片回调，实现远程控制 OpenCode。

## 当前环境事实

### OpenCode

- 版本：2.5.1
- 服务模式：`opencode serve --service`，后台服务长期运行，会话执行不依赖网页客户端存活。
- 全局配置：`~/.config/opencode/opencode.json`
  - 当前使用 V1 风格 `permission` 字段：`edit["*"]="ask"`、`bash["**"]="ask"`。
  - 因此 write/edit/shell 会等待权限确认；没有客户端在线时会挂起。
  - 服务端目前没有 `autoaccept` 之类的全局开关；`cli.json` 中 `session.permissions: "autoaccept"` 仅作用于终端客户端。
- 现有插件：`~/.config/opencode/plugins/ntfy-completion/index.js`（101 行）
  - 监听 `permission.asked`，按 `ntfy-completion.json` 的 `permission` 开关发 ntfy 通知；
  - 监听 `session.execution.succeeded` / `session.execution.failed` 发完成/失败通知；
  - 目前只发通知，没有调用 `ctx.permission.reply`。
- 现有通知配置：`~/.config/opencode/ntfy-completion.json`
  - `permission: false`、`completion: true`、`failure: true`
  - ntfy 地址：`http://127.0.0.1:9080`，仅局域网可用。
- 相关 OpenCode API 事实：
  - `permission.asked` 事件 data 包含 `id`（权限请求 ID）、`sessionID`、`action`、`resources`、`save` 等；
  - 插件上下文提供 `ctx.permission.reply({ sessionID, requestID, decision })`；
  - `decision` 可选 `once`、`always`、`reject`；自动审批应使用 `once`，避免把规则持久化保存；
  - 只有规则评估为 `ask` 时才会产生 `permission.asked` 事件，`deny` 在更早阶段被拒绝；
  - 工具表单（问题/表单）使用独立的 `form.created` 等事件，不属于 `permission.asked`。

### 飞书

- 已创建的应用：`opencode`，位于个人免费租户（飞书术语中的 tenant / 企业自建应用）。
- App ID：`cli_aba81e0059789cbd`
- 状态：待配置机器人能力、权限并发布。
- 计划使用**应用机器人**（不是群自定义 Webhook 机器人）：
  - 出站：`tenant_access_token` + `POST /open-apis/im/v1/messages?receive_id_type=chat_id`
  - 所需权限（最小集）：
    - `im:message:send_as_bot`（或 `im:message`）用于发送消息；
    - `im:chat:readonly`（或 `im:chat`）用于列出机器人所在群获取 `chat_id`。
  - 需要：开启机器人能力 → 申请权限 → 创建版本并发布 → 将机器人添加到目标群。
- 后续可扩展：应用机器人支持事件订阅 `im.message.receive_v1` 和卡片回调 `card.action.trigger`，可用 WebSocket 长连接接收（无需公网 IP）。可通过 OpenCode 插件 API 触发会话/中断/权限回复等操作。
- 可选方案对比已评估：
  - 自定义群机器人 Webhook：最简单，但仅支持单向推送，且添加自定义机器人只能在飞书桌面端操作。
  - WxPusher：免费、接入简单，但微信渠道配额（ClawBot 每激活 24h 约 10 条）和产品复杂度较高。
  - Server酱 / PushPlus：落个人微信，但免费额度有限/需实名/付费。
  - 飞书应用机器人：免费、稳定、权限与扩展能力更强，选为方案。

## 密钥管理

- 密钥文件：`~/.config/opencode/secrets/feishu-opencode.json`（目录 700，文件 600）
- 字段：`app_id`、`app_secret`、`chat_id`。
- 该文件在仓库外，不提交、不在对话/日志中输出 `app_secret`。
- 模板已创建，`app_secret` 和 `chat_id` 需由用户本人在本机填写。
- 插件运行时读取该文件；代码中不硬编码 secret。

## 待办

- [ ] 在飞书开发者后台开启机器人能力
- [ ] 申请 `im:message:send_as_bot`、`im:chat:readonly` 权限
- [ ] 创建并发布应用版本，状态从「待上线」变为已发布
- [ ] 在飞书群中添加 `opencode` 机器人
- [ ] 填入本地密钥文件（`app_secret`、`chat_id`）
- [ ] 改造 `ntfy-completion` 插件：支持飞书应用机器人通道，缓存 token，保留 ntfy 兜底
- [ ] 按需增加默认关闭的 `autoApprove` 开关（仅对 `permission.asked` 回复 `once`）
- [ ] 后续可选：长连接接收飞书消息/卡片回调，实现远程指令与控制

## 迁移说明

本会话已从 `~/Projects/Chat` 迁移到本目录，原目录名 `OpenCodeFeishuBridge` 已更正为 `OpenCodeLarkBridge`。OpenCode 支持通过会话 `move` 接口迁移工作目录（`POST /api/session/{sessionID}/move`，body `{ "directory": "/abs/path" }`），Code Mode 中也可用 `tools.opencode.session.move({ directory })` 移动当前会话；历史上下文保留，后续工具执行和项目配置以新目录为准。

## 开源与 Git

- 仓库：本目录 `OpenCodeLarkBridge`，计划后续开源。
- 任何 App Secret、Token、私钥等凭据均不得提交到 Git；本地密钥文件位于仓库外的 `~/.config/opencode/secrets/`。
- `.gitignore` 已排除常见密钥文件和环境文件。
