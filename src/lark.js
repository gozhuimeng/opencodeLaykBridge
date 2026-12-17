import { readFile } from "node:fs/promises"
import { CONFIG_ROOT, expandHome, resolveConfigPath } from "./config.js"

const DEFAULT_TIMEOUT_MS = 8000
const TOKEN_REFRESH_MARGIN_SECONDS = 300

export class LarkError extends Error {
  constructor(message, { code, httpStatus } = {}) {
    super(message)
    this.name = "LarkError"
    this.code = code
    this.httpStatus = httpStatus
  }
}

export function createLarkClient({ fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS, configRoot = CONFIG_ROOT } = {}) {
  const tokenCache = new Map()

  async function requestJson(url, options = {}) {
    let response
    try {
      response = await fetchImpl(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new LarkError(`Lark request failed: ${error?.message || "network error"}`)
    }
    let text = ""
    try {
      text = await response.text()
    } catch {
      text = ""
    }
    let data = {}
    try {
      data = text ? JSON.parse(text) : {}
    } catch {
      data = { raw: text.slice(0, 200) }
    }
    if (!response.ok) {
      const message = data?.msg || data?.message || `HTTP ${response.status}`
      throw new LarkError(`${message} (HTTP ${response.status}${data?.code !== undefined ? `, code ${data.code}` : ""})`, {
        code: data?.code,
        httpStatus: response.status,
      })
    }
    return data
  }

  async function readCredentials(credentialsFile) {
    const path = resolveConfigPath(credentialsFile, configRoot)
    let parsed
    try {
      parsed = JSON.parse(await readFile(path, "utf8"))
    } catch (error) {
      throw new LarkError(`Lark credentials unavailable: ${error?.message || "read failed"}`)
    }
    if (!parsed?.app_id || !parsed?.app_secret || !parsed?.chat_id) {
      throw new LarkError("Lark credentials file is missing app_id, app_secret, or chat_id")
    }
    return parsed
  }

  async function tenantToken({ apiBaseUrl, credentials }) {
    const key = `${apiBaseUrl}|${credentials.app_id}`
    const cached = tokenCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.token

    const data = await requestJson(`${apiBaseUrl}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        app_id: credentials.app_id,
        app_secret: credentials.app_secret,
      }),
    })
    if (data.code !== 0 || !data.tenant_access_token) {
      throw new LarkError(`tenant_access_token failed: ${data.msg || "unknown error"} (code ${data.code})`, {
        code: data.code,
        httpStatus: 200,
      })
    }
    const expireSeconds = Number(data.expire) > 0 ? Number(data.expire) : 7200
    tokenCache.set(key, {
      token: data.tenant_access_token,
      expiresAt: Date.now() + Math.max(60, expireSeconds - TOKEN_REFRESH_MARGIN_SECONDS) * 1000,
    })
    return data.tenant_access_token
  }

  async function sendMessage(apiBaseUrl, token, path, body) {
    const data = await requestJson(`${apiBaseUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=utf-8",
      },
      body: JSON.stringify(body),
    })
    if (data.code !== 0) {
      throw new LarkError(`Lark message failed: ${data.msg || "unknown error"} (code ${data.code})`, {
        code: data.code,
        httpStatus: 200,
      })
    }
    return data
  }

  async function sendByType(msgType, content, { apiBaseUrl, credentialsFile, chatId }) {
    const credentials = await readCredentials(credentialsFile)
    const token = await tenantToken({ apiBaseUrl, credentials })
    return sendMessage(apiBaseUrl, token, "/open-apis/im/v1/messages?receive_id_type=chat_id", {
      receive_id: chatId || credentials.chat_id,
      msg_type: msgType,
      content: JSON.stringify(content),
    })
  }

  async function replyByType(messageId, msgType, content, { apiBaseUrl, credentialsFile }) {
    const credentials = await readCredentials(credentialsFile)
    const token = await tenantToken({ apiBaseUrl, credentials })
    return sendMessage(apiBaseUrl, token, `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}/reply`, {
      msg_type: msgType,
      content: JSON.stringify(content),
    })
  }

  async function sendText(text, options) {
    return sendByType("text", { text }, options)
  }

  async function sendCard(card, options) {
    return sendByType("interactive", card, options)
  }

  async function replyText(messageId, text, options) {
    return replyByType(messageId, "text", { text }, options)
  }

  async function replyCard(messageId, card, options) {
    return replyByType(messageId, "interactive", card, options)
  }

  const botCache = new Map()

  async function getBotOpenId({ apiBaseUrl, credentialsFile }) {
    const credentials = await readCredentials(credentialsFile)
    const cacheKey = `${apiBaseUrl}|${credentials.app_id}`
    const cached = botCache.get(cacheKey)
    if (cached) return cached
    const token = await tenantToken({ apiBaseUrl, credentials })
    const data = await requestJson(`${apiBaseUrl}/open-apis/bot/v3/info`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (data.code !== 0 || !data.bot?.open_id) {
      throw new LarkError(`bot info failed: ${data.msg || "unknown error"} (code ${data.code})`, {
        code: data.code,
        httpStatus: 200,
      })
    }
    botCache.set(cacheKey, data.bot.open_id)
    return data.bot.open_id
  }

  return { sendText, replyText, sendCard, replyCard, getBotOpenId, _tokenCache: tokenCache }
}

export { expandHome }
