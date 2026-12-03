#!/usr/bin/env node
/**
 * Re-capture Kbot's live API with an already signed-in native Quark profile.
 *
 * Sends one normal chat and one agent task, records every /api request and
 * response (including the agent's /api/v1/chat/snap polling), and writes the
 * result to tmp/recapture-*.json.
 *
 * Usage:
 *   node scripts/recapture-api.mjs
 *   node scripts/recapture-api.mjs --profile "C:\...\magpie-quark-kbot\login-..." --keep-open
 */
import { existsSync, mkdirSync, writeFileSync, readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"
import { launchBrowser, closeBrowser, readKbotState } from "../lib/quark.mjs"
import { connect, sleep, waitForPage } from "../lib/cdp.mjs"
import { prepareKbotPage } from "../lib/session.mjs"
import {
  waitForChatReady,
  startChat,
  pollChat,
  peekAnswer,
  cancelChat,
  rawToText,
} from "../lib/bridge.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const TMP = path.join(ROOT, "tmp")
mkdirSync(TMP, { recursive: true })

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
  // Prefer a profile that has a native account, i.e. Local Storage with a
  // qk-search-bar-login-state entry. Fall back to the newest.
  const scored = candidates
    .map((p) => {
      const leveldb = path.join(p, "Default", "Local Storage", "leveldb")
      let score = 0
      try {
        for (const f of readdirSync(leveldb)) {
          const buf = readFileSync(path.join(leveldb, f))
          if (buf.includes(Buffer.from("qk-search-bar-login-state"))) score += 10
          if (buf.includes(Buffer.from("101457650880"))) score += 5
        }
      } catch { /* locked */ }
      return { p, score }
    })
    .sort((a, b) => b.score - a.score)
  return scored[0]?.p
}

const PROFILE = arg("profile") || defaultNativeProfile()
const KEEP_OPEN = process.argv.includes("--keep-open")
const AGENT_TIMEOUT = Number(arg("agent-timeout", "180")) * 1000
if (!PROFILE || !existsSync(PROFILE)) throw new Error("找不到可用的夸克原生配置，请用 --profile 指定")

const INTERESTING = /(chat-quark2|chat-api-quark2|browser-agent-api|agent-member|workspace-|kbot\.quark\.cn\/api|\/api\/)/i
const STATIC = /\.(js|css|png|jpe?g|gif|webp|svg|woff2?|ttf|ico|mp4|map)(\?|$)/i

function interesting(url) {
  try {
    const u = new URL(url)
    if (STATIC.test(u.pathname)) return false
    return INTERESTING.test(url)
  } catch { return false }
}

function trim(v, n = 300_000) {
  if (typeof v !== "string") return v
  return v.length > n ? v.slice(0, n) + `\n...[truncated ${v.length - n}]` : v
}

async function runTurn(cdp, { text, model, timeoutMs, label }) {
  const reqId = `recap-${label}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`
  console.log(`\n[${label}] send model=${model} reqId=${reqId}`)
  await startChat(cdp, { text, model, reqId, newSession: true })
  const frames = []
  const snapshots = []
  let lastAnswer = null
  let emitted = ""
  const started = Date.now()
  const until = started + timeoutMs
  while (Date.now() < until) {
    const p = await pollChat(cdp, reqId).catch(() => null)
    if (p?.chunks?.length) frames.push(...p.chunks)
    const ans = await peekAnswer(cdp, reqId).catch(() => null)
    if (ans) {
      lastAnswer = ans
      const last = snapshots[snapshots.length - 1]
      const key = JSON.stringify({ s: ans.status, c: ans.content })
      if (!last || last.key !== key) {
        snapshots.push({ at: Date.now() - started, status: ans.status, content: ans.content, key })
      }
    }
    const full = rawToText(frames)
    if (full !== emitted) {
      emitted = full
      if (full) process.stdout.write(full.slice(-200))
    }
    if (p?.error) { console.log(`\n[${label}] error: ${p.error}`); break }
    if (p?.done || ans?.status === "finish" || ans?.failType) break
    await sleep(500)
  }
  if (!lastAnswer || lastAnswer.status === "generating") {
    console.log(`\n[${label}] still generating after ${Date.now() - started}ms, cancel`)
    await cancelChat(cdp, reqId).catch(() => {})
  }
  return {
    label,
    reqId,
    model,
    text,
    elapsedMs: Date.now() - started,
    frames: frames.map((f) => trim(f)),
    rawText: rawToText(frames),
    snapshots: snapshots.map(({ key, ...rest }) => rest),
    lastAnswer,
  }
}

async function main() {
  console.log("profile:", PROFILE)
  const launched = await launchBrowser({ kind: "quark", url: "about:blank", profileDir: PROFILE })
  console.log("debug port:", launched.port)
  let cdp
  try {
    const page = await waitForPage(launched.port, "about:blank", 20000).catch(() => null)
    if (!page) throw new Error("没有找到 about:blank 调试页")
    cdp = (await connect(launched.port, "about:blank")).cdp
    await prepareKbotPage(cdp)
    // If Quark opened a separate Kbot tab, follow it.
    const kbotPage = await waitForPage(launched.port, "kbot.quark.cn", 20000).catch(() => null)
    if (kbotPage && kbotPage.webSocketDebuggerUrl !== cdp.ws.url) {
      cdp.close()
      cdp = (await connect(launched.port, "kbot.quark.cn")).cdp
      await prepareKbotPage(cdp)
    }
    await waitForChatReady(cdp, { timeoutMs: 60000 })
    const state = await readKbotState(cdp)
    console.log("logged in:", state.login, "user:", state.user?.userNick || state.user?.userId || "")

    const requests = new Map()
    const captured = []
    cdp.on(async (msg) => {
      try {
        if (msg.method === "Network.requestWillBeSent") {
          const { requestId, request, type } = msg.params
          requests.set(requestId, { requestId, url: request.url, method: request.method, type, request })
          if (interesting(request.url)) console.log(`→ ${request.method} ${request.url.slice(0, 160)}`)
          return
        }
        if (msg.method === "Network.responseReceived") {
          const r = requests.get(msg.params.requestId)
          if (!r) return
          r.status = msg.params.response.status
          r.mimeType = msg.params.response.mimeType
          r.responseHeaders = msg.params.response.headers
          return
        }
        if (msg.method === "Network.loadingFinished") {
          const r = requests.get(msg.params.requestId)
          if (!r || !interesting(r.url)) return
          let body = null
          try {
            const got = await cdp.send("Network.getResponseBody", { requestId: r.requestId })
            body = trim(got.body)
          } catch { /* SSE / body gone */ }
          captured.push({
            url: r.url,
            method: r.method,
            status: r.status,
            mimeType: r.mimeType,
            requestHeaders: r.request?.headers,
            requestBody: trim(r.request?.postData),
            responseHeaders: r.responseHeaders,
            responseBody: body,
          })
          return
        }
      } catch (e) {
        console.error("capture error:", e?.message ?? e)
      }
    })
    await cdp.send("Network.enable", {
      maxTotalBufferSize: 200_000_000,
      maxResourceBufferSize: 50_000_000,
    })

    const chat = await runTurn(cdp, {
      label: "chat",
      text: "你好，只回复 ok",
      model: "qwen3.8-flash",
      timeoutMs: 90_000,
    })
    const agent = await runTurn(cdp, {
      label: "agent",
      text: "请打开 https://example.com 并告诉我页面标题，只回答标题",
      model: "qwen3p8-27b-browser-agent",
      timeoutMs: AGENT_TIMEOUT,
    })

    const cookies = await cdp.cookies().catch(() => [])
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const file = path.join(TMP, `recapture-${stamp}.json`)
    writeFileSync(file, JSON.stringify({
      capturedAt: new Date().toISOString(),
      profile: PROFILE,
      state,
      cookies,
      requests: captured,
      chat,
      agent,
    }, null, 2), "utf8")

    console.log("\n=== summary ===")
    console.log("requests:", captured.length)
    const paths = [...new Set(captured.map((r) => {
      try { return `${r.method} ${new URL(r.url).origin}${new URL(r.url).pathname}` } catch { return r.url }
    }))]
    for (const p of paths.slice(0, 40)) console.log(" ", p)
    console.log("chat frames:", chat.frames.length, "text:", JSON.stringify(chat.rawText))
    console.log("agent frames:", agent.frames.length, "text:", JSON.stringify(agent.rawText).slice(0, 400))
    console.log("agent snapshots:", agent.snapshots.length, "last:", agent.lastAnswer?.status)
    console.log("saved:", file)
  } finally {
    try { cdp?.close() } catch { /* ignore */ }
    if (!KEEP_OPEN) await closeBrowser(launched, { removeProfile: false })
  }
}

main().catch((e) => {
  console.error(e?.stack ?? e)
  process.exit(1)
})
