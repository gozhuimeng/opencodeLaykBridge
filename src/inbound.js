import { readFile } from "node:fs/promises"
import { CONFIG_PATH, readConfig, resolveConfigPath } from "./config.js"
import { createCommandHandler } from "./commands.js"
import { createLarkClient } from "./lark.js"

import { devicePrefix } from "./notifications.js"
import { createOpenCodeClient, createOpenCodeResolver } from "./opencode.js"
import { PROJECTS_PATH } from "./paths.js"
import { createProjectRegistry, createProjectResolver } from "./projects.js"

const REGISTRY_SYMBOL = Symbol.for("opencode-lark-bridge.inbound.registry")
const MAX_SEEN_MESSAGES = 2000
const DEFAULT_DEVICE_PREFIX_FALLBACK = "[opencode]"

function getRegistry() {
  if (!globalThis[REGISTRY_SYMBOL]) globalThis[REGISTRY_SYMBOL] = new Map()
  return globalThis[REGISTRY_SYMBOL]
}

function extractTextContent(message) {
  if (message?.message_type && message.message_type !== "text") return null
  try {
    const parsed = JSON.parse(message?.content || "{}")
    return typeof parsed.text === "string" ? parsed.text : null
  } catch {
    return null
  }
}

function mentionOpenId(mention) {
  if (!mention) return ""
  if (typeof mention.id === "string") return mention.id
  return mention.id?.open_id || mention.id?.user_id || ""
}

async function sendReply(larkClient, message, text, config, logger) {
  const options = {
    apiBaseUrl: config.lark.apiBaseUrl,
    credentialsFile: config.lark.credentialsFile,
  }
  try {
    await larkClient.replyText(message.message_id, text, options)
    return
  } catch (error) {
    logger?.error?.(`[opencode-lark-bridge] reply failed, fallback to send: ${error?.message || "unknown error"}`)
  }
  try {
    await larkClient.sendText(text, { ...options, chatId: message.chat_id })
  } catch (error) {
    logger?.error?.(`[opencode-lark-bridge] fallback send failed: ${error?.message || "unknown error"}`)
  }
}

export function createInboundProcessor({
  configPath = CONFIG_PATH,
  larkClient,
  handleCommand,
  logger = console,
} = {}) {
  const seenMessages = new Set()

  return async function processEvent(data) {
    const message = data?.message
    const sender = data?.sender
    if (!message?.message_id || !message?.chat_id) return

    if (seenMessages.has(message.message_id)) return
    seenMessages.add(message.message_id)
    if (seenMessages.size > MAX_SEEN_MESSAGES) {
      const oldest = seenMessages.values().next().value
      if (oldest !== undefined) seenMessages.delete(oldest)
    }

    if (sender?.sender_type && sender.sender_type !== "user") return
    if (message.message_type && message.message_type !== "text") return

    let config
    try {
      config = await readConfig(configPath)
    } catch (error) {
      logger?.error?.(`[opencode-lark-bridge] inbound config read failed: ${error?.message || "unknown error"}`)
      return
    }
    if (!config.inbound.enabled) return

    const chatAllowed =
      config.inbound.allowedChatIds.length === 0 || config.inbound.allowedChatIds.includes(message.chat_id)
    if (!chatAllowed) return

    const rawText = extractTextContent(message)
    if (rawText === null) return

    const mentions = Array.isArray(message.mentions) ? message.mentions : []
    let text = rawText
    if (message.chat_type !== "p2p") {
      let botOpenId = ""
      try {
        botOpenId = await larkClient.getBotOpenId?.({
          apiBaseUrl: config.lark.apiBaseUrl,
          credentialsFile: config.lark.credentialsFile,
        })
      } catch (error) {
        logger?.error?.(`[opencode-lark-bridge] getBotOpenId failed: ${error?.message || "unknown error"}`)
      }
      const mentionedBot = botOpenId
        ? mentions.some((mention) => mentionOpenId(mention) === botOpenId)
        : mentions.length > 0
      if (!mentionedBot) return
    }

    for (const mention of mentions) {
      if (mention?.key) text = text.split(mention.key).join(" ")
    }
    text = text.trim()
    if (!text.startsWith("/")) return

    const senderOpenId = sender?.sender_id?.open_id
    if (/^\/whoami(?:\s|$)/i.test(text)) {
      const prefix = devicePrefix(config.deviceName) || DEFAULT_DEVICE_PREFIX_FALLBACK
      const lines = [
        `${prefix} 身份信息`,
        `open_id：${senderOpenId || "(未知)"}`,
        `chat_id：${message.chat_id}`,
      ]
      if (!config.inbound.allowedOpenIds.includes(senderOpenId)) {
        lines.push("请在 ~/.config/opencode/lark-bridge.json 的 inbound.allowedOpenIds 中添加你的 open_id。")
      }
      await sendReply(larkClient, message, lines.join("\n"), config, logger)
      return
    }

    const allowedUser =
      config.inbound.allowedOpenIds.length > 0 &&
      Boolean(senderOpenId) &&
      config.inbound.allowedOpenIds.includes(senderOpenId)
    if (!allowedUser) {
      const prefix = devicePrefix(config.deviceName) || DEFAULT_DEVICE_PREFIX_FALLBACK
      await sendReply(larkClient, message, `${prefix} 无权限执行该操作`, config, logger)
      return
    }

    let response
    try {
      response = await handleCommand(text, {
        chatId: message.chat_id,
        allowConfigChanges: config.inbound.allowConfigChanges,
      })
    } catch (error) {
      logger?.error?.(`[opencode-lark-bridge] command failed: ${error?.message || "unknown error"}`)
      response = `${devicePrefix(config.deviceName)} 命令执行失败\n原因：${error?.message || "unknown error"}`
    }
    if (!response) return
    await sendReply(larkClient, message, response, config, logger)
  }
}

async function loadLarkSdk(sdkLoader) {
  if (sdkLoader) return sdkLoader()
  try {
    return await import("@larksuiteoapi/node-sdk")
  } catch (firstError) {
    const candidates = [
      new URL("../node_modules/@larksuiteoapi/node-sdk/lib/index.js", import.meta.url).href,
      new URL("../../@larksuiteoapi/node-sdk/lib/index.js", import.meta.url).href,
    ]
    let lastError = firstError
    for (const candidate of candidates) {
      try {
        return await import(candidate)
      } catch (error) {
        lastError = error
      }
    }
    throw lastError
  }
}

async function readLarkCredentials(credentialsFile) {
  const path = resolveConfigPath(credentialsFile)
  const parsed = JSON.parse(await readFile(path, "utf8"))
  if (!parsed?.app_id || !parsed?.app_secret) throw new Error("Lark credentials missing app_id or app_secret")
  return parsed
}

export async function startInbound({
  configPath = CONFIG_PATH,
  projectsPath = PROJECTS_PATH,
  larkClient = createLarkClient(),
  logger = console,
  sdkLoader,
} = {}) {
  let config
  try {
    config = await readConfig(configPath)
  } catch (error) {
    logger?.error?.(`[opencode-lark-bridge] inbound config read failed: ${error?.message || "unknown error"}`)
    return () => {}
  }
  if (!config.inbound.enabled) return () => {}

  let credentials
  try {
    credentials = await readLarkCredentials(config.lark.credentialsFile)
  } catch (error) {
    logger?.error?.(`[opencode-lark-bridge] inbound credentials read failed: ${error?.message || "unknown error"}`)
    return () => {}
  }

  const key = `${config.lark.apiBaseUrl}|${credentials.app_id}`
  const wsRegistry = getRegistry()
  let entry = wsRegistry.get(key)
  const lease = { active: true }

  const opencodeClient = createOpenCodeClient()
  const opencodeResolver = createOpenCodeResolver(opencodeClient)
  const projectRegistry = createProjectRegistry({ projectsPath })
  const resolver = createProjectResolver({ registry: projectRegistry, opencodeResolver })
  const handleCommand = createCommandHandler({
    configPath,
    resolveProject: resolver.resolveProject,
    resolveSession: resolver.resolveSession,
    listSessions: opencodeResolver.listSessions,
    promptSession: opencodeResolver.promptSession,
    interruptSession: opencodeResolver.interruptSession,
    moveProject: projectRegistry.moveProject,
  })
  const processor = createInboundProcessor({ configPath, larkClient, handleCommand, logger })

  if (!entry) {
    entry = { wsClient: null, leases: new Set(), ready: null, processor }
    wsRegistry.set(key, entry)
    entry.ready = (async () => {
      let sdk
      try {
        sdk = sdkLoader ? await sdkLoader() : await import("@larksuiteoapi/node-sdk")
      } catch (error) {
        throw new Error(`Lark SDK load failed: ${error?.message || "unknown error"}`)
      }
      const wsClient = new sdk.WSClient({
        appId: credentials.app_id,
        appSecret: credentials.app_secret,
        domain: config.lark.apiBaseUrl,
        loggerLevel: sdk.LoggerLevel?.warn ?? 2,
        onReady: () => logger?.info?.("[opencode-lark-bridge] Lark inbound connected"),
        onError: (error) => logger?.error?.(`[opencode-lark-bridge] Lark inbound error: ${error?.message || "unknown error"}`),
      })
      const eventDispatcher = new sdk.EventDispatcher({}).register({
        "im.message.receive_v1": async (data) => {
          try {
            await entry.processor(data)
          } catch (error) {
            logger?.error?.(`[opencode-lark-bridge] inbound message handling failed: ${error?.message || "unknown error"}`)
          }
        },
      })
      entry.wsClient = wsClient
      await wsClient.start({ eventDispatcher })
    })().catch((error) => {
      if (wsRegistry.get(key) === entry) wsRegistry.delete(key)
      throw error
    })
  } else {
    entry.processor = processor
  }

  entry.leases.add(lease)
  try {
    await entry.ready
  } catch (error) {
    entry.leases.delete(lease)
    lease.active = false
    logger?.error?.(`[opencode-lark-bridge] Lark inbound start failed: ${error?.message || "unknown error"}`)
    return () => {}
  }

  return () => {
    if (!lease.active) return
    lease.active = false
    if (entry.leases) entry.leases.delete(lease)
    if (entry.leases && entry.leases.size === 0) {
      try {
        entry.wsClient?.close?.({ force: true })
      } catch (error) {
        logger?.error?.(`[opencode-lark-bridge] Lark inbound close failed: ${error?.message || "unknown error"}`)
      }
      if (wsRegistry.get(key) === entry) wsRegistry.delete(key)
    }
  }
}
