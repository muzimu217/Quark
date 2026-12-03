#!/usr/bin/env node
// Dev helper: show Kbot tabs and their chat API/login state.
import process from "node:process"
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const pages = list.filter((t) => t.type === "page" && t.url.includes("kbot.quark.cn"))
for (const page of pages) {
  try {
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
      setTimeout(() => reject(new Error("timeout")), 8000)
    })
    const res = await send("Runtime.evaluate", {
      expression: `(() => {
        const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
        let sdk = null; try { sdk = !!window.__QIANWEN_CHAT_SDK__?.checkLogin?.(); } catch {}
        return { href: location.href, hasApi: !!a, login: !!a?.state?.isLogin, sdk,
          sessionId: a?.state?.currentSessionId || "", text: document.body.innerText.slice(0, 120) };
      })()`,
      returnByValue: true,
    })
    console.log(page.id, JSON.stringify(res.result?.value))
    ws.close()
  } catch (e) {
    console.log(page.id, "error", String(e.message))
  }
}
