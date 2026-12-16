# OpenCodeLarkBridge

OpenCode 服务端插件：把任务通知和权限请求发送到飞书（Lark）应用机器人，并可选地自动批准权限请求。

## 功能

- 飞书应用机器人通知：任务完成、任务失败、权限请求
- `autoApprove`：对 `permission.asked` 自动回复 `decision: "once"`（显式 `deny` 不受影响，不保存持久化 allow 规则）
- `notify.autoApproved`：单独控制“自动批准权限”时的审计通知，避免通知过多
- `deviceName`：可空。为空或未配置时视为单设备，通知前缀为 `[opencode]`；配置后显示 `[opencode@设备名]`
- 配置支持 **全局 / 项目 / 会话** 三级覆盖（项目、会话配置保存在全局配置文件内，不写入项目目录）
- 多设备推荐每台设备独立飞书自建应用（方案 A）

## 安装

本地开发时先安装依赖并构建打包产物（`dist/index.js`，包含飞书 SDK）：

```bash
npm install
npm run build
```

然后在 `~/.config/opencode/opencode.json` 中加载本目录：

```json
{
  "plugins": [
    "/path/to/OpenCodeLarkBridge"
  ]
}
```

构建产物 `dist/` 不提交到 Git；发布 npm 时 `prepack` 会自动执行构建。后续发布 npm 后可改为包名：

```json
{
  "plugins": ["opencode-lark-bridge"]
}
```

## 飞书应用准备

1. 在 [飞书开放平台](https://open.feishu.cn/app) 创建**企业自建应用**（个人免费租户即可，无需付费或企业认证）。
2. 添加应用能力：**机器人**。
3. 权限管理中申请至少：
   - `im:message:send_as_bot`（以应用身份发消息）
   - `im:chat:readonly`（获取机器人所在群列表，用于取得 `chat_id`）
   - 如需飞书发指令控制：`im:message.p2p_msg:readonly`（单聊消息）和 `im:message.group_at_msg:readonly`（群内 @机器人 消息）
4. 创建版本并发布应用。
5. 在飞书群（可以只有自己）设置 → 群机器人 → 添加应用机器人。
6. 取得群的 `chat_id`（`oc_...`）：
   - 飞书客户端 7.60+：群设置页面查看群 ID；
   - 或调用 `GET /open-apis/im/v1/chats`。

### 启用飞书入站命令（长连接）

1. 在 `lark-bridge.json` 中设置 `inbound.enabled: true` 并保持 OpenCode 运行（飞书后台保存长连接配置时需要客户端在线）。
2. 开发者后台 → **事件与回调** → **事件配置** → 订阅方式选择 **使用长连接接收事件** → 保存。
3. 添加事件：**接收消息 v2.0**（`im.message.receive_v1`）。
4. 创建版本并发布，使权限和事件订阅生效。
5. 在飞书中给机器人发送 `/whoami` 获取自己的 `open_id` 和 `chat_id`，将 `open_id` 填入 `inbound.allowedOpenIds`（为空时拒绝所有操作）。
6. 群聊中默认需要 @机器人 才会响应。

## 飞书命令

命令回复默认引用你的原始消息。可用命令：

```text
/help
/whoami
/status
/sessions [limit]
/use <会话引用>
/prompt <文本>
/prompt <会话引用> <文本>
/stop [<会话引用>]
/config [--project <项目引用> | --session <会话引用>]
/config get [--project ... | --session ...] <key>
/config describe <key>
/config set [--project ... | --session ...] <key> <value>
/config reset [--project ... | --session ...] <key>
```

- 配置作用域默认全局；`--project` 可填项目名称、完整 `projectID`、唯一前缀或完整目录；`--session` 可填完整 `sessionID` 或唯一片段。
- `/use` 按聊天保存当前目标会话；`/sessions` 显示最近会话和短引用。
- 设置 `/config set`、`/config reset` 需 `inbound.allowConfigChanges: true`。
- 自动读取 OpenCode 本地服务注册信息来查询项目和会话；仅允许 `inbound.allowedOpenIds` 中的用户操作。

## 配置

### 1. 凭据文件（不要放进仓库）

`~/.config/opencode/secrets/lark-opencode.json`，目录建议 `700`，文件权限 `600`：

```json
{
  "app_id": "cli_xxx",
  "app_secret": "xxx",
  "chat_id": "oc_xxx"
}
```

不要将凭据提交到 Git 或发送到聊天中。

### 2. 插件配置

`~/.config/opencode/lark-bridge.json`（示例见 `lark-bridge.example.json`）：

```json
{
  "configVersion": 1,
  "deviceName": "",
  "autoApprove": false,
  "notify": {
    "permission": false,
    "autoApproved": false,
    "completion": true,
    "failure": true
  },
  "lark": {
    "enabled": true,
    "apiBaseUrl": "https://open.feishu.cn",
    "credentialsFile": "~/.config/opencode/secrets/lark-opencode.json"
  },
  "inbound": {
    "enabled": false,
    "allowedOpenIds": [],
    "allowedChatIds": [],
    "allowConfigChanges": true
  },
  "projects": {},
  "sessions": {}
}
```

字段说明：

| 字段 | 默认 | 说明 |
|---|---|---|
| `configVersion` | `1` | 配置格式版本，缺少时按 `1` 处理 |
| `deviceName` | `""` | 可空；为空时通知前缀仅 `[opencode]`，不加设备名 |
| `autoApprove` | `false` | 自动批准 `permission.asked` |
| `notify.permission` | `false` | 未自动批准、等待人工处理的权限请求通知 |
| `notify.autoApproved` | `false` | 自动批准权限时的通知开关 |
| `notify.completion` | `true` | 任务完成通知 |
| `notify.failure` | `true` | 任务失败通知 |
| `lark.enabled` | `true` | 飞书通道开关 |
| `lark.apiBaseUrl` | `https://open.feishu.cn` | 国际版可改为 `https://open.larksuite.com` |
| `lark.credentialsFile` | 见上 | 凭据文件路径 |
| `inbound.*` | 见上 | 后续长连接消息控制预留配置 |

配置优先级：`全局 → 项目 → 会话`，按字段深度合并。
`projects` 以 OpenCode `projectID` 为 key，`sessions` 以 `sessionID` 为 key，均可通过 `--project` / `--session` 操作；这些覆盖配置位于同一个全局 `lark-bridge.json`，不会在项目目录生成文件。

## 通知格式

设备前缀：`[opencode]` 或 `[opencode@设备名]`。

任务完成：

```text
[opencode] 任务完成
会话：修复飞书通知
项目：OpenCodeLarkBridge
ID：ses_xxx
```

权限通知（`notify.autoApproved` 开启时）：

```text
[opencode@laptop] 已自动批准权限 · shell
会话：修复飞书通知
项目：OpenCodeLarkBridge
资源：uv run pytest
ID：ses_xxx
```

会话标题在第二行，项目在第三行，便于手机通知预览直接看到关键信息；`sessionID` 放在最后用于定位。

## 安全

- 仓库只包含代码和示例配置，不包含任何密钥。
- 凭据文件放在仓库外，`.gitignore` 已排除常见密钥和环境文件。
- 不通过配置或日志输出 `app_secret`、`tenant_access_token`。

## 开发

```bash
npm install
npm run build
npm test
```

## 许可证

[MIT](./LICENSE)

---

项目由 deepseek-v4.1-flash 完成开发。
