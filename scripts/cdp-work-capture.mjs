#!/usr/bin/env node
// Dev helper: keep the Kbot /work route alive (the app tries to route to
// /quarkchat after login, which renders blank in a plain tab), then send one
// message through its chat controller and dump the raw transport frames.
import process from "node:process"
import { writeFileSync } from "node:fs"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const text = arg("text", "你好，只回复 ok")
const model = arg("model", "qwen3.8-flash")
const seconds = Number(arg("seconds", "180"))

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
  setTimeout(() => reject(new Error(`timeout ${method}`)), 20000)
})
const evaluate = async (expression) => {
  const res = await send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  return res.result?.value
}

const hook = `
(() => {
  const blocked = (u) => typeof u === "string" && u.includes("/quarkchat");
  try {
    const p = history.pushState.bind(history);
    history.pushState = function (s, t, u) { if (blocked(u)) return; return p(s, t, u); };
    const r = history.replaceState.bind(history);
    history.replaceState = function (s, t, u) { if (blocked(u)) return; return r(s, t, u); };
  } catch {}
  window.__magpieBlockedQuarkchat = 0;
})();
`
await send("Page.enable")
await send("Page.addScriptToEvaluateOnNewDocument", { source: hook })
await send("Page.navigate", { url: "https://kbot.quark.cn/work" })
console.log("navigated, waiting for chat API...")
let state
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 500))
  try {
    state = await evaluate(`
      const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
      return { href: location.href, hasApi: !!a, isLogin: !!a?.state?.isLogin, text: document.body.innerText.slice(0,200) };
    `)
  } catch { state = null }
  if (state?.hasApi && state?.isLogin) break
}
console.log("state:", JSON.stringify(state))
if (!state?.hasApi) {
  console.log("chat API not ready; exiting")
  process.exit(2)
}

const result = await evaluate(`
  const a = window.__qianwenChatAPI.sharedValues.chatAPI;
  const { controller, eventEmitter, state } = a;
  const reqId = "magpie-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8);
  const box = window.__magpieCapture = { reqId, raw: [], events: [], done: false, error: null, started: Date.now() };
  const onRaw = (e) => {
    if (e?.reqId !== reqId) return;
    box.raw.push(e);
  };
  const onComplete = (e) => {
    if (e?.requestId && e.requestId !== reqId) return;
    box.events.push({ type: "complete", e });
    box.done = true;
  };
  const onError = (e) => {
    if (e?.requestId && e.requestId !== reqId) return;
    box.events.push({ type: "error", e });
    box.error = e?.message || e?.failType || String(e);
    box.done = true;
  };
  eventEmitter.on("transport.rawMessage", onRaw);
  eventEmitter.on("query.complete", onComplete);
  eventEmitter.on("query.error", onError);
  try {
    if (!state.currentSessionId) await controller.createSession();
    // createSession may update the observable asynchronously
    await new Promise((r) => setTimeout(r, 500));
    box.sessionId = state.currentSessionId;
    const p = controller.sendQuery({
      model: ${JSON.stringify(model)},
      reqId,
      cards: [{ content: ${JSON.stringify(text)}, mimeType: "text/plain" }],
      enableSearch: false,
    });
    if (p && typeof p.then === "function") {
      p.then(() => { box.done = true; }).catch((e) => { box.error = String(e?.message || e); box.done = true; });
    }
  } catch (e) {
    box.error = String(e?.message || e);
    box.done = true;
  }
  return { reqId, sessionId: state.currentSessionId, href: location.href };
`)
console.log("sent:", JSON.stringify(result))

const until = Date.now() + seconds * 1000
let last = 0
while (Date.now() < until) {
  await new Promise((r) => setTimeout(r, 1000))
  let box
  try {
    box = await evaluate(`return {
      count: window.__magpieCapture?.raw?.length ?? 0,
      done: window.__magpieCapture?.done,
      error: window.__magpieCapture?.error,
      href: location.href,
      events: window.__magpieCapture?.events?.slice(-3),
    }`)
  } catch { continue }
  if (box?.count !== last) { last = box.count; console.log("frames:", box.count, "href:", box.href) }
  if (box?.done || box?.error) {
    console.log("done:", JSON.stringify({ done: box.done, error: box.error, events: box.events }))
    break
  }
}
const dump = await evaluate(`return {
  href: location.href,
  reqId: window.__magpieCapture?.reqId,
  sessionId: window.__magpieCapture?.sessionId,
  error: window.__magpieCapture?.error,
  rawCount: window.__magpieCapture?.raw?.length,
  raw: window.__magpieCapture?.raw,
  events: window.__magpieCapture?.events,
  chatRounds: window.__qianwenChatAPI?.sharedValues?.chatAPI?.state?.chatRounds,
}`)
const file = `tmp/work-capture-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
writeFileSync(file, JSON.stringify(dump, null, 2), "utf8")
console.log("written", file)
ws.close()
