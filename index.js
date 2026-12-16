import { Plugin } from "@opencode/plugin"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"

const PLUGIN_ID = "opencode-lark-bridge"
const CONFIG_ROOT = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
const SETTINGS_FILE = join(CONFIG_ROOT, "lark-bridge.json")
const DEFAULT_CREDENTIALS_FILE = "~/.config/opencode/secrets/lark-opencode.json"
const DEFAULT_LARK_BASE_URL = "https://open.feishu.cn"
const DEFAULT_NTFY_SERVER = "http://127.0.0.1:9080"
const DEFAULT_NTFY_TOPIC = "zephyr"
const TOKEN_REFRESH_MARGIN_SECONDS = 300
const REQUEST_TIMEOUT_MS = 8000

/** @type {Map<string, { token: string, expiresAt: number }>} */
const tokenCache = new Map()

function expandHome(path) {
  if (path === "~") return homedir()
  if (path.startsWith("~/")) return join(homedir(), path.slice(2))
  return path
}

function resolveConfigPath(path) {
  const expanded = expandHome(path)
  return isAbsolute(expanded) ? expanded : join(CONFIG_ROOT, expanded)
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    if (error?.code === "ENOENT") return undefined
    throw error
  }
}

async function settings() {
  const raw = (await readJson(SETTINGS_FILE).catch(() => undefined)) || {}
  const lark = raw.lark || {}
  const ntfy = raw.ntfy || {}
  return {
    autoApprove: raw.autoApprove === true,
    permission: raw.permission === true,
    completion: raw.completion !== false,
    failure: raw.failure !== false,
    lark: {
      enabled: lark.enabled === true,
      apiBaseUrl: (lark.apiBaseUrl || DEFAULT_LARK_BASE_URL).replace(/\/+$/, ""),
      credentialsFile: resolveConfigPath(lark.credentialsFile || DEFAULT_CREDENTIALS_FILE),
    },
    ntfy: {
      enabled: ntfy.enabled === true,
      server: ntfy.server || DEFAULT_NTFY_SERVER,
      topic: ntfy.topic || DEFAULT_NTFY_TOPIC,
    },
  }
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  const text = await response.text()
  let data
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    data = { raw: text.slice(0, 200) }
  }
  if (!response.ok) {
    const message = data?.msg || data?.message || `HTTP ${response.status}`
    throw new Error(`${message} (HTTP ${response.status}${data?.code !== undefined ? `, code ${data.code}` : ""})`)
  }
  return data
}

async function tenantAccessToken(lark, credentials) {
  const cacheKey = `${lark.apiBaseUrl}|${credentials.app_id}`
  const cached = tokenCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) return cached.token

  const data = await requestJson(`${lark.apiBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      app_id: credentials.app_id,
      app_secret: credentials.app_secret,
    }),
  })
  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`tenant_access_token failed: ${data.msg || "unknown error"} (code ${data.code})`)
  }
  const expireSeconds = Number(data.expire) > 0 ? Number(data.expire) : 7200
  tokenCache.set(cacheKey, {
    token: data.tenant_access_token,
    expiresAt: Date.now() + Math.max(60, expireSeconds - TOKEN_REFRESH_MARGIN_SECONDS) * 1000,
  })
  return data.tenant_access_token
}

async function sendLark(text, lark) {
  if (!lark.enabled) return
  if (!lark.credentialsFile) throw new Error("lark.credentialsFile is not configured")

  const credentials = await readJson(lark.credentialsFile)
  if (!credentials?.app_id || !credentials?.app_secret || !credentials?.chat_id) {
    throw new Error(`Lark credentials file is missing app_id, app_secret, or chat_id: ${lark.credentialsFile}`)
  }

  const token = await tenantAccessToken(lark, credentials)
  const data = await requestJson(`${lark.apiBaseUrl}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      receive_id: credentials.chat_id,
      msg_type: "text",
      content: JSON.stringify({ text }),
    }),
  })
  if (data.code !== 0) {
    throw new Error(`Lark sendMessage failed: ${data.msg || "unknown error"} (code ${data.code})`)
  }
}

async function sendNtfy(title, message, ntfy) {
  if (!ntfy.enabled) return
  await fetch(`${ntfy.server.replace(/\/+$/, "")}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      topic: ntfy.topic,
      title,
      message,
      priority: 4,
      tags: [],
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
}

async function notify(title, message, config) {
  const tasks = []
  if (config.lark.enabled) {
    tasks.push(sendLark(`${title}\n${message}`, config.lark).catch((error) => {
      console.error(`[${PLUGIN_ID}] ${error.message}`)
    }))
  }
  if (config.ntfy.enabled) {
    tasks.push(sendNtfy(title, message, config.ntfy).catch((error) => {
      console.error(`[${PLUGIN_ID}] ${error.message}`)
    }))
  }
  await Promise.allSettled(tasks)
}

export default Plugin.define({
  id: PLUGIN_ID,
  setup(ctx) {
    const directory = ctx.location?.directory
    const projectID = ctx.location?.project?.id
    const controller = new AbortController()

    const lookup = async (sessionID) => {
      if (!sessionID) return undefined
      const session = await ctx.session.get({ sessionID }).catch(() => undefined)
      if (!session) return undefined
      const sameProject = projectID && session.projectID ? session.projectID === projectID : session.location?.directory === directory
      return sameProject ? session : undefined
    }

    const label = (session, sessionID) => session?.title?.trim() || sessionID.slice(-8)

    ;(async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          try {
            if (event.type === "permission.asked") {
              const request = event.data
              const sessionID = request?.sessionID
              const session = await lookup(sessionID)
              if (!session) continue

              const config = await settings()
              let autoApproved = false
              if (config.autoApprove && request?.id) {
                try {
                  await ctx.permission.reply({
                    sessionID,
                    requestID: request.id,
                    decision: "once",
                  })
                  autoApproved = true
                } catch (error) {
                  console.error(`[${PLUGIN_ID}] auto-approve failed: ${error?.message || "unknown error"}`)
                }
              }

              if (!config.permission) continue

              const resources = Array.isArray(request.resources) ? request.resources.join("\n") : ""
              const body = [label(session, sessionID), resources ? `资源：${resources}` : undefined, `会话：${sessionID}`]
                .filter(Boolean)
                .join("\n")
              const title = `[opencode] ${autoApproved ? "已自动批准权限" : "需要权限"} · ${request.action ?? "unknown"}`
              await notify(title, body, config)
              continue
            }

            if (event.type !== "session.execution.succeeded" && event.type !== "session.execution.failed") continue

            const config = await settings()
            const succeeded = event.type === "session.execution.succeeded"
            if (succeeded ? !config.completion : !config.failure) continue

            const sessionID = event.data?.sessionID
            const session = await lookup(sessionID)
            if (!session) continue
            if (session.parentID) continue

            const name = label(session, sessionID)
            if (succeeded) {
              await notify("[opencode] 任务完成", `${name}\n会话：${sessionID}`, config)
            } else {
              const errorText = event.data?.error?.message ?? "unknown error"
              await notify("[opencode] 任务失败", `${name}\n${errorText}\n会话：${sessionID}`, config)
            }
          } catch (error) {
            console.error(`[${PLUGIN_ID}] event handling failed: ${error?.message || "unknown error"}`)
          }
        }
      } catch {
        // Stream ended or the plugin was disposed.
      }
    })()

    return () => controller.abort()
  },
})
