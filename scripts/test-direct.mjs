#!/usr/bin/env node
// Dev test: direct HTTP chat through the WsgSigner — no CDP page driving, no
// permanently running browser. The signer starts headless Quark only to sign.
import { readFileSync } from "node:fs"
import process from "node:process"
import plugin from "../index.mjs"
import { signerFor, closeAllSigners } from "../lib/signer.mjs"
import { findNativeProfile } from "../lib/session.mjs"
import { chatRequest, chatBody, parseSse, REQ_DETAIL_HOST, REQ_DETAIL_PATH } from "../lib/direct.mjs"
import { buildChatQuery } from "../lib/direct.mjs"

const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const stored = JSON.parse(readFileSync(authFile, "utf8")).quark
if (!stored) throw new Error("quark is not signed in")
const binding = JSON.parse(stored.key)

function cookieFor(host) {
  return (binding.cookies || []).filter((c) => {
    const d = c.domain || ""
    return host === d || host.endsWith(d) || (d.startsWith(".") && host.endsWith(d.slice(1)))
  }).map((c) => `${c.name}=${c.value}`).join("; ")
}

const model = process.argv[2] || "qwen3.8-flash"
const text = process.argv[3] || "只回复 direct-ok"
console.log("model:", model, "text:", text)

const signer = signerFor({
  accountId: binding.accountId,
  profileDir: binding.profileDir || findNativeProfile(binding.uid),
})
const started = Date.now()
const wsg = await signer.ensureFresh()
console.log("wsg ready in", Date.now() - started, "ms (browser will auto-close after idle)")

const reqId = `direct-${Date.now()}`
// Session and topic ids are generated client-side (32 chars from the same
// alphabet the page uses).
const sessionId = process.argv[4] || wsg.sessionId || randomId()
const topicId = randomId()

function randomId() {
  const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-"
  return Array.from({ length: 32 }, () => chars[Math.floor(Math.random() * chars.length)]).join("")
}
const body = chatBody({
  reqId,
  sessionId,
  topicId: binding.kbotTopicId || "",
  model,
  messages: [{ mime_type: "text/plain", content: text, meta_data: {}, status: "complete" }],
})
const res = await chatRequest({
  wsg,
  signer,
  body,
  reqId,
  cookieHeader: cookieFor("chat-quark2.qianwen.com"),
})
console.log("status:", res.status, res.headers.get("content-type"))
let out = ""
let lastStatus = ""
for await (const frame of parseSse(res)) {
  out = frame.content // frames carry the full snapshot so far
  lastStatus = frame.status
  process.stdout.write(".")
}
console.log("\nstatus:", lastStatus, "answer:", JSON.stringify(out))
console.log("elapsed:", Date.now() - started, "ms")
await closeAllSigners()
process.exit(0)
