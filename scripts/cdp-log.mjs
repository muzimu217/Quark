#!/usr/bin/env node
// Dev helper: reload a page and print console/exception/network failures.
import process from "node:process"
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const match = arg("match", "kbot.quark.cn")
const seconds = Number(arg("seconds", "15"))
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find((t) => t.type === "page" && t.url.includes(match))
if (!page) throw new Error("no page")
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
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString())
  if (m.method === "Runtime.consoleAPICalled") {
    const args = (m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(" ")
    console.log(`[console.${m.params.type}]`, String(args).slice(0, 1000))
  }
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails
    console.log("[exception]", d.exception?.description || d.text)
  }
  if (m.method === "Log.entryAdded") {
    const e = m.params.entry
    console.log(`[log.${e.level}]`, String(e.text).slice(0, 1000), e.url || "")
  }
  if (m.method === "Network.loadingFailed") {
    console.log("[netfail]", m.params.errorText, m.params.blockedReason || "", m.params.type)
  }
})
await send("Runtime.enable")
await send("Log.enable")
await send("Network.enable")
await send("Page.enable")
await send("Page.reload", { ignoreCache: true })
await new Promise((r) => setTimeout(r, seconds * 1000))
ws.close()
