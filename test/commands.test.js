import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCommandHandler, CommandError } from "../src/commands.js"
import { createDefaultConfig, readConfig, writeConfig } from "../src/config.js"

const projects = [
  { id: "de5dfa27dbe02bca94364c9645497e331cf9cc17", name: "OpenCodeLarkBridge", directory: "/work/OpenCodeLarkBridge" },
  { id: "aaaa1111bbbb2222cccc3333dddd4444eeee5555", name: "OtherProject", directory: "/work/OtherProject" },
]
const sessions = [
  {
    id: "ses_d80f89b70ffe2YigIchzJRWG1J",
    projectID: "de5dfa27dbe02bca94364c9645497e331cf9cc17",
    title: "修复飞书通知",
    project: projects[0],
  },
  {
    id: "ses_d80f00000000000000000000000000",
    projectID: "de5dfa27dbe02bca94364c9645497e331cf9cc17",
    title: "另一个会话",
    project: projects[0],
  },
]

function createResolver() {
  const resolveProject = async (ref) => {
    const matches = projects.filter(
      (project) =>
        project.name === ref ||
        project.id === ref ||
        project.directory === ref ||
        (ref.length >= 4 && project.id.startsWith(ref)),
    )
    if (matches.length === 0) throw new CommandError(`未知项目：${ref}`)
    if (matches.length > 1) throw new CommandError(`项目引用 "${ref}" 匹配到多个项目`)
    return matches[0]
  }
  const resolveSession = async (ref) => {
    const matches = sessions.filter(
      (session) => session.id === ref || (ref.length >= 4 && (session.id.startsWith(ref) || session.id.endsWith(ref))),
    )
    if (matches.length === 0) throw new CommandError(`未知会话：${ref}`)
    if (matches.length > 1) throw new CommandError(`会话引用 "${ref}" 匹配到多个会话`)
    return matches[0]
  }
  return { resolveProject, resolveSession }
}

async function withHandler(fn, mutateConfig) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-commands-"))
  try {
    const configPath = join(dir, "lark-bridge.json")
    const config = createDefaultConfig()
    config.notify.completion = true
    mutateConfig?.(config)
    await writeConfig(config, configPath)
    const handler = createCommandHandler({ configPath, ...createResolver() })
    await fn({ handler, configPath })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("help and unknown command return helpful responses", async () => {
  await withHandler(async ({ handler }) => {
    const help = await handler("/help")
    assert.match(help, /\/config set/)
    const unknown = await handler("/unknown")
    assert.match(unknown, /未知命令：\/unknown/)
  })
})

test("config get and set work globally", async () => {
  await withHandler(async ({ handler, configPath }) => {
    const initial = await handler("/config get notify.autoApproved")
    assert.match(initial, /^\[opencode\] 配置查询\nnotify\.autoApproved = false/)
    assert.match(initial, /类型：布尔值/)
    assert.match(initial, /来源：全局/)

    const set = await handler("/config set notify.autoApproved true")
    assert.match(set, /^\[opencode\] 配置已更新\n作用域：全局\nnotify\.autoApproved: false → true/)

    const after = await readConfig(configPath)
    assert.equal(after.notify.autoApproved, true)

    const unchanged = await handler("/config set notify.autoApproved true")
    assert.match(unchanged, /配置未变化/)
  })
})

test("config set deviceName changes subsequent reply prefix and empty clears it", async () => {
  await withHandler(async ({ handler }) => {
    const set = await handler("/config set deviceName laptop")
    assert.match(set, /^\[opencode@laptop\] 配置已更新/)
    const get = await handler("/config get deviceName")
    assert.match(get, /^\[opencode@laptop\] 配置查询/)
    const clear = await handler('/config set deviceName ""')
    assert.match(clear, /^\[opencode\] 配置已更新/)
  })
})

test("project and session overrides work and chain is displayed", async () => {
  await withHandler(async ({ handler, configPath }) => {
    const projectSet = await handler("/config set --project OpenCodeLarkBridge autoApprove true")
    assert.match(projectSet, /作用域：项目 OpenCodeLarkBridge/)
    assert.match(projectSet, /autoApprove: false → true/)

    const sessionSet = await handler("/config set --session ses_d80f89b7 notify.completion false")
    assert.match(sessionSet, /作用域：会话 修复飞书通知 \(ses_d80f89b70ffe2YigIchzJRWG1J\)/)
    assert.match(sessionSet, /notify\.completion: true → false/)

    const info = await handler("/config get --session ses_d80f89b7 notify.completion")
    assert.match(info, /notify\.completion = false/)
    assert.match(info, /来源：会话覆盖/)
    assert.match(info, /继承链：全局 true → 项目 true → 会话 false/)

    const config = await readConfig(configPath)
    assert.equal(config.projects["de5dfa27dbe02bca94364c9645497e331cf9cc17"].overrides.autoApprove, true)
    assert.equal(config.sessions["ses_d80f89b70ffe2YigIchzJRWG1J"].overrides.notify.completion, false)

    const reset = await handler("/config reset --session ses_d80f89b7 notify.completion")
    assert.match(reset, /^\[opencode\] 配置已重置/)
    assert.match(reset, /notify\.completion: false → true/)
    const afterReset = await readConfig(configPath)
    assert.equal(afterReset.sessions["ses_d80f89b70ffe2YigIchzJRWG1J"], undefined)

    const projectReset = await handler("/config reset --project de5dfa autoApprove")
    assert.match(projectReset, /配置已重置/)
    assert.match(projectReset, /autoApprove: true → false/)
  })
})

test("config describe returns metadata and examples", async () => {
  await withHandler(async ({ handler }) => {
    const response = await handler("/config describe notify.autoApproved")
    assert.match(response, /配置说明 · notify\.autoApproved/)
    assert.match(response, /类型：布尔值/)
    assert.match(response, /默认值：false/)
    assert.match(response, /可选值：true \/ false/)
    assert.match(response, /示例：/)
    assert.match(response, /\/config set notify\.autoApproved true/)
  })
})

test("config show lists all keys with sources", async () => {
  await withHandler(async ({ handler }) => {
    const response = await handler("/config")
    assert.match(response, /^\[opencode\] 当前配置\n作用域：全局/)
    assert.match(response, /autoApprove = false（来源：全局）/)
    assert.match(response, /notify\.autoApproved = false（来源：全局）/)
  })
})

test("invalid operations return friendly errors", async () => {
  await withHandler(async ({ handler }) => {
    const both = await handler("/config set --project OpenCodeLarkBridge --session ses_d80f89b7 autoApprove true")
    assert.match(both, /配置修改失败\n原因：--project 与 --session 不能同时使用/)

    const badBool = await handler("/config set autoApprove maybe")
    assert.match(badBool, /配置修改失败\n原因：无效的布尔值：maybe/)

    const badKey = await handler("/config set notify.foo true")
    assert.match(badKey, /配置修改失败\n原因：未知配置项：notify\.foo/)

    const missingProject = await handler("/config get --project Nope autoApprove")
    assert.match(missingProject, /配置查询失败\n原因：未知项目：Nope/)

    const missingValue = await handler("/config set autoApprove")
    assert.match(missingValue, /配置修改失败\n原因：用法：\/config set/)
  })
})
