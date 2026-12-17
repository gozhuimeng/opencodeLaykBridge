# OpenCodeLarkBridge

OpenCode 服务端插件：将 OpenCode 的任务、压缩与权限事件推送到飞书（Lark）应用机器人，并支持在飞书中远程查看状态、管理会话和调整配置。

## 功能

- **任务与事件通知**：任务完成、任务失败、任务中断以及会话压缩开始/完成/失败时，向飞书发送通知。
- **权限请求处理**：收到权限请求时可按配置自动批准（等同于“本次允许”；配置中显示使用 `deny` 的拒绝项会保持拒绝），并可按需发送通知。
- **飞书远程控制**：在飞书单聊或群聊中查看状态、列出会话、选择当前会话、发送指令、中断任务，以及查看和修改配置；群聊中默认需要 @机器人。
- **灵活配置**：支持全局、项目和会话级配置覆盖，可为不同项目或会话单独调整通知、自动审批和设备标识等选项。
- **多设备区分**：可为不同 OpenCode 实例设置设备名，在通知前缀中区分来源设备。
- **卡片消息**：消息默认以飞书交互卡片展示，较长内容会自动折叠并可点击展开；可通过配置切换为普通文本消息。

## 快速开始

环境要求：OpenCode `>=2.0.20 <3.0.0`，Node.js `>=20`。

按以下顺序完成飞书应用准备和插件配置。

### 1. 准备飞书应用

1. 在 [飞书开放平台](https://open.feishu.cn/app) 创建**企业自建应用**（个人免费租户即可）。
2. 在应用能力中添加 **机器人**。
3. 在 **权限管理** 中申请：
   - 基础通知：`im:message:send_as_bot`（以应用身份发消息）、`im:chat:readonly`（获取群列表并取得 `chat_id`）
   - 飞书命令（可选）：`im:message.p2p_msg:readonly`（接收单聊消息）、`im:message.group_at_msg:readonly`（接收群内 @机器人 消息）
4. 在 **应用发布 → 版本管理与发布** 中创建版本并发布，确认你的账号位于应用**可用范围**内，否则机器人无法向你发送消息。
5. 将机器人添加到接收通知的群聊（可以只有你自己），取得群 `chat_id`（`oc_...`）：飞书客户端 7.60+ 可在群设置查看，或调用 `GET /open-apis/im/v1/chats`。
6. 可选：启用飞书远程控制时，在开发者后台进入 **事件与回调 → 事件配置**，订阅方式选择 **使用长连接接收事件**，保存后添加事件 **接收消息 v2.0**（`im.message.receive_v1`），再创建版本并发布。

### 2. 安装插件

在 `~/.config/opencode/opencode.json` 的 `plugins` 中加入插件包名：

```json
{
  "plugins": ["@zephyr.m/opencode-lark-bridge@latest"]
}
```

使用 `@latest` 可跟随最新版本并自动更新；也可以固定版本，例如 `@0.2.0`。

### 3. 配置飞书凭据

创建 `~/.config/opencode/secrets/lark-opencode.json`：

```json
{
  "app_id": "cli_xxx",
  "app_secret": "xxx",
  "chat_id": "oc_xxx"
}
```

`app_id` 和 `app_secret` 分别是应用的个人身份及密钥，要注意避免泄漏。

### 4. 配置插件

创建 `~/.config/opencode/lark-bridge/config.json`（完整示例见 [`lark-bridge.example.json`](./lark-bridge.example.json)）：

```json
{
  "configVersion": 2,
  "deviceName": "",
  "autoApprove": false,
  "notify": {
    "permission": false,
    "autoApproved": false,
    "completion": true,
    "failure": true,
    "compactionStarted": false,
    "compactionEnded": false,
    "compactionFailed": true,
    "interrupted": false
  },
  "lark": {
    "enabled": true,
    "useCard": true,
    "cardPreviewLines": 4,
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

启用飞书命令时，将 `inbound.enabled` 设为 `true`，并在飞书向机器人发送 `/whoami` 获取你的 `open_id`，填入 `inbound.allowedOpenIds`。配置完成后重启或重新加载 OpenCode 插件即可生效。

## 配置参考

### 配置项

| 字段 | 默认值 | 说明 |
|---|---|---|
| `configVersion` | `2` | 配置格式版本 |
| `deviceName` | `""` | 设备名称；为空时通知前缀为 `[opencode]`，配置后为 `[opencode@设备名]` |
| `autoApprove` | `false` | 自动批准权限请求（仅本次） |
| `notify.permission` | `false` | 未自动批准、等待人工处理的权限请求通知 |
| `notify.autoApproved` | `false` | 自动批准权限时的通知 |
| `notify.completion` | `true` | 任务完成通知 |
| `notify.failure` | `true` | 任务失败通知 |
| `notify.compactionStarted` | `false` | 会话压缩开始通知（自动/手动） |
| `notify.compactionEnded` | `false` | 会话压缩完成通知（含模型、摘要、用量等） |
| `notify.compactionFailed` | `true` | 会话压缩失败通知 |
| `notify.interrupted` | `false` | 任务中断通知 |
| `lark.enabled` | `true` | 飞书出站通知总开关 |
| `lark.useCard` | `true` | 是否以飞书交互卡片发送通知和命令回复；关闭后使用普通文本消息 |
| `lark.cardPreviewLines` | `4` | 卡片消息直接显示的正文预览行数（1-20），超出部分折叠 |
| `lark.apiBaseUrl` | `https://open.feishu.cn` | 飞书 API 地址；国际版 Lark 使用 `https://open.larksuite.com` |
| `lark.credentialsFile` | `~/.config/opencode/secrets/lark-opencode.json` | 飞书凭据文件路径 |
| `inbound.enabled` | `false` | 是否启用飞书长连接接收消息并执行远程命令 |
| `inbound.allowedOpenIds` | `[]` | 允许操作的用户 `open_id`；为空时拒绝所有命令（`/whoami` 可用于获取身份） |
| `inbound.allowedChatIds` | `[]` | 允许操作的聊天 `chat_id`；为空时不限制聊天 |
| `inbound.allowConfigChanges` | `true` | 是否允许通过飞书修改配置 |

### 配置作用域

配置按以下优先级生效：**全局 → 项目 → 会话**。未配置的项自动继承上一级。

- 不指定作用域时操作全局配置；
- 命令中使用 `--project <项目引用>` 操作项目级配置；
- 命令中使用 `--session <会话引用>` 操作会话级配置。

`/config set` 写入指定作用域的覆盖值；`/config reset` 对全局恢复默认值，对项目或会话删除对应覆盖并回退到上一级。

配置键输入大小写不敏感，例如 `NOTIFY.AUTOAPPROVED`、`notify.autoapproved` 都会归一化为 `notify.autoApproved`，内部存储、写回文件和命令输出始终使用标准驼峰键名；布尔值支持 `true/false/on/off/1/0` 等写法。

### 项目目录与配置迁移

项目级配置按项目目录区分，同一目录始终对应同一个项目；Git worktree 与主仓库目录会被视为不同项目。每个项目会生成一个短 ID，在命令中写作 `#a3f9c2d1`。

如果移动或重命名了项目目录，请先自行完成目录移动，再执行：

```text
/config move-project #旧项目短ID /新目录
```

该命令只更新插件配置和项目登记记录，并追加迁移历史，不会移动文件、修改 OpenCode 数据或 Git 配置。目标目录已有项目记录或项目级配置时不会覆盖。

## 飞书命令

命令响应默认引用原消息回复；引用回复失败时会降级为向原聊天发送普通消息。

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
/config help [配置分组或前缀]
/config describe <key>
/config set [--project ... | --session ...] <key> <value>
/config reset [--project ... | --session ...] <key>
/config move-project <旧项目引用> <新目录>
```

配置查询与帮助：

- `/config help` 列出顶层配置项及 `notify`、`lark`、`inbound` 分组；
- `/config help notify` 列出该分组下所有配置项、类型、默认值和当前全局值；
- `/config help notify.auto` 按前缀匹配配置项；
- `/config help <完整键>` 或 `/config describe <完整键>` 查看单项详细说明与示例。

常用示例：

```text
/config
/config --project #a3f9c2d1
/config get notify.completion
/config get --session ses_xxx notify.completion
/config set --project #a3f9c2d1 autoApprove true
/config set --session ses_xxx notify.interrupted true
/config reset --session ses_xxx notify.interrupted
```

项目引用支持：

- 项目短 ID：`#a3f9c2d1`（至少 4 位十六进制）；
- 8-64 位完整 hash 前缀（可省略 `#`）；
- 完整目录路径或 `~` 路径；
- 项目登记名称或目录名（重名时请改用路径或短 ID）；
- 兼容通过 OpenCode API 解析的原有项目引用。

会话引用支持完整 `sessionID`、唯一片段，或 `/sessions` 中显示的短引用。

## 通知格式

通知前缀：`deviceName` 未配置时显示 `[opencode]`，配置后显示 `[opencode@设备名]`。通知仅在 `lark.enabled: true` 时发送；过长内容会截断（最多 800 字符）。

### 卡片消息与普通文本

默认启用卡片消息（`lark.useCard: true`）：

- 消息第一行作为卡片标题，其余内容以 Markdown 显示；
- 正文默认直接显示前 4 行（可通过 `lark.cardPreviewLines` 设置为 1-20 行），超出部分放入默认收起的折叠面板，标题显示剩余行数，点击可展开；内容不会删除；
- 关闭 `lark.useCard`（`/config set lark.useCard false`）后，通知和命令回复改为普通文本消息。

以下为通知内容的文本格式；卡片模式使用相同的标题、会话、项目和详细内容。

任务完成：

```text
[opencode] 任务完成
会话：修复飞书通知
项目：OpenCodeLarkBridge
ID：ses_xxx
```

任务失败：

```text
[opencode@laptop] 任务失败
会话：修复飞书通知
项目：OpenCodeLarkBridge
错误：Account authentication is unavailable
ID：ses_xxx
```

自动批准权限时：

```text
[opencode@laptop] 已自动批准权限 · shell
会话：修复飞书通知
项目：OpenCodeLarkBridge
资源：uv run pytest
ID：ses_xxx
```

等待人工处理权限时：

```text
[opencode@laptop] 需要权限 · edit
会话：修复飞书通知
项目：OpenCodeLarkBridge
资源：/home/user/README.md
ID：ses_xxx
```

- 自动批准权限的审计通知由 `notify.autoApproved` 控制；
- 等待人工处理的权限请求通知由 `notify.permission` 控制。

会话压缩与任务中断：

```text
[opencode@laptop] 会话压缩完成 · 自动
会话：修复飞书通知
项目：OpenCodeLarkBridge
模型：anthropic/claude-sonnet-4
摘要：压缩后的会话摘要…
用量：输入 1200 / 输出 300
费用：$0.0123
ID：ses_xxx
```

```text
[opencode@laptop] 任务中断 · 用户
会话：修复飞书通知
项目：OpenCodeLarkBridge
ID：ses_xxx
```

- 压缩方式显示为 `自动` 或 `手动`；缺失的模型、用量、费用字段不会显示；摘要会合并换行并截断。
- 压缩开始和失败通知的标题分别为 `会话压缩开始 · 自动/手动`、`会话压缩失败 · 自动/手动`。
- 中断原因对应：`user` → 用户、`shutdown` → 服务关闭、`superseded` → 被新请求取代、`inactivity` → 长时间无活动。
- 子会话的任务、压缩和中断事件不会发送通知。

## 文件位置

| 文件 | 用途 |
|---|---|
| `~/.config/opencode/lark-bridge/config.json` | 插件配置 |
| `~/.local/share/opencode/lark-bridge/projects.json` | 项目登记与迁移历史（自动维护） |
| `~/.config/opencode/secrets/lark-opencode.json` | 飞书应用凭据 |

旧版 `~/.config/opencode/lark-bridge.json` 在新版配置不存在时仍会兼容读取。

## 开发

```bash
npm install
npm run build
npm test
```

本地源码调试时，将项目目录路径填入 `~/.config/opencode/opencode.json` 的 `plugins` 数组即可。

## 安全

- 凭据文件位于仓库之外；`app_id` 和 `app_secret` 要注意避免泄漏，不要提交到 Git、写入日志或发送到聊天中。
- 插件不会通过配置命令或通知消息输出 `app_secret`、`tenant_access_token`。
- 飞书入站命令默认受 `inbound.allowedOpenIds` 与 `inbound.allowedChatIds` 限制。

## 许可证

[MIT](./LICENSE)

---

项目由 deepseek-v4.1-flash 完成开发。
