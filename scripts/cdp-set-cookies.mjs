#!/usr/bin/env node
// Dev helper: inject cookies captured from another profile into the current
// debug Quark page, then reload and report the login state.
import { readFileSync } from "node:fs"
import process from "node:process"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const match = arg("match", "kbot.quark.cn")
const file = arg("file")
if (!file) throw new Error("--file <capture.json> required")
const doc = JSON.parse(readFileSync(file, "utf8"))
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find((t) => t.type === "page" && t.url.includes(match))
if (!page) throw new Error(`no page matching ${match}`)
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve)
  ws.addEventListener("error", reject)
})
let id = 1
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const my = id++
  const onMsg = (ev) => {
    const msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString())
    if (msg.id !== my) return
    ws.removeEventListener("message", onMsg)
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
  }
  ws.addEventListener("message", onMsg)
  ws.send(JSON.stringify({ id: my, method, params }))
  setTimeout(() => reject(new Error(`timeout: ${method}`)), 20000)
})
await send("Network.enable")
let ok = 0
for (const c of doc.cookies ?? []) {
  if (!/(^|\.)quark\.cn$/.test(c.domain) && !/qianwen\.com$/.test(c.domain)) continue
  const params = {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path || "/",
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  }
  if (c.sameSite === "Lax" || c.sameSite === "Strict" || c.sameSite === "None") params.sameSite = c.sameSite
  if (typeof c.expires === "number" && c.expires > 0) params.expires = c.expires
  try {
    const r = await send("Network.setCookie", params)
    if (r.success !== false) ok++
  } catch (e) {
    console.error(`set ${c.domain} ${c.name}: ${e.message}`)
  }
}
console.log(`set ${ok} cookies`)
await send("Page.reload", { ignoreCache: true })
await new Promise((r) => setTimeout(r, 6000))
const res = await send("Runtime.evaluate", {
  expression: `(async()=>({href:location.href,text:document.body.innerText.slice(0,300),login:await window.__QIANWEN_CHAT_SDK__?.checkLogin?.(),cookie:document.cookie}))()`,
  awaitPromise: true,
  returnByValue: true,
})
console.log(JSON.stringify(res.result?.value, null, 2))
ws.close()
