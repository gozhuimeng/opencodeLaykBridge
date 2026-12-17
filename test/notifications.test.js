import test from "node:test"
import assert from "node:assert/strict"
import { createNotification, devicePrefix, renderNotification, truncateText } from "../src/notifications.js"

const session = {
  id: "ses_d80f89b70ffe2YigIchzJRWG1J",
  title: "修复飞书通知",
  project: "OpenCodeLarkBridge",
  directory: "/home/zephyr/Projects/Agent/AgentTool/OpenCodeLarkBridge",
}

test("devicePrefix omits device name when empty", () => {
  assert.equal(devicePrefix(""), "[opencode]")
  assert.equal(devicePrefix("   "), "[opencode]")
  assert.equal(devicePrefix("laptop"), "[opencode@laptop]")
})

test("renderNotification formats session completion with required line order", () => {
  const notification = createNotification({ type: "session.completed", deviceName: "laptop", session })
  const text = renderNotification(notification)
  assert.equal(
    text,
    [
      "[opencode@laptop] 任务完成",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )
})

test("renderNotification formats failure before session ID", () => {
  const notification = createNotification({
    type: "session.failed",
    deviceName: "",
    session,
    data: { error: "模型请求超时" },
  })
  assert.equal(
    renderNotification(notification),
    [
      "[opencode] 任务失败",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "错误：模型请求超时",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )
})

test("renderNotification formats auto-approved and pending permissions", () => {
  const auto = createNotification({
    type: "permission.asked",
    deviceName: "laptop",
    session,
    data: { autoApproved: true, action: "shell", resources: ["uv run pytest"] },
  })
  assert.equal(
    renderNotification(auto),
    [
      "[opencode@laptop] 已自动批准权限 · shell",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "资源：uv run pytest",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )

  const pending = createNotification({
    type: "permission.asked",
    deviceName: "",
    session,
    data: { autoApproved: false, action: "edit", resources: ["/a", "/b"] },
  })
  assert.equal(
    renderNotification(pending),
    [
      "[opencode] 需要权限 · edit",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "资源：",
      "- /a",
      "- /b",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )
})

test("renderNotification formats compaction started, ended, and failed", () => {
  const started = createNotification({
    type: "session.compaction.started",
    deviceName: "laptop",
    session,
    data: { reason: "manual" },
  })
  assert.equal(
    renderNotification(started),
    [
      "[opencode@laptop] 会话压缩开始 · 手动",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )

  const ended = createNotification({
    type: "session.compaction.ended",
    deviceName: "",
    session,
    data: {
      reason: "auto",
      model: "anthropic/claude-sonnet-4",
      summary: "第一行\n  第二行",
      tokens: { input: 1200, output: 300, reasoning: 50, cache: { read: 100, write: 20 } },
      cost: 0.0123,
    },
  })
  assert.equal(
    renderNotification(ended),
    [
      "[opencode] 会话压缩完成 · 自动",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "模型：anthropic/claude-sonnet-4",
      "摘要：第一行 第二行",
      "用量：输入 1200 / 输出 300 / 推理 50 / 缓存 120",
      "费用：$0.0123",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )

  const failed = createNotification({
    type: "session.compaction.failed",
    deviceName: "laptop",
    session,
    data: { reason: "auto", error: "压缩模型超时", cost: 0.001 },
  })
  assert.equal(
    renderNotification(failed),
    [
      "[opencode@laptop] 会话压缩失败 · 自动",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "错误：压缩模型超时",
      "费用：$0.001",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )
})

test("renderNotification formats interrupted reasons", () => {
  const userInterrupted = createNotification({
    type: "session.interrupted",
    deviceName: "laptop",
    session,
    data: { reason: "user" },
  })
  assert.equal(
    renderNotification(userInterrupted),
    [
      "[opencode@laptop] 任务中断 · 用户",
      "会话：修复飞书通知",
      "项目：OpenCodeLarkBridge",
      "ID：ses_d80f89b70ffe2YigIchzJRWG1J",
    ].join("\n"),
  )

  const shutdown = createNotification({
    type: "session.interrupted",
    deviceName: "",
    session,
    data: { reason: "shutdown" },
  })
  assert.match(renderNotification(shutdown), /^\[opencode\] 任务中断 · 服务关闭\n/)
})

test("renderNotification handles optional fields and unknown types safely", () => {
  const minimal = renderNotification(
    createNotification({
      type: "session.compaction.ended",
      session: { id: "ses_min", title: "  ", project: "", directory: "" },
      data: { summary: "  \n ", model: { id: "m", providerID: "p", variant: "fast" }, cost: 0, tokens: {} },
    }),
  )
  assert.equal(
    minimal,
    [
      "[opencode] 会话压缩完成",
      "会话：(未命名会话)",
      "项目：(未知项目)",
      "模型：p/m (fast)",
      "费用：$0",
      "ID：ses_min",
    ].join("\n"),
  )

  const failed = renderNotification(
    createNotification({
      type: "session.compaction.failed",
      session: { id: "ses_fail" },
      data: {},
    }),
  )
  assert.equal(
    failed,
    [
      "[opencode] 会话压缩失败",
      "会话：(未命名会话)",
      "项目：(未知项目)",
      "错误：unknown error",
      "ID：ses_fail",
    ].join("\n"),
  )

  const unknown = renderNotification({ type: "something.else", device: {}, session: {}, data: {} })
  assert.equal(
    unknown,
    ["[opencode] 通知", "会话：(未命名会话)", "项目：(未知项目)", "ID：(unknown)"].join("\n"),
  )

  const interruptedUnknown = renderNotification(
    createNotification({ type: "session.interrupted", session: { id: "ses_i" }, data: { reason: "custom-reason" } }),
  )
  assert.match(interruptedUnknown, /^\[opencode\] 任务中断 · custom-reason\n/)
})

test("truncateText limits long values", () => {
  const value = "a".repeat(1000)
  const truncated = truncateText(value, 100)
  assert.equal(truncated.length, 100)
  assert.ok(truncated.endsWith("…"))
})
