import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCommandHandler, CommandError } from "../src/commands.js"
import { createDefaultConfig, readConfig, writeConfig } from "../src/config.js"
import { projectHash } from "../src/paths.js"

const projectDir = "/work/OpenCodeLarkBridge"
const otherProjectDir = "/work/OtherProject"
const p1Hash = projectHash(projectDir)
const p2Hash = projectHash(otherProjectDir)
const p1 = { hash: p1Hash, name: "OpenCodeLarkBridge", directory: projectDir }
const p2 = { hash: p2Hash, name: "OtherProject", directory: otherProjectDir }
const projects = [p1, p2]
const sessions = [
  {
    id: "ses_d80f89b70ffe2YigIchzJRWG1J",
    title: "修复飞书通知",
    directory: projectDir,
    projectDirectory: projectDir,
    project: p1,
    projectHash: p1Hash,
  },
  {
    id: "ses_d80f00000000000000000000000000",
    title: "另一个会话",
    directory: projectDir,
    projectDirectory: projectDir,
    project: p1,
    projectHash: p1Hash,
  },
]

function createResolver() {
  const resolveProject = async (ref) => {
    const matches = projects.filter(
      (project) =>
        project.name === ref ||
        project.directory === ref ||
        project.hash === ref.toLowerCase() ||
        (ref.startsWith("#") && project.hash.startsWith(ref.slice(1).toLowerCase())),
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

async function withHandler(fn, mutateConfig, extraOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-commands-"))
  try {
    const configPath = join(dir, "config.json")
    const config = createDefaultConfig()
    config.notify.completion = true
    mutateConfig?.(config)
    await writeConfig(config, configPath)
    const handler = createCommandHandler({ configPath, ...createResolver(), ...extraOptions })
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

test("compaction and interruption config keys are discoverable and case-insensitive", async () => {
  await withHandler(async ({ handler }) => {
    const initial = await handler("/config get NOTIFY.COMPACTIONFAILED")
    assert.match(initial, /^\[opencode\] 配置查询\nnotify\.compactionFailed = true/)
    assert.match(initial, /类型：布尔值/)
    assert.match(initial, /来源：全局/)

    const set = await handler("/config set NOTIFY.COMPACTIONENDED ON")
    assert.match(set, /notify\.compactionEnded: false → true/)
    const get = await handler("/config get notify.compactionended")
    assert.match(get, /notify\.compactionEnded = true/)

    const prefixHelp = await handler("/config help notify.compaction")
    assert.match(prefixHelp, /notify\.compactionStarted：/)
    assert.match(prefixHelp, /notify\.compactionEnded：/)
    assert.match(prefixHelp, /notify\.compactionFailed：/)

    const describe = await handler("/config describe NOTIFY.INTERRUPTED")
    assert.match(describe, /配置说明 · notify\.interrupted/)
    assert.match(describe, /默认值：false/)

    const reset = await handler("/config reset notify.compactionEnded")
    assert.match(reset, /notify\.compactionEnded: true → false/)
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
    assert.equal(config.projects[p1Hash].overrides.autoApprove, true)
    assert.equal(config.sessions["ses_d80f89b70ffe2YigIchzJRWG1J"].projectHash, p1Hash)
    assert.equal(config.sessions["ses_d80f89b70ffe2YigIchzJRWG1J"].overrides.notify.completion, false)

    const reset = await handler("/config reset --session ses_d80f89b7 notify.completion")
    assert.match(reset, /^\[opencode\] 配置已重置/)
    assert.match(reset, /notify\.completion: false → true/)
    const afterReset = await readConfig(configPath)
    assert.equal(afterReset.sessions["ses_d80f89b70ffe2YigIchzJRWG1J"], undefined)

    const projectReset = await handler(`/config reset --project #${p1Hash.slice(0, 8)} autoApprove`)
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

test("config commands use canonical keys regardless of input case", async () => {
  await withHandler(async ({ handler, configPath }) => {
    const get = await handler("/config get NOTIFY.AUTOAPPROVED")
    assert.match(get, /notify\.autoApproved = false/)
    assert.match(get, /配置查询/)

    const set = await handler("/config set AUTOAPPROVE TRUE")
    assert.match(set, /^\[opencode\] 配置已更新\n作用域：全局\nautoApprove: false → true/)
    const after = await readConfig(configPath)
    assert.equal(after.autoApprove, true)
    assert.equal(Object.prototype.hasOwnProperty.call(after, "autoApprove"), true)
    assert.equal(Object.prototype.hasOwnProperty.call(after, "AUTOAPPROVE"), false)

    const chained = await handler("/config get --project OpenCodeLarkBridge Notify.AutoApproved")
    assert.match(chained, /notify\.autoApproved = false/)
    assert.match(chained, /作用域：项目 OpenCodeLarkBridge/)

    const described = await handler("/config describe DEVICENAME")
    assert.match(described, /^\[opencode\] 配置说明 · deviceName/)
    assert.match(described, /类型：字符串/)

    const help = await handler("/config help NOTIFY")
    assert.match(help, /^\[opencode\] 配置项帮助 · NOTIFY/)
    assert.match(help, /notify\.autoApproved：/)

    const reset = await handler("/config reset AUTOAPPROVE")
    assert.match(reset, /^\[opencode\] 配置已重置/)
    assert.match(reset, /autoApprove: true → false/)
  })
})

test("config help supports hierarchical discovery", async () => {
  await withHandler(async ({ handler }) => {
    const root = await handler("/config help")
    assert.match(root, /^\[opencode\] 配置项帮助/)
    assert.match(root, /autoApprove（布尔值，默认值：false）/)
    assert.match(root, /notify\.\*（8 项）：permission、autoApproved、completion、failure、compactionStarted、compactionEnded、compactionFailed、interrupted/)
    assert.match(root, /lark\.\*（5 项）：enabled、useCard、cardPreviewLines、apiBaseUrl、credentialsFile/)
    assert.match(root, /inbound\.\*（4 项）：enabled、allowedOpenIds、allowedChatIds、allowConfigChanges/)
    assert.match(root, /\/config help <分组>/)

    const notify = await handler("/config help notify")
    assert.match(notify, /^\[opencode\] 配置项帮助 · notify/)
    assert.match(notify, /notify\.permission：/)
    assert.match(notify, /notify\.autoApproved：/)
    assert.match(notify, /notify\.completion：/)
    assert.match(notify, /notify\.failure：/)
    assert.match(notify, /notify\.compactionStarted：/)
    assert.match(notify, /notify\.compactionEnded：/)
    assert.match(notify, /notify\.compactionFailed：/)
    assert.match(notify, /notify\.interrupted：/)
    assert.match(notify, /当前全局值：true/)

    const partial = await handler("/config help notify.auto")
    assert.match(partial, /notify\.autoApproved：/)

    const field = await handler("/config help notify.autoApproved")
    assert.match(field, /^\[opencode\] 配置说明 · notify\.autoApproved/)
    assert.match(field, /类型：布尔值/)

    const alias = await handler("/config help lark")
    assert.match(alias, /^\[opencode\] 配置项帮助 · lark/)
    assert.match(alias, /lark\.apiBaseUrl：/)
    assert.match(alias, /lark\.useCard：/)
    assert.match(alias, /lark\.cardPreviewLines：/)

    const unknown = await handler("/config help nonexistent")
    assert.match(unknown, /配置帮助查询失败\n原因：未知配置分组或配置项：nonexistent/)

    const flags = await handler("/config --project OpenCodeLarkBridge help")
    assert.match(flags, /配置帮助查询失败\n原因：help 不接受 --project 或 --session/)

    const oldStyle = await handler("/config get help")
    assert.match(oldStyle, /配置查询失败\n原因：未知配置项：help/)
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

test("config command validation covers reset, get, and move-project edge cases", async () => {
  const calls = []
  await withHandler(
    async ({ handler }) => {
      const globalNoChange = await handler("/config reset autoApprove")
      assert.match(globalNoChange, /配置未变化/)

      const projectNoChange = await handler(`/config reset --project #${p1Hash.slice(0, 8)} autoApprove`)
      assert.match(projectNoChange, /配置未变化/)

      const getMissing = await handler("/config get")
      assert.match(getMissing, /配置查询失败\n原因：用法：\/config get/)
      const resetMissing = await handler("/config reset")
      assert.match(resetMissing, /配置修改失败\n原因：用法：\/config reset/)
      const showExtra = await handler("/config extra")
      assert.match(showExtra, /配置查询失败\n原因：用法：\/config \[--project/)

      const flags = await handler("/config move-project --project OpenCodeLarkBridge /work/Target")
      assert.match(flags, /项目配置迁移失败\n原因：move-project 不接受 --project 或 --session/)
      const missingArgs = await handler("/config move-project OpenCodeLarkBridge")
      assert.match(missingArgs, /项目配置迁移失败\n原因：用法：\/config move-project/)
      const forbidden = await handler("/config move-project OpenCodeLarkBridge /work/Target", { allowConfigChanges: false })
      assert.match(forbidden, /项目配置迁移失败\n原因：inbound\.allowConfigChanges 已关闭/)

      const unchanged = await handler(`/config move-project #${p1Hash.slice(0, 8)} ${projectDir}`)
      assert.match(unchanged, /^\[opencode\] 项目配置未变化/)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].oldHash, p1Hash)
    },
    undefined,
    {
      moveProject: async (oldHash, newDirectory) => {
        calls.push({ oldHash, newDirectory })
        return { unchanged: true, oldHash, newHash: oldHash, newDirectory }
      },
    },
  )
})

test("allowConfigChanges false rejects config mutations", async () => {
  await withHandler(async ({ handler }) => {
    const setResponse = await handler("/config set autoApprove true", { allowConfigChanges: false })
    assert.match(setResponse, /配置修改失败\n原因：inbound\.allowConfigChanges 已关闭/)
    const getResponse = await handler("/config get autoApprove", { allowConfigChanges: false })
    assert.match(getResponse, /autoApprove = false/)
  })
})

test("session commands list, select, prompt, stop, and show status", async () => {
  const prompts = []
  const interrupts = []
  await withHandler(
    async ({ handler }) => {
      const sessionsList = [
        { id: "ses_d80f89b70ffe2YigIchzJRWG1J", title: "修复飞书通知", projectName: "OpenCodeLarkBridge", projectDirectory: projectDir, status: "running" },
        { id: "ses_d80f00000000000000000000000000", title: "另一个会话", projectName: "OpenCodeLarkBridge", status: "idle" },
      ]
      const list = await handler("/sessions 5")
      assert.match(list, /^\[opencode\] 最近会话/)
      assert.match(list, /1\. 修复飞书通知 \(ses_d80f89b7…\) \[running\]/)
      assert.match(list, /项目：OpenCodeLarkBridge/)

      const use = await handler("/use ses_d80f89b7")
      assert.match(use, /^\[opencode\] 已选择会话/)
      assert.match(use, /会话：修复飞书通知/)

      const prompt = await handler("/prompt 继续处理")
      assert.match(prompt, /^\[opencode\] 已发送指令/)
      assert.equal(prompts.length, 1)
      assert.deepEqual(prompts[0], { sessionID: "ses_d80f89b70ffe2YigIchzJRWG1J", text: "继续处理" })

      const explicit = await handler("/prompt ses_d80f00000000000000000000000000 新任务")
      assert.match(explicit, /已发送指令/)
      assert.equal(prompts[1].sessionID, "ses_d80f00000000000000000000000000")
      assert.equal(prompts[1].text, "新任务")

      const stop = await handler("/stop")
      assert.match(stop, /已发送中断请求/)
      assert.equal(interrupts.length, 1)
      assert.equal(interrupts[0].sessionID, "ses_d80f00000000000000000000000000")

      const status = await handler("/status")
      assert.match(status, /当前状态/)
      assert.doesNotMatch(status, /设备：/)
      assert.match(status, /当前会话：另一个会话/)
    },
    undefined,
    {
      listSessions: async () => [
        { id: "ses_d80f89b70ffe2YigIchzJRWG1J", title: "修复飞书通知", projectName: "OpenCodeLarkBridge", projectDirectory: projectDir, status: "running" },
        { id: "ses_d80f00000000000000000000000000", title: "另一个会话", projectName: "OpenCodeLarkBridge", status: "idle" },
      ],
      promptSession: async (sessionID, text, extra) => {
        prompts.push({ sessionID, text, ...extra })
      },
      interruptSession: async (sessionID, extra) => {
        interrupts.push({ sessionID, ...extra })
      },
    },
  )
})

test("status shows device name only when configured", async () => {
  await withHandler(
    async ({ handler }) => {
      const response = await handler("/status")
      assert.match(response, /^\[opencode@laptop\] 当前状态\n设备：laptop\n/)
    },
    (config) => {
      config.deviceName = "laptop"
    },
  )
})

test("prompt without target returns guidance and /sessions validates limit", async () => {
  await withHandler(
    async ({ handler }) => {
      const missing = await handler("/prompt 你好")
      assert.match(missing, /会话操作失败\n原因：未选择会话/)
      const badLimit = await handler("/sessions abc")
      assert.match(badLimit, /状态查询失败\n原因：无效的会话数量/)
      const tooMany = await handler("/sessions 100")
      assert.match(tooMany, /会话数量必须在 1-50 之间/)
    },
    undefined,
    { listSessions: async () => [] },
  )
})
