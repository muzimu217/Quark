#!/usr/bin/env node
// Dev probe: can the Kbot API be called with cookies + native ucParams, without
// the page's JS signing? Prints status/body only; never prints cookies.
import { readFileSync, existsSync } from "node:fs"
import { createHash } from "node:crypto"

const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const j = JSON.parse(readFileSync(authFile, "utf8"))
const stored = j.quark
if (!stored) throw new Error("quark is not signed in")
const binding = JSON.parse(stored.key)
const cookies = binding.cookies || []

const ucFile = "tmp/uc.json"
const uc = existsSync(ucFile) ? JSON.parse(readFileSync(ucFile, "utf8")) : null

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const sessionId = arg("session", "")

function cookieFor(host) {
  return cookies
    .filter((c) => {
      const d = c.domain || ""
      return host === d || host.endsWith(d) || (d.startsWith(".") && host.endsWith(d.slice(1)))
    })
    .map((c) => `${c.name}=${c.value}`)
    .join("; ")
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 QuarkPC/7.5.5.1078"
const BASE_HEADERS = {
  "User-Agent": UA,
  "Origin": "https://kbot.quark.cn",
  "Referer": "https://kbot.quark.cn/",
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "zh-CN,zh;q=0.9",
}

function ucQuery(extra = {}) {
  const q = new URLSearchParams()
  if (uc) {
    q.set("kps_wg", uc.kp)
    q.set("ut", uc.ut)
    q.set("mt", uc.mt)
    q.set("bi", uc.bi)
    q.set("fr", uc.fr)
    q.set("pf", uc.pf)
    q.set("ve", uc.ve)
    q.set("xs", uc.xs)
    q.set("pr", "ucpro")
  }
  q.set("vcode", String(Date.now()))
  for (const [k, v] of Object.entries(extra)) if (v != null) q.set(k, String(v))
  return q
}

async function probe(name, url, init = {}) {
  const host = new URL(url).hostname
  const headers = { ...BASE_HEADERS, ...(init.headers || {}), Cookie: cookieFor(host) }
  try {
    const res = await fetch(url, { ...init, headers, redirect: "manual" })
    const text = await res.text()
    console.log(`\n[${name}] ${res.status} ${res.headers.get("content-type") || ""}`)
    console.log(text.slice(0, 900))
    return { status: res.status, text }
  } catch (e) {
    console.log(`\n[${name}] fetch error: ${e.message}`)
    return { error: e.message }
  }
}

const common = { biz_id: "ai_chat_v2", fe_version: "1.0.0" }
const modelUrl = `https://chat-api-quark2.qianwen.com/api/v1/model/list?${ucQuery(common)}`
await probe("model-list-uc", modelUrl)

const body = {
  req_id: `probe-${Date.now()}`,
  parent_req_id: "0",
  messages: [{ mime_type: "text/plain", content: "你好，只回复 ok", meta_data: {}, status: "complete" }],
  scene: "chat",
  sub_scene: "",
  scene_param: "first_turn",
  session_id: sessionId,
  biz_id: "ai_chat_v2",
  topic_id: "",
  model: "qwen3.8-flash",
  from: "default",
  protocol_version: "v2",
  messages_merge: false,
  chat_client: "h5",
  deep_search: "0",
}

await probe("chat-uc-no-sign", `https://chat-quark2.qianwen.com/api/v2/chat?${ucQuery(common)}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

await probe("chat-uc-xs-as-signwg", `https://chat-quark2.qianwen.com/api/v2/chat?${ucQuery({ ...common, sign_wg: uc?.xs })}`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

// What the page's signer would hash: METHOD + path + sorted query + MD5(body)
if (process.argv.includes("--sign")) {
  const q = ucQuery(common)
  const timestamp = Date.now()
  const nonce = Array.from({ length: 11 }, () => "0123456789abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 36)]).join("")
  const entries = [...q.entries()].filter(([k]) => k !== "sign")
  entries.push(["timestamp", String(timestamp)], ["nonce", nonce], ["sign_type", "2"])
  const sorted = entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&")
  const bodyHash = createHash("md5").update(JSON.stringify(body)).digest("hex")
  const text = `POST/api/v2/chat${sorted}${bodyHash}`
  console.log("\n[sign-text]", JSON.stringify(text))
  console.log("[sign-text-md5]", createHash("md5").update(text).digest("hex"))
}
