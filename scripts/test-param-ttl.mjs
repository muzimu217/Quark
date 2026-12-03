#!/usr/bin/env node
// Definitive experiment: do the WSG params (kps_wg / sign_wg / ut / mt / xs)
// survive closing the Quark browser? If yes, the plugin can run Quark only in
// short bursts to refresh them and make direct HTTP calls the rest of the time.
//
// Steps: start headless Quark → read fresh ucParams → kill the browser →
// immediately call /api/v2/chat directly → report. Then wait and retry to
// measure how long the params stay valid.
import { readFileSync } from "node:fs"
import process from "node:process"
import { launchBrowser, closeBrowser } from "../lib/quark.mjs"
import { connect, sleep } from "../lib/cdp.mjs"
import { prepareKbotPage } from "../lib/session.mjs"
import { waitForChatReady } from "../lib/bridge.mjs"

const PROFILE = process.argv[2] || "C:\\Users\\Administrator\\AppData\\Local\\magpie-quark-kbot\\login-1796182348522"
// Pre-captured params + session id (from the running headless instance), so
// this script can also test without launching anything.
const PRESET = process.env.PRESET_UC ? {
  uc: JSON.parse(process.env.PRESET_UC),
  sessionId: process.env.PRESET_SESSION,
} : null
const authFile = "C:/Users/Administrator/.config/magpie/plugin-auth.json"
const stored = JSON.parse(readFileSync(authFile, "utf8")).quark
if (!stored) throw new Error("quark is not signed in")
const cookies = JSON.parse(stored.key).cookies || []

function cookieFor(host) {
  return cookies.filter((c) => {
    const d = c.domain || ""
    return host === d || host.endsWith(d) || (d.startsWith(".") && host.endsWith(d.slice(1)))
  }).map((c) => `${c.name}=${c.value}`).join("; ")
}

async function directChat(uc, sessionId, label) {
  const q = new URLSearchParams()
  q.set("kps_wg", uc.kp)
  q.set("ut", uc.ut)
  q.set("mt", uc.mt)
  q.set("bi", uc.bi)
  q.set("fr", uc.fr)
  q.set("pf", uc.pf)
  q.set("ve", uc.ve)
  q.set("pr", "ucpro")
  q.set("xs", uc.xs)
  q.set("sign_wg", uc.xs)
  q.set("vcode", String(Date.now()))
  q.set("biz_id", "ai_chat_v2")
  q.set("fe_version", "1.0.0")
  const body = {
    req_id: `exp-${Date.now()}`,
    parent_req_id: "0",
    messages: [{ mime_type: "text/plain", content: "只回复 ok", meta_data: {}, status: "complete" }],
    scene: "chat",
    sub_scene: "",
    scene_param: "first_turn",
    session_id: sessionId,
    biz_id: "ai_chat_v2",
    topic_id: "",
    model: "qwen3.8-flash",
    from: "default",
    protocol_version: "v2",
    messages_merge: false,
    chat_client: "h5",
    deep_search: "0",
  }
  const res = await fetch(`https://chat-quark2.qianwen.com/api/v2/chat?${q}`, {
    method: "POST",
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36 QuarkPC/7.5.5.1078",
      "Origin": "https://kbot.quark.cn",
      "Referer": "https://kbot.quark.cn/",
      "Accept": "text/event-stream",
      "Content-Type": "application/json",
      "Cookie": cookieFor("chat-quark2.qianwen.com"),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = res.status === 200 ? await res.text() : (await res.text()).slice(0, 300)
  const ok = res.status === 200 && /multi_load\/iframe/.test(text)
  console.log(`[${label}] status=${res.status} ok=${ok}`)
  if (!ok) console.log(`[${label}] body: ${text.slice(0, 300)}`)
  return ok
}

// 1) start headless and read params + session id (or use the preset)
if (PRESET) {
  const uc = PRESET.uc
  const sessionId = PRESET.sessionId
  console.log("using preset params; browser may already be closed")
  await directChat(uc, sessionId, "preset-immediate")
  for (let i = 1; i <= 10; i++) {
    await sleep(60_000)
    const ok = await directChat(uc, sessionId, `preset-after-${i}min`)
    if (!ok) { console.log("params expired after", i, "minutes"); process.exit(0) }
  }
  console.log("params still valid after 10 minutes")
  process.exit(0)
}
const launched = await launchBrowser({ kind: "quark", url: "about:blank", profileDir: PROFILE, headless: true })
const cdp = (await connect(launched.port, "about:blank")).cdp
await prepareKbotPage(cdp)
await waitForChatReady(cdp, { timeoutMs: 60000 })
const uc = await cdp.evaluate(`
  const call = (p) => new Promise((res) => { try { chrome.publicParamsPrivate.ucParams(p, (v) => res(v)) } catch (e) { res({ err: String(e) }) } });
  return await call("utmtxssnnnvebipfdnfrkp");
`)
const session = await cdp.evaluate(`
  const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
  if (!a) return { error: "no chatAPI" };
  if (!a.state.currentSessionId) await a.controller.createSession();
  await new Promise((r) => setTimeout(r, 800));
  return { sessionId: a.state.currentSessionId };
`)
console.log("session:", session.sessionId)

// 2) sanity check while the browser is alive
await directChat(uc, session.sessionId, "while-browser-alive")

// 3) kill the browser completely
try { cdp.close() } catch {}
await closeBrowser(launched, { removeProfile: false })
await sleep(1500)
console.log("browser closed")

// 4) immediate direct call
await directChat(uc, session.sessionId, "immediately-after-close")

// 5) how long do the params live? retry every 60s up to 10 min
for (let i = 1; i <= 10; i++) {
  await sleep(60_000)
  const ok = await directChat(uc, session.sessionId, `after-${i}min`)
  if (!ok) { console.log("params expired after", i, "minutes"); process.exit(0) }
}
console.log("params still valid after 10 minutes")
process.exit(0)
