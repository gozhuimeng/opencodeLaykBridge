import { Plugin } from "@opencode/plugin"
import { handleOpenCodeEvent } from "./events.js"
import { createLarkClient } from "./lark.js"

export default Plugin.define({
  id: "opencode-lark-bridge",
  setup(ctx) {
    const controller = new AbortController()
    const larkClient = createLarkClient()
    const directory = ctx.location?.directory
    const projectID = ctx.location?.project?.id

    ;(async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          try {
            await handleOpenCodeEvent({
              event,
              ctx,
              larkClient,
              directory,
              projectID,
            })
          } catch (error) {
            console.error(`[opencode-lark-bridge] event handling failed: ${error?.message || "unknown error"}`)
          }
        }
      } catch {
        // Stream ended or the plugin was disposed.
      }
    })()

    return () => controller.abort()
  },
})
