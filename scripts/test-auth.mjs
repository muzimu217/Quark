#!/usr/bin/env node
// Dev helper: run the loader with the auth Magpie stored for quark.
import { readFileSync } from "node:fs"
import plugin from "../index.mjs"
import { closeAllSessions } from "../lib/session.mjs"

const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const j = JSON.parse(readFileSync(authFile, "utf8"))
const stored = j.quark
if (!stored) throw new Error("quark is not signed in")
const auth = { type: stored.type, key: stored.key }
const hooks = await plugin()
const started = Date.now()
const loaded = await hooks.auth.loader(async () => auth)
console.log("loader ready", Date.now() - started, "ms")
const res = await loaded.fetch(`${loaded.baseURL}/chat/completions`, {
  method: "POST",
  headers: { "content-type": "application/json", "x-quark-session": `test-${started}` },
  body: JSON.stringify({
    model: process.argv[2] || "qwen3.8-flash",
    stream: true,
    messages: [{ role: "user", content: process.argv[3] || "只回复 ok" }],
  }),
})
console.log("status", res.status, "after", Date.now() - started, "ms")
const reader = res.body.getReader()
const dec = new TextDecoder()
let buf = "", text = ""
while (true) {
  const { done, value } = await reader.read()
  if (done) break
  buf += dec.decode(value, { stream: true })
  const lines = buf.split("\n"); buf = lines.pop() || ""
  for (const line of lines) {
    if (!line.startsWith("data: ")) continue
    const data = line.slice(6)
    if (data === "[DONE]") continue
    try {
      const d = JSON.parse(data).choices?.[0]?.delta
      if (d?.content) { text += d.content; process.stdout.write(d.content) }
    } catch {}
  }
}
console.log("\ntext:", JSON.stringify(text), "total", Date.now() - started, "ms")
await closeAllSessions()
process.exit(0)
