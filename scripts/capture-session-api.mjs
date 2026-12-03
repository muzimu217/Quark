#!/usr/bin/env node
// Capture ALL /api/ requests the page makes around createSession, to find the
// session-creation endpoint and its request shape.
import { writeFileSync } from "node:fs"
import process from "node:process"

const port = process.argv[2] || "9333"
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find((t) => t.type === "page" && t.url.includes("kbot.quark.cn/work"))
if (!page) throw new Error("no kbot work page")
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
  setTimeout(() => reject(new Error(`timeout ${method}`)), 30000)
})

const requests = new Map()
const captured = []
ws.addEventListener("message", async (ev) => {
  const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString())
  try {
    if (m.method === "Network.requestWillBeSent") {
      const { requestId, request } = m.params
      requests.set(requestId, { requestId, url: request.url, method: request.method, request })
    }
    if (m.method === "Network.responseReceived") {
      const r = requests.get(m.params.requestId)
      if (r) r.status = m.params.response.status
    }
    if (m.method === "Network.loadingFinished") {
      const r = requests.get(m.params.requestId)
      if (!r || !/\/api\//.test(r.url) || /\.(js|css)/.test(r.url)) return
      let body = null
      try {
        const got = await send("Network.getResponseBody", { requestId: r.requestId })
        body = got.body?.slice(0, 2000)
      } catch { /* gone */ }
      captured.push({
        method: r.method,
        status: r.status,
        url: r.url.slice(0, 200),
        postData: r.request.postData?.slice(0, 800),
        body,
      })
      console.log(`${r.method} ${r.status} ${r.url.slice(0, 110)}`)
    }
  } catch { /* ignore */ }
})
await send("Network.enable")

// Force a fresh session: leave the current one and create another.
await send("Runtime.evaluate", {
  expression: `(async () => {
    const a = window.__qianwenChatAPI.sharedValues.chatAPI;
    await a.controller.createSession();
    await new Promise((r) => setTimeout(r, 1000));
    return a.state.currentSessionId;
  })()`,
  awaitPromise: true,
  returnByValue: true,
}).then((r) => console.log("new sessionId:", r.result?.value))

await new Promise((r) => setTimeout(r, 5000))
writeFileSync("tmp/session-api.json", JSON.stringify(captured, null, 2), "utf8")
console.log("saved", captured.length, "requests to tmp/session-api.json")
ws.close()
