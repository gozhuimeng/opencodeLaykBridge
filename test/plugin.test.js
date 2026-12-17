import test from "node:test"
import assert from "node:assert/strict"
import { createPluginSetup } from "../src/plugin.js"

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test("plugin setup forwards events, isolates handler failures, and cleans up on dispose", async () => {
  const handled = []
  const logs = []
  const inboundCalls = []
  let stopCalls = 0
  let subscribeSignal
  const larkClient = { id: "fake-lark-client" }
  const events = [{ type: "session.execution.succeeded" }, { type: "session.execution.failed" }, { type: "session.idle" }]
  const ctx = {
    location: { directory: "/work/project-one", project: { id: "p1" } },
    event: {
      subscribe: async function* ({ signal }) {
        subscribeSignal = signal
        for (const event of events) yield event
      },
    },
  }
  const setup = createPluginSetup({
    createLarkClientFn: () => larkClient,
    startInboundFn: async (options) => {
      inboundCalls.push(options)
      return () => {
        stopCalls += 1
      }
    },
    handleEvent: async (payload) => {
      handled.push({ type: payload.event.type, directory: payload.directory, projectID: payload.projectID, larkClient: payload.larkClient, ctx: payload.ctx })
      if (payload.event.type === "session.execution.failed") throw new Error("handler boom")
    },
    logger: { error: (line) => logs.push(line) },
  })

  const dispose = setup(ctx)
  await tick()
  assert.deepEqual(handled.map((item) => item.type), events.map((event) => event.type))
  assert.equal(handled[0].directory, "/work/project-one")
  assert.equal(handled[0].projectID, "p1")
  assert.equal(handled[0].larkClient, larkClient)
  assert.equal(handled[0].ctx, ctx)
  assert.equal(inboundCalls.length, 1)
  assert.equal(inboundCalls[0].larkClient, larkClient)
  assert.ok(logs.some((line) => line.includes("event handling failed") && line.includes("handler boom")))

  dispose()
  await tick()
  assert.equal(subscribeSignal.aborted, true)
  assert.equal(stopCalls, 1)
})

test("plugin setup logs inbound start failures and still shuts down cleanly", async () => {
  const logs = []
  const ctx = {
    location: {},
    event: {
      subscribe: async function* () {},
    },
  }
  const setup = createPluginSetup({
    createLarkClientFn: () => ({}),
    startInboundFn: async () => {
      throw new Error("ws down")
    },
    handleEvent: async () => {},
    logger: { error: (line) => logs.push(line) },
  })

  const dispose = setup(ctx)
  await tick()
  assert.ok(logs.some((line) => line.includes("inbound start failed") && line.includes("ws down")))
  dispose()
  await tick()
})
