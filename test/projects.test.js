import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, rm, rename, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCommandHandler } from "../src/commands.js"
import { createDefaultConfig, readConfig, writeConfig } from "../src/config.js"
import { projectHash, shortProjectHash } from "../src/paths.js"
import {
  ProjectError,
  createProjectRegistry,
  createProjectResolver,
  readProjectsRegistry,
  writeProjectsRegistry,
} from "../src/projects.js"


async function withTempDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-projects-"))
  try {
    await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("registry ensures, records, and resolves hash prefixes without scanning directories", async () => {
  await withTempDir(async (dir) => {
    const projectsPath = join(dir, "data", "projects.json")
    const projectDir = join(dir, "ProjectA")
    await mkdir(projectDir)
    const registry = createProjectRegistry({ projectsPath, now: () => "2026-12-17T00:00:00.000Z" })

    const first = await registry.ensure(projectDir)
    const hash = projectHash(projectDir)
    assert.equal(first.hash, hash)
    assert.equal(first.name, "ProjectA")
    assert.equal(first.record.createdAt, "2026-12-17T00:00:00.000Z")
    assert.deepEqual(first.record.history, [])

    const second = await registry.ensure(projectDir)
    assert.equal(second.hash, hash)
    const stored = await readProjectsRegistry(projectsPath)
    assert.equal(Object.keys(stored.projects).length, 1)
    assert.equal(stored.projects[hash].directory, projectDir)

    const byPrefix = await registry.lookupHashPrefix(`#${hash.slice(0, 8)}`)
    assert.equal(byPrefix.hash, hash)
    assert.equal(byPrefix.directory, projectDir)

    await assert.rejects(() => registry.lookupHashPrefix("#ffffffff"), /未找到项目/)
    await assert.rejects(() => registry.lookupHashPrefix("#xyz"), /无效的项目 hash 引用/)
    assert.equal((await registry.findByDirectory(projectDir)).hash, hash)
    assert.equal((await registry.findByName("projecta"))[0].hash, hash)
  })
})

test("registry moveProject updates hash, directory, and appends history", async () => {
  await withTempDir(async (dir) => {
    const projectsPath = join(dir, "projects.json")
    const oldDir = join(dir, "OldName")
    const newDir = join(dir, "NewName")
    await mkdir(oldDir)
    const registry = createProjectRegistry({ projectsPath, now: () => "2026-12-17T01:00:00.000Z" })
    const oldEntry = await registry.ensure(oldDir)
    await rename(oldDir, newDir)

    const moved = await registry.moveProject(oldEntry.hash, newDir)
    const newHash = projectHash(newDir)
    assert.equal(moved.unchanged, false)
    assert.equal(moved.oldHash, oldEntry.hash)
    assert.equal(moved.newHash, newHash)
    assert.equal(moved.newDirectory, newDir)
    assert.equal(moved.record.name, "NewName")
    assert.equal(moved.record.createdAt, "2026-12-17T01:00:00.000Z")
    assert.equal(moved.record.updatedAt, "2026-12-17T01:00:00.000Z")
    assert.equal(moved.record.history.length, 1)
    assert.deepEqual(moved.historyEntry, {
      type: "move",
      from: { hash: oldEntry.hash, directory: oldDir, name: "OldName" },
      to: { hash: newHash, directory: newDir, name: "NewName" },
      changedAt: "2026-12-17T01:00:00.000Z",
      source: "config move-project",
    })

    const stored = await readProjectsRegistry(projectsPath)
    assert.equal(stored.projects[oldEntry.hash], undefined)
    assert.equal(stored.projects[newHash].name, "NewName")
    assert.equal(stored.projects[newHash].history.length, 1)

    const conflictDir = join(dir, "Conflict")
    await mkdir(conflictDir)
    await registry.ensure(conflictDir)
    await assert.rejects(() => registry.moveProject(newHash, conflictDir), /目标目录已有项目记录/)
    await assert.rejects(() => registry.moveProject(newHash, join(dir, "Missing")), /目标目录不存在/)
  })
})

test("project resolver uses hash registry, paths, names, and session directories", async () => {
  await withTempDir(async (dir) => {
    const projectsPath = join(dir, "projects.json")
    const projectDir = join(dir, "OpenCodeLarkBridge")
    await mkdir(projectDir)
    const registry = createProjectRegistry({ projectsPath })
    const ensured = await registry.ensure(projectDir)
    let fallbackCalled = 0
    const opencodeResolver = {
      resolveProject: async (ref) => {
        fallbackCalled += 1
        if (ref === "FallbackProject") return { directory: join(dir, "FallbackProject"), name: "FallbackProject" }
        throw new Error(`未知项目：${ref}`)
      },
      resolveSession: async (ref) => ({
        id: ref,
        title: "测试会话",
        directory: projectDir,
        projectDirectory: projectDir,
        project: { directory: projectDir, name: "OpenCodeLarkBridge" },
      }),
    }
    const resolver = createProjectResolver({ registry, opencodeResolver })

    const byHash = await resolver.resolveProject(`#${ensured.hash.slice(0, 8)}`)
    assert.equal(byHash.hash, ensured.hash)
    assert.equal(fallbackCalled, 0)

    const byPath = await resolver.resolveProject(projectDir)
    assert.equal(byPath.hash, ensured.hash)
    const byName = await resolver.resolveProject("OpenCodeLarkBridge")
    assert.equal(byName.hash, ensured.hash)

    const fallbackDir = join(dir, "FallbackProject")
    await mkdir(fallbackDir)
    const byFallback = await resolver.resolveProject("FallbackProject")
    assert.equal(byFallback.directory, fallbackDir)
    assert.equal(fallbackCalled, 1)

    const session = await resolver.resolveSession("ses_test")
    assert.equal(session.project.hash, ensured.hash)
    assert.equal(session.projectHash, ensured.hash)
    await assert.rejects(() => resolver.resolveProject("#ffffffff"), /未找到项目/)
  })
})

test("move-project command updates config keys and session metadata without moving files", async () => {
  await withTempDir(async (dir) => {
    const projectDir = join(dir, "OldName")
    const newDir = join(dir, "NewName")
    await mkdir(projectDir)
    const oldHash = projectHash(projectDir)
    const newHash = projectHash(newDir)
    const projectsPath = join(dir, "projects.json")
    const configPath = join(dir, "config.json")
    const registry = createProjectRegistry({ projectsPath })
    await registry.ensure(projectDir)

    const config = createDefaultConfig()
    config.projects[oldHash] = { overrides: { autoApprove: false } }
    config.sessions.ses_test = {
      projectHash: oldHash,
      title: "测试会话",
      overrides: { notify: { completion: false } },
    }
    await writeConfig(config, configPath)
    await rename(projectDir, newDir)

    const resolver = createProjectResolver({
      registry,
      opencodeResolver: {
        resolveSession: async () => {
          throw new Error("not used")
        },
        resolveProject: async () => {
          throw new Error("not used")
        },
      },
    })
    const handler = createCommandHandler({
      configPath,
      resolveProject: resolver.resolveProject,
      resolveSession: resolver.resolveSession,
      moveProject: registry.moveProject,
    })

    const response = await handler(`/config move-project #${oldHash.slice(0, 8)} ${newDir}`)
    assert.match(response, /^\[opencode\] 项目配置已迁移/)
    assert.match(response, new RegExp(`旧项目：#${shortProjectHash(oldHash)} ${projectDir}`))
    assert.match(response, new RegExp(`新项目：#${shortProjectHash(newHash)} ${newDir}`))
    assert.match(response, /项目级配置：已迁移/)
    assert.match(response, /历史记录：已追加（共 1 条）/)
    assert.match(response, /未移动任何文件/)

    const updatedConfig = await readConfig(configPath)
    assert.equal(updatedConfig.projects[oldHash], undefined)
    assert.deepEqual(updatedConfig.projects[newHash], { overrides: { autoApprove: false } })
    assert.equal(updatedConfig.sessions.ses_test.projectHash, newHash)

    const registryState = await readProjectsRegistry(projectsPath)
    assert.equal(registryState.projects[oldHash], undefined)
    assert.equal(registryState.projects[newHash].history.length, 1)
    assert.equal(registryState.projects[newHash].directory, newDir)
  })
})

test("project registry validates malformed files, hash conflicts, ambiguous prefixes, and write errors", async () => {
  await withTempDir(async (dir) => {
    const badPath = join(dir, "bad-projects.json")
    await writeFile(badPath, "{ bad json")
    await assert.rejects(() => readProjectsRegistry(badPath), (error) => {
      assert.ok(error instanceof ProjectError)
      assert.match(error.message, /无法读取项目登记文件/)
      return true
    })

    const dirA = join(dir, "ProjectA")
    await mkdir(dirA)
    const conflictPath = join(dir, "conflict-projects.json")
    await writeFile(
      conflictPath,
      JSON.stringify({
        schemaVersion: 1,
        projects: {
          [projectHash(dirA)]: { directory: join(dir, "Other"), name: "Other", createdAt: "", updatedAt: "", history: [] },
        },
      }),
    )
    const conflictRegistry = createProjectRegistry({ projectsPath: conflictPath })
    await assert.rejects(() => conflictRegistry.ensure(dirA), /项目 hash 冲突/)

    const ambiguousPath = join(dir, "ambiguous-projects.json")
    await writeFile(
      ambiguousPath,
      JSON.stringify({
        schemaVersion: 1,
        projects: {
          abcd1111: { directory: join(dir, "One"), name: "One", createdAt: "", updatedAt: "", history: [] },
          abcd2222: { directory: join(dir, "Two"), name: "Two", createdAt: "", updatedAt: "", history: [] },
        },
      }),
    )
    const ambiguousRegistry = createProjectRegistry({ projectsPath: ambiguousPath })
    await assert.rejects(() => ambiguousRegistry.lookupHashPrefix("#abcd"), /匹配到多个项目/)

    const blockingFile = join(dir, "blocking")
    await writeFile(blockingFile, "not a directory")
    await assert.rejects(
      () => writeProjectsRegistry({ schemaVersion: 1, projects: {} }, join(blockingFile, "projects.json")),
      /无法写入项目登记文件/,
    )
  })
})

test("project registry handles unchanged moves and lookup edge cases", async () => {
  await withTempDir(async (dir) => {
    const projectDir = join(dir, "ProjectA")
    await mkdir(projectDir)
    const projectsPath = join(dir, "projects.json")
    const registry = createProjectRegistry({ projectsPath })
    const ensured = await registry.ensure(projectDir)

    const unchanged = await registry.moveProject(ensured.hash, projectDir)
    assert.equal(unchanged.unchanged, true)
    assert.equal(unchanged.newHash, ensured.hash)

    const filePath = join(dir, "file.txt")
    await writeFile(filePath, "x")
    await assert.rejects(() => registry.moveProject(ensured.hash, filePath), /目标路径不是目录/)
    await assert.rejects(() => registry.moveProject("a".repeat(64), projectDir), /未找到旧项目记录/)

    const fallbackPath = join(dir, "fallback-projects.json")
    const fakeHash = "deadbeef".repeat(8)
    await writeFile(
      fallbackPath,
      JSON.stringify({
        schemaVersion: 1,
        projects: {
          [fakeHash]: { directory: projectDir, name: "LegacyName", createdAt: "", updatedAt: "", history: [] },
        },
      }),
    )
    const fallbackRegistry = createProjectRegistry({ projectsPath: fallbackPath })
    const found = await fallbackRegistry.findByDirectory(projectDir)
    assert.equal(found.hash, fakeHash)
    assert.equal((await fallbackRegistry.list()).length, 1)
  })
})

test("project resolver reports invalid references and missing sessions clearly", async () => {
  await withTempDir(async (dir) => {
    assert.throws(() => createProjectResolver(), /requires registry/)
    const projectsPath = join(dir, "projects.json")
    const registry = createProjectRegistry({ projectsPath })
    const dirOne = join(dir, "One", "Web")
    const dirTwo = join(dir, "Two", "Web")
    await mkdir(dirOne, { recursive: true })
    await mkdir(dirTwo, { recursive: true })
    await registry.ensure(dirOne)
    await registry.ensure(dirTwo)
    const filePath = join(dir, "not-a-dir")
    await writeFile(filePath, "x")

    const resolver = createProjectResolver({ registry, opencodeResolver: {} })
    await assert.rejects(() => resolver.resolveProject(""), /项目引用不能为空/)
    await assert.rejects(() => resolver.resolveProject(filePath), /项目路径不是目录/)
    await assert.rejects(() => resolver.resolveProject(join(dir, "Missing")), /项目目录不存在/)
    await assert.rejects(() => resolver.resolveProject("Web"), /匹配到多个项目/)
    await assert.rejects(() => resolver.resolveProject("UnknownName"), /未知项目：UnknownName/)
    await assert.rejects(() => resolver.resolveSession("ses_missing"), /会话解析器不可用/)

    const missingDirectoryResolver = createProjectResolver({
      registry,
      opencodeResolver: { resolveSession: async () => ({ id: "ses_no_dir", title: "No Dir" }) },
    })
    await assert.rejects(() => missingDirectoryResolver.resolveSession("ses_no_dir"), /无法确定会话目录/)

    const fallbackResolver = createProjectResolver({
      registry,
      opencodeResolver: {
        resolveProject: async () => ({ directory: dirOne }),
        resolveSession: async () => ({ id: "ses_ok", directory: dirTwo }),
      },
    })
    const resolvedSession = await fallbackResolver.resolveSession("ses_ok")
    assert.equal(resolvedSession.project.directory, dirTwo)
    assert.equal(resolvedSession.projectHash, projectHash(dirTwo))
  })
})

test("move-project rejects a target directory that already has config", async () => {
  await withTempDir(async (dir) => {
    const oldDir = join(dir, "Old")
    const targetDir = join(dir, "Target")
    await mkdir(oldDir)
    await mkdir(targetDir)
    const oldHash = projectHash(oldDir)
    const targetHash = projectHash(targetDir)
    const registry = createProjectRegistry({ projectsPath: join(dir, "projects.json") })
    await registry.ensure(oldDir)
    await registry.ensure(targetDir)
    const configPath = join(dir, "config.json")
    const config = createDefaultConfig()
    config.projects[oldHash] = { overrides: { autoApprove: false } }
    config.projects[targetHash] = { overrides: { notify: { completion: false } } }
    await writeConfig(config, configPath)
    const resolver = createProjectResolver({ registry, opencodeResolver: {} })
    const handler = createCommandHandler({
      configPath,
      resolveProject: resolver.resolveProject,
      resolveSession: resolver.resolveSession,
      moveProject: registry.moveProject,
    })
    const response = await handler(`/config move-project #${oldHash.slice(0, 8)} ${targetDir}`)
    assert.match(response, /项目配置迁移失败\n原因：目标目录已有项目级配置/)
    const after = await readConfig(configPath)
    assert.equal(after.projects[oldHash].overrides.autoApprove, false)
    assert.equal(after.projects[targetHash].overrides.notify.completion, false)
  })
})
