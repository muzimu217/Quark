#!/usr/bin/env node
// Dev helper: evaluate an expression in a running Quark page over CDP.
//   node scripts/cdp-eval.mjs --port 9333 --match kbot.quark.cn --expr "document.title"
import process from "node:process"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const port = arg("port", "9333")
const match = arg("match", "kbot.quark.cn")
const expr = arg("expr", "document.title")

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
const res = await send("Runtime.evaluate", {
  expression: `(async () => { ${expr} })()`,
  awaitPromise: true,
  returnByValue: true,
  userGesture: true,
})
if (res.exceptionDetails) {
  console.error("EXCEPTION:", res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  process.exit(1)
}
console.log(JSON.stringify(res.result?.value ?? res, null, 2))
ws.close()
