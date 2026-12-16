import { readFile, writeFile, rename, mkdir } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join } from "node:path"

export const CONFIG_ROOT = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
export const CONFIG_PATH = join(CONFIG_ROOT, "lark-bridge.json")

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = "ConfigError"
  }
}

const clone = (value) => structuredClone(value)

const DEFAULT_NOTIFY = {
  permission: false,
  autoApproved: false,
  completion: true,
  failure: true,
}

const DEFAULT_LARK = {
  enabled: true,
  apiBaseUrl: "https://open.feishu.cn",
  credentialsFile: "~/.config/opencode/secrets/lark-opencode.json",
}

const DEFAULT_INBOUND = {
  enabled: false,
  allowedOpenIds: [],
  allowedChatIds: [],
  allowConfigChanges: true,
}

export const DEFAULT_CONFIG = {
  configVersion: 1,
  deviceName: "",
  autoApprove: false,
  notify: { ...DEFAULT_NOTIFY },
  lark: { ...DEFAULT_LARK },
  inbound: { ...DEFAULT_INBOUND },
  projects: {},
  sessions: {},
}

const ALL_SCOPES = ["global", "project", "session"]

export const CONFIG_FIELDS = {
  deviceName: {
    type: "string",
    default: "",
    description: "多设备场景下用于标识设备；为空或未配置时不附加设备名，通知前缀仅显示 [opencode]。",
    examples: ['/config set deviceName laptop', '/config set deviceName ""'],
    notes: "最长 64 个字符，不能包含换行或控制字符",
    scopes: ALL_SCOPES,
  },
  autoApprove: {
    type: "boolean",
    default: false,
    description: "是否自动批准 permission.asked 权限请求（回复 decision=once，不保存持久化规则）。",
    examples: ["/config set autoApprove true", "/config set autoApprove false"],
    scopes: ALL_SCOPES,
  },
  "notify.permission": {
    type: "boolean",
    default: false,
    description: "权限请求未被自动批准（需要人工处理）时，是否发送飞书通知。",
    examples: ["/config set notify.permission true"],
    scopes: ALL_SCOPES,
  },
  "notify.autoApproved": {
    type: "boolean",
    default: false,
    description: "自动批准权限请求时，是否发送飞书审计通知；适合需要观察自动操作时开启。",
    examples: ["/config set notify.autoApproved true"],
    scopes: ALL_SCOPES,
  },
  "notify.completion": {
    type: "boolean",
    default: true,
    description: "会话任务成功完成时是否发送飞书通知。",
    examples: ["/config set notify.completion false"],
    scopes: ALL_SCOPES,
  },
  "notify.failure": {
    type: "boolean",
    default: true,
    description: "会话任务失败时是否发送飞书通知。",
    examples: ["/config set notify.failure false"],
    scopes: ALL_SCOPES,
  },
  "lark.enabled": {
    type: "boolean",
    default: true,
    description: "是否启用飞书出站通知。",
    examples: ["/config set lark.enabled false"],
    scopes: ALL_SCOPES,
  },
  "lark.apiBaseUrl": {
    type: "string",
    default: "https://open.feishu.cn",
    description: "飞书/Lark 开放平台 API 地址；国际版 Lark 使用 https://open.larksuite.com。",
    examples: [
      "/config set lark.apiBaseUrl https://open.feishu.cn",
      "/config set lark.apiBaseUrl https://open.larksuite.com",
    ],
    notes: "必须是 http(s) URL，且不要带末尾斜杠",
    scopes: ALL_SCOPES,
  },
  "lark.credentialsFile": {
    type: "string",
    default: "~/.config/opencode/secrets/lark-opencode.json",
    description: "飞书应用凭据文件路径；文件应包含 app_id、app_secret、chat_id。",
    examples: ["/config set lark.credentialsFile ~/.config/opencode/secrets/lark-opencode.json"],
    notes: "只保存路径，不包含凭据内容",
    scopes: ALL_SCOPES,
  },
  "inbound.enabled": {
    type: "boolean",
    default: false,
    description: "是否启用飞书长连接接收消息/卡片回调（后续功能）。",
    examples: ["/config set inbound.enabled true"],
    scopes: ALL_SCOPES,
  },
  "inbound.allowedOpenIds": {
    type: "string[]",
    default: [],
    description: "允许通过飞书操作 OpenCode 的用户 open_id 列表；为空时拒绝所有操作。",
    examples: [
      "/config set inbound.allowedOpenIds ou_xxx,ou_yyy",
      "/config set inbound.allowedOpenIds []",
    ],
    notes: "输入 [] 清空，或使用逗号分隔多个 open_id",
    scopes: ALL_SCOPES,
  },
  "inbound.allowedChatIds": {
    type: "string[]",
    default: [],
    description: "允许操作的飞书聊天 chat_id 列表；为空时不限制聊天（仍受 allowedOpenIds 限制）。",
    examples: ["/config set inbound.allowedChatIds oc_xxx"],
    notes: "输入 [] 清空，或使用逗号分隔多个 chat_id",
    scopes: ALL_SCOPES,
  },
  "inbound.allowConfigChanges": {
    type: "boolean",
    default: true,
    description: "是否允许通过飞书 /config set 和 /config reset 修改配置。",
    examples: ["/config set inbound.allowConfigChanges false"],
    scopes: ALL_SCOPES,
  },
}

export function createDefaultConfig() {
  return clone(DEFAULT_CONFIG)
}

export function expandHome(path) {
  if (path === "~") return homedir()
  if (path.startsWith("~/")) return join(homedir(), path.slice(2))
  return path
}

export function resolveConfigPath(path, configRoot = CONFIG_ROOT) {
  const expanded = expandHome(path)
  return isAbsolute(expanded) ? expanded : join(configRoot, expanded)
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function normalizeBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback
}

function normalizeString(value, fallback) {
  return typeof value === "string" ? value : fallback
}

function normalizeStringArray(value, fallback) {
  if (!Array.isArray(value)) return clone(fallback)
  return value.filter((item) => typeof item === "string").map((item) => item.trim()).filter(Boolean)
}

function normalizeOverrideObject(raw) {
  if (!isObject(raw)) return {}
  return clone(raw)
}

export function normalizeConfig(raw) {
  const input = isObject(raw) ? raw : {}
  const config = createDefaultConfig()

  config.configVersion = Number.isInteger(input.configVersion) && input.configVersion > 0 ? input.configVersion : 1
  config.deviceName = normalizeString(input.deviceName, config.deviceName).trim()
  config.autoApprove = normalizeBoolean(input.autoApprove, config.autoApprove)

  const notifyInput = isObject(input.notify) ? input.notify : {}
  const legacyNotify = {
    permission: input.permission,
    completion: input.completion,
    failure: input.failure,
  }
  config.notify.permission = normalizeBoolean(notifyInput.permission, normalizeBoolean(legacyNotify.permission, config.notify.permission))
  config.notify.autoApproved = normalizeBoolean(notifyInput.autoApproved, config.notify.autoApproved)
  config.notify.completion = normalizeBoolean(notifyInput.completion, normalizeBoolean(legacyNotify.completion, config.notify.completion))
  config.notify.failure = normalizeBoolean(notifyInput.failure, normalizeBoolean(legacyNotify.failure, config.notify.failure))

  const larkInput = isObject(input.lark) ? input.lark : {}
  config.lark.enabled = normalizeBoolean(larkInput.enabled, config.lark.enabled)
  config.lark.apiBaseUrl = normalizeString(larkInput.apiBaseUrl, config.lark.apiBaseUrl).replace(/\/+$/, "")
  config.lark.credentialsFile = normalizeString(larkInput.credentialsFile, config.lark.credentialsFile)

  const inboundInput = isObject(input.inbound) ? input.inbound : {}
  config.inbound.enabled = normalizeBoolean(inboundInput.enabled, config.inbound.enabled)
  config.inbound.allowedOpenIds = normalizeStringArray(inboundInput.allowedOpenIds, config.inbound.allowedOpenIds)
  config.inbound.allowedChatIds = normalizeStringArray(inboundInput.allowedChatIds, config.inbound.allowedChatIds)
  config.inbound.allowConfigChanges = normalizeBoolean(inboundInput.allowConfigChanges, config.inbound.allowConfigChanges)

  if (isObject(input.projects)) {
    for (const [projectID, entry] of Object.entries(input.projects)) {
      if (!isObject(entry)) continue
      config.projects[projectID] = {
        name: typeof entry.name === "string" ? entry.name : "",
        directory: typeof entry.directory === "string" ? entry.directory : "",
        overrides: normalizeOverrideObject(entry.overrides),
      }
    }
  }

  if (isObject(input.sessions)) {
    for (const [sessionID, entry] of Object.entries(input.sessions)) {
      if (!isObject(entry)) continue
      config.sessions[sessionID] = {
        projectID: typeof entry.projectID === "string" ? entry.projectID : "",
        title: typeof entry.title === "string" ? entry.title : "",
        overrides: normalizeOverrideObject(entry.overrides),
      }
    }
  }

  return config
}

export async function readConfig(configPath = CONFIG_PATH) {
  try {
    const text = await readFile(configPath, "utf8")
    const parsed = JSON.parse(text)
    return normalizeConfig(parsed)
  } catch (error) {
    if (error?.code === "ENOENT") return createDefaultConfig()
    throw new ConfigError(`无法读取配置文件 ${configPath}: ${error?.message || "unknown error"}`)
  }
}

function toOrderedConfig(config) {
  return {
    configVersion: config.configVersion,
    deviceName: config.deviceName,
    autoApprove: config.autoApprove,
    notify: { ...config.notify },
    lark: { ...config.lark },
    inbound: {
      enabled: config.inbound.enabled,
      allowedOpenIds: [...config.inbound.allowedOpenIds],
      allowedChatIds: [...config.inbound.allowedChatIds],
      allowConfigChanges: config.inbound.allowConfigChanges,
    },
    projects: clone(config.projects),
    sessions: clone(config.sessions),
  }
}

export async function writeConfig(config, configPath = CONFIG_PATH) {
  const normalized = normalizeConfig(config)
  const ordered = toOrderedConfig(normalized)
  const directory = dirname(configPath)
  await mkdir(directory, { recursive: true })
  const tempPath = join(directory, `.lark-bridge.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`)
  try {
    await writeFile(tempPath, `${JSON.stringify(ordered, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    await rename(tempPath, configPath)
  } catch (error) {
    throw new ConfigError(`无法写入配置文件 ${configPath}: ${error?.message || "unknown error"}`)
  }
}

function getPath(object, path) {
  const parts = path.split(".")
  let current = object
  for (const part of parts) {
    if (!isObject(current) || !Object.prototype.hasOwnProperty.call(current, part)) return undefined
    current = current[part]
  }
  return current
}

function hasPath(object, path) {
  const parts = path.split(".")
  let current = object
  for (const part of parts) {
    if (!isObject(current) || !Object.prototype.hasOwnProperty.call(current, part)) return false
    current = current[part]
  }
  return true
}

function setPath(object, path, value) {
  const parts = path.split(".")
  let current = object
  for (let index = 0; index < parts.length - 1; index += 1) {
    const part = parts[index]
    if (!isObject(current[part])) current[part] = {}
    current = current[part]
  }
  current[parts[parts.length - 1]] = clone(value)
}

function deletePath(object, path) {
  const parts = path.split(".")
  const removeAt = (current, index) => {
    if (!isObject(current)) return false
    const part = parts[index]
    if (!Object.prototype.hasOwnProperty.call(current, part)) return false
    if (index === parts.length - 1) {
      delete current[part]
      return true
    }
    const removed = removeAt(current[part], index + 1)
    if (removed && isObject(current[part]) && Object.keys(current[part]).length === 0) {
      delete current[part]
    }
    return removed
  }
  return removeAt(object, 0)
}

function isPlainObject(value) {
  return isObject(value)
}

function mergeDeep(base, override) {
  if (!isPlainObject(override)) return base
  const result = isPlainObject(base) ? clone(base) : {}
  for (const [key, value] of Object.entries(override)) {
    if (isPlainObject(value) && isPlainObject(result[key])) {
      result[key] = mergeDeep(result[key], value)
    } else {
      result[key] = clone(value)
    }
  }
  return result
}

function baseConfigPart(config) {
  return {
    configVersion: config.configVersion,
    deviceName: config.deviceName,
    autoApprove: config.autoApprove,
    notify: clone(config.notify),
    lark: clone(config.lark),
    inbound: clone(config.inbound),
  }
}

export function getProjectOverrides(config, projectID) {
  return projectID ? config.projects?.[projectID]?.overrides : undefined
}

export function getSessionOverrides(config, sessionID) {
  return sessionID ? config.sessions?.[sessionID]?.overrides : undefined
}

export function getEffectiveConfig(config, { projectID, sessionID } = {}) {
  let effective = baseConfigPart(config)
  const projectOverrides = getProjectOverrides(config, projectID)
  if (projectOverrides) effective = mergeDeep(effective, projectOverrides)
  const sessionOverrides = getSessionOverrides(config, sessionID)
  if (sessionOverrides) effective = mergeDeep(effective, sessionOverrides)
  return effective
}

export function getConfigValueInfo(config, key, { projectID, sessionID } = {}) {
  if (!Object.prototype.hasOwnProperty.call(CONFIG_FIELDS, key)) {
    throw new ConfigError(`未知配置项：${key}`)
  }
  const field = CONFIG_FIELDS[key]
  const globalValue = getPath(baseConfigPart(config), key)
  const chain = [{ scope: "global", value: getPath(baseConfigPart(config), key), overridden: true }]
  let value = globalValue
  let source = "global"

  if (projectID) {
    const projectOverrides = getProjectOverrides(config, projectID)
    const projectHas = hasPath(projectOverrides, key)
    if (projectHas) {
      value = getPath(projectOverrides, key)
      source = "project"
    }
    chain.push({ scope: "project", value, overridden: projectHas })
  }

  if (sessionID) {
    const sessionOverrides = getSessionOverrides(config, sessionID)
    const sessionHas = hasPath(sessionOverrides, key)
    if (sessionHas) {
      value = getPath(sessionOverrides, key)
      source = "session"
    }
    chain.push({ scope: "session", value, overridden: sessionHas })
  }

  return { key, value, source, chain, field }
}

export function getAllConfigValueInfos(config, { projectID, sessionID } = {}) {
  return Object.keys(CONFIG_FIELDS).map((key) => getConfigValueInfo(config, key, { projectID, sessionID }))
}

function parseBoolean(raw) {
  const normalized = raw.trim().toLowerCase()
  if (["true", "1", "on", "yes"].includes(normalized)) return true
  if (["false", "0", "off", "no"].includes(normalized)) return false
  throw new ConfigError(`无效的布尔值：${raw}（可用 true/false/on/off/1/0）`)
}

function parseString(key, raw, field) {
  const value = raw === '""' || raw === "''" ? "" : raw
  if (/[\r\n\t]/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ConfigError(`无效的字符串：不能包含换行或控制字符`)
  }
  if (key === "deviceName") {
    const trimmed = value.trim()
    if (trimmed.length > 64) throw new ConfigError("无效的 deviceName：最长 64 个字符")
    return trimmed
  }
  if (key === "lark.apiBaseUrl") {
    const trimmed = value.trim()
    if (!/^https?:\/\/[^/\s]+(?:\/.*)?$/i.test(trimmed)) {
      throw new ConfigError(`无效的 URL：${raw}`)
    }
    return trimmed.replace(/\/+$/, "")
  }
  if (key === "lark.credentialsFile") {
    const trimmed = value.trim()
    if (!trimmed) throw new ConfigError("lark.credentialsFile 不能为空")
    return trimmed
  }
  return value
}

function parseStringArray(raw) {
  const trimmed = raw.trim()
  if (trimmed === "[]") return []
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
        throw new Error("not string array")
      }
      return [...new Set(parsed.map((item) => item.trim()).filter(Boolean))]
    } catch {
      throw new ConfigError(`无效的字符串数组：${raw}（使用 [] 清空或使用逗号分隔）`)
    }
  }
  return [...new Set(trimmed.split(",").map((item) => item.trim()).filter(Boolean))]
}

export function parseConfigValue(key, raw) {
  const field = CONFIG_FIELDS[key]
  if (!field) throw new ConfigError(`未知配置项：${key}`)
  if (typeof raw !== "string") throw new ConfigError("配置值必须是字符串")
  if (field.type === "boolean") return parseBoolean(raw)
  if (field.type === "string") return parseString(key, raw, field)
  if (field.type === "string[]") return parseStringArray(raw)
  if (field.type === "integer") {
    if (!/^-?\d+$/.test(raw.trim())) throw new ConfigError(`无效的整数：${raw}`)
    const value = Number(raw.trim())
    if (!Number.isSafeInteger(value)) throw new ConfigError(`无效的整数：${raw}`)
    if (field.min !== undefined && value < field.min) throw new ConfigError(`数值超出范围：${value}（最小 ${field.min}）`)
    if (field.max !== undefined && value > field.max) throw new ConfigError(`数值超出范围：${value}（最大 ${field.max}）`)
    return value
  }
  if (field.type === "enum") {
    if (!field.values.includes(raw)) throw new ConfigError(`无效的值：${raw}（可用：${field.values.join("、")}）`)
    return raw
  }
  throw new ConfigError(`不支持的配置类型：${field.type}`)
}

function ensureProjectEntry(config, project) {
  if (!project?.id) throw new ConfigError("缺少项目信息")
  if (!config.projects[project.id]) {
    config.projects[project.id] = {
      name: project.name || "",
      directory: project.directory || "",
      overrides: {},
    }
  } else {
    if (project.name) config.projects[project.id].name = project.name
    if (project.directory) config.projects[project.id].directory = project.directory
    if (!isObject(config.projects[project.id].overrides)) config.projects[project.id].overrides = {}
  }
  return config.projects[project.id]
}

function ensureSessionEntry(config, session) {
  if (!session?.id) throw new ConfigError("缺少会话信息")
  if (!config.sessions[session.id]) {
    config.sessions[session.id] = {
      projectID: session.projectID || "",
      title: session.title || "",
      overrides: {},
    }
  } else {
    if (session.projectID) config.sessions[session.id].projectID = session.projectID
    if (session.title !== undefined) config.sessions[session.id].title = session.title
    if (!isObject(config.sessions[session.id].overrides)) config.sessions[session.id].overrides = {}
  }
  return config.sessions[session.id]
}

function getScopeTarget(config, { scope, key, projectID, sessionID }) {
  if (scope === "global") return { target: config }
  if (scope === "project") {
    if (!projectID) throw new ConfigError("项目级配置需要指定项目")
    const entry = config.projects[projectID]
    return { target: entry?.overrides, entry }
  }
  if (scope === "session") {
    if (!sessionID) throw new ConfigError("会话级配置需要指定会话")
    const entry = config.sessions[sessionID]
    return { target: entry?.overrides, entry }
  }
  throw new ConfigError(`未知配置作用域：${scope}`)
}

function cleanerEmptyEntry(config, scope, id) {
  if (scope === "project" && config.projects[id] && Object.keys(config.projects[id].overrides || {}).length === 0) {
    delete config.projects[id]
  }
  if (scope === "session" && config.sessions[id] && Object.keys(config.sessions[id].overrides || {}).length === 0) {
    delete config.sessions[id]
  }
}

export function setConfigValue(config, { scope = "global", key, value, project, session }) {
  if (!Object.prototype.hasOwnProperty.call(CONFIG_FIELDS, key)) throw new ConfigError(`未知配置项：${key}`)
  if (!ALL_SCOPES.includes(scope)) throw new ConfigError(`未知配置作用域：${scope}`)
  const projectID = project?.id
  const sessionID = session?.id
  const before = getConfigValueInfo(config, key, { projectID, sessionID }).value

  if (scope === "global") {
    if (JSON.stringify(before) === JSON.stringify(value)) {
      return { value: before, oldValue: before, changed: false }
    }
    setPath(config, key, value)
    return { value, oldValue: before, changed: true }
  }

  if (scope === "project") {
    if (!projectID) throw new ConfigError("项目级配置需要指定项目")
    if (JSON.stringify(before) === JSON.stringify(value)) {
      return { value: before, oldValue: before, changed: false }
    }
    const entry = ensureProjectEntry(config, project)
    setPath(entry.overrides, key, value)
    const after = getConfigValueInfo(config, key, { projectID }).value
    return { value: after, oldValue: before, changed: true }
  }

  if (!sessionID) throw new ConfigError("会话级配置需要指定会话")
  if (JSON.stringify(before) === JSON.stringify(value)) {
    return { value: before, oldValue: before, changed: false }
  }
  const entry = ensureSessionEntry(config, session)
  setPath(entry.overrides, key, value)
  const after = getConfigValueInfo(config, key, { projectID, sessionID }).value
  return { value: after, oldValue: before, changed: true }
}

export function resetConfigValue(config, { scope = "global", key, projectID, sessionID }) {
  if (!Object.prototype.hasOwnProperty.call(CONFIG_FIELDS, key)) throw new ConfigError(`未知配置项：${key}`)
  if (!ALL_SCOPES.includes(scope)) throw new ConfigError(`未知配置作用域：${scope}`)

  if (scope === "global") {
    const oldValue = getConfigValueInfo(config, key).value
    const defaultValue = getPath(createDefaultConfig(), key)
    if (JSON.stringify(oldValue) === JSON.stringify(defaultValue)) {
      return { value: oldValue, oldValue, changed: false }
    }
    setPath(config, key, defaultValue)
    return { value: defaultValue, oldValue, changed: true }
  }

  if (scope === "project") {
    if (!projectID) throw new ConfigError("项目级配置需要指定项目")
    const entry = config.projects[projectID]
    if (!entry) return { value: getConfigValueInfo(config, key, { projectID }).value, oldValue: getConfigValueInfo(config, key, { projectID }).value, changed: false }
    const oldValue = getConfigValueInfo(config, key, { projectID }).value
    const removed = deletePath(entry.overrides, key)
    cleanerEmptyEntry(config, "project", projectID)
    const newValue = getConfigValueInfo(config, key, { projectID }).value
    return { value: newValue, oldValue, changed: removed || JSON.stringify(oldValue) !== JSON.stringify(newValue) }
  }

  if (!sessionID) throw new ConfigError("会话级配置需要指定会话")
  const entry = config.sessions[sessionID]
  const oldValue = getConfigValueInfo(config, key, { projectID, sessionID }).value
  if (!entry) return { value: oldValue, oldValue, changed: false }
  const removed = deletePath(entry.overrides, key)
  cleanerEmptyEntry(config, "session", sessionID)
  const newValue = getConfigValueInfo(config, key, { projectID, sessionID }).value
  return { value: newValue, oldValue, changed: removed || JSON.stringify(oldValue) !== JSON.stringify(newValue) }
}

export function describeConfigField(key) {
  const field = CONFIG_FIELDS[key]
  if (!field) throw new ConfigError(`未知配置项：${key}`)
  return { key, ...field }
}

export function formatValue(value) {
  if (Array.isArray(value)) return value.length ? value.join(",") : "[]"
  if (typeof value === "string") return value === "" ? '""' : value
  return String(value)
}
