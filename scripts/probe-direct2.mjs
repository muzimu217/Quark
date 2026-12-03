#!/usr/bin/env node
// Dev probe: direct /api/v2/chat with cookies + ucParams + sign_wg=xs.
// Streams the response so we can see whether it is usable without a browser.
import { readFileSync, existsSync } from "node:fs"

const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const stored = JSON.parse(readFileSync(authFile, "utf8")).quark
if (!stored) throw new Error("quark is not signed in")
const binding = JSON.parse(stored.key)
const cookies = binding.cookies || []
const uc = existsSync("tmp/uc.json") ? JSON.parse(readFileSync("tmp/uc.json", "utf8")) : null
if (!uc) throw new Error("tmp/uc.json missing")

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const sessionId = arg("session", "") || Array.from({ length: 32 }, () => "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_-"[Math.floor(Math.random() * 64)]).join("")
const model = arg("model", "qwen3.8-flash")
const text = arg("text", "只回复 ok")
let chatPath = arg("path", "/api/v2/chat")
// Git Bash rewrites a leading /api/... argument into a Windows path.
{
  const at = chatPath.indexOf("/api/")
  if (at > 0) chatPath = chatPath.slice(at)
  if (!chatPath.startsWith("/")) chatPath = `/${chatPath}`
}

function cookieFor(host) {
  return cookies.filter((c) => {
    const d = c.domain || ""
    return host === d || host.endsWith(d) || (d.startsWith(".") && host.endsWith(d.slice(1)))
  }).map((c) => `${c.name}=${c.value}`).join("; ")
}

const q = new URLSearchParams()
q.set("kps_wg", uc.kp)
q.set("ut", uc.ut)
q.set("mt", uc.mt)
q.set("bi", uc.bi)
q.set("fr", uc.fr)
q.set("pf", uc.pf)
q.set("ve", uc.ve)
q.set("pr", "ucpro")
q.set("xs", uc.xs)
q.set("sign_wg", uc.xs)
q.set("vcode", String(Date.now()))
q.set("biz_id", "ai_chat_v2")
q.set("fe_version", "1.0.0")

const body = {
  req_id: `direct-${Date.now()}`,
  parent_req_id: "0",
  messages: [{ mime_type: "text/plain", content: text, meta_data: {}, status: "complete" }],
  scene: "chat",
  sub_scene: "",
  scene_param: "first_turn",
  session_id: sessionId,
  biz_id: "ai_chat_v2",
  topic_id: "",
  model,
  from: "default",
  protocol_version: "v2",
  messages_merge: false,
  chat_client: "h5",
  deep_search: "0",
}

console.log("session:", sessionId, "model:", model)
const url = `https://chat-quark2.qianwen.com${chatPath}?${q}`
console.log("url host/path:", new URL(url).host, new URL(url).pathname)
const res = await fetch(url, {
  method: "POST",
  headers: {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 QuarkPC/7.5.5.1078",
    "Origin": "https://kbot.quark.cn",
    "Referer": "https://kbot.quark.cn/",
    "Accept": "text/event-stream",
    "Content-Type": "application/json",
    "Cookie": cookieFor("chat-quark2.qianwen.com"),
  },
  body: JSON.stringify(body),
})
console.log("status:", res.status, res.headers.get("content-type"), "encoding:", res.headers.get("x-u-content-encoding"))
const reader = res.body.getReader()
const dec = new TextDecoder()
const until = Date.now() + 30_000
let buf = ""
while (Date.now() < until) {
  const { done, value } = await reader.read()
  if (done) break
  buf += dec.decode(value, { stream: true })
  const lines = buf.split("\n")
  buf = lines.pop() || ""
  for (const line of lines) {
    if (line.startsWith("data:")) {
      console.log(line.slice(0, 1200))
      if (line.includes("[DONE]")) { console.log("DONE"); process.exit(0) }
    }
  }
}
console.log("timeout/end; tail:", buf.slice(0, 1000))
process.exit(0)
