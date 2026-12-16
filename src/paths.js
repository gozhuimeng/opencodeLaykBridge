import { createHash } from "node:crypto"
import { realpathSync } from "node:fs"
import { homedir } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"

const configHome = process.env.XDG_CONFIG_HOME || join(homedir(), ".config")
const dataHome = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share")

export const CONFIG_ROOT = join(configHome, "opencode")
export const CONFIG_DIR = join(CONFIG_ROOT, "lark-bridge")
export const CONFIG_PATH = join(CONFIG_DIR, "config.json")
export const LEGACY_CONFIG_PATH = join(CONFIG_ROOT, "lark-bridge.json")
export const DATA_ROOT = join(dataHome, "opencode", "lark-bridge")
export const PROJECTS_PATH = join(DATA_ROOT, "projects.json")

export function expandHome(path) {
  if (path === "~") return homedir()
  if (path.startsWith("~/")) return join(homedir(), path.slice(2))
  return path
}

export function resolveConfigPath(path, configRoot = CONFIG_ROOT) {
  const expanded = expandHome(String(path || ""))
  return isAbsolute(expanded) ? expanded : join(configRoot, expanded)
}

export function normalizeDirectory(input) {
  const expanded = expandHome(String(input || ""))
  try {
    return realpathSync.native(expanded)
  } catch {
    return resolve(expanded)
  }
}

export function projectHash(directory) {
  return createHash("sha256").update(normalizeDirectory(directory), "utf8").digest("hex")
}

export function projectName(directory) {
  return basename(normalizeDirectory(directory))
}

export function shortProjectHash(hash, length = 8) {
  return String(hash || "").slice(0, length)
}
