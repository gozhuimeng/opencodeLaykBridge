import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  CONFIG_FIELDS,
  ConfigError,
  createDefaultConfig,
  getConfigValueInfo,
  getEffectiveConfig,
  normalizeConfig,
  parseConfigValue,
  readConfig,
  resetConfigValue,
  setConfigValue,
  describeConfigField,
  resolveConfigKey,
  writeConfig,
} from "../src/config.js"
import { projectHash } from "../src/paths.js"

const p1 = "/tmp/lark-bridge-project-one"
const p2 = "/tmp/lark-bridge-project-two"
const p1Hash = projectHash(p1)
const p2Hash = projectHash(p2)

test("normalizeConfig migrates legacy fields and legacy project directories", () => {
  const config = normalizeConfig({
    autoApprove: true,
    permission: false,
    completion: false,
    failure: true,
    lark: { enabled: true, apiBaseUrl: "https://open.feishu.cn/" },
    projects: {
      oldprojectid: {
        name: "P1",
        directory: p1,
        overrides: { autoApprove: false },
      },
    },
  })
  assert.equal(config.configVersion, 2)
  assert.equal(config.autoApprove, true)
  assert.deepEqual(config.notify, {
    permission: false,
    autoApproved: false,
    completion: false,
    failure: true,
    compactionStarted: false,
    compactionEnded: false,
    compactionFailed: true,
    interrupted: false,
  })
  assert.equal(config.lark.apiBaseUrl, "https://open.feishu.cn")
  assert.equal(config.lark.useCard, true)
  assert.equal(config.lark.cardPreviewLines, 4)
  assert.deepEqual(config.inbound, {
    enabled: false,
    allowedOpenIds: [],
    allowedChatIds: [],
    allowConfigChanges: true,
  })
  assert.deepEqual(config.projects, { [p1Hash]: { overrides: { autoApprove: false } } })
})

test("getEffectiveConfig merges global, project hash, then session", () => {
  const config = createDefaultConfig()
  config.autoApprove = false
  config.projects[p1Hash] = {
    overrides: { autoApprove: true, notify: { autoApproved: true } },
  }
  config.sessions.s1 = {
    projectHash: p1Hash,
    title: "Session One",
    overrides: { autoApprove: false, notify: { completion: false } },
  }
  const globalConfig = getEffectiveConfig(config)
  assert.equal(globalConfig.autoApprove, false)
  assert.equal(globalConfig.notify.autoApproved, false)
  const projectConfig = getEffectiveConfig(config, { projectHash: p1Hash })
  assert.equal(projectConfig.autoApprove, true)
  assert.equal(projectConfig.notify.autoApproved, true)
  assert.equal(projectConfig.notify.completion, true)
  const sessionConfig = getEffectiveConfig(config, { projectHash: p1Hash, sessionID: "s1" })
  assert.equal(sessionConfig.autoApprove, false)
  assert.equal(sessionConfig.notify.autoApproved, true)
  assert.equal(sessionConfig.notify.completion, false)
})

test("getConfigValueInfo reports effective value, source, and chain", () => {
  const config = createDefaultConfig()
  config.projects[p1Hash] = { overrides: { notify: { autoApproved: true } } }
  config.sessions.s1 = { projectHash: p1Hash, title: "S1", overrides: { notify: { autoApproved: false } } }
  const globalInfo = getConfigValueInfo(config, "notify.autoApproved")
  assert.equal(globalInfo.value, false)
  assert.equal(globalInfo.source, "global")
  assert.equal(globalInfo.chain.length, 1)
  const projectInfo = getConfigValueInfo(config, "notify.autoApproved", { projectHash: p1Hash })
  assert.equal(projectInfo.value, true)
  assert.equal(projectInfo.source, "project")
  assert.equal(projectInfo.chain.length, 2)
  const sessionInfo = getConfigValueInfo(config, "notify.autoApproved", { projectHash: p1Hash, sessionID: "s1" })
  assert.equal(sessionInfo.value, false)
  assert.equal(sessionInfo.source, "session")
  assert.equal(sessionInfo.chain.length, 3)
  const inherited = getConfigValueInfo(config, "notify.completion", { projectHash: p1Hash, sessionID: "s1" })
  assert.equal(inherited.source, "global")
  assert.equal(inherited.value, true)
})

test("parseConfigValue validates each type", () => {
  assert.equal(parseConfigValue("autoApprove", "on"), true)
  assert.equal(parseConfigValue("notify.completion", "0"), false)
  assert.throws(() => parseConfigValue("autoApprove", "maybe"), ConfigError)
  assert.equal(parseConfigValue("deviceName", "  my laptop  "), "my laptop")
  assert.equal(parseConfigValue("deviceName", '""'), "")
  assert.deepEqual(parseConfigValue("inbound.allowedOpenIds", "ou_1, ou_2,ou_1"), ["ou_1", "ou_2"])
  assert.deepEqual(parseConfigValue("inbound.allowedOpenIds", "[]"), [])
})

test("setConfigValue and resetConfigValue handle global, project hash, and session scopes", () => {
  const config = createDefaultConfig()
  const globalSet = setConfigValue(config, { scope: "global", key: "autoApprove", value: true })
  assert.equal(globalSet.changed, true)
  assert.equal(config.autoApprove, true)
  const noChange = setConfigValue(config, { scope: "global", key: "autoApprove", value: true })
  assert.equal(noChange.changed, false)

  const projectSet = setConfigValue(config, { scope: "project", key: "autoApprove", value: false, projectHash: p1Hash })
  assert.equal(projectSet.changed, true)
  assert.equal(config.projects[p1Hash].overrides.autoApprove, false)
  assert.equal(getEffectiveConfig(config, { projectHash: p1Hash }).autoApprove, false)

  const sessionSet = setConfigValue(config, {
    scope: "session",
    key: "notify.completion",
    value: false,
    projectHash: p1Hash,
    session: { id: "s1", projectHash: p1Hash, title: "S1" },
  })
  assert.equal(sessionSet.changed, true)
  assert.deepEqual(config.sessions.s1, {
    projectHash: p1Hash,
    title: "S1",
    overrides: { notify: { completion: false } },
  })

  const sessionReset = resetConfigValue(config, {
    scope: "session",
    key: "notify.completion",
    projectHash: p1Hash,
    sessionID: "s1",
  })
  assert.equal(sessionReset.changed, true)
  assert.equal(config.sessions.s1, undefined)

  const projectReset = resetConfigValue(config, { scope: "project", key: "autoApprove", projectHash: p1Hash })
  assert.equal(projectReset.changed, true)
  assert.equal(config.projects[p1Hash], undefined)
})

test("writeConfig writes ordered JSON and readConfig round-trips", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-config-"))
  try {
    const path = join(dir, "config.json")
    const config = createDefaultConfig()
    config.deviceName = "laptop"
    config.projects[p1Hash] = { overrides: { autoApprove: true } }
    config.sessions.s1 = { projectHash: p1Hash, title: "S1", overrides: { autoApprove: false } }
    await writeConfig(config, path)
    const text = await readFile(path, "utf8")
    const parsed = JSON.parse(text)
    assert.deepEqual(Object.keys(parsed), [
      "configVersion",
      "deviceName",
      "autoApprove",
      "notify",
      "lark",
      "inbound",
      "projects",
      "sessions",
    ])
    assert.equal(parsed.configVersion, 2)
    const read = await readConfig(path, join(dir, "legacy.json"))
    assert.equal(read.deviceName, "laptop")
    assert.equal(read.projects[p1Hash].overrides.autoApprove, true)
    assert.equal(read.sessions.s1.overrides.autoApprove, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("readConfig falls back to legacy config path", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-config-legacy-"))
  try {
    const newPath = join(dir, "new.json")
    const legacyPath = join(dir, "legacy.json")
    await writeFile(legacyPath, JSON.stringify({ configVersion: 1, deviceName: "old", permission: false }))
    const config = await readConfig(newPath, legacyPath)
    assert.equal(config.configVersion, 2)
    assert.equal(config.deviceName, "old")
    assert.equal(config.notify.permission, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("config keys are case-insensitive and canonicalized to camelCase", () => {
  assert.equal(resolveConfigKey("AUTOAPPROVE"), "autoApprove")
  assert.equal(resolveConfigKey("notify.autoapproved"), "notify.autoApproved")
  assert.equal(resolveConfigKey("  INBOUND.ALLOWEDOPENIDS "), "inbound.allowedOpenIds")
  assert.throws(() => resolveConfigKey("notify.unknown"), /未知配置项/)
  assert.equal(describeConfigField("DEVICENAME").key, "deviceName")
  assert.equal(parseConfigValue("AUTOAPPROVE", "TRUE"), true)

  const config = createDefaultConfig()
  setConfigValue(config, { scope: "global", key: "NOTIFY.COMPLETION", value: false })
  assert.equal(config.notify.completion, false)
  assert.equal(Object.prototype.hasOwnProperty.call(config.notify, "completion"), true)
  const info = getConfigValueInfo(config, "NOTIFY.COMPLETION")
  assert.equal(info.key, "notify.completion")
  assert.equal(info.value, false)
  resetConfigValue(config, { scope: "global", key: "notify.completion" })
  assert.equal(config.notify.completion, true)
})

test("compaction and interruption notification keys are case-insensitive and normalized", () => {
  assert.equal(resolveConfigKey("NOTIFY.COMPACTIONSTARTED"), "notify.compactionStarted")
  assert.equal(resolveConfigKey("notify.compactionended"), "notify.compactionEnded")
  assert.equal(resolveConfigKey("Notify.CompactionFailed"), "notify.compactionFailed")
  assert.equal(resolveConfigKey("NOTIFY.INTERRUPTED"), "notify.interrupted")
  assert.equal(parseConfigValue("NOTIFY.INTERRUPTED", "ON"), true)

  const config = normalizeConfig({
    notify: {
      compactionStarted: true,
      compactionEnded: true,
      compactionFailed: false,
      interrupted: true,
    },
    lark: {
      useCard: false,
      cardPreviewLines: 2,
    },
  })
  assert.equal(config.notify.compactionStarted, true)
  assert.equal(config.notify.compactionEnded, true)
  assert.equal(config.notify.compactionFailed, false)
  assert.equal(config.notify.interrupted, true)
  assert.equal(config.lark.useCard, false)
  assert.equal(config.lark.cardPreviewLines, 2)
  assert.equal(resolveConfigKey("LARK.USECARD"), "lark.useCard")
  assert.equal(resolveConfigKey("lark.cardpreviewlines"), "lark.cardPreviewLines")
  assert.equal(parseConfigValue("lark.usecard", "OFF"), false)
  assert.equal(parseConfigValue("lark.cardPreviewLines", "3"), 3)
  assert.throws(() => parseConfigValue("lark.cardPreviewLines", "0"), /超出范围：0/)
  assert.throws(() => parseConfigValue("lark.cardPreviewLines", "21"), /超出范围：21/)
  assert.equal(normalizeConfig({ lark: { cardPreviewLines: 3.5 } }).lark.cardPreviewLines, 4)
  assert.equal(normalizeConfig({ lark: { cardPreviewLines: 99 } }).lark.cardPreviewLines, 20)
  assert.equal(normalizeConfig({ lark: { cardPreviewLines: 0 } }).lark.cardPreviewLines, 1)

  setConfigValue(config, { scope: "global", key: "NOTIFY.COMPACTIONENDED", value: false })
  assert.equal(config.notify.compactionEnded, false)
  assert.equal(Object.prototype.hasOwnProperty.call(config.notify, "compactionEnded"), true)
})

test("config validation and reset edge cases", async () => {
  const defaults = normalizeConfig(null)
  assert.equal(defaults.configVersion, 2)
  assert.equal(defaults.notify.compactionFailed, true)
  const malformed = normalizeConfig({ notify: "bad", lark: null, inbound: [], projects: { bad: null }, sessions: { s1: null } })
  assert.equal(malformed.notify.completion, true)
  assert.deepEqual(malformed.projects, {})
  assert.deepEqual(malformed.sessions, {})

  assert.equal(parseConfigValue("deviceName", ""), "")
  assert.throws(() => parseConfigValue("deviceName", "x".repeat(65)), /最长 64/)
  assert.throws(() => parseConfigValue("deviceName", "a\nb"), /控制字符/)
  assert.throws(() => parseConfigValue("lark.apiBaseUrl", "ftp://example.com"), /无效的 URL/)
  assert.throws(() => parseConfigValue("lark.credentialsFile", '""'), /不能为空/)
  assert.deepEqual(parseConfigValue("inbound.allowedChatIds", '["oc_1", "oc_2", "oc_1"]'), ["oc_1", "oc_2"])
  assert.throws(() => parseConfigValue("inbound.allowedChatIds", "[1]"), /无效的字符串数组/)
  assert.throws(() => parseConfigValue("inbound.allowedChatIds", "[bad"), /无效的字符串数组/)
  assert.throws(() => parseConfigValue("autoApprove", "maybe"), /无效的布尔值/)

  assert.throws(() => setConfigValue(createDefaultConfig(), { scope: "bogus", key: "deviceName", value: "x" }), /未知配置作用域/)
  assert.throws(() => setConfigValue(createDefaultConfig(), { scope: "project", key: "deviceName", value: "x" }), /需要指定项目/)
  assert.throws(() => setConfigValue(createDefaultConfig(), { scope: "session", key: "deviceName", value: "x" }), /需要指定会话/)
  const resetProject = resetConfigValue(createDefaultConfig(), { scope: "project", key: "autoApprove", projectHash: p1Hash })
  assert.equal(resetProject.changed, false)
  const resetSession = resetConfigValue(createDefaultConfig(), { scope: "session", key: "autoApprove", sessionID: "missing" })
  assert.equal(resetSession.changed, false)
  assert.throws(() => describeConfigField("notify.unknown"), /未知配置项/)
})

test("readConfig reports malformed JSON and writeConfig reports path errors", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-config-errors-"))
  try {
    const badPath = join(dir, "bad.json")
    await writeFile(badPath, "{ bad json")
    await assert.rejects(() => readConfig(badPath, join(dir, "missing.json")), /无法读取配置文件/)
    const blockingFile = join(dir, "blocking")
    await writeFile(blockingFile, "not a directory")
    await assert.rejects(() => writeConfig(createDefaultConfig(), join(blockingFile, "config.json")), /无法写入配置文件/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("all user-facing config keys have metadata", () => {
  const keys = Object.keys(CONFIG_FIELDS)
  assert.equal(keys.length, 19)
  for (const key of keys) {
    const field = CONFIG_FIELDS[key]
    assert.ok(field.description)
    assert.ok(Array.isArray(field.examples))
    assert.ok(Array.isArray(field.scopes))
  }
})
