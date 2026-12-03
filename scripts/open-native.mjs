#!/usr/bin/env node
// Dev helper: open the native Quark profile, print ucParams + a session id,
// and keep the browser alive for direct-API probing.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { launchBrowser } from "../lib/quark.mjs"
import { connect, sleep } from "../lib/cdp.mjs"
import { prepareKbotPage } from "../lib/session.mjs"
import { waitForChatReady } from "../lib/bridge.mjs"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function defaultNativeProfile() {
  const base = path.join(process.env.LOCALAPPDATA || "", "magpie-quark-kbot")
  const candidates = []
  for (const dir of [base, path.join(base, "profiles")]) {
    try {
      for (const name of readdirSync(dir)) if (name !== "profiles") candidates.push(path.join(dir, name))
    } catch { /* no dir */ }
  }
  for (const p of candidates) {
    const leveldb = path.join(p, "Default", "Local Storage", "leveldb")
    try {
      for (const f of readdirSync(leveldb)) {
        if (readFileSync(path.join(leveldb, f)).includes(Buffer.from("qk-search-bar-login-state"))) return p
      }
    } catch { /* locked */ }
  }
  return candidates[0]
}

const PROFILE = arg("profile") || defaultNativeProfile()
const HOLD_MS = Number(arg("hold", "600")) * 1000
if (!PROFILE || !existsSync(PROFILE)) throw new Error("no native profile")

const launched = await launchBrowser({ kind: "quark", url: "about:blank", profileDir: PROFILE })
const cdp = (await connect(launched.port, "about:blank")).cdp
await prepareKbotPage(cdp)
await waitForChatReady(cdp, { timeoutMs: 60000 })
const uc = await cdp.evaluate(`
  const call = (p) => new Promise((res) => { try { chrome.publicParamsPrivate.ucParams(p, (v) => res(v)) } catch (e) { res({ err: String(e) }) } });
  return await call("utmtxssnnnvebipfdnfrkp");
`)
const state = await cdp.evaluate(`
  const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
  if (!a) return { error: "no chatAPI" };
  if (!a.state.currentSessionId) await a.controller.createSession();
  await new Promise((r) => setTimeout(r, 800));
  return { sessionId: a.state.currentSessionId, isLogin: a.state.isLogin };
`)
console.log(JSON.stringify({ port: launched.port, profile: PROFILE, uc, state }, null, 2))
console.log(`holding browser for ${HOLD_MS / 1000}s`)
await sleep(HOLD_MS)
try { cdp.close() } catch { /* ignore */ }
process.exit(0)
