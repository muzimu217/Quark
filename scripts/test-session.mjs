#!/usr/bin/env node
// Dev helper: exercise the plugin's session + bridge with cookies captured
// from the live Quark window. No Magpie involved.
import { readFileSync, readdirSync } from "node:fs"
import { QuarkSession, makeBinding } from "../lib/session.mjs"
import { startChat, pollChat, rawToText, deltaFromSnapshot } from "../lib/bridge.mjs"

const fileArg = process.argv[2]
const file = fileArg || `tmp/${readdirSync("tmp").filter((x) => x.startsWith("cookies-")).sort().pop()}`
const cookies = JSON.parse(readFileSync(file, "utf8"))
console.log("cookies:", file, cookies.length)

const binding = makeBinding(cookies, {})
console.log("binding:", JSON.stringify({ accountId: binding.accountId, name: binding.name, cookies: binding.cookies.length }))

const session = new QuarkSession(binding)
try {
  await session.ready()
  console.log("session ready, port:", session.launched?.port)
  const st = await session.state()
  console.log("state.user:", JSON.stringify(st?.user))
  console.log("state.storage keys:", Object.keys(st?.storage ?? {}))
  console.log("state.login:", st?.storage?.["qk-search-bar-login-state"])
  console.log("binding2:", JSON.stringify(makeBinding(cookies, st || {}), (k, v) => k === "cookies" ? v.length : v))
  const reqId = `test-${Date.now()}`
  await startChat(session.cdp, {
    text: "你好，只回复 ok",
    model: "qwen3.8-flash",
    reqId,
    newSession: true,
  })
  let chunks = []
  let emitted = ""
  const until = Date.now() + 120_000
  while (Date.now() < until) {
    const p = await pollChat(session.cdp, reqId)
    if (!p) break
    if (p.chunks?.length) chunks.push(...p.chunks)
    const full = rawToText(chunks)
    const d = deltaFromSnapshot(emitted, full)
    if (d.delta) {
      emitted = d.full
      process.stdout.write(d.delta)
    }
    if (p.error) { console.log("\nerror:", p.error); break }
    if (p.done) { console.log("\ndone"); break }
    await new Promise((r) => setTimeout(r, 150))
  }
  console.log("\nfull:", JSON.stringify(emitted))
} finally {
  await session.close()
}
