#!/usr/bin/env node
// Dev helper: run the plugin's OpenAI-compatible loader with the stored account.
// Usage: node scripts/test-plugin.mjs <model> <prompt> [--no-stream]
import { readFileSync } from "node:fs"
import process from "node:process"
import plugin from "../index.mjs"

const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const stored = JSON.parse(readFileSync(authFile, "utf8")).quark
if (!stored) throw new Error("quark not signed in")
const auth = { type: stored.type, key: stored.key }

const model = process.argv[2] || "qwen3.8-flash"
const prompt = process.argv[3] || "只回复 plugin-ok"
const stream = !process.argv.includes("--no-stream")

const hooks = await plugin()
const loaded = await hooks.auth.loader(async () => auth)
const body = {
  model,
  stream,
  messages: [
    { role: "system", content: "你是一个简洁的助手。" },
    { role: "user", content: prompt },
  ],
}
const started = Date.now()
const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-quark-session": `t-${started}` },
  body: JSON.stringify(body),
})
console.log("status:", res.status, res.headers.get("content-type"))
const raw = await res.text()
if (!stream) {
  console.log("body:", raw.slice(0, 2000))
} else {
  const lines = raw.split("\n")
  let text = ""
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue
    const data = line.slice(6)
    if (data === "[DONE]") { console.log("[DONE]"); continue }
    try {
      const j = JSON.parse(data)
      const d = j.choices?.[0]?.delta
      if (d?.content) { text += d.content; process.stdout.write(d.content) }
      if (j.choices?.[0]?.finish_reason) console.log("\nfinish:", j.choices[0].finish_reason)
    } catch { console.log("bad line:", line.slice(0, 200)) }
  }
  console.log("\ntext:", JSON.stringify(text))
}
console.log("elapsed:", Date.now() - started, "ms")
process.exit(0)
