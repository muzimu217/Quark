#!/usr/bin/env node
// Dev helper: keep /work alive, block navigations to /quarkchat, send one
// message, and poll the chat round state for the answer.
import process from "node:process"
import { writeFileSync } from "node:fs"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const text = arg("text", "你好，只回复 ok")
const model = arg("model", "qwen3.8-flash")
const seconds = Number(arg("seconds", "90"))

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

ws.addEventListener("message", async (ev) => {
  const m = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString())
  if (m.method === "Fetch.requestPaused") {
    const url = m.params.request.url
    try {
      if (url.includes("/quarkchat")) {
        console.log("blocked navigation:", url)
        await send("Fetch.failRequest", { requestId: m.params.requestId, errorReason: "Aborted" })
      } else {
        await send("Fetch.continueRequest", { requestId: m.params.requestId })
      }
    } catch { /* page may be gone */ }
  }
})

const hook = `
(() => {
  const blocked = (u) => typeof u === "string" && u.includes("/quarkchat");
  try {
    const p = history.pushState.bind(history);
    history.pushState = function (s, t, u) { if (blocked(u)) return; return p(s, t, u); };
    const r = history.replaceState.bind(history);
    history.replaceState = function (s, t, u) { if (blocked(u)) return; return r(s, t, u); };
    const a = Location.prototype.assign;
    Location.prototype.assign = function (u) { if (blocked(u)) return; return a.call(this, u); };
    const rp = Location.prototype.replace;
    Location.prototype.replace = function (u) { if (blocked(u)) return; return rp.call(this, u); };
  } catch (e) { window.__magpieHookErr = String(e); }
})();
`
await send("Page.enable")
await send("Runtime.enable")
await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] })
await send("Page.addScriptToEvaluateOnNewDocument", { source: hook })
await send("Page.navigate", { url: "https://kbot.quark.cn/work" })
console.log("navigated, waiting for chat API...")
let state
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 500))
  try {
    state = await evaluate(`
      const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
      return { href: location.href, hasApi: !!a, isLogin: !!a?.state?.isLogin, hookErr: window.__magpieHookErr || null };
    `)
  } catch { state = null }
  if (state?.hasApi && state?.isLogin) break
}
console.log("state:", JSON.stringify(state))
if (!state?.hasApi) { console.log("no api"); process.exit(2) }

const ctx = await evaluate(`
  const a = window.__qianwenChatAPI.sharedValues.chatAPI;
  const c = a.controller;
  const out = { ctxKeys: c.ctx ? Object.keys(c.ctx) : null, emitter: Object.keys(a.eventEmitter?._events || {}) };
  out.buses = {};
  for (const [k, v] of Object.entries(c.ctx || {})) {
    if (v && typeof v === "object" && v._events) out.buses[k] = Object.keys(v._events);
  }
  out.controllerKeys = Object.keys(c).filter(k => typeof c[k] === "function").slice(0, 80);
  return out;
`)
console.log("ctx:", JSON.stringify(ctx, null, 2))

const result = await evaluate(`
  const a = window.__qianwenChatAPI.sharedValues.chatAPI;
  const { controller, eventEmitter, state } = a;
  const reqId = "magpie-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8);
  window.__magpieCapture = { reqId, raw: [], events: [], done: false, error: null, started: Date.now() };
  const box = window.__magpieCapture;
  const bus = controller.ctx?.eventBus || eventEmitter;
  const onRaw = (e) => { if (e?.reqId === reqId) box.raw.push(e); };
  const onComplete = (e) => { if (e?.requestId && e.requestId !== reqId) return; box.events.push({type:"complete",e}); box.done = true; };
  const onError = (e) => { if (e?.requestId && e.requestId !== reqId) return; box.events.push({type:"error",e}); box.error = String(e?.message||e?.failType||e); box.done = true; };
  try { bus.on("transport.rawMessage", onRaw); bus.on("query.complete", onComplete); bus.on("query.error", onError); } catch (e) { box.busErr = String(e); }
  try {
    if (!state.currentSessionId) await controller.createSession();
    await new Promise((r) => setTimeout(r, 500));
    box.sessionId = state.currentSessionId;
    const p = controller.sendQuery({ model: ${JSON.stringify(model)}, reqId, cards: [{ content: ${JSON.stringify(text)}, mimeType: "text/plain" }], enableSearch: false });
    if (p && typeof p.then === "function") p.then(() => { box.sendResolved = true; }).catch((e) => { box.error = String(e?.message||e); box.done = true; });
  } catch (e) { box.error = String(e?.message||e); box.done = true; }
  return { reqId, sessionId: state.currentSessionId, busErr: box.busErr || null };
`)
console.log("sent:", JSON.stringify(result))

const until = Date.now() + seconds * 1000
let last = ""
while (Date.now() < until) {
  await new Promise((r) => setTimeout(r, 1000))
  let snap
  try {
    snap = await evaluate(`
      const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
      const b = window.__magpieCapture;
      return {
        href: location.href,
        raw: b?.raw?.length ?? 0,
        done: b?.done, error: b?.error, sendResolved: b?.sendResolved,
        rounds: a?.state?.chatRounds,
      };
    `)
  } catch { continue }
  const rounds = JSON.stringify(snap?.rounds ?? null)
  if (snap && (snap.raw !== undefined)) {
    const brief = JSON.stringify({ href: snap.href, raw: snap.raw, done: snap.done, error: snap.error, sendResolved: snap.sendResolved })
    if (brief !== last) { console.log(brief); last = brief }
  }
  if (snap?.done || snap?.error) break
  if (snap?.rounds?.length && JSON.stringify(snap.rounds).includes('"status":"finish"')) break
}
const dump = await evaluate(`
  const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
  const b = window.__magpieCapture;
  return { href: location.href, capture: b, chatRounds: a?.state?.chatRounds };
`)
const file = `tmp/work-poll-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
writeFileSync(file, JSON.stringify(dump, null, 2), "utf8")
console.log("written", file)
ws.close()
