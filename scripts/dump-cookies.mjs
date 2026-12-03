#!/usr/bin/env node
// Dev helper: dump all cookies from a debug page to tmp/cookies-*.json.
import process from "node:process"
import { writeFileSync } from "node:fs"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find((t) => t.type === "page" && t.url.includes("kbot.quark.cn"))
if (!page) throw new Error("no kbot page")
const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej) })
let id = 1
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const my = id++
  const onMsg = (ev) => {
    const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString())
    if (m.id !== my) return
    ws.removeEventListener("message", onMsg)
    m.error ? reject(new Error(m.error.message)) : resolve(m.result)
  }
  ws.addEventListener("message", onMsg)
  ws.send(JSON.stringify({ id: my, method, params }))
  setTimeout(() => reject(new Error(`timeout ${method}`)), 15000)
})
await send("Network.enable")
const res = await send("Network.getAllCookies")
const file = `tmp/cookies-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
writeFileSync(file, JSON.stringify(res.cookies, null, 2), "utf8")
console.log(`cookies: ${res.cookies.length} -> ${file}`)
for (const c of res.cookies.filter((c) => /quark|qianwen/.test(c.domain))) {
  console.log(c.domain, c.name, String(c.value).slice(0, 30), c.expires)
}
ws.close()
