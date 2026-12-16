import { readFile } from "node:fs/promises"
import { basename, join } from "node:path"
import { homedir } from "node:os"
import { expandHome } from "./config.js"

const DEFAULT_TIMEOUT_MS = 8000
const MAX_SESSION_SCAN = 500

export class OpenCodeError extends Error {
  constructor(message) {
    super(message)
    this.name = "OpenCodeError"
  }
}

export function resolveServiceFile() {
  const stateHome = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state")
  return join(stateHome, "opencode", "service.json")
}

export function normalizeServiceUrl(url) {
  const parsed = new URL(url)
  if (parsed.hostname === "0.0.0.0" || parsed.hostname === "::" || parsed.hostname === "[::]") {
    parsed.hostname = "127.0.0.1"
  }
  return parsed.toString().replace(/\/+$/, "")
}

export async function readServiceRegistration(serviceFile = resolveServiceFile()) {
  let parsed
  try {
    parsed = JSON.parse(await readFile(serviceFile, "utf8"))
  } catch (error) {
    throw new OpenCodeError(`无法读取 OpenCode 服务注册信息：${error?.message || "read failed"}`)
  }
  if (!parsed?.url || !parsed?.password) throw new OpenCodeError("OpenCode 服务注册信息缺少 url 或 password")
  return { url: normalizeServiceUrl(parsed.url), password: parsed.password }
}

export function createOpenCodeClient({ serviceFile, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  let registrationPromise

  async function registration() {
    if (!registrationPromise) registrationPromise = readServiceRegistration(serviceFile)
    return registrationPromise
  }

  async function requestJson(path, { method = "GET", body, query } = {}) {
    const { url, password } = await registration()
    const target = new URL(`${url}${path}`)
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined && value !== null) target.searchParams.set(key, String(value))
      }
    }
    let response
    try {
      response = await fetchImpl(target, {
        method,
        headers: {
          Authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
          ...(body !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new OpenCodeError(`OpenCode API request failed: ${error?.message || "network error"}`)
    }
    let payload = undefined
    try {
      const text = await response.text()
      payload = text ? JSON.parse(text) : undefined
    } catch {
      payload = undefined
    }
    if (!response.ok) {
      const message = payload?.error?.message || payload?.message || `HTTP ${response.status}`
      throw new OpenCodeError(`${message} (HTTP ${response.status})`)
    }
    return payload
  }

  async function listProjects() {
    const payload = await requestJson("/api/project")
    const projects = Array.isArray(payload) ? payload : payload?.data
    return Array.isArray(projects) ? projects : []
  }

  async function listSessions({ limit = 50, order = "desc", parentID = "null", cursor } = {}) {
    const payload = await requestJson("/api/session", {
      query: { limit, order, parentID, ...(cursor ? { cursor } : {}) },
    })
    return {
      data: Array.isArray(payload?.data) ? payload.data : [],
      cursor: payload?.cursor,
    }
  }

  async function listAllSessions(max = MAX_SESSION_SCAN) {
    const sessions = []
    let cursor
    while (sessions.length < max) {
      const page = await listSessions({ limit: Math.min(100, max - sessions.length), cursor })
      sessions.push(...page.data)
      if (!page.cursor?.next || page.data.length === 0) break
      cursor = page.cursor.next
    }
    return sessions
  }

  async function getSession(sessionID) {
    const payload = await requestJson(`/api/session/${encodeURIComponent(sessionID)}`)
    return payload?.data ?? payload
  }

  async function listActiveSessions() {
    const payload = await requestJson("/api/session/active")
    const data = payload?.data ?? payload
    return data && typeof data === "object" ? data : {}
  }

  async function promptSession(sessionID, text) {
    const payload = await requestJson(`/api/session/${encodeURIComponent(sessionID)}/prompt`, {
      method: "POST",
      body: { text },
    })
    return payload?.data ?? payload
  }

  async function interruptSession(sessionID) {
    const payload = await requestJson(`/api/session/${encodeURIComponent(sessionID)}/interrupt`, {
      method: "POST",
    })
    return payload?.data ?? payload
  }

  return {
    listProjects,
    listSessions,
    listAllSessions,
    getSession,
    listActiveSessions,
    promptSession,
    interruptSession,
  }
}

function projectInfo(project) {
  const directory = project?.canonical || project?.directory || ""
  return {
    id: project.id,
    name: directory ? basename(directory) : project.id,
    directory,
  }
}

function candidateProjectText(project) {
  return `${project.name} (${project.id.slice(0, 8)}… ${project.directory})`
}

function candidateSessionText(session) {
  return `${session.title || "(未命名会话)"} (${session.id})`
}

export function createOpenCodeResolver(client) {
  async function resolveProject(ref) {
    const projects = (await client.listProjects()).map(projectInfo)
    const query = String(ref || "").trim()
    if (!query) throw new OpenCodeError("项目引用不能为空")
    const lower = query.toLowerCase()
    const expanded = query.startsWith("~") ? expandHome(query) : query
    const matches = projects.filter((project) => {
      if (project.id === query) return true
      if (project.name.toLowerCase() === lower) return true
      if (project.directory === expanded) return true
      if (query.length >= 4 && project.id.toLowerCase().startsWith(lower)) return true
      return false
    })
    const unique = [...new Map(matches.map((project) => [project.id, project])).values()]
    if (unique.length === 0) throw new OpenCodeError(`未知项目：${query}`)
    if (unique.length > 1) {
      throw new OpenCodeError(`项目引用 "${query}" 匹配到多个项目：\n${unique.map((project) => `- ${candidateProjectText(project)}`).join("\n")}`)
    }
    return unique[0]
  }

  async function sessionWithProject(session, projects) {
    const directory = session.location?.directory || session.directory || ""
    let project = projects.find((item) => item.id === session.projectID)
    if (!project) {
      project = {
        id: session.projectID || "",
        name: directory ? basename(directory) : "",
        directory,
      }
    }
    return {
      id: session.id,
      projectID: session.projectID || project.id,
      title: session.title || "",
      directory,
      project,
      raw: session,
    }
  }

  async function resolveSession(ref) {
    const query = String(ref || "").trim()
    if (!query) throw new OpenCodeError("会话引用不能为空")
    const projects = (await client.listProjects()).map(projectInfo)

    if (query.startsWith("ses_")) {
      try {
        const session = await client.getSession(query)
        if (session?.id) return sessionWithProject(session, projects)
      } catch (error) {
        if (!/HTTP 404/.test(error?.message || "")) throw error
      }
    }

    let sessions
    try {
      sessions = await client.listAllSessions()
    } catch (error) {
      throw new OpenCodeError(`无法获取会话列表：${error?.message || "unknown error"}`)
    }
    const lower = query.toLowerCase()
    const matches = sessions.filter((session) => {
      if (session.id === query) return true
      if (query.length >= 4 && session.id.toLowerCase().includes(lower)) return true
      return false
    })
    const unique = [...new Map(matches.map((session) => [session.id, session])).values()]
    if (unique.length === 0) throw new OpenCodeError(`未知会话：${query}`)
    if (unique.length > 1) {
      throw new OpenCodeError(`会话引用 "${query}" 匹配到多个会话：\n${unique.map((session) => `- ${candidateSessionText(session)}`).join("\n")}`)
    }
    return sessionWithProject(unique[0], projects)
  }

  async function listSessionsForDisplay(limit = 10) {
    const safeLimit = Math.max(1, Math.min(50, Number(limit) || 10))
    const [page, active, projects] = await Promise.all([
      client.listSessions({ limit: safeLimit, order: "desc", parentID: "null" }),
      client.listActiveSessions().catch(() => ({})),
      client.listProjects().catch(() => []),
    ])
    const projectMap = new Map(projects.map((project) => [project.id, projectInfo(project)]))
    return page.data.map((session) => {
      const directory = session.location?.directory || ""
      const project = projectMap.get(session.projectID) || { id: session.projectID || "", name: directory ? basename(directory) : "", directory }
      const running = Boolean(active?.[session.id]?.type === "running" || active?.[session.id] === "running")
      return {
        id: session.id,
        title: session.title || "",
        projectID: session.projectID || project.id,
        projectName: project.name || "",
        status: running ? "running" : "idle",
        updatedAt: session.time?.updated || session.time?.created || 0,
      }
    })
  }

  return {
    resolveProject,
    resolveSession,
    listSessions: listSessionsForDisplay,
    promptSession: (sessionID, text) => client.promptSession(sessionID, text),
    interruptSession: (sessionID) => client.interruptSession(sessionID),
  }
}
