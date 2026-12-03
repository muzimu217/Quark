#!/usr/bin/env node
// Dev helper: open a tab in an already-debug-enabled browser.
//   node scripts/cdp-new-tab.mjs --port 9334 --url https://kbot.quark.cn/work
import process from "node:process"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9334")
const url = arg("url", "https://kbot.quark.cn/work")
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()
const ws = new WebSocket(version.webSocketDebuggerUrl)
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
  setTimeout(() => reject(new Error(`timeout: ${method}`)), 15000)
})
const res = await send("Target.createTarget", { url })
console.log(JSON.stringify(res, null, 2))
ws.close()
