#!/usr/bin/env node
// Dev probe: can Quark run headless and still expose the native signing APIs
// Kbot needs? If yes the plugin can stop showing a window.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { launchBrowser, closeBrowser } from "../lib/quark.mjs"
import { connect, sleep } from "../lib/cdp.mjs"
import { prepareKbotPage } from "../lib/session.mjs"
import { waitForChatReady, startChat, pollChat, rawToText } from "../lib/bridge.mjs"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
function defaultNativeProfile() {
  const base = path.join(process.env.LOCALAPPDATA || "", "magpie-quark-kbot")
  const candidates = []
  for (const dir of [base, path.join(base, "profiles")]) {
    try { for (const name of readdirSync(dir)) if (name !== "profiles") candidates.push(path.join(dir, name)) } catch {}
  }
  for (const p of candidates) {
    const leveldb = path.join(p, "Default", "Local Storage", "leveldb")
    try {
      for (const f of readdirSync(leveldb)) {
        if (readFileSync(path.join(leveldb, f)).includes(Buffer.from("qk-search-bar-login-state"))) return p
      }
    } catch {}
  }
  return candidates[0]
}
const PROFILE = arg("profile") || defaultNativeProfile()
if (!PROFILE || !existsSync(PROFILE)) throw new Error("no native profile")

const launched = await launchBrowser({ kind: "quark", url: "about:blank", profileDir: PROFILE, headless: true })
console.log("launched headless on", launched.port)
let cdp
try {
  cdp = (await connect(launched.port, "about:blank")).cdp
  await prepareKbotPage(cdp)
  await waitForChatReady(cdp, { timeoutMs: 60000 })
  const apis = await cdp.evaluate(`
    return {
      account: !!chrome.account?.getUserInfo,
      publicParams: !!chrome.publicParamsPrivate?.ucParams,
      securityGuard: !!chrome.quarkWirelessSecurityGuardPrivate?.sign,
      href: location.href,
    };
  `)
  console.log("native apis:", JSON.stringify(apis))
  const reqId = `headless-${Date.now()}`
  await startChat(cdp, { text: "只回复 headless", model: "qwen3.8-flash", reqId, newSession: true })
  let chunks = []
  const until = Date.now() + 60000
  while (Date.now() < until) {
    const p = await pollChat(cdp, reqId)
    if (!p) break
    if (p.chunks?.length) chunks.push(...p.chunks)
    if (p.error) { console.log("error:", p.error); break }
    if (p.done) break
    await sleep(200)
  }
  console.log("answer:", JSON.stringify(rawToText(chunks)))
} finally {
  try { cdp?.close() } catch {}
  await closeBrowser(launched, { removeProfile: false })
}
process.exit(0)
