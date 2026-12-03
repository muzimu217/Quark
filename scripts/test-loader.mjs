#!/usr/bin/env node
// Dev helper: exercise the plugin's OpenAI-compatible loader end to end.
import { readFileSync, readdirSync } from "node:fs"
import plugin from "../index.mjs"
import { makeBinding, closeAllSessions } from "../lib/session.mjs"

const file = process.argv[2] || `tmp/${readdirSync("tmp").filter((x) => x.startsWith("cookies-")).sort().pop()}`
const cookies = JSON.parse(readFileSync(file, "utf8"))
const binding = makeBinding(cookies, {})
const auth = { type: "api", key: JSON.stringify(binding) }

const hooks = await plugin()
const loaded = await hooks.auth.loader(async () => auth)
const body = {
  model: process.argv[3] || "qwen3.8-flash",
  stream: true,
  messages: [
    { role: "system", content: "你是一个简洁的助手。" },
    { role: "user", content: process.argv[4] || "你好，只回复 ok" },
  ],
}
const started = Date.now()
const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-quark-session": `test-${started}` },
  body: JSON.stringify(body),
})
console.log("status:", res.status, res.headers.get("content-type"))
const reader = res.body.getReader()
const decoder = new TextDecoder()
let buf = ""
let text = ""
while (true) {
  const { done, value } = await reader.read()
  if (done) break
  buf += decoder.decode(value, { stream: true })
  const lines = buf.split("\n")
  buf = lines.pop() || ""
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue
    const data = line.slice(6)
    if (data === "[DONE]") { console.log("\n[DONE]"); continue }
    try {
      const j = JSON.parse(data)
      const d = j.choices?.[0]?.delta
      if (d?.content) { text += d.content; process.stdout.write(d.content) }
      if (j.choices?.[0]?.finish_reason) console.log("\nfinish:", j.choices[0].finish_reason)
    } catch { console.log("bad line:", line.slice(0, 200)) }
  }
}
console.log("\ntext:", JSON.stringify(text))
console.log("elapsed:", Date.now() - started, "ms")
await closeAllSessions()
process.exit(0)
