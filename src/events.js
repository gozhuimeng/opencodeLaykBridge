import { basename } from "node:path"
import { createMessageCard } from "./cards.js"
import { CONFIG_PATH, getEffectiveConfig, readConfig } from "./config.js"
import { createNotification, renderNotification } from "./notifications.js"
import { normalizeDirectory, projectHash } from "./paths.js"

function sessionDirectory(session, fallbackDirectory) {
  return session?.location?.directory || session?.directory || fallbackDirectory || ""
}

function sessionInfo(session, sessionID, fallbackDirectory) {
  const directory = sessionDirectory(session, fallbackDirectory)
  return {
    id: session?.id || sessionID || "",
    title: session?.title?.trim() || "",
    project: directory ? basename(directory) : "",
    directory,
  }
}

function errorMessage(error) {
  if (typeof error === "string" && error.trim()) return error.trim()
  if (error && typeof error === "object") {
    if (typeof error.message === "string" && error.message.trim()) return error.message.trim()
    if (typeof error.type === "string" && error.type.trim()) return error.type.trim()
  }
  return "unknown error"
}

function formatModel(model) {
  if (typeof model === "string") return model.trim()
  if (!model || typeof model !== "object") return ""
  const id = typeof model.id === "string" ? model.id.trim() : ""
  const providerID = typeof model.providerID === "string" ? model.providerID.trim() : ""
  const variant = typeof model.variant === "string" ? model.variant.trim() : ""
  const base = providerID && id ? `${providerID}/${id}` : id || providerID
  if (!base) return ""
  return variant ? `${base} (${variant})` : base
}

const SESSION_NOTIFY_EVENTS = {
  "session.execution.succeeded": {
    configKey: "completion",
    type: "session.completed",
    data: () => ({}),
  },
  "session.execution.failed": {
    configKey: "failure",
    type: "session.failed",
    data: (data) => ({ error: errorMessage(data.error) }),
  },
  "session.execution.interrupted": {
    configKey: "interrupted",
    type: "session.interrupted",
    data: (data) => ({ reason: data.reason || "" }),
  },
  "session.compaction.started": {
    configKey: "compactionStarted",
    type: "session.compaction.started",
    data: (data) => ({ reason: data.reason || "" }),
  },
  "session.compaction.ended": {
    configKey: "compactionEnded",
    type: "session.compaction.ended",
    data: (data) => ({
      reason: data.reason || "",
      model: formatModel(data.model),
      summary: typeof data.text === "string" ? data.text : "",
      tokens: data.tokens,
      cost: data.cost,
    }),
  },
  "session.compaction.failed": {
    configKey: "compactionFailed",
    type: "session.compaction.failed",
    data: (data) => ({
      reason: data.reason || "",
      error: errorMessage(data.error),
      tokens: data.tokens,
      cost: data.cost,
    }),
  },
}

export async function handleOpenCodeEvent({
  event,
  ctx,
  larkClient,
  configPath = CONFIG_PATH,
  directory,
  projectID,
  logger = console,
}) {
  if (!event || typeof event.type !== "string") return

  const localDirectory = directory ? normalizeDirectory(directory) : ""
  const lookup = async (sessionID) => {
    if (!sessionID) return undefined
    const session = await ctx.session.get({ sessionID }).catch(() => undefined)
    if (!session) return undefined
    const sessionDir = session?.location?.directory || session?.directory || ""
    if (!localDirectory || !sessionDir) return undefined
    return normalizeDirectory(sessionDir) === localDirectory ? session : undefined
  }

  const sendNotification = async (notification, effective) => {
    if (!effective?.lark?.enabled) return
    const text = renderNotification(notification)
    const options = {
      apiBaseUrl: effective.lark.apiBaseUrl,
      credentialsFile: effective.lark.credentialsFile,
    }
    try {
      if (effective.lark.useCard !== false && typeof larkClient.sendCard === "function") {
        await larkClient.sendCard(
          createMessageCard(text, { previewLines: effective.lark.cardPreviewLines }),
          options,
        )
      } else {
        await larkClient.sendText(text, options)
      }
    } catch (error) {
      logger?.error?.(`[opencode-lark-bridge] ${error?.message || "send failed"}`)
    }
  }

  if (event.type === "permission.asked") {
    const request = event.data || {}
    const sessionID = request.sessionID
    const session = await lookup(sessionID)
    if (!session) return

    let config
    try {
      config = await readConfig(configPath)
    } catch (error) {
      logger?.error?.(`[opencode-lark-bridge] ${error?.message || "config read failed"}`)
      return
    }
    const effective = getEffectiveConfig(config, {
      projectHash: projectHash(sessionDirectory(session, directory)),
      sessionID,
    })

    let autoApproved = false
    if (effective.autoApprove && request.id) {
      try {
        await ctx.permission.reply({
          sessionID,
          requestID: request.id,
          decision: "once",
        })
        autoApproved = true
      } catch (error) {
        logger?.error?.(`[opencode-lark-bridge] auto-approve failed: ${error?.message || "unknown error"}`)
      }
    }

    const shouldNotify = autoApproved ? effective.notify.autoApproved : effective.notify.permission
    if (!shouldNotify) return

    const notification = createNotification({
      type: "permission.asked",
      deviceName: effective.deviceName,
      session: sessionInfo(session, sessionID, directory),
      data: {
        requestId: request.id,
        autoApproved,
        action: request.action || "unknown",
        resources: Array.isArray(request.resources) ? request.resources : [],
      },
    })
    await sendNotification(notification, effective)
    return
  }

  const spec = SESSION_NOTIFY_EVENTS[event.type]
  if (!spec) return

  const eventData = event.data || {}
  const sessionID = eventData.sessionID
  const session = await lookup(sessionID)
  if (!session) return
  if (session.parentID) return

  let config
  try {
    config = await readConfig(configPath)
  } catch (error) {
    logger?.error?.(`[opencode-lark-bridge] ${error?.message || "config read failed"}`)
    return
  }
  const effective = getEffectiveConfig(config, {
    projectHash: projectHash(sessionDirectory(session, directory)),
    sessionID,
  })
  if (!effective.notify[spec.configKey]) return

  const notification = createNotification({
    type: spec.type,
    deviceName: effective.deviceName,
    session: sessionInfo(session, sessionID, directory),
    data: spec.data(eventData),
  })
  await sendNotification(notification, effective)
}
