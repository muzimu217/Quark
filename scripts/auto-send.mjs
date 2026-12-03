#!/usr/bin/env node
// Dev helper: after the user signs in, send one short message through Kbot's
// own chat controller and dump the raw transport frames. Used to learn the
// exact sendQuery payload and SSE shape.
import process from "node:process"
import { writeFileSync } from "node:fs"

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const port = arg("port", "9333")
const text = arg("text", "你好，只回复 ok")
const model = arg("model", "qwen3.8-flash")
const timeoutSec = Number(arg("timeout", "900"))

const version = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
const page = version.find((t) => t.type === "page" && t.url.includes("kbot.quark.cn"))
if (!page) throw new Error("no kbot page")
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
const evaluate = async (expression, awaitPromise = true) => {
  const res = await send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`,
    awaitPromise,
    returnByValue: true,
    userGesture: true,
  })
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text)
  return res.result?.value
}

console.log("等待登录...")
const until = Date.now() + timeoutSec * 1000
let state
while (Date.now() < until) {
  try {
    state = await evaluate(`
      const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
      let login = null;
      try { login = await window.__QIANWEN_CHAT_SDK__?.checkLogin?.(); } catch {}
      return { login, isLogin: !!a?.state?.isLogin, hasApi: !!a, user: a?.state?.userInfo ?? null };
    `)
  } catch { /* page navigating */ }
  if (state?.isLogin || state?.login === true) break
  await new Promise((r) => setTimeout(r, 2000))
}
if (!(state?.isLogin || state?.login === true)) {
  console.log("没有等到登录，当前状态:", JSON.stringify(state))
  process.exit(2)
}
console.log("已登录:", JSON.stringify(state))
const userDump = await evaluate(`
  const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
  return { user: a?.state?.userInfo, state: { isLogin: a?.state?.isLogin, sessionId: a?.state?.currentSessionId, app: a?.state?.app, env: a?.state?.serverEnv } };
`)
console.log("用户状态:", JSON.stringify(userDump, null, 2))

console.log("发送测试消息:", text)
const result = await evaluate(`
  const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
  if (!a) return { error: "no chatAPI" };
  const { controller, eventEmitter, state } = a;
  const reqId = "magpie-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8);
  const box = window.__magpieCapture = { reqId, raw: [], events: [], done: false, error: null, started: Date.now() };
  const onRaw = (e) => {
    if (e?.reqId !== reqId) return;
    box.raw.push(e);
    if (box.raw.length > 1000) box.raw.splice(0, box.raw.length - 1000);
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
  return { reqId, sessionId: state.currentSessionId };
`)
console.log("已发送:", JSON.stringify(result))

const deadline = Date.now() + 180_000
let lastCount = 0
while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 1000))
  const box = await evaluate(`return {
    reqId: window.__magpieCapture?.reqId,
    count: window.__magpieCapture?.raw?.length ?? 0,
    done: window.__magpieCapture?.done,
    error: window.__magpieCapture?.error,
    events: window.__magpieCapture?.events?.slice(-5),
    tail: window.__magpieCapture?.raw?.slice(-3),
  }`).catch(() => null)
  if (!box) continue
  if (box.count !== lastCount) {
    lastCount = box.count
    console.log(`raw frames: ${box.count}`)
  }
  if (box.done || box.error) {
    console.log("完成:", JSON.stringify({ done: box.done, error: box.error, events: box.events }))
    break
  }
}
const dump = await evaluate(`return {
  reqId: window.__magpieCapture?.reqId,
  sessionId: window.__magpieCapture?.sessionId,
  error: window.__magpieCapture?.error,
  rawCount: window.__magpieCapture?.raw?.length,
  raw: window.__magpieCapture?.raw,
  events: window.__magpieCapture?.events,
  chatRounds: window.__qianwenChatAPI?.sharedValues?.chatAPI?.state?.chatRounds,
}`)
const file = `tmp/auto-send-${new Date().toISOString().replace(/[:.]/g, "-")}.json`
writeFileSync(file, JSON.stringify(dump, null, 2), "utf8")
console.log("已写入", file)
ws.close()
