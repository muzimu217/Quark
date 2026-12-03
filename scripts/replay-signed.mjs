#!/usr/bin/env node
// Replay the captured signed /api/v2/chat request directly from Node,
// first while the browser is alive, then after killing it.
import { readFileSync } from "node:fs"
import process from "node:process"
import { execFileSync } from "node:child_process"

const req = JSON.parse(readFileSync("tmp/replay-request.json", "utf8"))

async function replay(label) {
  const headers = { ...req.headers }
  delete headers[":method"]
  delete headers[":scheme"]
  delete headers[":authority"]
  delete headers[":path"]
  const res = await fetch(req.url, {
    method: "POST",
    headers,
    body: req.postData,
    signal: AbortSignal.timeout(20000),
  })
  const text = await res.text()
  const ok = res.status === 200 && /multi_load\/iframe/.test(text)
  console.log(`[${label}] status=${res.status} ok=${ok} len=${text.length}`)
  if (!ok) console.log(`[${label}]`, text.slice(0, 240))
  return ok
}

// 1) with the browser alive
await replay("alive")

// 2) kill all plugin Quark processes
try {
  const out = execFileSync("powershell", [
    "-NoProfile", "-Command",
    "Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'quark.exe' -and $_.CommandLine -like '*magpie-quark-kbot*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }",
  ], { encoding: "utf8", timeout: 15000, windowsHide: true })
  console.log("killed quark processes")
} catch (e) {
  console.log("kill attempt:", e.message)
}
await new Promise((r) => setTimeout(r, 2000))

// 3) replay after close
await replay("after-close")

// 4) wait 2 minutes and replay again
await new Promise((r) => setTimeout(r, 120_000))
await replay("after-2min")
process.exit(0)
