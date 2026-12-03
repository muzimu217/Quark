// OpenAI-compatible plumbing around the Kbot browser bridge.
//
// Kbot's controller takes one plain-text card per turn and keeps the
// conversation in its own session. Magpie (and the OpenAI SDK) sends the whole
// conversation on every request, so:
//   - a new Magpie session sends the system prompt plus all turns once;
//   - later turns of the same session send only the newest user message,
//     because the Kbot session already holds the earlier turns.

export const DEFAULT_MODEL = "qwen3.8-flash"
export const AGENT_MODEL = "kbot-agent"

export function textOfContent(content) {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  const parts = []
  for (const p of content) {
    if (typeof p === "string") parts.push(p)
    else if (p?.type === "text" && typeof p.text === "string") parts.push(p.text)
    else if (p?.type === "image_url") parts.push("[图片]")
  }
  return parts.join("")
}

export function promptForMessages(messages, { includeHistory = true } = {}) {
  const list = Array.isArray(messages) ? messages : []
  const system = list.filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => textOfContent(m.content).trim())
    .filter(Boolean)
    .join("\n\n")
  const turns = list.filter((m) => m.role !== "system" && m.role !== "developer")
  if (!includeHistory) {
    const last = turns[turns.length - 1]
    const text = textOfContent(last?.content).trim()
    if (text) return text
    return turns.map((m) => textOfContent(m.content)).filter(Boolean).join("\n\n")
  }
  const lines = []
  if (system) lines.push(`[系统指令]\n${system}`)
  for (const m of turns) {
    const text = textOfContent(m.content).trim()
    if (!text) continue
    const role = m.role === "assistant" ? "助手" : m.role === "tool" ? "工具结果" : "用户"
    lines.push(`[${role}]\n${text}`)
  }
  return lines.join("\n\n")
}

export function lastUserText(messages) {
  const list = Array.isArray(messages) ? messages : []
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i]?.role === "user") return textOfContent(list[i].content).trim()
  }
  return ""
}

/** SSE chunk in the shape the OpenAI SDK expects. */
export function sseChunk({ id, model, content, role, finishReason = null }) {
  const delta = {}
  if (role) delta.role = role
  if (content) delta.content = content
  return `data: ${JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`
}

export function sseDone() {
  return "data: [DONE]\n\n"
}

export function completionJson({ id, model, content }) {
  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content },
      finish_reason: "stop",
    }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }
}

export function errorJson(message) {
  return { error: { message: String(message ?? "Kbot 请求失败"), type: "kbot_error" } }
}

export function newRequestId() {
  return `magpie-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`
}
