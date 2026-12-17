import test from "node:test"
import assert from "node:assert/strict"
import { CARD_PREVIEW_LINES, createMessageCard } from "../src/cards.js"

test("short messages become a card with the first line as header and the rest as markdown", () => {
  const card = createMessageCard("[opencode@laptop] 任务完成\n会话：测试会话\n项目：project-one\nID：ses_test")
  assert.deepEqual(card, {
    schema: "2.0",
    header: {
      title: {
        tag: "plain_text",
        content: "[opencode@laptop] 任务完成",
      },
    },
    body: {
      elements: [
        {
          tag: "markdown",
          content: "会话：测试会话\n项目：project-one\nID：ses_test",
        },
      ],
    },
  })
})

test("single-line messages use the body without a header", () => {
  const card = createMessageCard("[opencode] 无权限执行该操作")
  assert.deepEqual(card, {
    schema: "2.0",
    body: {
      elements: [{ tag: "markdown", content: "[opencode] 无权限执行该操作" }],
    },
  })
})

test("long messages keep full content and fold the remaining lines", () => {
  const title = "[opencode] 工具调用详情"
  const bodyLines = Array.from({ length: CARD_PREVIEW_LINES + 3 }, (_, index) => `第 ${index + 1} 行`)
  const card = createMessageCard([title, ...bodyLines].join("\n"))

  assert.equal(card.header.title.content, title)
  const [preview, panel] = card.body.elements
  assert.equal(preview.tag, "markdown")
  assert.equal(preview.content, bodyLines.slice(0, CARD_PREVIEW_LINES).join("\n"))
  assert.equal(panel.tag, "collapsible_panel")
  assert.equal(panel.expanded, false)
  assert.equal(panel.header.title.content, `展开剩余 3 行（共 ${CARD_PREVIEW_LINES + 3} 行）`)
  assert.equal(panel.elements[0].content, bodyLines.slice(CARD_PREVIEW_LINES).join("\n"))

  const combined = [preview.content, panel.elements[0].content].join("\n")
  assert.equal(combined, bodyLines.join("\n"))
})

test("fold preview line count can be customized and CRLF is normalized", () => {
  const card = createMessageCard("标题\r\n一\r\n二\r\n三", { previewLines: 1 })
  assert.equal(card.header.title.content, "标题")
  assert.equal(card.body.elements[0].content, "一")
  assert.equal(card.body.elements[1].header.title.content, "展开剩余 2 行（共 3 行）")
  assert.equal(card.body.elements[1].elements[0].content, "二\n三")
})
