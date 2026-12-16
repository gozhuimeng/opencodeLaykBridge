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

本地开发时在 `~/.config/opencode/opencode.json` 中加载本目录：

```json
{
  "plugins": [
    "/path/to/OpenCodeLarkBridge"
  ]
}
```

后续发布 npm 后可改为包名：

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
4. 创建版本并发布应用。
5. 在飞书群（可以只有自己）设置 → 群机器人 → 添加应用机器人。
6. 取得群的 `chat_id`（`oc_...`）：
   - 飞书客户端 7.60+：群设置页面查看群 ID；
   - 或调用 `GET /open-apis/im/v1/chats`。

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
npm test
```

## 许可证

[MIT](./LICENSE)

---

项目由 deepseek-v4.1-flash 完成开发。
