import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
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

test("compaction and interruption notifications follow configuration switches", async () => {
  await withConfig(
    (config) => {
      config.notify.compactionStarted = true
      config.notify.compactionEnded = true
      config.notify.compactionFailed = false
      config.notify.interrupted = true
    },
    async (configPath) => {
      const { ctx } = createContext()
      const sent = []
      const larkClient = { sendText: async (text) => sent.push(text) }
      const send = (event) =>
        handleOpenCodeEvent({
          event,
          ctx,
          larkClient,
          configPath,
          directory: "/work/project-one",
          projectID: "p1",
        })

      await send({ type: "session.compaction.started", data: { sessionID: session.id, reason: "auto" } })
      await send({
        type: "session.compaction.ended",
        data: {
          sessionID: session.id,
          reason: "manual",
          text: "压缩摘要",
          model: { id: "claude-sonnet-4", providerID: "anthropic" },
          tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
          cost: 0.002,
        },
      })
      await send({
        type: "session.compaction.failed",
        data: { sessionID: session.id, reason: "auto", error: { type: "timeout", message: "压缩超时" } },
      })
      await send({ type: "session.execution.interrupted", data: { sessionID: session.id, reason: "user" } })

      assert.equal(sent.length, 3)
      assert.equal(
        sent[0],
        "[opencode@laptop] 会话压缩开始 · 自动\n会话：测试会话\n项目：project-one\nID：ses_test",
      )
      assert.equal(
        sent[1],
        [
          "[opencode@laptop] 会话压缩完成 · 手动",
          "会话：测试会话",
          "项目：project-one",
          "模型：anthropic/claude-sonnet-4",
          "摘要：压缩摘要",
          "用量：输入 100 / 输出 20",
          "费用：$0.002",
          "ID：ses_test",
        ].join("\n"),
      )
      assert.equal(
        sent[2],
        "[opencode@laptop] 任务中断 · 用户\n会话：测试会话\n项目：project-one\nID：ses_test",
      )
    },
  )
})

test("compaction failed notifies by default while started/ended/interrupted are silent by default", async () => {
  await withConfig(undefined, async (configPath) => {
    const { ctx } = createContext()
    const sent = []
    const larkClient = { sendText: async (text) => sent.push(text) }
    const send = (event) =>
      handleOpenCodeEvent({
        event,
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
        projectID: "p1",
      })

    await send({ type: "session.compaction.started", data: { sessionID: session.id, reason: "auto" } })
    await send({ type: "session.compaction.ended", data: { sessionID: session.id, reason: "auto", text: "x" } })
    await send({ type: "session.execution.interrupted", data: { sessionID: session.id, reason: "user" } })
    assert.equal(sent.length, 0)

    await send({
      type: "session.compaction.failed",
      data: { sessionID: session.id, reason: "auto", error: { type: "timeout", message: "压缩超时" } },
    })
    assert.equal(sent.length, 1)
    assert.equal(
      sent[0],
      "[opencode@laptop] 会话压缩失败 · 自动\n会话：测试会话\n项目：project-one\n错误：压缩超时\nID：ses_test",
    )
  })
})

test("compaction and interruption notifications respect session overrides", async () => {
  await withConfig(
    (config) => {
      config.notify.interrupted = false
      const hash = projectHash("/work/project-one")
      config.sessions.ses_test = {
        projectHash: hash,
        title: "测试会话",
        overrides: { notify: { interrupted: true, compactionFailed: false } },
      }
    },
    async (configPath) => {
      const { ctx } = createContext()
      const sent = []
      const larkClient = { sendText: async (text) => sent.push(text) }
      const send = (event) =>
        handleOpenCodeEvent({
          event,
          ctx,
          larkClient,
          configPath,
          directory: "/work/project-one",
          projectID: "p1",
        })

      await send({ type: "session.execution.interrupted", data: { sessionID: session.id, reason: "superseded" } })
      await send({
        type: "session.compaction.failed",
        data: { sessionID: session.id, reason: "auto", error: { type: "timeout", message: "压缩超时" } },
      })
      assert.equal(sent.length, 1)
      assert.match(sent[0], /^\[opencode@laptop\] 任务中断 · 被新请求取代\n/)
    },
  )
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

test("permission auto-approve failure and malformed events are handled safely", async () => {
  await withConfig(
    (config) => {
      config.notify.permission = true
    },
    async (configPath) => {
      const sent = []
      const logs = []
      const { ctx: baseCtx } = createContext()
      const ctx = {
        ...baseCtx,
        permission: {
          reply: async () => {
            throw new Error("reply rejected")
          },
        },
      }
      const larkClient = { sendText: async (text) => sent.push(text) }
      await handleOpenCodeEvent({
        event: { type: "permission.asked", data: { id: "per_fail", sessionID: session.id, action: "shell", resources: [] } },
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
        projectID: "p1",
        logger: { error: (line) => logs.push(line) },
      })
      assert.equal(sent.length, 1)
      assert.match(sent[0], /^\[opencode@laptop\] 需要权限 · shell\n/)
      assert.ok(logs.some((line) => line.includes("auto-approve failed") && line.includes("reply rejected")))

      await handleOpenCodeEvent({ event: undefined, ctx, larkClient, configPath, directory: "/work/project-one" })
      await handleOpenCodeEvent({ event: { type: "session.idle", data: { sessionID: session.id } }, ctx, larkClient, configPath, directory: "/work/project-one" })
      assert.equal(sent.length, 1)
    },
  )
})

test("event handling logs config read failures and respects lark.enabled", async () => {
  await withConfig(undefined, async (configPath) => {
    const logs = []
    const sent = []
    const { ctx } = createContext()
    const larkClient = { sendText: async (text) => sent.push(text) }
    await writeFile(configPath, "{ bad json")
    await handleOpenCodeEvent({
      event: { type: "permission.asked", data: { id: "per_bad", sessionID: session.id, action: "shell", resources: [] } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      logger: { error: (line) => logs.push(line) },
    })
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
      logger: { error: (line) => logs.push(line) },
    })
    assert.equal(sent.length, 0)
    assert.equal(logs.filter((line) => line.includes("无法读取配置文件")).length, 2)
  })

  await withConfig(
    (config) => {
      config.lark.enabled = false
    },
    async (configPath) => {
      const sent = []
      const { ctx } = createContext()
      const larkClient = { sendText: async (text) => sent.push(text) }
      await handleOpenCodeEvent({
        event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
      })
      assert.equal(sent.length, 0)
    },
  )
})

test("session failure falls back from string errors to error type", async () => {
  await withConfig(undefined, async (configPath) => {
    const sent = []
    const { ctx } = createContext()
    const larkClient = { sendText: async (text) => sent.push(text) }
    const send = (error) =>
      handleOpenCodeEvent({
        event: { type: "session.execution.failed", data: { sessionID: session.id, error } },
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
      })
    await send("string failure")
    await send({ type: "provider_error" })
    await send({})
    assert.equal(sent.length, 3)
    assert.match(sent[0], /错误：string failure/)
    assert.match(sent[1], /错误：provider_error/)
    assert.match(sent[2], /错误：unknown error/)
  })
})

test("notifications use cards by default and plain text when lark.useCard is disabled", async () => {
  await withConfig(undefined, async (configPath) => {
    const { ctx } = createContext()
    const cards = []
    const texts = []
    const larkClient = {
      sendCard: async (card) => cards.push(card),
      sendText: async (text) => texts.push(text),
    }
    await handleOpenCodeEvent({
      event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
      ctx,
      larkClient,
      configPath,
      directory: "/work/project-one",
    })
    assert.equal(cards.length, 1)
    assert.equal(texts.length, 0)
    assert.deepEqual(cards[0], {
      schema: "2.0",
      header: { title: { tag: "plain_text", content: "[opencode@laptop] 任务完成" } },
      body: {
        elements: [
          {
            tag: "markdown",
            content: "会话：测试会话\n项目：project-one\nID：ses_test",
          },
        ],
      },
    })
  })

  await withConfig(
    (config) => {
      config.lark.useCard = false
    },
    async (configPath) => {
      const { ctx } = createContext()
      const cards = []
      const texts = []
      const larkClient = {
        sendCard: async (card) => cards.push(card),
        sendText: async (text) => texts.push(text),
      }
      await handleOpenCodeEvent({
        event: { type: "session.execution.succeeded", data: { sessionID: session.id } },
        ctx,
        larkClient,
        configPath,
        directory: "/work/project-one",
      })
      assert.equal(cards.length, 0)
      assert.equal(texts.length, 1)
      assert.match(texts[0], /^\[opencode@laptop\] 任务完成\n/)
    },
  )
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
