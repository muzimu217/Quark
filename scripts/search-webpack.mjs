#!/usr/bin/env node
// Dev helper: search Kbot's webpack modules for API-like strings.
import process from "node:process"
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const match = arg("match", "kbot.quark.cn/work")
const needle = arg("needle", "task|agent|work")
const re = new RegExp(needle, "i")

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
  setTimeout(() => reject(new Error("timeout")), 20000)
})
const expression = `
(() => {
  const arr = window.webpackChunk_ali_quark_web || [];
  const found = new Set();
  const hosts = new Set();
  const snippets = [];
  const pick = (s, re) => { let m; while ((m = re.exec(s))) found.add(m[0].slice(0, 180)); };
  for (const entry of arr) {
    for (const [id, fn] of Object.entries(entry[1] || {})) {
      let s = "";
      try { s = String(fn); } catch { continue; }
      pick(s, /["'\\\`]\\/[-a-zA-Z0-9_./{}:$?=&%]{2,120}["'\\\`]/g);
      let m;
      const rh = /https?:\\/\\/[a-zA-Z0-9.\\-]+/g;
      while ((m = rh.exec(s))) hosts.add(m[0]);
      if (/createTask|runTask|agent\\/|task\\/|work\\/|browser.?agent/i.test(s)) {
        const i = s.search(/createTask|runTask|agent\\/|task\\/|work\\/|browser.?agent/i);
        snippets.push({ id, ctx: s.slice(Math.max(0, i - 400), i + 700) });
      }
    }
  }
  return {
    apis: [...found].filter((x) => re0(x)).slice(0, 200),
    hosts: [...hosts].filter((x) => re0(x)).slice(0, 80),
    snippets: snippets.slice(0, 8),
  };
  function re0(x) { return ${JSON.stringify(needle)}.split("|").some((n) => new RegExp(n, "i").test(x)); }
})()
`
const res = await send("Runtime.evaluate", { expression, returnByValue: true })
if (res.exceptionDetails) {
  console.error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  process.exit(1)
}
console.log(JSON.stringify(res.result?.value, null, 2))
ws.close()
