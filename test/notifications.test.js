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

test("truncateText limits long values", () => {
  const value = "a".repeat(1000)
  const truncated = truncateText(value, 100)
  assert.equal(truncated.length, 100)
  assert.ok(truncated.endsWith("…"))
})
