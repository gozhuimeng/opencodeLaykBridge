# OpenCodeLarkBridge

OpenCode 服务端插件：将 OpenCode 的任务通知和权限请求推送到飞书（Lark）应用机器人，并可选地对权限请求自动审批。

## 功能

- 飞书应用机器人通知：
  - `permission.asked`
  - `session.execution.succeeded`
  - `session.execution.failed`
- `autoApprove` 开关：对 `permission.asked` 自动回复 `decision: "once"`。
  - 只有规则计算为 `ask` 时才会出现 `permission.asked`；
  - 显式 `deny` 在更早阶段被拒绝，不会被自动批准；
  - 使用 `once`，不会把权限模式持久化保存。
- 可选 ntfy 通道。
- 按 location/project 过滤事件，避免同一通知在多个插件实例中重复处理。

## 配置

### 1. 凭据文件（不要放进仓库）

创建 `~/.config/opencode/secrets/lark-opencode.json`，权限建议 `600`：

```json
{
  "app_id": "cli_xxx",
  "app_secret": "xxx",
  "chat_id": "oc_xxx"
}
```

如果使用国际版 Lark，可在插件配置里把 `lark.apiBaseUrl` 改为 `https://open.larksuite.com`。

### 2. 插件配置

创建 `~/.config/opencode/lark-bridge.json`（示例见 `lark-bridge.example.json`）：

```json
{
  "autoApprove": false,
  "permission": false,
  "completion": true,
  "failure": true,
  "lark": {
    "enabled": true,
    "apiBaseUrl": "https://open.feishu.cn",
    "credentialsFile": "~/.config/opencode/secrets/lark-opencode.json"
  },
  "ntfy": {
    "enabled": false,
    "server": "http://127.0.0.1:9080",
    "topic": "zephyr"
  }
}
```

| 字段 | 说明 |
| --- | --- |
| `autoApprove` | `true` 时自动批准所有 `permission.asked`（`once`）；`deny` 规则仍保持生效。默认 `false` |
| `permission` | 是否发送每次权限请求的通知；开启自动审批后若仍为 `true`，每次权限事件都会发消息，可能较吵 |
| `completion` | 任务成功完成通知 |
| `failure` | 任务失败通知 |
| `lark.enabled` | 是否启用飞书通道 |
| `lark.credentialsFile` | 凭据文件路径，支持 `~`；相对于 OpenCode 配置目录也可 |
| `ntfy.enabled` | 是否启用 ntfy 通道 |

### 3. 加载插件

在 `~/.config/opencode/opencode.json` 的 `plugins` 中加入本目录绝对路径：

```json
{
  "plugins": [
    "/path/to/OpenCodeLarkBridge"
  ]
}
```

本地插件目录没有 `package.json` 时会自动加载根目录的 `index.js`。

## 飞书应用准备

1. 在 [飞书开放平台](https://open.feishu.cn/app) 创建**企业自建应用**（个人免费租户即可，无需付费或企业认证）。
2. **添加应用能力**：启用「机器人」。
3. **权限管理**：申请至少：
   - `im:message:send_as_bot`（以应用身份发消息）
   - `im:chat:readonly`（获取机器人所在群列表，用于取得 `chat_id`）
4. 创建版本并**发布**应用。
5. 在飞书群（可以只有自己）设置 → 群机器人 → 添加应用机器人。
6. 获取 `chat_id`：
   - 飞书客户端 7.60+：群设置页面直接查看群 ID；
   - 或调用 `GET /open-apis/im/v1/chats` 获取机器人所在群列表。
7. 使用 `POST /open-apis/im/v1/messages?receive_id_type=chat_id` 发送消息（插件内部通过 `tenant_access_token` 自动完成）。

## 权限自动审批说明

OpenCode 只有在权限规则评估为 `ask` 时才会发出 `permission.asked` 事件；`deny` 会直接拒绝，不会被事件或插件绕过。因此：

- `autoApprove: true` 等价于把所有尚未被 `deny` 拦截的 `ask` 自动回复为 `once`；
- 不会保存持久化的 allow 规则；
- 交互表单（`form.created`）不属于权限事件，不会被自动回答。

## 安全

- 仓库内只放代码和示例配置，**不要提交 App Secret、token、chat_id 或其他凭据**。
- 凭据放在仓库外的 `~/.config/opencode/secrets/`，目录权限 `700`、文件权限 `600`。
- `.gitignore` 已排除常见环境文件和密钥文件。

## 多设备方案

采用**方案 A：每台 OpenCode 设备独立飞书自建应用**（各自独立的 `app_id`、`app_secret`、`chat_id` 和长连接）。

原因：

- 同一飞书应用多个长连接客户端是集群模式，事件只会随机投递给其中一个，不支持广播，无法通过“拒收再重发”定向路由；
- 每台设备独立应用后，事件天然按设备隔离，哪台设备掉线也不影响其他设备；
- 长连接由设备主动出站建立，不需要公网 IP、域名或 HTTPS 证书。

当前阶段只做出站通知和权限自动审批，不需要长连接；多设备共享应用做纯出站通知也可行，后续再在通知里增加 `deviceName` 等标识来区分设备。

## 路线图

- [x] 飞书应用机器人出站通知
- [x] ntfy 备用通道
- [x] `autoApprove` 权限自动批准（`once`）
- [x] 确定多设备方案：每台设备独立飞书应用（方案 A）
- [ ] 配置支持设备标识（如 `deviceName`）
- [ ] WebSocket 长连接接收飞书消息/卡片回调，实现反向指令和远程审批卡片
- [ ] 发布 npm 包，便于多设备安装

长连接参考：[使用长连接接收事件](https://open.feishu.cn/document/server-docs/event-subscription-guide/event-subscription-configure-/request-url-configuration-case?lang=zh-CN)、[回调概述](https://open.feishu.cn/document/event-subscription-guide/callback-subscription/callback-overview?lang=zh-CN)。

## 许可证

[MIT](./LICENSE)

---

项目由 deepseek-v4.1-flash 完成开发。
