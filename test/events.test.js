import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDefaultConfig, writeConfig } from "../src/config.js"
import { projectHash } from "../src/paths.js"
import { handleOpenCodeEvent } from "../src/events.js"

const session = {
  id: "ses_test",
  projectID: "p1",
  title: "测试会话",
  location: { directory: "/work/project-one" },
}

function createContext(overrides = {}) {
  const replies = []
  const ctx = {
    session: {
      get: async ({ sessionID }) => (sessionID === session.id ? session : undefined),
    },
    permission: {
      reply: async (payload) => {
        replies.push(payload)
      },
    },
  }
  return { ctx: { ...ctx, ...overrides }, replies }
}

async function withConfig(mutator, fn) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-events-"))
  try {
    const path = join(dir, "lark-bridge.json")
    const config = createDefaultConfig()
    config.deviceName = "laptop"
    config.autoApprove = true
    config.lark.enabled = true
    mutator?.(config)
    await writeConfig(config, path)
    await fn(path)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("permission.asked auto-approves once and sends no notification by default", async () => {
  await withConfig(undefined, async (configPath) => {
    const { ctx, replies } = createContext()
    const sent = []
    const larkClient = { sendText: async (text) => sent.push(text) }
    await handleOpenCodeEvent({
      event: {
        type: "permission.asked",
        data: { id: "per_1", sessionID: session.id, action: "shell", resources: ["uv run pytest"] },
      },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
    })
    assert.deepEqual(replies, [{ sessionID: "ses_test", requestID: "per_1", decision: "once" }])
    assert.equal(sent.length, 0)
  })
})

test("permission.asked sends audit notification when notify.autoApproved is enabled", async () => {
  await withConfig(
    (config) => {
      config.notify.autoApproved = true
    },
    async (configPath) => {
      const { ctx, replies } = createContext()
      const sent = []
      const larkClient = { sendText: async (text) => sent.push(text) }
      await handleOpenCodeEvent({
        event: {
          type: "permission.asked",
          data: { id: "per_1", sessionID: session.id, action: "shell", resources: ["uv run pytest"] },
        },
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
        projectID: "p1",
      })
      assert.equal(replies.length, 1)
      assert.equal(sent.length, 1)
      assert.match(sent[0], /^\[opencode@laptop\] 已自动批准权限 · shell\n会话：测试会话\n项目：project-one\n资源：uv run pytest\nID：ses_test$/)
    },
  )
})

test("permission.asked respects session override and project/global fallback", async () => {
  await withConfig(
    (config) => {
      config.autoApprove = false
      config.notify.permission = true
      const hash = projectHash("/work/project-one")
      config.projects[hash] = { overrides: { autoApprove: true } }
      config.sessions.ses_test = { projectHash: hash, title: "测试会话", overrides: { autoApprove: false } }
    },
    async (configPath) => {
      const { ctx, replies } = createContext()
      const sent = []
      const larkClient = { sendText: async (text) => sent.push(text) }
      await handleOpenCodeEvent({
        event: {
          type: "permission.asked",
          data: { id: "per_2", sessionID: session.id, action: "edit", resources: ["/a"] },
        },
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
        projectID: "p1",
      })
      assert.equal(replies.length, 0)
      assert.equal(sent.length, 1)
      assert.match(sent[0], /^\[opencode@laptop\] 需要权限 · edit/)
    },
  )
})

test("session completion and failure notifications include device/session/project", async () => {
  await withConfig(undefined, async (configPath) => {
    const { ctx } = createContext()
    const sent = []
    const larkClient = { sendText: async (text) => sent.push(text) }
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
    })
    await handleOpenCodeEvent({
      event: { type: "session.execution.failed", data: { sessionID: session.id, error: { message: "boom" } } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
    })
    assert.equal(sent.length, 2)
    assert.equal(
      sent[0],
      "[opencode@laptop] 任务完成\n会话：测试会话\n项目：project-one\nID：ses_test",
    )
    assert.equal(
      sent[1],
      "[opencode@laptop] 任务失败\n会话：测试会话\n项目：project-one\n错误：boom\nID：ses_test",
    )
  })
})

test("child sessions and mismatched locations are ignored", async () => {
  await withConfig(undefined, async (configPath) => {
    const { ctx } = createContext()
    const sent = []
    const larkClient = { sendText: async (text) => sent.push(text) }
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
      ctx,
      larkClient,
      configPath,
      directory: "/other",
      projectID: "other",
    })
    const childSession = { ...session, parentID: "ses_parent" }
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
      ctx: {
        ...ctx,
        session: { get: async () => childSession },
      },
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
    })
    assert.equal(sent.length, 0)
  })
})

test("sessions with a legacy projectID are still handled by matching directory", async () => {
  await withConfig(undefined, async (configPath) => {
    const legacySession = { ...session, projectID: "legacy_project_id" }
    const { ctx } = createContext({
      session: { get: async ({ sessionID }) => (sessionID === legacySession.id ? legacySession : undefined) },
    })
    const sent = []
    const larkClient = { sendText: async (text) => sent.push(text) }
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: legacySession.id } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
    })
    assert.equal(sent.length, 1)
    assert.match(sent[0], /^\[opencode@laptop\] 任务完成/)

    const { ctx: permissionCtx, replies } = createContext({
      session: { get: async ({ sessionID }) => (sessionID === legacySession.id ? legacySession : undefined) },
    })
    await handleOpenCodeEvent({
      event: {
        type: "permission.asked",
        data: { id: "per_legacy", sessionID: legacySession.id, action: "edit", resources: ["/a"] },
      },
      ctx: permissionCtx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
    })
    assert.deepEqual(replies, [{ sessionID: "ses_test", requestID: "per_legacy", decision: "once" }])
  })
})

test("notification failures do not throw", async () => {
  await withConfig(undefined, async (configPath) => {
    const { ctx } = createContext()
    const logs = []
    const larkClient = {
      sendText: async () => {
        throw new Error("network down")
      },
    }
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      projectID: "p1",
      logger: { error: (line) => logs.push(line) },
    })
    assert.ok(logs.some((line) => line.includes("network down")))
  })
})
