#!/usr/bin/env node
// Debug: build a signed query exactly as the plugin would, then reconstruct
// the sign text from the FINAL URL (as the server does) and verify the sign
// matches via the native API. Prints where they diverge.
import { readFileSync } from "node:fs"
import process from "node:process"
import { createHash } from "node:crypto"
import { signerFor, closeAllSigners } from "../lib/signer.mjs"
import { buildChatQuery, chatBody, CHAT_HOST, CHAT_PATH } from "../lib/direct.mjs"
import { findNativeProfile } from "../lib/session.mjs"

const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const stored = JSON.parse(readFileSync(authFile, "utf8")).quark
const binding = JSON.parse(stored.key)

const signer = signerFor({ accountId: binding.accountId, profileDir: binding.profileDir || findNativeProfile(binding.uid) })
const wsg = await signer.ensureFresh()
const body = chatBody({
  reqId: `dbg-${Date.now()}`,
  sessionId: "",
  topicId: "",
  model: "qwen3.8-flash",
  messages: [{ mime_type: "text/plain", content: "hi", meta_data: {}, status: "complete" }],
})
const q = await buildChatQuery({ wsg, signer, body, path: CHAT_PATH })

// What we actually send:
const url = `${CHAT_HOST}${CHAT_PATH}?${q}`
// Reconstruct the sign text from the final URL exactly like the server:
const u = new URL(url)
const pairs = u.search.slice(1).split("&").map((p) => p.split("="))
const entries = {}
for (const [k, v] of pairs) if (k && k !== "sign") entries[k] = v ?? ""
const sorted = Object.entries(entries).sort().map(([k, v]) => `${k}=${v}`).join("&")
const bodyHash = createHash("md5").update(body).digest("hex")
const serverText = `POST${u.pathname}${sorted}${bodyHash}`
console.log("URL:", url.slice(0, 200))
console.log("server text:", JSON.stringify(serverText.slice(0, 400)))
console.log("our sign:", q.get("sign"))

// Ask the native API what it signs for the server text:
const out = await signer.sign(serverText, "quark")
console.log("native sign of server text:", out)
console.log("MATCH:", out === q.get("sign"))
await closeAllSigners()
process.exit(0)
