#!/usr/bin/env node
// Dev helper: print the shape of captured Kbot transport frames.
import { readFileSync, readdirSync } from "node:fs"

const file = process.argv[2] || (() => {
  const list = readdirSync("tmp").filter((x) => x.startsWith("work-poll-")).sort()
  return `tmp/${list[list.length - 1]}`
})()

const doc = JSON.parse(readFileSync(file, "utf8"))
const raw = doc.capture?.raw ?? []
console.log("file:", file, "frames:", raw.length)

function textish(v, depth = 0) {
  if (v == null || depth > 6) return []
  if (typeof v === "string") return v.length > 120 ? [] : [v]
  if (Array.isArray(v)) return v.flatMap((x) => textish(x, depth + 1))
  if (typeof v !== "object") return []
  const out = []
  for (const [k, x] of Object.entries(v)) {
    if (/content|text|answer|markdown|delta/i.test(k)) {
      if (typeof x === "string" && x.length < 5000) out.push(`${k}=${x.slice(0, 500)}`)
      else if (x && typeof x === "object") out.push(`${k}{${Object.keys(x).join(",")}}`)
    } else if (x && typeof x === "object") out.push(...textish(x, depth + 1))
  }
  return out
}

raw.forEach((r, i) => {
  let o
  try { o = typeof r.data === "string" ? JSON.parse(r.data) : r.data } catch { o = r.data }
  console.log(`\n=== frame ${i} ===`)
  if (typeof o === "string") { console.log("string:", o.slice(0, 1000)); return }
  console.log("keys:", Object.keys(o ?? {}))
  const messages = o?.data?.messages ?? o?.messages
  if (!Array.isArray(messages)) { console.log(JSON.stringify(o).slice(0, 1500)); return }
  console.log("messages:", messages.length)
  for (const m of messages) {
    console.log(" mime:", m.mime_type, "status:", m.status, "keys:", Object.keys(m))
    if (m.content !== undefined) console.log(" content:", JSON.stringify(m.content).slice(0, 1200))
    const t = textish(m.meta_data ?? {})
    if (t.length) console.log(" meta text:", t.slice(0, 12).join(" | ").slice(0, 1200))
  }
})
