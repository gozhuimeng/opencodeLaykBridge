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

const REASON_LABELS = {
  auto: "自动",
  manual: "手动",
  user: "用户",
  shutdown: "服务关闭",
  superseded: "被新请求取代",
  inactivity: "长时间无活动",
}

function reasonText(reason) {
  const raw = typeof reason === "string" ? reason.trim() : ""
  if (!raw) return ""
  return REASON_LABELS[raw] || raw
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

function formatUsage(tokens) {
  if (!tokens || typeof tokens !== "object") return ""
  const parts = []
  if (Number.isFinite(tokens.input)) parts.push(`输入 ${tokens.input}`)
  if (Number.isFinite(tokens.output)) parts.push(`输出 ${tokens.output}`)
  if (Number.isFinite(tokens.reasoning) && tokens.reasoning > 0) parts.push(`推理 ${tokens.reasoning}`)
  const cacheRead = Number.isFinite(tokens.cache?.read) ? tokens.cache.read : 0
  const cacheWrite = Number.isFinite(tokens.cache?.write) ? tokens.cache.write : 0
  if (cacheRead || cacheWrite) parts.push(`缓存 ${cacheRead + cacheWrite}`)
  return parts.join(" / ")
}

function formatCost(cost) {
  if (typeof cost !== "number" || !Number.isFinite(cost)) return ""
  return `$${cost.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`
}

function flattenText(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""
}

function appendUsageAndCost(lines, data) {
  const usage = formatUsage(data.tokens)
  if (usage) lines.push(`用量：${usage}`)
  const cost = formatCost(data.cost)
  if (cost) lines.push(`费用：${cost}`)
}

function notificationTitle(notification) {
  const data = notification?.data || {}
  const withReason = (base) => {
    const reason = reasonText(data.reason)
    return reason ? `${base} · ${reason}` : base
  }
  switch (notification?.type) {
    case "session.completed":
      return "任务完成"
    case "session.failed":
      return "任务失败"
    case "session.interrupted":
      return withReason("任务中断")
    case "session.compaction.started":
      return withReason("会话压缩开始")
    case "session.compaction.ended":
      return withReason("会话压缩完成")
    case "session.compaction.failed":
      return withReason("会话压缩失败")
    case "permission.asked": {
      const action = data.action || "unknown"
      return `${data.autoApproved ? "已自动批准权限" : "需要权限"} · ${action}`
    }
    default:
      return "通知"
  }
}

export function renderNotification(notification) {
  const prefix = devicePrefix(notification?.device?.name)
  const session = notification?.session || {}
  const data = notification?.data || {}
  const lines = [`${prefix} ${notificationTitle(notification)}`]

  lines.push(`会话：${session.title || "(未命名会话)"}`)
  lines.push(`项目：${session.project || "(未知项目)"}`)

  if (notification?.type === "session.failed" || notification?.type === "session.compaction.failed") {
    lines.push(`错误：${truncateText(data.error || "unknown error")}`)
  } else if (notification?.type === "permission.asked") {
    appendResources(lines, data.resources)
  }

  if (notification?.type === "session.compaction.ended" || notification?.type === "session.compaction.failed") {
    const model = formatModel(data.model)
    if (model) lines.push(`模型：${model}`)
    if (notification?.type === "session.compaction.ended") {
      const summary = flattenText(data.summary)
      if (summary) lines.push(`摘要：${truncateText(summary)}`)
    }
    appendUsageAndCost(lines, data)
  }

  lines.push(`ID：${session.id || "(unknown)"}`)
  return lines.join("\n")
}
