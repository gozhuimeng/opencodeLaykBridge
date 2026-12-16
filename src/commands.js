import { basename } from "node:path"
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
import { expandHome, normalizeDirectory, projectHash, shortProjectHash } from "./paths.js"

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

function projectDisplay(project) {
  const name = project?.name || basename(project?.directory || "") || "(未知项目)"
  const hashRef = project?.hash ? `#${shortProjectHash(project.hash)}` : ""
  return `${name}${hashRef ? ` (${hashRef})` : ""}`
}

function describeScope(scopeInfo) {
  if (scopeInfo.scope === "global") return "全局"
  if (scopeInfo.scope === "project") return `项目 ${projectDisplay(scopeInfo.project)}`
  return `会话 ${scopeInfo.session?.title || shortSessionID(scopeInfo.sessionID)} (${scopeInfo.sessionID})`
}

function commandErrorHeader(command, subcommand) {
  if (command === "config") {
    if (subcommand === "set" || subcommand === "reset") return "配置修改失败"
    if (subcommand === "describe") return "配置说明查询失败"
    if (subcommand === "help") return "配置帮助查询失败"
    if (subcommand === "get" || subcommand === "show") return "配置查询失败"
    if (subcommand === "move-project") return "项目配置迁移失败"
    return "命令执行失败"
  }
  if (command === "sessions" || command === "status") return "状态查询失败"
  if (command === "use" || command === "prompt" || command === "stop") return "会话操作失败"
  return "命令执行失败"
}

function formatDescribe(key) {
  const field = describeConfigField(key)
  const body = [`配置说明 · ${key}`, `作用：${field.description}`, `类型：${typeText(field)}`, `默认值：${formatValue(field.default)}`]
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
    const lower = token.value.toLowerCase()
    if (["get", "set", "describe", "reset", "move-project", "help"].includes(lower)) return lower
    return "show"
  }
  return "show"
}

function buildConfigHelp(config, rawPath, deviceName) {
  const keys = Object.keys(CONFIG_FIELDS)
  const path = String(rawPath || "").trim().replace(/^\.+|\.+$/g, "")
  const lower = path.toLowerCase()

  if (!lower) {
    const lines = []
    const groups = new Map()
    for (const key of keys) {
      const field = CONFIG_FIELDS[key]
      if (key.includes(".")) {
        const group = key.split(".")[0]
        if (!groups.has(group)) groups.set(group, [])
        groups.get(group).push(key.slice(group.length + 1))
      } else {
        lines.push(`${key}（${typeText(field)}，默认值：${formatValue(field.default)}）：${field.description}`)
      }
    }
    for (const [group, children] of groups.entries()) {
      lines.push(`${group}.*（${children.length} 项）：${children.join("、")}`)
    }
    lines.push("", "使用 /config get help <分组> 查看分组配置项", "使用 /config describe <完整键> 查看详细说明与示例")
    return reply(deviceName, "配置项帮助", lines)
  }

  const exact = keys.find((key) => key.toLowerCase() === lower)
  if (exact) return reply(deviceName, formatDescribe(exact).join("\n"))

  const groupPrefix = `${lower}.`
  let matches = keys.filter((key) => key.toLowerCase().startsWith(groupPrefix))
  if (matches.length === 0) {
    matches = keys.filter((key) => key.toLowerCase().startsWith(lower))
  }
  if (matches.length === 0) throw new CommandError(`未知配置分组或配置项：${path}`)

  const lines = []
  for (const key of matches) {
    const field = CONFIG_FIELDS[key]
    let current = ""
    if (config) {
      try {
        current = `，当前全局值：${formatValue(getConfigValueInfo(config, key).value)}`
      } catch {
        current = ""
      }
    }
    lines.push(`${key}：${field.description}`)
    lines.push(`  类型：${typeText(field)}，默认值：${formatValue(field.default)}${current}`)
  }
  lines.push("使用 /config describe <完整键> 查看详细说明与示例")
  return reply(deviceName, `配置项帮助 · ${path}`, lines)
}

function formatConfigValueResult(deviceName, info, scopeText) {
  const lines = [`${info.key} = ${formatValue(info.value)}`, `类型：${typeText(info.field)}`, `作用域：${scopeText}`]
  if (info.chain.length > 1) {
    lines.push(`来源：${SOURCE_LABELS[info.source] || info.source}`)
    const chain = info.chain
      .map((entry) => `${({ global: "全局", project: "项目", session: "会话" })[entry.scope]} ${formatValue(entry.value)}`)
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
    if (!project?.hash) throw new CommandError(`无法解析项目：${projectRef}`)
    return { scope: "project", projectHash: project.hash, project }
  }
  if (sessionRef !== undefined) {
    const session = await resolveSession(sessionRef)
    if (!session?.id) throw new CommandError(`无法解析会话：${sessionRef}`)
    let project = session.project
    if (!project?.hash) {
      const directory = project?.directory || session.projectDirectory || session.directory
      if (!directory) throw new CommandError(`无法确定会话项目目录：${sessionRef}`)
      project = await resolveProject(directory)
    }
    return { scope: "session", projectHash: project.hash, sessionID: session.id, session, project }
  }
  return { scope: "global" }
}

function effectiveScopeIDs(scopeInfo) {
  if (scopeInfo.scope === "global") return {}
  if (scopeInfo.scope === "project") return { projectHash: scopeInfo.projectHash }
  return { projectHash: scopeInfo.projectHash, sessionID: scopeInfo.sessionID }
}

function helpText() {
  return [
    "/config [--project <引用> | --session <引用>]",
    "/config get [--project <引用> | --session <引用>] <key>",
    "/config get help [配置分组]",
    "/config help [配置分组]",
    "/config describe <key>",
    "/config set [--project <引用> | --session <引用>] <key> <value>",
    "/config reset [--project <引用> | --session <引用>] <key>",
    "/config move-project <旧项目引用> <新目录>",
    "/whoami",
    "/status",
    "/sessions [limit]",
    "/use <会话引用>",
    "/prompt <文本>",
    "/prompt <会话引用> <文本>",
    "/stop [<会话引用>]",
    "",
    "项目引用：完整目录路径、目录 basename、或 hash 短引用（如 #a3f9c2d1，至少 4 位）。",
    "会话引用：完整 sessionID、唯一片段或 /sessions 显示的短引用。",
    "项目级配置以目录 hash 为键；重命名目录后用 /config move-project 仅迁移插件配置。",
  ].join("\n")
}

function projectLine(project) {
  return `项目：${projectDisplay(project)}`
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
  moveProject = async () => {
    throw new CommandError("项目迁移功能不可用")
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
        const projectCache = new Map()
        const lines = []
        for (const [index, session] of sessions.entries()) {
          const directory = session.projectDirectory || ""
          let project = undefined
          if (directory) {
            if (!projectCache.has(directory)) {
              projectCache.set(
                directory,
                await resolveProject(directory).catch(() => undefined),
              )
            }
            project = projectCache.get(directory)
          }
          const projectText = project ? projectDisplay(project) : session.projectName || "(未知项目)"
          lines.push(`${index + 1}. ${session.title || "(未命名会话)"} (${shortSessionID(session.id)}) [${session.status || "idle"}]`)
          lines.push(`   项目：${projectText}`)
        }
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
            targetLine = `当前会话：${session.title || "(未命名会话)"} (${session.id})\n${projectLine(session.project)}`
          } catch {
            targetLine = `当前会话：${targetID}（已不存在）`
          }
        }
        const statusLines = [
          ...(config.deviceName ? [`设备：${config.deviceName}`] : []),
          `autoApprove：${config.autoApprove}`,
          `notify.autoApproved：${config.notify.autoApproved}`,
          `inbound.enabled：${config.inbound.enabled}`,
          targetLine,
        ]
        return reply(config.deviceName, "当前状态", statusLines)
      }

      if (command === "use") {
        errorHeader = commandErrorHeader(command)
        if (args.length !== 1) throw new CommandError("用法：/use <会话引用>")
        const session = await resolveSession(args[0].value)
        targets.set(chatId, session.id)
        return reply(currentDeviceName, "已选择会话", [
          `会话：${session.title || "(未命名会话)"}`,
          projectLine(session.project),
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
          promptText = args
            .slice(1)
            .map((token) => token.value)
            .join(" ")
        } else if (targetID) {
          session = await resolveSession(targetID)
          promptText = args.map((token) => token.value).join(" ")
        } else if (args.length >= 2) {
          session = await resolveSession(first)
          promptText = args
            .slice(1)
            .map((token) => token.value)
            .join(" ")
        } else {
          throw new CommandError("未选择会话；请先使用 /use <会话引用>，或使用 /prompt <会话引用> <文本>")
        }
        if (!promptText.trim()) throw new CommandError("发送的文本不能为空")
        targets.set(chatId, session.id)
        await promptSession(session.id, promptText)
        return reply(currentDeviceName, "已发送指令", [
          `会话：${session.title || "(未命名会话)"}`,
          projectLine(session.project),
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
          projectLine(session.project),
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
      } else if (["get", "set", "describe", "reset", "move-project", "help"].includes(scopeParsed.positional[0].value.toLowerCase())) {
        subcommand = scopeParsed.positional[0].value.toLowerCase()
        scopeParsed.positional = scopeParsed.positional.slice(1)
      } else {
        subcommand = "show"
      }
      errorHeader = commandErrorHeader(command, subcommand)

      if (subcommand === "help" || (subcommand === "get" && scopeParsed.positional[0]?.value.toLowerCase() === "help")) {
        if (scopeParsed.projectRef !== undefined || scopeParsed.sessionRef !== undefined) {
          throw new CommandError("help 不接受 --project 或 --session")
        }
        const helpTokens = subcommand === "help" ? scopeParsed.positional : scopeParsed.positional.slice(1)
        return buildConfigHelp(initialConfig, helpTokens.map((token) => token.value).join("."), currentDeviceName)
      }

      if ((subcommand === "set" || subcommand === "reset") && !allowConfigChanges) {
        throw new CommandError("inbound.allowConfigChanges 已关闭，禁止通过飞书修改配置")
      }
      if (subcommand === "move-project" && !allowConfigChanges) {
        throw new CommandError("inbound.allowConfigChanges 已关闭，禁止通过飞书修改配置")
      }

      if (subcommand === "move-project") {
        if (scopeParsed.projectRef !== undefined || scopeParsed.sessionRef !== undefined) {
          throw new CommandError("move-project 不接受 --project 或 --session")
        }
        if (scopeParsed.positional.length < 2) {
          throw new CommandError("用法：/config move-project <旧项目引用> <新目录>")
        }
        const oldRef = scopeParsed.positional[0].value
        const newDirectoryRaw = scopeParsed.positional
          .slice(1)
          .map((token) => token.value)
          .join(" ")
        const oldProject = await resolveProject(oldRef)
        if (!oldProject?.hash || !oldProject?.directory) throw new CommandError(`无法解析旧项目：${oldRef}`)
        const newDirectory = normalizeDirectory(expandHome(newDirectoryRaw))
        const newHash = projectHash(newDirectory)
        const config = await readConfigFn(configPath)
        currentDeviceName = config.deviceName
        if (config.projects[newHash]) {
          throw new CommandError("目标目录已有项目级配置，未覆盖")
        }
        const moved = await moveProject(oldProject.hash, newDirectory)
        if (moved?.unchanged) {
          return reply(config.deviceName, "项目配置未变化", [
            `项目：${projectDisplay({ hash: moved.newHash, directory: moved.newDirectory, name: basename(moved.newDirectory) })}`,
          ])
        }
        let configChanged = false
        if (config.projects[oldProject.hash]) {
          config.projects[newHash] = config.projects[oldProject.hash]
          delete config.projects[oldProject.hash]
          configChanged = true
        }
        for (const session of Object.values(config.sessions || {})) {
          if (session && session.projectHash === oldProject.hash) {
            session.projectHash = newHash
            configChanged = true
          }
        }
        if (configChanged) await writeConfigFn(config, configPath)
        const historyCount = moved?.record?.history?.length || 0
        return reply(config.deviceName, "项目配置已迁移", [
          `旧项目：#${shortProjectHash(moved.oldHash)} ${moved.oldDirectory}`,
          `新项目：#${shortProjectHash(moved.newHash)} ${moved.newDirectory}`,
          config.projects[newHash] ? "项目级配置：已迁移" : "项目级配置：无（仅迁移登记记录）",
          `历史记录：已追加（共 ${historyCount} 条）`,
          "仅更新插件配置，未移动任何文件。",
        ])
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
          lines.push(`${info.key} = ${formatValue(info.value)}（来源：${SOURCE_LABELS[info.source] || info.source}）`)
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
          projectHash: scopeInfo.projectHash,
          session:
            scopeInfo.scope === "session"
              ? { id: scopeInfo.sessionID, projectHash: scopeInfo.projectHash, title: scopeInfo.session.title || "" }
              : undefined,
        })
        if (!result.changed) {
          return reply(config.deviceName, "配置未变化", [`作用域：${scopeText}`, `${key}: 已经是 ${formatValue(result.value)}`])
        }
        await writeConfigFn(config, configPath)
        return reply(config.deviceName, "配置已更新", [
          `作用域：${scopeText}`,
          `${key}: ${formatValue(result.oldValue)} → ${formatValue(result.value)}`,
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
          projectHash: scopeInfo.projectHash,
          sessionID: scopeInfo.sessionID,
        })
        if (!result.changed) {
          return reply(config.deviceName, "配置未变化", [`作用域：${scopeText}`, `${key}: ${formatValue(result.value)}`])
        }
        await writeConfigFn(config, configPath)
        return reply(config.deviceName, "配置已重置", [
          `作用域：${scopeText}`,
          `${key}: ${formatValue(result.oldValue)} → ${formatValue(result.value)}`,
        ])
      }
    } catch (error) {
      const message = error?.message || "unknown error"
      return reply(currentDeviceName, `${errorHeader}\n原因：${message}`)
    }
  }
}
