import test from "node:test"
import assert from "node:assert/strict"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  CONFIG_ROOT,
  expandHome,
  normalizeDirectory,
  projectHash,
  resolveConfigPath,
  shortProjectHash,
} from "../src/paths.js"

test("path helpers expand home and resolve config paths", () => {
  const home = homedir()
  assert.equal(expandHome("~"), home)
  assert.equal(expandHome("~/secret.json"), join(home, "secret.json"))
  assert.equal(expandHome("/abs/path"), "/abs/path")
  assert.equal(resolveConfigPath("secrets/lark.json"), join(CONFIG_ROOT, "secrets", "lark.json"))
  assert.equal(resolveConfigPath("~/lark.json"), join(home, "lark.json"))
  assert.equal(resolveConfigPath("/abs/lark.json"), "/abs/lark.json")
  assert.equal(shortProjectHash("abcdef1234567890"), "abcdef12")
  assert.equal(shortProjectHash("abcdef1234567890", 4), "abcd")
  assert.equal(shortProjectHash("", 8), "")
})

test("directory normalization falls back to resolved path for missing directories", () => {
  const missing = join(homedir(), "__lark_bridge_missing_directory__")
  assert.equal(normalizeDirectory(missing), missing)
  assert.equal(projectHash(missing), projectHash(missing))
  assert.match(projectHash(missing), /^[0-9a-f]{64}$/)
})
