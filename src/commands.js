import {
  CONFIG_FIELDS,
  CONFIG_PATH,
  ConfigError,
  describeConfigField,
  formatValue,
  getAllConfigValueInfos,
  getConfigValueInfo,
  parseConfigValue,
  readConfig,
  resetConfigValue,
  setConfigValue,
  writeConfig,
} from "./config.js"
import { devicePrefix } from "./notifications.js"

export class CommandError extends Error {
  constructor(message) {
    super(message)
    this.name = "CommandError"
  }
}

const TYPE_LABELS = {
  boolean: "布尔值",
  string: "字符串",
  integer: "整数",
  "string[]": "字符串数组",
  enum: "枚举",
}

const SOURCE_LABELS = {
  global: "全局",
  project: "项目覆盖",
  session: "会话覆盖",
}

class Tokenizer {
  constructor(input) {
    this.input = input
    this.index = 0
  }

  next() {
    const { input } = this
    while (this.index < input.length && /\s/.test(input[this.index])) this.index += 1
    if (this.index >= input.length) return undefined
    let value = ""
    let quoted = false
    const start = this.index
    if (input[this.index] === '"' || input[this.index] === "'") {
      quoted = true
      const quote = input[this.index]
      this.index += 1
      while (this.index < input.length && input[this.index] !== quote) {
        if (input[this.index] === "\\" && this.index + 1 < input.length) {
          this.index += 1
          value += input[this.index]
        } else {
          value += input[this.index]
        }
        this.index += 1
      }
      if (this.index < input.length) this.index += 1
      // Attach remaining characters for partially quoted tokens.
      while (this.index < input.length && !/\s/.test(input[this.index])) {
        value += input[this.index]
        this.index += 1
      }
      return { value, quoted }
    }
    while (this.index < input.length && !/\s/.test(input[this.index])) {
      value += input[this.index]
      this.index += 1
    }
    return { value, quoted: false, start }
  }
}

export function tokenize(input) {
  const tokenizer = new Tokenizer(input)
  const tokens = []
  while (true) {
    const token = tokenizer.next()
    if (!token) break
    tokens.push(token)
  }
  return tokens
}

function shortID(id) {
  if (!id) return ""
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}

function shortSessionID(id) {
  if (!id) return ""
  return id.length > 12 ? `${id.slice(0, 12)}…` : id
}

function reply(deviceName, title, lines = []) {
  const first = `${devicePrefix(deviceName)} ${title}`
  return lines.length ? `${first}\n${lines.join("\n")}` : first
}

function typeText(field) {
  return TYPE_LABELS[field.type] || field.type
}

function describeScope(scopeInfo) {
  if (scopeInfo.scope === "global") return "全局"
  if (scopeInfo.scope === "project") {
    return `项目 ${scopeInfo.project?.name || shortID(scopeInfo.projectID)} (${shortID(scopeInfo.projectID)})`
  }
  return `会话 ${scopeInfo.session?.title || shortID(scopeInfo.sessionID)} (${scopeInfo.sessionID})`
}

function commandErrorHeader(command, subcommand) {
  if (command === "config") {
    if (subcommand === "set" || subcommand === "reset") return "配置修改失败"
    if (subcommand === "describe") return "配置说明查询失败"
    if (subcommand === "get" || subcommand === "show") return "配置查询失败"
    return "命令执行失败"
  }
  if (command === "sessions" || command === "status") return "状态查询失败"
  if (command === "use" || command === "prompt" || command === "stop") return "会话操作失败"
  return "命令执行失败"
}

function formatFieldValue(value) {
  return formatValue(value)
}

function formatDescribe(key) {
  const field = describeConfigField(key)
  const body = [`配置说明 · ${key}`, `作用：${field.description}`, `类型：${typeText(field)}`, `默认值：${formatFieldValue(field.default)}`]

  if (field.type === "boolean") {
    body.push("可选值：true / false / on / off / 1 / 0")
  } else if (field.type === "integer") {
    if (field.min !== undefined || field.max !== undefined) {
      body.push(`范围：${field.min ?? "-∞"} ~ ${field.max ?? "+∞"}${field.unit ? `（${field.unit}）` : ""}`)
    }
  } else if (field.type === "string[]") {
    body.push("格式：[] 清空，或使用逗号分隔多个值")
  } else if (field.type === "enum") {
    body.push(`可选值：${field.values.join(" / ")}`)
  }
  if (field.notes) body.push(`说明：${field.notes}`)
  body.push(`作用域：${field.scopes.map((scope) => ({ global: "全局", project: "项目", session: "会话" })[scope]).join(" / ")}`)
  if (Array.isArray(field.examples) && field.examples.length > 0) {
    body.push("示例：")
    for (const example of field.examples) body.push(`  ${example}`)
  }
  return body
}

function detectSubcommand(tokens) {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token.quoted && (token.value === "--project" || token.value === "--session")) {
      index += 1
      continue
    }
    if (token.value.toLowerCase() === "get" || token.value.toLowerCase() === "set" || token.value.toLowerCase() === "describe" || token.value.toLowerCase() === "reset") {
      return token.value.toLowerCase()
    }
    return "show"
  }
  return "show"
}

function formatConfigValueResult(deviceName, info, scopeText) {
  const lines = [`${info.key} = ${formatFieldValue(info.value)}`, `类型：${typeText(info.field)}`, `作用域：${scopeText}`]
  if (info.chain.length > 1) {
    lines.push(`来源：${SOURCE_LABELS[info.source] || info.source}`)
    const chain = info.chain
      .map((entry) => {
        const label = { global: "全局", project: "项目", session: "会话" }[entry.scope]
        return `${label} ${formatFieldValue(entry.value)}`
      })
      .join(" → ")
    lines.push(`继承链：${chain}`)
  } else {
    lines.push("来源：全局")
  }
  return reply(deviceName, "配置查询", lines)
}

function parseScope(tokens) {
  let projectRef
  let sessionRef
  const positional = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token.quoted && token.value === "--project") {
      if (projectRef !== undefined) throw new CommandError("--project 重复指定")
      if (index + 1 >= tokens.length) throw new CommandError("--project 缺少项目引用")
      projectRef = tokens[index + 1].value
      index += 1
    } else if (!token.quoted && token.value === "--session") {
      if (sessionRef !== undefined) throw new CommandError("--session 重复指定")
      if (index + 1 >= tokens.length) throw new CommandError("--session 缺少会话引用")
      sessionRef = tokens[index + 1].value
      index += 1
    } else {
      positional.push(token)
    }
  }
  if (projectRef !== undefined && sessionRef !== undefined) {
    throw new CommandError("--project 与 --session 不能同时使用")
  }
  return { projectRef, sessionRef, positional }
}

async function resolveScope({ projectRef, sessionRef }, resolveProject, resolveSession) {
  if (projectRef !== undefined) {
    const project = await resolveProject(projectRef)
    if (!project?.id) throw new CommandError(`无法解析项目：${projectRef}`)
    return { scope: "project", projectID: project.id, project }
  }
  if (sessionRef !== undefined) {
    const session = await resolveSession(sessionRef)
    if (!session?.id) throw new CommandError(`无法解析会话：${sessionRef}`)
    const projectID = session.projectID || session.project?.id || ""
    const project = session.project || (projectID ? { id: projectID, name: "", directory: "" } : undefined)
    return { scope: "session", projectID, sessionID: session.id, session, project }
  }
  return { scope: "global" }
}

function effectiveScopeIDs(scopeInfo) {
  if (scopeInfo.scope === "global") return {}
  if (scopeInfo.scope === "project") return { projectID: scopeInfo.projectID }
  return { projectID: scopeInfo.projectID, sessionID: scopeInfo.sessionID }
}

function helpText() {
  return [
    "/config [--project <引用> | --session <引用>]",
    "/config get [--project <引用> | --session <引用>] <key>",
    "/config describe <key>",
    "/config set [--project <引用> | --session <引用>] <key> <value>",
    "/config reset [--project <引用> | --session <引用>] <key>",
    "/whoami",
    "/status",
    "/sessions [limit]",
    "/use <会话引用>",
    "/prompt <文本>",
    "/prompt <会话引用> <文本>",
    "/stop [<会话引用>]",
    "",
    "作用域不写时为全局；--project 支持项目名、projectID、唯一 projectID 前缀或完整路径；--session 支持完整 sessionID 或唯一前缀/后缀。",
  ].join("\n")
}

export function createCommandHandler({
  configPath = CONFIG_PATH,
  readConfigFn = readConfig,
  writeConfigFn = writeConfig,
  resolveProject = async (ref) => {
    throw new CommandError(`未知项目：${ref}`)
  },
  resolveSession = async (ref) => {
    throw new CommandError(`未知会话：${ref}`)
  },
  listSessions = async () => {
    throw new CommandError("会话列表功能不可用")
  },
  promptSession = async () => {
    throw new CommandError("发送指令功能不可用")
  },
  interruptSession = async () => {
    throw new CommandError("中断会话功能不可用")
  },
} = {}) {
  const targets = new Map()

  return async function handleCommand(text, { chatId = "default", allowConfigChanges = true } = {}) {
    if (typeof text !== "string") return null
    const trimmed = text.trim()
    if (!trimmed.startsWith("/")) return null
    const tokenList = tokenize(trimmed.slice(1))
    if (tokenList.length === 0) return null

    const command = tokenList[0].value.toLowerCase()
    const args = tokenList.slice(1)
    let subcommand = null
    let errorHeader = "命令执行失败"
    let currentDeviceName = ""

    try {
      const initialConfig = await readConfigFn(configPath).catch(() => undefined)
      if (initialConfig?.deviceName) currentDeviceName = initialConfig.deviceName

      if (command === "help") {
        return reply(currentDeviceName, `命令帮助\n${helpText()}`)
      }

      if (command === "sessions") {
        errorHeader = commandErrorHeader(command)
        if (args.length > 1) throw new CommandError("用法：/sessions [limit]")
        let limit = 10
        if (args.length === 1) {
          if (!/^\d+$/.test(args[0].value)) throw new CommandError(`无效的会话数量：${args[0].value}`)
          limit = Number(args[0].value)
          if (limit < 1 || limit > 50) throw new CommandError("会话数量必须在 1-50 之间")
        }
        const sessions = await listSessions(limit)
        if (!sessions || sessions.length === 0) return reply(currentDeviceName, "最近会话\n暂无会话")
        const lines = []
        sessions.forEach((session, index) => {
          lines.push(
            `${index + 1}. ${session.title || "(未命名会话)"} (${shortSessionID(session.id)}) [${session.status || "idle"}]`,
          )
          lines.push(`   项目：${session.projectName || "(未知项目)"}`)
        })
        return reply(currentDeviceName, "最近会话", lines)
      }

      if (command === "status") {
        errorHeader = commandErrorHeader(command)
        if (args.length > 0) throw new CommandError("用法：/status")
        const config = await readConfigFn(configPath)
        currentDeviceName = config.deviceName
        const targetID = targets.get(chatId)
        let targetLine = "当前会话：未选择"
        if (targetID) {
          try {
            const session = await resolveSession(targetID)
            targetLine = `当前会话：${session.title || "(未命名会话)"} (${session.id})\n项目：${session.project?.name || ""}`
          } catch {
            targetLine = `当前会话：${targetID}（已不存在）`
          }
        }
        return reply(config.deviceName, "当前状态", [
          `设备：${config.deviceName || "未设置（单设备）"}`,
          `autoApprove：${config.autoApprove}`,
          `notify.autoApproved：${config.notify.autoApproved}`,
          `inbound.enabled：${config.inbound.enabled}`,
          targetLine,
        ])
      }

      if (command === "use") {
        errorHeader = commandErrorHeader(command)
        if (args.length !== 1) throw new CommandError("用法：/use <会话引用>")
        const session = await resolveSession(args[0].value)
        targets.set(chatId, session.id)
        return reply(currentDeviceName, "已选择会话", [
          `会话：${session.title || "(未命名会话)"}`,
          `项目：${session.project?.name || ""}`,
          `ID：${session.id}`,
        ])
      }

      if (command === "prompt") {
        errorHeader = commandErrorHeader(command)
        if (args.length === 0) throw new CommandError("用法：/prompt [<会话引用>] <文本>")
        const targetID = targets.get(chatId)
        let session
        let promptText
        const first = args[0].value
        const looksExplicit = first.startsWith("ses_")
        if (looksExplicit && args.length >= 2) {
          session = await resolveSession(first)
          promptText = args.slice(1).map((token) => token.value).join(" ")
        } else if (targetID) {
          session = await resolveSession(targetID)
          promptText = args.map((token) => token.value).join(" ")
        } else if (args.length >= 2) {
          session = await resolveSession(first)
          promptText = args.slice(1).map((token) => token.value).join(" ")
        } else {
          throw new CommandError("未选择会话；请先使用 /use <会话引用>，或使用 /prompt <会话引用> <文本>")
        }
        if (!promptText.trim()) throw new CommandError("发送的文本不能为空")
        targets.set(chatId, session.id)
        await promptSession(session.id, promptText)
        return reply(currentDeviceName, "已发送指令", [
          `会话：${session.title || "(未命名会话)"}`,
          `项目：${session.project?.name || ""}`,
          `ID：${session.id}`,
        ])
      }

      if (command === "stop") {
        errorHeader = commandErrorHeader(command)
        if (args.length > 1) throw new CommandError("用法：/stop [<会话引用>]")
        let session
        if (args.length === 1) {
          session = await resolveSession(args[0].value)
        } else {
          const targetID = targets.get(chatId)
          if (!targetID) throw new CommandError("未选择会话；请先使用 /use <会话引用>，或使用 /stop <会话引用>")
          session = await resolveSession(targetID)
        }
        await interruptSession(session.id)
        return reply(currentDeviceName, "已发送中断请求", [
          `会话：${session.title || "(未命名会话)"}`,
          `项目：${session.project?.name || ""}`,
          `ID：${session.id}`,
        ])
      }

      if (command !== "config") {
        return reply(currentDeviceName, `未知命令：/${command}\n发送 /help 查看帮助`)
      }

      errorHeader = commandErrorHeader(command, detectSubcommand(args))
      const scopeParsed = parseScope(args)

      if (scopeParsed.positional.length === 0) {
        subcommand = "show"
      } else if (["get", "set", "describe", "reset"].includes(scopeParsed.positional[0].value.toLowerCase())) {
        subcommand = scopeParsed.positional[0].value.toLowerCase()
        scopeParsed.positional = scopeParsed.positional.slice(1)
      } else {
        subcommand = "show"
      }
      errorHeader = commandErrorHeader(command, subcommand)

      if ((subcommand === "set" || subcommand === "reset") && !allowConfigChanges) {
        throw new CommandError("inbound.allowConfigChanges 已关闭，禁止通过飞书修改配置")
      }

      if (subcommand === "describe") {
        if (scopeParsed.projectRef !== undefined || scopeParsed.sessionRef !== undefined) {
          throw new CommandError("describe 不接受 --project 或 --session")
        }
        if (scopeParsed.positional.length !== 1) throw new CommandError("用法：/config describe <key>")
        const key = scopeParsed.positional[0].value
        return reply(currentDeviceName, formatDescribe(key).join("\n"))
      }

      const scopeInfo = await resolveScope(scopeParsed, resolveProject, resolveSession)
      const ids = effectiveScopeIDs(scopeInfo)
      const scopeText = describeScope(scopeInfo)

      if (subcommand === "show") {
        if (scopeParsed.positional.length > 0) throw new CommandError("用法：/config [--project ... | --session ...]")
        const config = await readConfigFn(configPath)
        const infos = getAllConfigValueInfos(config, ids)
        const lines = [`作用域：${scopeText}`]
        for (const info of infos) {
          lines.push(`${info.key} = ${formatFieldValue(info.value)}（来源：${SOURCE_LABELS[info.source] || info.source}）`)
        }
        return reply(config.deviceName, "当前配置", lines)
      }

      if (subcommand === "get") {
        if (scopeParsed.positional.length !== 1) {
          throw new CommandError("用法：/config get [--project ... | --session ...] <key>")
        }
        const key = scopeParsed.positional[0].value
        const config = await readConfigFn(configPath)
        const info = getConfigValueInfo(config, key, ids)
        return formatConfigValueResult(config.deviceName, info, scopeText)
      }

      if (subcommand === "set") {
        if (scopeParsed.positional.length < 2) {
          throw new CommandError("用法：/config set [--project ... | --session ...] <key> <value>")
        }
        const key = scopeParsed.positional[0].value
        const rawValue = scopeParsed.positional
          .slice(1)
          .map((token) => token.value)
          .join(" ")
        const config = await readConfigFn(configPath)
        currentDeviceName = config.deviceName
        const value = parseConfigValue(key, rawValue)
        const result = setConfigValue(config, {
          scope: scopeInfo.scope,
          key,
          value,
          project: scopeInfo.project,
          session: scopeInfo.session
            ? {
                id: scopeInfo.sessionID,
                projectID: scopeInfo.projectID,
                title: scopeInfo.session.title || "",
              }
            : undefined,
        })
        if (!result.changed) {
          return reply(config.deviceName, "配置未变化", [`作用域：${scopeText}`, `${key}: 已经是 ${formatFieldValue(result.value)}`])
        }
        await writeConfigFn(config, configPath)
        return reply(config.deviceName, "配置已更新", [
          `作用域：${scopeText}`,
          `${key}: ${formatFieldValue(result.oldValue)} → ${formatFieldValue(result.value)}`,
        ])
      }

      if (subcommand === "reset") {
        if (scopeParsed.positional.length !== 1) {
          throw new CommandError("用法：/config reset [--project ... | --session ...] <key>")
        }
        const key = scopeParsed.positional[0].value
        if (!Object.prototype.hasOwnProperty.call(CONFIG_FIELDS, key)) throw new ConfigError(`未知配置项：${key}`)
        const config = await readConfigFn(configPath)
        currentDeviceName = config.deviceName
        const result = resetConfigValue(config, {
          scope: scopeInfo.scope,
          key,
          projectID: scopeInfo.projectID,
          sessionID: scopeInfo.sessionID,
        })
        if (!result.changed) {
          return reply(config.deviceName, "配置未变化", [`作用域：${scopeText}`, `${key}: ${formatFieldValue(result.value)}`])
        }
        await writeConfigFn(config, configPath)
        return reply(config.deviceName, "配置已重置", [
          `作用域：${scopeText}`,
          `${key}: ${formatFieldValue(result.oldValue)} → ${formatFieldValue(result.value)}`,
        ])
      }
    } catch (error) {
      const message = error?.message || "unknown error"
      return reply(currentDeviceName, `${errorHeader}\n原因：${message}`)
    }
  }
}
