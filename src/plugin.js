import { Plugin } from "@opencode/plugin"
import { handleOpenCodeEvent } from "./events.js"
import { startInbound } from "./inbound.js"
import { createLarkClient } from "./lark.js"

export function createPluginSetup({
  handleEvent = handleOpenCodeEvent,
  startInboundFn = startInbound,
  createLarkClientFn = createLarkClient,
  logger = console,
} = {}) {
  return function setup(ctx) {
    const controller = new AbortController()
    const larkClient = createLarkClientFn()
    const directory = ctx.location?.directory
    const projectID = ctx.location?.project?.id
    let stopInbound
    let inboundStart
    try {
      inboundStart = Promise.resolve(startInboundFn({ larkClient }))
    } catch (error) {
      inboundStart = Promise.reject(error)
    }
    const inboundReady = inboundStart
      .then((stop) => {
        stopInbound = stop
      })
      .catch((error) => {
        logger?.error?.(`[opencode-lark-bridge] inbound start failed: ${error?.message || "unknown error"}`)
      })

    ;(async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          try {
            await handleEvent({
              event,
              ctx,
              larkClient,
              directory,
              projectID,
            })
          } catch (error) {
            logger?.error?.(`[opencode-lark-bridge] event handling failed: ${error?.message || "unknown error"}`)
          }
        }
      } catch {
        // Stream ended or the plugin was disposed.
      }
    })()

    return () => {
      controller.abort()
      inboundReady.then(() => stopInbound?.()).catch(() => {})
    }
  }
}

export default Plugin.define({
  id: "opencode-lark-bridge",
  setup: createPluginSetup(),
})
