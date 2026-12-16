# OpenCodeLarkBridge

OpenCode 服务端插件：把任务通知和权限请求发送到飞书（Lark）应用机器人，支持自动审批、飞书命令和项目级/会话级配置覆盖。

## 功能

- 飞书应用机器人通知：任务完成、任务失败、任务中断、会话压缩开始/完成/失败、权限请求
- `autoApprove`：对 `permission.asked` 自动回复 `decision: "once"`（不绕过显式 `deny`，不保存持久化 allow 规则）
- `notify.autoApproved`：单独控制自动批准权限时的审计通知
- 压缩/中断通知独立开关：`notify.compactionStarted`、`notify.compactionEnded`、`notify.compactionFailed`、`notify.interrupted`
- `deviceName` 可空：为空或未配置时视为单设备，通知前缀为 `[opencode]`；配置后显示 `[opencode@设备名]`
- 飞书长连接入站命令：`/config`、`/sessions`、`/use`、`/prompt`、`/stop`、`/status`、`/whoami`
- 配置支持 **全局 / 项目 / 会话** 三级覆盖
- 项目以**规范化目录路径的 SHA-256 hash** 为键，不依赖 OpenCode `projectID`（`projectID` 在 `git init`、根提交变化、重复注册时会变化或重复）
- 独立项目登记表记录 hash ↔ 目录、名称及重命名/移动历史

## 文件位置

```text
~/.config/opencode/lark-bridge/config.json          # 插件配置
~/.local/share/opencode/lark-bridge/projects.json   # 项目 hash/目录/历史记录
~/.config/opencode/secrets/lark-opencode.json       # 飞书凭据
```

- 旧的 `~/.config/opencode/lark-bridge.json` 仍会在新配置不存在时兼容读取。
- 项目登记与历史位于 `XDG_DATA_HOME`（默认 `~/.local/share`）下的专用目录，不在 cache 中，避免被清理。

## 安装

本地开发时先安装依赖并构建打包产物（`dist/index.js`，包含飞书 SDK）：

```bash
npm install
npm run build
```

在 `~/.config/opencode/opencode.json` 中加载项目目录：

```json
{
  "plugins": [
    "/path/to/OpenCodeLarkBridge"
  ]
}
```

`dist/` 不提交到 Git；发布 npm 时 `prepack` 会自动执行构建。发布后也可以使用包名：

```json
{
  "plugins": ["opencode-lark-bridge"]
}
```

## 飞书应用准备

1. 在 [飞书开放平台](https://open.feishu.cn/app) 创建**企业自建应用**（个人免费租户即可）。
2. 添加应用能力：**机器人**。
3. 权限管理中申请：
   - `im:message:send_as_bot`（以应用身份发消息）
   - `im:chat:readonly`（获取机器人所在群列表，取得 `chat_id`）
   - 需要飞书命令控制时：`im:message.p2p_msg:readonly`（单聊消息）、`im:message.group_at_msg:readonly`（群内 @机器人 消息）
4. 创建版本并发布应用。
5. 将应用机器人添加到目标群（可以只有自己）。
6. 取得群的 `chat_id`（`oc_...`）：飞书客户端 7.60+ 可在群设置查看，或调用 `GET /open-apis/im/v1/chats`。

### 启用飞书入站命令（长连接）

1. 配置 `inbound.enabled: true` 并保持 OpenCode 运行。
2. 开发者后台 → **事件与回调** → **事件配置** → 订阅方式选择 **使用长连接接收事件** → 保存。
3. 添加事件：**接收消息 v2.0**（`im.message.receive_v1`）。
4. 创建版本并发布。
5. 在飞书给机器人发送 `/whoami`，将返回的 `open_id` 填入 `inbound.allowedOpenIds`。
6. 群聊中默认需要 @机器人 才会响应。

## 配置

### 1. 飞书凭据

`~/.config/opencode/secrets/lark-opencode.json`（目录 `700`，文件 `600`）：

```json
{
  "app_id": "cli_xxx",
  "app_secret": "xxx",
  "chat_id": "oc_xxx"
}
```

不要提交到 Git 或发送到聊天中。

### 2. 插件配置

`~/.config/opencode/lark-bridge/config.json`（示例见 `lark-bridge.example.json`）：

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

| 字段 | 默认 | 说明 |
|---|---|---|
| `configVersion` | `2` | 配置格式版本 |
| `deviceName` | `""` | 为空时不加设备名前缀 |
| `autoApprove` | `false` | 自动批准 `permission.asked` |
| `notify.permission` | `false` | 未自动批准、等待人工处理的权限请求通知 |
| `notify.autoApproved` | `false` | 自动批准权限时的通知开关 |
| `notify.completion` | `true` | 任务完成通知 |
| `notify.failure` | `true` | 任务失败通知 |
| `notify.compactionStarted` | `false` | 会话压缩开始通知（自动/手动） |
| `notify.compactionEnded` | `false` | 会话压缩完成通知（含模型、摘要、用量） |
| `notify.compactionFailed` | `true` | 会话压缩失败通知（含错误原因） |
| `notify.interrupted` | `false` | 任务中断通知（`/stop`、服务关闭、被新请求取代、长时间无活动） |
| `lark.enabled` | `true` | 飞书通道开关 |
| `lark.apiBaseUrl` | `https://open.feishu.cn` | 国际版可改为 `https://open.larksuite.com` |
| `lark.credentialsFile` | 见上 | 凭据文件路径 |
| `inbound.*` | 见上 | 飞书入站命令与白名单 |

### 3. 配置键大小写

配置键输入大小写不敏感，命令行和帮助查询都会归一化为原始驼峰命名：

```text
/config get NOTIFY.AUTOAPPROVED
/config set autoapprove true
/config describe DEVICENAME
```

内部配置、写回 JSON 和提示输出始终使用原始驼峰键名：

```text
notify.autoApproved
autoApprove
deviceName
```

布尔值同样大小写不敏感（`TRUE`、`On` 等）；字符串/路径等配置值保留原始大小写。

### 4. 项目 hash 与级别

项目键由目录路径计算：

```text
projectDirectory = realpath(项目目录)
projectHash      = SHA-256(projectDirectory)
短引用            = "#" + hash 前 8 位
```

- 配置 `projects` 直接以完整 hash 为 key；
- 项目登记表 `projects.json` 维护 hash ↔ 当前目录、名称、创建/更新时间、历史；
- 会话配置以 `sessionID` 为 key，元数据保存 `projectHash`；
- 同一目录即使出现多个 OpenCode `projectID` 也只有一个 hash；
- Git worktree 目录与主仓库目录是不同路径，因此各自是独立项目；
- 全局 → 项目 → 会话按配置项深度合并。

项目登记示例：

```json
{
  "schemaVersion": 1,
  "projects": {
    "a3f9c2d1...完整64位hash": {
      "directory": "/home/zephyr/Projects/Agent/AgentTool/OpenCodeLarkBridge",
      "name": "OpenCodeLarkBridge",
      "createdAt": "2026-12-17T01:20:00.000Z",
      "updatedAt": "2026-12-17T05:30:00.000Z",
      "history": []
    }
  }
}
```

## 飞书命令

所有命令响应默认引用原消息回复。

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
/config help [配置分组]
/config describe <key>
/config set [--project ... | --session ...] <key> <value>
/config reset [--project ... | --session ...] <key>
/config move-project <旧项目引用> <新目录>
```

配置项发现：

- `/config help`：列出顶层配置项与 `notify`、`lark`、`inbound` 分组；
- `/config help notify`：列出 `notify.*` 下所有配置项、类型、默认值、当前全局值；
- `/config help notify.auto`：按前缀匹配配置项；
- `/config help notify.autoApproved` 或 `/config describe notify.autoApproved`：查看单个配置项详细说明与示例；

项目引用支持：

- hash 短引用：`#a3f9c2d1`（至少 4 位十六进制，只查项目登记表）
- 完整目录路径或 `~` 路径
- 目录 basename（重名时需要改用路径或 hash）

会话引用支持完整 `sessionID`、唯一片段或 `/sessions` 显示的短引用。

### 重命名 / 移动项目目录

插件不执行文件操作。请先自行完成实际目录移动/重命名，然后：

```text
/config move-project #旧hash /新目录
```

命令只修改：

- `config.json`：把旧 hash 的项目级 overrides 迁到新 hash，更新 sessions 的 `projectHash`
- `projects.json`：把旧 hash 条目移到新 hash，追加 `history` 记录（旧/新 hash、旧/新目录、旧/新名称、变更时间），删除旧条目

不会移动任何文件，不修改 OpenCode 数据库，不修改 Git 配置。目标目录已有项目记录或项目级配置时会拒绝覆盖。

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

会话压缩（`notify.compactionEnded` 开启时）：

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

- 压缩方式为 `自动` 或 `手动`；摘要过长会截断，换行会合并为空格。
- 压缩失败通知标题为 `会话压缩失败 · 自动/手动`，并显示 `错误：...`。
- 压缩开始通知标题为 `会话压缩开始 · 自动/手动`。

任务中断（`notify.interrupted` 开启时）：

```text
[opencode@laptop] 任务中断 · 用户
会话：修复飞书通知
项目：OpenCodeLarkBridge
ID：ses_xxx
```

中断原因对应：`user` → 用户、`shutdown` → 服务关闭、`superseded` → 被新请求取代、`inactivity` → 长时间无活动。

会话标题在第二行，项目在第三行，`sessionID` 放在最后。

## 开发

```bash
npm install
npm run build
npm test
```

## 安全

- 仓库只包含代码和示例配置，不包含任何密钥。
- 凭据文件位于仓库外，`.gitignore` 已排除常见密钥和环境文件。
- 不通过配置或日志输出 `app_secret`、`tenant_access_token`。

## 许可证

[MIT](./LICENSE)

---

项目由 deepseek-v4.1-flash 完成开发。
