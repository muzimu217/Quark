#!/usr/bin/env node
// Capture the Agent task protocol from a live signed-in Quark page.
//
// For the direct (browser-free) agent implementation we need to know exactly
// how the page makes the async task request and how it polls for the result:
//   - POST /api/v1/chat/snap      (create / poll the task)
//   - GET  /api/v1/session/req/detail
// This script drives the page's own controller once (so the task really runs),
// records every matching request URL (with its signature query), request body
// and response body, and writes tmp/agent-capture.json.
import { writeFileSync, readdirSync, readFileSync, existsSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { launchBrowser, closeBrowser } from "../lib/quark.mjs"
import { connect, waitForPage } from "../lib/cdp.mjs"
import { prepareKbotPage } from "../lib/session.mjs"
import { waitForChatReady, startChat } from "../lib/bridge.mjs"

function defaultNativeProfile() {
  const base = path.join(process.env.LOCALAPPDATA || "", "magpie-quark-kbot")
  const candidates = []
  for (const dir of [base, path.join(base, "profiles")]) {
    try { for (const n of readdirSync(dir)) if (n !== "profiles") candidates.push(path.join(dir, n)) } catch {}
  }
  const scored = candidates.map((p) => {
    let score = 0
    const leveldb = path.join(p, "Default", "Local Storage", "leveldb")
    try {
      for (const f of readdirSync(leveldb)) {
        const buf = readFileSync(path.join(leveldb, f))
        if (buf.includes(Buffer.from("qk-search-bar-login-state"))) score += 10
        if (buf.includes(Buffer.from("101457650880"))) score += 5
      }
    } catch {}
    return { p, score }
  }).sort((a, b) => b.score - a.score)
  return scored[0]?.p
}

const PROFILE = process.argv[2] || defaultNativeProfile()
const TIMEOUT = Number(process.env.AGENT_TIMEOUT || 150) * 1000
if (!PROFILE || !existsSync(PROFILE)) throw new Error("no native profile")

const INTERESTING = /(chat\/snap|session\/req\/detail|browser-agent-api|chat-quark2|chat-api-quark2)/i

function interesting(url) {
  try { return INTERESTING.test(new URL(url).origin + new URL(url).pathname) } catch { return false }
}

function trim(v, n = 200_000) {
  if (typeof v !== "string") return v
  return v.length > n ? v.slice(0, n) + `...(+${v.length - n})` : v
}

async function main() {
  console.log("profile:", PROFILE)
  const launched = await launchBrowser({ kind: "quark", url: "about:blank", profileDir: PROFILE, headless: true })
  console.log("port:", launched.port)
  let cdp
  try {
    const page = await waitForPage(launched.port, "about:blank", 20000).catch(() => null)
    if (!page) throw new Error("no about:blank target")
    cdp = (await connect(launched.port, "about:blank")).cdp
    await prepareKbotPage(cdp)
    const kbotPage = await waitForPage(launched.port, "kbot.quark.cn", 20000).catch(() => null)
    if (kbotPage && kbotPage.webSocketDebuggerUrl !== cdp.ws.url) {
      cdp.close()
      cdp = (await connect(launched.port, "kbot.quark.cn")).cdp
      await prepareKbotPage(cdp)
    }
    await waitForChatReady(cdp, { timeoutMs: 60000 })
    console.log("chat ready")

    const reqs = new Map()
    const captured = []
    cdp.on(async (msg) => {
      try {
        if (msg.method === "Network.requestWillBeSent") {
          const { requestId, request } = msg.params
          if (interesting(request.url)) {
            reqs.set(requestId, { url: request.url, method: request.method, headers: request.headers, postData: request.postData })
            console.log("->", request.method, request.url.slice(0, 140))
          }
          return
        }
        if (msg.method === "Network.responseReceived") {
          const r = reqs.get(msg.params.requestId)
          if (r) { r.status = msg.params.response.status; r.mime = msg.params.response.mimeType; r.responseHeaders = msg.params.response.headers }
          return
        }
        if (msg.method === "Network.loadingFinished") {
          const r = reqs.get(msg.params.requestId)
          if (!r) return
          let body = null
          try { body = trim((await cdp.send("Network.getResponseBody", { requestId: msg.params.requestId })).body) } catch {}
          captured.push({ ...r, body })
        }
      } catch (e) { console.error("cap err", e?.message) }
    })
    await cdp.send("Network.enable", { maxTotalBufferSize: 200_000_000, maxResourceBufferSize: 50_000_000 })

    const reqId = `capagent-${Date.now()}`
    console.log("sending agent task reqId:", reqId)
    await startChat(cdp, {
      text: "请打开 https://example.com 并告诉我页面标题，只回答标题",
      model: "qwen3p8-27b-browser-agent",
      reqId,
      newSession: true,
    })

    const until = Date.now() + TIMEOUT
    while (Date.now() < until) {
      const hit = captured.find((r) => /session\/req\/detail/.test(r.url) && r.body && /multi_load/.test(r.body))
      if (hit) { console.log("got final detail body"); break }
      await new Promise((r) => setTimeout(r, 2000))
    }

    writeFileSync("tmp/agent-capture.json", JSON.stringify({ at: new Date().toISOString(), profile: PROFILE, reqId, captured }, null, 2), "utf8")
    console.log("captured:", captured.length, "saved tmp/agent-capture.json")
  } finally {
    try { cdp?.close() } catch {}
    await closeBrowser(launched, { removeProfile: false })
  }
}

main().catch((e) => { console.error(e?.stack ?? e); process.exit(1) })
