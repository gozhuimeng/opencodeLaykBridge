import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createDefaultConfig, writeConfig } from "../src/config.js"
import { createInboundProcessor, startInbound } from "../src/inbound.js"

async function withInboundConfig(mutator, fn) {
  const dir = await mkdtemp(join(tmpdir(), "lark-bridge-inbound-"))
  try {
    const configPath = join(dir, "lark-bridge.json")
    const credentialsFile = join(dir, "credentials.json")
    await writeFile(credentialsFile, JSON.stringify({ app_id: "cli_aaaaaaaaaaaaaaaa", app_secret: "secret", chat_id: "oc_chat" }))
    const config = createDefaultConfig()
    config.deviceName = "laptop"
    config.lark.credentialsFile = credentialsFile
    config.inbound.enabled = true
    config.inbound.allowedOpenIds = ["ou_user"]
    mutator?.(config)
    await writeConfig(config, configPath)
    await fn({ configPath, credentialsFile, dir })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function createLarkMock() {
  const calls = []
  return {
    calls,
    replyText: async (...args) => {
      calls.push(["reply", ...args])
    },
    sendText: async (...args) => {
      calls.push(["send", ...args])
    },
    getBotOpenId: async () => "ou_bot",
  }
}

function p2pEvent(text, overrides = {}) {
  return {
    sender: { sender_type: "user", sender_id: { open_id: "ou_user" } },
    message: {
      message_id: "om_1",
      chat_id: "oc_chat",
      chat_type: "p2p",
      message_type: "text",
      content: JSON.stringify({ text }),
      mentions: [],
      ...overrides,
    },
  }
}

test("inbound processor handles authorized command and replies to original message", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const larkClient = createLarkMock()
    const calls = []
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async (text, options) => {
        calls.push({ text, options })
        return "[opencode@laptop] 配置查询"
      },
    })
    await processor(p2pEvent("/config get autoApprove"))
    assert.deepEqual(calls, [{ text: "/config get autoApprove", options: { chatId: "oc_chat", allowConfigChanges: true } }])
    assert.equal(larkClient.calls.length, 1)
    assert.equal(larkClient.calls[0][0], "reply")
    assert.equal(larkClient.calls[0][1], "om_1")
    assert.equal(larkClient.calls[0][2], "[opencode@laptop] 配置查询")
  })
})

test("inbound processor supports /whoami for bootstrap", async () => {
  await withInboundConfig(
    (config) => {
      config.inbound.allowedOpenIds = []
    },
    async ({ configPath }) => {
      const replies = []
      const larkClient = {
        replyText: async (...args) => replies.push(args),
        sendText: async () => {},
        getBotOpenId: async () => "ou_bot",
      }
      let handled = 0
      const processor = createInboundProcessor({
        configPath,
        larkClient,
        handleCommand: async () => {
          handled += 1
          return "should-not-run"
        },
      })
      await processor(p2pEvent("/whoami"))
      assert.equal(handled, 0)
      assert.equal(replies.length, 1)
      assert.match(replies[0][1], /open_id：ou_user/)
      assert.match(replies[0][1], /chat_id：oc_chat/)
      assert.match(replies[0][1], /~\/\.config\/opencode\/lark-bridge\/config\.json/)
    },
  )
})

test("inbound processor replies using replyText and deduplicates message_id", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const replies = []
    const larkClient = {
      replyText: async (...args) => replies.push(args),
      sendText: async () => {},
      getBotOpenId: async () => "ou_bot",
    }
    let handled = 0
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => {
        handled += 1
        return "[opencode] ok"
      },
    })
    await processor(p2pEvent("/status"))
    await processor(p2pEvent("/status"))
    assert.equal(handled, 1)
    assert.equal(replies.length, 1)
    assert.equal(replies[0][0], "om_1")
    assert.equal(replies[0][1], "[opencode] ok")
  })
})

test("inbound processor denies unauthorized users and ignores non-commands", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const replies = []
    const larkClient = {
      replyText: async (...args) => replies.push(args),
      sendText: async () => {},
      getBotOpenId: async () => "ou_bot",
    }
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => "[opencode] should-not-run",
    })
    await processor({
      sender: { sender_type: "user", sender_id: { open_id: "ou_other" } },
      message: {
        message_id: "om_3",
        chat_id: "oc_chat",
        chat_type: "p2p",
        message_type: "text",
        content: JSON.stringify({ text: "/status" }),
        mentions: [],
      },
    })
    await processor(p2pEvent("hello", { message_id: "om_4" }))
    assert.equal(replies.length, 1)
    assert.match(replies[0][1], /无权限执行该操作/)
  })
})

test("inbound processor requires bot mention in group and strips mention key", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const replies = []
    const handled = []
    const larkClient = {
      replyText: async (...args) => replies.push(args),
      sendText: async () => {},
      getBotOpenId: async () => "ou_bot",
    }
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async (text) => {
        handled.push(text)
        return "[opencode] ok"
      },
    })
    await processor(
      p2pEvent("", {
        message_id: "om_group_1",
        chat_type: "group",
        content: JSON.stringify({ text: "@_user_1 /status" }),
        mentions: [{ key: "@_user_1", id: "ou_other" }],
      }),
    )
    await processor(
      p2pEvent("", {
        message_id: "om_group_2",
        chat_type: "group",
        content: JSON.stringify({ text: "@_user_1 /status" }),
        mentions: [{ key: "@_user_1", id: "ou_bot" }],
      }),
    )
    assert.deepEqual(handled, ["/status"])
    assert.equal(replies.length, 1)
  })
})

test("inbound processor ignores disabled config and disallowed chats", async () => {
  await withInboundConfig(
    (config) => {
      config.inbound.allowedChatIds = ["oc_allowed"]
    },
    async ({ configPath }) => {
      const larkClient = createLarkMock()
      let handled = 0
      const processor = createInboundProcessor({
        configPath,
        larkClient,
        handleCommand: async () => {
          handled += 1
          return "ok"
        },
      })
      await processor(p2pEvent("/status", { message_id: "om_5" }))
      assert.equal(handled, 0)
    },
  )
  await withInboundConfig(
    (config) => {
      config.inbound.enabled = false
    },
    async ({ configPath }) => {
      const larkClient = createLarkMock()
      let handled = 0
      const processor = createInboundProcessor({
        configPath,
        larkClient,
        handleCommand: async () => {
          handled += 1
          return "ok"
        },
      })
      await processor(p2pEvent("/status", { message_id: "om_6" }))
      assert.equal(handled, 0)
    },
  )
})

test("inbound processor replies with cards by default and text when disabled", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const cards = []
    const texts = []
    const larkClient = {
      replyCard: async (...args) => cards.push(args),
      sendCard: async (...args) => cards.push(args),
      replyText: async (...args) => texts.push(args),
      sendText: async (...args) => texts.push(args),
      getBotOpenId: async () => "ou_bot",
    }
    const longReply = ["[opencode] 长内容", ...Array.from({ length: 10 }, (_, index) => `第 ${index + 1} 行`)].join("\n")
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => longReply,
    })
    await processor(p2pEvent("/status"))
    assert.equal(texts.length, 0)
    assert.equal(cards.length, 1)
    const [messageID, card, options] = cards[0]
    assert.equal(messageID, "om_1")
    assert.equal(options.apiBaseUrl, "https://open.feishu.cn")
    assert.equal(card.schema, "2.0")
    assert.equal(card.header.title.content, "[opencode] 长内容")
    assert.equal(card.body.elements[1].tag, "collapsible_panel")
    assert.equal(card.body.elements[1].expanded, false)
    assert.equal(card.body.elements[1].header.title.content, "展开剩余 6 行（共 10 行）")
  })

  await withInboundConfig(
    (config) => {
      config.lark.useCard = false
    },
    async ({ configPath }) => {
      const cards = []
      const texts = []
      const larkClient = {
        replyCard: async (...args) => cards.push(args),
        sendCard: async (...args) => cards.push(args),
        replyText: async (...args) => texts.push(args),
        sendText: async (...args) => texts.push(args),
        getBotOpenId: async () => "ou_bot",
      }
      const processor = createInboundProcessor({
        configPath,
        larkClient,
        handleCommand: async () => "[opencode] plain reply",
      })
      await processor(p2pEvent("/status"))
      assert.equal(cards.length, 0)
      assert.equal(texts.length, 1)
      assert.equal(texts[0][0], "om_1")
      assert.equal(texts[0][1], "[opencode] plain reply")
    },
  )
})

test("inbound card reply falls back to sending a card when reply fails", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const cards = []
    const logs = []
    const larkClient = {
      replyCard: async () => {
        throw new Error("reply failed")
      },
      sendCard: async (...args) => cards.push(args),
      replyText: async () => {
        throw new Error("reply text should not be used")
      },
      sendText: async () => {
        throw new Error("send text should not be used")
      },
      getBotOpenId: async () => "ou_bot",
    }
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => "[opencode] fallback card",
      logger: { error: (line) => logs.push(line) },
    })
    await processor(p2pEvent("/status"))
    assert.equal(cards.length, 1)
    assert.equal(cards[0][0].schema, "2.0")
    assert.equal(cards[0][1].chatId, "oc_chat")
    assert.ok(logs.some((line) => line.includes("reply failed")))
  })
})

test("inbound processor falls back to sendText when reply fails", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const sent = []
    const logs = []
    const larkClient = {
      replyText: async () => {
        throw new Error("reply failed")
      },
      sendText: async (...args) => sent.push(args),
      getBotOpenId: async () => "ou_bot",
    }
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => "[opencode] fallback",
      logger: { error: (line) => logs.push(line) },
    })
    await processor(p2pEvent("/status"))
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], "[opencode] fallback")
    assert.equal(sent[0][1].chatId, "oc_chat")
    assert.ok(logs.some((line) => line.includes("reply failed")))
  })
})

test("inbound processor reports command errors and handles malformed messages", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const replies = []
    const logs = []
    const larkClient = {
      replyText: async (...args) => replies.push(args),
      sendText: async () => {},
      getBotOpenId: async () => "ou_bot",
    }
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => {
        throw new Error("handler exploded")
      },
      logger: { error: (line) => logs.push(line) },
    })
    await processor(p2pEvent("/status"))
    assert.equal(replies.length, 1)
    assert.match(replies[0][1], /命令执行失败\n原因：handler exploded/)
    assert.ok(logs.some((line) => line.includes("command failed") && line.includes("handler exploded")))

    const ignored = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => "should-not-run",
      logger: { error: (line) => logs.push(line) },
    })
    await ignored(p2pEvent("/status", { message_id: "om_image", message_type: "image" }))
    await ignored(p2pEvent("/status", { message_id: "om_bad_json", content: "not-json" }))
    assert.equal(replies.length, 1)

    await ignored({
      sender: { sender_type: "app", sender_id: { open_id: "ou_bot" } },
      message: {
        message_id: "om_app",
        chat_id: "oc_chat",
        chat_type: "p2p",
        message_type: "text",
        content: JSON.stringify({ text: "/status" }),
      },
    })
    assert.equal(replies.length, 1)
  })
})

test("inbound processor logs fallback failures and tolerates bot info lookup failures", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const logs = []
    const larkClient = {
      replyText: async () => {
        throw new Error("reply failed")
      },
      sendText: async () => {
        throw new Error("send failed")
      },
      getBotOpenId: async () => {
        throw new Error("bot info unavailable")
      },
    }
    let handled = 0
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => {
        handled += 1
        return "[opencode] ok"
      },
      logger: { error: (line) => logs.push(line) },
    })
    await processor(p2pEvent("/status", { message_id: "om_fallback_fail" }))
    await processor(
      p2pEvent("", {
        message_id: "om_group_fallback",
        chat_type: "group",
        content: JSON.stringify({ text: "@_user_1 /status" }),
        mentions: [{ key: "@_user_1", id: "ou_user" }],
      }),
    )
    assert.equal(handled, 2)
    assert.ok(logs.some((line) => line.includes("reply failed")))
    assert.ok(logs.some((line) => line.includes("fallback send failed") && line.includes("send failed")))
    assert.ok(logs.some((line) => line.includes("getBotOpenId failed") && line.includes("bot info unavailable")))
  })
})

test("inbound processor logs config read failures", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    await writeFile(configPath, "not valid json")
    const logs = []
    let handled = 0
    const larkClient = createLarkMock()
    const processor = createInboundProcessor({
      configPath,
      larkClient,
      handleCommand: async () => {
        handled += 1
        return "should-not-run"
      },
      logger: { error: (line) => logs.push(line) },
    })
    await processor(p2pEvent("/status"))
    assert.equal(handled, 0)
    assert.equal(larkClient.calls.length, 0)
    assert.ok(logs.some((line) => line.includes("inbound config read failed")))
  })
})

test("startInbound safely skips disabled config, missing credentials, and SDK failures", async () => {
  await withInboundConfig(
    (config) => {
      config.inbound.enabled = false
    },
    async ({ configPath }) => {
      const stop = await startInbound({ configPath, larkClient: createLarkMock(), sdkLoader: async () => ({}) })
      assert.equal(typeof stop, "function")
      stop()
    },
  )
  await withInboundConfig(
    (config) => {
      config.lark.credentialsFile = "/nonexistent/lark-credentials.json"
    },
    async ({ configPath }) => {
      const logs = []
      const stop = await startInbound({
        configPath,
        larkClient: createLarkMock(),
        logger: { error: (line) => logs.push(line) },
      })
      assert.equal(typeof stop, "function")
      stop()
      assert.ok(logs.some((line) => line.includes("inbound credentials read failed")))
    },
  )
  await withInboundConfig(undefined, async ({ configPath }) => {
    const logs = []
    const stop = await startInbound({
      configPath,
      larkClient: createLarkMock(),
      sdkLoader: async () => {
        throw new Error("sdk unavailable")
      },
      logger: { error: (line) => logs.push(line) },
    })
    assert.equal(typeof stop, "function")
    stop()
    assert.ok(logs.some((line) => line.includes("Lark SDK load failed") && line.includes("sdk unavailable")))
  })
})

test("startInbound logs websocket start and close failures", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const logs = []
    const failingSdk = {
      LoggerLevel: { warn: 2 },
      WSClient: class {
        async start() {
          throw new Error("connect failed")
        }
      },
      EventDispatcher: class {
        register() {
          return this
        }
      },
    }
    const stop = await startInbound({
      configPath,
      larkClient: createLarkMock(),
      sdkLoader: async () => failingSdk,
      logger: { error: (line) => logs.push(line) },
    })
    stop()
    assert.ok(logs.some((line) => line.includes("Lark inbound start failed") && line.includes("connect failed")))

    const closeLogs = []
    const closeErrorSdk = {
      LoggerLevel: { warn: 2 },
      WSClient: class {
        async start() {}
        close() {
          throw new Error("close exploded")
        }
      },
      EventDispatcher: class {
        register() {
          return this
        }
      },
    }
    const closeStop = await startInbound({
      configPath,
      larkClient: createLarkMock(),
      sdkLoader: async () => closeErrorSdk,
      logger: { error: (line) => closeLogs.push(line) },
    })
    closeStop()
    assert.ok(closeLogs.some((line) => line.includes("Lark inbound close failed") && line.includes("close exploded")))
  })
})

test("startInbound shares one WS connection across plugin instances and closes after last lease", async () => {
  await withInboundConfig(undefined, async ({ configPath }) => {
    const created = []
    const fakeSdk = {
      LoggerLevel: { warn: 2 },
      WSClient: class {
        constructor(params) {
          this.params = params
          this.started = false
          this.closed = false
          created.push(this)
        }
        async start({ eventDispatcher }) {
          this.started = true
          this.eventDispatcher = eventDispatcher
        }
        close(options) {
          this.closed = true
          this.closeOptions = options
        }
      },
      EventDispatcher: class {
        register(handlers) {
          this.handlers = handlers
          return this
        }
      },
    }
    const replies = []
    const larkClient = {
      replyText: async (...args) => replies.push(args),
      sendText: async () => {},
      getBotOpenId: async () => "ou_bot",
    }
    const stop1 = await startInbound({ configPath, larkClient, sdkLoader: async () => fakeSdk })
    const stop2 = await startInbound({ configPath, larkClient, sdkLoader: async () => fakeSdk })
    assert.equal(created.length, 1)
    assert.equal(created[0].started, true)
    const handler = created[0].eventDispatcher.handlers["im.message.receive_v1"]
    await handler(p2pEvent("/config get autoApprove"))
    assert.equal(replies.length, 1)
    assert.match(replies[0][1], /autoApprove = false/)
    stop1()
    assert.equal(created[0].closed, false)
    stop2()
    assert.equal(created[0].closed, true)
  })
})
