import { readFile, writeFile, rename, mkdir } from "node:fs/promises"
import { statSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { PROJECTS_PATH, expandHome, normalizeDirectory, projectHash, shortProjectHash } from "./paths.js"

export class ProjectError extends Error {
  constructor(message) {
    super(message)
    this.name = "ProjectError"
  }
}

const writeQueues = new Map()

function enqueue(path, fn) {
  const previous = writeQueues.get(path) || Promise.resolve()
  const next = previous.then(fn, fn)
  const cleanup = next.catch(() => {})
  writeQueues.set(path, cleanup)
  cleanup.finally(() => {
    if (writeQueues.get(path) === cleanup) writeQueues.delete(path)
  })
  return next
}

function normalizeHistoryEntry(entry) {
  if (entry === null || typeof entry !== "object") return undefined
  return structuredClone(entry)
}

function normalizeProjectEntry(entry) {
  if (entry === null || typeof entry !== "object") return undefined
  const history = Array.isArray(entry.history) ? entry.history.map(normalizeHistoryEntry).filter(Boolean) : []
  return {
    directory: typeof entry.directory === "string" ? entry.directory : "",
    name: typeof entry.name === "string" ? entry.name : "",
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
    updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
    history,
  }
}

export async function readProjectsRegistry(projectsPath = PROJECTS_PATH) {
  try {
    const parsed = JSON.parse(await readFile(projectsPath, "utf8"))
    const projects = {}
    if (parsed?.projects && typeof parsed.projects === "object") {
      for (const [hash, entry] of Object.entries(parsed.projects)) {
        const normalized = normalizeProjectEntry(entry)
        if (!normalized || !normalized.directory) continue
        projects[hash.toLowerCase()] = normalized
      }
    }
    return { schemaVersion: 1, projects }
  } catch (error) {
    if (error?.code === "ENOENT") return { schemaVersion: 1, projects: {} }
    throw new ProjectError(`无法读取项目登记文件 ${projectsPath}: ${error?.message || "unknown error"}`)
  }
}

export async function writeProjectsRegistry(registry, projectsPath = PROJECTS_PATH) {
  const ordered = {
    schemaVersion: 1,
    projects: Object.fromEntries(
      Object.entries(registry.projects || {})
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([hash, entry]) => [
          hash,
          {
            directory: entry.directory,
            name: entry.name,
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            history: Array.isArray(entry.history) ? entry.history : [],
          },
        ]),
    ),
  }
  const directory = dirname(projectsPath)
  try {
    await mkdir(directory, { recursive: true })
    const tempPath = join(directory, `.projects.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`)
    await writeFile(tempPath, `${JSON.stringify(ordered, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    await rename(tempPath, projectsPath)
  } catch (error) {
    throw new ProjectError(`无法写入项目登记文件 ${projectsPath}: ${error?.message || "unknown error"}`)
  }
}

function formatCandidates(entries) {
  return entries
    .map((entry) => `- #${shortProjectHash(entry.hash)} ${entry.name || basename(entry.directory)} (${entry.directory})`)
    .join("\n")
}

export function createProjectRegistry({ projectsPath = PROJECTS_PATH, now = () => new Date().toISOString() } = {}) {
  async function load() {
    return readProjectsRegistry(projectsPath)
  }

  async function save(registry) {
    return writeProjectsRegistry(registry, projectsPath)
  }

  async function ensure(directory) {
    const normalized = normalizeDirectory(directory)
    const hash = projectHash(normalized)
    return enqueue(projectsPath, async () => {
      const registry = await load()
      const existing = registry.projects[hash]
      if (existing) {
        if (normalizeDirectory(existing.directory) !== normalized) {
          throw new ProjectError(`项目 hash 冲突：#${shortProjectHash(hash)} 已对应目录 ${existing.directory}`)
        }
        return { hash, directory: existing.directory, name: existing.name || basename(existing.directory), record: existing }
      }
      const timestamp = now()
      const entry = {
        directory: normalized,
        name: basename(normalized),
        createdAt: timestamp,
        updatedAt: timestamp,
        history: [],
      }
      registry.projects[hash] = entry
      await save(registry)
      return { hash, directory: entry.directory, name: entry.name, record: entry }
    })
  }

  async function list() {
    const registry = await load()
    return Object.entries(registry.projects).map(([hash, entry]) => ({ hash, ...entry }))
  }

  async function lookupHashPrefix(prefix) {
    const cleaned = String(prefix || "").replace(/^#/, "").trim().toLowerCase()
    if (!/^[0-9a-f]{4,64}$/.test(cleaned)) throw new ProjectError(`无效的项目 hash 引用：${prefix}`)
    const registry = await load()
    const matches = Object.entries(registry.projects)
      .filter(([hash]) => hash.startsWith(cleaned))
      .map(([hash, entry]) => ({ hash, ...entry }))
    if (matches.length === 0) throw new ProjectError(`未找到项目：#${cleaned}`)
    if (matches.length > 1) throw new ProjectError(`项目 hash 引用 “#${cleaned}” 匹配到多个项目：\n${formatCandidates(matches)}`)
    return matches[0]
  }

  async function findByDirectory(directory) {
    const normalized = normalizeDirectory(directory)
    const directHash = projectHash(normalized)
    const registry = await load()
    const direct = registry.projects[directHash]
    if (direct) return { hash: directHash, ...direct }
    for (const [hash, entry] of Object.entries(registry.projects)) {
      if (normalizeDirectory(entry.directory) === normalized) return { hash, ...entry }
    }
    return undefined
  }

  async function findByName(name) {
    const lower = String(name || "").trim().toLowerCase()
    if (!lower) return []
    const registry = await load()
    return Object.entries(registry.projects)
      .filter(([, entry]) => (entry.name || "").toLowerCase() === lower || basename(entry.directory).toLowerCase() === lower)
      .map(([hash, entry]) => ({ hash, ...entry }))
  }

  async function moveProject(oldHash, newDirectory) {
    const normalizedNew = normalizeDirectory(newDirectory)
    let stat
    try {
      stat = statSync(normalizedNew)
    } catch {
      throw new ProjectError(`目标目录不存在：${normalizedNew}`)
    }
    if (!stat.isDirectory()) throw new ProjectError(`目标路径不是目录：${normalizedNew}`)
    const newHash = projectHash(normalizedNew)

    return enqueue(projectsPath, async () => {
      const registry = await load()
      const oldEntry = registry.projects[oldHash]
      if (!oldEntry) throw new ProjectError(`未找到旧项目记录：#${shortProjectHash(oldHash)}`)
      if (oldHash === newHash) {
        return {
          unchanged: true,
          oldHash,
          newHash,
          oldDirectory: oldEntry.directory,
          newDirectory: normalizedNew,
          record: oldEntry,
        }
      }
      if (registry.projects[newHash]) {
        throw new ProjectError(`目标目录已有项目记录：#${shortProjectHash(newHash)} (${registry.projects[newHash].directory})`)
      }
      const timestamp = now()
      const oldName = oldEntry.name || basename(oldEntry.directory)
      const newName = basename(normalizedNew)
      const history = Array.isArray(oldEntry.history) ? [...oldEntry.history] : []
      history.push({
        type: "move",
        from: { hash: oldHash, directory: oldEntry.directory, name: oldName },
        to: { hash: newHash, directory: normalizedNew, name: newName },
        changedAt: timestamp,
        source: "config move-project",
      })
      const newEntry = {
        directory: normalizedNew,
        name: newName,
        createdAt: oldEntry.createdAt || timestamp,
        updatedAt: timestamp,
        history,
      }
      delete registry.projects[oldHash]
      registry.projects[newHash] = newEntry
      await save(registry)
      return {
        unchanged: false,
        oldHash,
        oldDirectory: oldEntry.directory,
        oldName,
        newHash,
        newDirectory: normalizedNew,
        newName,
        record: newEntry,
        historyEntry: history[history.length - 1],
      }
    })
  }

  return { load, ensure, list, lookupHashPrefix, findByDirectory, findByName, moveProject }
}

function normalizeSessionForProject(session, project) {
  return {
    ...session,
    project: {
      hash: project.hash,
      directory: project.directory,
      name: project.name,
    },
    projectHash: project.hash,
  }
}

export function createProjectResolver({ registry, opencodeResolver } = {}) {
  if (!registry) throw new Error("createProjectResolver requires registry")

  async function resolveProject(ref) {
    const text = String(ref ?? "").trim()
    if (!text) throw new ProjectError("项目引用不能为空")

    if (text.startsWith("#")) {
      return registry.lookupHashPrefix(text)
    }

    if (/^[0-9a-f]{8,64}$/i.test(text)) {
      try {
        return await registry.lookupHashPrefix(text)
      } catch (error) {
        if (/匹配到多个项目/.test(error?.message || "")) throw error
      }
    }

    const expanded = expandHome(text)
    const looksLikePath = text.startsWith("/") || text.startsWith("~") || text.startsWith(".")
    if (looksLikePath) {
      const normalized = normalizeDirectory(expanded)
      let stat
      try {
        stat = statSync(normalized)
      } catch {
        const existing = await registry.findByDirectory(normalized)
        if (existing) return existing
        throw new ProjectError(`项目目录不存在：${normalized}`)
      }
      if (!stat.isDirectory()) throw new ProjectError(`项目路径不是目录：${normalized}`)
      return registry.ensure(normalized)
    }

    const registryMatches = await registry.findByName(text)
    if (registryMatches.length === 1) return registryMatches[0]
    if (registryMatches.length > 1) {
      throw new ProjectError(`项目引用 “${text}” 匹配到多个项目：\n${formatCandidates(registryMatches)}`)
    }

    if (opencodeResolver?.resolveProject) {
      try {
        const project = await opencodeResolver.resolveProject(text)
        if (!project?.directory) throw new Error("empty project directory")
        return registry.ensure(project.directory)
      } catch (error) {
        throw new ProjectError(error?.message || `未知项目：${text}`)
      }
    }
    throw new ProjectError(`未知项目：${text}`)
  }

  async function resolveSession(ref) {
    if (!opencodeResolver?.resolveSession) throw new ProjectError("会话解析器不可用")
    const session = await opencodeResolver.resolveSession(ref)
    const directory = session.project?.directory || session.projectDirectory || session.directory
    if (!directory) throw new ProjectError(`无法确定会话目录：${session.id}`)
    const project = await registry.ensure(directory)
    return normalizeSessionForProject(session, project)
  }

  return { resolveProject, resolveSession }
}
