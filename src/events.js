import { basename } from "node:path"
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
    try {
      await larkClient.sendText(text, {
        apiBaseUrl: effective.lark.apiBaseUrl,
        credentialsFile: effective.lark.credentialsFile,
      })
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

  if (event.type !== "session.execution.succeeded" && event.type !== "session.execution.failed") return

  const sessionID = event.data?.sessionID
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
  const succeeded = event.type === "session.execution.succeeded"
  const shouldNotify = succeeded ? effective.notify.completion : effective.notify.failure
  if (!shouldNotify) return

  const notification = createNotification({
    type: succeeded ? "session.completed" : "session.failed",
    deviceName: effective.deviceName,
    session: sessionInfo(session, sessionID, directory),
    data: succeeded ? {} : { error: event.data?.error?.message || "unknown error" },
  })
  await sendNotification(notification, effective)
}
