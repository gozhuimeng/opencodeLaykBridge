import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createLarkClient, LarkError } from "../src/lark.js"

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  }
}

async function withCredentials(fn) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-lark-"))
  try {
    const credentialsFile = join(dir, "credentials.json")
    await writeFile(credentialsFile, JSON.stringify({ app_id: "cli_test", app_secret: "secret", chat_id: "oc_test" }))
    await fn({ credentialsFile, dir })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test("Lark client gets token once, caches it, and sends text", async () => {
  await withCredentials(async ({ credentialsFile }) => {
    const calls = []
    const fetchImpl = async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : undefined })
      if (url.endsWith("/tenant_access_token/internal")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-token", expire: 7200 })
      }
      return jsonResponse({ code: 0, data: { message_id: "om_1" } })
    }
    const client = createLarkClient({ fetchImpl })
    const api = { apiBaseUrl: "https://open.feishu.cn", credentialsFile }
    await client.sendText("hello", api)
    await client.sendText("world", api)

    assert.equal(calls.filter((call) => call.url.includes("tenant_access_token")).length, 1)
    const sends = calls.filter((call) => call.url.includes("/im/v1/messages"))
    assert.equal(sends.length, 2)
    assert.equal(sends[0].url, "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id")
    assert.equal(sends[0].options.headers.Authorization, "Bearer t-token")
    assert.deepEqual(sends[0].body, {
      receive_id: "oc_test",
      msg_type: "text",
      content: JSON.stringify({ text: "hello" }),
    })
  })
})

test("Lark client replies to a message via reply endpoint", async () => {
  await withCredentials(async ({ credentialsFile }) => {
    const calls = []
    const fetchImpl = async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : undefined })
      if (url.includes("tenant_access_token")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-token", expire: 7200 })
      }
      return jsonResponse({ code: 0, data: {} })
    }
    const client = createLarkClient({ fetchImpl })
    await client.replyText("om_original", "reply", { apiBaseUrl: "https://open.feishu.cn", credentialsFile })
    const replyCall = calls.find((call) => call.url.includes("/reply"))
    assert.ok(replyCall)
    assert.equal(replyCall.url, "https://open.feishu.cn/open-apis/im/v1/messages/om_original/reply")
    assert.deepEqual(replyCall.body, { msg_type: "text", content: JSON.stringify({ text: "reply" }) })
  })
})

test("Lark client surfaces API errors without leaking credentials", async () => {
  await withCredentials(async ({ credentialsFile }) => {
    const fetchImpl = async (url) => {
      if (url.includes("tenant_access_token")) {
        return jsonResponse({ code: 10003, msg: "invalid app" })
      }
      return jsonResponse({ code: 0 })
    }
    const client = createLarkClient({ fetchImpl })
    await assert.rejects(
      () => client.sendText("hello", { apiBaseUrl: "https://open.feishu.cn", credentialsFile }),
      (error) => {
        assert.ok(error instanceof LarkError)
        assert.match(error.message, /tenant_access_token failed/)
        assert.ok(!error.message.includes("secret"))
        return true
      },
    )
  })
})

test("Lark client fetches and caches bot open_id and reports failures", async () => {
  await withCredentials(async ({ credentialsFile }) => {
    const calls = []
    let botInfo = { code: 0, bot: { open_id: "ou_bot" } }
    const fetchImpl = async (url, options) => {
      calls.push({ url, options })
      if (url.includes("tenant_access_token")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-token", expire: 7200 })
      }
      if (url.endsWith("/open-apis/bot/v3/info")) {
        return jsonResponse(botInfo)
      }
      return jsonResponse({ code: 1, msg: "unexpected" }, 500)
    }
    const client = createLarkClient({ fetchImpl })
    const api = { apiBaseUrl: "https://open.feishu.cn", credentialsFile }
    assert.equal(await client.getBotOpenId(api), "ou_bot")
    assert.equal(await client.getBotOpenId(api), "ou_bot")
    assert.equal(calls.filter((call) => call.url.endsWith("/open-apis/bot/v3/info")).length, 1)
    const botCall = calls.find((call) => call.url.endsWith("/open-apis/bot/v3/info"))
    assert.equal(botCall.options.headers.Authorization, "Bearer t-token")

    botInfo = { code: 10003, msg: "bot info denied" }
    const failingClient = createLarkClient({ fetchImpl })
    await assert.rejects(() => failingClient.getBotOpenId(api), /bot info failed: bot info denied/)
  })
})

test("Lark client surfaces HTTP and network errors without leaking credentials", async () => {
  await withCredentials(async ({ credentialsFile }) => {
    const api = { apiBaseUrl: "https://open.feishu.cn", credentialsFile }
    const httpClient = createLarkClient({
      fetchImpl: async (url) => {
        if (url.includes("tenant_access_token")) {
          return jsonResponse({ code: 0, tenant_access_token: "t-token", expire: 7200 })
        }
        return jsonResponse({ code: 230001, msg: "invalid receive_id" }, 400)
      },
    })
    await assert.rejects(
      () => httpClient.sendText("hello", api),
      (error) => {
        assert.ok(error instanceof LarkError)
        assert.match(error.message, /invalid receive_id/)
        assert.equal(error.httpStatus, 400)
        return true
      },
    )

    const networkClient = createLarkClient({
      fetchImpl: async () => {
        throw new Error("socket closed")
      },
    })
    await assert.rejects(
      () => networkClient.sendText("hello", api),
      (error) => {
        assert.ok(error instanceof LarkError)
        assert.match(error.message, /Lark request failed: socket closed/)
        assert.ok(!error.message.includes("secret"))
        return true
      },
    )
  })
})

test("Lark client sends and replies to interactive card messages", async () => {
  await withCredentials(async ({ credentialsFile }) => {
    const calls = []
    const fetchImpl = async (url, options) => {
      calls.push({ url, options, body: options.body ? JSON.parse(options.body) : undefined })
      if (url.includes("tenant_access_token")) {
        return jsonResponse({ code: 0, tenant_access_token: "t-token", expire: 7200 })
      }
      return jsonResponse({ code: 0, data: { message_id: "om_card" } })
    }
    const client = createLarkClient({ fetchImpl })
    const card = { schema: "2.0", body: { elements: [{ tag: "markdown", content: "hello" }] } }
    const api = { apiBaseUrl: "https://open.feishu.cn", credentialsFile }
    await client.sendCard(card, { ...api, chatId: "oc_override" })
    await client.replyCard("om_original", card, api)

    const sendCall = calls.find((call) => call.url.includes("/im/v1/messages?"))
    assert.equal(sendCall.url, "https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id")
    assert.deepEqual(sendCall.body, {
      receive_id: "oc_override",
      msg_type: "interactive",
      content: JSON.stringify(card),
    })
    const replyCall = calls.find((call) => call.url.includes("/reply"))
    assert.equal(replyCall.url, "https://open.feishu.cn/open-apis/im/v1/messages/om_original/reply")
    assert.deepEqual(replyCall.body, {
      msg_type: "interactive",
      content: JSON.stringify(card),
    })
  })
})

test("Lark client rejects incomplete credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-lark-empty-"))
  try {
    const credentialsFile = join(dir, "credentials.json")
    await writeFile(credentialsFile, JSON.stringify({ app_id: "cli_test" }))
    const client = createLarkClient({ fetchImpl: async () => jsonResponse({ code: 0 }) })
    await assert.rejects(() => client.sendText("hello", { apiBaseUrl: "https://open.feishu.cn", credentialsFile }), /missing app_id/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
