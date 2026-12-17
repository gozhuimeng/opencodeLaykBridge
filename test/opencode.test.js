import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createOpenCodeClient,
  createOpenCodeResolver,
  normalizeServiceUrl,
  readServiceRegistration,
  resolveServiceFile,
  OpenCodeError,
} from "../src/opencode.js"

const projectsPayload = [
  { id: "de5dfa27dbe02bca94364c9645497e331cf9cc17", canonical: "/work/OpenCodeLarkBridge" },
  { id: "aaaa1111bbbb2222cccc3333dddd4444eeee5555", canonical: "/work/OtherProject" },
  { id: "bbbb111122223333444455556666777788889999", canonical: "/work/a/Web" },
  { id: "cccc111122223333444455556666777788889999", canonical: "/work/b/Web" },
]
const sessionsPayload = [
  {
    id: "ses_d80f89b70ffe2YigIchzJRWG1J",
    projectID: "de5dfa27dbe02bca94364c9645497e331cf9cc17",
    title: "修复飞书通知",
    location: { directory: "/work/OpenCodeLarkBridge" },
    time: { created: 1, updated: 10 },
  },
  {
    id: "ses_d80f00000000000000000000000000",
    projectID: "de5dfa27dbe02bca94364c9645497e331cf9cc17",
    title: "另一个会话",
    location: { directory: "/work/OpenCodeLarkBridge" },
    time: { created: 1, updated: 9 },
  },
]

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }
}

async function createClient(handlerOverrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-opencode-"))
  const serviceFile = join(dir, "service.json")
  await writeFile(serviceFile, JSON.stringify({ url: "http://0.0.0.0:4999", password: "secret-pass" }))
  const calls = []
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || "GET", headers: options.headers, body: options.body ? JSON.parse(options.body) : undefined })
    const path = new URL(String(url)).pathname
    const method = options.method || "GET"
    if (handlerOverrides.handle) {
      const result = await handlerOverrides.handle({ url: String(url), path, method, options })
      if (result) return result
    }
    if (path === "/api/project" && method === "GET") return jsonResponse(projectsPayload)
    if (path === "/api/session" && method === "GET") return jsonResponse({ data: sessionsPayload, cursor: {} })
    if (path === "/api/session/active" && method === "GET") return jsonResponse({ data: { [sessionsPayload[0].id]: { type: "running" } } })
    if (path.startsWith("/api/session/") && path.endsWith("/prompt") && method === "POST") return jsonResponse({ data: { id: "inbox-1" } })
    if (path.startsWith("/api/session/") && path.endsWith("/interrupt") && method === "POST") return jsonResponse({ data: { interrupted: true } })
    if (path.startsWith("/api/session/") && method === "GET") {
      const id = decodeURIComponent(path.slice("/api/session/".length))
      const session = sessionsPayload.find((item) => item.id === id)
      if (session) return jsonResponse({ data: session })
      return jsonResponse({ error: { message: "session not found" } }, 404)
    }
    return jsonResponse({ error: { message: "not found" } }, 404)
  }
  const client = createOpenCodeClient({ serviceFile, fetchImpl })
  return { dir, client, calls, cleanup: () => rm(dir, { recursive: true, force: true }) }
}

test("normalizeServiceUrl maps wildcard bind to loopback", () => {
  assert.equal(normalizeServiceUrl("http://0.0.0.0:4900/"), "http://127.0.0.1:4900")
  assert.equal(normalizeServiceUrl("http://127.0.0.1:4900"), "http://127.0.0.1:4900")
})

test("resolver resolves project by name and full path, and rejects duplicate basenames", async () => {
  const { client, cleanup } = await createClient()
  try {
    const resolver = createOpenCodeResolver(client)
    const byName = await resolver.resolveProject("OpenCodeLarkBridge")
    assert.equal(byName.directory, "/work/OpenCodeLarkBridge")
    const byPath = await resolver.resolveProject("/work/OtherProject")
    assert.equal(byPath.directory, "/work/OtherProject")
    await assert.rejects(() => resolver.resolveProject("Web"), /匹配到多个项目/)
    await assert.rejects(() => resolver.resolveProject("nope"), /未知项目：nope/)
  } finally {
    await cleanup()
  }
})

test("resolver resolves sessions by full id, short suffix, and reports ambiguity", async () => {
  const { client, calls, cleanup } = await createClient()
  try {
    const resolver = createOpenCodeResolver(client)
    const full = await resolver.resolveSession("ses_d80f89b70ffe2YigIchzJRWG1J")
    assert.equal(full.title, "修复飞书通知")
    assert.equal(full.project.name, "OpenCodeLarkBridge")
    assert.equal(full.projectDirectory, "/work/OpenCodeLarkBridge")

    const short = await resolver.resolveSession("d80f89b7")
    assert.equal(short.id, "ses_d80f89b70ffe2YigIchzJRWG1J")

    await assert.rejects(() => resolver.resolveSession("ses_d80f"), /匹配到多个会话/)
    await assert.rejects(() => resolver.resolveSession("zzzzzz"), /未知会话：zzzzzz/)
    const authHeader = calls[0].headers.Authorization
    assert.equal(authHeader, `Basic ${Buffer.from("opencode:secret-pass").toString("base64")}`)
  } finally {
    await cleanup()
  }
})

test("resolver lists sessions with project/status and sends prompt/interrupt", async () => {
  const { client, calls, cleanup } = await createClient()
  try {
    const resolver = createOpenCodeResolver(client)
    const list = await resolver.listSessions(5)
    assert.equal(list.length, 2)
    assert.equal(list[0].title, "修复飞书通知")
    assert.equal(list[0].projectName, "OpenCodeLarkBridge")
    assert.equal(list[0].status, "running")
    assert.equal(list[1].status, "idle")

    await resolver.promptSession(sessionsPayload[0].id, "继续")
    await resolver.interruptSession(sessionsPayload[0].id)
    const promptCall = calls.find((call) => call.url.includes("/prompt"))
    assert.equal(promptCall.method, "POST")
    assert.deepEqual(promptCall.body, { text: "继续" })
    const interruptCall = calls.find((call) => call.url.includes("/interrupt"))
    assert.equal(interruptCall.method, "POST")
  } finally {
    await cleanup()
  }
})

test("service registration validation, resolver fallback, and client errors are reported", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-opencode-errors-"))
  const previousStateHome = process.env.XDG_STATE_HOME
  try {
    process.env.XDG_STATE_HOME = join(dir, "state")
    assert.equal(resolveServiceFile(), join(dir, "state", "opencode", "service.json"))

    const missingFile = join(dir, "missing-service.json")
    await assert.rejects(() => readServiceRegistration(missingFile), (error) => {
      assert.ok(error instanceof OpenCodeError)
      assert.match(error.message, /无法读取 OpenCode 服务注册信息/)
      return true
    })

    const invalidFile = join(dir, "invalid-service.json")
    await writeFile(invalidFile, "{ bad json")
    await assert.rejects(() => readServiceRegistration(invalidFile), /无法读取 OpenCode 服务注册信息/)

    const incompleteFile = join(dir, "incomplete-service.json")
    await writeFile(incompleteFile, JSON.stringify({ url: "http://0.0.0.0:4999" }))
    await assert.rejects(() => readServiceRegistration(incompleteFile), /缺少 url 或 password/)

    const validFile = join(dir, "valid-service.json")
    await writeFile(validFile, JSON.stringify({ url: "http://0.0.0.0:4999/", password: "pw" }))
    const registration = await readServiceRegistration(validFile)
    assert.deepEqual(registration, { url: "http://127.0.0.1:4999", password: "pw" })

    const networkClient = createOpenCodeClient({
      serviceFile: validFile,
      fetchImpl: async () => {
        throw new Error("connection refused")
      },
    })
    await assert.rejects(() => networkClient.listProjects(), /OpenCode API request failed: connection refused/)

    const httpClient = createOpenCodeClient({
      serviceFile: validFile,
      fetchImpl: async () => jsonResponse({ error: { message: "server boom" } }, 500),
    })
    await assert.rejects(() => httpClient.listProjects(), /server boom \(HTTP 500\)/)

    const resolver = createOpenCodeResolver(networkClient)
    await assert.rejects(() => resolver.resolveSession("unknown-session"), /无法获取会话列表：OpenCode API request failed/)
  } finally {
    if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
    else process.env.XDG_STATE_HOME = previousStateHome
    await rm(dir, { recursive: true, force: true })
  }
})

test("resolver falls back to session list when direct ses_ lookup returns 404", async () => {
  const { client, cleanup } = await createClient()
  try {
    const resolver = createOpenCodeResolver(client)
    await assert.rejects(() => resolver.resolveSession("ses_missing"), /未知会话：ses_missing/)
  } finally {
    await cleanup()
  }
})

test("resolver session short id fetches pages via cursor", async () => {
  const pages = [
    { data: [sessionsPayload[1]], cursor: { next: "page-2" } },
    { data: [sessionsPayload[0]], cursor: {} },
  ]
  let sessionPage = 0
  const { client, cleanup } = await createClient({
    handle: ({ path, options }) => {
      if (path === "/api/session") {
        const url = new URL(options.url || "http://x")
        return undefined
      }
      return undefined
    },
  })
  // Replace listSessions through a custom fetch wrapper to test cursor loop.
  try {
    const dir = await mkdtemp(join(tmpdir(), "lark-bridge-opencode-pages-"))
    const serviceFile = join(dir, "service.json")
    await writeFile(serviceFile, JSON.stringify({ url: "http://127.0.0.1:4999", password: "pw" }))
    const fetchImpl = async (url) => {
      const target = new URL(String(url))
      if (target.pathname === "/api/project") return jsonResponse([])
      if (target.pathname === "/api/session") {
        const page = pages[sessionPage]
        sessionPage += 1
        return jsonResponse(page)
      }
      return jsonResponse({ error: { message: "not found" } }, 404)
    }
    const pagedClient = createOpenCodeClient({ serviceFile, fetchImpl })
    const resolver = createOpenCodeResolver(pagedClient)
    const session = await resolver.resolveSession("YigIchzJRWG1J")
    assert.equal(session.id, sessionsPayload[0].id)
    await rm(dir, { recursive: true, force: true })
  } finally {
    await cleanup()
  }
})
