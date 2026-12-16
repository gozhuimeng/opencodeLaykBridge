const MAX_DETAIL_LENGTH = 800

export function truncateText(value, maxLength = MAX_DETAIL_LENGTH) {
  if (typeof value !== "string") return ""
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength - 1)}…`
}

export function devicePrefix(deviceName) {
  const name = typeof deviceName === "string" ? deviceName.trim() : ""
  return name ? `[opencode@${name}]` : "[opencode]"
}

export function createNotification({ type, deviceName, session, data = {} }) {
  return {
    schemaVersion: 1,
    type,
    createdAt: new Date().toISOString(),
    device: { name: typeof deviceName === "string" ? deviceName : "" },
    session: {
      id: session?.id || "",
      title: session?.title?.trim() || "",
      project: session?.project || "",
      directory: session?.directory || "",
    },
    data,
  }
}

function appendResources(lines, resources) {
  const list = Array.isArray(resources) ? resources.filter((item) => typeof item === "string" && item.trim()) : []
  if (list.length === 0) return
  if (list.length === 1) {
    lines.push(`资源：${truncateText(list[0])}`)
    return
  }
  lines.push("资源：")
  for (const resource of list) lines.push(`- ${truncateText(resource)}`)
}

export function renderNotification(notification) {
  const prefix = devicePrefix(notification?.device?.name)
  const session = notification?.session || {}
  const data = notification?.data || {}
  const lines = []

  if (notification?.type === "session.completed") {
    lines.push(`${prefix} 任务完成`)
  } else if (notification?.type === "session.failed") {
    lines.push(`${prefix} 任务失败`)
  } else if (notification?.type === "permission.asked") {
    const action = data.action || "unknown"
    lines.push(`${prefix} ${data.autoApproved ? "已自动批准权限" : "需要权限"} · ${action}`)
  } else {
    lines.push(`${prefix} 通知`)
  }

  lines.push(`会话：${session.title || "(未命名会话)"}`)
  lines.push(`项目：${session.project || "(未知项目)"}`)

  if (notification?.type === "session.failed") {
    lines.push(`错误：${truncateText(data.error || "unknown error")}`)
  } else if (notification?.type === "permission.asked") {
    appendResources(lines, data.resources)
  }

  lines.push(`ID：${session.id || "(unknown)"}`)
  return lines.join("\n")
}
