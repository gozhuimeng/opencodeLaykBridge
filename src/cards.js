export const CARD_PREVIEW_LINES = 4

function normalizeText(text) {
  return typeof text === "string" ? text.replace(/\r\n?/g, "\n") : ""
}

export function createMessageCard(text, { previewLines = CARD_PREVIEW_LINES } = {}) {
  const normalized = normalizeText(text)
  const lines = normalized.split("\n")
  let title = ""
  let bodyLines = lines

  if (lines.length > 1 && lines[0].trim() && lines.slice(1).join("\n").trim()) {
    title = lines[0]
    bodyLines = lines.slice(1)
  }

  const limit = Math.max(1, Number.isFinite(previewLines) ? Math.floor(previewLines) : CARD_PREVIEW_LINES)
  const elements = []

  if (bodyLines.length > limit) {
    const preview = bodyLines.slice(0, limit).join("\n")
    const hiddenLines = bodyLines.slice(limit)
    elements.push({ tag: "markdown", content: preview })
    elements.push({
      tag: "collapsible_panel",
      expanded: false,
      header: {
        title: {
          tag: "plain_text",
          content: `展开剩余 ${hiddenLines.length} 行（共 ${bodyLines.length} 行）`,
        },
      },
      elements: [{ tag: "markdown", content: hiddenLines.join("\n") }],
    })
  } else {
    elements.push({ tag: "markdown", content: bodyLines.join("\n") })
  }

  const card = { schema: "2.0" }
  if (title) card.header = { title: { tag: "plain_text", content: title } }
  card.body = { elements }
  return card
}
