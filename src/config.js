import { readFile, writeFile, rename, mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { CARD_PREVIEW_LINES } from "./cards.js"
import * as paths from "./paths.js"
export { CONFIG_ROOT, CONFIG_PATH, LEGACY_CONFIG_PATH, expandHome, resolveConfigPath } from "./paths.js"

const { CONFIG_PATH, LEGACY_CONFIG_PATH, projectHash } = paths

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
  compactionStarted: false,
  compactionEnded: false,
  compactionFailed: true,
  interrupted: false,
}

const DEFAULT_LARK = {
  enabled: true,
  useCard: true,
  cardPreviewLines: CARD_PREVIEW_LINES,
  apiBaseUrl: "https://open.feishu.cn",
  credentialsFile: "~/.config/opencode/secrets/lark-opencode.json",
}

const CARD_PREVIEW_LINES_MIN = 1
const CARD_PREVIEW_LINES_MAX = 20

const DEFAULT_INBOUND = {
  enabled: false,
  allowedOpenIds: [],
  allowedChatIds: [],
  allowConfigChanges: true,
}

export const DEFAULT_CONFIG = {
  configVersion: 2,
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
  "notify.compactionStarted": {
    type: "boolean",
    default: false,
    description: "会话压缩开始时是否发送飞书通知（自动压缩和手动压缩均适用）。",
    examples: ["/config set notify.compactionStarted true"],
    notes: "压缩开始事件较频繁时可按需保持关闭",
    scopes: ALL_SCOPES,
  },
  "notify.compactionEnded": {
    type: "boolean",
    default: false,
    description: "会话压缩完成时是否发送飞书通知，包含压缩方式、模型、摘要和用量等信息。",
    examples: ["/config set notify.compactionEnded true"],
    scopes: ALL_SCOPES,
  },
  "notify.compactionFailed": {
    type: "boolean",
    default: true,
    description: "会话压缩失败时是否发送飞书通知，包含错误原因及可用的用量信息。",
    examples: ["/config set notify.compactionFailed false"],
    scopes: ALL_SCOPES,
  },
  "notify.interrupted": {
    type: "boolean",
    default: false,
    description: "会话任务执行被中断时是否发送飞书通知（如 /stop、服务关闭、被新请求取代或长时间无活动）。",
    examples: ["/config set notify.interrupted true"],
    scopes: ALL_SCOPES,
  },
  "lark.enabled": {
    type: "boolean",
    default: true,
    description: "是否启用飞书出站通知。",
    examples: ["/config set lark.enabled false"],
    scopes: ALL_SCOPES,
  },
  "lark.useCard": {
    type: "boolean",
    default: true,
    description: "是否以飞书交互卡片发送消息；开启后长内容会自动折叠，关闭后使用普通文本消息。",
    examples: ["/config set lark.useCard false", "/config set lark.useCard true"],
    notes: "卡片模式下消息第一行作为卡片标题，较长内容保留全文并折叠在可展开面板中",
    scopes: ALL_SCOPES,
  },
  "lark.cardPreviewLines": {
    type: "integer",
    default: CARD_PREVIEW_LINES,
    min: CARD_PREVIEW_LINES_MIN,
    max: CARD_PREVIEW_LINES_MAX,
    unit: "行",
    description: "卡片消息中直接展示的正文预览行数，超出部分折叠，点击可展开完整内容。",
    examples: ["/config set lark.cardPreviewLines 3", "/config set lark.cardPreviewLines 8"],
    notes: "范围 1-20 行，仅影响正文超过该行数的卡片消息",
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
    description: "是否启用飞书长连接接收消息并执行远程命令。",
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

function mergeDeep(base, override) {
  if (!isObject(override)) return base
  const result = isObject(base) ? clone(base) : {}
  for (const [key, value] of Object.entries(override)) {
    if (isObject(value) && isObject(result[key])) {
      result[key] = mergeDeep(result[key], value)
    } else {
      result[key] = clone(value)
    }
  }
  return result
}

export function normalizeConfig(raw) {
  const input = isObject(raw) ? raw : {}
  const config = createDefaultConfig()
  config.configVersion = 2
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
  config.notify.compactionStarted = normalizeBoolean(notifyInput.compactionStarted, config.notify.compactionStarted)
  config.notify.compactionEnded = normalizeBoolean(notifyInput.compactionEnded, config.notify.compactionEnded)
  config.notify.compactionFailed = normalizeBoolean(notifyInput.compactionFailed, config.notify.compactionFailed)
  config.notify.interrupted = normalizeBoolean(notifyInput.interrupted, config.notify.interrupted)

  const larkInput = isObject(input.lark) ? input.lark : {}
  config.lark.enabled = normalizeBoolean(larkInput.enabled, config.lark.enabled)
  config.lark.useCard = normalizeBoolean(larkInput.useCard, config.lark.useCard)
  if (typeof larkInput.cardPreviewLines === "number" && Number.isInteger(larkInput.cardPreviewLines)) {
    config.lark.cardPreviewLines = Math.min(
      CARD_PREVIEW_LINES_MAX,
      Math.max(CARD_PREVIEW_LINES_MIN, larkInput.cardPreviewLines),
    )
  }
  config.lark.apiBaseUrl = normalizeString(larkInput.apiBaseUrl, config.lark.apiBaseUrl).replace(/\/+$/, "")
  config.lark.credentialsFile = normalizeString(larkInput.credentialsFile, config.lark.credentialsFile)

  const inboundInput = isObject(input.inbound) ? input.inbound : {}
  config.inbound.enabled = normalizeBoolean(inboundInput.enabled, config.inbound.enabled)
  config.inbound.allowedOpenIds = normalizeStringArray(inboundInput.allowedOpenIds, config.inbound.allowedOpenIds)
  config.inbound.allowedChatIds = normalizeStringArray(inboundInput.allowedChatIds, config.inbound.allowedChatIds)
  config.inbound.allowConfigChanges = normalizeBoolean(inboundInput.allowConfigChanges, config.inbound.allowConfigChanges)

  if (isObject(input.projects)) {
    for (const [key, entry] of Object.entries(input.projects)) {
      if (!isObject(entry)) continue
      let hashKey = /^[0-9a-f]{64}$/i.test(key) ? key.toLowerCase() : ""
      if (!hashKey) {
        if (typeof entry.directory === "string" && entry.directory) hashKey = projectHash(entry.directory)
      }
      if (!hashKey) continue
      const overrides = normalizeOverrideObject(entry.overrides)
      if (Object.keys(overrides).length === 0) continue
      const existing = config.projects[hashKey]
      config.projects[hashKey] = {
        overrides: existing ? mergeDeep(existing.overrides, overrides) : overrides,
      }
    }
  }

  if (isObject(input.sessions)) {
    for (const [sessionID, entry] of Object.entries(input.sessions)) {
      if (!isObject(entry)) continue
      const projectHashValue = typeof entry.projectHash === "string" ? entry.projectHash.toLowerCase() : ""
      const overrides = normalizeOverrideObject(entry.overrides)
      if (!projectHashValue && Object.keys(overrides).length === 0) continue
      config.sessions[sessionID] = {
        projectHash: projectHashValue,
        title: typeof entry.title === "string" ? entry.title : "",
        overrides,
      }
    }
  }

  return config
}

async function readConfigFile(path) {
  const text = await readFile(path, "utf8")
  const parsed = JSON.parse(text)
  return normalizeConfig(parsed)
}

export async function readConfig(configPath = CONFIG_PATH, legacyPath = LEGACY_CONFIG_PATH) {
  const candidates = [configPath]
  if (legacyPath && legacyPath !== configPath) candidates.push(legacyPath)
  for (const path of candidates) {
    try {
      return await readConfigFile(path)
    } catch (error) {
      if (error?.code === "ENOENT") continue
      const reason = error instanceof SyntaxError ? `JSON 格式错误：${error.message}` : error?.message || "read failed"
      throw new ConfigError(`无法读取配置文件 ${path}: ${reason}`)
    }
  }
  return createDefaultConfig()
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
  try {
    await mkdir(directory, { recursive: true })
    const tempPath = join(directory, `.config.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`)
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
  if (!isObject(object)) return false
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

export function resolveConfigKey(key) {
  const raw = typeof key === "string" ? key.trim() : String(key ?? "")
  if (Object.prototype.hasOwnProperty.call(CONFIG_FIELDS, raw)) return raw
  const lower = raw.toLowerCase()
  for (const canonical of Object.keys(CONFIG_FIELDS)) {
    if (canonical.toLowerCase() === lower) return canonical
  }
  throw new ConfigError(`未知配置项：${key}`)
}

export function getProjectOverrides(config, projectHashValue) {
  return projectHashValue ? config.projects?.[projectHashValue]?.overrides : undefined
}

export function getSessionOverrides(config, sessionID) {
  return sessionID ? config.sessions?.[sessionID]?.overrides : undefined
}

export function getEffectiveConfig(config, { projectHash: projectHashValue, sessionID } = {}) {
  let effective = baseConfigPart(config)
  const projectOverrides = getProjectOverrides(config, projectHashValue)
  if (projectOverrides) effective = mergeDeep(effective, projectOverrides)
  const sessionOverrides = getSessionOverrides(config, sessionID)
  if (sessionOverrides) effective = mergeDeep(effective, sessionOverrides)
  return effective
}

export function getConfigValueInfo(config, key, { projectHash: projectHashValue, sessionID } = {}) {
  const canonicalKey = resolveConfigKey(key)
  const field = CONFIG_FIELDS[canonicalKey]
  const globalValue = getPath(baseConfigPart(config), canonicalKey)
  const chain = [{ scope: "global", value: globalValue, overridden: true }]
  let value = globalValue
  let source = "global"

  if (projectHashValue) {
    const projectOverrides = getProjectOverrides(config, projectHashValue)
    const projectHas = hasPath(projectOverrides, canonicalKey)
    if (projectHas) {
      value = getPath(projectOverrides, canonicalKey)
      source = "project"
    }
    chain.push({ scope: "project", value, overridden: projectHas })
  }

  if (sessionID) {
    const sessionOverrides = getSessionOverrides(config, sessionID)
    const sessionHas = hasPath(sessionOverrides, canonicalKey)
    if (sessionHas) {
      value = getPath(sessionOverrides, canonicalKey)
      source = "session"
    }
    chain.push({ scope: "session", value, overridden: sessionHas })
  }

  return { key: canonicalKey, value, source, chain, field }
}

export function getAllConfigValueInfos(config, { projectHash: projectHashValue, sessionID } = {}) {
  return Object.keys(CONFIG_FIELDS).map((key) => getConfigValueInfo(config, key, { projectHash: projectHashValue, sessionID }))
}

const BOOLEAN_VALUES = {
  true: true,
  "1": true,
  on: true,
  yes: true,
  false: false,
  "0": false,
  off: false,
  no: false,
}

function parseBoolean(raw) {
  const normalized = raw.trim().toLowerCase()
  if (Object.prototype.hasOwnProperty.call(BOOLEAN_VALUES, normalized)) return BOOLEAN_VALUES[normalized]
  throw new ConfigError(`无效的布尔值：${raw}（可用 true/false/on/off/1/0）`)
}

function parseString(key, raw) {
  const value = raw === '""' || raw === "''" ? "" : raw
  if (/[\r\n\t]/.test(value) || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ConfigError("无效的字符串：不能包含换行或控制字符")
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
      if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) throw new Error("not string array")
      return [...new Set(parsed.map((item) => item.trim()).filter(Boolean))]
    } catch {
      throw new ConfigError(`无效的字符串数组：${raw}（使用 [] 清空或使用逗号分隔）`)
    }
  }
  return [...new Set(trimmed.split(",").map((item) => item.trim()).filter(Boolean))]
}

export function parseConfigValue(key, raw) {
  const canonicalKey = resolveConfigKey(key)
  const field = CONFIG_FIELDS[canonicalKey]
  if (typeof raw !== "string") throw new ConfigError("配置值必须是字符串")
  if (field.type === "boolean") return parseBoolean(raw)
  if (field.type === "string") return parseString(canonicalKey, raw)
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

function ensureProjectEntry(config, projectHashValue) {
  if (!projectHashValue) throw new ConfigError("缺少项目信息")
  if (!isObject(config.projects[projectHashValue])) config.projects[projectHashValue] = { overrides: {} }
  if (!isObject(config.projects[projectHashValue].overrides)) config.projects[projectHashValue].overrides = {}
  return config.projects[projectHashValue]
}

function ensureSessionEntry(config, session) {
  if (!session?.id) throw new ConfigError("缺少会话信息")
  if (!config.sessions[session.id]) {
    config.sessions[session.id] = {
      projectHash: session.projectHash || "",
      title: session.title || "",
      overrides: {},
    }
  } else {
    if (session.projectHash) config.sessions[session.id].projectHash = session.projectHash
    if (session.title !== undefined) config.sessions[session.id].title = session.title
    if (!isObject(config.sessions[session.id].overrides)) config.sessions[session.id].overrides = {}
  }
  return config.sessions[session.id]
}

function cleanerEmptyEntry(config, scope, id) {
  if (scope === "project" && config.projects[id] && Object.keys(config.projects[id].overrides || {}).length === 0) {
    delete config.projects[id]
  }
  if (scope === "session" && config.sessions[id] && Object.keys(config.sessions[id].overrides || {}).length === 0) {
    delete config.sessions[id]
  }
}

export function setConfigValue(config, { scope = "global", key, value, projectHash: projectHashValue, session }) {
  const canonicalKey = resolveConfigKey(key)
  if (!ALL_SCOPES.includes(scope)) throw new ConfigError(`未知配置作用域：${scope}`)
  const sessionID = session?.id
  const before = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue, sessionID }).value

  if (scope === "global") {
    if (JSON.stringify(before) === JSON.stringify(value)) return { value: before, oldValue: before, changed: false }
    setPath(config, canonicalKey, value)
    return { value, oldValue: before, changed: true }
  }

  if (scope === "project") {
    if (!projectHashValue) throw new ConfigError("项目级配置需要指定项目")
    if (JSON.stringify(before) === JSON.stringify(value)) return { value: before, oldValue: before, changed: false }
    const entry = ensureProjectEntry(config, projectHashValue)
    setPath(entry.overrides, canonicalKey, value)
    const after = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue }).value
    return { value: after, oldValue: before, changed: true }
  }

  if (!sessionID) throw new ConfigError("会话级配置需要指定会话")
  if (JSON.stringify(before) === JSON.stringify(value)) return { value: before, oldValue: before, changed: false }
  const entry = ensureSessionEntry(config, session)
  setPath(entry.overrides, canonicalKey, value)
  const after = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue, sessionID }).value
  return { value: after, oldValue: before, changed: true }
}

export function resetConfigValue(config, { scope = "global", key, projectHash: projectHashValue, sessionID }) {
  const canonicalKey = resolveConfigKey(key)
  if (!ALL_SCOPES.includes(scope)) throw new ConfigError(`未知配置作用域：${scope}`)

  if (scope === "global") {
    const oldValue = getConfigValueInfo(config, canonicalKey).value
    const defaultValue = getPath(createDefaultConfig(), canonicalKey)
    if (JSON.stringify(oldValue) === JSON.stringify(defaultValue)) return { value: oldValue, oldValue, changed: false }
    setPath(config, canonicalKey, defaultValue)
    return { value: defaultValue, oldValue, changed: true }
  }

  if (scope === "project") {
    if (!projectHashValue) throw new ConfigError("项目级配置需要指定项目")
    const entry = config.projects[projectHashValue]
    if (!entry) {
      const current = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue }).value
      return { value: current, oldValue: current, changed: false }
    }
    const oldValue = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue }).value
    const removed = deletePath(entry.overrides, canonicalKey)
    cleanerEmptyEntry(config, "project", projectHashValue)
    const newValue = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue }).value
    return { value: newValue, oldValue, changed: removed || JSON.stringify(oldValue) !== JSON.stringify(newValue) }
  }

  if (!sessionID) throw new ConfigError("会话级配置需要指定会话")
  const entry = config.sessions[sessionID]
  const oldValue = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue, sessionID }).value
  if (!entry) return { value: oldValue, oldValue, changed: false }
  const removed = deletePath(entry.overrides, canonicalKey)
  cleanerEmptyEntry(config, "session", sessionID)
  const newValue = getConfigValueInfo(config, canonicalKey, { projectHash: projectHashValue, sessionID }).value
  return { value: newValue, oldValue, changed: removed || JSON.stringify(oldValue) !== JSON.stringify(newValue) }
}

export function describeConfigField(key) {
  const canonicalKey = resolveConfigKey(key)
  return { key: canonicalKey, ...CONFIG_FIELDS[canonicalKey] }
}

export function formatValue(value) {
  if (Array.isArray(value)) return value.length ? value.join(",") : "[]"
  if (typeof value === "string") return value === "" ? '""' : value
  return String(value)
}
