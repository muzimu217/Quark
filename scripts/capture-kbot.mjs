#!/usr/bin/env node
/**
 * Development-only capture tool for Quark Kbot's internal API.
 *
 * It opens a throwaway Quark profile with the DevTools protocol enabled,
 * lets you sign in to Kbot once, and records the real requests and SSE
 * responses the Kbot web app makes. The output is used to keep
 * lib/kbot-api.mjs honest against the live service.
 *
 * Usage:
 *   node scripts/capture-kbot.mjs
 *   node scripts/capture-kbot.mjs --timeout 900 --url https://kbot.quark.cn/work
 *
 * Nothing is sent automatically: sign in in the window that opens and send
 * one short message (for example "你好，只回复 ok"). The script prints each
 * interesting request as it arrives and writes everything to tmp/.
 */
import { spawn, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs"
import { createServer } from "node:net"
import path from "node:path"
import process from "node:process"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const TMP = path.join(ROOT, "tmp")
mkdirSync(TMP, { recursive: true })

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1]
  return fallback
}

const URL_TO_OPEN = arg("url", "https://kbot.quark.cn/work")
const TIMEOUT_SEC = Number(arg("timeout", "900"))
const KEEP_OPEN = process.argv.includes("--keep-open")
const BROWSER_KIND = arg("browser", "auto")

function quarkCandidates() {
  const candidates = []
  if (process.env.QUARK_PATH) candidates.push(process.env.QUARK_PATH)
  candidates.push(
    "D:\\Quark\\quark.exe",
    "C:\\Program Files\\Quark\\quark.exe",
    "C:\\Program Files (x86)\\Quark\\quark.exe",
    path.join(process.env.LOCALAPPDATA ?? "", "Quark", "quark.exe"),
  )
  // Quark's uninstall registry entry is the most reliable when installed
  // somewhere custom.
  try {
    const out = execFileSync("powershell", [
      "-NoProfile", "-Command",
      "Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' 2>$null | Where-Object { $_.DisplayName -match '夸克|Quark' } | Select-Object -ExpandProperty InstallLocation",
    ], { encoding: "utf8", timeout: 5000 })
    for (const line of out.split("\n")) {
      const dir = line.trim()
      if (dir) candidates.push(path.join(dir, "quark.exe"))
    }
  } catch { /* registry not available */ }
  return candidates
}

const EDGE_CANDIDATES = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
]
const CHROME_CANDIDATES = [
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  path.join(process.env.LOCALAPPDATA ?? "", "Google", "Chrome", "Application", "chrome.exe"),
]

function firstExisting(list) {
  for (const c of list) {
    try {
      if (c && existsSync(c) && statSync(c).isFile()) return c
    } catch { /* keep looking */ }
  }
  return null
}

function findBrowser() {
  const groups = {
    quark: { label: "Quark", list: quarkCandidates() },
    edge: { label: "Edge", list: EDGE_CANDIDATES },
    chrome: { label: "Chrome", list: CHROME_CANDIDATES },
  }
  const order = BROWSER_KIND === "auto" ? ["chromium-first", "quark", "edge", "chrome"] : [BROWSER_KIND]
  // A dedicated Chromium profile is more predictable than Quark's process
  // singleton for capture work; try Edge/Chrome first when auto.
  const flat = order.flatMap((k) => {
    if (k === "chromium-first") return ["edge", "chrome"]
    return k === "chromium" ? ["edge", "chrome"] : [k]
  })
  for (const k of flat) {
    const g = groups[k]
    if (!g) continue
    const exe = firstExisting(g.list)
    if (exe) return { exe, label: g.label }
  }
  throw new Error("找不到可用的浏览器（夸克 / Edge / Chrome），请用 QUARK_PATH 或 --browser 指定")
}

function freePort(start = 9333) {
  return new Promise((resolve, reject) => {
    const tryPort = (p) => {
      if (p > start + 200) return reject(new Error("没有可用端口"))
      const s = createServer()
      s.once("error", () => tryPort(p + 1))
      s.once("listening", () => s.close(() => resolve(p)))
      s.listen(p, "127.0.0.1")
    }
    tryPort(start)
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function httpJson(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`)
  return res.json()
}

async function waitForPage(port, timeoutMs = 30000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    try {
      const list = await httpJson(`http://127.0.0.1:${port}/json/list`)
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl)
      if (page) return page
    } catch { /* not up yet */ }
    await sleep(300)
  }
  throw new Error("夸克没有暴露调试页面，可能被其他实例接管了")
}

class Cdp {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl)
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Set()
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve())
      this.ws.addEventListener("error", (e) => reject(new Error(`CDP 连接失败: ${e?.message ?? e}`)))
    })
    this.ws.addEventListener("message", (ev) => {
      let msg
      try { msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8")) } catch { return }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(`${msg.error.message ?? "CDP error"} (${msg.error.code})`))
        else resolve(msg.result)
        return
      }
      for (const fn of this.listeners) fn(msg)
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id)
          reject(new Error(`CDP timeout: ${method}`))
        }
      }, 20000)
    })
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  close() { try { this.ws.close() } catch { /* ignore */ } }
}

const INTERESTING_HOST = /(browser-agent-api|kbot|qianwen|quark)\.(quark\.cn|qianwen\.com)/i
const STATIC = /\.(js|css|png|jpe?g|gif|webp|svg|woff2?|ttf|ico|mp4|map)(\?|$)/i

function interesting(url) {
  try {
    const u = new URL(url)
    if (STATIC.test(u.pathname)) return false
    if (INTERESTING_HOST.test(u.hostname)) return true
    if (/\/api\//.test(u.pathname)) return true
    return false
  } catch { return false }
}

function trim(s, n = 200_000) {
  if (typeof s !== "string") return s
  return s.length > n ? s.slice(0, n) + `\n...[truncated ${s.length - n} chars]` : s
}

async function main() {
  const browser = findBrowser()
  const port = await freePort(9333)
  const profile = path.join(TMP, `profile-${Date.now()}`)
  mkdirSync(profile, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const outFile = path.join(TMP, `capture-${stamp}.json`)

  console.log(`浏览器: ${browser.label} (${browser.exe})`)
  console.log(`临时配置: ${profile}`)
  console.log(`调试端口: ${port}`)
  console.log(`抓包输出: ${outFile}`)
  console.log("")
  console.log("请在弹出的浏览器窗口中：")
  console.log("  1) 登录夸克账号（扫码/手机号）")
  console.log("  2) 进入 Kbot，发送一条短消息，例如：你好，只回复 ok")
  console.log("  3) 如果 Kbot 有模型选择器，请切换一次模型再发一条")
  console.log("")

  const child = spawn(browser.exe, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-session-crashed-bubble",
    URL_TO_OPEN,
  ], { detached: false, stdio: "ignore", windowsHide: false })
  child.on("exit", (code) => console.log(`${browser.label} 已退出 (${code})`))

  const page = await waitForPage(port)
  console.log(`页面: ${page.url}`)
  const cdp = new Cdp(page.webSocketDebuggerUrl)
  await cdp.ready
  await cdp.send("Network.enable", { maxTotalBufferSize: 200_000_000, maxResourceBufferSize: 50_000_000 })
  await cdp.send("Page.enable")
  await cdp.send("Runtime.enable")

  const requests = new Map()
  const captured = []
  let cookies = []
  let chatSeen = false

  const save = () => {
    const doc = {
      capturedAt: new Date().toISOString(),
      url: URL_TO_OPEN,
      cookies,
      requests: captured,
    }
    writeFileSync(outFile, JSON.stringify(doc, null, 2), "utf8")
  }

  cdp.on(async (msg) => {
    try {
      if (msg.method === "Network.requestWillBeSent") {
        const { requestId, request, type } = msg.params
        requests.set(requestId, { requestId, url: request.url, method: request.method, type, request })
        if (interesting(request.url)) {
          console.log(`→ ${request.method} ${request.url}${type ? ` [${type}]` : ""}`)
        }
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
          r.base64 = !!got.base64Encoded
        } catch { /* body already gone (SSE / redirect) */ }
        const entry = {
          url: r.url,
          method: r.method,
          status: r.status,
          mimeType: r.mimeType,
          requestHeaders: r.request?.headers,
          requestBody: trim(r.request?.postData),
          responseHeaders: r.responseHeaders,
          responseBody: body,
        }
        captured.push(entry)
        const pathname = new URL(r.url).pathname
        const isChat = r.method === "POST" && (
          /browser-agent-api\.quark\.cn/i.test(r.url) ||
          (/chat|conversation|completion|message|task/i.test(pathname) && !/agent-member|\/member|history\/sync/i.test(pathname))
        )
        if (isChat) {
          chatSeen = true
          console.log(`\n=== 捕获聊天/Agent 请求 ===`)
          console.log(`${r.method} ${r.url}`)
          console.log(`状态: ${r.status} ${r.mimeType ?? ""}`)
          console.log("请求头:", JSON.stringify(r.request?.headers, null, 2))
          console.log("请求体:", trim(r.request?.postData, 4000))
          if (body) console.log("响应体:", trim(body, 6000))
          console.log("===========================\n")
        }
        save()
        return
      }
      if (msg.method === "Network.loadingFailed") {
        const r = requests.get(msg.params.requestId)
        if (r && interesting(r.url)) console.log(`× ${r.url} 失败: ${msg.params.errorText}`)
      }
    } catch (e) {
      console.error("capture error:", e?.message ?? e)
    }
  })

  const cookieTimer = setInterval(async () => {
    try {
      const res = await cdp.send("Network.getAllCookies")
      cookies = res.cookies
      save()
    } catch { /* ignore */ }
  }, 5000)

  const until = Date.now() + TIMEOUT_SEC * 1000
  let lastChat = 0
  while (Date.now() < until) {
    await sleep(1000)
    if (chatSeen && lastChat === 0) lastChat = Date.now()
    // Keep recording for two minutes after the first chat request so the
    // full SSE and any follow-up model/user calls land in the file.
    if (lastChat && Date.now() - lastChat > 120_000) break
    if (child.exitCode !== null && !KEEP_OPEN) break
  }

  clearInterval(cookieTimer)
  save()
  console.log(`\n已保存 ${captured.length} 条请求到 ${outFile}`)
  console.log(`Cookie 数量: ${cookies.length}`)
  if (!captured.length) console.log("没有捕获到请求：请确认已在窗口内登录并发送消息。")
  cdp.close()
  if (!KEEP_OPEN) {
    try { child.kill() } catch { /* ignore */ }
  }
}

main().catch((e) => {
  console.error(e?.stack ?? e)
  process.exit(1)
})
