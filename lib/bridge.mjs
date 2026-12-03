// Talking to Kbot through the page that is already signed in.
//
// Kbot signs every chat request with values produced by Quark's own security
// bridge (kps_wg / sign_wg / ai_sign and a nonce+sign added by the app), so a
// plain Node fetch cannot call /api/v2/chat. The app also exposes its live
// chat controller on window.__qianwenChatAPI.sharedValues.chatAPI, which is
// exactly what its own UI calls when the user presses Enter. This module drives
// that controller over CDP and turns its transport events into text deltas.
//
// The controller's event bus is controller.ctx.eventBus (not the chatAPI
// eventEmitter): transport.rawMessage is emitted there. A raw frame is JSON
// with data.messages[]; the answer arrives as mime_type "multi_load/iframe"
// with a content string.
import { sleep } from "./cdp.mjs"

const HELPER = String.raw`
(() => {
  const api = () => window.__qianwenChatAPI?.sharedValues?.chatAPI;
  const box = window.__magpieQbot || (window.__magpieQbot = { bufs: new Map(), seq: 0 });
  box.start = (payload) => {
    const a = api();
    if (!a) return { ok: false, error: "Kbot chat API 还没有加载" };
    let sdkLogin = false;
    try { sdkLogin = !!window.__QIANWEN_CHAT_SDK__?.checkLogin?.(); } catch {}
    if (!a.state?.isLogin && !sdkLogin) return { ok: false, error: "Kbot 还没有登录" };
    const { controller, state } = a;
    const bus = controller.ctx?.eventBus;
    if (!bus) return { ok: false, error: "Kbot 事件总线还没有就绪" };
    const reqId = payload.reqId;
    const buf = { chunks: [], done: false, error: null, sessionId: state.currentSessionId || "", started: Date.now() };
    box.bufs.set(reqId, buf);
    const cleanup = () => {
      try { bus.off("transport.rawMessage", onRaw); } catch {}
      try { bus.off("query.complete", onComplete); } catch {}
      try { bus.off("query.error", onError); } catch {}
      try { bus.off("query.cancel", onCancel); } catch {}
    };
    const onRaw = (e) => {
      if (!e || e.reqId !== reqId) return;
      buf.chunks.push(e.data ?? e);
      if (buf.chunks.length > 4000) buf.chunks.splice(0, buf.chunks.length - 4000);
    };
    const onComplete = (e) => {
      if (e && e.requestId && e.requestId !== reqId) return;
      buf.done = true;
      cleanup();
    };
    const onError = (e) => {
      if (e && e.requestId && e.requestId !== reqId) return;
      buf.error = e?.message || e?.failType || "Kbot 请求失败";
      buf.done = true;
      cleanup();
    };
    const onCancel = (e) => {
      if (e && e.requestId && e.requestId !== reqId) return;
      buf.done = true;
      cleanup();
    };
    bus.on("transport.rawMessage", onRaw);
    bus.on("query.complete", onComplete);
    bus.on("query.error", onError);
    bus.on("query.cancel", onCancel);
    (async () => {
      try {
        if (payload.kbotSessionId && state.currentSessionId !== payload.kbotSessionId) {
          await controller.switchSession(payload.kbotSessionId);
          await new Promise((r) => setTimeout(r, 400));
        } else if (!state.currentSessionId || payload.newSession) {
          await controller.createSession();
          await new Promise((r) => setTimeout(r, 500));
        }
        buf.sessionId = state.currentSessionId || buf.sessionId;
        const params = {
          ...(payload.params || {}),
          model: payload.model,
          reqId,
          cards: payload.cards,
          enableSearch: !!payload.enableSearch,
        };
        if (payload.aiToolScene) params.aiToolScene = payload.aiToolScene;
        if (payload.deepSearch) params.deepSearch = true;
        const p = controller.sendQuery(params);
        if (p && typeof p.catch === "function") {
          p.catch((e) => { buf.error = String(e?.message || e); buf.done = true; cleanup(); });
        }
      } catch (e) {
        buf.error = String(e?.message || e);
        buf.done = true;
        cleanup();
      }
    })();
    return { ok: true, reqId };
  };
  box.poll = (reqId) => {
    const b = box.bufs.get(reqId);
    if (!b) return null;
    const out = {
      chunks: b.chunks.splice(0, b.chunks.length),
      done: b.done,
      error: b.error,
      sessionId: b.sessionId,
    };
    if (b.done && !b.chunks.length) box.bufs.delete(reqId);
    return out;
  };
  box.cancel = (reqId) => {
    try { api()?.controller?.cancelQuery?.("", "", reqId); } catch {}
    return true;
  };
  box.peek = () => {
    const a = api();
    return {
      ready: !!a,
      login: !!a?.state?.isLogin,
      sessionId: a?.state?.currentSessionId || "",
      model: a?.state?.currentSelectedModels?.[0]?.modelCode || null,
    };
  };
  box.answer = (reqId) => {
    const a = api();
    const rounds = a?.state?.chatRounds ?? [];
    for (const r of rounds) {
      for (const q of r.questions ?? []) {
        for (const ans of q.answers ?? []) {
          if (ans.reqId !== reqId) continue;
          // ans.content is an observable proxy: CDP returnByValue turns it
          // into {}, while JSON.stringify in the page sees the real cards.
          let contentJson = null;
          try { contentJson = JSON.stringify(ans.content) } catch {}
          return {
            status: ans.status,
            content: ans.content,
            contentJson,
            error: ans.errorMsg,
            failType: ans.failType,
            displayFailMessage: ans.displayFailMessage,
            isPolling: ans.isPolling,
          };
        }
      }
    }
    return null;
  };
  return { ok: true };
})()
`

export async function ensureHelper(cdp) {
  return await cdp.evaluate(HELPER, 15000)
}

/** Wait until the Kbot chat controller exists and the account is signed in. */
export async function waitForChatReady(cdp, { timeoutMs = 30_000 } = {}) {
  const until = Date.now() + timeoutMs
  let last = null
  while (Date.now() < until) {
    try {
      last = await cdp.evaluate(`
        const a = window.__qianwenChatAPI?.sharedValues?.chatAPI;
        return {
          hasApi: !!a,
          login: !!a?.state?.isLogin,
          sdkLogin: (() => { try { return !!window.__QIANWEN_CHAT_SDK__?.checkLogin?.() } catch { return null } })(),
          href: location.href,
        };
      `, 8000)
      if (last?.hasApi && (last?.login || last?.sdkLogin)) return last
    } catch { /* navigation / not loaded yet */ }
    await sleep(800)
  }
  const why = last ? JSON.stringify(last) : "页面没有响应"
  throw new Error(`Kbot 聊天界面没有就绪（${why}）`)
}

export async function startChat(cdp, { text, model, reqId, kbotSessionId, aiToolScene, deepSearch, enableSearch, newSession = false, params = {} }) {
  await ensureHelper(cdp)
  const payload = {
    reqId,
    model,
    kbotSessionId,
    aiToolScene,
    deepSearch,
    enableSearch,
    newSession,
    params,
    cards: [{ content: text, mimeType: "text/plain" }],
  }
  const res = await cdp.evaluate(`return window.__magpieQbot.start(${JSON.stringify(payload)})`, 15000)
  if (!res?.ok) throw new Error(res?.error || "Kbot 没有接受这条消息")
  return res
}

export async function pollChat(cdp, reqId) {
  return await cdp.evaluate(`return window.__magpieQbot.poll(${JSON.stringify(reqId)})`, 10000)
}

export async function cancelChat(cdp, reqId) {
  try {
    return await cdp.evaluate(`return window.__magpieQbot.cancel(${JSON.stringify(reqId)})`, 8000)
  } catch {
    return false
  }
}

/** The answer object from Kbot's state, for async cards that never emit a raw frame. */
export async function peekAnswer(cdp, reqId) {
  try {
    const answer = await cdp.evaluate(`return window.__magpieQbot.answer(${JSON.stringify(reqId)})`, 8000)
    if (answer?.contentJson) {
      try {
        const parsed = JSON.parse(answer.contentJson)
        if (parsed && (!answer.content || Object.keys(answer.content).length === 0)) {
          answer.content = parsed
        }
      } catch { /* keep the direct value */ }
    }
    return answer
  } catch {
    return null
  }
}

export async function peekChat(cdp) {
  try {
    await ensureHelper(cdp)
    return await cdp.evaluate(`return window.__magpieQbot.peek()`, 8000)
  } catch {
    return null
  }
}

/**
 * Extract the answer text from Kbot's transport frames.
 *
 * Frame shape:
 *   { data: { messages: [ { mime_type, content, status, ... } ] } }
 * The answer is sent as mime_type "multi_load/iframe" with content string.
 * "bar/progress", "bar/iframe", "paa/iframe" and "signal/post" are UI or
 * telemetry frames and carry no answer text.
 */
function parseFrame(raw) {
  let v = raw
  if (typeof v === "string") {
    try { v = JSON.parse(v) } catch { return null }
  }
  return v
}

export function rawToText(chunks) {
  const parts = []
  for (const raw of chunks ?? []) {
    const frame = parseFrame(raw)
    if (!frame) continue
    const messages = frame?.data?.messages ?? frame?.messages
    if (!Array.isArray(messages)) continue
    for (const m of messages) {
      const mime = String(m?.mime_type ?? "")
      if (!/^multi_load\//.test(mime) && !/^answer/.test(mime)) continue
      if (typeof m.content === "string" && m.content) parts.push(m.content)
      else if (m.content && typeof m.content === "object") {
        const text = m.content.text ?? m.content.content ?? m.content.markdown
        if (typeof text === "string" && text) parts.push(text)
      }
    }
  }
  // Adjacent repeats are snapshots, not deltas.
  const cleaned = []
  for (const p of parts) {
    if (cleaned.length && cleaned[cleaned.length - 1] === p) continue
    cleaned.push(p)
  }
  return cleaned.join("")
}

const ANSWER_TEXT_KEYS = new Set([
  "content", "text", "markdown", "body", "title", "answer", "displayText", "display_text",
])
const ANSWER_SKIP_KEYS = new Set([
  "id", "reqId", "req_id", "requestId", "sessionId", "session_id", "msgId", "messageId",
  "mimeType", "mime_type", "type", "url", "href", "src", "icon", "avatar", "traceId",
  "trace_id", "taskId", "task_id", "bizId", "biz_id", "status",
])

/**
 * Text out of an answer object. Async agent cards live in state.chatRounds
 * and never emit a transport.rawMessage; their answer content is a tree of
 * cards with a content/text field.
 */
function joinText(parts) {
  const cleaned = []
  for (const p of parts) {
    if (!p) continue
    if (cleaned.length && cleaned[cleaned.length - 1] === p) continue
    cleaned.push(p)
  }
  return cleaned.join("")
}

export function textFromValue(value) {
  // The answer object is { cards: [ { mimeType, content, metaData } ] }.
  // Only multi_load/* cards are the answer; bar/workflow and signal/post are
  // progress/telemetry and must not leak into the reply.
  if (value && typeof value === "object" && Array.isArray(value.cards)) {
    const parts = []
    for (const card of value.cards) {
      const mime = String(card?.mimeType ?? card?.mime_type ?? "")
      if (!/^multi_load\//.test(mime) && !/^answer/.test(mime)) continue
      if (typeof card.content === "string" && card.content) parts.push(card.content)
      else if (card.content && typeof card.content === "object") parts.push(textFromValue(card.content))
    }
    return joinText(parts)
  }
  const parts = []
  const walk = (v, depth, key) => {
    if (v == null || depth > 8) return
    if (typeof v === "string") {
      if (key && ANSWER_TEXT_KEYS.has(key) && v && !/^https?:\/\//i.test(v)) parts.push(v)
      return
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1, key)
      return
    }
    if (typeof v !== "object") return
    for (const [k, x] of Object.entries(v)) {
      if (ANSWER_SKIP_KEYS.has(k)) continue
      if (typeof x === "string") {
        if (ANSWER_TEXT_KEYS.has(k) && x && !/^https?:\/\//i.test(x)) parts.push(x)
      } else if (x && typeof x === "object") {
        walk(x, depth + 1, k)
      }
    }
  }
  walk(value, 0, undefined)
  return joinText(parts)
}

/**
 * Convert a growing answer into an incremental delta. Kbot usually streams
 * deltas, but a reconnect can send a full snapshot, so compare against what
 * was already emitted and only send the unseen suffix.
 */
export function deltaFromSnapshot(previous, next) {
  if (!next) return { delta: "", full: previous }
  if (next.startsWith(previous)) return { delta: next.slice(previous.length), full: next }
  if (previous.startsWith(next)) return { delta: "", full: previous }
  let i = 0
  while (i < previous.length && i < next.length && previous[i] === next[i]) i++
  return { delta: next.slice(i), full: next }
}
