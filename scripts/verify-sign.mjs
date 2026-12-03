#!/usr/bin/env node
// Verify our sign-text formula reproduces the page's sign: ask the live
// native API to sign the recomputed text and compare with the captured value.
import { readFileSync } from "node:fs"
import process from "node:process"

const { text, expected } = JSON.parse(readFileSync("tmp/sign-text.json", "utf8"))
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
  setTimeout(() => reject(new Error("timeout")), 20000)
})
const res = await send("Runtime.evaluate", {
  expression: `(async () => {
    const sign = (t, s) => new Promise((res) => { try { chrome.quarkWirelessSecurityGuardPrivate.sign(t, s, (v) => res(v)) } catch (e) { res({ err: String(e) }) } });
    return await sign(${JSON.stringify(text)}, "quark");
  })()`,
  awaitPromise: true,
  returnByValue: true,
})
console.log("recomputed sign:", res.result?.value)
console.log("captured  sign:", expected)
console.log("MATCH:", res.result?.value === expected)
ws.close()
