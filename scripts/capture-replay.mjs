#!/usr/bin/env node
// Dev probe: capture the exact /api/v2/chat request the live page makes,
// including its full URL (with sign params) and body, then replay it directly
// from Node after the browser is closed. This tells us whether the signed URL
// is replayable without the browser.
import { readFileSync, writeFileSync } from "node:fs"
import process from "node:process"

const port = process.argv[2] || "9333"
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = list.find((t) => t.type === "page" && t.url.includes("kbot.quark.cn/work"))
if (!page) throw new Error("no kbot /work page")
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

const captured = []
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString())
  if (m.method === "Network.requestWillBeSent") {
    const r = m.params.request
    if (r.url.includes("/api/v2/chat") && r.method === "POST") {
      captured.push({ url: r.url, headers: r.headers, postData: r.postData })
      console.log("captured chat request:", r.url.slice(0, 120))
    }
  }
})
await send("Network.enable")
// Trigger a chat through the controller
console.log("sending a chat through the controller...")
await send("Runtime.evaluate", {
  expression: `(async () => {
    const a = window.__qianwenChatAPI.sharedValues.chatAPI;
    const reqId = "replay-" + Date.now();
    try {
      const p = a.controller.sendQuery({ model: "qwen3.8-flash", reqId, cards: [{ content: "只回复 ok", mimeType: "text/plain" }], enableSearch: false });
      if (p && p.catch) p.catch(() => {});
    } catch (e) {}
  })()`,
  awaitPromise: false,
})
await new Promise((r) => setTimeout(r, 15000))
ws.close()
if (!captured.length) { console.log("nothing captured"); process.exit(1) }
writeFileSync("tmp/replay-request.json", JSON.stringify(captured[0], null, 2), "utf8")
console.log("saved tmp/replay-request.json")
console.log("url:", captured[0].url)
console.log("body:", captured[0].postData?.slice(0, 400))
