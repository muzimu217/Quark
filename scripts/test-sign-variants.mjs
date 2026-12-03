#!/usr/bin/env node
// Try each candidate sign text against the live native sign and report which
// one reproduces the captured sign value.
import { readFileSync } from "node:fs"
import process from "node:process"

const { expected, variants } = JSON.parse(readFileSync(process.argv[3] ?? "tmp/sign-variants.json", "utf8"))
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
  setTimeout(() => reject(new Error("timeout")), 30000)
})
const res = await send("Runtime.evaluate", {
  expression: `(async () => {
    const sign = (t, s) => new Promise((res) => { try { chrome.quarkWirelessSecurityGuardPrivate.sign(t, s, (v) => res(v)) } catch (e) { res({ err: String(e) }) } });
    const out = {};
    for (const [name, text] of Object.entries(${JSON.stringify(variants)})) {
      out[name] = await sign(text, "quark");
    }
    return out;
  })()`,
  awaitPromise: true,
  returnByValue: true,
})
const out = res.result?.value ?? {}
for (const [name, sign] of Object.entries(out)) {
  console.log(name.padEnd(18), sign, sign === expected ? "<-- MATCH" : "")
}
console.log("expected:".padEnd(18), expected)
ws.close()
